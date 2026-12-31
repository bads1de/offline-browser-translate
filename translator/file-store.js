/**
 * IndexedDB store for whole-file translation jobs (pause/resume across reloads).
 *
 * Keeps up to MAX_JOBS records and caps total serialized size at MAX_BYTES,
 * pruning oldest entries first. Falls back safely to an in-memory Map when
 * IndexedDB is unavailable or blocked (e.g. hardened browser profiles).
 *
 * Classic script (no build, no ES modules); exposes `LctFileJobStore`.
 */
(function (root) {
    'use strict';
    if (root.LctFileJobStore) return;

    const DB_NAME = 'lct-file-jobs';
    const DB_VERSION = 1;
    const STORE = 'jobs';
    const MAX_JOBS = 12;
    const MAX_BYTES = 50 * 1024 * 1024;

    let idbDisabled = false;
    const memStore = new Map();

    function asPromise(req) {
        return new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
        });
    }

    function openDb() {
        if (idbDisabled || typeof indexedDB === 'undefined' || !indexedDB) {
            return Promise.resolve(null);
        }
        return new Promise((resolve) => {
            let req;
            try {
                req = indexedDB.open(DB_NAME, DB_VERSION);
            } catch (e) {
                idbDisabled = true;
                resolve(null);
                return;
            }
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    db.createObjectStore(STORE, { keyPath: 'id' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => {
                idbDisabled = true;
                resolve(null);
            };
        });
    }

    function estimateBytes(rec) {
        try {
            return JSON.stringify(rec).length;
        } catch (e) {
            return 0;
        }
    }

    function toMeta(rec) {
        return {
            id: rec.id,
            signature: rec.signature || '',
            name: rec.name || '',
            format: rec.format || 'txt',
            sourceLang: rec.sourceLang || 'auto',
            targetLang: rec.targetLang || '',
            rangeExpr: rec.rangeExpr || '',
            bilingual: !!rec.bilingual,
            unitCount: rec.unitCount || 0,
            totalSegments: rec.totalSegments || 0,
            doneCount: rec.doneCount || 0,
            failedCount: Array.isArray(rec.failedIds) ? rec.failedIds.length : 0,
            updatedAt: rec.updatedAt || 0,
            createdAt: rec.createdAt || rec.updatedAt || 0
        };
    }

    function pruneMemory() {
        if (memStore.size <= MAX_JOBS) {
            let total = 0;
            for (const rec of memStore.values()) total += estimateBytes(rec);
            if (total <= MAX_BYTES) return;
        }
        const sorted = [...memStore.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const kept = [];
        let total = 0;
        for (const rec of sorted) {
            const bytes = estimateBytes(rec);
            if (kept.length >= MAX_JOBS) {
                memStore.delete(rec.id);
                continue;
            }
            if (kept.length > 0 && total + bytes > MAX_BYTES) {
                memStore.delete(rec.id);
                continue;
            }
            kept.push(rec);
            total += bytes;
        }
    }

    async function pruneDb(db) {
        const tx = db.transaction(STORE, 'readonly');
        const all = (await asPromise(tx.objectStore(STORE).getAll())) || [];
        const sorted = [...all].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const doomed = [];
        let keptCount = 0;
        let totalBytes = 0;

        for (const rec of sorted) {
            const bytes = estimateBytes(rec);
            if (keptCount >= MAX_JOBS) {
                doomed.push(rec.id);
                continue;
            }
            if (keptCount > 0 && totalBytes + bytes > MAX_BYTES) {
                doomed.push(rec.id);
                continue;
            }
            keptCount++;
            totalBytes += bytes;
        }

        if (!doomed.length) return;
        const wtx = db.transaction(STORE, 'readwrite');
        const os = wtx.objectStore(STORE);
        await Promise.all(doomed.map(id => asPromise(os.delete(id))));
    }

    async function saveJob(job) {
        const now = Date.now();
        const id = (job && job.id)
            ? job.id
            : ('fjob_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 8));
        const rec = {
            ...job,
            id,
            createdAt: (job && job.createdAt) || now,
            updatedAt: now
        };
        const db = await openDb();
        if (!db) {
            memStore.set(id, rec);
            pruneMemory();
            return id;
        }
        try {
            const os = db.transaction(STORE, 'readwrite').objectStore(STORE);
            await asPromise(os.put(rec));
            await pruneDb(db);
        } catch (e) {
            idbDisabled = true;
            memStore.set(id, rec);
            pruneMemory();
        } finally {
            db.close();
        }
        return id;
    }

    async function loadJob(id) {
        if (!id) return null;
        const db = await openDb();
        if (!db) {
            return memStore.get(id) || null;
        }
        try {
            const os = db.transaction(STORE, 'readonly').objectStore(STORE);
            const rec = await asPromise(os.get(id));
            return rec || null;
        } catch (e) {
            return memStore.get(id) || null;
        } finally {
            db.close();
        }
    }

    async function deleteJob(id) {
        if (!id) return;
        memStore.delete(id);
        const db = await openDb();
        if (!db) return;
        try {
            const os = db.transaction(STORE, 'readwrite').objectStore(STORE);
            await asPromise(os.delete(id));
        } catch (e) {
            // ignore
        } finally {
            db.close();
        }
    }

    async function listJobs() {
        const db = await openDb();
        let all;
        if (!db) {
            all = [...memStore.values()];
        } else {
            try {
                const os = db.transaction(STORE, 'readonly').objectStore(STORE);
                all = (await asPromise(os.getAll())) || [];
            } catch (e) {
                all = [...memStore.values()];
            } finally {
                db.close();
            }
        }
        return all
            .map(toMeta)
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    async function findJobBySignature(signature) {
        if (!signature) return null;
        const db = await openDb();
        let all;
        if (!db) {
            all = [...memStore.values()];
        } else {
            try {
                const os = db.transaction(STORE, 'readonly').objectStore(STORE);
                all = (await asPromise(os.getAll())) || [];
            } catch (e) {
                all = [...memStore.values()];
            } finally {
                db.close();
            }
        }
        const matches = all
            .filter(rec => rec && rec.signature === signature)
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        return matches[0] || null;
    }

    root.LctFileJobStore = {
        saveJob,
        loadJob,
        deleteJob,
        listJobs,
        findJobBySignature
    };
})(typeof window !== 'undefined' ? window : globalThis);
