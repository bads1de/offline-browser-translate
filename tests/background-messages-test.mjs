// Router tests for background/messages.js covering settings, providers, content
// script sync, auto-translate never-sites, model state/context, translate +
// cancel, OCR, cache ops, glossary ops, and error handling.
// Run: node tests/background-messages-test.mjs
import vm from 'node:vm';
import { read } from './background-source.mjs';

let pass = 0, fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) {
            console.log('      ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)));
        }
    }
}

function createRouterHarness(overrides = {}) {
    let listener = null;
    const storageData = new Map();
    let settings = {
        provider: 'lmstudio',
        ollamaUrl: 'http://localhost:11434',
        lmstudioUrl: 'http://localhost:1234',
        selectedModel: 'qwen3',
        sourceLanguage: 'en',
        targetLanguage: 'ja',
        autoTranslateNeverSites: ['example.com'],
        ...(overrides.settings || {})
    };
    const calls = {
        saveSettings: [],
        detectProviders: [],
        listModels: [],
        syncContentScript: 0,
        ensureContextMenus: 0,
        autoDetectAndSelectModel: 0,
        translate: [],
        ocrPage: [],
        cacheClear: 0,
        cacheDeleteMany: [],
        invalidateGlossary: 0
    };
    let glossaryEntries = overrides.glossaryEntries || [['GPU', 'GPU'], ['CPU', 'CPU'], ['RAM', 'メモリ']];
    let cacheEntries = overrides.cacheEntries || [{ key: 'k1', translatedText: 'こんにちは' }];

    const ctx = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        Map,
        Array,
        Promise,
        AbortController,
        Error,
        cacheClear: async () => { calls.cacheClear++; cacheEntries = []; },
        cacheCount: async () => cacheEntries.length,
        cachePersistentAvailable: async () => true,
        cacheList: async (opts) => ({ items: cacheEntries, total: cacheEntries.length, hasMore: false, opts }),
        cacheDeleteMany: async (keys) => {
            calls.cacheDeleteMany.push(keys);
            const before = cacheEntries.length;
            cacheEntries = cacheEntries.filter(e => !keys.includes(e.key));
            return { deleted: before - cacheEntries.length };
        },
        LctBgCore: {
            browserAPI: {
                runtime: {
                    onMessage: {
                        addListener(fn) { listener = fn; }
                    }
                },
                storage: {
                    local: {
                        async get(key) {
                            return { [key]: storageData.get(key) };
                        },
                        async set(obj) {
                            for (const [k, v] of Object.entries(obj)) storageData.set(k, v);
                        },
                        async remove(keys) {
                            for (const k of keys) storageData.delete(k);
                        }
                    }
                }
            },
            debugLog() {},
            makePartialReporter: () => null
        },
        LctBgSettings: {
            async getSettings() { return settings; },
            async saveSettings(patch) {
                calls.saveSettings.push(patch);
                settings = { ...settings, ...patch };
                return settings;
            }
        },
        LctBgProviders: {
            async detectProviders(ollamaUrl, lmstudioUrl, provider) {
                calls.detectProviders.push({ ollamaUrl, lmstudioUrl, provider });
                return { ollama: false, lmstudio: true };
            },
            async listModels(_s, useCache) {
                calls.listModels.push(useCache);
                return [{ id: 'qwen3', name: 'Qwen 3', provider: 'lmstudio' }];
            },
            async detectModelProvider(modelId) {
                return modelId.startsWith('ollama:') ? 'ollama' : 'lmstudio';
            },
            async getModelContextLength() { return 32768; },
            async getLMStudioModelState() { return 'loaded'; },
            async autoDetectAndSelectModel() {
                calls.autoDetectAndSelectModel++;
                settings.selectedModel = 'auto-picked-model';
            }
        },
        LctBgGlossary: {
            GLOSSARY_KEY: 'glossaryEntries',
            GLOSSARY_META_KEY: 'glossaryMeta',
            GLOSSARY_PREVIEW_MAX: 2,
            async loadGlossary() {
                const stored = storageData.get('glossaryEntries');
                return stored ? stored : glossaryEntries;
            },
            // Mirror of background/glossary.js helpers (unit-tested there);
            // saveGlossary owns the invalidation counter the checks assert on.
            async loadGlossaryMeta() {
                return storageData.get('glossaryMeta') || null;
            },
            buildGlossaryMeta(existingMeta, fallbackName = '') {
                return {
                    name: (existingMeta && typeof existingMeta.name === 'string' && existingMeta.name)
                        ? existingMeta.name : fallbackName,
                    target: (existingMeta && typeof existingMeta.target === 'string')
                        ? existingMeta.target : '',
                    loadedAt: Date.now()
                };
            },
            async saveGlossary(entries, meta) {
                storageData.set('glossaryEntries', entries);
                storageData.set('glossaryMeta', meta);
                calls.invalidateGlossary++;
            },
            cloneGlossaryEntries(entries) {
                return Array.isArray(entries) ? entries.map(([s, tr]) => [s, tr]) : [];
            },
            upsertGlossaryTerms(entries, terms) {
                let added = 0;
                let updated = 0;
                for (const [source, target] of terms || []) {
                    const idx = entries.findIndex(([s]) => s === source);
                    if (idx !== -1) { entries[idx] = [source, target]; updated++; }
                    else { entries.push([source, target]); added++; }
                }
                return { added, updated };
            },
            invalidateGlossary() { calls.invalidateGlossary++; }
        },
        LctBgCandidates: overrides.candidates,
        LctBgTranslate: {
            async translate(texts, targetLang, s, _reporter, opts) {
                calls.translate.push({ texts, targetLang, s, opts });
                if (overrides.translateImpl) return overrides.translateImpl(texts, targetLang, s, opts);
                return { translations: [{ id: 0, text: '訳文' }], fromCache: 0, total: 1, cacheActive: true };
            },
            async ocrPage(req, s) {
                calls.ocrPage.push({ req, s });
                if (overrides.ocrThrow) throw new Error('OCR model offline');
                return { content: 'OCR text', finishReason: 'stop' };
            }
        },
        LctBgContent: {
            async syncContentScriptRegistration() {
                calls.syncContentScript++;
                return true;
            }
        },
        LctBgLifecycle: {
            async ensureContextMenus() {
                calls.ensureContextMenus++;
                if (overrides.menuThrow) throw new Error('menu fail');
            }
        },
        LctBgCaptions: {
            async getPlayerCaptionsFromPage(tabId) { return { tabId, tracks: [] }; },
            async captureCaptionsViaPlayer() { return [{ url: 'u', text: 't' }]; },
            async fetchTimedtextInPage() { return { ok: true, status: 200, text: 'WEBVTT' }; }
        },
        LctBgPdf: {
            async probePdf(url) { return { isPdf: url.endsWith('.pdf') }; },
            async fetchPdf(url, name, opts) { return { ok: true, id: 'pdf_1', url, name, ...opts }; }
        },
        LctBgPdfRedirect: overrides.noRedirect ? undefined : {
            async syncPdfRedirectRules() { return { ok: true, enabled: true, mode: 'dnr' }; },
            async openOriginalPdf(url, opts) { return { ok: true, url, ...opts }; }
        }
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('background/messages.js'), ctx);

    function dispatch(message, sender = { tab: { id: 1 } }) {
        return new Promise((resolve) => {
            const keepOpen = listener(message, sender, (resp) => resolve({ resp, keepOpen }));
            if (!keepOpen) resolve({ resp: undefined, keepOpen });
        });
    }

    return { dispatch, calls, storageData, getSettings: () => settings };
}

