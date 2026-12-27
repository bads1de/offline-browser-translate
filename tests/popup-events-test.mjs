// Unit tests for the popup's event wiring (popup/events.js): every control is
// bound to the expected feature-module function, the runtime message listener
// resets the translate button, and the caption-mode toggle persists + pushes.
// Run: node tests/popup-events-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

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

function makeElement(name) {
    return {
        name,
        hidden: false,
        disabled: false,
        textContent: '',
        checked: false,
        listeners: {},
        addEventListener(type, fn) {
            (this.listeners[type] ||= []).push(fn);
        },
        count(type) {
            return (this.listeners[type] || []).length;
        },
        fire(type) {
            return Promise.all((this.listeners[type] || []).map(fn => fn({ type })));
        }
    };
}

// Boots popup/events.js with every feature function replaced by a recorder so
// the test observes wiring, not the feature bodies (covered by their own tests).
function boot({
    tab = { id: 7, url: 'https://www.youtube.com/watch?v=abc' },
    query,
    save,
    sendMessage,
    withYoutube = true,
    withPdf = true,
    withOptions = true,
    withTranslator = true
} = {}) {
    const calls = [];
    const order = [];
    const saved = [];
    const sent = [];
    const created = [];
    const getURLs = [];
    const debug = [];
    const errors = [];
    const messageListeners = [];

    const record = name => (...args) => {
        calls.push({ name, args });
        order.push(name);
    };

    const els = {
        translateBtn: makeElement('translateBtn'),
        cancelBtn: makeElement('cancelBtn'),
        restoreBtn: makeElement('restoreBtn'),
        refreshModels: makeElement('refreshModels'),
        openOptionsHeader: withOptions ? makeElement('openOptionsHeader') : null,
        youtubeCaptionBtn: withYoutube ? makeElement('youtubeCaptionBtn') : null,
        youtubeCaptionBilingual: withYoutube ? makeElement('youtubeCaptionBilingual') : null,
        pdfTranslateBtn: withPdf ? makeElement('pdfTranslateBtn') : null,
        pdfOpenLocalBtn: withPdf ? makeElement('pdfOpenLocalBtn') : null
    };
    const openTranslator = withTranslator ? makeElement('openTranslator') : null;

    const ctx = {
        document: {
            getElementById: id => (id === 'openTranslator' ? openTranslator : null)
        },
        browserAPI: {
            runtime: {
                onMessage: { addListener: fn => messageListeners.push(fn) },
                openOptionsPage: () => { order.push('openOptionsPage'); },
                getURL: rel => {
                    getURLs.push(rel);
                    return 'chrome-extension://test/' + rel;
                }
            },
            tabs: {
                query: query || (async () => (tab ? [tab] : [])),
                sendMessage: sendMessage || (async (tabId, message) => {
                    sent.push({ tabId, message });
                    return {};
                }),
                create: async opts => { created.push(opts); return { id: 1 }; }
            }
        },
        elements: els,
        currentSettings: { targetLanguage: 'ja', youtubeCaptionMode: 'replace', selectedModel: 'm1' },
        settingsClient: {
            save: async next => {
                if (save) await save(next);
                saved.push(next);
                return next;
            }
        },
        // Same contract as popup/youtube.js; wiring only needs the gate result.
        isYoutubeWatchUrl: url => typeof url === 'string'
            && /^https:\/\/(?:www\.|m\.)?youtube\.com\/watch\?/.test(url),
        resetTranslateButton: record('resetTranslateButton'),
        startTranslation: record('startTranslation'),
        cancelTranslation: record('cancelTranslation'),
        toggleTranslation: record('toggleTranslation'),
        toggleYoutubeCaptions: record('toggleYoutubeCaptions'),
        translateThisPdf: record('translateThisPdf'),
        openPdfViewer: record('openPdfViewer'),
        checkProviders: record('checkProviders'),
        loadModels: record('loadModels'),
        debugLog: (...args) => debug.push(args.map(String).join(' ')),
        console: { log() {}, error: (...args) => errors.push(args.map(String).join(' ')) }
    };

    vm.createContext(ctx);
    vm.runInContext(read('popup/tab-helpers.js'), ctx);
    vm.runInContext(read('popup/events.js'), ctx);

    return {
        ctx, calls, order, saved, sent, created, getURLs, debug, errors,
        els, openTranslator, messageListeners,
        names: () => calls.map(c => c.name),
        count: name => calls.filter(c => c.name === name).length
    };
}

