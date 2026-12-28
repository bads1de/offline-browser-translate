// Regression tests for:
// 1. Hover translation in-flight cancel (CANCEL_TRANSLATE) & Escape / restore clear
// 2. Image translation object-fit rect math & overlay toolbar (orig toggle, panel switch, copy)
// 3. YouTube captions auto-enable (with manual-disable guard) & configurable prefetch window
// Run: node tests/ux-enhancements-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  ok  ' + name); }
    else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail) console.log('      ' + String(detail));
    }
}
function near(a, b, eps = 0.01) {
    return Math.abs(a - b) <= eps;
}

// ============================================================================
// Minimal DOM helper for hover / image / captions tests
// ============================================================================
function createFakeElement(tag, ownerDoc) {
    const el = {
        nodeType: 1,
        tagName: String(tag).toUpperCase(),
        id: '',
        className: '',
        children: [],
        childNodes: [],
        parentElement: null,
        parentNode: null,
        dataset: {},
        style: {
            cssText: '',
            setProperty(k, v) { this[k] = v; }
        },
        attrs: {},
        listeners: {},
        hidden: false,
        isConnected: true,
        offsetWidth: 160,
        offsetHeight: 24,
        _textContent: '',
        get textContent() { return this._textContent; },
        set textContent(v) {
            this._textContent = String(v ?? '');
            this.childNodes = this._textContent ? [{ nodeType: 3, nodeValue: this._textContent }] : [];
        },
        get classList() {
            const set = () => new Set(String(el.className || '').split(/\s+/).filter(Boolean));
            return {
                contains: (c) => set().has(c),
                add: (c) => { const s = set(); s.add(c); el.className = [...s].join(' '); },
                remove: (c) => { const s = set(); s.delete(c); el.className = [...s].join(' '); },
                toggle: (c) => {
                    const s = set();
                    if (s.has(c)) { s.delete(c); el.className = [...s].join(' '); return false; }
                    s.add(c); el.className = [...s].join(' '); return true;
                }
            };
        },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        appendChild(child) {
            child.parentElement = this;
            child.parentNode = this;
            child.isConnected = true;
            this.children.push(child);
            this.childNodes.push(child);
            return child;
        },
        append(...nodes) {
            for (const n of nodes) this.appendChild(n);
        },
        removeChild(child) {
            this.children = this.children.filter(c => c !== child);
            this.childNodes = this.childNodes.filter(c => c !== child);
            child.parentElement = null;
            child.parentNode = null;
            child.isConnected = false;
        },
        remove() {
            if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
                this.parentNode.removeChild(this);
            } else {
                this.isConnected = false;
            }
        },
        addEventListener(type, fn) {
            (this.listeners[type] ||= []).push(fn);
        },
        removeEventListener(type, fn) {
            if (!this.listeners[type]) return;
            this.listeners[type] = this.listeners[type].filter(f => f !== fn);
        },
        dispatchEvent(ev) {
            for (const fn of [...(this.listeners[ev.type] || [])]) fn(ev);
        },
        click() {
            this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
        },
        closest(selector) {
            const cls = selector.startsWith('.') ? selector.slice(1) : null;
            let cur = this;
            while (cur) {
                if (cls && cur.classList.contains(cls)) return cur;
                cur = cur.parentElement;
            }
            return null;
        },
        attachShadow() {
            const sr = createFakeElement('SHADOW-ROOT', ownerDoc);
            this._shadowRoot = sr;
            return sr;
        },
        querySelector(sel) {
            return this.querySelectorAll(sel)[0] || null;
        },
        querySelectorAll(sel) {
            const out = [];
            const match = (n) => {
                if (sel.startsWith('.')) return n.classList.contains(sel.slice(1));
                if (sel.startsWith('#')) return n.id === sel.slice(1);
                return n.tagName === sel.toUpperCase();
            };
            const walk = (n) => {
                for (const c of n.children || []) {
                    if (match(c)) out.push(c);
                    walk(c);
                }
            };
            walk(this);
            return out;
        }
    };
    return el;
}

