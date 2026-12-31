/**
 * PDF viewer canvas rendering and overlay layout helpers.
 *
 * Classic script loaded before viewer.js; exposes `LctPdfRenderer` and
 * receives the viewer's state/Layout/dbg helpers through configure().
 */
(function (root) {
    'use strict';
    if (root.LctPdfRenderer) return;

    const FONT = '"Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Noto Sans JP", "Meiryo", system-ui, sans-serif';

    let ctx = null;
    let measureCtx = null;

    function configure(context) { ctx = context; }

    function getMeasureCtx() {
        if (!measureCtx) {
            measureCtx = document.createElement('canvas').getContext('2d');
        }
        return measureCtx;
    }

    const measureWith = canvasCtx => (text, size) => {
        canvasCtx.font = size + 'px ' + FONT;
        return canvasCtx.measureText(text).width;
    };

    // Render a PDF page onto a white-background canvas. pdf.js leaves the canvas
    // transparent, so composite onto white (background sampling and JPEG export
    // both need an opaque paper color).
    async function renderPageToCanvas(page, viewport, { canvas = null, width = null, height = null } = {}) {
        const cv = canvas || document.createElement('canvas');
        cv.width = Math.max(1, width != null ? width : Math.floor(viewport.width));
        cv.height = Math.max(1, height != null ? height : Math.floor(viewport.height));
        const canvasCtx = cv.getContext('2d');
        const tmp = document.createElement('canvas');
        tmp.width = cv.width;
        tmp.height = cv.height;
        await page.render({ canvasContext: tmp.getContext('2d'), viewport }).promise;
        canvasCtx.fillStyle = '#ffffff';
        canvasCtx.fillRect(0, 0, cv.width, cv.height);
        canvasCtx.drawImage(tmp, 0, 0);
        return cv;
    }

    async function renderPageThumbnail(pageObj, canvas, width, height) {
        if (!pageObj || !canvas) return;
        const canvasCtx = canvas.getContext('2d');
        if (!canvasCtx) return;
        canvas.width = width;
        canvas.height = height;
        if (pageObj.rendered && pageObj.canvas && pageObj.canvas.width > 0) {
            canvasCtx.fillStyle = '#ffffff';
            canvasCtx.fillRect(0, 0, width, height);
            canvasCtx.drawImage(pageObj.canvas, 0, 0, width, height);
            return;
        }
        const scale = width / pageObj.vp.width;
        const viewport = pageObj.page.getViewport({ scale });
        await renderPageToCanvas(pageObj.page, viewport, { canvas, width, height });
    }

    function setupObserver() {
        const { state } = ctx;
        if (state.observer) state.observer.disconnect();
        state.observer = new IntersectionObserver(entries => {
            for (const en of entries) {
                if (!en.isIntersecting) continue;
                const p = state.pages.find(x => x.canvasWrap === en.target);
                if (p) renderPage(p);
            }
        }, { rootMargin: '400px' });
        for (const p of state.pages) state.observer.observe(p.canvasWrap);
    }

    function markUnrendered() {
        for (const p of ctx.state.pages) p.rendered = false;
    }

    async function renderVisible() {
        for (const p of ctx.state.pages) {
            const r = p.canvasWrap.getBoundingClientRect();
            if (r.bottom > -400 && r.top < window.innerHeight + 400) await renderPage(p);
        }
    }

    async function renderPage(p) {
        const { state, dbg } = ctx;
        if (p.rendered) return;
        const wrapW = p.canvasWrap.clientWidth;
        if (!wrapW) return;
        const dpr = window.devicePixelRatio || 1;
        const scale = (wrapW / p.vp.width) * state.scale * dpr;
        const viewport = p.page.getViewport({ scale });
        p.canvas.width = Math.max(1, Math.floor(viewport.width));
        p.canvas.height = Math.max(1, Math.floor(viewport.height));
        try {
            await renderPageToCanvas(p.page, viewport, { canvas: p.canvas });
            p.rendered = true;
            layoutOverlay(p);
            if (state.sidebar) state.sidebar.syncThumbnailFromMain(p);
        } catch (e) {
            if (e && e.name === 'RenderingCancelledException') return;
            dbg('render failed for page', p.i, e && e.message);
        }
    }

    function sampleBg(canvasCtx, canvas, vp, bbox) {
        if (!canvas.width || !canvas.height) return { bg: '#ffffff', color: '#111' };
        const dk = canvas.width / vp.width;
        const H = vp.height;
        // Sample the four corners (in the bbox padding zone, usually paper) and keep
        // the lightest, so a corner landing on a dark glyph does not poison the mask.
        const pts = [
            [bbox.x0 + 1, bbox.top - 1], [bbox.x1 - 1, bbox.top - 1],
            [bbox.x0 + 1, bbox.bottom + 1], [bbox.x1 - 1, bbox.bottom + 1]
        ];
        let best = [255, 255, 255], bestLum = -1;
        for (const [px, py] of pts) {
            const sx = Math.max(0, Math.min(canvas.width - 1, Math.floor(px * dk)));
            const sy = Math.max(0, Math.min(canvas.height - 1, Math.floor((H - py) * dk)));
            try {
                const d = canvasCtx.getImageData(sx, sy, 1, 1).data;
                const lum = 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
                if (lum > bestLum) { bestLum = lum; best = [d[0], d[1], d[2]]; }
            } catch (e) { /* ignore */ }
        }
        const lum = (0.299 * best[0] + 0.587 * best[1] + 0.114 * best[2]) / 255;
        return { bg: `rgb(${best[0]},${best[1]},${best[2]})`, color: lum > 0.5 ? '#111' : '#f5f5f5' };
    }

    function layoutOverlay(p) {
        const { state, Layout } = ctx;
        if (state.mode !== 'overlay') return;
        const k = p.canvasWrap.clientWidth / p.vp.width;   // CSS px per PDF unit
        if (!k) return;
        const measure = measureWith(getMeasureCtx());
        for (const ref of p.paras) {
            const box = ref.box;
            const st = ref.trans.dataset.state;
            if (st === 'pending' || !ref.bbox) { box.style.display = 'none'; continue; }
            box.style.display = 'block';
            const { bg, color } = sampleBg(p.ctx, p.canvas, p.vp, ref.bbox);
            box.style.background = bg;
            box.style.color = color;
            const bw = box.clientWidth - 2, bh = box.clientHeight - 2;
            if (bw <= 0 || bh <= 0) continue;
            const fit = Layout.fitText(measure, ref.trans.textContent, bw, bh, ref.fontSize * k, 5, 1.2);
            box.style.fontSize = fit.size + 'px';
            box.style.lineHeight = String(fit.lineHeight);
            box.textContent = fit.lines.join('\n');
        }
    }

    root.LctPdfRenderer = {
        FONT,
        configure,
        measureWith,
        renderPageToCanvas,
        renderPageThumbnail,
        setupObserver,
        markUnrendered,
        renderVisible,
        renderPage,
        sampleBg,
        layoutOverlay
    };
})(typeof window !== 'undefined' ? window : globalThis);
