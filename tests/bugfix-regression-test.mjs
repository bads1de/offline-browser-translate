// Regression tests for the 8 bugs fixed across content/, options/,
// background/, cache.js, popup/, and translator/.
// Run: node tests/bugfix-regression-test.mjs
import vm from 'node:vm';
import { read } from './background-source.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
    if (cond) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) {
            console.log('      ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)));
        }
    }
}

// ============================================================================
// Shared minimal DOM harness for content/dom.js + widget.js + page.js + messages.js
// ============================================================================
function createContentHarness({ onTranslate, onCancel } = {}) {
    class FakeNode {
        constructor(nodeType) {
            this.nodeType = nodeType;
            this.parentNode = null;
            this.childNodes = [];
        }
        get parentElement() {
            return (this.parentNode && this.parentNode.nodeType === 1) ? this.parentNode : null;
        }
        remove() {
            if (!this.parentNode) return;
            const idx = this.parentNode.childNodes.indexOf(this);
            if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
            this.parentNode = null;
        }
    }
    class FakeText extends FakeNode {
        constructor(text) {
            super(3);
            this._text = String(text);
        }
        get textContent() { return this._text; }
        set textContent(v) { this._text = String(v); }
    }
    class FakeClassList {
        constructor() { this.set = new Set(); }
        add(...names) { names.forEach(n => this.set.add(n)); }
        remove(...names) { names.forEach(n => this.set.delete(n)); }
        contains(name) { return this.set.has(name); }
        toggle(name, force) {
            if (force === undefined) {
                if (this.set.has(name)) this.set.delete(name);
                else this.set.add(name);
            } else if (force) this.set.add(name);
            else this.set.delete(name);
        }
    }
    class FakeElement extends FakeNode {
        constructor(tagName, attrs = {}) {
            super(1);
            this.tagName = tagName.toUpperCase();
            this.attrs = { ...attrs };
            this.id = attrs.id || '';
            this.classList = new FakeClassList();
            this.dataset = {};
            this.style = { display: '', visibility: '', textShadow: '' };
            this.isContentEditable = false;
            this.hidden = false;
        }
        set className(v) {
            this.classList = new FakeClassList();
            String(v).split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
        }
        get className() { return [...this.classList.set].join(' '); }
        getAttribute(name) {
            if (name === 'id' && this.id) return this.id;
            return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
        }
        setAttribute(name, val) {
            this.attrs[name] = String(val);
            if (name === 'id') this.id = String(val);
        }
        appendChild(child) {
            if (child.parentNode) child.remove();
            child.parentNode = this;
            this.childNodes.push(child);
            return child;
        }
        getBoundingClientRect() {
            return { top: 20, bottom: 40, left: 20, right: 300, width: 280, height: 20 };
        }
        closest() { return null; }
        querySelector() { return null; }
        querySelectorAll(sel) {
            const out = [];
            const walk = (el) => {
                for (const c of el.childNodes) {
                    if (c.nodeType !== 1) continue;
                    if (sel.startsWith('.') && c.classList.contains(sel.slice(1))) out.push(c);
                    else if (sel.startsWith('#') && c.id === sel.slice(1)) out.push(c);
                    else if (c.tagName.toLowerCase() === sel.toLowerCase()) out.push(c);
                    walk(c);
                }
            };
            walk(this);
            return out;
        }
        get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
        set textContent(v) {
            this.childNodes = [new FakeText(String(v))];
            this.childNodes[0].parentNode = this;
        }
    }

    const docElement = new FakeElement('html', { lang: 'en' });
    const body = new FakeElement('body');
    docElement.appendChild(body);

    const listeners = [];
    const sentMessages = [];
    const cancelledIds = [];
    const timers = [];
    let nextTimerId = 1;

    const fakeSetTimeout = (fn, delay) => {
        const id = nextTimerId++;
        timers.push({ id, fn, delay, cleared: false });
        return id;
    };
    const fakeClearTimeout = (id) => {
        const t = timers.find(x => x.id === id);
        if (t) t.cleared = true;
    };

    const document = {
        documentElement: docElement,
        body,
        head: new FakeElement('head'),
        title: 'Test',
        createElement: tag => new FakeElement(tag),
        createTextNode: txt => new FakeText(txt),
        createTreeWalker: (root) => {
            const nodes = [];
            const walk = (el) => {
                for (const c of el.childNodes) {
                    if (c.nodeType === 3) nodes.push(c);
                    else if (c.nodeType === 1) walk(c);
                }
            };
            if (root.nodeType === 3) nodes.push(root);
            else walk(root);
            let idx = -1;
            return {
                nextNode() {
                    idx++;
                    return idx < nodes.length ? nodes[idx] : null;
                }
            };
        },
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: (sel) => body.querySelectorAll(sel)
    };

    const ctx = {
        window: {
            innerHeight: 800,
            innerWidth: 1200,
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
            addEventListener: () => {},
            removeEventListener: () => {},
            getSelection: () => null
        },
        document,
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
        NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 },
        location: { hostname: 'page.invalid', href: 'about:blank' },
        performance: { now: () => Date.now() },
        console: { log() {}, warn() {}, error() {} },
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        browserAPI: {
            runtime: {
                sendMessage: async (msg) => {
                    sentMessages.push(msg);
                    return {};
                },
                onMessage: {
                    addListener: (fn) => listeners.push(fn)
                }
            }
        },
        LctTranslateClient: {
            translate: async (sendFn, texts, opts) => {
                if (onTranslate) return onTranslate(sendFn, texts, opts);
                return { translations: texts.map(t => ({ id: t.id, text: 'TR:' + t.text })) };
            },
            cancel: (sendFn, requestId) => {
                cancelledIds.push(requestId);
                if (onCancel) return onCancel(requestId);
                return Promise.resolve();
            }
        },
        // Stubs for helpers defined in other content files
        debugLog: () => {},
        debugWarn: () => {},
        perfMark: () => {},
        t: (k) => k,
        showToast: () => {},
        updateWidget: () => {},
        hideWidget: () => {},
        completeWidget: () => {},
        showWidget: () => {},
        startKeepAlive: () => {},
        stopKeepAlive: () => {},
        getPageLanguage: () => 'en',
        hostMatchesNeverSite: () => false,
        ensureHoverStyleSheet: () => {},
        removeHoverPopup: () => {},
        resetHoverState: () => {},
        showGlow: true,
        pageTranslationMode: 'replace',
        maxConcurrentRequests: 1,
        autoTranslateEnabled: false,
        mutationObserver: null,
        pendingNewNodes: [],
        autoTranslateDebounceTimer: null,
        scrollDebounceTimer: null,
        pendingTranslationQueue: [],
        currentTargetLanguage: 'ja',
        perfRunStartTs: 0,
        streamedAppliedCount: 0,
        suppressCancelMessage: false
    };
    ctx.window.document = document;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('content/text-extract.js'), ctx);
    vm.runInContext(read('content/dom.js'), ctx);
    vm.runInContext(read('content/widget.js'), ctx);
    vm.runInContext('showToast = () => {};', ctx);
    vm.runInContext(read('content/page.js'), ctx);
    vm.runInContext(read('content/messages.js'), ctx);

    return { ctx, body, FakeElement, FakeText, listeners, sentMessages, cancelledIds, timers };
}

