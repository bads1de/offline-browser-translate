// Regression tests for Adaptive Cache Phase 1 (docs/adaptive-cache-requirements.md).
// Run: node tests/cache-adaptive-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  ok  ' + name); }
    else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail) console.log('      ' + String(detail));
    }
}

function createMockIdb() {
    const records = new Map();
    const indexNames = new Set(['ts', 'lastHitAt']);
    let openCount = 0;
    let putCount = 0;

    const mockDb = {
        objectStoreNames: { contains: () => true },
        transaction() {
            const tx = {
                oncomplete: null,
                onerror: null,
                objectStore() {
                    return {
                        indexNames: { contains: (n) => indexNames.has(n) },
                        put(rec) { putCount++; records.set(rec.k, { ...rec }); },
                        delete(k) { records.delete(k); },
                        clear() {
                            const r = {};
                            queueMicrotask(() => { records.clear(); if (r.onsuccess) r.onsuccess(); });
                            return r;
                        },
                        count() {
                            const r = {};
                            queueMicrotask(() => { r.result = records.size; if (r.onsuccess) r.onsuccess(); });
                            return r;
                        },
                        get(k) {
                            const r = {};
                            queueMicrotask(() => { r.result = records.get(k); if (r.onsuccess) r.onsuccess(); });
                            return r;
                        },
                        index(name) {
                            return {
                                openCursor(_range, dir) {
                                    const field = name === 'lastHitAt' ? 'lastHitAt' : 'ts';
                                    // Match real IndexedDB semantics: records whose index keyPath is
                                    // undefined are omitted from that index.
                                    const sorted = Array.from(records.values())
                                        .filter((rec) => typeof rec[field] === 'number')
                                        .sort((a, b) => {
                                            const av = a[field];
                                            const bv = b[field];
                                            return dir === 'prev' ? (bv - av) : (av - bv);
                                        });
                                    let idx = 0;
                                    const req = {};
                                    const step = () => {
                                        queueMicrotask(() => {
                                            if (idx >= sorted.length) {
                                                req.result = null;
                                            } else {
                                                const curIdx = idx;
                                                const val = sorted[idx++];
                                                req.result = {
                                                    value: val,
                                                    delete() { records.delete(val.k); },
                                                    advance(n) { idx = curIdx + n; step(); },
                                                    continue: step
                                                };
                                            }
                                            if (req.onsuccess) req.onsuccess();
                                        });
                                    };
                                    step();
                                    return req;
                                }
                            };
                        }
                    };
                }
            };
            queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
            return tx;
        }
    };

    const indexedDB = {
        open() {
            openCount++;
            const req = { result: mockDb };
            queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
            return req;
        }
    };

    return {
        indexedDB,
        records,
        getOpenCount: () => openCount,
        getPutCount: () => putCount
    };
}

function loadCacheModule(indexedDBImpl) {
    const ctx = {
        console,
        Date,
        Math,
        Map,
        Set,
        Array,
        Promise,
        indexedDB: indexedDBImpl
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('cache/store.js'), ctx);
    vm.runInContext(read('cache/cache.js'), ctx);
    return ctx;
}

// ============================================================================
// 1. Session mode stays strictly in memory (never opens or writes IndexedDB)
// ============================================================================
console.log('1. Session mode memory-only invariant (R-3):');
{
    const idb = createMockIdb();
    const c = loadCacheModule(idb.indexedDB);
    const k1 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Sign in');

    await c.cacheSetMany([[k1, 'サインイン']], { persistent: false, admission: 'all', host: 'example.com' });
    const hit = await c.cacheGetMany([k1], { persistent: false, host: 'example.com' });
    const count = await c.cacheCount({ persistent: false });
    const list = await c.cacheList({ persistent: false });

    const del = await c.cacheDeleteMany([k1], { persistent: false });
    const countAfterDel = await c.cacheCount({ persistent: false });

    check('session mode serves cached value from memory', hit.get(k1) === 'サインイン');
    check('session mode reports memory count and list', count === 1 && list.total === 1 && list.items[0].hits === 2);
    check('session mode cacheDeleteMany deletes from memory without opening IndexedDB',
        del.deleted === 1 && countAfterDel === 0);
    check('session mode never opens or writes IndexedDB',
        idb.getOpenCount() === 0 && idb.getPutCount() === 0 && idb.records.size === 0,
        `open=${idb.getOpenCount()} put=${idb.getPutCount()} size=${idb.records.size}`);
}

