// Unit tests for the popup's YouTube caption controls (popup/youtube.js):
// URL gating, button state rendering, status refresh, and the toggle flow.
// Run: node tests/popup-youtube-test.mjs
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

// Boots popup/youtube.js against a fake popup DOM and browser API.
function boot({
    respond = () => ({}),
    tab = { id: 7, url: 'https://www.youtube.com/watch?v=abc' },
    query,
    executeScript,
    withButton = true
} = {}) {
    const calls = [];
    const toasts = [];
    const errors = [];
    const scriptCalls = [];
    const attributes = {};
    const classes = new Set();
    let saved = 0;
    let pings = 0;

    const btn = {
        hidden: false,
        textContent: '',
        setAttribute: (name, value) => { attributes[name] = value; },
        classList: {
            toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); }
        }
    };
    const modeRow = { hidden: true };

    const ctx = {
        browserAPI: {
            tabs: {
                query: query || (async () => (tab ? [tab] : [])),
                sendMessage: async (tabId, message) => {
                    calls.push({ tabId, message });
                    if (message.type === 'PING') pings++;
                    return respond(message, calls.length);
                }
            },
            scripting: {
                executeScript: async opts => {
                    scriptCalls.push(opts);
                    if (executeScript) return executeScript(opts);
                    return [{ result: null }];
                }
            }
        },
        elements: {
            youtubeCaptionBtn: withButton ? btn : null,
            youtubeCaptionModeRow: modeRow
        },
        CONTENT_SCRIPTS: ['/content/core.js', '/content/startup.js'],
        currentSettings: { targetLanguage: 'ja', youtubeCaptionMode: 'bilingual', debug: false },
        modelPicker: { getValue: () => 'm1' },
        providersAvailable: true,
        providersBlocked: false,
        saveCurrentSettings: async () => { saved++; },
        showToast: (message, type, duration) => toasts.push({ message, type, duration }),
        t: key => 't:' + key,
        debugLog: () => {},
        console: { log() {}, error: (...args) => errors.push(args.map(String).join(' ')) },
        setTimeout: fn => { fn(); }
    };

    vm.createContext(ctx);
    vm.runInContext(read('popup/tab-helpers.js'), ctx);
    vm.runInContext(read('popup/youtube.js'), ctx);
    return {
        ctx, calls, toasts, errors, scriptCalls, btn, modeRow, attributes, classes,
        get saved() { return saved; },
        get pings() { return pings; }
    };
}

const run = (h, code) => vm.runInContext(code, h.ctx);
const active = h => run(h, 'youtubeCaptionsActive');

console.log('Popup YouTube captions:');

// --- URL gating ---
{
    const h = boot();
    check('watch URL is accepted', run(h, 'isYoutubeWatchUrl("https://www.youtube.com/watch?v=abc")') === true);
    check('mobile watch URL is accepted', run(h, 'isYoutubeWatchUrl("https://m.youtube.com/watch?v=abc")') === true);
    check('bare host watch URL is accepted', run(h, 'isYoutubeWatchUrl("https://youtube.com/watch?v=abc")') === true);
    check('shorts URL is accepted', run(h, 'isYoutubeWatchUrl("https://www.youtube.com/shorts/abc123")') === true);
    check('mobile shorts URL is accepted', run(h, 'isYoutubeWatchUrl("https://m.youtube.com/shorts/abc123")') === true);
    check('bare host shorts URL is accepted', run(h, 'isYoutubeWatchUrl("https://youtube.com/shorts/abc123")') === true);
    check('shorts URL with query is accepted', run(h, 'isYoutubeWatchUrl("https://www.youtube.com/shorts/abc123?feature=share")') === true);
    check('shorts root without an id is rejected', run(h, 'isYoutubeWatchUrl("https://www.youtube.com/shorts/")') === false);
    check('non-watch YouTube URL is rejected', run(h, 'isYoutubeWatchUrl("https://www.youtube.com/feed/subscriptions")') === false);
    check('short URL is rejected', run(h, 'isYoutubeWatchUrl("https://youtu.be/abc")') === false);
    check('plain http is rejected', run(h, 'isYoutubeWatchUrl("http://www.youtube.com/watch?v=abc")') === false);
    check('empty URL is rejected', run(h, 'isYoutubeWatchUrl(null)') === false);
}

