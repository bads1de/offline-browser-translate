// Tests for the right-click image translation feature.
// Run: node tests/image-translation-test.mjs
import vm from 'node:vm';
import { read, backgroundFiles, readContentSources, readBackgroundSources } from './background-source.mjs';

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS', name); }
    else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

const base64 = (s) => (typeof btoa === 'function'
    ? btoa(s)
    : Buffer.from(s, 'binary').toString('base64'));

// ---------------------------------------------------------------------------
// background/image-bridge.js
// ---------------------------------------------------------------------------
console.log('Image bridge:');

function loadImageBridge(fetchImpl) {
    const ctx = {
        console,
        btoa,
        Uint8Array,
        ArrayBuffer,
        TextEncoder,
        fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); })
    };
    ctx.self = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('background/image-bridge.js'), ctx, { filename: 'background/image-bridge.js' });
    return ctx.LctBgImage;
}

{
    const bridge = loadImageBridge();
    check('exposes fetchImageDataUrl and MAX_IMAGE_BYTES',
        typeof bridge.fetchImageDataUrl === 'function' && bridge.MAX_IMAGE_BYTES > 0);
    check('empty or missing URL returns null', (await bridge.fetchImageDataUrl('')) === null);
    check('blob: URL is left to the content script', (await bridge.fetchImageDataUrl('blob:https://example.com/1')) === null);
    check('unsupported scheme returns null', (await bridge.fetchImageDataUrl('ftp://example.com/a.png')) === null);

    const dataUrl = 'data:image/png;base64,' + base64('fake');
    check('data:image URL passes through', (await bridge.fetchImageDataUrl(dataUrl)) === dataUrl);
    check('non-image data URL is rejected',
        (await bridge.fetchImageDataUrl('data:text/html;base64,' + base64('<h1>x</h1>'))) === null);
}

{
    const calls = [];
    const bytes = Uint8Array.from([1, 2, 3]);
    const bridge = loadImageBridge(async (url, options) => {
        calls.push({ url, options });
        return {
            ok: true,
            status: 200,
            headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'image/png; charset=binary' : null) },
            arrayBuffer: async () => bytes.buffer
        };
    });
    const result = await bridge.fetchImageDataUrl('https://cdn.example.com/a.png');
    check('http image is fetched with credentials and redirects',
        calls.length === 1 && calls[0].url === 'https://cdn.example.com/a.png'
        && calls[0].options.credentials === 'include' && calls[0].options.redirect === 'follow', calls);
    check('http image becomes a data URL with its MIME type',
        result === 'data:image/png;base64,AQID', result);
}

{
    const bytes = Uint8Array.from([9, 8, 7]);
    const bridge = loadImageBridge(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/octet-stream' },
        arrayBuffer: async () => bytes.buffer
    }));
    check('non-image Content-Type is rejected', (await bridge.fetchImageDataUrl('https://example.com/a.png')) === null);
}

{
    const bytes = Uint8Array.from([4, 5, 6]);
    const bridge = loadImageBridge(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer
    }));
    check('missing Content-Type falls back to the URL extension',
        (await bridge.fetchImageDataUrl('https://example.com/photo.jpg?size=large')) === 'data:image/jpeg;base64,BAUG');
}

{
    const bridge = loadImageBridge(async () => ({ ok: false, status: 403 }));
    check('HTTP failure returns null', (await bridge.fetchImageDataUrl('https://example.com/a.png')) === null);

    const throwing = loadImageBridge(async () => { throw new Error('network down'); });
    check('network error returns null', (await throwing.fetchImageDataUrl('https://example.com/a.png')) === null);

    const tooBig = loadImageBridge(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'image/png' },
        arrayBuffer: async () => ({ byteLength: tooBig.MAX_IMAGE_BYTES + 1 })
    }));
    const big = await tooBig.fetchImageDataUrl('https://example.com/big.png');
    check('oversized image returns null', big === null);
}

