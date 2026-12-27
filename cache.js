/**
 * Translation cache.
 *
 * Stores translated strings keyed by the exact inputs that determine the model
 * prompt — model id + source lang + target lang + request format + source text.
 * Because the extension translates each text segment context-free, a cached hit
 * is a translation produced under identical conditions, so it can be reused both
 * later on the same page and across completely different pages/sessions.
 *
 * Two layers:
 *  - An in-memory Map (`mem`) that acts as a fast lookup layer, the sole store
 *    in `session` mode, and the fallback store when IndexedDB is unavailable.
 *    Some hardened browsers (e.g. Mullvad / Tor-based Firefox) block IndexedDB
 *    schema creation; there the cache silently falls back to memory-only.
 *  - IndexedDB, for persistence across sessions (`persistent` mode) when the
 *    browser allows it.
 *
 * Adaptive persistence (Phase 1, docs/adaptive-cache-requirements.md):
 *  - Tracks lightweight metadata (`hits`, `lastHitAt`, `domains`, `tier`) on
 *    cached entries without storing URL paths or query strings.
 *  - In `adaptive` admission mode, first-time translations stay in memory
 *    (`cold`) and auto-promote to IndexedDB (`hot`) once seen again (`hits >= 2`
 *    or across 2+ domains), while overly long one-off segments stay memory-only.
 *  - Eviction prefers decayed entries (60+ days unhit) and low-hit entries
 *    before falling back to oldest `lastHitAt` (LRU).
 *
 * Loaded in the background context (service worker on Chrome, event-page script
 * on Firefox). Exposes its API on the global object: cacheKey, parseCacheKey,
 * cacheGetMany, cacheSetMany, cacheClear, cacheCount, cachePersistentAvailable,
 * cacheList, cacheDeleteMany, cacheFlushMeta.
 */
