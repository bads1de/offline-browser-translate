// Fragment of the Local LLM Translator content script.
//
// Right-click image translation: OCR the image with the local vision model and
// overlay the translation on the page. Loaded after content/selection.js and
// before content/captions.js; shares the content script's global scope.
//
// DOM-independent helpers are exposed on window.LctImageOverlay so the
// browser-free tests can evaluate them without a DOM.

window.LctImageOverlay = (function (root) {
    'use strict';
    if (root.LctImageOverlay) return root.LctImageOverlay;

    function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function boxToPercent(box, imgWidth, imgHeight) {
        if (!box || !(imgWidth > 0) || !(imgHeight > 0)) return null;
        const left = clamp((box.x0 / imgWidth) * 100, 0, 100);
        const top = clamp((box.y0 / imgHeight) * 100, 0, 100);
        const width = clamp(((box.x1 - box.x0) / imgWidth) * 100, 0, 100 - left);
        const height = clamp(((box.y1 - box.y0) / imgHeight) * 100, 0, 100 - top);
        if (!(width > 0) || !(height > 0)) return null;
        return { left, top, width, height };
    }

    function isPositionedResult(parsed) {
        return !!(parsed && parsed.positioned && Array.isArray(parsed.lines)
            && parsed.lines.length > 0 && parsed.lines.every(line => line && line.box));
    }

    function findImageElement(doc, srcUrl) {
        if (!doc || !srcUrl || !doc.images) return null;
        let best = null;
        let bestArea = 0;
        for (const img of Array.from(doc.images)) {
            if (!img) continue;
            if (img.currentSrc !== srcUrl && img.src !== srcUrl) continue;
            const rect = img.getBoundingClientRect ? img.getBoundingClientRect() : null;
            if (!rect || !(rect.width > 0) || !(rect.height > 0)) continue;
            const area = rect.width * rect.height;
            if (area > bestArea) { best = img; bestArea = area; }
        }
        return best;
    }

    return { clamp, boxToPercent, isPositionedResult, findImageElement };
})(window);

const MAX_FALLBACK_IMAGE_BYTES = 20 * 1024 * 1024;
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
        .img-frame { position: fixed; pointer-events: none; }
        .img-frame[hidden] { display: none; }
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
        }
        .img-close {
            position: fixed;
            width: 24px;
            height: 24px;
            padding: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            border: 1px solid #D64560;
            border-radius: 7px;
            background: #12121A;
            color: #F2EDEE;
            font: 15px/1 system-ui, sans-serif;
            cursor: pointer;
            pointer-events: auto;
            opacity: 0.85;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
        }
        .img-close[hidden] { display: none; }
        .img-close:hover { opacity: 1; background: #1E1E2B; }
        .img-close:focus-visible { outline: 2px solid #E85A72; outline-offset: 2px; }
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
        .img-panel-close {
            width: 22px;
            height: 22px;
            padding: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            border: 1px solid rgba(214, 69, 96, 0.55);
            border-radius: 6px;
            background: transparent;
            color: #F2EDEE;
            font: 14px/1 system-ui, sans-serif;
            cursor: pointer;
        }
        .img-panel-close:hover { background: #1E1E2B; }
        .img-panel-close:focus-visible { outline: 2px solid #E85A72; outline-offset: 2px; }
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
        frame.appendChild(el);
    });
    root.appendChild(frame);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'img-close';
    closeBtn.textContent = '×';
    closeBtn.title = imageText('Close', '閉じる');
    closeBtn.setAttribute('aria-label', closeBtn.title);
    closeBtn.addEventListener('click', cancelImageTranslation);
    root.appendChild(closeBtn);

    const reposition = () => {
        if (!imageEl || imageEl.isConnected === false) { closeImageOverlay(); return; }
        const rect = imageEl.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) {
            frame.hidden = true;
            closeBtn.hidden = true;
            return;
        }
        const offscreen = rect.bottom < 0 || rect.top > window.innerHeight
            || rect.right < 0 || rect.left > window.innerWidth;
        frame.hidden = offscreen;
        closeBtn.hidden = offscreen;
        if (offscreen) return;
        frame.style.left = rect.left + 'px';
        frame.style.top = rect.top + 'px';
        frame.style.width = rect.width + 'px';
        frame.style.height = rect.height + 'px';
        for (const line of lineEls) {
            const boxHeight = rect.height * (line.pct.height / 100);
            line.el.style.fontSize = window.LctImageOverlay.clamp(boxHeight * 0.78, 8, 28) + 'px';
        }
        const size = 24;
        closeBtn.style.left = window.LctImageOverlay.clamp(
            rect.right - size - 4, 4, Math.max(4, window.innerWidth - size - 4)) + 'px';
        closeBtn.style.top = window.LctImageOverlay.clamp(
            rect.top + 4, 4, Math.max(4, window.innerHeight - size - 4)) + 'px';
    };
    trackImageOverlay(host, root, 'positioned', imageEl, reposition);
}