console.log('1. Settings, providers, content sync, and never-sites:');
{
    const h = createRouterHarness({ menuThrow: true });
    const g = await h.dispatch({ type: 'GET_SETTINGS' });
    check('GET_SETTINGS returns settings and keeps channel open',
        g.keepOpen === true && g.resp.settings.selectedModel === 'qwen3');

    const sv = await h.dispatch({ type: 'SAVE_SETTINGS', settings: { targetLanguage: 'fr' } });
    check('SAVE_SETTINGS persists patch and returns updated settings',
        sv.resp.settings.targetLanguage === 'fr');

    const dp = await h.dispatch({ type: 'DETECT_PROVIDERS' });
    check('DETECT_PROVIDERS forwards urls/provider',
        dp.resp.lmstudio === true && h.calls.detectProviders.length === 1);

    await h.dispatch({ type: 'LIST_MODELS', forceRefresh: true });
    await h.dispatch({ type: 'LIST_MODELS', forceRefresh: false });
    check('LIST_MODELS passes inverted forceRefresh as useCache flag',
        h.calls.listModels[0] === false && h.calls.listModels[1] === true, h.calls.listModels);

    const sync = await h.dispatch({ type: 'SYNC_CONTENT_SCRIPT' });
    check('SYNC_CONTENT_SCRIPT succeeds even if context menu sync throws',
        sync.resp.ok === true && sync.resp.registered === true
        && h.calls.syncContentScript === 1 && h.calls.ensureContextMenus === 1);

    const badHost = await h.dispatch({ type: 'ADD_AUTO_TRANSLATE_NEVER_SITE', hostname: '   ' });
    const addHost = await h.dispatch({ type: 'ADD_AUTO_TRANSLATE_NEVER_SITE', hostname: '  NEWS.YCOMBINATOR.COM ' });
    const dupHost = await h.dispatch({ type: 'ADD_AUTO_TRANSLATE_NEVER_SITE', hostname: 'example.com' });
    check('ADD_AUTO_TRANSLATE_NEVER_SITE rejects blank, normalizes lowercase, and deduplicates',
        badHost.resp.ok === false
        && addHost.resp.ok === true && addHost.resp.sites.includes('news.ycombinator.com')
        && dupHost.resp.sites.filter(s => s === 'example.com').length === 1,
        { badHost: badHost.resp, addHost: addHost.resp, dupHost: dupHost.resp });
}