(function () {
    const DB_NAME = 'llm-translator-cache';
    const STORE = 'translations';
    const DB_VERSION = 2;
    const MAX_ENTRIES = 100000;          // soft cap for IndexedDB; trimmed asynchronously when exceeded
    const MEM_MAX = 50000;               // cap for the in-memory layer (bounds RAM use)
    const CACHE_PERSIST_MAX_CHARS = 600; // long one-off paragraphs stay in memory only
    const CACHE_DECAY_MS = 60 * 24 * 60 * 60 * 1000; // 60 days
    const CACHE_MAX_DOMAINS = 5;
    const CACHE_SEARCH_SCAN_LIMIT = 20000;
    const META_FLUSH_BATCH = 20;
    const META_FLUSH_DELAY_MS = 2000;
    const SEP = String.fromCharCode(0);  // NUL — cannot appear in page text

    // In-memory layer: key -> { v, ts, lastHitAt, hits, domains, tier }.
    const mem = new Map();
    let idbDisabled = false;   // flipped on once IndexedDB proves unusable
    let dbPromise = null;
    let approxCount = null;    // in-memory IDB entry count; avoids a COUNT on every write
    let trimInFlight = false;  // prevents concurrent over-cap trim cursors

    // Lightweight per-session counters for the Options cache stats summary.
    let sessionLookups = 0;
    let sessionHits = 0;
    let sessionPromotions = 0;

    // Batched async metadata write-back queue for IndexedDB hits/promotions.
    const pendingMetaKeys = new Set();
    let metaFlushTimer = null;

    function normalizeHost(host) {
        if (typeof host !== 'string') return '';
        return host.trim().toLowerCase();
    }

    function mergeDomains(existing, host) {
        const list = Array.isArray(existing) ? existing.slice(0, CACHE_MAX_DOMAINS) : [];
        const h = normalizeHost(host);
        if (!h || list.includes(h)) return list;
        if (list.length >= CACHE_MAX_DOMAINS) return list;
        list.push(h);
        return list;
    }

    function memSet(k, rec) {
        if (mem.has(k)) mem.delete(k); // re-insert so it counts as most-recent
        mem.set(k, rec);
        if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value); // drop oldest
    }

    function openDB() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                let store;
                if (!db.objectStoreNames.contains(STORE)) {
                    store = db.createObjectStore(STORE, { keyPath: 'k' });
                    store.createIndex('ts', 'ts', { unique: false });
                    store.createIndex('lastHitAt', 'lastHitAt', { unique: false });
                } else if (req.transaction) {
                    store = req.transaction.objectStore(STORE);
                    if (store.indexNames && typeof store.indexNames.contains === 'function') {
                        if (!store.indexNames.contains('ts')) {
                            store.createIndex('ts', 'ts', { unique: false });
                        }
                        if (!store.indexNames.contains('lastHitAt')) {
                            store.createIndex('lastHitAt', 'lastHitAt', { unique: false });
                        }
                    }
                    // Backfill missing lastHitAt on legacy v1 records so they enter
                    // the lastHitAt index (IndexedDB omits records with undefined index keys).
                    if (typeof store.openCursor === 'function') {
                        const migrateCur = store.openCursor();
                        migrateCur.onsuccess = () => {
                            const c = migrateCur.result;
                            if (!c) return;
                            const val = c.value;
                            if (val && typeof val.lastHitAt !== 'number') {
                                val.lastHitAt = (typeof val.ts === 'number' && val.ts > 0) ? val.ts : Date.now();
                                if (typeof val.hits !== 'number' || val.hits <= 0) val.hits = 1;
                                if (!Array.isArray(val.domains)) val.domains = [];
                                c.update(val);
                            }
                            c.continue();
                        };
                    }
                }
            };
            req.onsuccess = () => resolve(req.result);
            // If the DB can't be opened/upgraded (e.g. hardened browsers that
            // block IndexedDB), disable it for this context and fall back to memory.
            req.onerror = () => { dbPromise = null; idbDisabled = true; reject(req.error); };
        });
        return dbPromise;
    }

    function openIndex(store, preferred, fallback) {
        if (store.indexNames && typeof store.indexNames.contains === 'function') {
            if (store.indexNames.contains(preferred)) return store.index(preferred);
            if (fallback && store.indexNames.contains(fallback)) return store.index(fallback);
        }
        try {
            return store.index(preferred);
        } catch (e) {
            return store.index(fallback || 'ts');
        }
    }

    // Composite, collision-free key (NUL-separated).
    function cacheKey(model, sourceCode, targetCode, format, text) {
        return [model || '', sourceCode || '', targetCode || '', format || '', text].join(SEP);
    }

    function parseCacheKey(key) {
        const s = String(key == null ? '' : key);
        const parts = s.split(SEP);
        if (parts.length < 5) {
            return { model: '', source: '', target: '', format: '', sourceText: s };
        }
        return {
            model: parts[0],
            source: parts[1],
            target: parts[2],
            format: parts[3],
            sourceText: parts.slice(4).join(SEP)
        };
    }

    function toIdbRecord(k, rec) {
        return {
            k,
            v: rec.v,
            ts: rec.ts,
            lastHitAt: rec.lastHitAt,
            hits: rec.hits,
            domains: rec.domains
        };
    }

    function cacheFlushMeta() {
        if (metaFlushTimer !== null && typeof clearTimeout === 'function') {
            clearTimeout(metaFlushTimer);
            metaFlushTimer = null;
        }
        if (pendingMetaKeys.size === 0 || idbDisabled) {
            pendingMetaKeys.clear();
            return Promise.resolve(0);
        }
        const batch = [];
        for (const k of pendingMetaKeys) {
            const rec = mem.get(k);
            if (rec && rec.tier === 'hot') batch.push([k, rec]);
        }
        pendingMetaKeys.clear();
        if (batch.length === 0) return Promise.resolve(0);
        return openDB().then(db => new Promise((resolve, reject) => {
            const t = db.transaction(STORE, 'readwrite');
            const store = t.objectStore(STORE);
            for (const [k, rec] of batch) store.put(toIdbRecord(k, rec));
            t.oncomplete = () => resolve(batch.length);
            t.onerror = () => reject(t.error);
        })).then((written) => {
            maybeTrim(0).catch(() => {});
            return written;
        }).catch(() => 0);
    }

    function queueMetaWrite(k) {
        if (idbDisabled) return;
        pendingMetaKeys.add(k);
        if (pendingMetaKeys.size >= META_FLUSH_BATCH) {
            cacheFlushMeta().catch(() => {});
            return;
        }
        if (metaFlushTimer === null && typeof setTimeout === 'function') {
            metaFlushTimer = setTimeout(() => {
                metaFlushTimer = null;
                cacheFlushMeta().catch(() => {});
            }, META_FLUSH_DELAY_MS);
        }
    }

    // Look up many keys at once. Returns a Map of key -> translated text for the
    // keys that were present. Serves from memory first, then IndexedDB when
    // persistent=true; IndexedDB hits are folded back into the memory layer.
    // Never rejects — on any IndexedDB error it returns whatever memory had.
    function cacheGetMany(keys, options = {}) {
        if (!keys || keys.length === 0) return Promise.resolve(new Map());
        const persistent = options.persistent !== false;
        const host = normalizeHost(options.host);
        const maxPersistChars = typeof options.maxPersistChars === 'number'
            ? options.maxPersistChars : CACHE_PERSIST_MAX_CHARS;
        const now = Date.now();
        const out = new Map();
        const missing = [];
        let promotedCount = 0;
        sessionLookups += keys.length;

        for (const key of keys) {
            const rec = mem.get(key);
            if (rec) {
                sessionHits++;
                rec.hits = (rec.hits || 1) + 1;
                rec.lastHitAt = now;
                rec.domains = mergeDomains(rec.domains, host);
                // Refresh LRU position in mem.
                memSet(key, rec);
                out.set(key, rec.v);
                if (persistent && !idbDisabled) {
                    if (rec.tier === 'cold') {
                        const sourceLen = parseCacheKey(key).sourceText.length;
                        if (sourceLen <= maxPersistChars && (rec.hits >= 2 || rec.domains.length >= 2)) {
                            rec.tier = 'hot';
                            promotedCount++;
                            sessionPromotions++;
                            queueMetaWrite(key);
                        }
                    } else if (rec.tier === 'hot') {
                        queueMetaWrite(key);
                    }
                }
            } else {
                missing.push(key);
            }
        }
        if (promotedCount > 0 && approxCount !== null) {
            approxCount += promotedCount;
        }
        if (missing.length === 0 || !persistent || idbDisabled) return Promise.resolve(out);
        return openDB().then(db => new Promise((resolve) => {
            const store = db.transaction(STORE, 'readonly').objectStore(STORE);
            let remaining = missing.length;
            const done = () => { if (--remaining === 0) resolve(out); };
            missing.forEach((key) => {
                const r = store.get(key);
                r.onsuccess = () => {
                    if (r.result) {
                        sessionHits++;
                        const raw = r.result;
                        const rec = {
                            v: raw.v,
                            ts: raw.ts || now,
                            lastHitAt: now,
                            hits: (typeof raw.hits === 'number' && raw.hits > 0 ? raw.hits : 1) + 1,
                            domains: mergeDomains(raw.domains, host),
                            tier: 'hot'
                        };
                        out.set(key, rec.v);
                        memSet(key, rec);
                        queueMetaWrite(key);
                    }
                    done();
                };
                r.onerror = () => done();
            });
        })).catch(() => out);
    }

    // Persist many [key, value] pairs. Always written to the memory layer; also
    // written to IndexedDB when persistent=true and admission criteria pass.
    // Never rejects — an IndexedDB failure leaves entries in memory.
    function cacheSetMany(entries, options = {}) {
        if (!entries || entries.length === 0) return Promise.resolve();
        const persistent = options.persistent !== false;
        const admission = options.admission || 'all';
        const host = normalizeHost(options.host);
        const seenBeforeKeys = options.seenBeforeKeys || null;
        const maxPersistChars = typeof options.maxPersistChars === 'number'
            ? options.maxPersistChars : CACHE_PERSIST_MAX_CHARS;
        const now = Date.now();
        const toPersist = [];

        for (const [k, v] of entries) {
            const prev = mem.get(k);
            const seenBefore = !!(seenBeforeKeys && typeof seenBeforeKeys.has === 'function' && seenBeforeKeys.has(k));
            const hits = prev ? (prev.hits || 1) + 1 : (seenBefore ? 2 : 1);
            const domains = mergeDomains(prev && prev.domains, host);
            const sourceLen = parseCacheKey(k).sourceText.length;
            const withinLength = sourceLen <= maxPersistChars;
            const allowPersist = persistent && !idbDisabled && withinLength
                && (admission !== 'adaptive' || hits >= 2 || domains.length >= 2 || seenBefore || (prev && prev.tier === 'hot'));

            const rec = {
                v,
                ts: (prev && prev.ts) || now,
                lastHitAt: now,
                hits,
                domains,
                tier: allowPersist ? 'hot' : 'cold'
            };
            if (admission === 'adaptive' && allowPersist && (!prev || prev.tier === 'cold')) {
                sessionPromotions++;
            }
            memSet(k, rec);
            if (allowPersist) toPersist.push([k, rec]);
        }

        if (toPersist.length === 0) return Promise.resolve();
        return openDB().then(db => new Promise((resolve, reject) => {
            const t = db.transaction(STORE, 'readwrite');
            const store = t.objectStore(STORE);
            for (const [k, rec] of toPersist) {
                pendingMetaKeys.delete(k);
                store.put(toIdbRecord(k, rec));
            }
            t.oncomplete = () => resolve();
            t.onerror = () => reject(t.error);
        })).then(() => {
            // Run over-cap trimming asynchronously so translation responses are never
            // delayed when MAX_ENTRIES is exceeded.
            maybeTrim(toPersist.length).catch(() => {});
        }).catch(() => { /* transient write error; openDB.onerror handles permanent IDB disable */ });
    }

    // Evict decayed and low-hit/oldest entries when the store grows past MAX_ENTRIES.
    // Tracks the count in memory so the common path doesn't COUNT the whole store
    // on every write (only once to seed, then on the rare over-cap trim).
    function maybeTrim(added, maxEntriesOverride) {
        const cap = typeof maxEntriesOverride === 'number' ? maxEntriesOverride : MAX_ENTRIES;
        const wasUnseeded = approxCount === null;
        const seed = wasUnseeded
            ? cacheCount({ persistent: true }).then(c => (approxCount = c))
            : Promise.resolve(approxCount);
        return seed.then(() => {
            if (!wasUnseeded) approxCount += (added || 0);
            if (approxCount <= cap || trimInFlight) return;
            trimInFlight = true;
            let toDelete = approxCount - cap + Math.floor(cap * 0.1); // 10% slack
            const cutoffTs = Date.now() - CACHE_DECAY_MS;
            return openDB().then(db => {
                // Pass 0: evict legacy v1 records that lack `lastHitAt` (and therefore
                // do not appear in the `lastHitAt` index) oldest-first via `ts`.
                const runLegacyPass = () => new Promise((resolve) => {
                    if (toDelete <= 0) { resolve(); return; }
                    const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
                    const idx = openIndex(store, 'ts', 'lastHitAt');
                    const cur = idx.openCursor();
                    cur.onsuccess = () => {
                        const c = cur.result;
                        if (!c || toDelete <= 0) { resolve(); return; }
                        const val = c.value || {};
                        if (typeof val.lastHitAt !== 'number') {
                            c.delete();
                            mem.delete(val.k);
                            pendingMetaKeys.delete(val.k);
                            toDelete--;
                            approxCount = Math.max(0, approxCount - 1);
                        }
                        c.continue();
                    };
                    cur.onerror = () => resolve();
                });
                // Pass 1: delete decayed (60+ days unhit) or low-hit (hits <= 1) entries oldest-first.
                const runPass = (strictLowHitOnly) => new Promise((resolve) => {
                    if (toDelete <= 0) { resolve(); return; }
                    const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
                    const idx = openIndex(store, 'lastHitAt', 'ts');
                    const cur = idx.openCursor();
                    cur.onsuccess = () => {
                        const c = cur.result;
                        if (!c || toDelete <= 0) { resolve(); return; }
                        const val = c.value || {};
                        const last = val.lastHitAt || val.ts || 0;
                        const hits = typeof val.hits === 'number' ? val.hits : 1;
                        const decayed = last > 0 && last < cutoffTs;
                        if (!strictLowHitOnly || decayed || hits <= 1) {
                            c.delete();
                            mem.delete(val.k);
                            pendingMetaKeys.delete(val.k);
                            toDelete--;
                            approxCount = Math.max(0, approxCount - 1);
                        }
                        c.continue();
                    };
                    cur.onerror = () => resolve();
                });
                return runLegacyPass().then(() => runPass(true)).then(() => runPass(false));
            }).finally(() => { trimInFlight = false; });
        });
    }

    function cacheClear() {
        mem.clear();
        pendingMetaKeys.clear();
        sessionLookups = 0;
        sessionHits = 0;
        sessionPromotions = 0;
        if (metaFlushTimer !== null && typeof clearTimeout === 'function') {
            clearTimeout(metaFlushTimer);
            metaFlushTimer = null;
        }
        if (idbDisabled) return Promise.resolve();
        return openDB().then(db => new Promise((resolve, reject) => {
            const r = db.transaction(STORE, 'readwrite').objectStore(STORE).clear();
            r.onsuccess = () => { approxCount = 0; resolve(); };
            r.onerror = () => reject(r.error);
        })).catch(() => { /* memory already cleared */ });
    }

    // Entry count for display. IndexedDB count when persistent & available;
    // otherwise the memory layer's size (never opens IDB in session mode).
    function cacheCount(options = {}) {
        const persistent = options.persistent !== false;
        if (!persistent || idbDisabled) return Promise.resolve(mem.size);
        return openDB().then(db => new Promise((resolve, reject) => {
            const r = db.transaction(STORE, 'readonly').objectStore(STORE).count();
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
        })).catch(() => mem.size);
    }

    // Lightweight cache summary for the Options stats bar.
    function cacheStats(options = {}) {
        const persistent = options.persistent !== false;
        return cacheCount({ persistent }).then((storedCount) => {
            const hitRate = sessionLookups > 0
                ? Math.round((sessionHits / sessionLookups) * 100)
                : null;
            return {
                storedCount,
                memCount: mem.size,
                sessionHits,
                sessionLookups,
                sessionPromotions,
                hitRate
            };
        });
    }

    // Whether real cross-session persistence (IndexedDB) is usable in this browser.
    function cachePersistentAvailable() {
        if (idbDisabled) return Promise.resolve(false);
        return openDB().then(() => true).catch(() => false);
    }

    function matchesCacheQuery(entry, q) {
        if (!q) return true;
        return (entry.sourceText && entry.sourceText.toLowerCase().includes(q))
            || (entry.translatedText && entry.translatedText.toLowerCase().includes(q))
            || (entry.model && entry.model.toLowerCase().includes(q))
            || (entry.source && entry.source.toLowerCase().includes(q))
            || (entry.target && entry.target.toLowerCase().includes(q))
            || (Array.isArray(entry.domains) && entry.domains.some(d => d.toLowerCase().includes(q)));
    }

    function buildListItem(k, raw) {
        const parsed = parseCacheKey(k);
        const ts = (raw && raw.ts) || 0;
        return {
            key: k,
            ...parsed,
            translatedText: raw ? raw.v : '',
            ts,
            lastHitAt: (raw && raw.lastHitAt) || ts,
            hits: (raw && typeof raw.hits === 'number' && raw.hits > 0) ? raw.hits : 1,
            domains: (raw && Array.isArray(raw.domains)) ? raw.domains : [],
            tier: (raw && raw.tier) || 'hot'
        };
    }

    function cacheList({ query = '', limit = 50, offset = 0, sort = 'recent', persistent = true } = {}) {
        const lim = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
        const off = Math.max(0, Math.floor(Number(offset) || 0));
        const q = String(query || '').trim().toLowerCase();
        const sortByHits = sort === 'hits';

        const listFromMem = () => {
            let list = Array.from(mem.entries()).reverse().map(([k, rec]) => buildListItem(k, rec));
            if (q) list = list.filter(item => matchesCacheQuery(item, q));
            if (sortByHits) {
                list.sort((a, b) => (b.hits - a.hits) || (b.lastHitAt - a.lastHitAt) || (b.ts - a.ts));
            }
            const total = list.length;
            const items = list.slice(off, off + lim);
            return { items, total, hasMore: off + items.length < total, truncated: false };
        };

        if (!persistent || idbDisabled) return Promise.resolve(listFromMem());

        // Flush pending hit-count / promotion metadata before reading IndexedDB so
        // the cache browser immediately reflects recently promoted hot entries.
        const ready = pendingMetaKeys.size > 0 ? cacheFlushMeta().catch(() => 0) : Promise.resolve(0);

        // Fast path for unfiltered recent browsing: O(1) store.count() + cursor.advance(offset)
        // and stop as soon as `limit` items are collected, avoiding full-store scans.
        if (!q && !sortByHits) {
            return ready.then(() => openDB()).then(db => new Promise((resolve) => {
                const store = db.transaction(STORE, 'readonly').objectStore(STORE);
                const countReq = store.count();
                const items = [];
                let total = null;
                let cursorDone = false;
                let resolved = false;
                let advanced = false;
                let skipped = 0;

                const done = (result) => {
                    if (resolved) return;
                    resolved = true;
                    resolve(result);
                };
                const maybeFinish = () => {
                    if (total !== null && cursorDone) {
                        done({ items, total, hasMore: off + items.length < total, truncated: false });
                    }
                };

                countReq.onsuccess = () => {
                    total = countReq.result || 0;
                    if (off >= total) cursorDone = true;
                    maybeFinish();
                };
                countReq.onerror = () => done(listFromMem());

                const cur = store.index('ts').openCursor(null, 'prev');
                cur.onsuccess = () => {
                    if (cursorDone || resolved) return;
                    const c = cur.result;
                    if (!c) {
                        cursorDone = true;
                        maybeFinish();
                        return;
                    }
                    if (off > 0 && !advanced) {
                        advanced = true;
                        if (typeof c.advance === 'function') {
                            c.advance(off);
                            return;
                        }
                    }
                    if (typeof c.advance !== 'function' && skipped < off) {
                        skipped++;
                        c.continue();
                        return;
                    }
                    const rec = c.value;
                    items.push(buildListItem(rec.k, rec));
                    if (items.length >= lim) {
                        cursorDone = true;
                        maybeFinish();
                        return;
                    }
                    c.continue();
                };
                cur.onerror = () => done(listFromMem());
            })).catch(() => listFromMem());
        }

        // Filtered or hits-sorted scan with bounded scan limit so large stores stay responsive.
        return ready.then(() => openDB()).then(db => new Promise((resolve) => {
            const store = db.transaction(STORE, 'readonly').objectStore(STORE);
            const cur = store.index('ts').openCursor(null, 'prev');
            const matched = [];
            let scanned = 0;
            let truncated = false;
            cur.onsuccess = () => {
                const c = cur.result;
                if (!c || scanned >= CACHE_SEARCH_SCAN_LIMIT) {
                    if (c && scanned >= CACHE_SEARCH_SCAN_LIMIT) truncated = true;
                    if (sortByHits) {
                        matched.sort((a, b) => (b.hits - a.hits) || (b.lastHitAt - a.lastHitAt) || (b.ts - a.ts));
                    }
                    const total = matched.length;
                    const items = matched.slice(off, off + lim);
                    resolve({ items, total, hasMore: off + items.length < total, truncated });
                    return;
                }
                scanned++;
                const rec = c.value;
                const item = buildListItem(rec.k, rec);
                if (matchesCacheQuery(item, q)) matched.push(item);
                c.continue();
            };
            cur.onerror = () => resolve(listFromMem());
        })).catch(() => listFromMem());
    }

    function cacheDeleteMany(keys, options = {}) {
        const persistent = options.persistent !== false;
        const list = Array.isArray(keys)
            ? Array.from(new Set(keys.filter(k => typeof k === 'string' && k.length > 0)))
            : [];
        if (list.length === 0) return Promise.resolve({ deleted: 0 });
        let memDeleted = 0;
        for (const k of list) {
            pendingMetaKeys.delete(k);
            if (mem.delete(k)) memDeleted++;
        }
        if (!persistent || idbDisabled) return Promise.resolve({ deleted: memDeleted });
        return openDB().then(db => new Promise((resolve, reject) => {
            const t = db.transaction(STORE, 'readwrite');
            const store = t.objectStore(STORE);
            for (const k of list) store.delete(k);
            t.oncomplete = () => {
                if (approxCount !== null) approxCount = Math.max(0, approxCount - list.length);
                resolve({ deleted: list.length });
            };
            t.onerror = () => reject(t.error);
        })).catch(() => ({ deleted: list.length }));
    }

    const g = (typeof self !== 'undefined') ? self
        : (typeof globalThis !== 'undefined') ? globalThis : window;
    Object.assign(g, {
        cacheKey, parseCacheKey, cacheGetMany, cacheSetMany,
        cacheClear, cacheCount, cacheStats, cachePersistentAvailable,
        cacheList, cacheDeleteMany, cacheFlushMeta,
        _cacheTrimForTest: maybeTrim
    });
})();
