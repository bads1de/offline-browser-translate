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
        pending.sort((a, b) => {
            const byReason = reasonWeight(b.reason) - reasonWeight(a.reason);
            if (byReason !== 0) return byReason;
            const byHits = (b.hits || 0) - (a.hits || 0);
            if (byHits !== 0) return byHits;
            return (b.updatedAt || 0) - (a.updatedAt || 0);
        });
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

    // ========================================================================
    // Phase 3: Glossary usage tracking, domain profiles & stale-term pruning
    // ========================================================================

    const USAGE_STORAGE_KEY = 'glossaryUsageStats';
    const DEFAULT_STALE_DAYS = 60;
    const USAGE_FLUSH_DELAY_MS = 2000;
    let usageMap = null; // { [source]: { hits, lastUsedAt, createdAt, domains } }
    let usageLoadPromise = null;
    let usageDirty = false;
    let usageFlushTimer = null;

    async function loadUsageStats() {
        if (usageMap) return usageMap;
        if (usageLoadPromise) return usageLoadPromise;
        usageLoadPromise = (async () => {
            try {
                const res = await browserAPI.storage.local.get(USAGE_STORAGE_KEY);
                const raw = res && res[USAGE_STORAGE_KEY];
                usageMap = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? { ...raw } : {};
            } catch (e) {
                usageMap = {};
            }
            usageLoadPromise = null;
            return usageMap;
        })();
        return usageLoadPromise;
    }

    async function flushGlossaryUsage() {
        if (usageFlushTimer !== null && typeof clearTimeout === 'function') {
            clearTimeout(usageFlushTimer);
            usageFlushTimer = null;
        }
        if (!usageDirty || !usageMap) return false;
        usageDirty = false;
        try {
            await browserAPI.storage.local.set({ [USAGE_STORAGE_KEY]: usageMap });
            return true;
        } catch (e) {
            return false;
        }
    }

    function scheduleUsageFlush() {
        usageDirty = true;
        if (usageFlushTimer === null && typeof setTimeout === 'function') {
            usageFlushTimer = setTimeout(() => {
                usageFlushTimer = null;
                flushGlossaryUsage().catch(() => {});
            }, USAGE_FLUSH_DELAY_MS);
        }
    }

    async function recordGlossaryHits(sources, { host = '', now = Date.now() } = {}) {
        if (!Array.isArray(sources) || sources.length === 0) return 0;
        const stats = await loadUsageStats();
        let count = 0;
        for (const raw of sources) {
            const source = typeof raw === 'string' ? raw.trim() : '';
            if (!source) continue;
            const prev = stats[source];
            if (!prev) {
                stats[source] = {
                    hits: 1,
                    lastUsedAt: now,
                    createdAt: now,
                    domains: mergeDomains([], host)
                };
            } else {
                prev.hits = (typeof prev.hits === 'number' ? prev.hits : 0) + 1;
                prev.lastUsedAt = now;
                if (!prev.createdAt) prev.createdAt = now;
                prev.domains = mergeDomains(prev.domains, host);
            }
            count++;
        }
        if (count > 0) scheduleUsageFlush();
        return count;
    }

    async function syncGlossaryUsageBaseline(entries, { now = Date.now() } = {}) {
        if (!Array.isArray(entries) || entries.length === 0) return;
        const stats = await loadUsageStats();
        let changed = false;
        for (const entry of entries) {
            const source = Array.isArray(entry) && typeof entry[0] === 'string' ? entry[0].trim() : '';
            if (!source || stats[source]) continue;
            stats[source] = {
                hits: 0,
                lastUsedAt: 0,
                createdAt: now,
                domains: []
            };
            changed = true;
        }
        if (changed) {
            usageDirty = true;
            await flushGlossaryUsage();
        }
    }

    async function pruneGlossaryUsageStats(sources) {
        const list = Array.isArray(sources) ? sources : [];
        if (list.length === 0) return 0;
        const stats = await loadUsageStats();
        let removed = 0;
        for (const raw of list) {
            const source = typeof raw === 'string' ? raw.trim() : '';
            if (source && Object.prototype.hasOwnProperty.call(stats, source)) {
                delete stats[source];
                removed++;
            }
        }
        if (removed > 0) {
            usageDirty = true;
            await flushGlossaryUsage();
        }
        return removed;
    }

    async function getDomainProfiles(entries, { maxDomains = 12, maxTermsPerDomain = 8 } = {}) {
        const stats = await loadUsageStats();
        const activeSet = new Set(
            (Array.isArray(entries) ? entries : [])
                .map(e => Array.isArray(e) && typeof e[0] === 'string' ? e[0].trim() : '')
                .filter(Boolean)
        );
        const byDomain = new Map();
        for (const [source, st] of Object.entries(stats)) {
            if (activeSet.size > 0 && !activeSet.has(source)) continue;
            const domains = Array.isArray(st && st.domains) ? st.domains : [];
            const hits = (st && typeof st.hits === 'number') ? st.hits : 0;
            const lastUsedAt = (st && st.lastUsedAt) || 0;
            for (const d of domains) {
                let bucket = byDomain.get(d);
                if (!bucket) {
                    bucket = { domain: d, termCount: 0, totalHits: 0, lastUsedAt: 0, topTerms: [] };
                    byDomain.set(d, bucket);
                }
                bucket.termCount++;
                bucket.totalHits += hits;
                if (lastUsedAt > bucket.lastUsedAt) bucket.lastUsedAt = lastUsedAt;
                bucket.topTerms.push({ source, hits });
            }
        }
        const profiles = Array.from(byDomain.values()).map(p => ({
            domain: p.domain,
            termCount: p.termCount,
            totalHits: p.totalHits,
            lastUsedAt: p.lastUsedAt,
            topTerms: p.topTerms
                .sort((a, b) => b.hits - a.hits)
                .slice(0, maxTermsPerDomain)
                .map(t => t.source)
        }));
        profiles.sort((a, b) => (b.totalHits - a.totalHits) || (b.termCount - a.termCount));
        return profiles.slice(0, maxDomains);
    }

    async function listStaleGlossaryTerms(entries, { staleDays = DEFAULT_STALE_DAYS, now = Date.now(), limit = 100 } = {}) {
        const stats = await loadUsageStats();
        const cutoff = now - (Math.max(1, staleDays) * 24 * 60 * 60 * 1000);
        const stale = [];
        for (const entry of (Array.isArray(entries) ? entries : [])) {
            const source = Array.isArray(entry) && typeof entry[0] === 'string' ? entry[0].trim() : '';
            const target = Array.isArray(entry) && typeof entry[1] === 'string' ? entry[1] : '';
            if (!source) continue;
            const st = stats[source];
            if (!st) continue; // newly added or untracked yet — give grace period
            const last = st.lastUsedAt || 0;
            const created = st.createdAt || 0;
            const hits = typeof st.hits === 'number' ? st.hits : 0;
            const isStaleUsed = last > 0 && last < cutoff;
            const isStaleUnused = last === 0 && created > 0 && created < cutoff;
            if (isStaleUsed || isStaleUnused) {
                const refTs = last || created;
                const unusedDays = Math.floor((now - refTs) / (24 * 60 * 60 * 1000));
                stale.push({ source, target, hits, lastUsedAt: last, unusedDays });
            }
        }
        stale.sort((a, b) => (b.unusedDays - a.unusedDays) || (a.hits - b.hits));
        return stale.slice(0, limit);
    }

    async function getDomainPreferredTerms(host) {
        const h = normalizeHost(host);
        if (!h) return null;
        const stats = await loadUsageStats();
        const preferred = new Map();
        for (const [source, st] of Object.entries(stats)) {
            if (st && Array.isArray(st.domains) && st.domains.includes(h)) {
                preferred.set(source, typeof st.hits === 'number' ? st.hits : 1);
            }
        }
        return preferred.size > 0 ? preferred : null;
    }

    function invalidateUsageStats() {
        usageMap = null;
        usageLoadPromise = null;
        usageDirty = false;
    }

    root.LctBgCandidates = {
        CANDIDATES_STORAGE_KEY,
        USAGE_STORAGE_KEY,
        isEligibleCandidateSource,
        observeTranslations,
        listPendingCandidates,
        dismissCandidates,
        removeCandidates,
        invalidateCandidates,
        recordGlossaryHits,
        syncGlossaryUsageBaseline,
        pruneGlossaryUsageStats,
        getDomainProfiles,
        getDomainPreferredTerms,
        listStaleGlossaryTerms,
        flushGlossaryUsage,
        invalidateUsageStats
    };
})(typeof self !== 'undefined' ? self : globalThis);