// ---------------------------------------------------------------------------
// content/image.js pure helpers
// ---------------------------------------------------------------------------
console.log('Image overlay helpers:');

function loadImageModule() {
    const ctx = {
        console,
        navigator: { language: 'en' },
        window: {}
    };
    vm.createContext(ctx);
    vm.runInContext(read('content/image.js'), ctx, { filename: 'content/image.js' });
    return ctx.window.LctImageOverlay;
}

{
    const helpers = loadImageModule();
    check('exposes boxToPercent / isPositionedResult / findImageElement',
        !!helpers && typeof helpers.boxToPercent === 'function'
        && typeof helpers.isPositionedResult === 'function'
        && typeof helpers.findImageElement === 'function');

    const pct = helpers.boxToPercent({ x0: 100, y0: 50, x1: 300, y1: 150 }, 400, 200);
    check('boxToPercent converts image pixels to percentages',
        !!pct && pct.left === 25 && pct.top === 25 && pct.width === 50 && pct.height === 50, pct);

    const clamped = helpers.boxToPercent({ x0: -20, y0: -10, x1: 500, y1: 300 }, 400, 200);
    check('boxToPercent clamps to the image bounds',
        !!clamped && clamped.left === 0 && clamped.top === 0 && clamped.width === 100 && clamped.height === 100, clamped);

    check('boxToPercent rejects invalid input',
        helpers.boxToPercent(null, 100, 100) === null
        && helpers.boxToPercent({ x0: 10, y0: 10, x1: 10, y1: 20 }, 100, 100) === null
        && helpers.boxToPercent({ x0: 0, y0: 0, x1: 10, y1: 10 }, 0, 100) === null);

    check('isPositionedResult requires boxes on every line',
        helpers.isPositionedResult({ positioned: true, lines: [{ box: { x0: 0, y0: 0, x1: 1, y1: 1 } }] }) === true
        && helpers.isPositionedResult({ positioned: false, lines: [{ box: { x0: 0, y0: 0, x1: 1, y1: 1 } }] }) === false
        && helpers.isPositionedResult({ positioned: true, lines: [{ box: null }] }) === false
        && helpers.isPositionedResult({ positioned: true, lines: [] }) === false);

    const rect = (width, height) => () => ({ width, height });
    const small = { src: 'https://x/a.png', currentSrc: 'https://x/a.png', getBoundingClientRect: rect(100, 80) };
    const large = { src: 'https://x/a.png', currentSrc: 'https://x/a.png', getBoundingClientRect: rect(400, 300) };
    const hidden = { src: 'https://x/a.png', currentSrc: 'https://x/a.png', getBoundingClientRect: rect(0, 0) };
    const other = { src: 'https://x/b.png', currentSrc: 'https://x/b.png', getBoundingClientRect: rect(999, 999) };
    const doc = { images: [small, hidden, other, large] };
    check('findImageElement picks the largest visible matching image',
        helpers.findImageElement(doc, 'https://x/a.png') === large);
    check('findImageElement ignores non-matching and hidden images',
        helpers.findImageElement(doc, 'https://x/missing.png') === null);

    const plain = { src: 'https://x/c.png', currentSrc: '', getBoundingClientRect: rect(10, 10) };
    check('findImageElement matches the src attribute when currentSrc is empty',
        helpers.findImageElement({ images: [plain] }, 'https://x/c.png') === plain);
}

// ---------------------------------------------------------------------------
// background/lifecycle.js: menu creation and click wiring
// ---------------------------------------------------------------------------
console.log('Image context menu:');