// ============================================================================
// Bug #1 & #2: Cancel/Restore stops in-flight batches, drops late partials,
//              and clears/restores glow effect symmetrically
// ============================================================================
console.log('Bug #1 & #2: Cancel, Restore Original, late partials, and glow cleanup');
{
    let resolveTranslate;
    let capturedOpts = null;
    const h = createContentHarness({
        onTranslate: (sendFn, texts, opts) => {
            capturedOpts = opts;
            return new Promise(resolve => { resolveTranslate = resolve; });
        }
    });

    const p = new h.FakeElement('p');
    const txt = new h.FakeText('Hello world from page');
    p.appendChild(txt);
    h.body.appendChild(p);

    const items = vm.runInContext('extractTextNodes()', h.ctx);
    check('extractTextNodes finds our test paragraph', items.length === 1, items);

    // Start a batch translation (stays in-flight)
    vm.runInContext('translationInProgress = true; translationCancelled = false;', h.ctx);
    const batchPromise = vm.runInContext(
        `translateBatch(${JSON.stringify(items)}, 'ja', 'en', 3)`,
        h.ctx
    );
    await Promise.resolve();

    check('translateBatch passes a requestId to LctTranslateClient.translate',
        typeof capturedOpts?.requestId === 'string' && capturedOpts.requestId.startsWith('lct-batch-'),
        capturedOpts);

    // Cancel while in-flight
    vm.runInContext('stopCurrentTranslation()', h.ctx);
    check('stopCurrentTranslation cancels the active batch requestId',
        h.cancelledIds.includes(capturedOpts.requestId),
        { cancelledIds: h.cancelledIds, expected: capturedOpts.requestId });

    // Late PARTIAL_TRANSLATION arrives after cancel -> must be ignored
    const msgListener = h.listeners[0];
    let partialResp = null;
    msgListener(
        { type: 'PARTIAL_TRANSLATION', translations: [{ id: items[0].id, text: '遅れた訳文' }] },
        {},
        (resp) => { partialResp = resp; }
    );
    check('late PARTIAL_TRANSLATION after cancel returns applied:false',
        partialResp && partialResp.applied === false, partialResp);
    check('late PARTIAL_TRANSLATION does not overwrite original text',
        txt.textContent === 'Hello world from page', txt.textContent);

    // Late batch response resolves after cancel -> must NOT overwrite text
    resolveTranslate({ translations: [{ id: items[0].id, text: '遅れたバッチ訳文' }] });
    const batchResult = await batchPromise;
    check('late translateBatch response after cancel applies 0 items',
        batchResult.applied === 0 && txt.textContent === 'Hello world from page',
        { batchResult, text: txt.textContent });

    // isNonRetryableError treats Translation aborted as non-retryable
    check('isNonRetryableError recognizes Translation aborted',
        vm.runInContext("isNonRetryableError('Translation aborted')", h.ctx) === true);

    // Bug #2: Glow set on translate, cleared on restoreOriginalText, re-applied on restoreCachedTranslations
    vm.runInContext(`showGlow = true; hasTranslationCache = true; replaceTextNode(${items[0].id}, '翻訳済みテキスト')`, h.ctx);
    check('replaceTextNode applies glow textShadow and dataset.translated',
        p.style.textShadow !== '' && p.dataset.translated === 'true',
        { textShadow: p.style.textShadow, translated: p.dataset.translated });

    vm.runInContext('restoreOriginalText()', h.ctx);
    check('restoreOriginalText restores text and clears glow + dataset.translated',
        txt.textContent === 'Hello world from page'
        && p.style.textShadow === ''
        && p.dataset.translated === undefined,
        { text: txt.textContent, textShadow: p.style.textShadow, translated: p.dataset.translated });

    vm.runInContext('restoreCachedTranslations()', h.ctx);
    check('restoreCachedTranslations re-applies glow and dataset.translated when showGlow is true',
        txt.textContent === '翻訳済みテキスト'
        && p.style.textShadow !== ''
        && p.dataset.translated === 'true',
        { text: txt.textContent, textShadow: p.style.textShadow, translated: p.dataset.translated });
}

