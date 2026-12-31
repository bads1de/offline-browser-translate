// Unit tests for pdf/pdf-store.js (LctPdfStore).
// Uses an in-memory IndexedDB stub to verify PDF CRUD, newest-first listing,
// MAX_FILES (=8) pruning, OCR cache CRUD, and MAX_OCR_BYTES (=50MB) pruning.
// Run: node tests/pdf-store-test.mjs
import vm from 'node:vm';
import { read } from './background-source.mjs';

let pass = 0, fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) {
            console.log('      ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)));
        }
    }
}

function createFakeIndexedDB() {
    const stores = new Map(); // storeName -> { keyPath, records: Map }
    let upgraded = false;
    let closeCount = 0;

    function makeReq(executor) {
        const req = { onsuccess: null, onerror: null, result: undefined, error: null };
        queueMicrotask(() => {
            try {
                req.result = executor();
                if (req.onsuccess) req.onsuccess();
            } catch (e) {
                req.error = e;
                if (req.onerror) req.onerror();
            }
        });
        return req;
    }

    const db = {
        objectStoreNames: {
            contains(name) { return stores.has(name); }
        },
        createObjectStore(name, opts) {
            stores.set(name, { keyPath: opts.keyPath, records: new Map() });
        },
        transaction(storeName) {
            const st = stores.get(storeName);
            if (!st) throw new Error('Missing object store: ' + storeName);
            return {
                objectStore() {
                    return {
                        put(rec) {
                            return makeReq(() => {
                                st.records.set(rec[st.keyPath], rec);
                                return rec[st.keyPath];
                            });
                        },
                        get(key) {
                            return makeReq(() => st.records.get(key));
                        },
                        delete(key) {
                            return makeReq(() => {
                                st.records.delete(key);
                                return undefined;
                            });
                        },
                        getAll() {
                            return makeReq(() => [...st.records.values()]);
                        }
                    };
                }
            };
        },
        close() {
            closeCount++;
        }
    };

    const indexedDB = {
        open() {
            const req = { onupgradeneeded: null, onsuccess: null, onerror: null, result: db };
            queueMicrotask(() => {
                if (!upgraded) {
                    upgraded = true;
                    if (req.onupgradeneeded) req.onupgradeneeded();
                }
                if (req.onsuccess) req.onsuccess();
            });
            return req;
        }
    };

    return { indexedDB, stores, getCloseCount: () => closeCount };
}

function createHarness() {
    const fakeIdb = createFakeIndexedDB();
    let now = 1_700_000_000_000;
    const FakeDate = {
        now() { return now; }
    };
    const ctx = {
        indexedDB: fakeIdb.indexedDB,
        Uint8Array,
        ArrayBuffer,
        Date: FakeDate,
        Math,
        JSON,
        Promise,
        Error
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('pdf/pdf-store.js'), ctx);
    return {
        store: ctx.LctPdfStore,
        fakeIdb,
        advanceTime(ms) { now += ms; }
    };
}

console.log('1. PDF save, load, list, delete, and ArrayBuffer normalization:');
{
    const h = createHarness();
    const buf = new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer;
    const id1 = await h.store.savePdf(buf, { id: 'doc-1', name: 'first.pdf', url: 'https://a.test/1.pdf' });
    h.advanceTime(1000);
    const id2 = await h.store.savePdf(new Uint8Array([1, 2, 3]), { name: 'second.pdf', url: 'https://a.test/2.pdf' });

    check('onupgradeneeded creates both files and ocr object stores',
        h.fakeIdb.stores.has('files') && h.fakeIdb.stores.has('ocr'));
    check('savePdf honors explicit id and generates one when omitted',
        id1 === 'doc-1' && typeof id2 === 'string' && id2.startsWith('pdf_'), { id1, id2 });

    const rec1 = await h.store.loadPdf('doc-1');
    check('loadPdf returns stored Uint8Array bytes and metadata',
        rec1 && rec1.bytes instanceof Uint8Array && rec1.size === 4
        && rec1.bytes[0] === 0x25 && rec1.name === 'first.pdf' && rec1.url === 'https://a.test/1.pdf', rec1);

    const missing = await h.store.loadPdf('does-not-exist');
    check('loadPdf returns null on miss', missing === null);

    const listed = await h.store.listPdfs();
    check('listPdfs returns records newest-first without raw bytes',
        listed.length === 2 && listed[0].id === id2 && listed[1].id === id1
        && !('bytes' in listed[0]), listed);

    await h.store.deletePdf(id1);
    const afterDel = await h.store.listPdfs();
    check('deletePdf removes target record',
        afterDel.length === 1 && afterDel[0].id === id2);
    check('database connections are closed after each operation',
        h.fakeIdb.getCloseCount() >= 6, h.fakeIdb.getCloseCount());
}