// ============================================================================
// 1. Hover translation: in-flight cancel + Escape + restoreOriginalText wiring
// ============================================================================
console.log('1. Hover translation cancel & bulk clear:');
{
    const docListeners = {};
    const sentMessages = [];
    const toasts = [];
    let resolveTranslate = null;
    let rejectTranslate = null;

    const doc = {
        head: null,
        body: null,
        documentElement: null,
        activeElement: null,
        _hit: null,
        createElement(tag) { return createFakeElement(tag, doc); },
        getElementById(id) { return doc.documentElement.querySelector('#' + id); },
        querySelector(sel) { return doc.documentElement.querySelector(sel); },
        querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
        elementFromPoint() { return doc._hit; },
        addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); }
    };
    doc.documentElement = createFakeElement('HTML', doc);
    doc.head = createFakeElement('HEAD', doc);
    doc.body = createFakeElement('BODY', doc);
    doc.documentElement.append(doc.head, doc.body);

    const p1 = createFakeElement('P', doc);
    p1.textContent = 'First paragraph to translate.';
    const p2 = createFakeElement('P', doc);
    p2.textContent = 'Second paragraph to translate.';
    doc.body.append(p1, p2);

    const sandbox = {
        window: null,
        document: doc,
        console,
        Date,
        Math,
        setTimeout,
        clearTimeout,
        hoverTranslateEnabled: true,
        hoverTranslateKey: 'Control',
        currentTargetLanguage: 'ja',
        currentSourceLanguage: 'en',
        getPageLanguage: () => 'en',
        debugLog: () => {},
        showToast: (msg, type) => toasts.push({ msg, type }),
        browserAPI: {
            runtime: {
                sendMessage: (msg) => {
                    sentMessages.push(msg);
                    if (msg.type === 'TRANSLATE') {
                        return new Promise((res, rej) => {
                            resolveTranslate = res;
                            rejectTranslate = rej;
                        });
                    }
                    return Promise.resolve({ ok: true });
                }
            }
        }
    };
    sandbox.window = sandbox;
    sandbox.window.addEventListener = () => {};
    vm.createContext(sandbox);
    vm.runInContext(read('translate-client.js'), sandbox);
    vm.runInContext(read('content/text-extract.js'), sandbox);
    vm.runInContext(read('content/hover.js'), sandbox);

    // Start translating p1 (stays in flight)
    doc._hit = p1;
    const inflightPromise = sandbox.LctHoverTranslate.triggerHoverTranslateAt(10, 10);
    await new Promise(r => setTimeout(r, 0));

    const translateMsg = sentMessages.find(m => m.type === 'TRANSLATE');
    check('hover TRANSLATE carries a requestId', !!(translateMsg && translateMsg.requestId));
    check('loading box is inserted while in flight', p1.querySelectorAll('.lct-hover-translation').length === 1);

    // Tap again on p1 while still loading -> should cancel via CANCEL_TRANSLATE
    const cancelRes = await sandbox.LctHoverTranslate.triggerHoverTranslateAt(10, 10);
    check('retap while loading returns cancelled: true', cancelRes.ok === true && cancelRes.cancelled === true && cancelRes.toggledOff === true);
    const cancelMsg = sentMessages.find(m => m.type === 'CANCEL_TRANSLATE');
    check('CANCEL_TRANSLATE sent with matching requestId', !!(cancelMsg && cancelMsg.requestId === translateMsg.requestId));
    check('loading box removed and busy flag cleared immediately',
        p1.querySelectorAll('.lct-hover-translation').length === 0 && !p1.dataset.lctHoverBusy);

    // Late rejection / abort error after cancellation must not show an error toast
    rejectTranslate(Object.assign(new Error('Translation aborted'), { name: 'AbortError' }));
    const settled = await inflightPromise;
    check('cancelled promise settles quietly without error toast', settled.cancelled === true && toasts.length === 0);

    // Escape key clears completed + in-flight hover translations
    const doneBox = createFakeElement('SPAN', doc);
    doneBox.className = 'lct-hover-translation';
    doneBox.textContent = '翻訳済み';
    p2.appendChild(doneBox);

    // Editable focus should NOT clear on Escape
    const inputEl = createFakeElement('INPUT', doc);
    doc.activeElement = inputEl;
    for (const fn of docListeners.keydown || []) fn({ key: 'Escape' });
    check('Escape inside input does not clear hover translations',
        doc.querySelectorAll('.lct-hover-translation').length === 1);

    // Normal focus clears on Escape
    doc.activeElement = doc.body;
    for (const fn of docListeners.keydown || []) fn({ key: 'Escape' });
    check('Escape clears all hover translations on the page',
        doc.querySelectorAll('.lct-hover-translation').length === 0);

    // dom.js restoreOriginalText wiring
    check('content/dom.js calls removeAllHoverTranslations during restoreOriginalText',
        /function restoreOriginalText[\s\S]*removeAllHoverTranslations\(\)/.test(read('content/dom.js')));
}