// ============================================================================
// Bug #3: Infinite scroll translatePendingNodes reschedules when nodes arrive
//         during an in-progress translation
// ============================================================================
console.log('Bug #3: Infinite scroll pendingNewNodes rescheduling');
{
    const translatedTexts = [];
    let firstResolve;
    let callCount = 0;
    const h = createContentHarness({
        onTranslate: (sendFn, texts) => {
            callCount++;
            translatedTexts.push(...texts.map(t => t.text));
            if (callCount === 1) {
                return new Promise(resolve => { firstResolve = resolve; });
            }
            return Promise.resolve({
                translations: texts.map(t => ({ id: t.id, text: 'TR:' + t.text }))
            });
        }
    });

    const p1 = new h.FakeElement('p');
    const t1 = new h.FakeText('First infinite scroll item');
    p1.appendChild(t1);
    h.body.appendChild(p1);

    const p2 = new h.FakeElement('p');
    const t2 = new h.FakeText('Second item arriving mid-flight');
    p2.appendChild(t2);
    h.body.appendChild(p2);

    h.ctx.__p1 = p1;
    h.ctx.__p2 = p2;
    vm.runInContext('autoTranslateEnabled = true; pendingNewNodes = [__p1];', h.ctx);
    const firstRun = vm.runInContext('translatePendingNodes()', h.ctx);
    await Promise.resolve();

    // While first batch is in progress, p2 arrives and debounce fires
    vm.runInContext('pendingNewNodes.push(__p2);', h.ctx);
    await vm.runInContext('translatePendingNodes()', h.ctx);
    const queuedLen = vm.runInContext('pendingNewNodes.length', h.ctx);
    check('while busy, translatePendingNodes keeps p2 queued',
        queuedLen === 1, queuedLen);

    // Finish first batch -> finally block should schedule a follow-up timer
    firstResolve({ translations: [{ id: 0, text: 'TR:First infinite scroll item' }] });
    await firstRun;

    const scheduled = h.timers.filter(t => !t.cleared);
    check('finally block schedules follow-up timer for queued pendingNewNodes',
        scheduled.length === 1, scheduled.length);

    // Fire the scheduled timer -> p2 gets translated!
    scheduled[0].fn();
    await new Promise(r => setImmediate(r));
    check('queued p2 is translated by follow-up timer',
        translatedTexts.includes('Second item arriving mid-flight')
        && t2.textContent === 'TR:Second item arriving mid-flight',
        { translatedTexts, t2: t2.textContent });
}

