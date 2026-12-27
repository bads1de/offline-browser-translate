/**
 * Translation cache IndexedDB store.
 *
 * Owns the database schema (including the v1 -> v2 upgrade and the legacy
 * lastHitAt backfill) plus the connection and index helpers. The cache policy
 * (memory tier, adaptive admission, eviction, stats, public cache* API) lives
 * in cache/cache.js and consumes this namespace.
 *
 * Loaded in the background worker (service worker on Chrome, event-page script
 * on Firefox) before cache/cache.js.
 */
(function () {
    const DB_NAME = 'llm-translator-cache';
    const STORE = 'translations';
    const DB_VERSION = 2;

    let dbPromise = null;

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
            // block IndexedDB), reset the cached promise so the caller can
            // disable IndexedDB for this context and fall back to memory.
            req.onerror = () => { dbPromise = null; reject(req.error); };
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

    const g = (typeof self !== 'undefined') ? self
        : (typeof globalThis !== 'undefined') ? globalThis : window;
    g.LctCacheStore = { DB_NAME, STORE, DB_VERSION, openDB, openIndex };
})();