console.log('2. Model state, context, TRANSLATE auto-detect, CANCEL_TRANSLATE, and OCR_PAGE:');
{
    const h = createRouterHarness({ settings: { selectedModel: '' } });
    const noModelState = await h.dispatch({ type: 'GET_MODEL_STATE' });
    check('GET_MODEL_STATE returns null when no model is selected', noModelState.resp.state === null);

    // TRANSLATE auto-detects model when selectedModel is empty
    const tr = await h.dispatch({ type: 'TRANSLATE', texts: [{ id: 0, text: 'Hi' }], targetLanguage: 'ja', sourceLanguage: 'en' });
    check('TRANSLATE runs autoDetectAndSelectModel when selectedModel is empty',
        h.calls.autoDetectAndSelectModel === 1
        && tr.resp.translations[0].text === '訳文'
        && h.calls.translate[0].s.selectedModel === 'auto-picked-model');

    const lmState = await h.dispatch({ type: 'GET_MODEL_STATE' });
    const ctxLen = await h.dispatch({ type: 'GET_MODEL_CONTEXT', modelId: 'qwen3' });
    check('GET_MODEL_STATE and GET_MODEL_CONTEXT resolve provider details',
        lmState.resp.state === 'loaded' && ctxLen.resp.contextLength === 32768);

    // CANCEL_TRANSLATE aborts in-flight request and maps AbortError
    let capturedSignal = null;
    let releaseTranslate = null;
    const hCancel = createRouterHarness({
        translateImpl: (_texts, _target, _s, opts) => new Promise((_resolve, reject) => {
            capturedSignal = opts.signal;
            releaseTranslate = () => {
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
            };
        })
    });
    const pendingTr = hCancel.dispatch({ type: 'TRANSLATE', texts: [{ id: 0, text: 'Slow' }], targetLanguage: 'ja', requestId: 'req-99' });
    await new Promise(r => setTimeout(r, 10));
    const cancelRes = await hCancel.dispatch({ type: 'CANCEL_TRANSLATE', requestId: 'req-99' });
    releaseTranslate();
    const abortedTr = await pendingTr;
    const cancelAgain = await hCancel.dispatch({ type: 'CANCEL_TRANSLATE', requestId: 'req-99' });
    check('CANCEL_TRANSLATE aborts active controller, returns Translation aborted, and cleans up registry',
        cancelRes.resp.ok === true
        && capturedSignal && capturedSignal.aborted === true
        && abortedTr.resp.error === 'Translation aborted'
        && cancelAgain.resp.ok === false,
        { cancelRes: cancelRes.resp, abortedTr: abortedTr.resp, cancelAgain: cancelAgain.resp });

    // OCR_PAGE success & error
    const ocrOk = await h.dispatch({ type: 'OCR_PAGE', imageBase64: 'abc', mimeType: 'image/png' });
    const hOcrErr = createRouterHarness({ ocrThrow: true });
    const ocrFail = await hOcrErr.dispatch({ type: 'OCR_PAGE', imageBase64: 'abc' });
    check('OCR_PAGE returns ok payload on success and error payload on failure',
        ocrOk.resp.ok === true && ocrOk.resp.content === 'OCR text'
        && ocrFail.resp.ok === false && ocrFail.resp.error === 'OCR model offline');
}