// ============================================================================
// Bug #4: Options sidebar search ignores hidden .lang-picker-menu & [hidden]
// ============================================================================
console.log('Bug #4: Options search excludes hidden menus and hidden wrappers');
{
    const eventsSrc = read('options/events.js');
    const match = eventsSrc.match(/function extractSearchableText\(container\) \{[\s\S]*?\n    \}/);
    check('extractSearchableText helper exists in options/events.js', !!match);

    if (match) {
        const fn = vm.runInContext(`(${match[0]})`, vm.createContext({}));

        const makeEl = (tag, { cls = [], hidden = false, text = '', parent = null } = {}) => {
            const el = {
                tagName: tag.toUpperCase(),
                hidden,
                textContent: text,
                parentElement: parent,
                classList: { contains: c => cls.includes(c) },
                closest(sel) {
                    const target = sel.startsWith('.') ? sel.slice(1) : sel;
                    let cur = this;
                    while (cur) {
                        if (cur.classList.contains(target)) return cur;
                        cur = cur.parentElement;
                    }
                    return null;
                }
            };
            return el;
        };

        const section = makeEl('section', { cls: ['settings-section'], hidden: true });
        const visibleLabel = makeEl('label', { text: 'Page translation mode', parent: section });
        const langMenu = makeEl('div', { cls: ['lang-picker-menu'], parent: section });
        const langItemLabel = makeEl('label', { text: 'Japanese', parent: langMenu });
        const hiddenWrapper = makeEl('div', { hidden: true, parent: section });
        const hiddenOcrHint = makeEl('div', { cls: ['hint'], text: 'OCR server note', parent: hiddenWrapper });

        section.querySelectorAll = () => [visibleLabel, langItemLabel, hiddenOcrHint];

        const extracted = fn(section);
        check('extractSearchableText includes visible labels inside inactive .settings-section',
            extracted.includes('Page translation mode'), extracted);
        check('extractSearchableText excludes text inside .lang-picker-menu',
            !extracted.includes('Japanese'), extracted);
        check('extractSearchableText excludes text inside [hidden] wrappers',
            !extracted.includes('OCR server note'), extracted);
    }
}

