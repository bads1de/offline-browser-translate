// Unit tests for translator/file-store.js (LctFileJobStore) and
// translator/file-runner.js (LctFileTranslateRunner).
// Run: node tests/file-store-and-runner-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0;
let fail = 0;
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
    const stores = new Map();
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
        objectStoreNames: { contains: name => stores.has(name) },
        createObjectStore(name, opts) { stores.set(name, { keyPath: opts.keyPath, records: new Map() }); },
        transaction(storeName) {
            const st = stores.get(storeName);
            let active = true;
            let scheduled = false;
            const makeTxReq = executor => {
                if (!active) {
                    const err = new Error('The transaction has finished.');
                    err.name = 'TransactionInactiveError';
                    throw err;
                }
                const req = { onsuccess: null, onerror: null, result: undefined, error: null };
                if (!scheduled) {
                    scheduled = true;
                    queueMicrotask(() => {
                        active = false;
                    });
                }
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
            };
            return {
                objectStore() {
                    return {
                        put(rec) { return makeTxReq(() => { st.records.set(rec[st.keyPath], rec); return rec[st.keyPath]; }); },
                        get(key) { return makeTxReq(() => st.records.get(key)); },
                        delete(key) { return makeTxReq(() => { st.records.delete(key); }); },
                        getAll() { return makeTxReq(() => [...st.records.values()]); }
                    };
                }
            };
        },
        close() { closeCount++; }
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

