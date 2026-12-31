/**
 * IndexedDB store for PDF translation (FR-1 / FR-2).
 *
 * Holds raw PDF bytes (and nothing else) so the bytes fetched by the
 * background service worker can be handed to the viewer page without
 * exceeding runtime.sendMessage size limits. Shared origin (extension
 * page / service worker / moz-extension page), newest MAX_FILES kept.
 *
 * Loaded as a classic script in background/entry.js (importScripts) and the
 * viewer page; exposed as `LctPdfStore`.
 */
(function (scope) {
    'use strict';

    const DB_NAME = 'lct-pdf-translate';
    const DB_VERSION = 3;
    const STORE = 'files';
    const OCR_STORE = 'ocr';
    const TRANS_STORE = 'translations';
    const MAX_FILES = 8;
    const MAX_OCR_BYTES = 50 * 1024 * 1024;
    const MAX_TRANS_RECORDS = 30;
    const MAX_TRANS_BYTES = 50 * 1024 * 1024;

    function openDb() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    db.createObjectStore(STORE, { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains(OCR_STORE)) {
                    db.createObjectStore(OCR_STORE, { keyPath: 'key' });
                }
                if (!db.objectStoreNames.contains(TRANS_STORE)) {
                    db.createObjectStore(TRANS_STORE, { keyPath: 'key' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
        });
    }

    function store(db, mode, name = STORE) {
        return db.transaction(name, mode).objectStore(name);
    }

    function entryBytes(rec) {
        try { return JSON.stringify(rec && rec.result).length; }
        catch (e) { return 0; }
    }

    async function pruneOcr(db) {
        const all = (await asPromise(store(db, 'readonly', OCR_STORE).getAll())) || [];
        let total = all.reduce((sum, r) => sum + entryBytes(r), 0);
        if (total <= MAX_OCR_BYTES) return;
        const sorted = [...all].sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
        for (const rec of sorted) {
            if (total <= MAX_OCR_BYTES) break;
            total -= entryBytes(rec);
            await asPromise(store(db, 'readwrite', OCR_STORE).delete(rec.key));
        }
    }

    function asPromise(req) {
        return new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
        });
    }

    /** Save bytes; returns the record id (also used as the viewer URL key). */
    async function savePdf(bytes, meta) {
        const db = await openDb();
        const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        const id = (meta && meta.id) || ('pdf_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8));
        const rec = {
            id,
            bytes: data,
            size: data.byteLength,
            name: (meta && meta.name) || '',
            url: (meta && meta.url) || '',
            savedAt: Date.now()
        };
        await asPromise(store(db, 'readwrite').put(rec));
        await prune(db);
        db.close();
        return id;
    }

    /** Read a record; null when missing. */
    async function loadPdf(id) {
        const db = await openDb();
        const rec = await asPromise(store(db, 'readonly').get(id));
        db.close();
        if (!rec) return null;
        return {
            id: rec.id,
            bytes: rec.bytes,
            size: rec.size,
            name: rec.name,
            url: rec.url,
            savedAt: rec.savedAt
        };
    }

    async function deletePdf(id) {
        const db = await openDb();
        await asPromise(store(db, 'readwrite').delete(id));
        db.close();
    }

    /** All records, newest first. */
    async function listPdfs() {
        const db = await openDb();
        const all = (await asPromise(store(db, 'readonly').getAll())) || [];
        db.close();
        return all
            .map(r => ({ id: r.id, size: r.size, name: r.name, url: r.url, savedAt: r.savedAt }))
            .sort((a, b) => b.savedAt - a.savedAt);
    }

    /** Keep only the MAX_FILES most recent records. */
    async function prune(db) {
        const all = (await asPromise(store(db, 'readonly').getAll())) || [];
        if (all.length <= MAX_FILES) return;
        all.sort((a, b) => b.savedAt - a.savedAt);
        const doomed = all.slice(MAX_FILES);
        for (const r of doomed) {
            await asPromise(store(db, 'readwrite').delete(r.id));
        }
    }

    /** Parsed OCR result for one page; null on miss. */
    async function getOcr(key) {
        const db = await openDb();
        const rec = await asPromise(store(db, 'readonly', OCR_STORE).get(key));
        db.close();
        return rec ? rec.result : null;
    }

    async function putOcr(key, result) {
        const db = await openDb();
        await asPromise(store(db, 'readwrite', OCR_STORE).put({ key, result, savedAt: Date.now() }));
        await pruneOcr(db);
        db.close();
    }

    async function deleteOcr(key) {
        const db = await openDb();
        await asPromise(store(db, 'readwrite', OCR_STORE).delete(key));
        db.close();
    }

    function transEntryBytes(rec) {
        try { return JSON.stringify(rec).length; }
        catch (e) { return 0; }
    }

    async function pruneTranslations(db) {
        const all = (await asPromise(store(db, 'readonly', TRANS_STORE).getAll())) || [];
        const sorted = [...all].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const doomed = [];
        let kept = 0;
        let total = 0;
        for (const rec of sorted) {
            const bytes = transEntryBytes(rec);
            if (kept >= MAX_TRANS_RECORDS || (kept > 0 && total + bytes > MAX_TRANS_BYTES)) {
                doomed.push(rec.key);
                continue;
            }
            kept++;
            total += bytes;
        }
        for (const key of doomed) {
            await asPromise(store(db, 'readwrite', TRANS_STORE).delete(key));
        }
    }

    async function getTranslationProgress(key) {
        if (!key) return null;
        const db = await openDb();
        const rec = await asPromise(store(db, 'readonly', TRANS_STORE).get(key));
        db.close();
        return rec || null;
    }

    async function putTranslationProgress(rec) {
        if (!rec || !rec.key) return;
        const db = await openDb();
        const saved = { ...rec, updatedAt: Date.now() };
        await asPromise(store(db, 'readwrite', TRANS_STORE).put(saved));
        await pruneTranslations(db);
        db.close();
    }

    async function deleteTranslationProgress(key) {
        if (!key) return;
        const db = await openDb();
        await asPromise(store(db, 'readwrite', TRANS_STORE).delete(key));
        db.close();
    }

    async function listTranslationProgress() {
        const db = await openDb();
        const all = (await asPromise(store(db, 'readonly', TRANS_STORE).getAll())) || [];
        db.close();
        return all
            .map(r => ({
                key: r.key,
                name: r.name || '',
                pdfHash: r.pdfHash || '',
                sourceLang: r.sourceLang || 'auto',
                targetLang: r.targetLang || '',
                totalParas: r.totalParas || 0,
                doneCount: r.doneCount || 0,
                updatedAt: r.updatedAt || 0
            }))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    scope.LctPdfStore = {
        savePdf, loadPdf, deletePdf, listPdfs,
        getOcr, putOcr, deleteOcr,
        getTranslationProgress, putTranslationProgress, deleteTranslationProgress, listTranslationProgress
    };
})(typeof window !== 'undefined' ? window : globalThis);