function renderPanelImageOverlay(imageEl, lines) {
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
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'img-panel-close';
    closeBtn.textContent = '×';
    closeBtn.title = imageText('Close', '閉じる');
    closeBtn.setAttribute('aria-label', closeBtn.title);
    closeBtn.addEventListener('click', cancelImageTranslation);
    head.append(title, closeBtn);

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

function loadImageElement(dataUrl) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(imageText('Could not load the image', '画像を読み込めませんでした')));
        img.src = dataUrl;
    });
}

async function fetchImageAsDataUrl(srcUrl) {
    if (!srcUrl) return '';
    if (/^data:image\//i.test(srcUrl)) {
        const comma = srcUrl.indexOf(',');
        if (comma === -1) return '';
        const payloadLength = srcUrl.length - comma - 1;
        if (payloadLength > Math.ceil(MAX_FALLBACK_IMAGE_BYTES / 3) * 4) return '';
        return srcUrl;
    }
    try {
        const resp = await fetch(srcUrl, { credentials: 'include', redirect: 'follow' });
        if (!resp || !resp.ok) return '';
        const blob = await resp.blob();
        if (!blob || !blob.size || blob.size > MAX_FALLBACK_IMAGE_BYTES) return '';
        const typed = blob.type ? blob : new Blob([blob], { type: 'image/png' });
        return await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => resolve('');
            reader.readAsDataURL(typed);
        });
    } catch (e) {
        return '';
    }
}