// ============================================================================
// 2. Adaptive admission (promote on 2nd hit / seenBeforeKeys) & long-text skip
// ============================================================================
console.log('2. Adaptive admission & long-text persistence guard:');
{
    const idb = createMockIdb();
    const c = loadCacheModule(idb.indexedDB);
    const kShort = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Settings');
    const kSeen = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Pull requests');
    const kLong = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'A'.repeat(650));

    // 1st write in adaptive mode -> stays in memory (cold), not in IDB
    await c.cacheSetMany([[kShort, '設定']], { persistent: true, admission: 'adaptive', host: 'github.com' });
    check('adaptive 1st write stays in memory and does not persist to IDB',
        idb.records.size === 0);

    // 2nd hit via cacheGetMany -> auto-promotes to hot; cacheList flushes pending metadata automatically
    const hit = await c.cacheGetMany([kShort], { persistent: true, host: 'docs.github.com' });
    const listedAfterPromote = await c.cacheList({ persistent: true });
    const persisted = idb.records.get(kShort);
    check('2nd hit promotes entry to IndexedDB with hits=2 and merged domains (flushed before cacheList)',
        hit.get(kShort) === '設定'
        && listedAfterPromote.total === 1
        && listedAfterPromote.items[0].key === kShort
        && listedAfterPromote.items[0].hits === 2
        && persisted
        && persisted.hits === 2
        && persisted.domains.includes('github.com')
        && persisted.domains.includes('docs.github.com'),
        JSON.stringify({ listedAfterPromote, persisted }));

    // seenBeforeKeys (cross-SW-restart 2nd appearance) promotes immediately on set
    await c.cacheSetMany([[kSeen, 'プルリクエスト']], {
        persistent: true,
        admission: 'adaptive',
        host: 'github.com',
        seenBeforeKeys: new Set([kSeen])
    });
    check('seenBeforeKeys promotes entry immediately to IndexedDB',
        idb.records.has(kSeen) && idb.records.get(kSeen).hits === 2);

    // Long text (>600 chars) stays memory-only even on 2nd hit or admission=all
    await c.cacheSetMany([[kLong, '長い記事本文']], { persistent: true, admission: 'all', host: 'news.example.com' });
    const longHit = await c.cacheGetMany([kLong], { persistent: true, host: 'news.example.com' });
    await c.cacheFlushMeta();
    check('long text (>600 chars) is served from memory but never persisted to IDB',
        longHit.get(kLong) === '長い記事本文' && !idb.records.has(kLong));
}

// ============================================================================
// 3. LRU + Decay eviction preserves hot entries over decayed/low-hit ones
// ============================================================================
console.log('3. LRU + Decay eviction:');
{
    const idb = createMockIdb();
    const c = loadCacheModule(idb.indexedDB);
    const now = Date.now();
    const oldDecayed = now - (75 * 24 * 60 * 60 * 1000); // 75 days ago
    const recent = now - 1000;

    const kLegacyV1 = c.cacheKey('m', 'en', 'ja', 'default', 'Legacy v1 without lastHitAt');
    const kDecayed = c.cacheKey('m', 'en', 'ja', 'default', 'Old decayed');
    const kLowHit = c.cacheKey('m', 'en', 'ja', 'default', 'One-off recent');
    const kHot = c.cacheKey('m', 'en', 'ja', 'default', 'Frequent UI label');
    const kHot2 = c.cacheKey('m', 'en', 'ja', 'default', 'Frequent UI label 2');

    idb.records.set(kLegacyV1, { k: kLegacyV1, v: 'v1旧', ts: recent - 2000 });
    idb.records.set(kDecayed, { k: kDecayed, v: '古', ts: oldDecayed, lastHitAt: oldDecayed, hits: 10, domains: [] });
    idb.records.set(kLowHit, { k: kLowHit, v: '一回', ts: recent - 500, lastHitAt: recent - 500, hits: 1, domains: [] });
    idb.records.set(kHot, { k: kHot, v: '定番1', ts: recent - 1000, lastHitAt: recent, hits: 8, domains: ['github.com'] });
    idb.records.set(kHot2, { k: kHot2, v: '定番2', ts: recent - 1000, lastHitAt: recent, hits: 5, domains: ['github.com'] });

    // Trim with cap=2 -> should evict legacy v1 (missing lastHitAt), decayed, and low-hit first, keeping kHot & kHot2
    await c._cacheTrimForTest(0, 2);
    check('eviction removes legacy v1, decayed, and low-hit entries while preserving frequent recent entries',
        !idb.records.has(kLegacyV1) && !idb.records.has(kDecayed) && !idb.records.has(kLowHit)
        && idb.records.has(kHot) && idb.records.has(kHot2),
        `remaining=${Array.from(idb.records.keys()).map(k => c.parseCacheKey(k).sourceText)}`);
}

