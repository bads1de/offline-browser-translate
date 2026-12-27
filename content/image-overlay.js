// Fragment of the Local LLM Translator content script.
//
// Image translation overlay UI: status pill, positioned overlay, bilingual
// panel, and the overlay toolbar. Loaded before content/image.js; shares the
// content script's global scope.

let imageTranslationGeneration = 0;
let imageOverlay = null; // { host, root, kind, onScroll }

function imageText(en, jp) {
    return String(navigator.language || '').toLowerCase().startsWith('ja') ? jp : en;
}

function closeImageOverlay() {
    if (!imageOverlay) return;
    window.removeEventListener('scroll', imageOverlay.onScroll, true);
    window.removeEventListener('resize', imageOverlay.onScroll);
    document.removeEventListener('keydown', onImageOverlayKey);
    const host = imageOverlay.host;
    imageOverlay = null;
    try {
        if (host && host.parentNode) host.parentNode.removeChild(host);
    } catch (e) { /* already detached */ }
}

function cancelImageTranslation() {
    imageTranslationGeneration++;
    closeImageOverlay();
}

function onImageOverlayKey(event) {
    if (event && event.key === 'Escape') cancelImageTranslation();
}

function createImageOverlayHost() {
    const host = document.createElement('div');
    host.id = 'lct-image-overlay';
    host.setAttribute('translate', 'no');
    host.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
        :host { color-scheme: light dark; }
        * { box-sizing: border-box; }
        .img-frame { position: fixed; pointer-events: none; overflow: hidden; }
        .img-frame[hidden] { display: none; }
        .img-canvas { position: absolute; pointer-events: none; }
        .img-frame.is-original .img-line { opacity: 0; }
        .img-line {
            position: absolute;
            display: flex;
            align-items: center;
            justify-content: center;
            overflow: hidden;
            padding: 0 2px;
            text-align: center;
            line-height: 1.15;
            white-space: normal;
            word-break: break-word;
            background: rgba(12, 12, 14, 0.88);
            color: #F2EDEE;
            border: 1px solid rgba(214, 69, 96, 0.55);
            border-radius: 3px;
            text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
            transition: opacity 0.12s ease;
        }
        .img-toolbar {
            position: fixed;
            display: flex;
            align-items: center;
            gap: 4px;
            pointer-events: auto;
        }
        .img-toolbar[hidden] { display: none; }
        .img-tool-btn, .img-close {
            height: 24px;
            padding: 0 7px;
            display: flex;
            align-items: center;
            justify-content: center;
            border: 1px solid #D64560;
            border-radius: 7px;
            background: #12121A;
            color: #F2EDEE;
            font: 11px/1 system-ui, sans-serif;
            cursor: pointer;
            pointer-events: auto;
            opacity: 0.9;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
            white-space: nowrap;
        }
        .img-close {
            width: 24px;
            padding: 0;
            font-size: 15px;
        }
        .img-tool-btn[aria-pressed="true"] {
            background: #D64560;
            color: #FFFFFF;
            opacity: 1;
        }
        .img-tool-btn:hover, .img-close:hover { opacity: 1; background: #1E1E2B; }
        .img-tool-btn[aria-pressed="true"]:hover { background: #E85A72; }
        .img-tool-btn:focus-visible, .img-close:focus-visible { outline: 2px solid #E85A72; outline-offset: 2px; }
        .img-status {
            position: fixed;
            padding: 5px 10px;
            border: 1px solid #D64560;
            border-radius: 7px;
            background: #12121A;
            color: #F2EDEE;
            font: 12px/1.3 system-ui, sans-serif;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
            pointer-events: none;
            white-space: nowrap;
        }
        .img-panel {
            position: fixed;
            pointer-events: auto;
            width: min(380px, calc(100vw - 16px));
            max-height: 40vh;
            display: flex;
            flex-direction: column;
            background: #12121A;
            color: #F2EDEE;
            border: 1px solid #D64560;
            border-radius: 8px;
            box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
            font: 13px/1.45 system-ui, sans-serif;
        }
        .img-panel-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 10px;
            border-bottom: 1px solid rgba(214, 69, 96, 0.35);
            font-weight: 600;
        }
        .img-panel-actions {
            display: flex;
            align-items: center;
            gap: 4px;
        }
        .img-panel-btn, .img-panel-close {
            height: 22px;
            padding: 0 7px;
            display: flex;
            align-items: center;
            justify-content: center;
            border: 1px solid rgba(214, 69, 96, 0.55);
            border-radius: 6px;
            background: transparent;
            color: #F2EDEE;
            font: 11px/1 system-ui, sans-serif;
            cursor: pointer;
            white-space: nowrap;
        }
        .img-panel-close {
            width: 22px;
            padding: 0;
            font-size: 14px;
        }
        .img-panel-btn:hover, .img-panel-close:hover { background: #1E1E2B; }
        .img-panel-btn:focus-visible, .img-panel-close:focus-visible { outline: 2px solid #E85A72; outline-offset: 2px; }
        .img-panel-body {
            padding: 8px 10px;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .img-pair { display: flex; flex-direction: column; gap: 2px; }
        .img-pair-orig { font-size: 11px; color: #b9b2b6; white-space: pre-wrap; word-break: break-word; }
        .img-pair-trans { color: #F2EDEE; white-space: pre-wrap; word-break: break-word; }
    `;
    root.appendChild(style);
    document.documentElement.appendChild(host);
    return { host, root };
}

function copyImageTranslationText(lines, btn) {
    const text = (lines || []).map(l => l && l.translated).filter(Boolean).join('\n');
    if (!text) return Promise.resolve(false);
    const prevLabel = btn ? btn.textContent : '';
    const markCopied = () => {
        if (!btn) return;
        btn.textContent = imageText('Copied', 'コピー済');
        setTimeout(() => {
            if (btn.isConnected !== false) btn.textContent = prevLabel;
        }, 1500);
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text).then(() => {
            markCopied();
            return true;
        }).catch(() => false);
    }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
        document.body.appendChild(ta);
        ta.select();
        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        ta.remove();
        if (ok) markCopied();
        return Promise.resolve(ok);
    } catch (e) {
        return Promise.resolve(false);
    }
}

function trackImageOverlay(host, root, kind, imageEl, reposition) {
    reposition();
    imageOverlay = { host, root, kind, imageEl, onScroll: reposition };
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    document.addEventListener('keydown', onImageOverlayKey);
}

function showImageStatusOverlay(imageEl, message) {
    closeImageOverlay();
    const { host, root } = createImageOverlayHost();
    const status = document.createElement('div');
    status.className = 'img-status';
    status.textContent = message;
    root.appendChild(status);

    const reposition = () => {
        const rect = imageEl && imageEl.isConnected !== false ? imageEl.getBoundingClientRect() : null;
        const width = status.offsetWidth || 140;
        if (rect && rect.width > 0 && rect.height > 0) {
            status.style.left = window.LctImageOverlay.clamp(
                rect.left + rect.width / 2 - width / 2, 8, Math.max(8, window.innerWidth - width - 8)) + 'px';
            status.style.top = window.LctImageOverlay.clamp(rect.bottom + 8, 8, Math.max(8, window.innerHeight - 32)) + 'px';
            status.style.right = 'auto';
            status.style.bottom = 'auto';
        } else {
            status.style.left = 'auto';
            status.style.top = 'auto';
            status.style.right = '16px';
            status.style.bottom = '72px';
        }
    };
    trackImageOverlay(host, root, 'status', imageEl, reposition);
}

function renderPositionedImageOverlay(imageEl, lines, imgWidth, imgHeight) {
    closeImageOverlay();
    const { host, root } = createImageOverlayHost();
    const frame = document.createElement('div');
    frame.className = 'img-frame';
    const canvas = document.createElement('div');
    canvas.className = 'img-canvas';
    const lineEls = [];
    lines.forEach((line) => {
        const pct = window.LctImageOverlay.boxToPercent(line.box, imgWidth, imgHeight);
        if (!pct) return;
        const el = document.createElement('div');
        el.className = 'img-line';
        el.style.left = pct.left + '%';
        el.style.top = pct.top + '%';
        el.style.width = pct.width + '%';
        el.style.height = pct.height + '%';
        el.textContent = line.translated;
        lineEls.push({ el, pct });
        canvas.appendChild(el);
    });
    frame.appendChild(canvas);
    root.appendChild(frame);

    const toolbar = document.createElement('div');
    toolbar.className = 'img-toolbar';

    const origBtn = document.createElement('button');
    origBtn.type = 'button';
    origBtn.className = 'img-tool-btn img-btn-orig';
    origBtn.textContent = imageText('Orig', '原文');
    origBtn.title = imageText('Toggle original image', '原文画像と切替');
    origBtn.setAttribute('aria-pressed', 'false');
    origBtn.addEventListener('click', () => {
        const showingOrig = frame.classList.toggle('is-original');
        origBtn.setAttribute('aria-pressed', showingOrig ? 'true' : 'false');
    });

    const panelBtn = document.createElement('button');
    panelBtn.type = 'button';
    panelBtn.className = 'img-tool-btn img-btn-panel';
    panelBtn.textContent = imageText('List', '対訳');
    panelBtn.title = imageText('Open bilingual panel', '対訳パネルで表示');
    panelBtn.addEventListener('click', () => {
        renderPanelImageOverlay(imageEl, lines, { canSwitchToOverlay: true, imgWidth, imgHeight });
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'img-tool-btn img-btn-copy';
    copyBtn.textContent = imageText('Copy', 'コピー');
    copyBtn.title = imageText('Copy translated text', '訳文をコピー');
    copyBtn.addEventListener('click', () => {
        copyImageTranslationText(lines, copyBtn);
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'img-close';
    closeBtn.textContent = '×';
    closeBtn.title = imageText('Close', '閉じる');
    closeBtn.setAttribute('aria-label', closeBtn.title);
    closeBtn.addEventListener('click', cancelImageTranslation);

    toolbar.append(origBtn, panelBtn, copyBtn, closeBtn);
    root.appendChild(toolbar);

    const reposition = () => {
        if (!imageEl || imageEl.isConnected === false) { closeImageOverlay(); return; }
        const rect = imageEl.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) {
            frame.hidden = true;
            toolbar.hidden = true;
            return;
        }
        const offscreen = rect.bottom < 0 || rect.top > window.innerHeight
            || rect.right < 0 || rect.left > window.innerWidth;
        frame.hidden = offscreen;
        toolbar.hidden = offscreen;
        if (offscreen) return;

        const cs = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(imageEl) : null;
        const rendered = window.LctImageOverlay.computeRenderedImageRect(
            rect,
            imageEl.naturalWidth || imgWidth,
            imageEl.naturalHeight || imgHeight,
            cs && cs.objectFit,
            cs && cs.objectPosition
        ) || rect;

        frame.style.left = rect.left + 'px';
        frame.style.top = rect.top + 'px';
        frame.style.width = rect.width + 'px';
        frame.style.height = rect.height + 'px';

        canvas.style.left = (rendered.left - rect.left) + 'px';
        canvas.style.top = (rendered.top - rect.top) + 'px';
        canvas.style.width = rendered.width + 'px';
        canvas.style.height = rendered.height + 'px';

        for (const line of lineEls) {
            const boxHeight = rendered.height * (line.pct.height / 100);
            line.el.style.fontSize = window.LctImageOverlay.clamp(boxHeight * 0.78, 8, 28) + 'px';
        }
        const barWidth = toolbar.offsetWidth || 160;
        const barHeight = toolbar.offsetHeight || 24;
        toolbar.style.left = window.LctImageOverlay.clamp(
            rect.right - barWidth - 4, 4, Math.max(4, window.innerWidth - barWidth - 4)) + 'px';
        toolbar.style.top = window.LctImageOverlay.clamp(
            rect.top + 4, 4, Math.max(4, window.innerHeight - barHeight - 4)) + 'px';
    };
    trackImageOverlay(host, root, 'positioned', imageEl, reposition);
}

function renderPanelImageOverlay(imageEl, lines, options = {}) {
    closeImageOverlay();
    const { host, root } = createImageOverlayHost();
    const panel = document.createElement('div');
    panel.className = 'img-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', imageText('Image translation', '画像の翻訳'));

    const head = document.createElement('div');
    head.className = 'img-panel-head';
    const title = document.createElement('span');
    title.textContent = imageText('Image translation', '画像の翻訳');

    const actions = document.createElement('div');
    actions.className = 'img-panel-actions';

    if (options && options.canSwitchToOverlay && imageEl && imageEl.isConnected !== false) {
        const overlayBtn = document.createElement('button');
        overlayBtn.type = 'button';
        overlayBtn.className = 'img-panel-btn img-panel-overlay';
        overlayBtn.textContent = imageText('Overlay', '画像上');
        overlayBtn.title = imageText('Back to image overlay', '画像上オーバーレイに戻す');
        overlayBtn.addEventListener('click', () => {
            renderPositionedImageOverlay(imageEl, lines, options.imgWidth, options.imgHeight);
        });
        actions.appendChild(overlayBtn);
    }

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'img-panel-btn img-panel-copy';
    copyBtn.textContent = imageText('Copy', 'コピー');
    copyBtn.title = imageText('Copy translated text', '訳文をコピー');
    copyBtn.addEventListener('click', () => {
        copyImageTranslationText(lines, copyBtn);
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'img-panel-close';
    closeBtn.textContent = '×';
    closeBtn.title = imageText('Close', '閉じる');
    closeBtn.setAttribute('aria-label', closeBtn.title);
    closeBtn.addEventListener('click', cancelImageTranslation);

    actions.append(copyBtn, closeBtn);
    head.append(title, actions);

    const body = document.createElement('div');
    body.className = 'img-panel-body';
    lines.forEach((line) => {
        const pair = document.createElement('div');
        pair.className = 'img-pair';
        const orig = document.createElement('div');
        orig.className = 'img-pair-orig';
        orig.textContent = line.text;
        const trans = document.createElement('div');
        trans.className = 'img-pair-trans';
        trans.textContent = line.translated;
        pair.append(orig, trans);
        body.appendChild(pair);
    });
    panel.append(head, body);
    root.appendChild(panel);

    const reposition = () => {
        const width = panel.offsetWidth || 360;
        const height = panel.offsetHeight || 180;
        let left;
        let top;
        const hasImage = imageEl && imageEl.isConnected !== false;
        const rect = hasImage ? imageEl.getBoundingClientRect() : null;
        if (rect && rect.width > 0 && rect.height > 0) {
            left = window.LctImageOverlay.clamp(rect.left, 8, Math.max(8, window.innerWidth - width - 8));
            top = rect.bottom + 8;
            if (top + height > window.innerHeight - 8) top = rect.top - height - 8;
            top = window.LctImageOverlay.clamp(top, 8, Math.max(8, window.innerHeight - height - 8));
        } else {
            left = Math.max(8, window.innerWidth - width - 16);
            top = Math.max(8, window.innerHeight - height - 72);
        }
        panel.style.left = left + 'px';
        panel.style.top = top + 'px';
    };
    trackImageOverlay(host, root, 'panel', imageEl, reposition);
}

function renderImageOverlay({ imageEl, parsed, lines, width, height }) {
    const positioned = !!(imageEl && window.LctImageOverlay.isPositionedResult(parsed)
        && lines.some(line => window.LctImageOverlay.boxToPercent(line.box, width, height)));
    if (positioned) {
        renderPositionedImageOverlay(imageEl, lines, width, height);
    } else {
        renderPanelImageOverlay(imageEl, lines);
    }
}
