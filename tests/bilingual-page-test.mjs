// Unit tests for full-page bilingual translation mode (content/dom.js +
// popup wiring).
// Run: node tests/bilingual-page-test.mjs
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
        if (detail !== undefined) console.log('      ' + JSON.stringify(detail));
    }
}

function createHarness() {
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
            this._textContentOverride = null;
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
        append(...nodes) {
            for (const n of nodes) {
                if (typeof n === 'string') this.appendChild(new FakeText(n));
                else this.appendChild(n);
            }
        }
        getBoundingClientRect() {
            return { top: 20, bottom: 40, left: 20, right: 300, width: 280, height: 20 };
        }
        closest() { return null; }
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

    const docElement = new FakeElement('html', { lang: 'en' });
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    docElement.append(head, body);

    const document = {
        documentElement: docElement,
        head,
        body,
        createElement: (tag, attrs) => new FakeElement(tag, attrs),
        createTextNode: (t) => new FakeText(t),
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
        querySelectorAll: (sel) => docElement.querySelectorAll(sel)
    };

    const browserAPI = {
        runtime: {
            onMessage: { addListener() {} },
            sendMessage: async () => ({}),
            connect: () => ({ onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} })
        },
        storage: { onChanged: { addListener() {} } }
    };

    const ctx = {
        window: null,
        document,
        browserAPI,
        chrome: browserAPI,
        browser: browserAPI,
        console: { log() {}, warn() {}, error() {} },
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
        NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
        getComputedStyle: (el) => ({
            display: el.style.display || 'block',
            visibility: el.style.visibility || 'visible'
        }),
        innerWidth: 1000,
        innerHeight: 800,
        stopAutoTranslate: () => {},
        addEventListener() {},
        removeEventListener() {}
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;

    const vmCtx = vm.createContext(ctx);
    for (const file of ['content/core.js', 'content/text-extract.js', 'content/dom.js']) {
        vm.runInContext(read(file), vmCtx, { filename: file });
    }
    vm.runInContext('pageTranslationMode = "bilingual";', vmCtx);

    return { vmCtx, document, body, FakeElement, FakeText };
}

console.log('1. Bilingual block extraction & skipping:');
{
    const h = createHarness();
    const h2 = h.document.createElement('h2');
    h2.append('Article Heading');
    const p = h.document.createElement('p');
    const strong = h.document.createElement('strong');
    strong.append('world');
    p.append('Hello ', strong, ' today.');
    const pre = h.document.createElement('pre');
    const code = h.document.createElement('code');
    code.append('const x = 1;');
    pre.appendChild(code);
    const noTrans = h.document.createElement('p', { translate: 'no' });
    noTrans.append('Keep untouched');
    const hidden = h.document.createElement('p');
    hidden.style.display = 'none';
    hidden.append('Hidden paragraph');
    const ul = h.document.createElement('ul');
    const li = h.document.createElement('li');
    const liP = h.document.createElement('p');
    liP.append('Nested paragraph inside list item');
    li.appendChild(liP);
    ul.appendChild(li);
    const leafDiv = h.document.createElement('div');
    leafDiv.append('Standalone card text');
    h.body.append(h2, p, pre, noTrans, hidden, ul, leafDiv);

    const items = h.vmCtx.extractTextNodes();
    const texts = items.map(i => i.text);
    check('extracts heading, merged inline <p>, nested <p> inside <li>, and leaf <div>',
        texts.length === 4 &&
        texts.includes('Article Heading') &&
        texts.includes('Hello world today.') &&
        texts.includes('Nested paragraph inside list item') &&
        texts.includes('Standalone card text'),
        texts);
    check('skips <pre>/<code>, translate="no", and display:none',
        !texts.some(t => t.includes('const x') || t.includes('Keep untouched') || t.includes('Hidden')));
}

console.log('2. Bilingual render, toggle restore, and re-run cleanup:');
{
    const h = createHarness();
    const p = h.document.createElement('p');
    const origTextNode = new h.FakeText('Original paragraph text.');
    p.appendChild(origTextNode);
    h.body.appendChild(p);

    const items = h.vmCtx.extractTextNodes();
    check('single block yields 1 item', items.length === 1);

    const ok = h.vmCtx.replaceTextNode(items[0].id, '元の段落テキスト。');
    const box = p.querySelectorAll('.lct-bilingual-translation')[0];
    check('replaceTextNode keeps original text node untouched and appends .lct-bilingual-translation',
        ok === true &&
        origTextNode.textContent === 'Original paragraph text.' &&
        box && box.textContent === '元の段落テキスト。' &&
        box.getAttribute('translate') === 'no',
        { orig: origTextNode.textContent, box: box && box.textContent });
    check('injects #lct-bilingual-style once',
        !!h.document.getElementById('lct-bilingual-style'));

    vm.runInContext('hasTranslationCache = true; isShowingTranslations = true;', h.vmCtx);
    h.vmCtx.restoreOriginalText();
    check('restoreOriginalText removes bilingual box and preserves original text',
        p.querySelectorAll('.lct-bilingual-translation').length === 0 &&
        origTextNode.textContent === 'Original paragraph text.');

    const restored = h.vmCtx.restoreCachedTranslations();
    const boxAgain = p.querySelectorAll('.lct-bilingual-translation')[0];
    check('restoreCachedTranslations re-appends cached bilingual translation',
        restored === true && boxAgain && boxAgain.textContent === '元の段落テキスト。',
        boxAgain && boxAgain.textContent);

    // Re-running full extraction clears previous bilingual boxes before scanning
    const items2 = h.vmCtx.extractTextNodes();
    check('re-running extractTextNodes cleans old bilingual boxes without duplicating text',
        p.querySelectorAll('.lct-bilingual-translation').length === 0 &&
        items2.length === 1 && items2[0].text === 'Original paragraph text.',
        items2);
}

console.log('3. Infinite scroll (extractNewTextNodes) ignores own translation boxes:');
{
    const h = createHarness();
    const p1 = h.document.createElement('p');
    p1.append('First loaded paragraph.');
    h.body.appendChild(p1);

    const items1 = h.vmCtx.extractTextNodes();
    h.vmCtx.replaceTextNode(items1[0].id, '最初の段落。');
    const insertedBox = p1.querySelectorAll('.lct-bilingual-translation')[0];

    const p2 = h.document.createElement('p');
    p2.append('Second dynamically loaded paragraph.');
    h.body.appendChild(p2);

    const newItems = h.vmCtx.extractNewTextNodes([insertedBox, p2]);
    check('extractNewTextNodes ignores .lct-bilingual-translation and extracts only new block',
        newItems.length === 1 && newItems[0].text === 'Second dynamically loaded paragraph.',
        newItems);
}

console.log('4. Popup simplicity & Options wiring:');
{
    const popupHtml = read('popup/popup.html');
    const optionsHtml = read('options/options.html');
    const optionsI18n = read('options/i18n.js');
    check('popup.html does not contain #pageBilingualToggle', !popupHtml.includes('id="pageBilingualToggle"'));
    check('options.html contains #pageBilingualMode', optionsHtml.includes('id="pageBilingualMode"'));
    check('options/i18n.js defines output.bilingualTitle in both en and ja',
        optionsI18n.split("'output.bilingualTitle':").length - 1 === 2);
    check('options/i18n.js defines output.bilingualDesc in both en and ja',
        optionsI18n.split("'output.bilingualDesc':").length - 1 === 2);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
