/**
 * Translation pipeline: provider calls, batching, cache, glossary and the
 * per-item fallbacks.
 *
 * Exposed as `LctBgTranslate` on the global object. Loaded by background/entry.js
 * (importScripts) and by manifest `background.scripts` for Firefox.
 */

(function (root) {
    'use strict';
    if (root.LctBgTranslate) return;
    const { browserAPI, debugLog, debugWarn, perfMark, hashString } = root.LctBgCore;
    const { detectModelProvider } = root.LctBgProviders;
    const { PROMPT_TEMPLATES, formatTextsForPrompt, buildPrompt, cleanTranslationText,
        isSuspiciousTranslation, parseTranslationResponse } = root.LctBgPrompt;
    const { callOllama, callLMStudio, callProvider, ocrPage, translatePlamoItem, translatePlainItem } = root.LctBgProviderCalls;
    const { buildGlossaryBlock, getGlossarySignature, getGlossaryExactIndex } = root.LctBgGlossary;

function isAbortError(e) {
    return !!(e && e.name === 'AbortError');
}

function throwIfAborted(signal) {
    if (!signal || !signal.aborted) return;
    const error = new Error('Translation aborted');
    error.name = 'AbortError';
    throw error;
}

// PLaMo's per-item path is batched by joining segments with newlines. Kept in
// line with the page-side batch size, and capped by characters so one very long
// stretch of text can't overflow the model's context or dilute alignment.
const PLAMO_BATCH_MAX_ITEMS = 8;
const PLAMO_BATCH_MAX_CHARS = 1200;

// PLAIN_TEXT_FORMATS comes from languages.js (shared with the UIs).
// Low-level provider HTTP calls live in background/provider-calls.js (LctBgProviderCalls).

// Resolve everything a translation run needs before any item is sent:
// provider (detected when 'auto'), the effective request format, the prompt
// templates (a saved per-format override wins over the built-in), the shared
// template variables, and whether structured JSON output is requested.
async function resolveTranslateContext(targetLanguage, settings) {
    const modelId = settings.selectedModel;
    if (!modelId) throw new Error('No model selected');

    // Detect provider if auto
    let provider = settings.provider;
    if (provider === 'auto') {
        provider = await detectModelProvider(modelId, settings);
        if (!provider) throw new Error('Could not detect model provider');
    }

    // Resolve the effective request format ('auto' -> derived from the model).
    const format = resolveRequestFormat(settings, modelId);
    const isPlainText = PLAIN_TEXT_FORMATS.has(format);
    const plamoMode = format === 'plamo' || /plamo/i.test(modelId || '');
    const formatTemplate = PROMPT_TEMPLATES[format];
    const template = (formatTemplate && (formatTemplate.system || formatTemplate.user))
        ? formatTemplate
        : PROMPT_TEMPLATES.default;

    // A per-format override (edited and saved on the options page) wins over the
    // built-in template for that format. This applies whether the format was
    // picked explicitly or reached via 'auto' detection — the override is keyed
    // by the resolved format either way.
    const override = settings.customPrompts && settings.customPrompts[format];
    const systemTemplate = (override && override.system) || template.system;
    const userTemplate = (override && override.user) || template.user;

    // Template variables shared across attempts
    const targetLangName = getLanguageName(targetLanguage);
    const sourceLangCode = (settings.sourceLanguage && settings.sourceLanguage !== 'auto')
        ? settings.sourceLanguage
        : 'en';
    const baseVars = {
        targetLanguage: targetLangName,
        sourceLang: getLanguageName(sourceLangCode),
        sourceCode: sourceLangCode.toUpperCase(),
        targetLang: targetLangName,
        targetCode: targetLanguage.toUpperCase()
    };

    // Whether to request schema-constrained JSON for this (structured) format.
    const wantJson = !!settings.useStructuredOutput && !isPlainText;

    return {
        modelId, provider, format, isPlainText, plamoMode,
        systemTemplate, userTemplate, baseVars, sourceLangCode, wantJson
    };
}

// Run one batched request for the given subset of items, returning a Map of
// id -> good translation text (suspicious/empty results are dropped).
async function requestBatch(ctx, settings, targetLanguage, items, options = {}) {
    if (ctx.plamoMode) return new Map();
    throwIfAborted(options.signal);
    // Map items to 0-indexed sequential IDs for the prompt to avoid confusing the LLM
    const mappedItems = items.map((item, index) => ({ id: index, text: item.text, originalId: item.id }));

    const vars = { ...ctx.baseVars, texts: formatTextsForPrompt(mappedItems) };
    let userPrompt = buildPrompt(ctx.userTemplate, vars);
    const systemPrompt = buildPrompt(ctx.systemTemplate, vars);

    // Prepend matching glossary terms so the model keeps proper nouns
    // consistent. Empty when the glossary is off/unmatched (prompt unchanged).
    // Skipped for plain-text formats (TranslateGemma, Hunyuan-MT): those
    // models expect a fixed prompt shape and would treat an extra instruction
    // block as text to translate. Whole-segment mappings still apply to them.
    if (!ctx.isPlainText) {
        const glossaryBlock = await buildGlossaryBlock(settings, mappedItems.map(m => m.text).join('\n'), targetLanguage, { host: options && options.host || '' });
        if (glossaryBlock) userPrompt = `${glossaryBlock}\n\n${userPrompt}`;
    }
    const llmStartTs = performance.now();
    const { content: raw, finishReason } = await callProvider(ctx.provider, settings, ctx.modelId, systemPrompt, userPrompt, ctx.wantJson, options);
    perfMark('bg.llm', performance.now() - llmStartTs, { n: items.length });
    debugLog(`[Background] Raw LLM response (first 300 chars):`, (raw || '').substring(0, 300));

    // Parse using the mapped items so it expects 0, 1, 2...
    const parseStartTs = performance.now();
    const parsed = parseTranslationResponse(raw, mappedItems, finishReason);
    perfMark('bg.parse', performance.now() - parseStartTs, { n: items.length });
    const good = new Map();
    for (const t of parsed) {
        if (t && t.text && !t.error && !isSuspiciousTranslation(t.text)) {
            // Find the original item to get its real ID
            const originalItem = mappedItems.find(m => m.id === t.id);
            if (originalItem) {
                good.set(originalItem.originalId, t.text);
            }
        }
    }
    return good;
}

// Translate one item on its own, using the format's own template with a single
// unmarked segment — the shape these models were trained on. There is no batch
// structure to parse, so the result cannot land on the wrong item.
async function requestOne(ctx, settings, targetLanguage, text, options = {}) {
    throwIfAborted(options.signal);
    if (ctx.plamoMode) {
        return await translatePlamoItem(ctx.provider, settings, ctx.modelId, text, targetLanguage, options);
    }
    const vars = { ...ctx.baseVars, texts: text };
    const { content } = await callProvider(ctx.provider, settings, ctx.modelId,
        buildPrompt(ctx.systemTemplate, vars), buildPrompt(ctx.userTemplate, vars), false, options);
    return cleanTranslationText((content || '').trim());
}

// Lightweight ring of recently translated cache-key hashes so adaptive
// admission can detect a 2nd appearance even across MV3 service-worker restarts.
const SEEN_RING_KEY = 'lctSeenCacheKeyHashes';
const SEEN_RING_MAX = 5000;
let seenRing = null;
let seenRingLoadPromise = null;

async function loadSeenRing() {
    if (seenRing) return seenRing;
    if (seenRingLoadPromise) return seenRingLoadPromise;
    seenRingLoadPromise = (async () => {
        const set = new Set();
        try {
            const store = browserAPI && browserAPI.storage && browserAPI.storage.session;
            if (store && typeof store.get === 'function') {
                const res = await store.get(SEEN_RING_KEY);
                const arr = res && res[SEEN_RING_KEY];
                if (Array.isArray(arr)) {
                    for (const h of arr.slice(-SEEN_RING_MAX)) {
                        if (typeof h === 'string') set.add(h);
                    }
                }
            }
        } catch (e) { /* session storage unavailable; keep in-memory ring */ }
        seenRing = set;
        seenRingLoadPromise = null;
        return seenRing;
    })();
    return seenRingLoadPromise;
}

function recordSeenHashes(hashes) {
    if (!seenRing || !hashes || hashes.length === 0) return;
    for (const h of hashes) {
        if (seenRing.has(h)) seenRing.delete(h);
        seenRing.add(h);
    }
    while (seenRing.size > SEEN_RING_MAX) {
        seenRing.delete(seenRing.keys().next().value);
    }
    try {
        const store = browserAPI && browserAPI.storage && browserAPI.storage.session;
        if (store && typeof store.set === 'function') {
            store.set({ [SEEN_RING_KEY]: Array.from(seenRing) }).catch(() => {});
        }
    } catch (e) { /* best-effort */ }
}

async function lookupCache({ cacheEnabled, isPersistent, host, unresolvedGroups, groups, textItems, results, translateStartTs }) {
    let cacheHitCount = 0;      // unique source strings served from cache
    let fromCacheItems = 0;     // text elements served from cache (incl. duplicates)
    let missGroups;
    if (cacheEnabled) {
        try {
            const found = await cacheGetMany(unresolvedGroups.map(g => g.key), { persistent: isPersistent, host });
            missGroups = [];
            for (const g of unresolvedGroups) {
                const cached = found.get(g.key);
                if (cached !== undefined) {
                    results.set(g.item.id, cached);
                    cacheHitCount++;
                    fromCacheItems += g.ids.length;
                } else {
                    missGroups.push(g);
                }
            }
        } catch (e) {
            debugWarn('[Background] cache read failed, translating all:', e && e.message);
            missGroups = unresolvedGroups;
        }
    } else {
        missGroups = unresolvedGroups;
    }
    debugLog(`[Background] cache: ${cacheHitCount} hit / ${missGroups.length} miss (${groups.size} unique of ${textItems.length} total)`);
    perfMark('bg.cache', performance.now() - translateStartTs, { n: textItems.length });
    return { missGroups, fromCacheItems };
}

// Attempt the batched request, retrying only the items that came back
// missing or malformed. maxOutputRetries extra attempts after the first.
async function runBatchAttempts(ctx, settings, targetLanguage, pending, results, options = {}) {
    const maxRetries = Number.isInteger(settings.maxOutputRetries) ? settings.maxOutputRetries : 2;
    for (let attempt = 0; attempt <= maxRetries && pending.length > 0; attempt++) {
        throwIfAborted(options.signal);
        let good;
        try {
            good = await requestBatch(ctx, settings, targetLanguage, pending, options);
        } catch (e) {
            if (isAbortError(e)) throw e;
            if (attempt === maxRetries) throw e; // bubble transport errors on last try
            debugWarn(`[Background] batch attempt ${attempt + 1} threw:`, e.message);
            continue;
        }
        for (const item of pending) {
            const text = good.get(item.id);
            if (text !== undefined) results.set(item.id, text);
        }
        pending = pending.filter(item => !results.has(item.id));
        if (pending.length) {
            debugWarn(`[Background] ${pending.length} item(s) malformed/missing after attempt ${attempt + 1}`);
        }
        // Nothing usable at all from a multi-item batch means the response could not
        // be aligned. Re-sending identical input to a near-deterministic model just
        // reproduces the same failure, so skip the remaining retries and let the
        // per-item fallback below resolve it.
        if (good.size === 0 && pending.length > 1) {
            debugWarn(`[Background] batch unusable - skipping remaining retries`);
            break;
        }
    }
    return pending;
}

// Stream one finished item to the caller's onPartial callback. Best-effort:
// a broken/throwing callback must never abort the translation run.
function emitPartial(onPartial, id, text) {
    if (!onPartial) return;
    try { onPartial({ id, text }); } catch (e) { /* streaming is best-effort */ }
}

// Run the PLaMo block batches, resolving what it can in `results` and
// returning the items that still need the exact per-item path.
async function runPlamoBatches(ctx, settings, targetLanguage, pending, results, onPartial, options = {}) {
    const leftover = [];
    const batchable = [];
    for (const item of pending) {
        // An item containing its own newline would break the 1 line = 1 item
        // mapping; keep those on the exact per-item path.
        (String(item.text).includes('\n') ? leftover : batchable).push(item);
    }
    const chunks = [];
    let chunk = [];
    let chunkChars = 0;
    for (const item of batchable) {
        const len = String(item.text).length;
        if (chunk.length > 0 && (chunk.length >= PLAMO_BATCH_MAX_ITEMS || chunkChars + len > PLAMO_BATCH_MAX_CHARS)) {
            chunks.push(chunk);
            chunk = [];
            chunkChars = 0;
        }
        chunk.push(item);
        chunkChars += len;
    }
    if (chunk.length) chunks.push(chunk);

    for (const group of chunks) {
        throwIfAborted(options.signal);
        const batchStartTs = performance.now();
        try {
            const text = await translatePlamoItem(ctx.provider, settings, ctx.modelId,
                group.map(i => i.text).join('\n'), targetLanguage, options);
            const lines = text.split('\n').map(l => l.trim());
            if (lines.length !== group.length) {
                debugWarn(`[Background] PLaMo batch returned ${lines.length} line(s) for ${group.length} item(s) - falling back to per-item`);
                leftover.push(...group);
                continue;
            }
            perfMark('bg.plamo_batch', performance.now() - batchStartTs, { n: group.length });
            group.forEach((item, index) => {
                const translated = lines[index];
                if (!translated || isSuspiciousTranslation(translated)) {
                    leftover.push(item);
                    return;
                }
                results.set(item.id, translated);
                emitPartial(onPartial, item.id, translated);
            });
        } catch (e) {
            if (isAbortError(e)) throw e;
            debugWarn(`[Background] PLaMo batch failed (${e.message}) - falling back to per-item`);
            leftover.push(...group);
        }
    }
    return leftover;
}

async function runPerItemFallback(ctx, settings, targetLanguage, pending, results, onPartial, options = {}) {
    debugWarn(`[Background] Falling back to per-item translation for ${pending.length} item(s)`);
    for (const item of pending) {
        throwIfAborted(options.signal);
        try {
            const text = ctx.isPlainText
                ? await requestOne(ctx, settings, targetLanguage, item.text, options)
                : await translatePlainItem(ctx.provider, settings, ctx.modelId, item.text, ctx.baseVars, options);
            if (text && !isSuspiciousTranslation(text)) {
                results.set(item.id, text);
                emitPartial(onPartial, item.id, text);
            }
        } catch (e) {
            if (isAbortError(e)) throw e;
            debugWarn(`[Background] per-item fallback failed for id ${item.id}:`, e.message);
        }
    }
}

// Persist freshly produced translations. Awaited so an MV3 service worker
// isn't torn down before the IndexedDB write commits.
async function persistResults(cacheEnabled, missGroups, results, { isPersistent = true, admission = 'adaptive', host = '' } = {}) {
    if (!cacheEnabled) return;
    const entries = [];
    for (const g of missGroups) {
        if (results.has(g.item.id)) entries.push([g.key, results.get(g.item.id)]);
    }
    if (!entries.length) return;
    let seenBeforeKeys = null;
    let newHashes = null;
    if (isPersistent && admission === 'adaptive') {
        const ring = await loadSeenRing();
        seenBeforeKeys = new Set();
        newHashes = [];
        for (const [k] of entries) {
            const h = hashString(k);
            if (ring.has(h)) seenBeforeKeys.add(k);
            newHashes.push(h);
        }
    }
    try {
        await cacheSetMany(entries, { persistent: isPersistent, admission, host, seenBeforeKeys });
        if (newHashes) recordSeenHashes(newHashes);
    } catch (e) {
        debugWarn('[Background] cache write failed:', e && e.message);
    }
}

// Observe translated short segments for personal glossary candidates (opt-in, local-only).
function observeGlossaryCandidates(cacheEnabled, settings, unresolvedGroups, results, targetLanguage, host, exactIndex) {
    if (!cacheEnabled || !settings.cacheAutoCandidates || !root.LctBgCandidates
        || typeof root.LctBgCandidates.observeTranslations !== 'function') {
        return;
    }
    const observedPairs = [];
    for (const g of unresolvedGroups) {
        if (results.has(g.item.id)) {
            observedPairs.push({ source: g.item.text, translated: results.get(g.item.id) });
        }
    }
    if (observedPairs.length === 0) return;
    const existingKeys = exactIndex ? new Set(exactIndex.keys()) : null;
    root.LctBgCandidates.observeTranslations(observedPairs, {
        targetLang: targetLanguage,
        host,
        existingGlossary: existingKeys
    }).catch(() => {});
}

// Fan each group's translation out to every member sharing its source text.
function fanOutGroupResults(groups, results) {
    for (const g of groups.values()) {
        if (!results.has(g.item.id)) continue;
        const text = results.get(g.item.id);
        for (const id of g.ids) results.set(id, text);
    }
}

async function translate(textItems, targetLanguage, settings, onPartial = null, options = {}) {
    const signal = options.signal || null;
    throwIfAborted(signal);
    const translateStartTs = performance.now();
    const ctx = await resolveTranslateContext(targetLanguage, settings);
    throwIfAborted(signal);
    const { modelId, provider, format, plamoMode, systemTemplate, userTemplate, sourceLangCode, wantJson } = ctx;

    const results = new Map();          // originalId -> final translated text

    // ---- Cache + de-duplication --------------------------------------------
    // Group items by a key capturing everything that determines the model output
    // (model, languages, prompt shape/params) plus the source text, so each unique
    // string is translated once and identical strings reuse the result across
    // batches, pages, and sessions. promptSig folds in the resolved prompt
    // templates + structured-output mode + temperature so changing any of them
    // doesn't serve stale output. When the cache is off/unavailable we key by raw
    // text, which still de-dups within the request. cacheKey/cache* come from cache/cache.js.
    const cacheEnabled = settings.cacheMode !== 'off'
        && typeof cacheGetMany === 'function' && typeof cacheKey === 'function';
    const isPersistent = settings.cacheMode === 'persistent';
    const host = typeof options.host === 'string' ? options.host : '';
    const promptSig = hashString([
        format, wantJson ? 'json' : 'plain', String(settings.temperature),
        systemTemplate, userTemplate,
        await getGlossarySignature(settings, targetLanguage)
    ].join('\u0000'));
    const keyFor = cacheEnabled
        ? (text) => cacheKey(modelId, sourceLangCode, targetLanguage, promptSig, text)
        : (text) => text;

    // key -> { key, item: representative, ids: [every originalId sharing this text] }
    const groups = new Map();
    for (const item of textItems) {
        const k = keyFor(item.text);
        const g = groups.get(k);
        if (g) g.ids.push(item.id);
        else groups.set(k, { key: k, item, ids: [item.id] });
    }

    // Whole-segment glossary matches resolve deterministically, before the cache
    // and the model — the user's explicit mapping beats both a cached LLM answer
    // and a fresh one. Not written to the cache (the lookup is cheaper than it).
    let glossaryExactCount = 0;
    const exactIndex = await getGlossaryExactIndex(settings, targetLanguage);
    if (exactIndex) {
        const exactHitTerms = [];
        for (const g of groups.values()) {
            const trimmed = g.item.text.trim();
            const direct = exactIndex.get(trimmed);
            if (direct !== undefined) {
                results.set(g.item.id, direct);
                exactHitTerms.push(trimmed);
                glossaryExactCount++;
            }
        }
        if (exactHitTerms.length && root.LctBgCandidates && typeof root.LctBgCandidates.recordGlossaryHits === 'function') {
            root.LctBgCandidates.recordGlossaryHits(exactHitTerms, { host }).catch(() => {});
        }
        if (glossaryExactCount) {
            debugLog(`[Background] glossary: ${glossaryExactCount} whole-segment match(es) resolved without the model`);
        }
    }
    const unresolvedGroups = glossaryExactCount
        ? [...groups.values()].filter(g => !results.has(g.item.id))
        : [...groups.values()];

    // Serve cache hits up front; only unresolved groups go to the model.
    const cacheLookup = await lookupCache({
        cacheEnabled, isPersistent, host, unresolvedGroups, groups, textItems, results, translateStartTs
    });
    throwIfAborted(signal);
    const missGroups = cacheLookup.missGroups;
    const fromCacheItems = cacheLookup.fromCacheItems;

    let pending = missGroups.map(g => g.item);   // representative item per unresolved group

    debugLog(`[Background] translate: provider=${provider} model=${modelId} format=${format} items=${textItems.length} json=${wantJson}`);
    if (!plamoMode) {
        pending = await runBatchAttempts(ctx, settings, targetLanguage, pending, results, options);
    }
    throwIfAborted(signal);

    // PLaMo is a plain-text model whose per-item path is its main path, so one
    // request per segment dominates page time. It translates a newline-separated
    // block in place (same order, one line per input line), so group segments
    // into a single request instead. A reply whose line count doesn't match is
    // discarded and those items fall through to the per-item loop below, so a
    // misaligned answer can never land on the wrong element.
    if (plamoMode && pending.length > 1 && settings.plainTextFallback !== false) {
        pending = await runPlamoBatches(ctx, settings, targetLanguage, pending, results, onPartial, options);
    }
    throwIfAborted(signal);

    // Per-item fallback: translate the still-failing items one at a time, with no
    // batch structure to parse. Plain-text formats need this too — they carry the
    // same [id]: markers in a batched prompt, and a dropped segment shifts the rest.
    // Each finished item is streamed to the tab immediately (onPartial) instead of
    // waiting for the whole batch.
    if (pending.length > 0 && settings.plainTextFallback !== false) {
        await runPerItemFallback(ctx, settings, targetLanguage, pending, results, onPartial, options);
    }
    throwIfAborted(signal);

    await persistResults(cacheEnabled, missGroups, results, {
        isPersistent,
        admission: settings.cacheAdmissionMode || 'adaptive',
        host
    });

    observeGlossaryCandidates(cacheEnabled, settings, unresolvedGroups, results, targetLanguage, host, exactIndex);

    fanOutGroupResults(groups, results);

    // Build the final array in original order. Items that never succeeded are
    // returned with an error so the content script keeps their original text.
    perfMark('bg.translate', performance.now() - translateStartTs, { n: textItems.length });
    const translations = textItems.map(item => results.has(item.id)
        ? { id: item.id, text: results.get(item.id) }
        : { id: item.id, error: 'translation failed' });
    return { translations, fromCache: fromCacheItems, total: textItems.length, cacheActive: cacheEnabled };
}

    root.LctBgTranslate = {
        translate,
        ocrPage,
        translatePlamoItem,
        translatePlainItem,
        callOllama,
        callLMStudio,
        callProvider
    };
})(typeof self !== 'undefined' ? self : globalThis);