const run = (h, code) => vm.runInContext(code, h.ctx);
const booted = opts => {
    const h = boot(opts);
    run(h, 'setupEventListeners()');
    return h;
};

console.log('Popup event wiring:');

// --- core translate controls ---
{
    const h = booted();
    check('translate button is wired once', h.els.translateBtn.count('click') === 1);
    check('cancel button is wired once', h.els.cancelBtn.count('click') === 1);
    check('restore button is wired once', h.els.restoreBtn.count('click') === 1);

    await h.els.translateBtn.fire('click');
    check('translate click calls startTranslation', h.count('startTranslation') === 1
        && h.calls[0].name === 'startTranslation');
    check('translate click forwards the click event', h.calls[0].args.length === 1
        && h.calls[0].args[0].type === 'click', h.calls[0].args);

    await h.els.cancelBtn.fire('click');
    check('cancel click calls cancelTranslation', h.count('cancelTranslation') === 1);

    await h.els.restoreBtn.fire('click');
    check('restore click calls toggleTranslation', h.count('toggleTranslation') === 1);
}

// --- runtime message listener ---
{
    const h = booted();
    check('runtime message listener is registered', h.messageListeners.length === 1);

    h.messageListeners[0]({ type: 'TRANSLATION_COMPLETE' });
    check('TRANSLATION_COMPLETE resets the translate button', h.count('resetTranslateButton') === 1);

    h.messageListeners[0]({ type: 'PROGRESS', percent: 40 });
    h.messageListeners[0]({ type: 'TOGGLE_YOUTUBE_CAPTIONS' });
    check('unrelated messages do not reset the button', h.count('resetTranslateButton') === 1);

    h.messageListeners[0](null);
    h.messageListeners[0](undefined);
    check('empty messages are ignored without throwing', h.count('resetTranslateButton') === 1);
}

// --- refresh models ---
{
    const h = booted();
    check('refresh models is wired once', h.els.refreshModels.count('click') === 1);
    await h.els.refreshModels.fire('click');
    check('refresh re-checks providers then reloads models', h.names().join(',') === 'checkProviders,loadModels',
        h.names());
    const reload = h.calls.find(c => c.name === 'loadModels');
    check('refresh forces a model reload past the cache', reload && reload.args[0] === true, reload);
}

// --- YouTube controls ---
{
    const h = booted();
    check('caption button is wired once', h.els.youtubeCaptionBtn.count('click') === 1);
    await h.els.youtubeCaptionBtn.fire('click');
    check('caption click calls toggleYoutubeCaptions', h.count('toggleYoutubeCaptions') === 1);
}
{
    const h = booted({
        withYoutube: false,
        withPdf: false,
        withOptions: false,
        withTranslator: false
    });
    check('missing optional elements still wire the core controls',
        h.els.translateBtn.count('click') === 1 && h.errors.length === 0, h.errors);
}