// --- button rendering ---
{
    const h = boot();
    run(h, 'setCaptionButtonState(true)');
    check('active state sets aria-pressed', h.attributes['aria-pressed'] === 'true', h.attributes);
    check('active state clears aria-busy', h.attributes['aria-busy'] === 'false', h.attributes);
    check('active state adds the active class', h.classes.has('active'));
    check('active state shows the on label', h.btn.textContent === 't:youtube.captionOn', h.btn.textContent);
    check('active state reveals the mode row', h.modeRow.hidden === false);

    run(h, 'setCaptionButtonState(true, true)');
    check('busy state sets aria-busy', h.attributes['aria-busy'] === 'true', h.attributes);
    check('busy state shows the loading label', h.btn.textContent === 't:youtube.captionLoading', h.btn.textContent);
    check('busy state keeps the mode row visible', h.modeRow.hidden === false);

    run(h, 'setCaptionButtonState(false)');
    check('off state clears aria-pressed', h.attributes['aria-pressed'] === 'false', h.attributes);
    check('off state removes the active class', !h.classes.has('active'));
    check('off state shows the off label', h.btn.textContent === 't:youtube.captionOff', h.btn.textContent);
    check('off state hides the mode row', h.modeRow.hidden === true);
}

// --- refresh ---
{
    const h = boot({ tab: { id: 7, url: 'https://example.com/' } });
    const shown = await run(h, 'refreshYoutubeCaptionButton()');
    check('non-YouTube tab hides the button', shown === false && h.btn.hidden === true && h.modeRow.hidden === true);
    check('non-YouTube tab asks nothing of the page', h.calls.length === 0);
}
{
    const h = boot({ respond: () => ({ enabled: true }) });
    const shown = await run(h, 'refreshYoutubeCaptionButton()');
    check('watch tab shows the button', shown === true && h.btn.hidden === false);
    check('enabled captions render as active', h.attributes['aria-pressed'] === 'true'
        && h.btn.textContent === 't:youtube.captionOn' && h.modeRow.hidden === false);
}
{
    const h = boot({
        tab: { id: 7, url: 'https://www.youtube.com/shorts/abc123' },
        respond: () => ({ enabled: false })
    });
    const shown = await run(h, 'refreshYoutubeCaptionButton()');
    check('shorts tab shows the button', shown === true && h.btn.hidden === false
        && h.attributes['aria-pressed'] === 'false');
}
{
    const h = boot({ respond: () => ({ enabled: false, enabling: true }) });
    const shown = await run(h, 'refreshYoutubeCaptionButton()');
    check('enabling captions render as busy', shown === true
        && h.attributes['aria-busy'] === 'true'
        && h.btn.textContent === 't:youtube.captionLoading'
        && h.modeRow.hidden === false);
}
{
    const h = boot({ respond: () => { throw new Error('not injected'); } });
    const shown = await run(h, 'refreshYoutubeCaptionButton()');
    check('status failure still shows an idle button', shown === true
        && h.btn.hidden === false
        && h.attributes['aria-pressed'] === 'false');
    check('status failure leaves captions inactive', active(h) === false);
}
{
    const h = boot({ query: async () => { throw new Error('no tabs'); } });
    const shown = await run(h, 'refreshYoutubeCaptionButton()');
    check('tab query failure hides the button', shown === false && h.btn.hidden === true);
}
{
    const h = boot({ withButton: false });
    check('missing button is a quiet no-op', await run(h, 'refreshYoutubeCaptionButton()') === false);
}

// --- toggle pre-flight ---
{
    const h = boot();
    run(h, 'modelPicker.getValue = () => null');
    await run(h, 'toggleYoutubeCaptions()');
    check('missing model shows the selectModel toast', h.toasts[0] && h.toasts[0].message === 't:toast.selectModel', h.toasts);
    check('missing model does not save settings', h.saved === 0);
    check('missing model does not touch the page', h.calls.length === 0);
}
{
    const h = boot();
    run(h, 'providersAvailable = false; providersBlocked = true');
    await run(h, 'toggleYoutubeCaptions()');
    check('CORS-blocked provider shows the corsBlocked toast', h.toasts[0] && h.toasts[0].message === 't:toast.corsBlocked', h.toasts);
}
{
    const h = boot();
    run(h, 'providersAvailable = false; providersBlocked = false');
    await run(h, 'toggleYoutubeCaptions()');
    check('missing provider shows the noProvider toast', h.toasts[0] && h.toasts[0].message === 't:toast.noProvider', h.toasts);
}
{
    const h = boot({ tab: { id: 7, url: 'https://example.com/' } });
    await run(h, 'toggleYoutubeCaptions()');
    check('non-YouTube tab saves then warns', h.saved === 1
        && h.toasts[0] && h.toasts[0].message === 't:toast.youtubeOnly', h.toasts);
    check('non-YouTube tab never injects', h.scriptCalls.length === 0);
}