console.log('1. LctFileJobStore (CRUD, signature lookup, pruning, fallback):');
{
    const fakeIdb = createFakeIndexedDB();
    let now = 1_700_000_000_000;
    const ctx = {
        window: null,
        indexedDB: fakeIdb.indexedDB,
        Date: { now: () => now },
        Math, JSON, Promise, Error, Array, Object, String
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('translator/file-store.js'), ctx, { filename: 'translator/file-store.js' });
    const Store = ctx.LctFileJobStore;

    check('LctFileJobStore exposes CRUD API',
        !!Store
        && typeof Store.saveJob === 'function'
        && typeof Store.loadJob === 'function'
        && typeof Store.deleteJob === 'function'
        && typeof Store.listJobs === 'function'
        && typeof Store.findJobBySignature === 'function');

    const id1 = await Store.saveJob({
        id: 'job-1',
        signature: 'sig-a',
        name: 'a.srt',
        format: 'srt',
        sourceLang: 'en',
        targetLang: 'ja',
        rangeExpr: '1-5',
        bilingual: true,
        unitCount: 10,
        totalSegments: 10,
        doneCount: 4,
        failedIds: ['srt-2'],
        parsedDoc: { blocks: [{ id: 'srt-1' }] },
        segments: [{ id: 'srt-1', text: 'Hi' }],
        translations: { 'srt-1': 'やあ' }
    });
    now += 1000;
    const id2 = await Store.saveJob({
        signature: 'sig-b',
        name: 'b.md',
        format: 'md',
        sourceLang: 'en',
        targetLang: 'ja',
        unitCount: 2,
        totalSegments: 2,
        doneCount: 2,
        failedIds: [],
        parsedDoc: { items: [] },
        segments: [],
        translations: {}
    });

    check('saveJob honors explicit id and generates one otherwise',
        id1 === 'job-1' && typeof id2 === 'string' && id2.startsWith('fjob_'), { id1, id2 });

    const loaded = await Store.loadJob('job-1');
    check('loadJob returns full job including translations and parsedDoc',
        loaded && loaded.name === 'a.srt' && loaded.translations['srt-1'] === 'やあ' && loaded.parsedDoc.blocks.length === 1,
        loaded);

    const bySig = await Store.findJobBySignature('sig-a');
    check('findJobBySignature finds matching job', bySig && bySig.id === 'job-1', bySig);
    check('findJobBySignature returns null when absent', (await Store.findJobBySignature('missing')) === null);

    const list = await Store.listJobs();
    check('listJobs returns newest-first metadata without heavy fields',
        list.length === 2
        && list[0].id === id2
        && list[1].id === 'job-1'
        && !('parsedDoc' in list[0])
        && !('segments' in list[0])
        && !('translations' in list[0]),
        list);

    await Store.deleteJob('job-1');
    check('deleteJob removes job', (await Store.loadJob('job-1')) === null);

    // MAX_JOBS = 12 pruning
    for (let i = 1; i <= 15; i++) {
        now += 1000;
        await Store.saveJob({ id: `p-${i}`, signature: `ps-${i}`, name: `f${i}.txt`, format: 'txt', segments: [], translations: {} });
    }
    const afterPrune = await Store.listJobs();
    check('saveJob prunes past MAX_JOBS=12 keeping newest',
        afterPrune.length === 12
        && afterPrune[0].id === 'p-15'
        && afterPrune[11].id === 'p-4'
        && !afterPrune.some(j => j.id === 'p-1'),
        afterPrune.map(j => j.id));

    // MAX_BYTES = 50MB pruning
    const bigStore = createFakeIndexedDB();
    const bigCtx = {
        window: null,
        indexedDB: bigStore.indexedDB,
        Date: { now: () => now },
        Math, JSON, Promise, Error, Array, Object, String
    };
    bigCtx.window = bigCtx;
    bigCtx.globalThis = bigCtx;
    vm.createContext(bigCtx);
    vm.runInContext(read('translator/file-store.js'), bigCtx, { filename: 'translator/file-store.js' });
    const bigChunk = 'x'.repeat(20 * 1024 * 1024);
    now += 1000;
    await bigCtx.LctFileJobStore.saveJob({ id: 'b-1', name: 'b1', translations: { a: bigChunk } });
    now += 1000;
    await bigCtx.LctFileJobStore.saveJob({ id: 'b-2', name: 'b2', translations: { a: bigChunk } });
    now += 1000;
    await bigCtx.LctFileJobStore.saveJob({ id: 'b-3', name: 'b3', translations: { a: bigChunk } });
    check('saveJob prunes oldest job past 50MB byte cap',
        (await bigCtx.LctFileJobStore.loadJob('b-1')) === null
        && (await bigCtx.LctFileJobStore.loadJob('b-2')) !== null
        && (await bigCtx.LctFileJobStore.loadJob('b-3')) !== null);

    // Simultaneous multi-record pruning must not hit TransactionInactiveError
    // or disable IndexedDB persistence.
    const multiIdb = createFakeIndexedDB();
    const multiCtx = {
        window: null,
        indexedDB: multiIdb.indexedDB,
        Date: { now: () => now },
        Math, JSON, Promise, Error, Array, Object, String
    };
    multiCtx.window = multiCtx;
    multiCtx.globalThis = multiCtx;
    vm.createContext(multiCtx);
    vm.runInContext(read('translator/file-store.js'), multiCtx, { filename: 'translator/file-store.js' });
    const rawMap = new Map();
    for (let i = 1; i <= 14; i++) {
        rawMap.set('pre-' + i, { id: 'pre-' + i, name: `pre-${i}.txt`, updatedAt: now + i * 100, translations: {} });
    }
    multiIdb.stores.set('jobs', { keyPath: 'id', records: rawMap });
    now += 5000;
    await multiCtx.LctFileJobStore.saveJob({ id: 'pre-15', name: 'pre-15.txt', translations: {} });
    const multiList = await multiCtx.LctFileJobStore.listJobs();
    check('pruneDb deletes multiple doomed records in one active transaction and keeps IDB enabled',
        multiList.length === 12
        && multiIdb.stores.get('jobs').records.size === 12
        && !multiIdb.stores.get('jobs').records.has('pre-1')
        && !multiIdb.stores.get('jobs').records.has('pre-2')
        && !multiIdb.stores.get('jobs').records.has('pre-3'),
        { listLen: multiList.length, idbSize: multiIdb.stores.get('jobs').records.size });

    // Fallback when indexedDB is missing/unavailable
    const noIdbCtx = {
        window: null,
        Date: { now: () => now },
        Math, JSON, Promise, Error, Array, Object, String
    };
    noIdbCtx.window = noIdbCtx;
    noIdbCtx.globalThis = noIdbCtx;
    vm.createContext(noIdbCtx);
    vm.runInContext(read('translator/file-store.js'), noIdbCtx, { filename: 'translator/file-store.js' });
    const fId = await noIdbCtx.LctFileJobStore.saveJob({ id: 'm-1', name: 'mem.txt', signature: 'ms-1', translations: { k: 'v' } });
    const fLoaded = await noIdbCtx.LctFileJobStore.loadJob('m-1');
    check('falls back safely in memory when indexedDB is undefined',
        fId === 'm-1' && fLoaded && fLoaded.translations.k === 'v');
}

