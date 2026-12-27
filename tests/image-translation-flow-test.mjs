// Image translation flow: OCR request, retry, OCR cache, translation,
// error handling, cancellation, and overlay lifecycle.
//
// Exercises content/image.js + content/image-overlay.js in a VM with a small
// fake DOM and a scripted background, complementing image-translation-test.mjs
// (pure helpers + wiring) and ux-enhancements-test.mjs (overlay rendering).
//
// Run: node tests/image-translation-flow-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + JSON.stringify(detail));
    }
}

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const DOTS_JSON = JSON.stringify([{ bbox: [80, 80, 480, 104], category: 'text', text: 'Hello' }]);
const baseSettings = (over = {}) => ({
    pdfOcrModel: 'dots-ocr',
    pdfOcrProfile: 'dots-json',
    pdfOcrMaxEdge: 1200,
    pdfOcrMaxTokens: 512,
    ...over,
});
const IMAGE_MESSAGE = {
    imageDataUrl: 'data:image/png;base64,AAAA',
    targetLanguage: 'ja',
    sourceLanguage: 'en',
};

function createFlow({ sendMessage, imageSize = { width: 800, height: 400 } } = {}) {
    const calls = { status: [], close: 0, render: [], debugWarn: [], toast: [] };
    const messages = [];
    const ctx = {
        console, Date, Math, Map, Set, Array, Promise, Object, JSON, Error,
        Number, String, parseInt, parseFloat, isNaN, queueMicrotask,
        setTimeout, clearTimeout,
        navigator: { language: 'en' },
        currentTargetLanguage: 'ja',
        currentSourceLanguage: 'en',
        __calls: calls,
        debugWarn: (...args) => calls.debugWarn.push(args),
        showToast: (...args) => calls.toast.push(args),
        document: {
            createElement(tag) {
                if (tag === 'canvas') {
                    return {
                        width: 0,
                        height: 0,
                        getContext: () => ({ fillStyle: '', fillRect() {}, drawImage() {} }),
                        toDataURL: () => 'data:image/jpeg;base64,QUJDREVG'
                    };
                }
                return {};
            }
        }
    };
    ctx.Image = class {
        constructor() {
            this.naturalWidth = imageSize.width;
            this.naturalHeight = imageSize.height;
            this.width = imageSize.width;
            this.height = imageSize.height;
        }
        set src(value) {
            this._src = value;
            Promise.resolve().then(() => { if (this.onload) this.onload(); });
        }
        get src() { return this._src; }
    };
    ctx.browserAPI = {
        runtime: {
            sendMessage(message) {
                messages.push(message);
                return sendMessage ? Promise.resolve(sendMessage(message)) : Promise.resolve({});
            }
        }
    };
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    for (const rel of [
        'hash.js', 'pdf/ocr.js', 'translate-client.js',
        'content/image-overlay.js', 'content/image.js'
    ]) {
        vm.runInContext(read(rel), ctx);
    }
    vm.runInContext(`
        globalThis.closeImageOverlay = function () { __calls.close++; };
        globalThis.showImageStatusOverlay = function (el, msg) { __calls.status.push(msg); };
        globalThis.renderImageOverlay = function (data) { __calls.render.push(data); };
    `, ctx);
    return { ctx, calls, messages };
}

function routeSender({ settings, ocr, translate, contextLength = 4096 }) {
    return (message) => {
        switch (message.type) {
            case 'GET_SETTINGS':
                return { settings };
            case 'GET_MODEL_CONTEXT':
                return { contextLength };
            case 'OCR_PAGE':
                return typeof ocr === 'function' ? ocr(message) : ocr;
            case 'TRANSLATE':
                if (translate) return typeof translate === 'function' ? translate(message) : translate;
                return {
                    translations: (message.texts || []).map((item) => ({
                        id: item.id,
                        text: '訳:' + item.text
                    }))
                };
            default:
                return {};
        }
    };
}

