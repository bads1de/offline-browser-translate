// Fragment of the Local LLM Translator content script.
//
// Right-click image translation: OCR the image with the local vision model and
// translate the detected lines. Rendering lives in content/image-overlay.js.
// Loaded after content/image-overlay.js and before content/captions.js; shares
// the content script's global scope.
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

    function parsePositionAxis(token, containerSize, contentSize) {
        const free = containerSize - contentSize;
        if (!token) return free * 0.5;
        const t = String(token).toLowerCase().trim();
        if (t === 'left' || t === 'top') return 0;
        if (t === 'center') return free * 0.5;
        if (t === 'right' || t === 'bottom') return free;
        if (t.endsWith('%')) {
            const pct = parseFloat(t);
            return Number.isFinite(pct) ? free * (pct / 100) : free * 0.5;
        }
        if (t.endsWith('px')) {
            const px = parseFloat(t);
            return Number.isFinite(px) ? px : free * 0.5;
        }
        return free * 0.5;
    }

    function computeRenderedImageRect(rect, naturalWidth, naturalHeight, objectFit, objectPosition) {
        if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
        const fit = String(objectFit || 'fill').toLowerCase().trim();
        if (fit === 'fill' || !(naturalWidth > 0) || !(naturalHeight > 0)) {
            return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        }
        let renderedW = rect.width;
        let renderedH = rect.height;
        if (fit === 'contain' || (fit === 'scale-down' && (naturalWidth > rect.width || naturalHeight > rect.height))) {
            const scale = Math.min(rect.width / naturalWidth, rect.height / naturalHeight);
            renderedW = naturalWidth * scale;
            renderedH = naturalHeight * scale;
        } else if (fit === 'cover') {
            const scale = Math.max(rect.width / naturalWidth, rect.height / naturalHeight);
            renderedW = naturalWidth * scale;
            renderedH = naturalHeight * scale;
        } else if (fit === 'none' || fit === 'scale-down') {
            renderedW = naturalWidth;
            renderedH = naturalHeight;
        } else {
            return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        }
        const parts = String(objectPosition || '50% 50%').trim().split(/\s+/);
        const offsetX = parsePositionAxis(parts[0], rect.width, renderedW);
        const offsetY = parsePositionAxis(parts[1] || 'center', rect.height, renderedH);
        return {
            left: rect.left + offsetX,
            top: rect.top + offsetY,
            width: renderedW,
            height: renderedH
        };
    }

    const IMAGE_OCR_CACHE_LIMIT = 24;
    const imageOcrCache = new Map();

    function hashOcrPayload(str) {
        const s = String(str == null ? '' : str);
        if (root.LctHash && typeof root.LctHash.cyrb53 === 'function') {
            const [h1, h2] = root.LctHash.cyrb53(s);
            return h1.toString(36) + '-' + h2.toString(36) + '-' + s.length;
        }
        let h = 2166136261;
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(36) + '-' + s.length;
    }

    function buildOcrCacheKey({ imageBase64, model, profile, maxEdge }) {
        if (!imageBase64) return '';
        return [model || '', profile || '', String(maxEdge || ''), hashOcrPayload(imageBase64)].join('|');
    }

    function cloneParsedOcr(parsed) {
        if (!parsed || typeof parsed !== 'object') return null;
        return {
            positioned: !!parsed.positioned,
            lines: Array.isArray(parsed.lines)
                ? parsed.lines.map(l => ({ text: l.text, box: l.box ? { ...l.box } : null }))
                : []
        };
    }

    function getCachedOcr(key) {
        if (!key || !imageOcrCache.has(key)) return null;
        const val = imageOcrCache.get(key);
        imageOcrCache.delete(key);
        imageOcrCache.set(key, val);
        return cloneParsedOcr(val);
    }

    function setCachedOcr(key, parsed) {
        if (!key || !parsed || !Array.isArray(parsed.lines) || !parsed.lines.length) return;
        if (imageOcrCache.has(key)) imageOcrCache.delete(key);
        while (imageOcrCache.size >= IMAGE_OCR_CACHE_LIMIT) {
            const oldest = imageOcrCache.keys().next().value;
            imageOcrCache.delete(oldest);
        }
        imageOcrCache.set(key, cloneParsedOcr(parsed));
    }

    function clearOcrCache() {
        imageOcrCache.clear();
    }

    return {
        clamp, boxToPercent, isPositionedResult, findImageElement, computeRenderedImageRect,
        buildOcrCacheKey, getCachedOcr, setCachedOcr, clearOcrCache
    };
})(window);

const MAX_FALLBACK_IMAGE_BYTES = 20 * 1024 * 1024;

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

    const ocrCacheKey = window.LctImageOverlay.buildOcrCacheKey({
        imageBase64: prepared.imageBase64,
        model: settings.pdfOcrModel,
        profile,
        maxEdge
    });
    let parsed = window.LctImageOverlay.getCachedOcr(ocrCacheKey);
    if (!parsed) {
        parsed = await runImageOcr(prepared, profile, prompt, maxTokens);
        if (generation !== imageTranslationGeneration) return;
        window.LctImageOverlay.setCachedOcr(ocrCacheKey, parsed);
    }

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