console.log('2. PDF MAX_FILES (=8) pruning:');
{
    const h = createHarness();
    for (let i = 1; i <= 10; i++) {
        h.advanceTime(1000);
        await h.store.savePdf(new Uint8Array([i]), { id: `pdf-${i}`, name: `doc-${i}.pdf` });
    }
    const listed = await h.store.listPdfs();
    const ids = listed.map(r => r.id);
    check('savePdf prunes oldest records past MAX_FILES=8',
        listed.length === 8
        && ids[0] === 'pdf-10'
        && ids[7] === 'pdf-3'
        && !ids.includes('pdf-1') && !ids.includes('pdf-2'), ids);
}

console.log('3. OCR cache CRUD and MAX_OCR_BYTES (=50MB) pruning:');
{
    const h = createHarness();
    check('getOcr returns null on cache miss', (await h.store.getOcr('k-miss')) === null);

    await h.store.putOcr('page-1', { text: 'Hello', blocks: [{ x: 0, y: 0 }] });
    const hit = await h.store.getOcr('page-1');
    check('putOcr / getOcr round-trips structured OCR result',
        hit && hit.text === 'Hello' && hit.blocks.length === 1, hit);

    await h.store.deleteOcr('page-1');
    check('deleteOcr removes cached OCR entry', (await h.store.getOcr('page-1')) === null);

    // Three 20MB entries = 60MB > 50MB cap -> oldest entry must be evicted
    const chunk = 'x'.repeat(20 * 1024 * 1024);
    await h.store.putOcr('big-1', { payload: chunk });
    h.advanceTime(1000);
    await h.store.putOcr('big-2', { payload: chunk });
    h.advanceTime(1000);
    await h.store.putOcr('big-3', { payload: chunk });

    const r1 = await h.store.getOcr('big-1');
    const r2 = await h.store.getOcr('big-2');
    const r3 = await h.store.getOcr('big-3');
    check('putOcr evicts oldest entry when total exceeds 50MB cap',
        r1 === null && r2 !== null && r3 !== null,
        { r1: !!r1, r2: !!r2, r3: !!r3 });
}

console.log('4. Translation progress store (DB v3) CRUD and pruning:');
{
    const h = createHarness();
    await h.store.putTranslationProgress({
        key: 'prog-1',
        name: 'book1.pdf',
        pdfHash: 'h1',
        sourceLang: 'en',
        targetLang: 'ja',
        totalParas: 10,
        doneCount: 4,
        entries: { '1:0': '訳1' }
    });
    check('onupgradeneeded creates translations object store',
        h.fakeIdb.stores.has('translations'));
    const loaded = await h.store.getTranslationProgress('prog-1');
    check('putTranslationProgress / getTranslationProgress round-trips entry',
        loaded && loaded.doneCount === 4 && loaded.entries['1:0'] === '訳1', loaded);
    check('getTranslationProgress returns null on miss',
        (await h.store.getTranslationProgress('missing')) === null);

    await h.store.deleteTranslationProgress('prog-1');
    check('deleteTranslationProgress removes entry',
        (await h.store.getTranslationProgress('prog-1')) === null);

    // Prune past MAX_TRANS_RECORDS = 30
    for (let i = 1; i <= 34; i++) {
        h.advanceTime(1000);
        await h.store.putTranslationProgress({
            key: `t-${i}`,
            name: `b-${i}.pdf`,
            doneCount: i,
            entries: { '1:0': `v${i}` }
        });
    }
    const listed = await h.store.listTranslationProgress();
    check('listTranslationProgress returns newest-first and prunes past 30 records',
        listed.length === 30
        && listed[0].key === 't-34'
        && listed[29].key === 't-5'
        && !listed.some(r => r.key === 't-1'),
        { len: listed.length, first: listed[0]?.key, last: listed.at(-1)?.key });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
