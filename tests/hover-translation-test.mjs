// Unit tests for hover paragraph translation (content/hover.js +
// background/content-injection.js needsContentScript wiring).
// Run: node tests/hover-translation-test.mjs
import vm from 'node:vm';
import { contentFiles, read, readBackgroundSources } from './background-source.mjs';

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

function createHoverHarness({ htmlLang = 'en', sendMessage, initialSettings } = {}) {
    class FakeNode {
        constructor(nodeType) {
            this.nodeType = nodeType;
            this.parentNode = null;
            this.childNodes = [];
        }
        get parentElement() {
            return (this.parentNode && this.parentNode.nodeType === 1) ? this.parentNode : null;
        }
        get isConnected() {
            let cur = this;
            while (cur.parentNode) cur = cur.parentNode;
            return cur === docElement;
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
        get nodeValue() { return this._text; }
        set nodeValue(v) { this._text = String(v); }
        get textContent() { return this._text; }
        set textContent(v) { this._text = String(v); }
    }

    class FakeClassList {
        constructor() { this.set = new Set(); }
        add(...names) { names.forEach(n => this.set.add(n)); }
        remove(...names) { names.forEach(n => this.set.delete(n)); }
        contains(name) { return this.set.has(name); }
    }

    class FakeElement extends FakeNode {
        constructor(tagName, attrs = {}) {
            super(1);
            this.tagName = tagName.toUpperCase();
            this.attrs = { ...attrs };
            this.id = attrs.id || '';
            this.classList = new FakeClassList();
            this.dataset = {};
            this.isContentEditable = false;
            this._textContentOverride = null;
        }
        get children() {
            return this.childNodes.filter(c => c.nodeType === 1);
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
        closest(selector) {
            let cur = this;
            while (cur && cur.nodeType === 1) {
                if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) return cur;
                if (selector.startsWith('#') && cur.id === selector.slice(1)) return cur;
                if (cur.tagName.toLowerCase() === selector.toLowerCase()) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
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
        get textContent() {
            if (this.childNodes.length === 0 && this._textContentOverride !== null) return this._textContentOverride;
            return this.childNodes.map(c => c.textContent).join('');
        }
        set textContent(v) {
            this._textContentOverride = String(v);
            this.childNodes = [new FakeText(String(v))];
            this.childNodes[0].parentNode = this;
        }
    }

    const docElement = new FakeElement('html', { lang: htmlLang });
    docElement.lang = htmlLang;
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    docElement.append(head, body);

    const docListeners = new Map();
    const winListeners = new Map();
    let hitElement = null;
    const toasts = [];

    const document = {
        documentElement: docElement,
        head,
        body,
        activeElement: body,
        createElement: (tag, attrs) => new FakeElement(tag, attrs),
        createTextNode: (t) => new FakeText(t),
        elementFromPoint: () => hitElement,
        getElementById(id) {
            const walk = (n) => {
                if (n.nodeType === 1 && n.id === id) return n;
                for (const c of n.childNodes) {
                    const hit = walk(c);
                    if (hit) return hit;
                }
                return null;
            };
            return walk(docElement);
        },
        querySelectorAll: (sel) => docElement.querySelectorAll(sel),
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
        },
        dispatchEvent(ev) {
            for (const fn of (docListeners.get(ev.type) || [])) fn(ev);
        }
    };

    const sentMessages = [];
    const storageListeners = [];
    const settings = Object.assign({
        targetLanguage: 'ja',
        sourceLanguage: 'auto',
        hoverTranslateEnabled: true,
        hoverTranslateKey: 'Control'
    }, initialSettings || {});

    const browserAPI = {
        runtime: {
            onMessage: { addListener: () => {} },
            sendMessage: async (msg) => {
                sentMessages.push(msg);
                if (sendMessage) return sendMessage(msg);
                if (msg.type === 'GET_SETTINGS') return { settings };
                if (msg.type === 'TRANSLATE') {
                    return {
                        translations: msg.texts.map(t => ({ id: t.id, text: '訳: ' + t.text }))
                    };
                }
                return {};
            }
        },
        storage: {
            onChanged: { addListener: fn => storageListeners.push(fn) }
        }
    };

    const ctx = {
        window: null,
        document,
        location: { hostname: 'example.com' },
        navigator: { language: 'ja' },
        browserAPI,
        chrome: browserAPI,
        browser: browserAPI,
        console: { log() {}, warn() {}, error() {}, info() {} },
        Date,
        setTimeout,
        clearTimeout,
        showToast: (msg, type) => toasts.push({ msg, type }),
        getPageLanguage: () => htmlLang,
        debugLog: () => {}
    };
    ctx.window = ctx;
    ctx.window.top = ctx;
    ctx.window.self = ctx;
    ctx.window.addEventListener = (type, fn) => {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
    };
    ctx.window.dispatchEvent = (ev) => {
        for (const fn of (winListeners.get(ev.type) || [])) fn(ev);
    };
    ctx.globalThis = ctx;

    const vmCtx = vm.createContext(ctx);
    for (const file of ['translate-client.js', 'content/core.js', 'content/text-extract.js', 'content/hover.js']) {
        vm.runInContext(read(file), vmCtx, { filename: file });
    }
    vm.runInContext(
        `hoverTranslateEnabled = ${JSON.stringify(settings.hoverTranslateEnabled)};` +
        `hoverTranslateKey = ${JSON.stringify(settings.hoverTranslateKey)};` +
        `currentTargetLanguage = ${JSON.stringify(settings.targetLanguage)};` +
        `currentSourceLanguage = ${JSON.stringify(settings.sourceLanguage)};`,
        vmCtx
    );

    return {
        vmCtx,
        document,
        body,
        FakeElement,
        FakeText,
        setHitElement: (el) => { hitElement = el; },
        sentMessages,
        toasts,
        dispatchDoc: (ev) => document.dispatchEvent(ev),
        dispatchWin: (ev) => ctx.window.dispatchEvent(ev)
    };
}

// ============================================================================
// 1. Block detection & skipped elements
// ============================================================================
console.log('1. Block detection & skipped elements:');
{
    const h = createHoverHarness();
    const p = h.document.createElement('p');
    const em = h.document.createElement('em');
    em.append('important');
    p.append('This is an ', em, ' paragraph.');
    h.body.appendChild(p);

    check('findHoverBlock resolves enclosing <p> from inline child',
        h.vmCtx.LctHoverTranslate.findHoverBlock(em) === p);
    check('extractHoverText merges inline children and normalizes spaces',
        h.vmCtx.LctHoverTranslate.extractHoverText(p) === 'This is an important paragraph.');

    const pre = h.document.createElement('pre');
    const code = h.document.createElement('code');
    code.append('const x = 42;');
    pre.appendChild(code);
    h.body.appendChild(pre);
    check('findHoverBlock skips <code>/<pre>',
        h.vmCtx.LctHoverTranslate.findHoverBlock(code) === null);

    const noTrans = h.document.createElement('p', { translate: 'no' });
    noTrans.append('Do not translate');
    h.body.appendChild(noTrans);
    check('findHoverBlock skips translate="no" elements',
        h.vmCtx.LctHoverTranslate.findHoverBlock(noTrans) === null);

    const outerDiv = h.document.createElement('div');
    const innerP = h.document.createElement('p');
    innerP.append('Inner paragraph text');
    outerDiv.appendChild(innerP);
    h.body.appendChild(outerDiv);
    check('findHoverBlock does not select wrapper <div> with nested block text',
        h.vmCtx.LctHoverTranslate.findHoverBlock(outerDiv) === null);

    const leafDiv = h.document.createElement('div');
    leafDiv.append('Standalone card text');
    h.body.appendChild(leafDiv);
    check('findHoverBlock falls back to leaf <div> when no semantic block wraps it',
        h.vmCtx.LctHoverTranslate.findHoverBlock(leafDiv) === leafDiv);
}

// ============================================================================
// 2. Toggle translate on / off & error handling
// ============================================================================
console.log('2. Toggle translate on/off & error handling:');
{
    const h = createHoverHarness();
    const p = h.document.createElement('p');
    p.append('Hello hover translation.');
    h.body.appendChild(p);
    h.setHitElement(p);

    const res1 = await h.vmCtx.LctHoverTranslate.triggerHoverTranslateAt(100, 100);
    const box = p.querySelectorAll('.lct-hover-translation')[0];
    check('first trigger inserts .lct-hover-translation with translated text',
        res1.ok === true && box && box.textContent === '訳: Hello hover translation.' && !box.classList.contains('lct-hover-loading'),
        { res1, text: box && box.textContent });
    check('hover style sheet is injected once',
        !!h.document.getElementById('lct-hover-style'));
    check('extractHoverText ignores inserted .lct-hover-translation',
        h.vmCtx.LctHoverTranslate.extractHoverText(p) === 'Hello hover translation.');

    // Second trigger on the paragraph toggles it off without translating again
    const callsBefore = h.sentMessages.length;
    const res2 = await h.vmCtx.LctHoverTranslate.triggerHoverTranslateAt(100, 100);
    check('second trigger on paragraph removes translation without new API call',
        res2.ok === true && res2.toggledOff === true && p.querySelectorAll('.lct-hover-translation').length === 0 && h.sentMessages.length === callsBefore,
        { res2, count: p.querySelectorAll('.lct-hover-translation').length });

    // Tapping directly on the inserted translation box also removes it
    await h.vmCtx.LctHoverTranslate.triggerHoverTranslateAt(100, 100);
    const box2 = p.querySelectorAll('.lct-hover-translation')[0];
    h.setHitElement(box2);
    const res3 = await h.vmCtx.LctHoverTranslate.triggerHoverTranslateAt(100, 100);
    check('trigger directly on translation node toggles it off',
        res3.ok === true && res3.toggledOff === true && p.querySelectorAll('.lct-hover-translation').length === 0,
        res3);
}

{
    const h = createHoverHarness({
        sendMessage: async (msg) => {
            if (msg.type === 'TRANSLATE') return { error: 'Backend offline' };
            return {};
        }
    });
    const p = h.document.createElement('p');
    p.append('Will fail');
    h.body.appendChild(p);
    h.setHitElement(p);

    const res = await h.vmCtx.LctHoverTranslate.triggerHoverTranslateAt(10, 10);
    check('error removes loading placeholder, clears busy flag, and shows error toast',
        res.ok === false &&
        p.querySelectorAll('.lct-hover-translation').length === 0 &&
        !p.dataset.lctHoverBusy &&
        h.toasts.some(t => t.type === 'error' && t.msg.includes('Backend offline')),
        { res, toasts: h.toasts });
}

// ============================================================================
// 3. Solo modifier tap vs dirty shortcut combos (Ctrl+C, Ctrl+Click, Shift in input)
// ============================================================================
console.log('3. Solo modifier tap & combo guards:');
{
    const h = createHoverHarness();
    const p = h.document.createElement('p');
    p.append('Shortcut guard paragraph.');
    h.body.appendChild(p);
    h.setHitElement(p);

    // Move pointer first
    h.dispatchDoc({ type: 'mousemove', clientX: 50, clientY: 60 });

    // Ctrl+C must NOT trigger
    h.dispatchDoc({ type: 'keydown', key: 'Control', repeat: false, altKey: false, shiftKey: false, metaKey: false });
    h.dispatchDoc({ type: 'keydown', key: 'c', ctrlKey: true });
    h.dispatchDoc({ type: 'keyup', key: 'Control' });
    await tick(20);
    check('Ctrl+C does not trigger hover translation',
        p.querySelectorAll('.lct-hover-translation').length === 0);

    // Ctrl+Click (mousedown) must NOT trigger
    h.dispatchDoc({ type: 'keydown', key: 'Control', repeat: false, altKey: false, shiftKey: false, metaKey: false });
    h.dispatchDoc({ type: 'mousedown' });
    h.dispatchDoc({ type: 'keyup', key: 'Control' });
    await tick(20);
    check('Ctrl+Click does not trigger hover translation',
        p.querySelectorAll('.lct-hover-translation').length === 0);

    // Ctrl+Wheel must NOT trigger
    h.dispatchDoc({ type: 'keydown', key: 'Control', repeat: false, altKey: false, shiftKey: false, metaKey: false });
    h.dispatchDoc({ type: 'wheel' });
    h.dispatchDoc({ type: 'keyup', key: 'Control' });
    await tick(20);
    check('Ctrl+Wheel does not trigger hover translation',
        p.querySelectorAll('.lct-hover-translation').length === 0);

    // Window blur while holding Ctrl cancels trigger
    h.dispatchDoc({ type: 'keydown', key: 'Control', repeat: false, altKey: false, shiftKey: false, metaKey: false });
    h.dispatchWin({ type: 'blur' });
    h.dispatchDoc({ type: 'keyup', key: 'Control' });
    await tick(20);
    check('Window blur cancels pending modifier tap',
        p.querySelectorAll('.lct-hover-translation').length === 0);

    // Clean solo Ctrl tap triggers translation
    h.dispatchDoc({ type: 'keydown', key: 'Control', repeat: false, altKey: false, shiftKey: false, metaKey: false });
    h.dispatchDoc({ type: 'keyup', key: 'Control' });
    await tick(20);
    check('Clean solo Ctrl tap inserts hover translation',
        p.querySelectorAll('.lct-hover-translation').length === 1 &&
        p.querySelectorAll('.lct-hover-translation')[0].textContent === '訳: Shortcut guard paragraph.');
}

{
    const h = createHoverHarness({ initialSettings: { hoverTranslateEnabled: true, hoverTranslateKey: 'Shift' } });
    const p = h.document.createElement('p');
    p.append('Shift guard paragraph.');
    const input = h.document.createElement('input');
    h.body.append(p, input);
    h.setHitElement(p);
    h.document.activeElement = input;

    h.dispatchDoc({ type: 'mousemove', clientX: 50, clientY: 60 });
    h.dispatchDoc({ type: 'keydown', key: 'Shift', repeat: false, ctrlKey: false, altKey: false, metaKey: false });
    h.dispatchDoc({ type: 'keyup', key: 'Shift' });
    await tick(20);
    check('Shift tap is suppressed while focus is inside an editable <input>',
        p.querySelectorAll('.lct-hover-translation').length === 0);
}

// ============================================================================
// 4. Background needsContentScript wiring
// ============================================================================
console.log('4. Background content-injection wiring:');
{
    const background = readBackgroundSources();
    const needsMatch = background.match(
        /const CONTENT_SCRIPT_FEATURE_KEYS = \[[\s\S]*?\n\];\n\nfunction needsContentScript\(settings\) \{[\s\S]*?\n\}/
    );
    check('background exposes needsContentScript', !!needsMatch);
    if (needsMatch) {
        const needsContentScript = vm.runInContext(needsMatch[0] + '\nneedsContentScript;', vm.createContext({}));
        check('needsContentScript returns true when only hoverTranslateEnabled is true',
            needsContentScript({
                floatingButton: false,
                hoverTranslateEnabled: true,
                autoTranslatePages: false,
                composeTranslationEnabled: false,
                imageTranslationEnabled: false
            }) === true);
    }
    check('CONTENT_SCRIPTS includes content/hover.js',
        contentFiles().includes('content/hover.js'));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