function downscaleImageToOcrBase64(img, maxEdge) {
    const naturalW = img.naturalWidth || img.width || 0;
    const naturalH = img.naturalHeight || img.height || 0;
    if (!naturalW || !naturalH) {
        throw new Error(imageText('Could not read the image size', '画像のサイズを取得できませんでした'));
    }
    const scale = Math.min(1, maxEdge / Math.max(naturalW, naturalH));
    const width = Math.max(1, Math.round(naturalW * scale));
    const height = Math.max(1, Math.round(naturalH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(imageText('Could not process the image', '画像を処理できませんでした'));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { imageBase64: dataUrl.split(',')[1] || '', width, height };
}

async function runImageOcr(prepared, profile, prompt, maxTokens) {
    const request = (promptText) => browserAPI.runtime.sendMessage({
        type: 'OCR_PAGE',
        imageBase64: prepared.imageBase64,
        mimeType: 'image/jpeg',
        prompt: promptText,
        maxTokens
    });
    const resp = await request(prompt);
    if (!resp || !resp.ok) {
        throw new Error((resp && resp.error) || imageText('OCR failed', 'OCR に失敗しました'));
    }
    if (resp.finishReason === 'length') {
        throw new Error(imageText('OCR output was truncated (context limit?)',
            'OCR の出力が途中で切れました（コンテキスト不足の可能性があります）'));
    }
    let parsed = LctPdfOcr.parseOcrOutput(resp.content, profile, prepared.width, prepared.height);
    if (!parsed.lines.length || LctPdfOcr.realCharCount(parsed.lines.map(l => l.text).join('\n')) < 2) {
        const retry = await request(LctPdfOcr.PROFILES.generic.prompt);
        if (retry && retry.ok) {
            const retryParsed = LctPdfOcr.parseOcrOutput(retry.content, 'generic', prepared.width, prepared.height);
            if (retryParsed.lines.length) parsed = retryParsed;
        }
    }
    if (!parsed.lines.length) {
        throw new Error(imageText('No text found in the image', '画像から文字を読み取れませんでした'));
    }
    return parsed;
}

async function runImageTranslation(message, generation) {
    const srcUrl = typeof message.srcUrl === 'string' ? message.srcUrl : '';
    const targetLanguage = message.targetLanguage || currentTargetLanguage || 'en';
    const sourceLanguage = message.sourceLanguage || currentSourceLanguage || 'auto';

    let settings = null;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'GET_SETTINGS' });
        settings = res && res.settings;
    } catch (e) {
        settings = null;
    }
    if (generation !== imageTranslationGeneration) return;
    if (!settings || !settings.pdfOcrModel) {
        throw new Error(imageText('Set an OCR model in Options (PDF section) first',
            '先にオプションの PDF セクションで OCR モデルを設定してください'));
    }

    const imageEl = srcUrl ? window.LctImageOverlay.findImageElement(document, srcUrl) : null;
    showImageStatusOverlay(imageEl, imageText('Translating image…', '画像を翻訳中…'));

    let contextLength = null;
    if (LctPdfOcr.isAutoMaxEdge(settings.pdfOcrMaxEdge)) {
        try {
            const ctxRes = await browserAPI.runtime.sendMessage({
                type: 'GET_MODEL_CONTEXT',
                modelId: settings.pdfOcrModel
            });
            contextLength = ctxRes && ctxRes.contextLength;
        } catch (e) {
            contextLength = null;
        }
    }
    if (generation !== imageTranslationGeneration) return;

    const maxEdge = LctPdfOcr.resolveMaxEdge(settings, contextLength);
    const profile = LctPdfOcr.resolveProfile(settings);
    const prompt = (LctPdfOcr.PROFILES[profile] || LctPdfOcr.PROFILES.generic).prompt;
    const maxTokens = Number(settings.pdfOcrMaxTokens) || LctPdfOcr.DEFAULT_MAX_TOKENS;

    let dataUrl = typeof message.imageDataUrl === 'string' ? message.imageDataUrl : '';
    if (!dataUrl) dataUrl = await fetchImageAsDataUrl(srcUrl);
    if (generation !== imageTranslationGeneration) return;
    if (!dataUrl) {
        throw new Error(imageText('Could not load the image', '画像を読み込めませんでした'));
    }

    const img = await loadImageElement(dataUrl);
    if (generation !== imageTranslationGeneration) return;
    const prepared = downscaleImageToOcrBase64(img, maxEdge);

    const parsed = await runImageOcr(prepared, profile, prompt, maxTokens);
    if (generation !== imageTranslationGeneration) return;

    const lines = parsed.lines || [];
    const texts = lines.map((line, index) => ({ id: index, text: line.text }));
    let response;
    try {
        response = await LctTranslateClient.translate(
            (payload) => browserAPI.runtime.sendMessage(payload),
            texts,
            { targetLanguage, sourceLanguage }
        );
    } catch (e) {
        debugWarn('[Translator] Image translation request failed:', e);
        throw new Error((e && e.message) || imageText('Image translation failed', '画像の翻訳に失敗しました'));
    }
    if (generation !== imageTranslationGeneration) return;
    const translations = Array.isArray(response && response.translations) ? response.translations : [];

    let translatedCount = 0;
    let firstError = '';
    const translatedLines = lines.map((line, index) => {
        const found = translations.find(item => item && item.id === index);
        if (found && !found.error && typeof found.text === 'string' && found.text.trim()) {
            translatedCount++;
            return { text: line.text, box: line.box || null, translated: found.text };
        }
        if (!firstError && found && typeof found.error === 'string' && found.error.trim()) {
            firstError = found.error.trim();
        }
        return { text: line.text, box: line.box || null, translated: line.text };
    });
    if (!translatedCount) {
        throw new Error(firstError || imageText('Image translation failed', '画像の翻訳に失敗しました'));
    }

    renderImageOverlay({
        imageEl,
        parsed,
        lines: translatedLines,
        width: prepared.width,
        height: prepared.height
    });
}

function startImageTranslation(message) {
    const generation = ++imageTranslationGeneration;
    closeImageOverlay();
    runImageTranslation(message, generation).catch(err => {
        if (generation !== imageTranslationGeneration) return;
        closeImageOverlay();
        const text = (err && err.message) || imageText('Image translation failed', '画像の翻訳に失敗しました');
        showToast(text, true);
    });
}