const byType = (messages, type) => messages.filter((m) => m.type === type);
const currentGeneration = (ctx) => vm.runInContext('imageTranslationGeneration', ctx);

// ---------------------------------------------------------------------------
// 1. Happy path + OCR result cache
// ---------------------------------------------------------------------------
console.log('1. OCR -> translation -> overlay rendering and OCR cache reuse:');
{
    const flow = createFlow({
        sendMessage: routeSender({
            settings: baseSettings(),
            ocr: { ok: true, content: DOTS_JSON },
            translate: { translations: [{ id: 0, text: 'こんにちは' }] }
        })
    });
    await flow.ctx.runImageTranslation(IMAGE_MESSAGE, currentGeneration(flow.ctx));

    const ocrCalls = byType(flow.messages, 'OCR_PAGE');
    const translateCalls = byType(flow.messages, 'TRANSLATE');
    const rendered = flow.calls.render[0];
    check('shows a translating status before OCR',
        flow.calls.status[0] === 'Translating image…', flow.calls.status);
    check('OCR_PAGE carries the downscaled jpeg payload and max tokens',
        ocrCalls.length === 1
        && ocrCalls[0].imageBase64 === 'QUJDREVG'
        && ocrCalls[0].mimeType === 'image/jpeg'
        && ocrCalls[0].maxTokens === 512,
        ocrCalls[0]);
    check('TRANSLATE carries OCR lines with the requested languages',
        translateCalls.length === 1
        && translateCalls[0].targetLanguage === 'ja'
        && translateCalls[0].sourceLanguage === 'en'
        && JSON.stringify(translateCalls[0].texts) === JSON.stringify([{ id: 0, text: 'Hello' }]),
        translateCalls[0]);
    check('renders translated positioned lines with pixel boxes from OCR',
        rendered
        && rendered.width === 800
        && rendered.height === 400
        && rendered.parsed && rendered.parsed.positioned === true
        && rendered.lines.length === 1
        && rendered.lines[0].text === 'Hello'
        && rendered.lines[0].translated === 'こんにちは'
        && rendered.lines[0].box.x0 === 80
        && rendered.lines[0].box.y0 === 80
        && rendered.lines[0].box.x1 === 480
        && rendered.lines[0].box.y1 === 104,
        rendered);

    await flow.ctx.runImageTranslation(IMAGE_MESSAGE, currentGeneration(flow.ctx));
    check('a second translation with the same image reuses the OCR cache',
        byType(flow.messages, 'OCR_PAGE').length === 1
        && byType(flow.messages, 'TRANSLATE').length === 2
        && flow.calls.render.length === 2,
        { ocr: byType(flow.messages, 'OCR_PAGE').length, translate: byType(flow.messages, 'TRANSLATE').length });
}

// ---------------------------------------------------------------------------
// 2. OCR retry with the generic prompt when the structured parse is empty
// ---------------------------------------------------------------------------
console.log('2. OCR retry fallback:');
{
    let ocrCount = 0;
    const flow = createFlow({
        sendMessage: routeSender({
            settings: baseSettings(),
            ocr: () => {
                ocrCount++;
                return ocrCount === 1
                    ? { ok: true, content: '[]' }
                    : { ok: true, content: 'Recovered line one' };
            },
            translate: { translations: [{ id: 0, text: '回復行' }] }
        })
    });
    await flow.ctx.runImageTranslation(IMAGE_MESSAGE, currentGeneration(flow.ctx));
    const ocrCalls = byType(flow.messages, 'OCR_PAGE');
    const genericPrompt = vm.runInContext('LctPdfOcr.PROFILES.generic.prompt', flow.ctx);
    check('retries OCR with the generic prompt after an empty structured result',
        ocrCalls.length === 2 && ocrCalls[1].prompt === genericPrompt,
        ocrCalls.map((m) => m.prompt));
    check('renders the retry result as a positionless line',
        flow.calls.render.length === 1
        && flow.calls.render[0].lines[0].text === 'Recovered line one'
        && flow.calls.render[0].lines[0].translated === '回復行'
        && flow.calls.render[0].lines[0].box === null,
        flow.calls.render[0]);
}