console.log('3. Cache, Glossary, PDF fallback, and Unknown message:');
{
    const h = createRouterHarness({ noRedirect: true });

    const count1 = await h.dispatch({ type: 'CACHE_COUNT' });
    const backend = await h.dispatch({ type: 'CACHE_BACKEND' });
    const list = await h.dispatch({ type: 'CACHE_LIST', query: 'こん', limit: 10, offset: 0 });
    const del = await h.dispatch({ type: 'CACHE_DELETE', keys: ['k1'] });
    check('CACHE_COUNT, CACHE_BACKEND, CACHE_LIST, and CACHE_DELETE work end-to-end',
        count1.resp.count === 1 && backend.resp.persistent === true
        && list.resp.ok === true && list.resp.total === 1
        && del.resp.ok === true && del.resp.deleted === 1 && del.resp.count === 0);

    // SAVE_GLOSSARY normalizes target language and clears cache
    const saveG = await h.dispatch({
        type: 'SAVE_GLOSSARY',
        entries: [['Alpha', 'アルファ'], ['Beta', 'ベータ'], ['Gamma', 'ガンマ']],
        name: 'my.tsv',
        target: 'ja-JP'
    });
    const infoG = await h.dispatch({ type: 'GET_GLOSSARY_INFO' });
    const entriesG = await h.dispatch({ type: 'GET_GLOSSARY_ENTRIES' });
    check('SAVE_GLOSSARY stores normalized meta, clears cache; INFO truncates preview while ENTRIES returns all',
        saveG.resp.ok === true && saveG.resp.count === 3 && h.calls.cacheClear === 1
        && infoG.resp.count === 3 && infoG.resp.target === 'ja' && infoG.resp.preview.length === 2
        && entriesG.resp.entries.length === 3,
        { info: infoG.resp, entriesLen: entriesG.resp.entries.length });

    // ADD_GLOSSARY_TERM: blank rejected, new term added, existing term updated, cacheKey deleted
    const badTerm = await h.dispatch({ type: 'ADD_GLOSSARY_TERM', source: '   ', target: 'x' });
    const addTerm = await h.dispatch({ type: 'ADD_GLOSSARY_TERM', source: 'Delta', target: 'デルタ', cacheKey: 'k-delta' });
    const updTerm = await h.dispatch({ type: 'ADD_GLOSSARY_TERM', source: 'Alpha', target: 'アルファ改' });
    check('ADD_GLOSSARY_TERM validates source, inserts/updates term, and evicts specified cacheKey',
        badTerm.resp.ok === false
        && addTerm.resp.ok === true && addTerm.resp.updated === false && addTerm.resp.count === 4
        && h.calls.cacheDeleteMany.some(keys => keys.includes('k-delta'))
        && updTerm.resp.ok === true && updTerm.resp.updated === true && updTerm.resp.count === 4);

    // CLEAR_GLOSSARY removes storage keys, invalidates, and clears cache
    const clearG = await h.dispatch({ type: 'CLEAR_GLOSSARY' });
    check('CLEAR_GLOSSARY clears storage and translation cache',
        clearG.resp.ok === true && !h.storageData.has('glossaryEntries') && h.calls.cacheClear === 2);

    // Missing redirect module & unknown message
    const noSyncRedir = await h.dispatch({ type: 'SYNC_PDF_REDIRECT' });
    const noOpenOrig = await h.dispatch({ type: 'OPEN_ORIGINAL_PDF', url: 'https://x.test/a.pdf' });
    const unk = await h.dispatch({ type: 'NO_SUCH_MESSAGE' });
    check('Handles unavailable PDF redirect module and unknown message types gracefully',
        noSyncRedir.resp.mode === 'unsupported'
        && noOpenOrig.resp.ok === false
        && unk.resp.error === 'Unknown message type');
}