// ============================================================================
// 2. Image translation: object-fit rect math & overlay toolbar
// ============================================================================
console.log('2. Image translation object-fit & overlay toolbar:');
{
    const doc = {
        documentElement: null,
        body: null,
        images: [],
        createElement(tag) { return createFakeElement(tag, doc); },
        addEventListener() {},
        removeEventListener() {}
    };
    doc.documentElement = createFakeElement('HTML', doc);
    doc.body = createFakeElement('BODY', doc);
    doc.documentElement.append(doc.body);

    const copiedTexts = [];
    const sandbox = {
        window: null,
        document: doc,
        navigator: {
            language: 'ja-JP',
            clipboard: {
                writeText: (txt) => { copiedTexts.push(txt); return Promise.resolve(); }
            }
        },
        innerWidth: 1200,
        innerHeight: 800,
        console,
        Math,
        setTimeout,
        clearTimeout,
        getComputedStyle: (el) => el._computedStyle || { objectFit: 'fill', objectPosition: '50% 50%' },
        addEventListener() {},
        removeEventListener() {}
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(read('content/image-overlay.js'), sandbox);
    vm.runInContext(read('content/image.js'), sandbox);

    const { computeRenderedImageRect } = sandbox.LctImageOverlay;

    // fill -> unchanged
    const rFill = computeRenderedImageRect({ left: 100, top: 50, width: 400, height: 400 }, 800, 400, 'fill', '50% 50%');
    check('object-fit: fill keeps full element rect',
        rFill.left === 100 && rFill.top === 50 && rFill.width === 400 && rFill.height === 400);

    // contain: 2:1 image inside 400x400 square -> 400x200 centered vertically (top = 50 + 100 = 150)
    const rContain = computeRenderedImageRect({ left: 100, top: 50, width: 400, height: 400 }, 800, 400, 'contain', '50% 50%');
    check('object-fit: contain letterboxes wide image vertically',
        near(rContain.left, 100) && near(rContain.top, 150) && near(rContain.width, 400) && near(rContain.height, 200));

    // contain with top-left alignment
    const rContainTop = computeRenderedImageRect({ left: 100, top: 50, width: 400, height: 400 }, 800, 400, 'contain', 'left top');
    check('object-fit: contain respects object-position left top',
        near(rContainTop.left, 100) && near(rContainTop.top, 50) && near(rContainTop.height, 200));

    // cover: 2:1 image inside 400x400 square -> 800x400 centered horizontally (left = 100 - 200 = -100)
    const rCover = computeRenderedImageRect({ left: 100, top: 50, width: 400, height: 400 }, 800, 400, 'cover', '50% 50%');
    check('object-fit: cover expands image and centers offset',
        near(rCover.left, -100) && near(rCover.top, 50) && near(rCover.width, 800) && near(rCover.height, 400));

    // scale-down when natural image is smaller than box -> keeps natural size
    const rScaleDown = computeRenderedImageRect({ left: 0, top: 0, width: 400, height: 400 }, 200, 100, 'scale-down', '50% 50%');
    check('object-fit: scale-down keeps natural size when smaller than box',
        near(rScaleDown.left, 100) && near(rScaleDown.top, 150) && near(rScaleDown.width, 200) && near(rScaleDown.height, 100));

    // Render positioned overlay on an object-fit: contain image
    const imgEl = createFakeElement('IMG', doc);
    imgEl.naturalWidth = 800;
    imgEl.naturalHeight = 400;
    imgEl._computedStyle = { objectFit: 'contain', objectPosition: '50% 50%' };
    imgEl.getBoundingClientRect = () => ({ left: 100, top: 50, right: 500, bottom: 450, width: 400, height: 400 });
    doc.body.appendChild(imgEl);

    const lines = [
        { text: 'Hello', translated: 'こんにちは', box: { x0: 0, y0: 0, x1: 400, y1: 100 } },
        { text: 'World', translated: '世界', box: { x0: 0, y0: 200, x1: 400, y1: 300 } }
    ];
    sandbox.renderPositionedImageOverlay(imgEl, lines, 800, 400);

    const host = doc.documentElement.querySelector('#lct-image-overlay');
    const sr = host && host._shadowRoot;
    const frame = sr && sr.querySelector('.img-frame');
    const canvas = sr && sr.querySelector('.img-canvas');
    check('positioned overlay aligns .img-canvas to contain letterbox',
        canvas && canvas.style.top === '100px' && canvas.style.height === '200px' && canvas.style.width === '400px');

    const origBtn = sr.querySelector('.img-btn-orig');
    const panelBtn = sr.querySelector('.img-btn-panel');
    const copyBtn = sr.querySelector('.img-btn-copy');
    const closeBtn = sr.querySelector('.img-close');
    check('positioned overlay toolbar has orig, panel, copy, and close buttons',
        !!(origBtn && panelBtn && copyBtn && closeBtn));

    // Toggle original image
    origBtn.click();
    check('orig button toggles is-original class and aria-pressed=true',
        frame.classList.contains('is-original') && origBtn.getAttribute('aria-pressed') === 'true');
    origBtn.click();
    check('second orig click restores translated view',
        !frame.classList.contains('is-original') && origBtn.getAttribute('aria-pressed') === 'false');

    // Copy translated text
    copyBtn.click();
    await new Promise(r => setTimeout(r, 0));
    check('copy button writes all translated lines joined by newline',
        copiedTexts[0] === 'こんにちは\n世界');

    // Switch to bilingual panel and back to positioned overlay
    panelBtn.click();
    const panelHost = doc.documentElement.querySelector('#lct-image-overlay');
    const panelSr = panelHost._shadowRoot;
    const overlayBackBtn = panelSr.querySelector('.img-panel-overlay');
    const panelCopyBtn = panelSr.querySelector('.img-panel-copy');
    check('switching to bilingual panel exposes Overlay back button and Copy button',
        !!(panelSr.querySelector('.img-panel') && overlayBackBtn && panelCopyBtn));

    overlayBackBtn.click();
    const restoredHost = doc.documentElement.querySelector('#lct-image-overlay');
    check('clicking Overlay back button restores positioned overlay',
        !!restoredHost._shadowRoot.querySelector('.img-frame'));
}

// ============================================================================
// 3. YouTube captions: auto-enable + prefetch window + options/background wiring
// ============================================================================
console.log('3. YouTube captions auto-enable & prefetch window:');
{
    let currentPath = '/watch';
    let currentSearch = '?v=vid1';
    const docListeners = {};
    const winListeners = {};
    const translatedTexts = [];
    const toasts = [];
    const cues = [
        { startMs: 0, endMs: 4000, text: 'Near cue' },
        { startMs: 35000, endMs: 40000, text: 'Far cue at 35s' }
    ];

    const videoEl = {
        currentTime: 0,
        playbackRate: 1,
        isConnected: true,
        addEventListener() {},
        removeEventListener() {}
    };
    const player = createFakeElement('DIV', null);
    player.id = 'movie_player';

    const doc = {
        head: createFakeElement('HEAD', null),
        documentElement: createFakeElement('HTML', null),
        createElement(tag) { return createFakeElement(tag, doc); },
        getElementById(id) { return id === 'movie_player' ? player : null; },
        querySelector(sel) {
            if (sel.includes('video')) return videoEl;
            return null;
        },
        addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); }
    };

    const sandbox = {
        window: null,
        document: doc,
        navigator: { language: 'ja-JP' },
        location: {
            hostname: 'www.youtube.com',
            get pathname() { return currentPath; },
            get href() { return 'https://www.youtube.com' + currentPath + currentSearch; }
        },
        URL,
        localStorage: { getItem: () => null },
        console,
        Date,
        Math,
        Map,
        setInterval: () => 1,
        clearInterval: () => {},
        setTimeout,
        clearTimeout,
        getComputedStyle: () => ({ position: 'relative' }),
        addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
        removeEventListener() {},
        LctBridge: {
            send: async (msg) => {
                if (msg.type === 'GET_PLAYER_CAPTIONS') {
                    return {
                        videoId: new URL('https://www.youtube.com' + currentPath + currentSearch).searchParams.get('v'),
                        defaultAudioLanguage: 'en',
                        tracks: [{ languageCode: 'en', baseUrl: 'https://example.test/cap' }]
                    };
                }
                if (msg.type === 'TRANSLATE') {
                    const item = msg.texts[0];
                    translatedTexts.push(item.text);
                    return { translations: [{ id: item.id, text: 'JA:' + item.text }] };
                }
                return { ok: true };
            },
            toast: (msg) => toasts.push(msg)
        },
        LctCaptionParser: {
            normalizeLangCode: (c) => String(c || '').split('-')[0].toLowerCase(),
            pickTrack: (tracks) => tracks[0],
            findCue: (list, ms) => list.find(c => ms >= c.startMs && ms <= c.endMs) || null
        },
        LctCaptionFetcher: {
            loadCues: async () => cues.map(c => ({ ...c }))
        }
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(read('translate-client.js'), sandbox);
    vm.runInContext(read('captions/session.js'), sandbox);

    const CS = sandbox.LctCaptionSession;
    check('default prefetch window is 20s', CS.getPrefetchSeconds() === 20);
    check('setPrefetchSeconds clamps out-of-range values (2 -> 5, 120 -> 60)',
        CS.setPrefetchSeconds(2) === 5 && CS.setPrefetchSeconds(120) === 60);
    CS.setPrefetchSeconds(20);

    // Enable auto-enable on watch page -> starts session silently
    CS.setAutoEnable(true, 'ja');
    await new Promise(r => setTimeout(r, 20));
    check('setAutoEnable(true) auto-starts caption session on watch page', CS.status().enabled === true);
    check('auto-enable does not spam enabled toast', toasts.length === 0);
    check('at 20s prefetch, 35s cue is not prefetched yet',
        translatedTexts.includes('Near cue') && !translatedTexts.includes('Far cue at 35s'));

    // Extending prefetch to 45s immediately prefetches the 35s cue
    CS.setPrefetchSeconds(45);
    await new Promise(r => setTimeout(r, 20));
    check('increasing prefetch window to 45s immediately prefetches 35s cue',
        translatedTexts.includes('Far cue at 35s'));

    // Manual disable on vid1 should NOT be overridden by auto-enable on the same video
    CS.disable();
    check('manual disable turns session off', CS.status().enabled === false);
    CS.setAutoEnable(true, 'ja');
    await new Promise(r => setTimeout(r, 20));
    check('auto-enable respects manual disable on the same video', CS.status().enabled === false);

    // Navigating to a new video (vid2) re-triggers auto-enable
    currentSearch = '?v=vid2';
    for (const fn of docListeners['yt-navigate-finish'] || []) await fn();
    await new Promise(r => setTimeout(r, 20));
    check('navigating to a new video auto-enables captions again', CS.status().enabled === true);

    // Background needsContentScript & Options wiring checks
    const bgCtx = {
        LctBgCore: { browserAPI: {}, debugLog: () => {} },
        LctBgSettings: { getSettings: async () => ({}) }
    };
    bgCtx.globalThis = bgCtx;
    vm.createContext(bgCtx);
    vm.runInContext(read('background/content-injection.js'), bgCtx);
    check('needsContentScript returns true when only youtubeCaptionAutoEnable is true',
        bgCtx.LctBgContent.needsContentScript({ youtubeCaptionAutoEnable: true }) === true);

    const optsHtml = read('options/options.html');
    const optsI18n = read('options/i18n.js');
    check('options.html exposes youtubeCaptionAutoEnable and youtubeCaptionPrefetchSeconds',
        optsHtml.includes('id="youtubeCaptionAutoEnable"') && optsHtml.includes('id="youtubeCaptionPrefetchSeconds"'));
    check('options/i18n.js defines YouTube auto-enable and prefetch strings in both en and ja',
        optsI18n.includes("'autoTranslate.youtubeAutoTitle': 'Auto-enable YouTube captions'")
        && optsI18n.includes("'autoTranslate.youtubeAutoTitle': 'YouTube字幕翻訳を自動でオン'")
        && optsI18n.includes("'autoTranslate.youtubePrefetchLabel': 'Caption prefetch window'")
        && optsI18n.includes("'autoTranslate.youtubePrefetchLabel': '字幕の先読み時間'"));
}

