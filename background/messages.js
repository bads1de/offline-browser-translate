/**
 * Runtime message router for every feature that talks to the background.
 *
 * Exposed as `LctBgMessages` on the global object. Loaded by background/entry.js
 * (importScripts) and by manifest `background.scripts` for Firefox.
 */

(function (root) {
    'use strict';
    if (root.LctBgMessages) return;
    const { browserAPI, debugLog, makePartialReporter } = root.LctBgCore;
    const { getSettings, saveSettings } = root.LctBgSettings;
    const { detectProviders, listModels, detectModelProvider, getModelContextLength, getLMStudioModelState,
        autoDetectAndSelectModel } = root.LctBgProviders;
    const { GLOSSARY_KEY, GLOSSARY_META_KEY, GLOSSARY_PREVIEW_MAX, loadGlossary,
        invalidateGlossary } = root.LctBgGlossary;
    const { translate, ocrPage } = root.LctBgTranslate;
    const { syncContentScriptRegistration } = root.LctBgContent;
    const { getPlayerCaptionsFromPage, captureCaptionsViaPlayer, fetchTimedtextInPage } = root.LctBgCaptions;
    const { probePdf, fetchPdf } = root.LctBgPdf;
    const { syncPdfRedirectRules, openOriginalPdf } = root.LctBgPdfRedirect || {};

// Optional requestId -> AbortController registry for cancellable TRANSLATE
// requests. Requests without a requestId never register and behave as before.
const activeTranslateControllers = new Map();

browserAPI.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // console.log('[Background] Received message:', message.type);

    (async () => {
        try {
            const settings = await getSettings();

            switch (message.type) {
                case 'GET_SETTINGS':
                    sendResponse({ settings });
                    break;

                case 'SAVE_SETTINGS':
                    const saved = await saveSettings(message.settings);
                    sendResponse({ settings: saved });
                    break;

                case 'DETECT_PROVIDERS':
                    const providers = await detectProviders(
                        settings.ollamaUrl,
                        settings.lmstudioUrl,
                        settings.provider
                    );
                    sendResponse(providers);
                    break;

                case 'LIST_MODELS':
                    // Pass forceRefresh to bypass cache when user clicks refresh
                    const models = await listModels(settings, !message.forceRefresh);
                    sendResponse({ models });
                    break;

                case 'SYNC_CONTENT_SCRIPT': {
                    // Register or unregister based on the *current* settings, so
                    // callers only have to save their setting and ask for a sync.
                    const registered = await syncContentScriptRegistration();
                    // Context menu items also depend on settings (image
                    // translation), so rebuild them alongside the registration.
                    const lifecycle = root.LctBgLifecycle;
                    if (lifecycle && typeof lifecycle.ensureContextMenus === 'function') {
                        try {
                            await lifecycle.ensureContextMenus(settings);
                        } catch (e) {
                            debugLog('[Background] Context menu sync failed:', e);
                        }
                    }
                    sendResponse({ ok: true, registered });
                    break;
                }

                case 'ADD_AUTO_TRANSLATE_NEVER_SITE': {
                    // Sent from the on-page widget's "Ignore site" button.
                    const host = typeof message.hostname === 'string' ? message.hostname.trim().toLowerCase() : '';
                    if (!host) {
                        sendResponse({ ok: false });
                        break;
                    }
                    const current = await getSettings();
                    const sites = Array.isArray(current.autoTranslateNeverSites)
                        ? [...current.autoTranslateNeverSites]
                        : [];
                    if (!sites.includes(host)) sites.push(host);
                    await saveSettings({ autoTranslateNeverSites: sites });
                    sendResponse({ ok: true, sites });
                    break;
                }

                case 'GET_MODEL_STATE': {
                    if (!settings.selectedModel) { sendResponse({ state: null }); break; }
                    const provider = await detectModelProvider(settings.selectedModel, settings);
                    if (provider !== 'lmstudio') { sendResponse({ state: null }); break; }
                    const state = await getLMStudioModelState(settings.lmstudioUrl, settings.selectedModel);
                    sendResponse({ state });
                    break;
                }

                case 'GET_MODEL_CONTEXT': {
                    const modelId = message.modelId || settings.pdfOcrModel || settings.selectedModel || '';
                    if (!modelId) { sendResponse({ contextLength: null }); break; }
                    let provider = await detectModelProvider(modelId, settings);
                    if (!provider) provider = settings.provider === 'ollama' ? 'ollama' : 'lmstudio';
                    const contextLength = await getModelContextLength(modelId, provider, settings);
                    sendResponse({ contextLength });
                    break;
                }

                case 'GET_PLAYER_CAPTIONS': {
                    try {
                        const tabId = sender && sender.tab && sender.tab.id;
                        const payload = await getPlayerCaptionsFromPage(tabId);
                        sendResponse(payload);
                    } catch (e) {
                        sendResponse({ error: e && e.message || String(e) });
                    }
                    break;
                }

                case 'CAPTURE_PLAYER_CAPTIONS': {
                    try {
                        const tabId = sender && sender.tab && sender.tab.id;
                        const responses = await captureCaptionsViaPlayer(tabId, message.track || null);
                        sendResponse({ ok: responses.length > 0, responses });
                    } catch (e) {
                        sendResponse({ ok: false, responses: [], error: e && e.message || String(e) });
                    }
                    break;
                }

                case 'FETCH_TIMEDTEXT': {
                    try {
                        const tabId = sender && sender.tab && sender.tab.id;
                        const payload = await fetchTimedtextInPage(tabId, message.url);
                        sendResponse(payload);
                    } catch (e) {
                        sendResponse({ ok: false, status: 0, text: '', error: e && e.message || String(e) });
                    }
                    break;
                }

                case 'PROBE_PDF': {
                    // FR-12: HEAD-probe a URL so the popup can show the PDF button
                    // on extensionless URLs that serve application/pdf.
                    sendResponse(await probePdf(message.url));
                    break;
                }

                case 'FETCH_PDF': {
                    // FR-1: fetch the PDF bytes with the activeTab grant (invoked
                    // from the popup click) and park them in IndexedDB for the
                    // viewer page. Never send bytes back through the message.
                    sendResponse(await fetchPdf(message.url, message.name, { fromRedirect: !!message.fromRedirect }));
                    break;
                }

                case 'SYNC_PDF_REDIRECT': {
                    if (typeof syncPdfRedirectRules === 'function') {
                        sendResponse(await syncPdfRedirectRules());
                    } else {
                        sendResponse({ ok: false, enabled: false, mode: 'unsupported' });
                    }
                    break;
                }

                case 'OPEN_ORIGINAL_PDF': {
                    if (typeof openOriginalPdf === 'function') {
                        const tabId = sender && sender.tab && sender.tab.id;
                        sendResponse(await openOriginalPdf(message.url, { tabId, sameTab: !!message.sameTab }));
                    } else {
                        sendResponse({ ok: false, error: 'Redirect module unavailable' });
                    }
                    break;
                }


                case 'TRANSLATE': {
                    const requestId = typeof message.requestId === 'string' ? message.requestId : '';
                    const controller = requestId ? new AbortController() : null;
                    if (controller) activeTranslateControllers.set(requestId, controller);
                    try {
                        // Pass sourceLanguage for TranslateGemma support
                        let settingsWithSource = {
                            ...settings,
                            sourceLanguage: message.sourceLanguage || settings.sourceLanguage || 'en'
                        };

                        // WARNING LOG: Check if source language is missing or 'auto'
                        if (!settingsWithSource.sourceLanguage || settingsWithSource.sourceLanguage === 'auto') {
                            console.warn('[Background] WARNING: Source language is "auto" or missing. Some models (like TranslateGemma) require a specific source language code to function correctly.');
                        }

                        // Auto-detect model if none selected (e.g., fresh install, providers not ready at install time)
                        if (!settingsWithSource.selectedModel) {
                            await autoDetectAndSelectModel();
                            const refreshed = await getSettings();
                            settingsWithSource = {
                                ...settingsWithSource,
                                selectedModel: refreshed.selectedModel,
                                provider: refreshed.provider,
                                requestFormat: refreshed.requestFormat
                            };
                        }

                        let host = '';
                        try {
                            const rawUrl = sender && sender.tab && sender.tab.url;
                            if (typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl)) {
                                host = new URL(rawUrl).hostname.toLowerCase();
                            }
                        } catch (e) { /* ignore malformed URL */ }
                        const translateOptions = controller
                            ? { signal: controller.signal, host }
                            : { host };
                        const result = await translate(
                            message.texts,
                            message.targetLanguage,
                            settingsWithSource,
                            message.silentPartials ? null : makePartialReporter(sender),
                            translateOptions
                        );
                        sendResponse({
                            translations: result.translations,
                            fromCache: result.fromCache,
                            total: result.total,
                            cacheActive: result.cacheActive
                        });
                    } catch (e) {
                        if (e && e.name === 'AbortError') {
                            sendResponse({ error: 'Translation aborted' });
                        } else {
                            throw e;
                        }
                    } finally {
                        if (controller && activeTranslateControllers.get(requestId) === controller) {
                            activeTranslateControllers.delete(requestId);
                        }
                    }
                    break;
                }

                case 'CANCEL_TRANSLATE': {
                    const requestId = typeof message.requestId === 'string' ? message.requestId : '';
                    const controller = requestId ? activeTranslateControllers.get(requestId) : null;
                    if (controller) controller.abort();
                    sendResponse({ ok: !!controller });
                    break;
                }

                case 'OCR_PAGE': {
                    try {
                        const ocrResult = await ocrPage({
                            imageBase64: message.imageBase64,
                            mimeType: message.mimeType,
                            prompt: message.prompt,
                            maxTokens: message.maxTokens
                        }, settings);
                        sendResponse({ ok: true, content: ocrResult.content, finishReason: ocrResult.finishReason });
                    } catch (e) {
                        sendResponse({ ok: false, error: (e && e.message) || String(e) });
                    }
                    break;
                }

                case 'CLEAR_CACHE':
                    try {
                        await cacheClear();
                        sendResponse({ ok: true });
                    } catch (e) {
                        sendResponse({ ok: false, error: e && e.message });
                    }
                    break;

                case 'CACHE_COUNT':
                    try {
                        const persistent = settings.cacheMode !== 'session';
                        sendResponse({ count: await cacheCount({ persistent }) });
                    } catch (e) {
                        sendResponse({ count: 0, error: e && e.message });
                    }
                    break;

                case 'CACHE_STATS':
                    try {
                        const persistent = settings.cacheMode !== 'session';
                        const stats = typeof cacheStats === 'function'
                            ? await cacheStats({ persistent })
                            : {
                                storedCount: await cacheCount({ persistent }),
                                memCount: 0,
                                sessionHits: 0,
                                sessionLookups: 0,
                                sessionPromotions: 0,
                                hitRate: null
                            };
                        sendResponse({ ok: true, mode: settings.cacheMode || 'off', ...stats });
                    } catch (e) {
                        sendResponse({
                            ok: false,
                            mode: settings.cacheMode || 'off',
                            storedCount: 0,
                            memCount: 0,
                            sessionHits: 0,
                            sessionLookups: 0,
                            sessionPromotions: 0,
                            hitRate: null,
                            error: e && e.message
                        });
                    }
                    break;

                case 'CACHE_BACKEND':
                    try {
                        sendResponse({ persistent: await cachePersistentAvailable() });
                    } catch (e) {
                        sendResponse({ persistent: false, error: e && e.message });
                    }
                    break;

                case 'CACHE_LIST':
                    try {
                        const persistent = settings.cacheMode !== 'session';
                        const result = await cacheList({
                            query: message.query,
                            limit: message.limit,
                            offset: message.offset,
                            sort: message.sort,
                            persistent
                        });
                        sendResponse({ ok: true, ...result });
                    } catch (e) {
                        sendResponse({ ok: false, items: [], total: 0, hasMore: false, error: e && e.message });
                    }
                    break;

                case 'CACHE_DELETE':
                    try {
                        const persistent = settings.cacheMode !== 'session';
                        const keys = Array.isArray(message.keys) ? message.keys : [];
                        const res = await cacheDeleteMany(keys, { persistent });
                        sendResponse({ ok: true, deleted: res.deleted, count: await cacheCount({ persistent }) });
                    } catch (e) {
                        sendResponse({ ok: false, deleted: 0, error: e && e.message });
                    }
                    break;

                case 'SAVE_GLOSSARY': {
                    // entries: Array<[source, target]> already parsed by the options page.
                    const entries = Array.isArray(message.entries) ? message.entries : [];
                    const meta = {
                        name: typeof message.name === 'string' ? message.name : '',
                        // Target language declared by a '#target: xx' line in the
                        // TSV; '' means the glossary applies to any target language.
                        target: typeof message.target === 'string' ? message.target.split('-')[0].toLowerCase() : '',
                        loadedAt: Date.now()
                    };
                    await browserAPI.storage.local.set({ [GLOSSARY_KEY]: entries, [GLOSSARY_META_KEY]: meta });
                    invalidateGlossary();
                    if (root.LctBgCandidates && typeof root.LctBgCandidates.syncGlossaryUsageBaseline === 'function') {
                        await root.LctBgCandidates.syncGlossaryUsageBaseline(entries);
                    }
                    // Glossary changes the output for the same source text — drop stale cache.
                    if (typeof cacheClear === 'function') await cacheClear();
                    sendResponse({ ok: true, count: entries.length });
                    break;
                }

                case 'ADD_GLOSSARY_TERM': {
                    try {
                        const source = typeof message.source === 'string' ? message.source.trim() : '';
                        const target = typeof message.target === 'string' ? message.target.trim() : '';
                        if (!source) {
                            sendResponse({ ok: false, error: 'Source term is required' });
                            break;
                        }
                        const current = await loadGlossary();
                        const next = Array.isArray(current) ? current.map(([s, tr]) => [s, tr]) : [];
                        const idx = next.findIndex(([s]) => s === source);
                        const updated = idx !== -1;
                        if (updated) next[idx] = [source, target];
                        else next.push([source, target]);
                        let existingMeta = null;
                        try {
                            const stored = await browserAPI.storage.local.get(GLOSSARY_META_KEY);
                            existingMeta = stored && stored[GLOSSARY_META_KEY] ? stored[GLOSSARY_META_KEY] : null;
                        } catch (e) { /* keep default meta */ }
                        const meta = {
                            name: (existingMeta && typeof existingMeta.name === 'string' && existingMeta.name)
                                ? existingMeta.name : 'cache quick-fix',
                            target: (existingMeta && typeof existingMeta.target === 'string')
                                ? existingMeta.target : '',
                            loadedAt: Date.now()
                        };
                        await browserAPI.storage.local.set({ [GLOSSARY_KEY]: next, [GLOSSARY_META_KEY]: meta });
                        invalidateGlossary();
                        const persistent = settings.cacheMode !== 'session';
                        if (typeof message.cacheKey === 'string' && message.cacheKey && typeof cacheDeleteMany === 'function') {
                            await cacheDeleteMany([message.cacheKey], { persistent });
                        }
                        const countAfterCache = typeof cacheCount === 'function' ? await cacheCount({ persistent }) : undefined;
                        sendResponse({ ok: true, count: next.length, updated, cacheCount: countAfterCache });
                    } catch (e) {
                        sendResponse({ ok: false, error: e && e.message });
                    }
                    break;
                }

                case 'GET_GLOSSARY_INFO': {
                    const entries = await loadGlossary();
                    let meta = null;
                    try {
                        const result = await browserAPI.storage.local.get(GLOSSARY_META_KEY);
                        meta = result[GLOSSARY_META_KEY] || null;
                    } catch (e) { /* meta is cosmetic — count/preview still work */ }
                    sendResponse({
                        count: entries.length,
                        name: meta && meta.name || '',
                        target: meta && meta.target || '',
                        loadedAt: meta && meta.loadedAt || null,
                        // First rows only: enough to eyeball the dictionary without
                        // shipping tens of thousands of pairs to the options page.
                        preview: entries.slice(0, GLOSSARY_PREVIEW_MAX)
                    });
                    break;
                }

                case 'GET_GLOSSARY_ENTRIES': {
                    // Full dictionary, for the inline editor. GET_GLOSSARY_INFO's
                    // preview is truncated and must never be used as the editor's
                    // working copy — saving it back would drop every term past
                    // GLOSSARY_PREVIEW_MAX.
                    const entries = await loadGlossary();
                    let meta = null;
                    try {
                        const result = await browserAPI.storage.local.get(GLOSSARY_META_KEY);
                        meta = result[GLOSSARY_META_KEY] || null;
                    } catch (e) { /* meta is cosmetic */ }
                    sendResponse({
                        entries,
                        name: meta && meta.name || '',
                        target: meta && meta.target || ''
                    });
                    break;
                }

                case 'CLEAR_GLOSSARY':
                    await browserAPI.storage.local.remove([GLOSSARY_KEY, GLOSSARY_META_KEY]);
                    invalidateGlossary();
                    if (typeof cacheClear === 'function') await cacheClear();
                    sendResponse({ ok: true });
                    break;

                case 'GLOSSARY_CANDIDATES_LIST': {
                    try {
                        if (!root.LctBgCandidates) {
                            sendResponse({ ok: true, items: [], total: 0 });
                            break;
                        }
                        const res = await root.LctBgCandidates.listPendingCandidates({ limit: message.limit });
                        sendResponse({ ok: true, ...res });
                    } catch (e) {
                        sendResponse({ ok: false, items: [], total: 0, error: e && e.message });
                    }
                    break;
                }

                case 'GLOSSARY_CANDIDATES_APPLY': {
                    try {
                        const rawEntries = Array.isArray(message.entries) ? message.entries : [];
                        const cleaned = [];
                        for (const item of rawEntries) {
                            const source = item && typeof item.source === 'string' ? item.source.trim() : '';
                            const target = item && typeof item.target === 'string' ? item.target.trim() : '';
                            if (source) cleaned.push({ source, target });
                        }
                        if (cleaned.length === 0) {
                            sendResponse({ ok: false, error: 'No terms selected' });
                            break;
                        }
                        const current = await loadGlossary();
                        const next = Array.isArray(current) ? current.map(([s, tr]) => [s, tr]) : [];
                        let added = 0;
                        let updated = 0;
                        for (const { source, target } of cleaned) {
                            const idx = next.findIndex(([s]) => s === source);
                            if (idx !== -1) {
                                next[idx] = [source, target];
                                updated++;
                            } else {
                                next.push([source, target]);
                                added++;
                            }
                        }
                        let existingMeta = null;
                        try {
                            const stored = await browserAPI.storage.local.get(GLOSSARY_META_KEY);
                            existingMeta = stored && stored[GLOSSARY_META_KEY] ? stored[GLOSSARY_META_KEY] : null;
                        } catch (e) { /* keep default meta */ }
                        const meta = {
                            name: (existingMeta && typeof existingMeta.name === 'string' && existingMeta.name)
                                ? existingMeta.name : 'auto candidates',
                            target: (existingMeta && typeof existingMeta.target === 'string')
                                ? existingMeta.target : '',
                            loadedAt: Date.now()
                        };
                        await browserAPI.storage.local.set({ [GLOSSARY_KEY]: next, [GLOSSARY_META_KEY]: meta });
                        invalidateGlossary();
                        if (root.LctBgCandidates) {
                            await root.LctBgCandidates.removeCandidates(cleaned.map(c => c.source));
                            if (typeof root.LctBgCandidates.syncGlossaryUsageBaseline === 'function') {
                                await root.LctBgCandidates.syncGlossaryUsageBaseline(next);
                            }
                        }
                        // Batch apply changes glossarySig once; clear stale cache entries cleanly (R-4).
                        if (typeof cacheClear === 'function') await cacheClear();
                        const candidateCount = root.LctBgCandidates
                            ? (await root.LctBgCandidates.listPendingCandidates()).total
                            : 0;
                        const persistent = settings.cacheMode !== 'session';
                        const countAfterCache = typeof cacheCount === 'function'
                            ? await cacheCount({ persistent }) : undefined;
                        sendResponse({
                            ok: true,
                            added,
                            updated,
                            glossaryCount: next.length,
                            candidateCount,
                            cacheCount: countAfterCache
                        });
                    } catch (e) {
                        sendResponse({ ok: false, error: e && e.message });
                    }
                    break;
                }

                case 'GLOSSARY_CANDIDATES_DISMISS': {
                    try {
                        const sources = Array.isArray(message.sources) ? message.sources : [];
                        if (!root.LctBgCandidates) {
                            sendResponse({ ok: true, dismissed: 0, remaining: 0 });
                            break;
                        }
                        const res = await root.LctBgCandidates.dismissCandidates(sources);
                        sendResponse({ ok: true, ...res });
                    } catch (e) {
                        sendResponse({ ok: false, dismissed: 0, remaining: 0, error: e && e.message });
                    }
                    break;
                }

                case 'GLOSSARY_INSIGHTS': {
                    try {
                        const entries = await loadGlossary();
                        if (!root.LctBgCandidates) {
                            sendResponse({ ok: true, domainProfiles: [], staleTerms: [] });
                            break;
                        }
                        const staleDays = typeof message.staleDays === 'number' ? message.staleDays : 60;
                        const [domainProfiles, staleTerms] = await Promise.all([
                            root.LctBgCandidates.getDomainProfiles(entries),
                            root.LctBgCandidates.listStaleGlossaryTerms(entries, { staleDays })
                        ]);
                        sendResponse({ ok: true, domainProfiles, staleTerms });
                    } catch (e) {
                        sendResponse({ ok: false, domainProfiles: [], staleTerms: [], error: e && e.message });
                    }
                    break;
                }

                case 'GLOSSARY_PRUNE_STALE': {
                    try {
                        const targets = new Set((Array.isArray(message.sources) ? message.sources : [])
                            .map(s => typeof s === 'string' ? s.trim() : '')
                            .filter(Boolean));
                        if (targets.size === 0) {
                            sendResponse({ ok: false, error: 'No terms selected' });
                            break;
                        }
                        const current = await loadGlossary();
                        const next = (Array.isArray(current) ? current : []).filter(([s]) => !targets.has(s));
                        const removed = (Array.isArray(current) ? current.length : 0) - next.length;
                        if (removed > 0) {
                            let existingMeta = null;
                            try {
                                const stored = await browserAPI.storage.local.get(GLOSSARY_META_KEY);
                                existingMeta = stored && stored[GLOSSARY_META_KEY] ? stored[GLOSSARY_META_KEY] : null;
                            } catch (e) { /* keep default */ }
                            const meta = {
                                name: (existingMeta && typeof existingMeta.name === 'string') ? existingMeta.name : '',
                                target: (existingMeta && typeof existingMeta.target === 'string') ? existingMeta.target : '',
                                loadedAt: Date.now()
                            };
                            await browserAPI.storage.local.set({ [GLOSSARY_KEY]: next, [GLOSSARY_META_KEY]: meta });
                            invalidateGlossary();
                            if (root.LctBgCandidates && typeof root.LctBgCandidates.pruneGlossaryUsageStats === 'function') {
                                await root.LctBgCandidates.pruneGlossaryUsageStats(Array.from(targets));
                            }
                            if (typeof cacheClear === 'function') await cacheClear();
                        }
                        sendResponse({ ok: true, removed, glossaryCount: next.length });
                    } catch (e) {
                        sendResponse({ ok: false, removed: 0, error: e && e.message });
                    }
                    break;
                }

                default:
                    sendResponse({ error: 'Unknown message type' });
            }
        } catch (e) {
            console.error('[Background] Error:', e);
            sendResponse({ error: e.message });
        }
    })();

    return true; // Keep the message channel open for async response
});
})(typeof self !== 'undefined' ? self : globalThis);