function boot({ settings = {}, fetchImpl, language = 'en', pageLang = null, asyncRemoveAll = false } = {}) {
    const stored = { ...settings };
    const menus = [];
    const sentMessages = [];
    const createdTabs = [];
    const listeners = {};
    const on = name => ({ addListener: fn => { (listeners[name] = listeners[name] || []).push(fn); } });

    const browserAPI = {
        runtime: {
            onInstalled: on('installed'),
            onMessage: on('message'),
            onStartup: on('startup'),
            onSuspend: on('suspend'),
            lastError: null,
            getURL: rel => rel,
            sendMessage: async () => ({})
        },
        contextMenus: {
            onClicked: on('menu'),
            create: (props, cb) => {
                menus.push(props);
                if (cb) cb();
            },
            removeAll: (cb) => {
                const finish = () => { menus.length = 0; if (cb) cb(); };
                if (asyncRemoveAll) setTimeout(finish, 0);
                else finish();
            }
        },
        tabs: {
            query: async () => [],
            create: async opts => { createdTabs.push(opts); return { id: 99, ...opts }; },
            sendMessage: async (tabId, message, options) => {
                sentMessages.push({ tabId, message, options });
                return { started: true };
            }
        },
        scripting: {
            executeScript: async () => [{ result: pageLang }],
            registerContentScripts: async () => {},
            unregisterContentScripts: async () => {},
            getRegisteredContentScripts: async () => []
        },
        storage: {
            local: {
                get: async () => ({ settings: { ...stored } }),
                set: async (patch) => {
                    if (patch && patch.settings) Object.assign(stored, patch.settings);
                }
            },
            onChanged: on('changed')
        }
    };

    const ctx = {
        browserAPI,
        chrome: browserAPI,
        browser: browserAPI,
        console: { log() {}, error() {}, warn() {}, info() {} },
        setTimeout,
        clearTimeout,
        Promise,
        URL,
        Uint8Array,
        TextEncoder,
        btoa,
        fetch: fetchImpl || (async () => ({ ok: false, status: 404 })),
        navigator: { language },
        Intl
    };
    ctx.self = ctx;
    vm.createContext(ctx);
    for (const file of backgroundFiles()) {
        vm.runInContext(read(file), ctx, { filename: file });
    }

    async function fireInstalled() {
        for (const fn of listeners.installed || []) await fn({ reason: 'install' });
    }
    async function fireMenu(info, tab) {
        for (const fn of listeners.menu || []) await fn(info, tab);
    }
    async function fireMessage(message, sender = {}) {
        return await new Promise((resolve) => {
            let responded = false;
            const sendResponse = (value) => {
                if (!responded) { responded = true; resolve(value); }
            };
            for (const fn of listeners.message || []) {
                try {
                    const ret = fn(message, sender, sendResponse);
                    if (ret !== true && !responded) resolve(undefined);
                } catch (e) {
                    resolve(undefined);
                }
            }
        });
    }

    return { ctx, menus, sentMessages, createdTabs, fireInstalled, fireMenu, fireMessage };
}

{
    const app = boot({
        settings: { imageTranslationEnabled: true, pdfOcrModel: 'paddle.gguf', sourceLanguage: 'en' }
    });
    await app.fireInstalled();
    const ids = app.menus.map(m => m.id);
    const imgMenu = app.menus.find(m => m.id === 'translate-image');
    check('translate-image menu exists when imageTranslationEnabled is true',
        !!imgMenu && Array.isArray(imgMenu.contexts) && imgMenu.contexts.includes('image'), imgMenu);
    check('existing menu items are still registered',
        ids.includes('translate-page') && ids.includes('translate-selection')
        && ids.includes('translate-youtube-captions') && ids.includes('translate-pdf'), ids);
}

{
    const app = boot({ settings: { imageTranslationEnabled: false } });
    await app.fireInstalled();
    check('translate-image menu is not registered when disabled',
        !app.menus.some(m => m.id === 'translate-image'), app.menus.map(m => m.id));
}