console.log('2. LctFileTranslateRunner (batching, range, resume, retry, pause/cancel):');
{
    function makeRunnerCtx({ translateImpl, cancelImpl } = {}) {
        const calls = [];
        const cancels = [];
        const ctx = {
            window: null,
            console,
            Date, Math, Number, String, Array, Set, Map, Object, Promise, Error,
            LctTranslateClient: {
                translate: async (_send, texts, opts) => {
                    calls.push({ texts, opts });
                    if (translateImpl) return translateImpl(texts, opts, calls.length);
                    return {
                        translations: texts.map(item => ({ id: item.id, text: 'T:' + item.text }))
                    };
                },
                cancel: async (_send, requestId) => {
                    cancels.push(requestId);
                    if (cancelImpl) return cancelImpl(requestId);
                    return true;
                }
            }
        };
        ctx.window = ctx;
        ctx.globalThis = ctx;
        vm.createContext(ctx);
        vm.runInContext(read('translator/file-runner.js'), ctx, { filename: 'translator/file-runner.js' });
        return { runner: ctx.LctFileTranslateRunner.createRunner(), calls, cancels };
    }

    // Batching: max 8 items & max 2400 chars; oversized single segment sent alone
    {
        const h = makeRunnerCtx();
        const segs = [];
        for (let i = 1; i <= 10; i++) segs.push({ id: 's' + i, unitIndex: i, text: 'hello ' + i });
        segs.push({ id: 'big', unitIndex: 11, text: 'X'.repeat(2600) });
        segs.push({ id: 'after', unitIndex: 12, text: 'tail' });
        const progress = [];
        const saves = [];

        const res = await h.runner.run({
            segments: segs,
            translations: {},
            failedIds: [],
            allowedUnits: null,
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({}),
            onProgress: p => progress.push(p),
            onSave: s => saves.push({ done: Object.keys(s.translations).length, failed: s.failedIds.length })
        });

        check('runner batches <= 8 items and isolates oversized segment (>2400 chars)',
            h.calls.length === 4
            && h.calls[0].texts.length === 8
            && h.calls[1].texts.length === 2
            && h.calls[2].texts.length === 1 && h.calls[2].texts[0].id === 'big'
            && h.calls[3].texts.length === 1 && h.calls[3].texts[0].id === 'after',
            h.calls.map(c => c.texts.map(t => t.id)));
        check('runner passes requestId on every call and completes all segments',
            h.calls.every(c => typeof c.opts.requestId === 'string' && c.opts.requestId.length > 0)
            && res.status === 'done'
            && Object.keys(res.translations).length === 12
            && saves.length === 4
            && progress.at(-1).percent === 100,
            { status: res.status, saves, lastProgress: progress.at(-1) });
    }

    // Range filtering + resume skips already-translated segments
    {
        const h = makeRunnerCtx();
        const segs = [
            { id: '1', unitIndex: 1, text: 'one' },
            { id: '2', unitIndex: 2, text: 'two' },
            { id: '3', unitIndex: 3, text: 'three' },
            { id: '4', unitIndex: 4, text: 'four' }
        ];
        const res = await h.runner.run({
            segments: segs,
            translations: { '1': '既存訳' },
            failedIds: [],
            allowedUnits: new Set([1, 2, 3]),
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({})
        });
        check('runner filters by allowedUnits and skips already-translated segments',
            h.calls.length === 1
            && h.calls[0].texts.map(t => t.id).join(',') === '2,3'
            && res.translations['1'] === '既存訳'
            && res.translations['2'] === 'T:two'
            && res.translations['3'] === 'T:three'
            && !('4' in res.translations),
            { calls: h.calls, translations: res.translations });
    }

    // Partial failure + onlyFailed retry
    {
        const h = makeRunnerCtx({
            translateImpl: async (texts, _opts, n) => {
                if (n === 1) {
                    return {
                        translations: texts.map(t => t.id === '2'
                            ? { id: t.id, error: 'boom' }
                            : { id: t.id, text: 'OK:' + t.text })
                    };
                }
                return { translations: texts.map(t => ({ id: t.id, text: 'FIXED:' + t.text })) };
            }
        });
        const segs = [
            { id: '1', unitIndex: 1, text: 'a' },
            { id: '2', unitIndex: 2, text: 'b' },
            { id: '3', unitIndex: 3, text: 'c' }
        ];
        const r1 = await h.runner.run({
            segments: segs,
            translations: {},
            failedIds: [],
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({})
        });
        check('runner records partial item failure and continues',
            r1.status === 'done'
            && r1.translations['1'] === 'OK:a'
            && r1.translations['3'] === 'OK:c'
            && !('2' in r1.translations)
            && r1.failedIds.join(',') === '2',
            r1);

        const r2 = await h.runner.run({
            segments: segs,
            translations: r1.translations,
            failedIds: r1.failedIds,
            onlyFailed: true,
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({})
        });
        check('onlyFailed retries only failed segment ids',
            h.calls.length === 2
            && h.calls[1].texts.map(t => t.id).join(',') === '2'
            && r2.translations['2'] === 'FIXED:b'
            && r2.failedIds.length === 0,
            r2);
    }

    // 3 consecutive all-failure batches auto-pause
    {
        const h = makeRunnerCtx({
            translateImpl: async () => { throw new Error('LLM offline'); }
        });
        const segs = [1, 2, 3, 4].map(i => ({ id: 'x' + i, unitIndex: i, text: 'Z'.repeat(2500) }));
        const res = await h.runner.run({
            segments: segs,
            translations: {},
            failedIds: [],
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({})
        });
        check('runner auto-pauses after 3 consecutive all-failed batches',
            h.calls.length === 3
            && res.status === 'paused'
            && !!res.error
            && res.failedIds.length === 3,
            { calls: h.calls.length, status: res.status, error: res.error, failedIds: res.failedIds });
    }

    // pause() cancels active request and keeps completed translations
    {
        let releaseSecond;
        let markSecondStarted;
        const secondStarted = new Promise(r => { markSecondStarted = r; });
        const h = makeRunnerCtx({
            translateImpl: (texts, _opts, n) => {
                if (n === 1) return Promise.resolve({ translations: texts.map(t => ({ id: t.id, text: 'DONE1' })) });
                markSecondStarted();
                return new Promise(res => { releaseSecond = res; });
            }
        });
        const segs = [
            { id: '1', unitIndex: 1, text: 'A'.repeat(2500) },
            { id: '2', unitIndex: 2, text: 'B'.repeat(2500) },
            { id: '3', unitIndex: 3, text: 'C'.repeat(2500) }
        ];
        const p = h.runner.run({
            segments: segs,
            translations: {},
            failedIds: [],
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({})
        });
        await secondStarted;
        h.runner.pause(async () => ({}));
        releaseSecond({ translations: [{ id: '2', text: 'STALE2' }] });
        const res = await p;
        check('pause cancels in-flight request, ignores stale response, and preserves completed results',
            res.status === 'paused'
            && res.translations['1'] === 'DONE1'
            && !('2' in res.translations)
            && h.cancels.length === 1
            && h.calls.length === 2,
            { res, cancels: h.cancels, calls: h.calls.length });
    }

    // cancel() bumps generation and discards in-flight response
    {
        let release;
        let started;
        const pStart = new Promise(r => { started = r; });
        const h = makeRunnerCtx({
            translateImpl: () => {
                started();
                return new Promise(res => { release = res; });
            }
        });
        const p = h.runner.run({
            segments: [{ id: '1', unitIndex: 1, text: 'hi' }],
            translations: {},
            failedIds: [],
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({})
        });
        await pStart;
        h.runner.cancel(async () => ({}));
        release({ translations: [{ id: '1', text: 'STALE' }] });
        const res = await p;
        check('cancel sends cancel request, discards stale response, and reports cancelled',
            res.status === 'cancelled'
            && !('1' in res.translations)
            && h.cancels.length === 1,
            { res, cancels: h.cancels });
    }

    // Immediate run B after cancel(A) before A settles
    {
        let releaseA;
        let startedA;
        const pStartA = new Promise(r => { startedA = r; });
        const h = makeRunnerCtx({
            translateImpl: (texts, _opts, n) => {
                if (n === 1) {
                    startedA();
                    return new Promise(res => { releaseA = res; });
                }
                return Promise.resolve({ translations: texts.map(t => ({ id: t.id, text: 'B:' + t.text })) });
            }
        });
        const runA = h.runner.run({
            segments: [{ id: 'a1', unitIndex: 1, text: 'old' }],
            translations: {},
            failedIds: [],
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({})
        });
        await pStartA;
        h.runner.cancel(async () => ({}));

        const resB = await h.runner.run({
            segments: [{ id: 'b1', unitIndex: 1, text: 'new' }],
            translations: {},
            failedIds: [],
            sourceLanguage: 'en',
            targetLanguage: 'ja',
            send: async () => ({})
        });
        releaseA({ translations: [{ id: 'a1', text: 'STALE_A' }] });
        const resA = await runA;
        check('starting run B immediately after cancelling A succeeds without busy error',
            resB.status === 'done'
            && resB.translations['b1'] === 'B:new'
            && resA.status === 'cancelled'
            && !('a1' in resA.translations)
            && h.runner.isRunning() === false,
            { resA, resB, running: h.runner.isRunning() });
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
