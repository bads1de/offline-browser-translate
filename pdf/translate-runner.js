/**
 * PDF viewer translation queue runner.
 *
 * Classic script loaded before viewer.js; exposes `LctPdfTranslateRunner` and
 * receives the viewer's state, renderer, OCR/search hooks, and UI helpers
 * through configure().
 */
(function (root) {
    'use strict';
    if (root.LctPdfTranslateRunner) return;

    const CHUNK_SIZE = 8;

    let ctx = null;
    let activeRequestId = null;
    function configure(context) { ctx = context; }

    function nextRequestId() {
        return 'pdf_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }

    function markFailed(ref) {
        ref.trans.textContent = ref.orig.textContent;
        ref.trans.dataset.state = 'error';
        ref.box.dataset.state = 'error';
    }

    async function startTranslation() {
        const {
            state, Helpers, OcrViewer, Search, Renderer,
            browserAPI, hasExt, dbg,
            showBanner, hideBanner, getSettings,
            toHelperPages, getAnchorPageNumber,
            updateProgressUI, saveProgress
        } = ctx;
        if (state.translating || state.ocrRunning) return;
        if (!hasExt) { showBanner('error', '拡張機能の外では翻訳できません。'); return; }
        if (OcrViewer) await OcrViewer.ensureOcrPages();
        let settings;
        try { settings = await getSettings(); }
        catch (e) { showBanner('error', '設定を取得できませんでした: ' + (e && e.message || e)); return; }
        if (!settings || !settings.selectedModel) { showBanner('error', 'モデルが選択されていません。拡張機能のポップアップでモデルを選んでください。'); return; }
        const allowedPages = state.pageRange || null;
        const initialRemaining = Helpers.pickNextChunk(toHelperPages(), getAnchorPageNumber(), state.totalParas || 1, undefined, allowedPages);
        if (!initialRemaining.length) { updateProgressUI(); return; }

        state.translating = true;
        state.consecutiveFailures = 0;
        const gen = ++state.generation;
        const attempted = new Set();
        updateProgressUI();

        let chunkIdx = 0;
        while (gen === state.generation) {
            const anchor = getAnchorPageNumber();
            const chunk = Helpers.pickNextChunk(toHelperPages(), anchor, CHUNK_SIZE, attempted, allowedPages);
            if (!chunk.length) break;
            for (const c of chunk) attempted.add(c.key);
            chunkIdx++;

            const reqId = nextRequestId();
            activeRequestId = reqId;
            let resp = null;
            try {
                resp = await root.LctTranslateClient.translate(
                    message => browserAPI.runtime.sendMessage(message),
                    chunk.map(c => ({ id: c.key, text: c.text })),
                    { targetLanguage: settings.targetLanguage, sourceLanguage: settings.sourceLanguage, requestId: reqId }
                );
            } catch (e) { dbg('TRANSLATE failed:', e && e.message); }
            if (gen !== state.generation) break;
            activeRequestId = null;

            let failed = 0;
            const touched = new Set();
            if (resp && Array.isArray(resp.translations)) {
                for (const t of resp.translations) {
                    const ref = typeof t.id === 'string' ? state.paraMap.get(t.id) : null;
                    if (!ref) continue;
                    if (t.error || !t.text) { failed++; markFailed(ref); }
                    else { ref.trans.textContent = t.text; ref.trans.dataset.state = 'done'; ref.box.dataset.state = 'done'; }
                    touched.add(ref.page);
                }
            } else {
                failed = chunk.length;
                for (const c of chunk) { const ref = state.paraMap.get(c.key); if (ref) { markFailed(ref); touched.add(ref.page); } }
            }
            for (const pg of touched) Renderer.layoutOverlay(pg);
            if (Search && state.searchQuery) Search.runSearch(state.searchQuery, { keepActiveKey: true, scroll: false });
            state.consecutiveFailures = (failed === chunk.length) ? state.consecutiveFailures + 1 : 0;
            if (state.consecutiveFailures >= 2) { state.llmFailBanner = true; showBanner('error', '翻訳に失敗しました。ローカル LLM を確認してください。'); }
            else if (state.llmFailBanner && failed < chunk.length) { state.llmFailBanner = false; hideBanner(); }
            if (typeof saveProgress === 'function' && failed < chunk.length) {
                try { await saveProgress(); } catch (e) { dbg('saveProgress failed:', e && e.message); }
            }
            updateProgressUI();
            dbg(`chunk ${chunkIdx}: ${chunk.length - failed}/${chunk.length} ok`);
        }
        if (gen === state.generation) {
            state.translating = false;
            activeRequestId = null;
            updateProgressUI();
            for (const p of state.pages) Renderer.layoutOverlay(p);
        }
    }

    function cancelTranslation() {
        const { state, browserAPI, updateProgressUI, setProgressText } = ctx;
        const reqId = activeRequestId;
        activeRequestId = null;
        state.generation++;
        state.translating = false;
        if (reqId && browserAPI && browserAPI.runtime
            && root.LctTranslateClient && typeof root.LctTranslateClient.cancel === 'function') {
            root.LctTranslateClient.cancel(message => browserAPI.runtime.sendMessage(message), reqId);
        }
        updateProgressUI();
        setProgressText('キャンセルしました');
    }

    root.LctPdfTranslateRunner = {
        configure,
        markFailed,
        startTranslation,
        cancelTranslation
    };
})(typeof window !== 'undefined' ? window : globalThis);
