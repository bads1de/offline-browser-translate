// Outlook on the web body finder (mail/outlook.js).
//
// The finder picks readable message bodies in the Outlook reading pane using
// data-testid hooks with attribute fallbacks, skipping short text, compose
// editors, hidden bodies, and disconnected nodes.
//
// Run: node tests/mail-outlook-test.mjs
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

const LONG_TEXT = 'Hello team, please review the attached quarterly report before tomorrow morning. Thanks.';

function matchSimple(el, simple) {
    if (!el || el.nodeType !== 1) return false;
    let rest = simple;
    const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch) {
        if (el.tagName !== tagMatch[0].toUpperCase()) return false;
        rest = rest.slice(tagMatch[0].length);
    }
    const attrRe = /\[([^\]=]+)="([^"]*)"\]/g;
    let attrSeen = false;
    let match;
    while ((match = attrRe.exec(rest))) {
        attrSeen = true;
        if (el.getAttribute(match[1]) !== match[2]) return false;
    }
    return !!tagMatch || attrSeen;
}

function matchChain(el, selector) {
    const parts = selector.trim().split(/\s+/);
    if (!matchSimple(el, parts[parts.length - 1])) return false;
    let ancestor = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
        while (ancestor && !matchSimple(ancestor, parts[i])) ancestor = ancestor.parentElement;
        if (!ancestor) return false;
        ancestor = ancestor.parentElement;
    }
    return true;
}

class FakeElement {
    constructor(tagName, text = '') {
        this.nodeType = 1;
        this.tagName = tagName.toUpperCase();
        this.attributes = {};
        this._text = text;
        this.children = [];
        this.parentElement = null;
        this.isContentEditable = false;
        this.connected = true;
        this._style = { display: 'block', visibility: 'visible' };
    }
    get isConnected() { return this.connected; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    get innerText() { return this.textContent; }
    appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
    matches(selector) { return matchChain(this, selector); }
    closest(selector) {
        let node = this;
        while (node) {
            if (node.nodeType === 1 && matchChain(node, selector)) return node;
            node = node.parentElement;
        }
        return null;
    }
}

function makeDocument(elements, { defaultView = true } = {}) {
    return {
        defaultView: defaultView
            ? { getComputedStyle: (el) => el._style }
            : null,
        querySelectorAll(selector) {
            return elements.filter((el) => el.matches(selector));
        }
    };
}

const ctx = { console };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(read('mail/body-finder.js'), ctx);
vm.runInContext(read('mail/outlook.js'), ctx);
const finder = ctx.LctMailOutlook;

check('module is exported with findBodies', !!finder && typeof finder.findBodies === 'function');

{
    const body = new FakeElement('div', LONG_TEXT);
    body.setAttribute('data-testid', 'message-body');
    const doc = makeDocument([body]);
    const found = finder.findBodies(doc);
    check('finds a visible message-body by data-testid', found.length === 1 && found[0] === body, found);
}

{
    const short = new FakeElement('div', 'Too short');
    short.setAttribute('data-testid', 'message-body');
    const found = finder.findBodies(makeDocument([short]));
    check('ignores bodies shorter than the minimum length', found.length === 0, found);
}

{
    const disconnected = new FakeElement('div', LONG_TEXT);
    disconnected.setAttribute('data-testid', 'message-body');
    disconnected.connected = false;
    check('ignores disconnected bodies',
        finder.findBodies(makeDocument([disconnected])).length === 0);
}

{
    const editable = new FakeElement('div', LONG_TEXT);
    editable.setAttribute('data-testid', 'message-body');
    editable.isContentEditable = true;
    check('ignores contenteditable bodies',
        finder.findBodies(makeDocument([editable])).length === 0);
}

{
    const editor = new FakeElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.isContentEditable = true;
    const body = new FakeElement('div', LONG_TEXT);
    body.setAttribute('data-testid', 'message-body');
    editor.appendChild(body);
    check('ignores bodies inside a contenteditable ancestor',
        finder.findBodies(makeDocument([editor, body])).length === 0);
}

{
    const hiddenDisplay = new FakeElement('div', LONG_TEXT);
    hiddenDisplay.setAttribute('data-testid', 'message-body');
    hiddenDisplay._style = { display: 'none', visibility: 'visible' };
    const hiddenVisibility = new FakeElement('div', LONG_TEXT);
    hiddenVisibility.setAttribute('data-testid', 'message-body');
    hiddenVisibility._style = { display: 'block', visibility: 'hidden' };
    check('ignores display:none and visibility:hidden bodies',
        finder.findBodies(makeDocument([hiddenDisplay, hiddenVisibility])).length === 0);
}

{
    const body = new FakeElement('div', LONG_TEXT);
    body.setAttribute('data-app-section', 'MessageViewBody');
    const found = finder.findBodies(makeDocument([body]));
    check('falls back to data-app-section when message-body is absent',
        found.length === 1 && found[0] === body, found);
}

{
    const pane = new FakeElement('div');
    pane.setAttribute('role', 'document');
    const inner = new FakeElement('div', LONG_TEXT);
    inner.setAttribute('dir', 'auto');
    pane.appendChild(inner);
    const short = new FakeElement('div', 'short');
    short.setAttribute('dir', 'auto');
    pane.appendChild(short);
    const found = finder.findBodies(makeDocument([pane, inner, short]));
    check('falls back to role=document dir=auto and skips short candidates',
        found.length === 1 && found[0] === inner, found);
}

{
    const primary = new FakeElement('div', LONG_TEXT);
    primary.setAttribute('data-testid', 'message-body');
    const secondary = new FakeElement('div', LONG_TEXT);
    secondary.setAttribute('data-app-section', 'MessageViewBody');
    const found = finder.findBodies(makeDocument([primary, secondary]));
    check('stops at the first selector that yields bodies',
        found.length === 1 && found[0] === primary, found);
}

{
    const first = new FakeElement('div', LONG_TEXT);
    first.setAttribute('data-testid', 'message-body');
    const second = new FakeElement('div', LONG_TEXT + ' Second message.');
    second.setAttribute('data-testid', 'message-body');
    const found = finder.findBodies(makeDocument([first, second]));
    check('returns multiple matching bodies in document order',
        found.length === 2 && found[0] === first && found[1] === second, found);
}

{
    const body = new FakeElement('div', LONG_TEXT);
    body.setAttribute('data-testid', 'message-body');
    const found = finder.findBodies(makeDocument([body], { defaultView: false }));
    check('works when the document has no defaultView',
        found.length === 1 && found[0] === body, found);
}

{
    const again = vm.runInContext(read('mail/outlook.js'), ctx);
    void again;
    check('re-loading the script keeps the existing finder instance',
        ctx.LctMailOutlook === finder && typeof finder.findBodies === 'function');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
