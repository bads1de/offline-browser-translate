/**
 * PDF viewer export helpers (plain text and rasterized translated PDF).
 *
 * Classic script loaded before viewer.js; exposes `LctPdfExport` and receives
 * the viewer's state, renderer, PDF writer, and UI helpers through configure().
 */
(function (root) {
    'use strict';
    if (root.LctPdfExport) return;

    let ctx = null;
    function configure(context) { ctx = context; }

    function downloadBlob(blob, filename) {
        const a = document.createElement('a');
        const url = URL.createObjectURL(blob);
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    async function exportTxt() {
        const { state, Helpers, hasExt, getSettings, toHelperPages, showBanner, setProgressText } = ctx;
        if (!state.doc) return;
        if (!state.settings && hasExt) {
            try { await getSettings(); } catch (_) {}
        }
        const text = Helpers.formatPagesAsText(toHelperPages(), { mode: state.mode, allowedPages: state.pageRange || null });
        if (!text) {
            showBanner('info', '保存できるテキストがありません。');
            return;
        }
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const filename = Helpers.buildExportFilename(state.meta.name, state.settings && state.settings.targetLanguage, 'txt');
        downloadBlob(blob, filename);
        setProgressText('テキストを保存しました');
    }

    async function exportMd() {
        const { state, Helpers, hasExt, getSettings, toHelperPages, showBanner, setProgressText } = ctx;
        if (!state.doc) return;
        if (!state.settings && hasExt) {
            try { await getSettings(); } catch (_) {}
        }
        const text = Helpers.formatPagesAsMarkdown(toHelperPages(), { mode: state.mode, allowedPages: state.pageRange || null });
        if (!text) {
            showBanner('info', '保存できる Markdown がありません。');
            return;
        }
        const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
        const filename = Helpers.buildExportFilename(state.meta.name, state.settings && state.settings.targetLanguage, 'md');
        downloadBlob(blob, filename);
        setProgressText('Markdown を保存しました');
    }

    async function exportHtml() {
        const { state, Helpers, hasExt, getSettings, toHelperPages, showBanner, setProgressText } = ctx;
        if (!state.doc) return;
        if (!state.settings && hasExt) {
            try { await getSettings(); } catch (_) {}
        }
        const html = Helpers.formatPagesAsHtml(toHelperPages(), {
            mode: state.mode,
            allowedPages: state.pageRange || null,
            title: state.meta.name || 'PDF Translation'
        });
        if (!html) {
            showBanner('info', '保存できる HTML がありません。');
            return;
        }
        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const filename = Helpers.buildExportFilename(state.meta.name, state.settings && state.settings.targetLanguage, 'html');
        downloadBlob(blob, filename);
        setProgressText('HTML を保存しました');
    }

    // Paint Japanese onto each page and write a PDF (no dependencies).
    async function exportPdf() {
        const { state, Helpers, Layout, PdfWrite, Renderer, hasExt, $, getSettings, showBanner, setProgressText } = ctx;
        if (!state.doc) return;
        if (!state.settings && hasExt) {
            try { await getSettings(); } catch (_) {}
        }
        const btn = $('pdfExportBtn');
        btn.disabled = true;
        const gen = state.generation;
        setProgressText('訳 PDF を作成中…');
        try {
            const targetPages = state.pageRange
                ? state.pages.filter(p => state.pageRange.has(p.i))
                : state.pages;
            const lightweight = targetPages.length > 50;
            const exportScale = lightweight ? 1.5 : 2;
            const jpegQuality = lightweight ? 0.85 : 0.92;
            const pages = [];
            for (const p of targetPages) {
                if (gen !== state.generation) break;
                const viewport = p.page.getViewport({ scale: exportScale });
                const cv = await Renderer.renderPageToCanvas(p.page, viewport);
                if (gen !== state.generation) break;
                const canvasCtx = cv.getContext('2d');
                const k = exportScale, H = p.vp.height;
                const measure = Renderer.measureWith(canvasCtx);
                for (const ref of p.paras) {
                    if (ref.trans.dataset.state !== 'done' || !ref.bbox) continue;
                    const b = ref.bbox;
                    const x = b.x0 * k, y = (H - b.top) * k, w = (b.x1 - b.x0) * k, h = (b.top - b.bottom) * k;
                    const { bg, color } = Renderer.sampleBg(canvasCtx, cv, p.vp, b);
                    canvasCtx.fillStyle = bg;
                    canvasCtx.fillRect(x, y, w, h);
                    canvasCtx.fillStyle = color;
                    const fit = Layout.fitText(measure, ref.trans.textContent, w - 2, h - 2, ref.fontSize * k, 5, 1.2);
                    canvasCtx.font = fit.size + 'px ' + Renderer.FONT;
                    canvasCtx.textBaseline = 'top';
                    let ty = y + 1;
                    for (const line of fit.lines) { canvasCtx.fillText(line, x + 1, ty); ty += fit.size * fit.lineHeight; }
                }
                const blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', jpegQuality));
                const jpeg = new Uint8Array(await blob.arrayBuffer());
                pages.push({ jpeg, width: p.vp.width, height: p.vp.height, pxWidth: cv.width, pxHeight: cv.height });
                setProgressText(`訳 PDF を作成中… ${pages.length}/${targetPages.length}`);
            }
            if (!pages.length) { setProgressText('PDF 作成をキャンセルしました'); return; }
            const pdf = PdfWrite.buildPdfFromImages(pages);
            const blob = new Blob([pdf], { type: 'application/pdf' });
            const filename = Helpers.buildExportFilename(state.meta.name, state.settings && state.settings.targetLanguage, 'pdf');
            downloadBlob(blob, filename);
            setProgressText(`訳 PDF を保存しました (${pages.length} ページ)`);
        } catch (e) {
            showBanner('error', 'PDF の作成に失敗しました: ' + (e && e.message || e));
            setProgressText('PDF 作成失敗');
        } finally {
            btn.disabled = false;
        }
    }

    root.LctPdfExport = {
        configure,
        downloadBlob,
        exportTxt,
        exportMd,
        exportHtml,
        exportPdf
    };
})(typeof window !== 'undefined' ? window : globalThis);