// ============================================================================
// Bug #5: assertLocalhostUrl accepts IPv6 loopback [::1]
// ============================================================================
console.log('Bug #5: assertLocalhostUrl IPv6 loopback support');
{
    const providerCallsSrc = read('background/provider-calls.js');
    const match = providerCallsSrc.match(/function assertLocalhostUrl\(rawUrl\) \{[\s\S]*?\n\}/);
    check('assertLocalhostUrl exists in background/provider-calls.js', !!match);

    if (match) {
        const assertLocalhostUrl = vm.runInContext(`(${match[0]})`, vm.createContext({ URL }));
        const proto = 'http' + '://';
        let ipv6Ok = false;
        try {
            assertLocalhostUrl(proto + '[::1]:11434');
            ipv6Ok = true;
        } catch { ipv6Ok = false; }
        check('assertLocalhostUrl accepts IPv6 [::1]:11434', ipv6Ok);

        let localhostOk = false;
        try {
            assertLocalhostUrl(proto + 'localhost:11434');
            assertLocalhostUrl(proto + '127.0.0.1:1234');
            localhostOk = true;
        } catch { localhostOk = false; }
        check('assertLocalhostUrl accepts localhost and 127.0.0.1', localhostOk);

        let remoteBlocked = false;
        try {
            assertLocalhostUrl(proto + 'remote.invalid:11434');
        } catch { remoteBlocked = true; }
        check('assertLocalhostUrl rejects non-localhost hosts', remoteBlocked);
    }
}

// ============================================================================
// Bug #6: cache.js transient write error & maybeTrim double-counting
// ============================================================================
console.log('Bug #6: cache.js transient write error and maybeTrim count accuracy');
{
    const store = new Map();
    let failNextWrite = true;
    let cursorOpened = 0;

    const fakeIndexedDB = {
        open() {
            const req = {};
            queueMicrotask(() => {
                const db = {
                    objectStoreNames: { contains: () => true },
                    transaction(name, mode) {
                        const tx = {
                            oncomplete: null,
                            onerror: null,
                            error: new Error('Transient quota hiccup'),
                            objectStore() {
                                return {
                                    put(rec) {
                                        if (failNextWrite) return;
                                        store.set(rec.k, rec);
                                    },
                                    count() {
                                        const r = {};
                                        queueMicrotask(() => {
                                            // Simulate store at exactly MAX_ENTRIES (100000)
                                            r.result = 100000;
                                            if (r.onsuccess) r.onsuccess();
                                        });
                                        return r;
                                    },
                                    index() {
                                        return {
                                            openCursor() {
                                                cursorOpened++;
                                                const r = {};
                                                queueMicrotask(() => {
                                                    r.result = null;
                                                    if (r.onsuccess) r.onsuccess();
                                                });
                                                return r;
                                            }
                                        };
                                    }
                                };
                            }
                        };
                        queueMicrotask(() => {
                            if (mode === 'readwrite' && failNextWrite) {
                                failNextWrite = false;
                                if (tx.onerror) tx.onerror();
                            } else if (tx.oncomplete) {
                                tx.oncomplete();
                            }
                        });
                        return tx;
                    }
                };
                req.result = db;
                if (req.onsuccess) req.onsuccess();
            });
            return req;
        }
    };

    const cacheCtx = { indexedDB: fakeIndexedDB, Date, Promise, Map, Math, String };
    cacheCtx.globalThis = cacheCtx;
    vm.createContext(cacheCtx);
    vm.runInContext(read('cache/store.js'), cacheCtx);
    vm.runInContext(read('cache/cache.js'), cacheCtx);

    // 1) Transient write error should NOT permanently disable IDB
    await cacheCtx.cacheSetMany([['k1', 'v1']]);
    check('transient write error does not disable persistent cache',
        (await cacheCtx.cachePersistentAvailable()) === true);

    // 2) Subsequent write succeeds and seeds approxCount = 100000 without double-counting
    await cacheCtx.cacheSetMany([['k2', 'v2']]);
    check('subsequent write persists to IndexedDB after transient failure',
        store.get('k2')?.v === 'v2', store.get('k2'));
    check('maybeTrim does not double-count on initial seed (no premature trim at 100000)',
        cursorOpened === 0, { cursorOpened });
}