// ============================================================================
// 4. Image OCR session LRU cache
// ============================================================================
console.log('4. Image OCR session cache:');
{
    const doc = {
        documentElement: createFakeElement('HTML', null),
        body: createFakeElement('BODY', null),
        images: [],
        createElement(tag) { return createFakeElement(tag, doc); },
        addEventListener() {},
        removeEventListener() {}
    };
    const sandbox = {
        window: null,
        document: doc,
        navigator: { language: 'ja-JP' },
        innerWidth: 1200,
        innerHeight: 800,
        console,
        Math,
        Map,
        setTimeout,
        clearTimeout,
        addEventListener() {},
        removeEventListener() {}
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(read('hash.js'), sandbox);
    vm.runInContext(read('content/image.js'), sandbox);

    const { buildOcrCacheKey, getCachedOcr, setCachedOcr, clearOcrCache } = sandbox.LctImageOverlay;

    const k1 = buildOcrCacheKey({ imageBase64: 'AAAABBBB', model: 'paddle', profile: 'paddle-ocr', maxEdge: 1200 });
    const k2 = buildOcrCacheKey({ imageBase64: 'AAAABBBB', model: 'paddle', profile: 'paddle-ocr', maxEdge: 1200 });
    const kDiffModel = buildOcrCacheKey({ imageBase64: 'AAAABBBB', model: 'glm', profile: 'paddle-ocr', maxEdge: 1200 });
    const kDiffImg = buildOcrCacheKey({ imageBase64: 'CCCCDDDD', model: 'paddle', profile: 'paddle-ocr', maxEdge: 1200 });
    check('identical image + OCR config produces identical cache key', k1 !== '' && k1 === k2);
    check('changing model or image payload changes cache key', k1 !== kDiffModel && k1 !== kDiffImg);

    setCachedOcr(k1, { positioned: true, lines: [{ text: 'Hello', box: { x0: 1, y0: 2, x1: 30, y1: 12 } }] });
    const hit1 = getCachedOcr(k1);
    check('cache returns stored OCR lines and box',
        hit1 && hit1.positioned === true && hit1.lines.length === 1 && hit1.lines[0].text === 'Hello' && hit1.lines[0].box.x1 === 30);

    // Mutating returned object does not corrupt cached entry
    hit1.lines[0].text = 'MUTATED';
    hit1.lines[0].box.x1 = 999;
    const hit2 = getCachedOcr(k1);
    check('cache returns isolated clones', hit2.lines[0].text === 'Hello' && hit2.lines[0].box.x1 === 30);

    // LRU eviction at 24 entries
    clearOcrCache();
    for (let i = 0; i < 24; i++) {
        setCachedOcr('k-' + i, { positioned: false, lines: [{ text: 'line-' + i, box: null }] });
    }
    // Touch k-0 so k-1 becomes oldest
    getCachedOcr('k-0');
    setCachedOcr('k-24', { positioned: false, lines: [{ text: 'line-24', box: null }] });
    check('LRU keeps recently touched k-0 and evicts oldest k-1 when exceeding 24 entries',
        getCachedOcr('k-0') !== null && getCachedOcr('k-1') === null && getCachedOcr('k-24') !== null);

    clearOcrCache();
    check('clearOcrCache empties cache', getCachedOcr('k-0') === null);
}

// ============================================================================
// 5. Bilingual / hover display style setting
// ============================================================================
console.log('5. Bilingual / hover display style:');
{
    const docEl = createFakeElement('HTML', null);
    const domSrc = read('content/dom.js');
    const hoverSrc = read('content/hover.js');
    const fnMatch = domSrc.match(/const BILINGUAL_VALID_STYLES[\s\S]*?function applyBilingualStyle\(style\) \{[\s\S]*?\n\}/);
    check('content/dom.js defines applyBilingualStyle', !!fnMatch);

    const ctx = { document: { documentElement: docEl }, Set };
    vm.createContext(ctx);
    vm.runInContext(fnMatch[0], ctx);

    check('applyBilingualStyle sets subtle on documentElement',
        ctx.applyBilingualStyle('subtle') === 'subtle' && docEl.getAttribute('data-lct-bilingual-style') === 'subtle');
    check('applyBilingualStyle sets contrast on documentElement',
        ctx.applyBilingualStyle('contrast') === 'contrast' && docEl.getAttribute('data-lct-bilingual-style') === 'contrast');
    check('applyBilingualStyle falls back to accent on invalid value',
        ctx.applyBilingualStyle('unknown') === 'accent' && docEl.getAttribute('data-lct-bilingual-style') === 'accent');

    check('content/dom.js includes subtle and contrast bilingual CSS rules',
        domSrc.includes('html[data-lct-bilingual-style="subtle"] .lct-bilingual-translation')
        && domSrc.includes('html[data-lct-bilingual-style="contrast"] .lct-bilingual-translation'));
    check('content/hover.js includes subtle and contrast hover CSS rules',
        hoverSrc.includes('html[data-lct-bilingual-style="subtle"] .lct-hover-translation')
        && hoverSrc.includes('html[data-lct-bilingual-style="contrast"] .lct-hover-translation'));

    const optsHtml = read('options/options.html');
    const optsI18n = read('options/i18n.js');
    check('options.html exposes #bilingualStyle select', optsHtml.includes('id="bilingualStyle"'));
    check('options/i18n.js defines bilingualStyle strings in both en and ja',
        optsI18n.includes("'output.bilingualStyleLabel': 'Bilingual / hover style'")
        && optsI18n.includes("'output.bilingualStyleLabel': '対訳・ホバーの表示スタイル'"));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