// --- caption mode toggle ---
{
    const h = booted();
    check('caption mode checkbox is wired once', h.els.youtubeCaptionBilingual.count('change') === 1);

    h.els.youtubeCaptionBilingual.checked = true;
    await h.els.youtubeCaptionBilingual.fire('change');
    check('checking the box stores bilingual mode', h.ctx.currentSettings.youtubeCaptionMode === 'bilingual',
        h.ctx.currentSettings.youtubeCaptionMode);
    check('checking the box keeps the other settings', h.ctx.currentSettings.targetLanguage === 'ja'
        && h.ctx.currentSettings.selectedModel === 'm1', h.ctx.currentSettings);
    check('checking the box persists once', h.saved.length === 1
        && h.saved[0].youtubeCaptionMode === 'bilingual', h.saved);
    check('checking the box pushes the mode to the tab', h.sent.length === 1
        && h.sent[0].tabId === 7
        && h.sent[0].message.type === 'SET_YOUTUBE_CAPTION_MODE'
        && h.sent[0].message.mode === 'bilingual', h.sent);

    h.els.youtubeCaptionBilingual.checked = false;
    await h.els.youtubeCaptionBilingual.fire('change');
    check('unchecking the box stores replace mode',
        h.ctx.currentSettings.youtubeCaptionMode === 'replace'
        && h.saved[1].youtubeCaptionMode === 'replace', h.saved[1]);
    check('unchecking the box pushes replace mode',
        h.sent[1].message.mode === 'replace', h.sent[1]);
}
{
    const h = booted({ tab: { id: 9, url: 'https://example.com/article' } });
    h.els.youtubeCaptionBilingual.checked = true;
    await h.els.youtubeCaptionBilingual.fire('change');
    check('non-YouTube tab still persists the mode', h.saved.length === 1);
    check('non-YouTube tab is not messaged', h.sent.length === 0, h.sent);
}
{
    const h = booted({
        tab: { id: 7, url: 'https://www.youtube.com/watch?v=abc' },
        sendMessage: async () => { throw new Error('not injected'); }
    });
    h.els.youtubeCaptionBilingual.checked = true;
    await h.els.youtubeCaptionBilingual.fire('change');
    check('failed push is caught and logged', h.debug.some(line => line.includes('Could not push caption mode')),
        h.debug);
    check('failed push keeps the saved mode', h.saved.length === 1
        && h.ctx.currentSettings.youtubeCaptionMode === 'bilingual');
}
{
    const h = booted({ query: async () => { throw new Error('no tabs'); } });
    h.els.youtubeCaptionBilingual.checked = false;
    await h.els.youtubeCaptionBilingual.fire('change');
    check('tab query failure still persists the mode', h.saved.length === 1, h.saved);
    check('tab query failure is caught and logged', h.debug.length === 1
        && h.debug[0].includes('Could not push caption mode'), h.debug);
}

// --- PDF controls ---
{
    const h = booted();
    check('pdf translate button is wired once', h.els.pdfTranslateBtn.count('click') === 1);
    await h.els.pdfTranslateBtn.fire('click');
    check('pdf translate click calls translateThisPdf', h.count('translateThisPdf') === 1);

    check('pdf open button is wired once', h.els.pdfOpenLocalBtn.count('click') === 1);
    await h.els.pdfOpenLocalBtn.fire('click');
    const open = h.calls.find(c => c.name === 'openPdfViewer');
    check('pdf open click opens the local viewer', open && open.args.length === 1 && open.args[0] === null,
        open);
}

// --- header + translator links ---
{
    const h = booted();
    check('options header is wired once', h.els.openOptionsHeader.count('click') === 1);
    await h.els.openOptionsHeader.fire('click');
    check('options click opens the settings page', h.order.includes('openOptionsPage'), h.order);
}
{
    const h = booted();
    check('translator button is wired once', h.openTranslator.count('click') === 1);
    await h.openTranslator.fire('click');
    check('translator click resolves the page URL', h.getURLs[0] === 'translator/translator.html', h.getURLs);
    check('translator click opens a new tab', h.created[0]
        && h.created[0].url === 'chrome-extension://test/translator/translator.html', h.created);
}
{
    const h = booted({ withOptions: false, withTranslator: false });
    check('missing header/translator buttons are quiet', h.errors.length === 0
        && h.els.translateBtn.count('click') === 1, h.errors);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
