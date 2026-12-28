// Unit tests for selection translation (DOM extraction, partial selection,
// Shadow DOM, fallback popup, error reporting, floating button, and
// background frameId / iframe discovery / retry / script update).
// Run: node tests/selection-translation-test.mjs
import vm from 'node:vm';
import { backgroundFiles, read } from './background-source.mjs';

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

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

// ============================================================================
// Lightweight DOM + Selection + Shadow DOM harness for content/*.js
// ============================================================================
function createDomHarness({ htmlLang = 'en', innerWidth = 1000, scrollX = 0, scrollY = 0, sendMessage } = {}) {
    class FakeNode {
        constructor(nodeType) {
            this.nodeType = nodeType;
            this.parentNode = null;
            this.childNodes = [];
            this._root = null;
        }
        get parentElement() {
            return (this.parentNode && this.parentNode.nodeType === 1) ? this.parentNode : null;
        }
        getRootNode() {
            let curr = this;
            while (curr.parentNode) curr = curr.parentNode;
            return curr._root || curr;
        }
        contains(other) {
            if (!other) return false;
            if (other === this) return true;
            for (const c of this.childNodes) {
                if (c.contains(other)) return true;
            }
            return false;
        }
    }

    class FakeText extends FakeNode {
        constructor(text) {
            super(3);
            this._text = String(text);
        }
        get textContent() { return this._text; }
        set textContent(v) { this._text = String(v); }
        get length() { return this._text.length; }
    }

    class FakeClassList {
        constructor() { this.set = new Set(); }
        add(...names) { names.forEach(n => this.set.add(n)); }
        remove(...names) { names.forEach(n => this.set.delete(n)); }
        toggle(name, force) {
            if (force === undefined) {
                if (this.set.has(name)) { this.set.delete(name); return false; }
                this.set.add(name); return true;
            }
            if (force) { this.set.add(name); return true; }
            this.set.delete(name); return false;
        }
        contains(name) { return this.set.has(name); }
    }

    class FakeStyle {
        constructor() { this._props = new Map(); }
        setProperty(k, v) { this._props.set(k, String(v)); }
        getPropertyValue(k) { return this._props.get(k) || ''; }
        set cssText(val) {
            for (const part of String(val).split(';')) {
                const idx = part.indexOf(':');
                if (idx === -1) continue;
                this[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
            }
        }
    }

    class FakeElement extends FakeNode {
        constructor(tagName, attrs = {}) {
            super(1);
            this.tagName = tagName.toUpperCase();
            this.attrs = { ...attrs };
            this.id = attrs.id || '';
            this.style = new FakeStyle();
            this.classList = new FakeClassList();
            this.dataset = {};
            this.hidden = false;
            this.isContentEditable = false;
            this.listeners = new Map();
            this.shadowRoot = null;
            this._rect = { top: 20, bottom: 40, left: 20, right: 200, width: 180, height: 20 };
            this._textContentOverride = null;
            this.value = '';
            this.selectionStart = 0;
            this.selectionEnd = 0;
            this.type = attrs.type || '';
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
            child.parentNode = this;
            this.childNodes.push(child);
            return child;
        }
        append(...nodes) {
            for (const n of nodes) {
                if (typeof n === 'string') this.appendChild(new FakeText(n));
                else this.appendChild(n);
            }
        }
        replaceChildren(...nodes) {
            this.childNodes = [];
            this.append(...nodes);
        }
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        }
        dispatchEvent(ev) {
            ev.target = ev.target || this;
            ev.preventDefault = ev.preventDefault || (() => {});
            ev.stopPropagation = ev.stopPropagation || (() => {});
            for (const fn of (this.listeners.get(ev.type) || [])) fn(ev);
        }
        getBoundingClientRect() { return { ...this._rect }; }
        closest(selector) {
            const parts = selector.split(',').map(s => s.trim().toLowerCase());
            let curr = this;
            while (curr) {
                if (parts.some(p => {
                    if (p.startsWith('[') && p.endsWith(']')) {
                        const [k, v] = p.slice(1, -1).split('=');
                        return curr.getAttribute(k) === (v ? v.replace(/"/g, '') : '');
                    }
                    return curr.tagName && curr.tagName.toLowerCase() === p;
                })) return curr;
                curr = curr.parentElement;
            }
            return null;
        }
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
        querySelectorAll(sel) {
            const out = [];
            const walk = (el) => {
                for (const c of el.childNodes) {
                    if (c.nodeType !== 1) continue;
                    if (matchesSelector(c, sel)) out.push(c);
                    walk(c);
                }
            };
            walk(this);
            return out;
        }
        get textContent() {
            if (this.childNodes.length === 0 && this._textContentOverride !== null) return this._textContentOverride;
            return this.childNodes.map(c => c.textContent).join('');
        }
        set textContent(v) {
            this._textContentOverride = String(v);
            this.childNodes = [new FakeText(String(v))];
            this.childNodes[0].parentNode = this;
        }
        set innerHTML(html) {
            // Minimal parser for widget.js & popup markup
            this.childNodes = [];
            if (html.includes('ltw-message')) {
                const content = new FakeElement('div'); content.className = 'ltw-content';
                const row = new FakeElement('div'); row.className = 'ltw-row';
                const msg = new FakeElement('span'); msg.className = 'ltw-message';
                const actions = new FakeElement('div'); actions.className = 'ltw-actions'; actions.hidden = true;
                const never = new FakeElement('button'); never.className = 'ltw-btn ltw-never'; never.hidden = true;
                const stop = new FakeElement('button'); stop.className = 'ltw-icon-btn ltw-stop';
                actions.append(never, stop);
                row.append(msg, actions);
                content.append(row);
                const ring = new FakeElement('div'); ring.className = 'ltw-ring';
                const pct = new FakeElement('span'); pct.className = 'ltw-mini-pct';
                this.append(content, ring, pct);
            }
        }
        attachShadow({ mode = 'open' } = {}) {
            const sr = new FakeShadowRoot(this, mode);
            this.shadowRoot = sr;
            return sr;
        }
    }

    class FakeShadowRoot extends FakeNode {
        constructor(host, mode) {
            super(11);
            this.host = host;
            this.mode = mode;
            this._root = this;
        }
        appendChild(child) {
            child.parentNode = this;
            this.childNodes.push(child);
            return child;
        }
    }

    function matchesSelector(el, sel) {
        if (sel.startsWith('#')) return el.id === sel.slice(1);
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
        if (sel.startsWith('[')) {
            const m = sel.match(/^\[([^=\]]+)="([^"]*)"\]$/);
            if (m) return el.getAttribute(m[1]) === m[2];
        }
        return el.tagName.toLowerCase() === sel.toLowerCase();
    }

    const docElement = new FakeElement('html', { lang: htmlLang });
    docElement.lang = htmlLang;
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    docElement.append(head, body);

    const docListeners = new Map();
    const winListeners = new Map();

    // Document-order flat list for range intersection
    function flattenInTree(root) {
        const start = (root === document) ? docElement : root;
        const list = [];
        const walk = (n) => {
            list.push(n);
            for (const c of (n.childNodes || [])) walk(c);
        };
        walk(start);
        return list;
    }

    function compareBoundary(aNode, aOff, bNode, bOff, root) {
        const flat = flattenInTree(root);
        const ia = flat.indexOf(aNode);
        const ib = flat.indexOf(bNode);
        if (ia !== ib) return ia - ib;
        return aOff - bOff;
    }

    function makeRange(startContainer, startOffset, endContainer, endOffset) {
        return {
            startContainer,
            startOffset,
            endContainer,
            endOffset,
            get collapsed() {
                return startContainer === endContainer && startOffset === endOffset;
            },
            get commonAncestorContainer() {
                if (startContainer === endContainer) return startContainer;
                const ancestors = new Set();
                let cur = startContainer;
                while (cur) { ancestors.add(cur); cur = cur.parentNode; }
                cur = endContainer;
                while (cur) { if (ancestors.has(cur)) return cur; cur = cur.parentNode; }
                return body;
            },
            intersectsNode(node) {
                const root = node.getRootNode();
                const flat = flattenInTree(root);
                const idx = flat.indexOf(node);
                const sIdx = flat.indexOf(startContainer);
                const eIdx = flat.indexOf(endContainer);
                if (idx === -1 || sIdx === -1 || eIdx === -1) return false;
                if (node === startContainer && node === endContainer) return endOffset > startOffset;
                if (node === startContainer) return startOffset <= (node.textContent || '').length;
                if (node === endContainer) return endOffset >= 0;
                return idx >= sIdx && idx <= eIdx;
            },
            getClientRects() {
                const parent = startContainer.nodeType === 3 ? startContainer.parentElement : startContainer;
                return [parent ? parent.getBoundingClientRect() : { top: 20, bottom: 40, left: 20, right: 200, width: 180, height: 20 }];
            },
            getBoundingClientRect() {
                return this.getClientRects()[0];
            },
            toString() {
                if (startContainer === endContainer && startContainer.nodeType === 3) {
                    return startContainer.textContent.slice(startOffset, endOffset);
                }
                const root = this.commonAncestorContainer;
                const flat = flattenInTree(root);
                const sIdx = flat.indexOf(startContainer);
                const eIdx = flat.indexOf(endContainer);
                if (sIdx === -1 || eIdx === -1) return '';
                let out = '';
                for (let i = sIdx; i <= eIdx; i++) {
                    const n = flat[i];
                    if (n.nodeType !== 3) continue;
                    const s = n === startContainer ? startOffset : 0;
                    const e = n === endContainer ? endOffset : n.textContent.length;
                    if (e > s) out += n.textContent.slice(s, e);
                }
                return out;
            }
        };
    }

    let currentSelection = {
        _ranges: [],
        _composedRanges: null,
        get rangeCount() { return this._ranges.length; },
        get isCollapsed() { return this._ranges.length === 0 || this._ranges.every(r => r.collapsed); },
        getRangeAt(i) { return this._ranges[i]; },
        toString() { return this._ranges.map(r => r.toString()).join(''); }
    };

    const document = {
        documentElement: docElement,
        head,
        body,
        activeElement: body,
        createElement: (tag, attrs) => new FakeElement(tag, attrs),
        createTextNode: (t) => new FakeText(t),
        createRange: () => {
            const r = {
                startContainer: body, startOffset: 0, endContainer: body, endOffset: 0,
                setStart(n, o) { this.startContainer = n; this.startOffset = o; },
                setEnd(n, o) { this.endContainer = n; this.endOffset = o; },
                intersectsNode(node) { return makeRange(this.startContainer, this.startOffset, this.endContainer, this.endOffset).intersectsNode(node); }
            };
            return r;
        },
        createTreeWalker(root, whatToShow, filter) {
            const list = [];
            const walk = (n) => {
                if (n !== root && (whatToShow & (1 << (n.nodeType === 3 ? 2 : 0)))) {
                    if (n.nodeType === 3) {
                        const verdict = filter && filter.acceptNode ? filter.acceptNode(n) : 1;
                        if (verdict === 1) list.push(n);
                    }
                }
                for (const c of (n.childNodes || [])) walk(c);
            };
            walk(root);
            let idx = 0;
            return { nextNode: () => list[idx++] || null };
        },
        getElementById(id) {
            const walk = (n) => {
                if (n.nodeType === 1 && n.id === id) return n;
                for (const c of (n.childNodes || [])) {
                    const hit = walk(c);
                    if (hit) return hit;
                }
                return null;
            };
            return walk(docElement);
        },
        querySelector(sel) { return docElement.querySelector(sel); },
        querySelectorAll(sel) { return docElement.querySelectorAll(sel); },
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
        },
        removeEventListener() {},
        dispatchEvent(ev) {
            for (const fn of (docListeners.get(ev.type) || [])) fn(ev);
        }
    };
    docElement._root = document;
    head._root = document;
    body._root = document;

    const runtimeListeners = [];
    const storageListeners = [];
    const sentMessages = [];

    const browserAPI = {
        runtime: {
            onMessage: { addListener: fn => runtimeListeners.push(fn) },
            sendMessage: async (msg) => {
                sentMessages.push(msg);
                if (sendMessage) return sendMessage(msg);
                if (msg.type === 'GET_SETTINGS') return { settings: { targetLanguage: 'ja', sourceLanguage: 'auto', floatingButton: true } };
                return {};
            },
            connect: () => ({ onDisconnect: { addListener: () => {} }, postMessage: () => {}, disconnect: () => {} }),
            getURL: rel => 'chrome-extension://test/' + rel
        },
        storage: {
            onChanged: { addListener: fn => storageListeners.push(fn) }
        }
    };

    const ctx = {
        window: null,
        document,
        location: { hostname: 'example.com' },
        navigator: { language: 'ja', clipboard: { writeText: async () => {} } },
        browserAPI,
        chrome: browserAPI,
        browser: browserAPI,
        console: { log() {}, warn() {}, error() {}, info() {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        requestAnimationFrame: fn => fn(),
        performance,
        Intl,
        NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1, DOCUMENT_FRAGMENT_NODE: 11 },
        getComputedStyle: (el) => ({
            display: el.style.display || 'block',
            visibility: el.style.visibility || 'visible'
        }),
        getSelection: () => currentSelection
    };
    ctx.window = ctx;
    ctx.window.LctCaptionSession = {
        status: () => ({ enabled: false }),
        setMode() {},
        rebuildForLanguage() {}
    };
    ctx.window.top = ctx;
    ctx.window.self = ctx;
    ctx.window.innerWidth = innerWidth;
    ctx.window.innerHeight = 800;
    ctx.window.scrollX = scrollX;
    ctx.window.scrollY = scrollY;
    ctx.window.getComputedStyle = ctx.getComputedStyle;
    ctx.window.getSelection = ctx.getSelection;
    ctx.window.addEventListener = (type, fn) => {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
    };
    ctx.window.removeEventListener = () => {};
    ctx.globalThis = ctx;

    const vmCtx = vm.createContext(ctx);
    const contentOnly = [
        'translate-client.js',
        'content/core.js',
        'content/text-extract.js',
        'content/dom.js',
        'content/selection-dom.js',
        'content/widget.js',
        'content/page.js',
        'content/messages.js',
        'content/selection.js',
        'content/captions.js',
        'content/startup.js'
    ];
    for (const file of contentOnly) {
        vm.runInContext(read(file), vmCtx, { filename: file });
    }

    function sendRuntimeMessage(msg) {
        let result;
        let asyncPending = false;
        const sendResponse = (res) => { result = res; };
        for (const fn of runtimeListeners) {
            const ret = fn(msg, {}, sendResponse);
            if (ret === true) asyncPending = true;
        }
        return { result, asyncPending };
    }

    return {
        vmCtx,
        document,
        body,
        FakeElement,
        FakeText,
        makeRange,
        setSelection(ranges, { composedRanges = null } = {}) {
            currentSelection._ranges = ranges;
            if (composedRanges) {
                currentSelection.getComposedRanges = () => composedRanges;
            } else {
                delete currentSelection.getComposedRanges;
            }
        },
        sendRuntimeMessage,
        sentMessages,
        storageListeners
    };
}

// ============================================================================
// 1. DOM selection extraction, partial selection, boundaries, Shadow DOM
// ============================================================================
console.log('1. DOM selection & partial selection:');
{
    const h = createDomHarness();
    const p = h.document.createElement('p');
    const tn = new h.FakeText('Hello world. Second sentence.');
    p.appendChild(tn);
    h.body.appendChild(p);

    const start = 'Hello world. '.length;
    const end = tn.length;
    h.setSelection([h.makeRange(tn, start, tn, end)]);

    const items = h.vmCtx.extractSelectionTextNodes(h.vmCtx.getSelection());
    check('partial selection extracts only the selected slice',
        items.length === 1 && items[0].text === 'Second sentence.', items);

    if (items.length === 1) {
        h.vmCtx.replaceTextNode(items[0].id, '二つ目の文。');
        check('replacing partial selection keeps unselected prefix untouched',
            tn.textContent === 'Hello world. 二つ目の文。', tn.textContent);

        // Select the previously unselected first sentence
        h.setSelection([h.makeRange(tn, 0, tn, 'Hello world.'.length)]);
        const items2 = h.vmCtx.extractSelectionTextNodes(h.vmCtx.getSelection());
        check('subsequent selection on unselected part extracts only first sentence',
            items2.length === 1 && items2[0].text === 'Hello world.', items2);

        if (items2.length === 1) {
            h.vmCtx.replaceTextNode(items2[0].id, 'こんにちは世界。');
            check('replacing second selection preserves first translation',
                tn.textContent === 'こんにちは世界。 二つ目の文。', tn.textContent);

            h.vmCtx.restoreOriginalText();
            check('restoreOriginalText restores full original text',
                tn.textContent === 'Hello world. Second sentence.', tn.textContent);

            vm.runInContext('hasTranslationCache = true;', h.vmCtx);
            h.vmCtx.restoreCachedTranslations();
            check('restoreCachedTranslations restores both partial translations',
                tn.textContent === 'こんにちは世界。 二つ目の文。', tn.textContent);
        }
    }
}

{
    const h = createDomHarness();
    const p1 = h.document.createElement('p');
    const t1 = new h.FakeText('First paragraph.');
    p1.appendChild(t1);
    const p2 = h.document.createElement('p');
    const t2 = new h.FakeText('Second paragraph.');
    p2.appendChild(t2);
    const p3 = h.document.createElement('p');
    const t3 = new h.FakeText('Third paragraph.');
    p3.appendChild(t3);
    h.body.append(p1, p2, p3);

    // Selection starts at end of t1 (offset = t1.length) and ends at start of t3 (offset = 0)
    h.setSelection([h.makeRange(t1, t1.length, t3, 0)]);
    const items = h.vmCtx.extractSelectionTextNodes(h.vmCtx.getSelection());
    check('boundary offsets exclude empty edge nodes (only middle node extracted)',
        items.length === 1 && items[0].text === 'Second paragraph.', items);
}

{
    const h = createDomHarness();
    const p = h.document.createElement('p');
    const t1 = new h.FakeText('Alpha ');
    const b = h.document.createElement('strong');
    const t2 = new h.FakeText('Beta');
    b.appendChild(t2);
    const t3 = new h.FakeText(' Gamma');
    p.append(t1, b, t3);
    h.body.appendChild(p);

    // Select "pha Beta Gam"
    h.setSelection([h.makeRange(t1, 2, t3, 4)]);
    const items = h.vmCtx.extractSelectionTextNodes(h.vmCtx.getSelection());
    check('cross-node selection slices start, middle, and end nodes accurately',
        items.length === 3 &&
        items[0].text === 'pha' &&
        items[1].text === 'Beta' &&
        items[2].text === 'Gam',
        items);
}

{
    const h = createDomHarness();
    const code = h.document.createElement('code');
    const codeText = new h.FakeText('Translate this comment');
    code.appendChild(codeText);
    const noTrans = h.document.createElement('span', { translate: 'no' });
    const noTransText = new h.FakeText('Explicitly selected text');
    noTrans.appendChild(noTransText);
    h.body.append(code, noTrans);

    const pageItems = h.vmCtx.extractTextNodes();
    check('extractTextNodes still skips CODE and translate="no"', pageItems.length === 0, pageItems);

    h.setSelection([h.makeRange(codeText, 0, noTransText, noTransText.length)]);
    const selItems = h.vmCtx.extractSelectionTextNodes(h.vmCtx.getSelection());
    check('extractSelectionTextNodes includes explicit selection inside CODE and translate="no"',
        selItems.length === 2, selItems);
}

{
    const h = createDomHarness();
    const host = h.document.createElement('div');
    h.body.appendChild(host);
    const sr = host.attachShadow({ mode: 'open' });
    const innerP = h.document.createElement('p');
    const innerText = new h.FakeText('Inside shadow DOM');
    innerP.appendChild(innerText);
    sr.appendChild(innerP);

    const staticRange = {
        startContainer: innerText,
        startOffset: 0,
        endContainer: innerText,
        endOffset: innerText.length,
        collapsed: false
    };
    h.setSelection([], { composedRanges: [staticRange] });

    const items = h.vmCtx.extractSelectionTextNodes(h.vmCtx.getSelection());
    check('Shadow DOM selection via getComposedRanges extracts shadow text',
        items.length === 1 && items[0].text === 'Inside shadow DOM', items);
    if (items.length === 1) {
        h.vmCtx.replaceTextNode(items[0].id, 'シャドウDOM内');
        check('Shadow DOM node can be replaced with translation',
            innerText.textContent === 'シャドウDOM内', innerText.textContent);
    }
}

// ============================================================================
// 2. Selection translation flow, fallback popup, non-retryable errors
// ============================================================================
console.log('2. Selection translation flow & fallback:');
{
    const h = createDomHarness();
    h.setSelection([]);
    const { result } = h.sendRuntimeMessage({
        type: 'TRANSLATE_SELECTION',
        targetLanguage: 'ja',
        sourceLanguage: 'en',
        silentNoSelection: true
    });
    check('no selection with silentNoSelection returns started:false without toast',
        result && result.started === false && result.reason === 'no-selection' && !h.document.getElementById('llm-translator-status'),
        result);
}

{
    const h = createDomHarness();
    h.setSelection([]);
    const { result } = h.sendRuntimeMessage({
        type: 'TRANSLATE_SELECTION',
        targetLanguage: 'ja',
        sourceLanguage: 'en'
    });
    const widget = h.document.getElementById('llm-translator-status');
    const msg = widget ? widget.querySelector('.ltw-message')?.textContent : '';
    check('no selection without silentNoSelection shows No text selected toast',
        result && result.started === false && result.reason === 'no-selection' && msg === 'No text selected',
        { result, msg });
}

{
    const h = createDomHarness({
        sendMessage: async (msg) => {
            if (msg.type === 'TRANSLATE') {
                return { translations: [{ id: msg.texts[0].id, text: 'テキストエリアの翻訳' }] };
            }
            return {};
        }
    });
    const ta = h.document.createElement('textarea');
    ta.value = 'Hello from textarea';
    ta.selectionStart = 0;
    ta.selectionEnd = ta.value.length;
    h.body.appendChild(ta);
    h.document.activeElement = ta;
    h.setSelection([]);

    const { result } = h.sendRuntimeMessage({
        type: 'TRANSLATE_SELECTION',
        targetLanguage: 'ja',
        sourceLanguage: 'en'
    });
    await tick(30);

    const popup = h.document.getElementById('llm-translator-selection-popup');
    const translated = popup ? popup.textContent : '';
    check('textarea selection triggers fallback translation and renders result popup',
        result && result.started === true && popup && popup.getAttribute('translate') === 'no' && translated.includes('テキストエリアの翻訳'),
        { result, hasPopup: !!popup, translated });
}

{
    const h = createDomHarness({
        sendMessage: async (msg) => {
            if (msg.type === 'TRANSLATE') {
                return { translations: [{ id: msg.texts[0].id, text: '選択フォールバック訳' }] };
            }
            return {};
        }
    });
    h.setSelection([]);
    const { result } = h.sendRuntimeMessage({
        type: 'TRANSLATE_SELECTION',
        targetLanguage: 'ja',
        sourceLanguage: 'en',
        fallbackText: 'Fallback selection text'
    });
    await tick(30);
    const popup = h.document.getElementById('llm-translator-selection-popup');
    check('fallbackText renders selection translation popup when DOM selection is absent',
        result && result.started === true && popup && popup.textContent.includes('選択フォールバック訳'),
        { result, text: popup && popup.textContent });
}

{
    let translateCalls = 0;
    const h = createDomHarness({
        sendMessage: async (msg) => {
            if (msg.type === 'TRANSLATE') {
                translateCalls++;
                return { error: 'No model selected' };
            }
            return {};
        }
    });
    const p = h.document.createElement('p');
    const tn = new h.FakeText('Fail fast test');
    p.appendChild(tn);
    h.body.appendChild(p);
    h.setSelection([h.makeRange(tn, 0, tn, tn.length)]);

    h.sendRuntimeMessage({
        type: 'TRANSLATE_SELECTION',
        targetLanguage: 'ja',
        sourceLanguage: 'en'
    });
    await tick(50);

    const widget = h.document.getElementById('llm-translator-status');
    const isErr = widget && widget.classList.contains('ltw-error');
    const msg = widget ? widget.querySelector('.ltw-message')?.textContent : '';
    check('non-retryable error skips retries and shows red error pill',
        translateCalls === 1 && isErr && msg.includes('No model selected'),
        { translateCalls, isErr, msg });
}

// ============================================================================
// 3. Floating translate button & startup settings sync
// ============================================================================
console.log('3. Floating button & startup settings:');
{
    const h = createDomHarness({ htmlLang: 'ja', innerWidth: 300 });
    await tick(10);
    // Ensure targetLanguage is 'ja' and floatingButton is enabled
    vm.runInContext('currentTargetLanguage = "ja"; floatingButtonEnabled = true;', h.vmCtx);

    const pEn = h.document.createElement('p');
    const tEn = new h.FakeText('Hello world from English');
    pEn.appendChild(tEn);
    const pJa = h.document.createElement('p');
    const tJa = new h.FakeText('これは日本語の文章です');
    pJa.appendChild(tJa);
    h.body.append(pEn, pJa);

    h.setSelection([h.makeRange(tEn, 0, tEn, tEn.length)]);
    h.vmCtx.tryShowFloatingBtn();
    const btn = h.document.getElementById('llm-translator-float-btn');
    check('floating button appears for English text on lang="ja" page targeting ja',
        btn && btn.style.display === 'flex', btn && btn.style.display);

    h.vmCtx.hideFloatingBtn();
    // Immediately re-show before 80ms timer expires
    h.vmCtx.showFloatingBtn(h.vmCtx.getSelection());
    await tick(110);
    check('hideFloatingBtn timer is cancelled when showFloatingBtn runs immediately',
        btn && btn.style.display === 'flex', btn && btn.style.display);

    // Clamping near right viewport edge
    pEn._rect = { top: 20, bottom: 40, left: 250, right: 295, width: 45, height: 20 };
    if (btn) h.vmCtx.showFloatingBtn(h.vmCtx.getSelection());
    const leftPx = btn ? parseFloat(btn.style.left) : NaN;
    check('floating button left is clamped within viewport width',
        Number.isFinite(leftPx) && leftPx <= 300 - 36, btn && btn.style.left);

    // Japanese selection on lang="ja" page targeting ja is suppressed
    h.vmCtx.hideFloatingBtn();
    await tick(100);
    h.setSelection([h.makeRange(tJa, 0, tJa, tJa.length)]);
    h.vmCtx.tryShowFloatingBtn();
    check('floating button is suppressed for Japanese text on lang="ja" page targeting ja',
        btn && btn.style.display === 'none', btn && btn.style.display);
}

{
    const h = createDomHarness({
        sendMessage: async (msg) => {
            if (msg.type === 'GET_SETTINGS') {
                return {
                    settings: {
                        targetLanguage: 'ja',
                        sourceLanguage: 'fr',
                        showGlow: true,
                        maxConcurrentRequests: 6,
                        floatingButton: true
                    }
                };
            }
            return {};
        }
    });
    await tick(20);
    const synced = vm.runInContext('({ src: currentSourceLanguage, glow: showGlow, conc: maxConcurrentRequests })', h.vmCtx);
    check('startup.js syncs sourceLanguage, showGlow, and maxConcurrentRequests',
        synced.src === 'fr' && synced.glow === true && synced.conc === 6,
        synced);

    for (const listener of h.storageListeners) {
        listener({
            settings: {
                newValue: {
                    targetLanguage: 'en',
                    sourceLanguage: 'de',
                    showGlow: false,
                    maxConcurrentRequests: 2,
                    floatingButton: false
                }
            }
        }, 'local');
    }
    const afterChange = vm.runInContext('({ tgt: currentTargetLanguage, src: currentSourceLanguage, glow: showGlow, conc: maxConcurrentRequests, fb: floatingButtonEnabled })', h.vmCtx);
    check('storage.onChanged updates sourceLanguage, showGlow, and maxConcurrentRequests',
        afterChange.tgt === 'en' && afterChange.src === 'de' && afterChange.glow === false && afterChange.conc === 2 && afterChange.fb === false,
        afterChange);
}

// ============================================================================
// 4. Background: frameId, iframe search, retry, updateContentScripts, partials
// ============================================================================
console.log('4. Background routing & injection:');
function bootBg({ sendMessageImpl, executeScriptImpl, registerImpl, updateImpl, unregisterImpl } = {}) {
    const calls = [];
    const execCalls = [];
    const regCalls = [];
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
            create: () => {},
            removeAll: (cb) => { if (cb) cb(); }
        },
        tabs: {
            query: async () => [{ id: 7, url: 'https://example.com/a' }],
            sendMessage: async (tabId, message, options) => {
                calls.push({ tabId, message, options });
                if (sendMessageImpl) return sendMessageImpl(tabId, message, options, calls.length);
                return { started: true };
            }
        },
        scripting: {
            executeScript: async (arg) => {
                execCalls.push(arg);
                if (executeScriptImpl) return executeScriptImpl(arg);
                if (arg.files) return [{}];
                return [{ result: 'en' }];
            },
            registerContentScripts: async (defs) => {
                regCalls.push({ op: 'register', defs });
                if (registerImpl) return registerImpl(defs);
            },
            updateContentScripts: updateImpl === null ? undefined : async (defs) => {
                regCalls.push({ op: 'update', defs });
                if (updateImpl) return updateImpl(defs);
            },
            unregisterContentScripts: async (arg) => {
                regCalls.push({ op: 'unregister', arg });
                if (unregisterImpl) return unregisterImpl(arg);
            },
            getRegisteredContentScripts: async () => []
        },
        storage: {
            local: {
                get: async () => ({ settings: { targetLanguage: 'ja', sourceLanguage: 'auto', floatingButton: true } }),
                set: async () => {}
            },
            onChanged: on('changed')
        },
        commands: { onCommand: on('command'), getAll: async () => [] }
    };

    const ctx = vm.createContext({
        browserAPI,
        chrome: browserAPI,
        browser: browserAPI,
        console: { log() {}, error() {}, warn() {}, info() {} },
        setTimeout,
        clearTimeout,
        Promise,
        URL,
        navigator: { language: 'en' },
        Intl
    });
    for (const file of backgroundFiles()) {
        vm.runInContext(read(file), ctx, { filename: file });
    }
    return { ctx, calls, execCalls, regCalls, listeners };
}

