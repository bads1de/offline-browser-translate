// Mail banner session: banner gating, in-place translation, restore.
//
// The session is exercised in a VM with a small fake DOM (no jsdom in this
// repo). The fake implements just enough (elements, text nodes, TreeWalker,
// MutationObserver, closed shadow roots) for session.js + gmail.js +
// lang-detect.js + translate-client.js to run against a scripted background.
//
// Run: node tests/mail-session-test.mjs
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

// ---------------------------------------------------------------------------
// Minimal fake DOM
// ---------------------------------------------------------------------------

class FakeText {
    constructor(text) {
        this.nodeType = 3;
        this._text = String(text);
        this.parentElement = null;
        this.parentNode = null;
    }
    get textContent() { return this._text; }
    set textContent(value) { this._text = String(value); }
}

class FakeElement {
    constructor(tagName) {
        this.nodeType = 1;
        this.tagName = String(tagName).toUpperCase();
        this.children = [];
        this.parentElement = null;
        this.parentNode = null;
        this.attributes = {};
        this.style = {};
        this.isContentEditable = false;
        this.className = '';
        this._listeners = {};
        this._shadow = null;
        this.hidden = false;
        this.type = '';
        this.title = '';
        this.disabled = false;
    }
    get isConnected() {
        let node = this;
        while (node) {
            if (node._isDocumentRoot) return true;
            node = node.parentNode || node.parentElement;
        }
        return false;
    }
    appendChild(child) {
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        return child;
    }
    append(...children) { for (const child of children) this.appendChild(child); }
    insertBefore(child, ref) {
        const idx = this.children.indexOf(ref);
        child.parentNode = this;
        child.parentElement = this;
        if (idx === -1) this.children.push(child);
        else this.children.splice(idx, 0, child);
        return child;
    }
    remove() {
        const parent = this.parentNode;
        if (parent) {
            const idx = parent.children.indexOf(this);
            if (idx !== -1) parent.children.splice(idx, 1);
        }
        this.parentNode = null;
        this.parentElement = null;
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    removeEventListener() {}
    click() { for (const fn of this._listeners.click || []) fn({}); }
    attachShadow() {
        this._shadow = new FakeShadowRoot(this);
        return this._shadow;
    }
    get shadowRoot() { return this._shadow; }
    closest(selector) {
        let node = this;
        const parts = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
        while (node) {
            if (node.nodeType === 1 && parts.some((part) => node.matches(part))) return node;
            node = node.parentElement;
        }
        return null;
    }
    matches(selector) {
        // Very small selector subset: tag, .class, [attr="v"], tag.class,
        // descendant combinators for the finder selectors we use.
        const parts = String(selector).trim().split(/\s+/);
        return matchChain(this, parts);
    }
    querySelectorAll(selector) {
        const out = [];
        const walk = (el) => {
            for (const child of el.children) {
                if (child.nodeType !== 1) continue;
                if (child.matches(selector)) out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    get innerText() { return collectText(this).trim(); }
    get textContent() { return this.children.map(textOf).join(''); }
    set textContent(value) {
        this.children = [];
        if (value) this.appendChild(new FakeText(value));
    }
}

class FakeShadowRoot {
    constructor(host) {
        this.host = host;
        this.children = [];
        this.parentNode = host;
        this.parentElement = host;
    }
    appendChild(child) {
        child.parentNode = this;
        child.parentElement = this.host;
        this.children.push(child);
        return child;
    }
    append(...children) { for (const child of children) this.appendChild(child); }
    querySelectorAll() { return []; }
}

function textOf(node) {
    if (node.nodeType === 3) return node.textContent;
    return (node.children || []).map(textOf).join('');
}
function collectText(el) { return textOf(el); }

function matchSimple(el, simple) {
    if (!el || el.nodeType !== 1) return false;
    const attrMatch = simple.match(/\[([^\]=~|^$*\s]+)(?:\s*=\s*"?([^"\]]*)"?)?\]/);
    if (attrMatch) {
        const [, name, value] = attrMatch;
        const actual = name === 'class' ? el.className : el.getAttribute(name);
        if (actual === null) return false;
        if (value !== undefined && actual !== value) return false;
        simple = simple.replace(attrMatch[0], '') || '*';
    }
    const classMatch = simple.match(/\.([A-Za-z0-9_-]+)/);
    if (classMatch) {
        if (!String(el.className || '').split(/\s+/).includes(classMatch[1])) return false;
        simple = simple.replace(classMatch[0], '') || '*';
    }
    if (simple && simple !== '*') {
        return el.tagName === simple.toUpperCase();
    }
    return true;
}

function matchChain(el, parts) {
    if (!matchSimple(el, parts[parts.length - 1])) return false;
    let ancestor = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
        let found = null;
        while (ancestor) {
            if (matchSimple(ancestor, parts[i])) { found = ancestor; break; }
            ancestor = ancestor.parentElement;
        }
        if (!found) return false;
        ancestor = found.parentElement;
    }
    return true;
}

class FakeTreeWalker {
    constructor(root, filter) {
        this.nodes = [];
        const walk = (node) => {
            if (node.nodeType === 3) {
                const verdict = filter.acceptNode(node);
                if (verdict === 2) this.nodes.push(node); // FILTER_ACCEPT
                return;
            }
            for (const child of node.children || []) walk(child);
        };
        walk(root);
        this.index = 0;
    }
    nextNode() { return this.nodes[this.index++] || null; }
}

class FakeMutationObserver {
    constructor(callback) { this.callback = callback; FakeMutationObserver.instances.push(this); }
    observe() {}
    disconnect() {}
}
FakeMutationObserver.instances = [];

class FakeStorage {
    constructor() { this.listeners = []; }
    addListener(fn) { this.listeners.push(fn); }
    fire(changes, area = 'local') { for (const fn of this.listeners) fn(changes, area); }
}

const FILTER_REJECT = 3;
const FILTER_ACCEPT = 2;
const SHOW_TEXT = 4;

function createHarness({ hostname = 'mail.google.com' } = {}) {
    const html = new FakeElement('html');
    html._isDocumentRoot = true;
    const body = new FakeElement('body');
    const mainEl = new FakeElement('div');
    mainEl.setAttribute('role', 'main');
    html.appendChild(body);
    body.appendChild(mainEl);

    const document = {
        documentElement: html,
        body,
        defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
        },
        createElement: (tag) => new FakeElement(tag),
        createTreeWalker: (root, _mask, filter) => new FakeTreeWalker(root, filter),
        querySelectorAll: (selector) => html.querySelectorAll(selector),
        querySelector: (selector) => html.querySelector(selector)
    };

    const sent = [];
    const runtime = {
        sendMessage: async (message) => {
            sent.push(message);
            if (message.type === 'GET_SETTINGS') {
                return { settings: { mailBannerEnabled: true, targetLanguage: 'en' } };
            }
            if (message.type === 'TRANSLATE') {
                return {
                    translations: (message.texts || []).map((item) => ({
                        id: item.id,
                        text: `[${item.text}]`
                    }))
                };
            }
            return {};
        },
        onMessage: { addListener: () => {} }
    };
    const storage = new FakeStorage();
    storage.onChanged = storage;

    const context = {
        console,
        document,
        navigator: { language: 'en-US' },
        location: { hostname, href: `https://${hostname}/mail/u/0/` },
        NodeFilter: { SHOW_TEXT, FILTER_ACCEPT, FILTER_REJECT },
        MutationObserver: FakeMutationObserver,
        setTimeout, clearTimeout,
        browser: { runtime, storage, onChanged: storage },
        chrome: { runtime, storage, onChanged: storage }
    };
    context.window = context;
    context.globalThis = context;
    context.self = context;

    const vmCtx = vm.createContext(context);
    for (const rel of ['translate-client.js', 'mail/lang-detect.js', 'mail/body-finder.js', 'mail/gmail.js', 'mail/outlook.js', 'mail/session.js']) {
        vm.runInContext(read(rel), vmCtx);
    }

    // GET_SETTINGS resolves on a microtask; flush before assertions.
    const flush = async () => { await new Promise((r) => setTimeout(r, 0)); };

    function addGmailBody(text) {
        const bodyEl = new FakeElement('div');
        bodyEl.className = 'a3s';
        const p = new FakeElement('p');
        p.appendChild(new FakeText(text));
        bodyEl.appendChild(p);
        mainEl.appendChild(bodyEl);
        return bodyEl;
    }

    function addOutlookBody(text) {
        const bodyEl = new FakeElement('div');
        bodyEl.setAttribute('data-testid', 'message-body');
        const p = new FakeElement('p');
        p.appendChild(new FakeText(text));
        bodyEl.appendChild(p);
        mainEl.appendChild(bodyEl);
        return bodyEl;
    }

    function getBannerHost() {
        return html.querySelector('.lct-mail-banner-host');
    }

    return {
        context, vmCtx, document, body, mainEl, sent, storage, flush,
        addGmailBody, addOutlookBody, getBannerHost
    };
}

const EN_BODY = 'Hello team, please find the quarterly report attached. '
    + 'We will review the numbers together when you have had a chance to look them over.';

const JA_BODY = 'こんにちは、ご連絡ありがとうございます。明日の会議の資料をお送りいたしますので、ご確認をお願いいたします。本メールへのご返信はこのスレッドにお願いいたします。よろしくお願い申し上げます。';

// ---------------------------------------------------------------------------
// Banner gating
// ---------------------------------------------------------------------------

{
    const h = createHarness();
    await h.flush();
    const session = h.context.LctMailSession;
    check('session module is exported', !!session && typeof session.scan === 'function');

    const bodyEl = h.addGmailBody(EN_BODY);
    session.scan();
    const host = h.getBannerHost();
    check('no banner when body language equals the target', host === null);
}

{
    const h = createHarness();
    await h.flush();
    const session = h.context.LctMailSession;
    h.addGmailBody(JA_BODY);
    session.scan();
    check('banner appears for a ja body with en target', !!h.getBannerHost());
}

{
    const h = createHarness();
    await h.flush();
    const session = h.context.LctMailSession;
    h.addGmailBody('XJ-4021 QPRT-8842 ZXQ-1190 VWK-5520 '.repeat(4));
    session.scan();
    check('no banner for undetectable text', h.getBannerHost() === null);
}

// ---------------------------------------------------------------------------
// Outlook reading pane: host selection and banner gating
// ---------------------------------------------------------------------------

{
    const h = createHarness({ hostname: 'outlook.live.com' });
    await h.flush();
    const session = h.context.LctMailSession;
    h.addOutlookBody(JA_BODY);
    session.scan();
    check('Outlook reading pane body gets a banner on outlook.live.com', !!h.getBannerHost());
}

{
    const h = createHarness({ hostname: 'outlook.office.com' });
    await h.flush();
    const session = h.context.LctMailSession;
    h.addOutlookBody(EN_BODY);
    session.scan();
    check('Outlook body equal to target language gets no banner', h.getBannerHost() === null);
}

// ---------------------------------------------------------------------------
// Gmail inbox list isolation & nested-body deduplication
// ---------------------------------------------------------------------------

{
    const h = createHarness();
    await h.flush();
    const session = h.context.LctMailSession;

    // Simulate Gmail inbox list rows inside [role="main"] (no opened div.a3s).
    const grid = h.document.createElement('table');
    grid.setAttribute('role', 'grid');
    const row = h.document.createElement('tr');
    row.className = 'zA';
    row.setAttribute('role', 'row');
    const cell = h.document.createElement('td');
    cell.setAttribute('role', 'gridcell');
    const outer = h.document.createElement('div');
    const inner = h.document.createElement('div');
    inner.setAttribute('dir', 'auto');
    const snippet = h.document.createElement('div');
    snippet.textContent = JA_BODY;
    inner.appendChild(snippet);
    outer.appendChild(inner);
    cell.appendChild(outer);
    row.appendChild(cell);
    grid.appendChild(row);
    h.mainEl.appendChild(grid);

    // Also place a standalone plain div with paragraph-like children in [role="main"].
    const plain = h.document.createElement('div');
    const plainP = h.document.createElement('div');
    plainP.textContent = JA_BODY;
    plain.appendChild(plainP);
    h.mainEl.appendChild(plain);

    session.scan();
    check('no banner appears on Gmail inbox list view', h.document.querySelectorAll('.lct-mail-banner-host').length === 0);
}

{
    const h = createHarness();
    await h.flush();
    const session = h.context.LctMailSession;

    // Nested div.a3s (e.g. quoted/forwarded message inside an opened body) must
    // only receive one banner on the outer body.
    const outerBody = h.addGmailBody(JA_BODY);
    const nestedBody = h.document.createElement('div');
    nestedBody.className = 'a3s';
    const p = h.document.createElement('p');
    p.textContent = JA_BODY;
    nestedBody.appendChild(p);
    outerBody.appendChild(nestedBody);

    session.scan();
    check('nested Gmail bodies get only a single banner', h.document.querySelectorAll('.lct-mail-banner-host').length === 1);
}

// ---------------------------------------------------------------------------
// collectItems + translate + restore
// ---------------------------------------------------------------------------

{
    const h = createHarness();
    await h.flush();
    const session = h.context.LctMailSession;

    const bodyEl = h.addGmailBody(EN_BODY);
    const items = session._test.collectItems(bodyEl);
    check('collectItems finds the body text node', items.length >= 1, items.length);
    check('collectItems keeps the original text', items[0].original.includes('Hello team'));

    // Drive a full translation through a fake record built by the session's
    // own scan path: banner click -> TRANSLATE -> in-place replacement.
    h.addGmailBody(JA_BODY);
    session.scan();
    const host = h.getBannerHost();
    check('banner host inserted before the body', !!host);

    // The button lives in a closed shadow root; reach it through the record
    // by invoking the exposed startTranslation path instead of DOM clicks.
    const bodyJa = h.document.querySelectorAll('div.a3s')[1];
    check('japanese body located', !!bodyJa);

    const before = bodyJa.innerText;
    const translationsBefore = h.sent.filter((m) => m.type === 'TRANSLATE').length;
    // Build the same record shape scan() would create, then translate.
    // (Direct DOM-click coverage of the shadow button is in the wiring test;
    // here we verify the translation engine path end to end.)
    await session._test.startTranslation({
        body: bodyJa,
        key: session._test.bodyKey(bodyJa),
        state: 'idle',
        detectedLanguage: 'ja',
        items: null,
        doneItems: [],
        translatedByNode: new Map(),
        applied: 0,
        error: '',
        showingTranslation: false,
        ui: null
    }).catch(() => {});
    check('TRANSLATE was sent', h.sent.filter((m) => m.type === 'TRANSLATE').length > translationsBefore);
    check('body text was replaced in place', bodyJa.innerText !== before && bodyJa.innerText.includes('['));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
