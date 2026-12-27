// cache/store.js: IndexedDB schema upgrade, v1 backfill, connection caching,
// retry after a failed open, and index fallback selection.
//
// Run: node tests/cache-store-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + JSON.stringify(detail));
    }
}

function loadStore(indexedDBImpl) {
    const ctx = { console, indexedDB: indexedDBImpl, Promise, Date, Map, Set, Array, Math, Number, String };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('cache/store.js'), ctx);
    return ctx.LctCacheStore;
}

// ---------------------------------------------------------------------------
// 1. Namespace shape
// ---------------------------------------------------------------------------
console.log('1. Namespace:');
{
    const store = loadStore({});
    check('exports constants and helpers',
        !!store
        && store.DB_NAME === 'llm-translator-cache'
        && store.STORE === 'translations'
        && store.DB_VERSION === 2
        && typeof store.openDB === 'function'
        && typeof store.openIndex === 'function',
        store && Object.keys(store));
}

// ---------------------------------------------------------------------------
// 2. Upgrade: creates indexes and backfills legacy v1 records
// ---------------------------------------------------------------------------
console.log('2. Schema upgrade and v1 backfill:');
{
    const opened = [];
    const createdIndexes = [];
    const updates = [];
    const legacyRows = [
        { k: 'v1-record', v: 'old', ts: 12345 },
        { k: 'v2-record', v: 'new', ts: 999, lastHitAt: 5000, hits: 2, domains: ['example.com'] }
    ];
    const store = {
        indexNames: { contains: () => false },
        createIndex(name) { createdIndexes.push(name); },
        openCursor() {
            const req = {};
            const rows = legacyRows.map((row) => row);
            let index = 0;
            const step = () => {
                if (index >= rows.length) {
                    req.result = null;
                    if (req.onsuccess) req.onsuccess();
                    return;
                }
                const row = rows[index++];
                const cursor = {
                    value: row,
                    update(value) { updates.push(value); },
                    continue() { step(); }
                };
                req.result = cursor;
                if (req.onsuccess) req.onsuccess();
            };
            Promise.resolve().then(step);
            return req;
        }
    };
    const db = {
        objectStoreNames: { contains: () => true },
        transaction: { objectStore: () => store }
    };
    const indexedDB = {
        open(name, version) {
            opened.push({ name, version });
            const req = {};
            Promise.resolve().then(() => {
                req.result = db;
                req.transaction = { objectStore: () => store };
                if (req.onupgradeneeded) req.onupgradeneeded();
                if (req.onsuccess) req.onsuccess();
            });
            return req;
        }
    };
    const api = loadStore(indexedDB);

    const db1 = await api.openDB();
    check('opens the expected database name and version',
        opened.length === 1
        && opened[0].name === 'llm-translator-cache'
        && opened[0].version === 2,
        opened);
    check('creates the missing ts and lastHitAt indexes',
        createdIndexes.includes('ts') && createdIndexes.includes('lastHitAt'),
        createdIndexes);
    check('backfills only the legacy record missing lastHitAt',
        updates.length === 1
        && updates[0].k === 'v1-record'
        && updates[0].lastHitAt === 12345
        && updates[0].hits === 1
        && Array.isArray(updates[0].domains),
        updates);
    check('leaves the already-migrated record untouched',
        legacyRows[1].lastHitAt === 5000
        && legacyRows[1].hits === 2
        && legacyRows[1].domains.length === 1,
        legacyRows[1]);
    const db2 = await api.openDB();
    check('reuses the cached connection on later openDB calls',
        db1 === db2 && opened.length === 1,
        { same: db1 === db2, opened: opened.length });
}

// ---------------------------------------------------------------------------
// 3. Failed open resets the cached promise so a later call can retry
// ---------------------------------------------------------------------------
console.log('3. Open failure and retry:');
{
    let attempts = 0;
    const db = { marker: 'recovered' };
    const indexedDB = {
        open() {
            attempts++;
            const req = {};
            Promise.resolve().then(() => {
                if (attempts === 1) {
                    req.error = new Error('blocked');
                    if (req.onerror) req.onerror();
                    return;
                }
                req.result = db;
                if (req.onsuccess) req.onsuccess();
            });
            return req;
        }
    };
    const api = loadStore(indexedDB);
    let rejected = null;
    try {
        await api.openDB();
    } catch (e) {
        rejected = e;
    }
    check('a failed open rejects with the IndexedDB error',
        !!rejected && rejected.message === 'blocked',
        rejected && rejected.message);
    const recovered = await api.openDB();
    check('a subsequent openDB retries and succeeds',
        recovered === db && attempts === 2,
        { recovered, attempts });
}

// ---------------------------------------------------------------------------
// 4. openIndex fallback selection
// ---------------------------------------------------------------------------
console.log('4. openIndex fallback selection:');
{
    const api = loadStore({});
    const withOnlyTs = {
        indexNames: { contains: (name) => name === 'ts' },
        index(name) { return { name }; }
    };
    check('falls back to ts when lastHitAt is missing',
        api.openIndex(withOnlyTs, 'lastHitAt', 'ts').name === 'ts');
    const withBoth = {
        indexNames: { contains: () => true },
        index(name) { return { name }; }
    };
    check('prefers the requested index when present',
        api.openIndex(withBoth, 'lastHitAt', 'ts').name === 'lastHitAt');
    const noIndexNames = {
        index(name) {
            if (name === 'missing') throw new Error('NotFound');
            return { name };
        }
    };
    check('falls back when index(open) throws',
        api.openIndex(noIndexNames, 'missing', 'ts').name === 'ts');
    check('defaults the fallback to ts',
        api.openIndex(noIndexNames, 'missing').name === 'ts');
    const direct = { index(name) { return { name }; } };
    check('works when indexNames is unavailable',
        api.openIndex(direct, 'lastHitAt', 'ts').name === 'lastHitAt');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