// --- toggle success ---
{
    let during = null;
    const h = boot({
        respond: (message, n) => {
            if (message.type === 'PING') return { pong: true };
            if (message.type === 'TOGGLE_YOUTUBE_CAPTIONS') {
                during = { text: h.btn.textContent, busy: h.attributes['aria-busy'] };
                return { ok: true, enabled: true };
            }
            return {};
        }
    });
    await run(h, 'toggleYoutubeCaptions()');
    check('toggle saves settings', h.saved === 1);
    check('toggle injects the content scripts', h.scriptCalls.length === 1
        && h.scriptCalls[0].target.tabId === 7
        && h.scriptCalls[0].files === h.ctx.CONTENT_SCRIPTS, h.scriptCalls[0]);
    const toggle = h.calls.find(c => c.message.type === 'TOGGLE_YOUTUBE_CAPTIONS');
    check('toggle sends the language and mode', toggle
        && toggle.message.targetLanguage === 'ja'
        && toggle.message.mode === 'bilingual', toggle && toggle.message);
    check('toggle shows the loading label while pending', during
        && during.text === 't:youtube.captionLoading'
        && during.busy === 'true', during);
    check('enabled result activates the button', active(h) === true
        && h.attributes['aria-pressed'] === 'true'
        && h.btn.textContent === 't:youtube.captionOn'
        && h.modeRow.hidden === false);
    check('enabled result shows the on toast', h.toasts.some(t => t.message === 't:toast.youtubeOn'), h.toasts);
}
{
    const h = boot({ respond: message => (message.type === 'PING' ? { pong: true } : { ok: true, enabled: false }) });
    run(h, 'youtubeCaptionsActive = true; setCaptionButtonState(true)');
    await run(h, 'toggleYoutubeCaptions()');
    check('disabled result deactivates the button', active(h) === false
        && h.attributes['aria-pressed'] === 'false'
        && h.modeRow.hidden === true);
    check('disabled result shows the off toast', h.toasts.some(t => t.message === 't:toast.youtubeOff'), h.toasts);
}
{
    const h = boot({
        tab: { id: 7, url: 'https://www.youtube.com/shorts/abc123' },
        respond: message => (message.type === 'PING' ? { pong: true } : { ok: true, enabled: true })
    });
    await run(h, 'toggleYoutubeCaptions()');
    check('shorts toggle injects and sends the toggle',
        h.scriptCalls.length === 1
        && h.calls.some(c => c.message.type === 'TOGGLE_YOUTUBE_CAPTIONS'),
        { scriptCalls: h.scriptCalls, calls: h.calls });
    check('shorts toggle shows the on toast', h.toasts.some(t => t.message === 't:toast.youtubeOn'), h.toasts);
}
{
    const h = boot({
        respond: message => (message.type === 'PING' ? { pong: true } : { started: true }),
        executeScript: () => { throw new Error('cannot inject'); }
    });
    await run(h, 'toggleYoutubeCaptions()');
    check('injection failure does not abort the toggle', h.calls.some(c => c.message.type === 'TOGGLE_YOUTUBE_CAPTIONS'));
}

// --- toggle failures ---
{
    const h = boot({
        respond: message => {
            if (message.type === 'PING') return { pong: true };
            if (message.type === 'TOGGLE_YOUTUBE_CAPTIONS') return { ok: false, error: 'Track list unavailable' };
            return {};
        }
    });
    await run(h, 'toggleYoutubeCaptions()');
    check('content-script failure restores the idle state', active(h) === false
        && h.attributes['aria-pressed'] === 'false'
        && h.modeRow.hidden === true);
    check('content-script failure shows its own message', h.toasts.some(t => t.message === 'Track list unavailable' && t.type === 'error'), h.toasts);
    check('content-script failure keeps the toast up longer', h.toasts.some(t => t.duration === 5000), h.toasts);
}
{
    const h = boot({
        respond: message => {
            if (message.type === 'PING') return { pong: true };
            throw new Error('lost');
        }
    });
    run(h, 'youtubeCaptionsActive = true; setCaptionButtonState(true)');
    await run(h, 'toggleYoutubeCaptions()');
    check('transport failure restores the previous state', active(h) === true
        && h.attributes['aria-pressed'] === 'true', h.attributes);
    check('transport failure shows the youtubeFail toast', h.toasts.some(t => t.message === 't:toast.youtubeFail' && t.type === 'error'), h.toasts);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