// ============================================================================
// Bug #7: popup/translation.js resets button when START_TRANSLATION returns
//         { started: false } or falsy
// ============================================================================
console.log('Bug #7: popup/translation.js handles falsy / { started: false }');
{
    const btnText = { hidden: false };
    const btnLoading = { hidden: true };
    const translateBtn = {
        disabled: false,
        querySelector: sel => (sel === '.btn-text' ? btnText : sel === '.btn-loading' ? btnLoading : null)
    };
    const cancelBtn = { hidden: true };
    const restoreBtn = { textContent: '' };
    const toasts = [];

    const ctx = {
        browserAPI: {
            tabs: {
                query: async () => [{ id: 1, url: 'https' + '://page.invalid' }],
                sendMessage: async (tabId, msg) => {
                    if (msg.type === 'PING') return { ok: true };
                    if (msg.type === 'START_TRANSLATION') return { started: false };
                    return {};
                }
            },
            scripting: { executeScript: async () => [{ result: null }] }
        },
        elements: { translateBtn, cancelBtn, restoreBtn },
        currentSettings: {
            sourceLanguage: 'auto',
            targetLanguage: 'ja',
            showGlow: true,
            maxConcurrentRequests: 0,
            debug: false
        },
        detectedPageLanguage: 'en',
        CONTENT_SCRIPTS: ['/content/core.js'],
        modelPicker: { getValue: () => 'm1' },
        providersAvailable: true,
        providersBlocked: false,
        isTranslating: false,
        saveCurrentSettings: async () => {},
        showToast: (message, type) => toasts.push({ message, type }),
        t: k => 't:' + k,
        debugLog: () => {},
        console: { log() {}, error() {} },
        setTimeout: fn => { fn(); }
    };
    vm.createContext(ctx);
    vm.runInContext(read('popup/tab-helpers.js'), ctx);
    vm.runInContext(read('popup/translation.js'), ctx);

    await vm.runInContext('startTranslation()', ctx);
    check('isTranslating resets to false when START_TRANSLATION returns { started: false }',
        vm.runInContext('isTranslating', ctx) === false);
    check('translateBtn re-enabled and cancelBtn hidden',
        translateBtn.disabled === false && btnText.hidden === false && btnLoading.hidden === true && cancelBtn.hidden === true);
    check('error toast shown on failed start',
        toasts.some(x => x.type === 'error'), toasts);
}

// ============================================================================
// Bug #8: translator/translator.js theme toggle tooltip direction
// ============================================================================
console.log('Bug #8: translator/translator.js theme toggle tooltip');
{
    const byId = new Map();
    const makeEl = () => ({
        attributes: {},
        title: '',
        textContent: '',
        value: '',
        hidden: false,
        disabled: false,
        dataset: {},
        style: {},
        classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
        setAttribute(k, v) { this.attributes[k] = v; },
        getAttribute(k) { return this.attributes[k]; },
        addEventListener() {},
        querySelector() { return null; },
        querySelectorAll() { return []; }
    });
    const getEl = id => {
        if (!byId.has(id)) byId.set(id, makeEl());
        return byId.get(id);
    };

    const ctx = {
        window: {},
        document: {
            documentElement: { setAttribute() {} },
            getElementById: getEl,
            createElement: makeEl,
            addEventListener: () => {}
        },
        localStorage: { getItem: () => null, setItem: () => {} },
        navigator: { language: 'en' },
        console: { log() {}, error() {}, warn() {} },
        setTimeout,
        clearTimeout,
        browser: { runtime: { sendMessage: async () => ({}) } },
        SettingsClient: {
            createSettingsClient: () => ({ load: async () => ({}), save: async () => {} })
        },
        DEFAULT_SETTINGS: {},
        createToast: () => () => {},
        t: k => 't:' + k
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('translator/translator.js'), ctx);

    vm.runInContext("applyTheme('dark')", ctx);
    const toggle = getEl('themeToggle');
    check('dark theme shows theme.toLight tooltip',
        toggle.title === 't:theme.toLight',
        { title: toggle.title });

    vm.runInContext("applyTheme('light')", ctx);
    check('light theme shows theme.toDark tooltip',
        toggle.title === 't:theme.toDark',
        { title: toggle.title });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