{
    const bytes = Uint8Array.from([1, 2, 3, 4]);
    const app = boot({
        settings: {
            imageTranslationEnabled: true,
            pdfOcrModel: 'paddle.gguf',
            sourceLanguage: 'en',
            targetLanguage: 'ja'
        },
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'image/png' : null) },
            arrayBuffer: async () => bytes.buffer
        })
    });
    await app.fireInstalled();
    app.sentMessages.length = 0;
    await app.fireMenu(
        { menuItemId: 'translate-image', srcUrl: 'https://cdn.example.com/a.png', frameId: 0 },
        { id: 10, url: 'https://example.com/page' }
    );
    const msg = app.sentMessages.find(item => item.message && item.message.type === 'TRANSLATE_IMAGE');
    check('clicking translate-image sends TRANSLATE_IMAGE', !!msg, app.sentMessages.map(i => i.message));
    check('TRANSLATE_IMAGE carries srcUrl and the prefetched data URL',
        !!msg && msg.message.srcUrl === 'https://cdn.example.com/a.png'
        && String(msg.message.imageDataUrl).startsWith('data:image/png;base64,'), msg && msg.message);
    check('TRANSLATE_IMAGE carries the configured languages',
        !!msg && msg.message.targetLanguage === 'ja' && msg.message.sourceLanguage === 'en', msg && msg.message);
    check('TRANSLATE_IMAGE is addressed to the clicked frame',
        !!msg && !!msg.options && msg.options.frameId === 0, msg && msg.options);
}

{
    const app = boot({ settings: { imageTranslationEnabled: true, pdfOcrModel: '' } });
    await app.fireInstalled();
    app.sentMessages.length = 0;
    await app.fireMenu(
        { menuItemId: 'translate-image', srcUrl: 'https://example.com/a.png' },
        { id: 11, url: 'https://example.com/' }
    );
    const toast = app.sentMessages.find(item => item.message && item.message.type === 'SHOW_TOAST');
    check('missing OCR model shows an error toast', !!toast && toast.message.isError === true, app.sentMessages);
    check('missing OCR model does not start an image translation',
        !app.sentMessages.some(item => item.message && item.message.type === 'TRANSLATE_IMAGE'),
        app.sentMessages);
}

{
    const app = boot({ settings: { imageTranslationEnabled: true } });
    await app.fireInstalled();
    check('image menu starts present', app.menus.some(m => m.id === 'translate-image'));

    await app.fireMessage({ type: 'SAVE_SETTINGS', settings: { imageTranslationEnabled: false } });
    await app.fireMessage({ type: 'SYNC_CONTENT_SCRIPT' });
    check('SYNC_CONTENT_SCRIPT removes the image menu after disabling',
        !app.menus.some(m => m.id === 'translate-image'), app.menus.map(m => m.id));

    await app.fireMessage({ type: 'SAVE_SETTINGS', settings: { imageTranslationEnabled: true } });
    await app.fireMessage({ type: 'SYNC_CONTENT_SCRIPT' });
    check('SYNC_CONTENT_SCRIPT restores the image menu after enabling',
        app.menus.some(m => m.id === 'translate-image'), app.menus.map(m => m.id));
}

{
    const app = boot({
        settings: {
            imageTranslationEnabled: true,
            pdfOcrModel: 'paddle.gguf',
            sourceLanguage: 'auto',
            targetLanguage: 'ja'
        },
        pageLang: 'ja'
    });
    await app.fireInstalled();
    app.sentMessages.length = 0;
    await app.fireMenu(
        { menuItemId: 'translate-image', srcUrl: 'https://example.com/a.png', frameId: 0 },
        { id: 12, url: 'https://example.com/page' }
    );
    const msg = app.sentMessages.find(item => item.message && item.message.type === 'TRANSLATE_IMAGE');
    check('image translation keeps sourceLanguage=auto instead of forcing page language',
        !!msg && msg.message.sourceLanguage === 'auto', msg && msg.message);
}

