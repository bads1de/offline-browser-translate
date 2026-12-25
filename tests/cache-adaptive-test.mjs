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
                                    const sorted = Array.from(records.values()).sort((a, b) => {
                                        const av = a[field] ?? a.ts ?? 0;
                                        const bv = b[field] ?? b.ts ?? 0;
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
    vm.runInContext(read('cache.js'), ctx);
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

    check('session mode serves cached value from memory', hit.get(k1) === 'サインイン');
    check('session mode reports memory count and list', count === 1 && list.total === 1 && list.items[0].hits === 2);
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

    // 2nd hit via cacheGetMany -> auto-promotes to hot and flushes to IDB
    const hit = await c.cacheGetMany([kShort], { persistent: true, host: 'docs.github.com' });
    await c.cacheFlushMeta();
    const persisted = idb.records.get(kShort);
    check('2nd hit promotes entry to IndexedDB with hits=2 and merged domains',
        hit.get(kShort) === '設定'
        && persisted
        && persisted.hits === 2
        && persisted.domains.includes('github.com')
        && persisted.domains.includes('docs.github.com'),
        JSON.stringify(persisted));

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

    const kDecayed = c.cacheKey('m', 'en', 'ja', 'default', 'Old decayed');
    const kLowHit = c.cacheKey('m', 'en', 'ja', 'default', 'One-off recent');
    const kHot = c.cacheKey('m', 'en', 'ja', 'default', 'Frequent UI label');
    const kHot2 = c.cacheKey('m', 'en', 'ja', 'default', 'Frequent UI label 2');

    idb.records.set(kDecayed, { k: kDecayed, v: '古', ts: oldDecayed, lastHitAt: oldDecayed, hits: 10, domains: [] });
    idb.records.set(kLowHit, { k: kLowHit, v: '一回', ts: recent - 500, lastHitAt: recent - 500, hits: 1, domains: [] });
    idb.records.set(kHot, { k: kHot, v: '定番1', ts: recent - 1000, lastHitAt: recent, hits: 8, domains: ['github.com'] });
    idb.records.set(kHot2, { k: kHot2, v: '定番2', ts: recent - 1000, lastHitAt: recent, hits: 5, domains: ['github.com'] });

    // Trim with cap=2 -> should evict decayed and low-hit first, keeping kHot & kHot2
    await c._cacheTrimForTest(0, 2);
    check('eviction removes decayed and low-hit entries while preserving frequent recent entries',
        !idb.records.has(kDecayed) && !idb.records.has(kLowHit) && idb.records.has(kHot) && idb.records.has(kHot2),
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

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