{
    let sendCount = 0;
    const bg = bootBg({
        sendMessageImpl: async (tabId, msg, opts) => {
            sendCount++;
            if (sendCount === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
            return { started: true };
        }
    });
    await tick(10);
    await bg.listeners.menu[0](
        { menuItemId: 'translate-selection', frameId: 5, selectionText: 'Hello iframe' },
        { id: 7, url: 'https://example.com/' }
    );
    const injectCall = bg.execCalls.find(c => c.files);
    const msgCall = bg.calls[bg.calls.length - 1];
    check('context menu passes frameId=5 for injection and message + fallbackText',
        injectCall && JSON.stringify(injectCall.target) === JSON.stringify({ tabId: 7, frameIds: [5] }) &&
        msgCall && msgCall.options && msgCall.options.frameId === 5 &&
        msgCall.message.fallbackText === 'Hello iframe',
        { injectCall, msgCall });
}

{
    const bg = bootBg({
        sendMessageImpl: async (tabId, msg, opts) => {
            if (!opts && msg.type === 'TRANSLATE_SELECTION') return { started: false, reason: 'no-selection' };
            return { started: true };
        },
        executeScriptImpl: async (arg) => {
            if (arg.target && arg.target.allFrames) {
                return [
                    { frameId: 0, result: false },
                    { frameId: 3, result: true }
                ];
            }
            if (arg.files) return [{}];
            return [{ result: 'en' }];
        }
    });
    await tick(10);
    await bg.listeners.command[0]('translate-selection', { id: 7, url: 'https://example.com/' });
    const subCall = bg.calls.find(c => c.options && c.options.frameId === 3 && c.message.type === 'TRANSLATE_SELECTION');
    check('Alt+S falls back to subframe with selection when top frame has none',
        !!subCall, bg.calls);
}

{
    const bg = bootBg({
        sendMessageImpl: async (tabId, msg) => {
            if (msg.type === 'TRANSLATE_SELECTION') return { started: false, reason: 'no-selection' };
            return { ok: true };
        },
        executeScriptImpl: async (arg) => {
            if (arg.target && arg.target.allFrames) return [{ frameId: 0, result: false }];
            if (arg.files) return [{}];
            return [{ result: 'en' }];
        }
    });
    await tick(10);
    await bg.listeners.command[0]('translate-selection', { id: 7, url: 'https://example.com/' });
    const toastCall = bg.calls.find(c => c.message.type === 'SHOW_TOAST');
    check('Alt+S sends SHOW_TOAST when no frame has selection',
        toastCall && toastCall.message.message === 'No text selected' && toastCall.message.isError === true,
        bg.calls);
}

{
    let sendTry = 0;
    const bg = bootBg({
        sendMessageImpl: async () => {
            sendTry++;
            if (sendTry <= 2) throw new Error('Could not establish connection. Receiving end does not exist.');
            return { started: true };
        }
    });
    await tick(10);
    const res = await bg.ctx.LctBgContent.sendToContent(7, { type: 'PING' });
    check('sendToContent retries transient Receiving end errors after injection',
        res && res.started === true && sendTry === 3, { res, sendTry });
}

{
    const bg = bootBg({
        registerImpl: async () => { throw new Error('Duplicate script ID'); }
    });
    await tick(10);
    await bg.ctx.LctBgContent.syncContentScriptRegistration();
    const updated = bg.regCalls.some(c => c.op === 'update');
    check('syncContentScriptRegistration updates existing script on duplicate error',
        updated, bg.regCalls);
}

{
    const bg = bootBg();
    await tick(10);
    const reporter = bg.ctx.LctBgCore.makePartialReporter({ tab: { id: 7 }, frameId: 5 });
    reporter({ id: 1, text: 'ok' });
    const sent = bg.calls[bg.calls.length - 1];
    check('makePartialReporter forwards sender.frameId to tabs.sendMessage',
        sent && sent.options && sent.options.frameId === 5, sent);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