// ---------------------------------------------------------------------------
// 3. Auto max-edge sizing asks the model context and downscales to it
// ---------------------------------------------------------------------------
console.log('3. Auto max-edge sizing:');
{
    const flow = createFlow({
        imageSize: { width: 1600, height: 800 },
        sendMessage: routeSender({
            settings: baseSettings({ pdfOcrMaxEdge: 'auto' }),
            contextLength: 1024,
            ocr: { ok: true, content: DOTS_JSON },
            translate: { translations: [{ id: 0, text: 'こんにちは' }] }
        })
    });
    await flow.ctx.runImageTranslation(IMAGE_MESSAGE, currentGeneration(flow.ctx));
    const contextCalls = byType(flow.messages, 'GET_MODEL_CONTEXT');
    const rendered = flow.calls.render[0];
    check('auto mode requests the OCR model context length',
        contextCalls.length === 1 && contextCalls[0].modelId === 'dots-ocr', contextCalls);
    check('auto mode downscales the image to fit the 1k context budget',
        rendered && rendered.width === 800 && rendered.height === 400,
        rendered && { width: rendered.width, height: rendered.height });
}

// ---------------------------------------------------------------------------
// 4. Error paths surface translated toasts and never render partial output
// ---------------------------------------------------------------------------
console.log('4. Error paths:');
{
    const flow = createFlow({
        sendMessage: routeSender({
            settings: baseSettings(),
            ocr: { ok: true, finishReason: 'length', content: 'partial' }
        })
    });
    flow.ctx.startImageTranslation(IMAGE_MESSAGE);
    await tick();
    check('truncated OCR output reports an error toast and never renders',
        flow.calls.toast.length === 1
        && flow.calls.toast[0][0].includes('truncated')
        && flow.calls.toast[0][1] === true
        && flow.calls.render.length === 0
        && byType(flow.messages, 'TRANSLATE').length === 0,
        { toast: flow.calls.toast, render: flow.calls.render.length });
}
{
    const flow = createFlow({
        sendMessage: routeSender({ settings: baseSettings({ pdfOcrModel: '' }) })
    });
    flow.ctx.startImageTranslation(IMAGE_MESSAGE);
    await tick();
    check('missing OCR model stops before OCR with a settings hint',
        flow.calls.toast.length === 1
        && flow.calls.toast[0][0].includes('Set an OCR model')
        && byType(flow.messages, 'OCR_PAGE').length === 0
        && byType(flow.messages, 'TRANSLATE').length === 0
        && flow.calls.render.length === 0,
        flow.calls.toast);
}
{
    const flow = createFlow({
        sendMessage: routeSender({
            settings: baseSettings(),
            ocr: { ok: true, content: DOTS_JSON },
            translate: { error: 'model exploded' }
        })
    });
    flow.ctx.startImageTranslation(IMAGE_MESSAGE);
    await tick();
    check('translation failure logs debug info and shows the error toast',
        flow.calls.debugWarn.length === 1
        && flow.calls.toast.length === 1
        && flow.calls.toast[0][0] === 'model exploded'
        && flow.calls.render.length === 0,
        { toast: flow.calls.toast, debugWarn: flow.calls.debugWarn.length });
}
{
    const flow = createFlow({
        sendMessage: routeSender({ settings: baseSettings(), ocr: { ok: false, error: 'vision failed' } })
    });
    flow.ctx.startImageTranslation(IMAGE_MESSAGE);
    await tick();
    check('OCR error response surfaces its message',
        flow.calls.toast.length === 1 && flow.calls.toast[0][0] === 'vision failed',
        flow.calls.toast);
}
{
    const flow = createFlow({
        sendMessage: routeSender({ settings: baseSettings(), ocr: { ok: true, content: '' } })
    });
    flow.ctx.startImageTranslation(IMAGE_MESSAGE);
    await tick();
    check('empty OCR output after retry reports that no text was found',
        byType(flow.messages, 'OCR_PAGE').length === 2
        && flow.calls.toast.length === 1
        && flow.calls.toast[0][0].includes('No text found'),
        { ocr: byType(flow.messages, 'OCR_PAGE').length, toast: flow.calls.toast });
}

