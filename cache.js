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
 *  - An in-memory Map (`mem`) that acts as a fast lookup layer and as the *only*
 *    store when IndexedDB is unavailable. Some hardened browsers (e.g. Mullvad /
 *    Tor-based Firefox) block IndexedDB schema creation; there the cache silently
 *    falls back to memory-only, so it still de-dups and reuses within a session
 *    even though nothing is written to disk.
 *  - IndexedDB, for persistence across sessions when the browser allows it.
 *
 * Loaded in the background context (service worker on Chrome, event-page script
 * on Firefox). Exposes its API on the global object: cacheKey, cacheGetMany,
 * cacheSetMany, cacheClear, cacheCount.
 */
(function () {
    const DB_NAME = 'llm-translator-cache';
    const STORE = 'translations';
    const DB_VERSION = 1;
    const MAX_ENTRIES = 100000;   // soft cap for IndexedDB; oldest entries trimmed when exceeded
    const MEM_MAX = 50000;        // cap for the in-memory layer (bounds RAM use)
    const SEP = String.fromCharCode(0); // NUL — cannot appear in page text

    // In-memory layer: key -> translated text. Fast hits and the fallback store.
    const mem = new Map();
    let idbDisabled = false;   // flipped on once IndexedDB proves unusable, so we
                               // stop retrying (and log-spamming) for this context.
    let dbPromise = null;
    let approxCount = null;    // in-memory entry count; avoids a COUNT on every write
    let trimInFlight = false;  // prevents concurrent over-cap trim cursors

    function memSet(k, v) {
        if (mem.has(k)) mem.delete(k); // re-insert so it counts as most-recent
        mem.set(k, v);
        if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value); // drop oldest
    }

    function openDB() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    const store = db.createObjectStore(STORE, { keyPath: 'k' });
                    store.createIndex('ts', 'ts', { unique: false });
                }
            };
            req.onsuccess = () => resolve(req.result);
            // If the DB can't be opened/upgraded (e.g. hardened browsers that
            // block IndexedDB), disable it for this context and fall back to memory.
            req.onerror = () => { dbPromise = null; idbDisabled = true; reject(req.error); };
        });
        return dbPromise;
    }

    // Composite, collision-free key (NUL-separated).
    function cacheKey(model, sourceCode, targetCode, format, text) {
        return [model || '', sourceCode || '', targetCode || '', format || '', text].join(SEP);
    }

    // Look up many keys at once. Returns a Map of key -> translated text for the
    // keys that were present. Serves from memory first, then IndexedDB for the rest;
    // IndexedDB hits are folded back into the memory layer. Never rejects — on any
    // IndexedDB error it returns whatever the memory layer had.
    function cacheGetMany(keys) {
        if (!keys || keys.length === 0) return Promise.resolve(new Map());
        const out = new Map();
        const missing = [];
        for (const key of keys) {
            if (mem.has(key)) out.set(key, mem.get(key));
            else missing.push(key);
        }
        if (missing.length === 0 || idbDisabled) return Promise.resolve(out);
        return openDB().then(db => new Promise((resolve) => {
            const store = db.transaction(STORE, 'readonly').objectStore(STORE);
            let remaining = missing.length;
            const done = () => { if (--remaining === 0) resolve(out); };
            missing.forEach((key) => {
                const r = store.get(key);
                r.onsuccess = () => { if (r.result) { out.set(key, r.result.v); memSet(key, r.result.v); } done(); };
                r.onerror = () => done();
            });
        })).catch(() => out);
    }

    // Persist many [key, value] pairs. Always written to the memory layer; also
    // written to IndexedDB when available. Never rejects — an IndexedDB failure
    // just disables it and leaves the entries in memory.
    function cacheSetMany(entries) {
        if (!entries || entries.length === 0) return Promise.resolve();
        for (const [k, v] of entries) memSet(k, v);
        if (idbDisabled) return Promise.resolve();
        const ts = Date.now();
        return openDB().then(db => new Promise((resolve, reject) => {
            const t = db.transaction(STORE, 'readwrite');
            const store = t.objectStore(STORE);
            for (const [k, v] of entries) store.put({ k, v, ts });
            t.oncomplete = () => resolve();
            t.onerror = () => reject(t.error);
        })).then(() => {
            // Run over-cap trimming asynchronously so translation responses are never
            // delayed when MAX_ENTRIES is exceeded.
            maybeTrim(entries.length).catch(() => {});
        }).catch(() => { /* transient write error; openDB.onerror handles permanent IDB disable */ });
    }

    // Evict oldest entries (by write time) when the store grows past MAX_ENTRIES.
    // Tracks the count in memory so the common path doesn't COUNT the whole store
    // on every write (only once to seed, then on the rare over-cap trim).
    function maybeTrim(added) {
        const wasUnseeded = approxCount === null;
        const seed = wasUnseeded
            ? cacheCount().then(c => (approxCount = c))
            : Promise.resolve(approxCount);
        return seed.then(() => {
            if (!wasUnseeded) approxCount += (added || 0);
            if (approxCount <= MAX_ENTRIES || trimInFlight) return;
            trimInFlight = true;
            let toDelete = approxCount - MAX_ENTRIES + Math.floor(MAX_ENTRIES * 0.1); // slack
            return openDB().then(db => new Promise((resolve) => {
                const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
                const cur = store.index('ts').openCursor();
                cur.onsuccess = () => {
                    const c = cur.result;
                    if (c && toDelete > 0) { c.delete(); toDelete--; approxCount--; c.continue(); }
                    else resolve();
                };
                cur.onerror = () => resolve();
            })).finally(() => { trimInFlight = false; });
        });
    }

    function cacheClear() {
        mem.clear();
        if (idbDisabled) return Promise.resolve();
        return openDB().then(db => new Promise((resolve, reject) => {
            const r = db.transaction(STORE, 'readwrite').objectStore(STORE).clear();
            r.onsuccess = () => { approxCount = 0; resolve(); };
            r.onerror = () => reject(r.error);
        })).catch(() => { /* memory already cleared */ });
    }

    // Entry count for display. IndexedDB count when available (authoritative, since
    // memory is a subset of it); otherwise the memory layer's size.
    function cacheCount() {
        if (idbDisabled) return Promise.resolve(mem.size);
        return openDB().then(db => new Promise((resolve, reject) => {
            const r = db.transaction(STORE, 'readonly').objectStore(STORE).count();
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
        })).catch(() => mem.size);
    }

    // Whether real cross-session persistence (IndexedDB) is usable in this browser.
    // Probes by actually opening the DB, so it detects hardened browsers that block
    // schema creation (the open fails and flips idbDisabled). Used by the UI to grey
    // out the "Keep across sessions" option where it can't work.
    function cachePersistentAvailable() {
        if (idbDisabled) return Promise.resolve(false);
        return openDB().then(() => true).catch(() => false);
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

    function matchesCacheQuery(entry, q) {
        if (!q) return true;
        return (entry.sourceText && entry.sourceText.toLowerCase().includes(q))
            || (entry.translatedText && entry.translatedText.toLowerCase().includes(q))
            || (entry.model && entry.model.toLowerCase().includes(q))
            || (entry.source && entry.source.toLowerCase().includes(q))
            || (entry.target && entry.target.toLowerCase().includes(q));
    }

    function cacheList({ query = '', limit = 50, offset = 0 } = {}) {
        const lim = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
        const off = Math.max(0, Math.floor(Number(offset) || 0));
        const q = String(query || '').trim().toLowerCase();

        const listFromMem = () => {
            const entries = Array.from(mem.entries()).reverse();
            if (!q) {
                const total = entries.length;
                const items = entries.slice(off, off + lim).map(([k, v]) => {
                    const parsed = parseCacheKey(k);
                    return { key: k, ...parsed, translatedText: v, ts: 0 };
                });
                return { items, total, hasMore: off + items.length < total };
            }
            const items = [];
            let total = 0;
            for (const [k, v] of entries) {
                const parsed = parseCacheKey(k);
                const item = { key: k, ...parsed, translatedText: v, ts: 0 };
                if (!matchesCacheQuery(item, q)) continue;
                if (total >= off && items.length < lim) items.push(item);
                total++;
            }
            return { items, total, hasMore: off + items.length < total };
        };

        if (idbDisabled) return Promise.resolve(listFromMem());

        // Fast path for unfiltered browsing: O(1) store.count() + cursor.advance(offset)
        // and stop as soon as `limit` items are collected, avoiding full-store scans.
        if (!q) {
            return openDB().then(db => new Promise((resolve) => {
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
                        done({ items, total, hasMore: off + items.length < total });
                    }
                };

                countReq.onsuccess = () => {
                    total = countReq.result || 0;
                    if (off >= total) {
                        cursorDone = true;
                    }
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
                    const parsed = parseCacheKey(rec.k);
                    items.push({ key: rec.k, ...parsed, translatedText: rec.v, ts: rec.ts || 0 });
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

        return openDB().then(db => new Promise((resolve) => {
            const store = db.transaction(STORE, 'readonly').objectStore(STORE);
            const cur = store.index('ts').openCursor(null, 'prev');
            const items = [];
            let total = 0;
            cur.onsuccess = () => {
                const c = cur.result;
                if (!c) {
                    resolve({ items, total, hasMore: off + items.length < total });
                    return;
                }
                const rec = c.value;
                const parsed = parseCacheKey(rec.k);
                const item = { key: rec.k, ...parsed, translatedText: rec.v, ts: rec.ts || 0 };
                if (matchesCacheQuery(item, q)) {
                    if (total >= off && items.length < lim) items.push(item);
                    total++;
                }
                c.continue();
            };
            cur.onerror = () => resolve(listFromMem());
        })).catch(() => listFromMem());
    }

    function cacheDeleteMany(keys) {
        const list = Array.isArray(keys)
            ? Array.from(new Set(keys.filter(k => typeof k === 'string' && k.length > 0)))
            : [];
        if (list.length === 0) return Promise.resolve({ deleted: 0 });
        let memDeleted = 0;
        for (const k of list) {
            if (mem.delete(k)) memDeleted++;
        }
        if (idbDisabled) return Promise.resolve({ deleted: memDeleted });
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
        cacheClear, cacheCount, cachePersistentAvailable,
        cacheList, cacheDeleteMany
    });
})();