console.log('4. Glossary insights & stale-term pruning (Phase 3):');
{
    const calls = {
        getDomainProfiles: [],
        listStale: [],
        pruneStats: [],
        syncBaseline: [],
        removeCandidates: []
    };
    const candidates = {
        async getDomainProfiles(entries) {
            calls.getDomainProfiles.push(entries);
            return [{ domain: 'github.com', termCount: 2, totalHits: 5, lastUsedAt: 123, topTerms: ['GPU', 'CPU'] }];
        },
        async listStaleGlossaryTerms(entries, opts) {
            calls.listStale.push({ entries, opts });
            return [{ source: 'RAM', target: 'メモリ', hits: 0, lastUsedAt: 0, unusedDays: 75 }];
        },
        async pruneGlossaryUsageStats(sources) {
            calls.pruneStats.push(sources);
            return sources.length;
        },
        async syncGlossaryUsageBaseline(entries) {
            calls.syncBaseline.push(entries);
        },
        async removeCandidates(sources) {
            calls.removeCandidates.push(sources);
            return { removed: sources.length, remaining: 0 };
        },
        async listPendingCandidates() {
            return { items: [], total: 0 };
        }
    };
    const h = createRouterHarness({ candidates });
    h.storageData.set('glossaryMeta', { name: 'my.tsv', target: 'ja', loadedAt: 111 });

    const insights = await h.dispatch({ type: 'GLOSSARY_INSIGHTS', staleDays: 30 });
    check('GLOSSARY_INSIGHTS returns domain profiles and stale terms with staleDays forwarded',
        insights.resp.ok === true
        && insights.resp.domainProfiles.length === 1 && insights.resp.domainProfiles[0].domain === 'github.com'
        && insights.resp.staleTerms.length === 1 && insights.resp.staleTerms[0].source === 'RAM'
        && calls.getDomainProfiles.length === 1 && calls.getDomainProfiles[0].length === 3
        && calls.listStale[0].opts.staleDays === 30,
        { resp: insights.resp, calls });

    const insightsDefault = await h.dispatch({ type: 'GLOSSARY_INSIGHTS' });
    check('GLOSSARY_INSIGHTS defaults staleDays to 60',
        insightsDefault.resp.ok === true && calls.listStale[1].opts.staleDays === 60,
        calls.listStale);

    const noCandidates = createRouterHarness();
    const emptyInsights = await noCandidates.dispatch({ type: 'GLOSSARY_INSIGHTS' });
    check('GLOSSARY_INSIGHTS degrades to empty arrays when candidates module is unavailable',
        emptyInsights.resp.ok === true
        && emptyInsights.resp.domainProfiles.length === 0 && emptyInsights.resp.staleTerms.length === 0,
        emptyInsights.resp);

    const badCandidates = createRouterHarness({
        candidates: {
            async getDomainProfiles() { throw new Error('stats unavailable'); },
            async listStaleGlossaryTerms() { return []; }
        }
    });
    const failedInsights = await badCandidates.dispatch({ type: 'GLOSSARY_INSIGHTS' });
    check('GLOSSARY_INSIGHTS reports a failure payload when candidates throws',
        failedInsights.resp.ok === false && failedInsights.resp.error === 'stats unavailable'
        && failedInsights.resp.domainProfiles.length === 0 && failedInsights.resp.staleTerms.length === 0,
        failedInsights.resp);

    const badPrune = await h.dispatch({ type: 'GLOSSARY_PRUNE_STALE', sources: ['   ', null] });
    check('GLOSSARY_PRUNE_STALE rejects an empty selection',
        badPrune.resp.ok === false && badPrune.resp.error === 'No terms selected', badPrune.resp);

    const noMatchPrune = await h.dispatch({ type: 'GLOSSARY_PRUNE_STALE', sources: ['MissingTerm'] });
    check('GLOSSARY_PRUNE_STALE is a no-op when no glossary entries match',
        noMatchPrune.resp.ok === true && noMatchPrune.resp.removed === 0
        && calls.pruneStats.length === 0 && h.calls.cacheClear === 0,
        { resp: noMatchPrune.resp, pruneStats: calls.pruneStats, cacheClear: h.calls.cacheClear });

    const prune = await h.dispatch({ type: 'GLOSSARY_PRUNE_STALE', sources: [' RAM ', 'NoSuchTerm', ''] });
    const storedEntries = h.storageData.get('glossaryEntries');
    const storedMeta = h.storageData.get('glossaryMeta');
    check('GLOSSARY_PRUNE_STALE removes only target terms, preserves meta, prunes stats, and clears cache',
        prune.resp.ok === true && prune.resp.removed === 1 && prune.resp.glossaryCount === 2
        && Array.isArray(storedEntries) && storedEntries.length === 2
        && !storedEntries.some(([s]) => s === 'RAM')
        && storedEntries.some(([s]) => s === 'GPU') && storedEntries.some(([s]) => s === 'CPU')
        && storedMeta.name === 'my.tsv' && storedMeta.target === 'ja' && storedMeta.loadedAt > 111
        && calls.pruneStats.length === 1
        && JSON.stringify(calls.pruneStats[0]) === JSON.stringify(['RAM', 'NoSuchTerm'])
        && h.calls.cacheClear === 1
        && h.calls.invalidateGlossary >= 1,
        { resp: prune.resp, storedEntries, storedMeta, pruneStats: calls.pruneStats });

    const save = await h.dispatch({
        type: 'SAVE_GLOSSARY',
        entries: [['Alpha', 'アルファ']],
        name: 'new.tsv',
        target: 'ja'
    });
    check('SAVE_GLOSSARY syncs the usage stats baseline for the saved entries',
        save.resp.ok === true && calls.syncBaseline.length === 1
        && calls.syncBaseline[0].length === 1 && calls.syncBaseline[0][0][0] === 'Alpha',
        calls.syncBaseline);

    const beforeApply = h.calls.cacheClear;
    const applied = await h.dispatch({
        type: 'GLOSSARY_CANDIDATES_APPLY',
        entries: [
            { source: 'NewTerm', target: '新用語' },
            { source: 'Alpha', target: 'アルファ改' }
        ]
    });
    check('GLOSSARY_CANDIDATES_APPLY removes applied candidates and syncs the usage baseline',
        applied.resp.ok === true && applied.resp.added === 1 && applied.resp.updated === 1
        && calls.removeCandidates.length === 1
        && JSON.stringify(calls.removeCandidates[0]) === JSON.stringify(['NewTerm', 'Alpha'])
        && calls.syncBaseline.length === 2 && calls.syncBaseline[1].length === 2
        && calls.syncBaseline[1].some(([s, t]) => s === 'NewTerm' && t === '新用語')
        && calls.syncBaseline[1].some(([s, t]) => s === 'Alpha' && t === 'アルファ改')
        && h.calls.cacheClear === beforeApply + 1,
        { resp: applied.resp, syncBaseline: calls.syncBaseline, removeCandidates: calls.removeCandidates });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
