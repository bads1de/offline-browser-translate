/**
 * PDF viewer scanned-page OCR pipeline.
 *
 * Classic script loaded before viewer.js; exposes `LctPdfOcrViewer` and
 * receives the viewer's state/DOM/render helpers through configure(). Keeps
 * OCR cache keys, page image rendering, result application, and the ordered
 * OCR pass out of the main viewer module.
 */
(function (root) {
    'use strict';
    if (root.LctPdfOcrViewer) return;

    let ctx = null;
    function configure(context) { ctx = context; }

    function ocrEnabled(settings) {
        const { hasExt, Ocr } = ctx;
        return !!(hasExt && Ocr && settings && settings.pdfOcrEnabled && settings.pdfOcrModel);
    }

    function setOcrBadge(pageObj, label) {
        if (!pageObj.head) return;
        let badge = pageObj.head.querySelector('.pdf-ocr-badge');
        if (!label) { if (badge) badge.remove(); return; }
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'pdf-ocr-badge';
            pageObj.head.appendChild(badge);
        }
        badge.textContent = label;
    }

    let ocrContextLengthPromise = null;

    function getOcrContextLength() {
        if (!ocrContextLengthPromise) {
            ocrContextLengthPromise = (async () => {
                try {
                    const resp = await ctx.browserAPI.runtime.sendMessage({ type: 'GET_MODEL_CONTEXT' });
                    return (resp && Number(resp.contextLength) > 0) ? Number(resp.contextLength) : null;
                } catch (e) {
                    return null;
                }
            })();
        }
        return ocrContextLengthPromise;
    }

    async function resolveOcrMaxEdge(settings) {
        const { Ocr } = ctx;
        if (!Ocr.isAutoMaxEdge(settings && settings.pdfOcrMaxEdge)) {
            return Ocr.clampMaxEdge(settings.pdfOcrMaxEdge);
        }
        const contextLength = await getOcrContextLength();
        return Ocr.resolveMaxEdge(settings, contextLength);
    }

    function ocrCacheKey(pageObj, settings, maxEdge) {
        const { Ocr, state } = ctx;
        return Ocr.cacheKey(
            state.pdfHash, pageObj.i, settings.pdfOcrModel,
            Ocr.resolveProfile(settings), maxEdge
        );
    }

    async function renderOcrImage(pageObj, maxEdge) {
        const vp1 = pageObj.page.getViewport({ scale: 1 });
        const scale = Math.min(2, maxEdge / Math.max(vp1.width, vp1.height));
        const viewport = pageObj.page.getViewport({ scale });
        const canvas = await ctx.renderPageToCanvas(pageObj.page, viewport);
        return { imageBase64: canvas.toDataURL('image/jpeg', 0.85).split(',')[1] || '', width: canvas.width, height: canvas.height, scale };
    }

    function applyOcrResult(pageObj, parsed) {
        const { Ocr, state, paragraphs } = ctx;
        const vp = pageObj.vp;
        const items = parsed.positioned
            ? parsed.lines.filter(l => l.box).map(l => Ocr.boxToItem(l.box, l.text, pageObj.ocrScale || 1, vp.height))
            : Ocr.linesToItems(parsed.lines.map(l => l.text), vp.width, vp.height);
        const ex = paragraphs.extractParagraphs(items, vp);
        // Drop the page's (near-empty) text-layer paragraphs and rebuild its refs.
        for (const ref of pageObj.paras) {
            state.paraMap.delete(ref.key);
            ref.paraEl.remove();
            ref.box.remove();
        }
        state.totalParas -= pageObj.paras.length;
        const textCol = pageObj.el.querySelector('.pdf-text');
        const overlay = pageObj.overlay;
        const paras = [];
        ex.paragraphs.forEach((p, idx) => {
            const key = `${pageObj.i}:${idx}`;
            paras.push(ctx.createParaRef(pageObj, key, p, {
                overlay, textCol, vp,
                showBox: parsed.positioned,
                source: 'ocr'
            }));
        });
        pageObj.paras = paras;
        pageObj.ocrPositioned = parsed.positioned;
        state.totalParas += paras.length;
    }

    async function runOcrPage(pageObj, settings, gen) {
        const { Ocr, state, store, browserAPI } = ctx;
        const profile = Ocr.resolveProfile(settings);
        const prompt = (Ocr.PROFILES[profile] || Ocr.PROFILES.generic).prompt;
        const maxEdge = await resolveOcrMaxEdge(settings);
        const maxTokens = Number(settings.pdfOcrMaxTokens) || Ocr.DEFAULT_MAX_TOKENS;
        const key = ocrCacheKey(pageObj, settings, maxEdge);

        let cached = null;
        try { cached = await store.getOcr(key); } catch (e) { cached = null; }
        if (gen !== state.generation) return false;

        let parsed = cached && cached.lines ? cached : null;
        if (!parsed) {
            pageObj.ocrState = 'running';
            setOcrBadge(pageObj, 'OCR 中…');
            const image = await renderOcrImage(pageObj, maxEdge);
            pageObj.ocrScale = image.scale;
            parsed = await Ocr.requestParsedOcr(
                (promptText) => browserAPI.runtime.sendMessage(
                    Ocr.buildOcrRequest(image.imageBase64, promptText, maxTokens)
                ),
                {
                    profile,
                    prompt,
                    width: image.width,
                    height: image.height,
                    isCancelled: () => gen !== state.generation,
                    messages: {
                        failed: 'OCR に失敗しました',
                        truncated: 'OCR の出力が途中で切れました（コンテキスト不足の可能性があります）',
                        empty: 'OCR の結果が空でした'
                    }
                }
            );
            if (parsed === null || gen !== state.generation) return false;
            try { await store.putOcr(key, { ...parsed, scale: image.scale }); } catch (e) { /* cache is best-effort */ }
        }

        if (gen !== state.generation) return false;
        pageObj.ocrScale = (cached && cached.scale) || pageObj.ocrScale || 1;
        applyOcrResult(pageObj, parsed);
        pageObj.ocrState = 'done';
        pageObj.el.dataset.ocr = 'done';
        setOcrBadge(pageObj, parsed.positioned ? 'OCR' : 'OCR・位置なし');
        if (!parsed.positioned) ctx.applyMode('bilingual', false);
        return true;
    }

    async function ensureOcrPages() {
        const { state, dbg, showBanner, getSettings, getAnchorPageNumber, setProgressText, updateProgressUI } = ctx;
        if (state.ocrRunning) return;
        let settings;
        try { settings = await getSettings(); } catch (e) { settings = null; }
        if (!ocrEnabled(settings)) {
            const anyPending = state.pages.some(p => p.ocrPending);
            if (anyPending) {
                showBanner('info', 'テキスト層のないページがあります。OCR を有効化するには設定画面で OCR モデルを選んでください。', {
                    label: '設定を開く',
                    onClick: () => { ctx.browserAPI.runtime.openOptionsPage && ctx.browserAPI.runtime.openOptionsPage(); }
                });
            }
            return;
        }
        const allowed = state.pageRange || null;
        const targets = state.pages.filter(p =>
            p.ocrPending && p.ocrState !== 'done' && p.ocrState !== 'failed'
            && (!allowed || allowed.has(p.i))
        );
        if (!targets.length) return;

        state.ocrRunning = true;
        const gen = state.generation;
        const ordered = [...targets].sort((a, b) => {
            const anchor = getAnchorPageNumber();
            return Math.abs(a.i - anchor) - Math.abs(b.i - anchor);
        });
        let done = 0;
        try {
            for (const pageObj of ordered) {
                if (gen !== state.generation) break;
                setProgressText(`OCR ${done + 1}/${ordered.length} ページ…`);
                try {
                    await runOcrPage(pageObj, settings, gen);
                } catch (e) {
                    pageObj.ocrState = 'failed';
                    pageObj.el.dataset.ocr = 'failed';
                    setOcrBadge(pageObj, 'OCR 失敗');
                    const reason = (e && e.message) || String(e);
                    dbg('OCR failed for page', pageObj.i, reason);
                    showBanner('error', `OCR に失敗しました (ページ ${pageObj.i}): ${reason}`);
                }
                done++;
            }
        } finally {
            state.ocrRunning = false;
            updateProgressUI();
        }
    }

    root.LctPdfOcrViewer = {
        configure,
        ocrEnabled,
        setOcrBadge,
        getOcrContextLength,
        resolveOcrMaxEdge,
        ocrCacheKey,
        renderOcrImage,
        applyOcrResult,
        runOcrPage,
        ensureOcrPages
    };
})(typeof window !== 'undefined' ? window : globalThis);