// ---------------------------------------------------------------------------
// 5. Cancelling while OCR is in flight discards the stale result
// ---------------------------------------------------------------------------
console.log('5. Cancellation:');
{
    let releaseOcr = null;
    const pendingOcr = new Promise((resolve) => { releaseOcr = resolve; });
    let firstOcr = true;
    const flow = createFlow({
        sendMessage: routeSender({
            settings: baseSettings(),
            ocr: () => {
                if (firstOcr) {
                    firstOcr = false;
                    return pendingOcr;
                }
                return { ok: true, content: DOTS_JSON };
            }
        })
    });
    flow.ctx.startImageTranslation(IMAGE_MESSAGE);
    await tick();
    check('OCR request started before cancellation',
        byType(flow.messages, 'OCR_PAGE').length === 1);
    flow.ctx.cancelImageTranslation();
    releaseOcr({ ok: true, content: DOTS_JSON });
    await tick();
    check('stale OCR result after cancel sends no translation and renders nothing',
        byType(flow.messages, 'TRANSLATE').length === 0
        && flow.calls.render.length === 0
        && flow.calls.toast.length === 0,
        { translate: byType(flow.messages, 'TRANSLATE').length, render: flow.calls.render.length, toast: flow.calls.toast });
}

// ---------------------------------------------------------------------------
// 6. Overlay lifecycle: close removes listeners/host; Escape cancels
// ---------------------------------------------------------------------------
console.log('6. Overlay lifecycle:');
{
    const removed = [];
    const reposition = () => {};
    const host = { parentNode: { removeChild(node) { removed.push(['host', node]); } } };
    const win = {
        addEventListener() {},
        removeEventListener(type, fn, capture) {
            removed.push(['win', type, fn, capture === true]);
        }
    };
    const doc = {
        addEventListener() {},
        removeEventListener(type, fn) { removed.push(['doc', type, fn]); }
    };
    const ctx = {
        console,
        navigator: { language: 'en' },
        window: win,
        document: doc,
        __host: host,
        __reposition: reposition
    };
    ctx.globalThis = ctx;
    ctx.self = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('content/image-overlay.js'), ctx);

    vm.runInContext("imageOverlay = { host: __host, root: null, kind: 'status', onScroll: __reposition };", ctx);
    ctx.closeImageOverlay();
    check('closeImageOverlay removes scroll/resize/keydown listeners and the host',
        removed.some((r) => r[0] === 'win' && r[1] === 'scroll' && r[2] === reposition && r[3] === true)
        && removed.some((r) => r[0] === 'win' && r[1] === 'resize' && r[2] === reposition)
        && removed.some((r) => r[0] === 'doc' && r[1] === 'keydown' && typeof r[2] === 'function')
        && removed.some((r) => r[0] === 'host' && r[1] === host),
        removed);

    const genBefore = vm.runInContext('imageTranslationGeneration', ctx);
    removed.length = 0;
    vm.runInContext("imageOverlay = { host: __host, root: null, kind: 'status', onScroll: __reposition };", ctx);
    ctx.onImageOverlayKey({ key: 'Escape' });
    check('Escape cancels the active image translation and closes the overlay',
        vm.runInContext('imageTranslationGeneration', ctx) === genBefore + 1
        && removed.some((r) => r[0] === 'host'),
        removed);

    removed.length = 0;
    vm.runInContext("imageOverlay = { host: __host, root: null, kind: 'status', onScroll: __reposition };", ctx);
    ctx.onImageOverlayKey({ key: 'Enter' });
    check('non-Escape keys leave the overlay open',
        removed.length === 0 && vm.runInContext('!!imageOverlay', ctx) === true,
        removed);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