{
    const app = boot({
        settings: { imageTranslationEnabled: true, pdfOcrModel: '' },
        language: 'ja-JP'
    });
    await app.fireInstalled();
    app.sentMessages.length = 0;
    await app.fireMenu(
        { menuItemId: 'translate-image', srcUrl: 'https://example.com/a.png' },
        { id: 13, url: 'https://example.com/' }
    );
    const toast = app.sentMessages.find(item => item.message && item.message.type === 'SHOW_TOAST');
    check('missing OCR model toast is localized to Japanese on ja UI',
        !!toast && toast.message.message.includes('OCR モデル'), toast && toast.message);
}

{
    const app = boot({
        settings: { imageTranslationEnabled: true },
        asyncRemoveAll: true
    });
    await Promise.all([
        app.ctx.LctBgLifecycle.ensureContextMenus(),
        app.ctx.LctBgLifecycle.ensureContextMenus(),
        app.ctx.LctBgLifecycle.ensureContextMenus()
    ]);
    const ids = app.menus.map(m => m.id);
    check('concurrent ensureContextMenus calls do not duplicate menu items',
        ids.length === new Set(ids).size && ids.includes('translate-image'), ids);
}

// ---------------------------------------------------------------------------
// Source wiring
// ---------------------------------------------------------------------------
console.log('Wiring:');

const contentSources = readContentSources();
const bgSources = readBackgroundSources();
const injectionSource = read('background/content-injection.js');

check('content message router handles TRANSLATE_IMAGE',
    /case 'TRANSLATE_IMAGE':[\s\S]{0,120}?startImageTranslation\(message\)/.test(contentSources));
check('content scripts include hash.js, pdf/ocr.js, content/image-overlay.js and content/image.js',
    injectionSource.includes("'hash.js'")
    && injectionSource.includes("'pdf/ocr.js'")
    && injectionSource.includes("'content/image-overlay.js'")
    && injectionSource.includes("'content/image.js'"));
check('background translateImageInTab sends TRANSLATE_IMAGE',
    /async function translateImageInTab[\s\S]{0,500}?type: 'TRANSLATE_IMAGE'/.test(bgSources));
check('background SYNC_CONTENT_SCRIPT rebuilds the context menus',
    /case 'SYNC_CONTENT_SCRIPT'[\s\S]{0,700}?ensureContextMenus/.test(bgSources));
check('background registers the translate-image context menu item',
    bgSources.includes('id: "translate-image"') && bgSources.includes('contexts: ["image"]'));
check('options exposes the imageTranslationEnabled toggle and stores it',
    read('options/options.html').includes('id="imageTranslationEnabled"')
    && read('options/options.js').includes('imageTranslationEnabled:'));
check('options shares the <all_urls> grant and returns it when nothing uses it',
    read('options/autotranslate.js').includes("applyAllSitesFeature('imageTranslationEnabled'")
    && read('options/autotranslate.js').includes('function hasAnyAllSitesFeature')
    && read('options/autotranslate.js').includes('const ALL_SITES_FEATURE_KEYS = [')
    && read('options/autotranslate.js').includes("'imageTranslationEnabled'")
    && read('options/autotranslate.js').includes('function releaseAllSitesPermissionIfUnused')
    && read('options/events.js').includes('releaseAllSitesPermissionIfUnused()'));
check('options i18n covers the image translation strings in both languages',
    read('options/i18n.js').includes("'pdf.imageTranslationTitle'")
    && (read('options/i18n.js').match(/'pdf\.imageTranslationTitle'/g) || []).length === 2
    && (read('options/i18n.js').match(/'pdf\.imageTranslationDesc'/g) || []).length === 2);
check('image overlay uses a closed shadow root and the PDF OCR parser',
    read('content/image-overlay.js').includes("attachShadow({ mode: 'closed' })")
    && read('content/image.js').includes('LctPdfOcr.requestParsedOcr')
    && read('content/image.js').includes('LctPdfOcr.buildOcrRequest')
    && read('content/image.js').includes('LctTranslateClient.translate'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