// ============================================================================
// 4. v1 record compatibility, hits sorting, and domain search
// ============================================================================
console.log('4. v1 compatibility, hits sort, and domain search:');
{
    const idb = createMockIdb();
    const c = loadCacheModule(idb.indexedDB);
    const kV1 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Legacy v1 entry');
    const kPopular = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Popular menu');

    // Legacy v1 record has no hits / lastHitAt / domains fields
    idb.records.set(kV1, { k: kV1, v: '旧レコード', ts: 5000 });
    idb.records.set(kPopular, { k: kPopular, v: '人気メニュー', ts: 1000, lastHitAt: 4000, hits: 9, domains: ['github.com'] });

    const byHits = await c.cacheList({ sort: 'hits' });
    check('cacheList sort=hits orders by hits descending and handles v1 records',
        byHits.items.length === 2
        && byHits.items[0].key === kPopular && byHits.items[0].hits === 9
        && byHits.items[1].key === kV1 && byHits.items[1].hits === 1);

    const byDomain = await c.cacheList({ query: 'github.com' });
    check('cacheList query matches recorded domain hostname',
        byDomain.total === 1 && byDomain.items[0].key === kPopular);

    // Hitting a v1 record upgrades its hits/lastHitAt cleanly
    const got = await c.cacheGetMany([kV1], { persistent: true, host: 'reddit.com' });
    await c.cacheFlushMeta();
    const upgraded = idb.records.get(kV1);
    check('reading a v1 record increments hits and records domain',
        got.get(kV1) === '旧レコード' && upgraded.hits === 2 && upgraded.domains.includes('reddit.com'));
}

// ============================================================================ 
// 5. Lifecycle & message handler wiring for session-mode isolation (FR-1)
// ============================================================================
console.log('5. Lifecycle & message handler session-mode wiring:');
{
    const lifecycleSrc = read('background/lifecycle.js');
    const messagesSrc = read('background/messages.js');

    const startupStart = lifecycleSrc.indexOf('browserAPI.runtime.onStartup.addListener');
    const startupEnd = lifecycleSrc.indexOf('browserAPI.runtime.onInstalled.addListener', startupStart);
    const startupBlock = lifecycleSrc.slice(startupStart, startupEnd);
    check('onStartup does not wipe persistent IndexedDB when cacheMode is session',
        !startupBlock.includes('cacheClear('));

    const delStart = messagesSrc.indexOf("case 'CACHE_DELETE':");
    const delEnd = messagesSrc.indexOf("case 'SAVE_GLOSSARY':", delStart);
    const delBlock = messagesSrc.slice(delStart, delEnd);
    check('CACHE_DELETE passes persistent flag to cacheDeleteMany and cacheCount',
        delBlock.includes('cacheDeleteMany(keys, { persistent })')
        && delBlock.includes('cacheCount({ persistent })'));

    const addStart = messagesSrc.indexOf("case 'ADD_GLOSSARY_TERM':");
    const addEnd = messagesSrc.indexOf("case 'GET_GLOSSARY_INFO':", addStart);
    const addBlock = messagesSrc.slice(addStart, addEnd);
    check('ADD_GLOSSARY_TERM passes persistent flag to cacheDeleteMany and cacheCount',
        addBlock.includes('cacheDeleteMany([message.cacheKey], { persistent })')
        && addBlock.includes('cacheCount({ persistent })'));

    check('background/messages.js handles CACHE_STATS',
        messagesSrc.includes("case 'CACHE_STATS':"));
}

// ============================================================================
// 6. Session cache stats (hits, hitRate, promotions, reset on clear)
// ============================================================================
console.log('6. Session cache stats summary:');
{
    const idb = createMockIdb();
    const c = loadCacheModule(idb.indexedDB);
    const k1 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Issues');
    const k2 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Actions');

    // 1 miss + 1 cold write + 1 hit (promotes to hot) + 1 seenBefore promote
    await c.cacheGetMany([k1], { persistent: true, host: 'github.com' });
    await c.cacheSetMany([[k1, 'イシュー']], { persistent: true, admission: 'adaptive', host: 'github.com' });
    await c.cacheGetMany([k1], { persistent: true, host: 'github.com' });
    await c.cacheSetMany([[k2, 'アクション']], {
        persistent: true,
        admission: 'adaptive',
        host: 'github.com',
        seenBeforeKeys: new Set([k2])
    });
    await c.cacheFlushMeta();

    const st = await c.cacheStats({ persistent: true });
    check('cacheStats tracks storedCount, sessionHits, hitRate, and sessionPromotions',
        st.storedCount === 2
        && st.sessionLookups === 2
        && st.sessionHits === 1
        && st.hitRate === 50
        && st.sessionPromotions === 2,
        JSON.stringify(st));

    await c.cacheClear();
    const afterClear = await c.cacheStats({ persistent: true });
    check('cacheClear resets session stats counters',
        afterClear.storedCount === 0
        && afterClear.sessionLookups === 0
        && afterClear.sessionHits === 0
        && afterClear.sessionPromotions === 0
        && afterClear.hitRate === null,
        JSON.stringify(afterClear));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
