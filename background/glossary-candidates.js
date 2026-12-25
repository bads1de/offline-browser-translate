/**
 * Automatic personal glossary candidate collector (Phase 2).
 *
 * Observes translated short segments locally (never leaves the device), detects
 * translation drift (multiple different translations for the same short term)
 * and repeated cross-page / high-frequency terms, and queues them for batch
 * user approval in the Options page.
 *
 * Exposed as `LctBgCandidates` on the global object. Loaded by
 * background/entry.js (importScripts) and manifest `background.scripts`.
 */
(function (root) {
    'use strict';
    if (root.LctBgCandidates) return;
    const { browserAPI } = root.LctBgCore;

    const CANDIDATES_STORAGE_KEY = 'glossaryCandidates';
    const MAX_STORED_CANDIDATES = 200;
    const MAX_IGNORED_CANDIDATES = 100;
    const MAX_DOMAINS = 5;
    const MAX_VARIANTS = 5;
    const MIN_SOURCE_LEN = 2;
    const MAX_SOURCE_LEN = 40;
    const FREQ_PROMOTE_HITS = 3;

    const STOPWORDS = new Set([
        'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'by',
        'for', 'with', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been',
        'it', 'its', 'this', 'that', 'these', 'those', 'we', 'you', 'they',
        'he', 'she', 'i', 'me', 'my', 'your', 'our', 'their', 'not', 'no', 'yes',
        'ok', 'okay', 'all', 'any', 'more', 'less', 'new', 'old', 'now', 'here',
        'there', 'up', 'down', 'out', 'off', 'over', 'back', 'next', 'prev',
        'previous', 'close', 'open', 'save', 'cancel', 'edit', 'delete', 'search',
        'home', 'menu', 'help', 'about', 'login', 'logout', 'sign in', 'sign up'
    ]);

    let cacheList = null; // Array<CandidateRecord> | null
    let loadPromise = null;

    function normalizeHost(host) {
        if (typeof host !== 'string') return '';
        return host.trim().toLowerCase();
    }

    function mergeDomains(existing, host) {
        const list = Array.isArray(existing) ? existing.slice(0, MAX_DOMAINS) : [];
        const h = normalizeHost(host);
        if (!h || list.includes(h) || list.length >= MAX_DOMAINS) return list;
        list.push(h);
        return list;
    }

    function isEligibleCandidateSource(raw) {
        if (typeof raw !== 'string') return false;
        const s = raw.trim();
        if (s.length < MIN_SOURCE_LEN || s.length > MAX_SOURCE_LEN) return false;
        if (/[\r\n\t]/.test(s)) return false;
        // Skip sentences with terminal punctuation
        if (/[。！？!?]$/.test(s) || /\.\s/.test(s)) return false;
        // Skip URLs and emails
        if (/^(https?:\/\/|www\.)/i.test(s) || /\S+@\S+\.\S+/.test(s)) return false;
        // Skip pure numbers, timestamps, percentages, or punctuation/symbols only
        if (/^[\d\s.,:%$€£¥+\-–—/\\()[\]{}|#@*~^=_<>]+$/.test(s)) return false;
        // Skip common stopwords
        if (STOPWORDS.has(s.toLowerCase())) return false;
        return true;
    }

    async function loadCandidates() {
        if (cacheList) return cacheList;
        if (loadPromise) return loadPromise;
        loadPromise = (async () => {
            try {
                const res = await browserAPI.storage.local.get(CANDIDATES_STORAGE_KEY);
                const raw = res && res[CANDIDATES_STORAGE_KEY];
                cacheList = Array.isArray(raw) ? raw : [];
            } catch (e) {
                cacheList = [];
            }
            loadPromise = null;
            return cacheList;
        })();
        return loadPromise;
    }

    function trimCandidates(list) {
        if (list.length <= MAX_STORED_CANDIDATES) return list;
        const ignored = list.filter(c => c.status === 'ignored')
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
            .slice(0, MAX_IGNORED_CANDIDATES);
        const pending = list.filter(c => c.status === 'pending')
            .sort((a, b) => (b.hits - a.hits) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
        const observing = list.filter(c => c.status === 'observing')
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

        const remainingBudget = Math.max(0, MAX_STORED_CANDIDATES - ignored.length);
        const keptPending = pending.slice(0, remainingBudget);
        const obsBudget = Math.max(0, remainingBudget - keptPending.length);
        const keptObserving = observing.slice(0, obsBudget);
        return [...keptPending, ...keptObserving, ...ignored];
    }

    async function saveCandidates(list) {
        cacheList = trimCandidates(list);
        try {
            await browserAPI.storage.local.set({ [CANDIDATES_STORAGE_KEY]: cacheList });
        } catch (e) { /* best-effort */ }
        return cacheList;
    }

    function pickBestVariant(variants) {
        if (!variants || typeof variants !== 'object') return '';
        let bestText = '';
        let bestCount = -1;
        for (const [text, count] of Object.entries(variants)) {
            if (count > bestCount) {
                bestCount = count;
                bestText = text;
            }
        }
        return bestText;
    }

    function addVariant(variants, translated) {
        const next = (variants && typeof variants === 'object') ? { ...variants } : {};
        const key = String(translated || '').trim();
        if (!key) return next;
        if (next[key]) {
            next[key] += 1;
            return next;
        }
        const keys = Object.keys(next);
        if (keys.length >= MAX_VARIANTS) {
            // Evict least-seen variant to keep record compact
            let minKey = keys[0];
            for (const k of keys) {
                if (next[k] < next[minKey]) minKey = k;
            }
            delete next[minKey];
        }
        next[key] = 1;
        return next;
    }

    // Observe freshly translated pairs and promote qualifying entries to pending.
    // pairs: Array<{ source: string, translated: string }>
    async function observeTranslations(pairs, { targetLang = '', host = '', existingGlossary = null } = {}) {
        if (!Array.isArray(pairs) || pairs.length === 0) return { updated: 0 };
        const baseTarget = String(targetLang || '').split('-')[0].toLowerCase();
        const existingSet = existingGlossary instanceof Set
            ? existingGlossary
            : (Array.isArray(existingGlossary) ? new Set(existingGlossary.map(e => Array.isArray(e) ? e[0] : e)) : null);

        const list = (await loadCandidates()).slice();
        const byKey = new Map();
        for (const rec of list) {
            byKey.set(`${rec.source}\u0000${rec.targetLang || ''}`, rec);
        }

        const now = Date.now();
        let changed = 0;

        for (const pair of pairs) {
            if (!pair || typeof pair.source !== 'string' || typeof pair.translated !== 'string') continue;
            const source = pair.source.trim();
            const translated = pair.translated.trim();
            if (!translated || !isEligibleCandidateSource(source)) continue;
            if (existingSet && existingSet.has(source)) continue;

            const mapKey = `${source}\u0000${baseTarget}`;
            let rec = byKey.get(mapKey);
            if (rec && rec.status === 'ignored') continue;

            if (!rec) {
                rec = {
                    source,
                    targetLang: baseTarget,
                    variants: addVariant(null, translated),
                    hits: 1,
                    domains: mergeDomains([], host),
                    reason: 'freq',
                    status: 'observing',
                    updatedAt: now
                };
                list.push(rec);
                byKey.set(mapKey, rec);
            } else {
                rec.variants = addVariant(rec.variants, translated);
                rec.hits = (rec.hits || 0) + 1;
                rec.domains = mergeDomains(rec.domains, host);
                rec.updatedAt = now;
            }

            const variantCount = Object.keys(rec.variants).length;
            if (variantCount >= 2) {
                rec.reason = 'drift';
                rec.status = 'pending';
            } else if (rec.hits >= FREQ_PROMOTE_HITS || rec.domains.length >= 2) {
                if (rec.reason !== 'manual') rec.reason = 'freq';
                rec.status = 'pending';
            }
            changed++;
        }

        if (changed > 0) {
            await saveCandidates(list);
        }
        return { updated: changed };
    }

    async function listPendingCandidates({ limit = 50 } = {}) {
        const list = await loadCandidates();
        const pending = list.filter(c => c.status === 'pending');
        const reasonWeight = (r) => (r === 'manual' ? 3 : (r === 'drift' ? 2 : 1));
        pending.sort((a, b) =>
            (reasonWeight(b.reason) - reasonWeight(a.reason))
            || ((b.hits || 0) - (a.hits || 0))
            || ((b.updatedAt || 0) - (a.updatedAt || 0))
        );
        const lim = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
        const items = pending.slice(0, lim).map(c => ({
            source: c.source,
            targetLang: c.targetLang || '',
            suggestedTarget: pickBestVariant(c.variants),
            variants: Object.entries(c.variants || {})
                .sort((a, b) => b[1] - a[1])
                .map(([text, count]) => ({ text, count })),
            hits: c.hits || 1,
            domains: Array.isArray(c.domains) ? c.domains : [],
            reason: c.reason || 'freq',
            updatedAt: c.updatedAt || 0
        }));
        return { items, total: pending.length };
    }

    async function dismissCandidates(sources) {
        const targets = new Set((Array.isArray(sources) ? sources : [])
            .map(s => typeof s === 'string' ? s.trim() : '')
            .filter(Boolean));
        if (targets.size === 0) return { dismissed: 0, remaining: (await listPendingCandidates()).total };
        const list = (await loadCandidates()).slice();
        const now = Date.now();
        let dismissed = 0;
        for (const rec of list) {
            if (targets.has(rec.source)) {
                rec.status = 'ignored';
                rec.updatedAt = now;
                dismissed++;
            }
        }
        if (dismissed > 0) await saveCandidates(list);
        const remaining = list.filter(c => c.status === 'pending').length;
        return { dismissed, remaining };
    }

    async function removeCandidates(sources) {
        const targets = new Set((Array.isArray(sources) ? sources : [])
            .map(s => typeof s === 'string' ? s.trim() : '')
            .filter(Boolean));
        if (targets.size === 0) return { removed: 0, remaining: (await listPendingCandidates()).total };
        const list = await loadCandidates();
        const next = list.filter(rec => !targets.has(rec.source));
        const removed = list.length - next.length;
        if (removed > 0) await saveCandidates(next);
        const remaining = next.filter(c => c.status === 'pending').length;
        return { removed, remaining };
    }

    function invalidateCandidates() {
        cacheList = null;
        loadPromise = null;
    }

    root.LctBgCandidates = {
        CANDIDATES_STORAGE_KEY,
        isEligibleCandidateSource,
        observeTranslations,
        listPendingCandidates,
        dismissCandidates,
        removeCandidates,
        invalidateCandidates
    };
})(typeof self !== 'undefined' ? self : globalThis);
