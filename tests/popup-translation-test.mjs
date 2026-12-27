// Unit tests for the popup's translation controls (popup/translation.js):
// status check, start cancellation paths, cancel, and the restore toggle.
// Run: node tests/popup-translation-test.mjs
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

// Boots popup/translation.js against a fake popup DOM and browser API.
// respond(message) decides what the content script answers; it may throw.
function boot({ respond = () => ({}), tab = { id: 7, url: 'https://example.com/a' }, executeScript } = {}) {
    const calls = [];
    const toasts = [];
    const errors = [];
    const scriptCalls = [];
    let saved = 0;
    let pings = 0;

    const btnText = { hidden: false };
    const btnLoading = { hidden: true };
    const translateBtn = {
        disabled: false,
        querySelector: sel => (sel === '.btn-text' ? btnText : sel === '.btn-loading' ? btnLoading : null)
    };
    const cancelBtn = { hidden: true };
    const restoreBtn = { textContent: '' };

    const ctx = {
        browserAPI: {
            tabs: {
                query: async () => (tab ? [tab] : []),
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
        elements: { translateBtn, cancelBtn, restoreBtn },
        currentSettings: {
            sourceLanguage: 'auto',
            targetLanguage: 'ja',
            showGlow: true,
            maxConcurrentRequests: 0,
            debug: false
        },
        detectedPageLanguage: 'de',
        CONTENT_SCRIPTS: ['/content/core.js', '/content/startup.js'],
        modelPicker: { getValue: () => 'm1' },
        providersAvailable: true,
        providersBlocked: false,
        isTranslating: false,
        saveCurrentSettings: async () => { saved++; },
        showToast: (message, type) => toasts.push({ message, type }),
        t: key => 't:' + key,
        debugLog: () => {},
        console: { log() {}, error: (...args) => errors.push(args.map(String).join(' ')) },
        // The readiness loop polls 15 times; resolve each wait immediately.
        setTimeout: fn => { fn(); }
    };

    vm.createContext(ctx);
    vm.runInContext(read('popup/tab-helpers.js'), ctx);
    vm.runInContext(read('popup/translation.js'), ctx);
    return {
        ctx, calls, toasts, errors, scriptCalls,
        get saved() { return saved; },
        get pings() { return pings; },
        translateBtn, cancelBtn, restoreBtn, btnText, btnLoading
    };
}

const run = (h, code) => vm.runInContext(code, h.ctx);
const state = h => run(h, 'isTranslating');
const idleUI = h => h.translateBtn.disabled === false && h.btnText.hidden === false
    && h.btnLoading.hidden === true && h.cancelBtn.hidden === true;

console.log('Popup translation controls:');

// --- status check ---
{
    const h = boot({ respond: message => (message.type === 'GET_TRANSLATION_STATUS' ? { isTranslating: true } : {}) });
    await run(h, 'checkTranslationStatus()');
    check('status check asks the active tab', h.calls[0].message.type === 'GET_TRANSLATION_STATUS', h.calls[0]);
    check('running translation sets the flag', state(h) === true);
    check('running translation disables Translate', h.translateBtn.disabled === true);
    check('running translation swaps in the loading label', h.btnText.hidden === true && h.btnLoading.hidden === false);
    check('running translation shows Cancel', h.cancelBtn.hidden === false);
}
{
    const h = boot({ respond: () => ({}), tab: null });
    await run(h, 'checkTranslationStatus()');
    check('status check without a tab stays idle', state(h) === false && idleUI(h));
}
{
    const h = boot({ respond: () => { throw new Error('no content script'); } });
    await run(h, 'checkTranslationStatus()');
    check('status check tolerates an unresponsive tab', state(h) === false && idleUI(h));
}

// --- reset ---
{
    const h = boot();
    run(h, 'isTranslating = true');
    h.translateBtn.disabled = true;
    h.btnText.hidden = true;
    h.btnLoading.hidden = false;
    h.cancelBtn.hidden = false;
    h.restoreBtn.textContent = 'stale';
    run(h, 'resetTranslateButton()');
    check('reset restores the idle UI', idleUI(h) && state(h) === false);
    check('reset restores the restore label', h.restoreBtn.textContent === 't:restore.original', h.restoreBtn.textContent);
}

// --- start: already translating ---
{
    const h = boot();
    run(h, 'isTranslating = true');
    await run(h, 'startTranslation()');
    check('start while translating does nothing', h.calls.length === 0 && h.saved === 0 && state(h) === true);
}

// --- start: pre-flight failures ---
{
    const h = boot();
    run(h, 'modelPicker.getValue = () => null');
    await run(h, 'startTranslation()');
    check('missing model shows the selectModel toast', h.toasts.length === 1 && h.toasts[0].message === 't:toast.selectModel', h.toasts);
    check('missing model stays idle', state(h) === false && idleUI(h));
    check('missing model sends nothing', h.calls.length === 0);
}
{
    const h = boot();
    run(h, 'providersAvailable = false; providersBlocked = true');
    await run(h, 'startTranslation()');
    check('CORS-blocked provider shows the corsBlocked toast', h.toasts[0] && h.toasts[0].message === 't:toast.corsBlocked', h.toasts);
    check('CORS-blocked provider stays idle', state(h) === false && idleUI(h));
}
{
    const h = boot();
    run(h, 'providersAvailable = false; providersBlocked = false');
    await run(h, 'startTranslation()');
    check('missing provider shows the noProvider toast', h.toasts[0] && h.toasts[0].message === 't:toast.noProvider', h.toasts);
}

// --- start: happy path ---
{
    const h = boot({
        respond: message => (message.type === 'PING' ? { pong: true } : { started: true })
    });
    await run(h, 'startTranslation()');
    check('start saves settings first', h.saved === 1);
    check('start injects the content scripts', h.scriptCalls.length === 1
        && h.scriptCalls[0].target.tabId === 7
        && h.scriptCalls[0].files === h.ctx.CONTENT_SCRIPTS, h.scriptCalls[0]);
    check('start pings for readiness', h.pings >= 1);
    const start = h.calls.find(c => c.message.type === 'START_TRANSLATION');
    check('start sends START_TRANSLATION to the tab', start && start.tabId === 7);
    check('start resolves an auto source language', start && start.message.sourceLanguage === 'de', start && start.message);
    check('start forwards target and glow settings', start
        && start.message.targetLanguage === 'ja'
        && start.message.showGlow === true, start && start.message);
    check('start defaults maxConcurrentRequests to 4', start && start.message.maxConcurrentRequests === 4, start && start.message);
    check('successful start keeps the loading UI', state(h) === true
        && h.translateBtn.disabled === true
        && h.btnLoading.hidden === false
        && h.cancelBtn.hidden === false);
}
{
    const h = boot({
        respond: message => (message.type === 'PING' ? { pong: true } : { started: true }),
        executeScript: () => { throw new Error('cannot inject'); }
    });
    await run(h, 'startTranslation()');
    check('injection failure does not abort a reachable page', h.calls.some(c => c.message.type === 'START_TRANSLATION') && state(h) === true);
}

// --- start: error paths ---
{
    const h = boot({ tab: { id: 7, url: 'about:blank' } });
    await run(h, 'startTranslation()');
    check('restricted page shows the error toast', h.toasts[0] && h.toasts[0].message === 't:toast.error', h.toasts);
    check('restricted page resets the UI', state(h) === false && idleUI(h));
    check('restricted page never sends START_TRANSLATION', !h.calls.some(c => c.message.type === 'START_TRANSLATION'));
}
{
    const h = boot({ tab: null });
    await run(h, 'startTranslation()');
    check('missing tab resets the UI', state(h) === false && idleUI(h) && h.toasts.length === 1);
}
{
    const h = boot({ respond: () => { throw new Error('no pong'); } });
    await run(h, 'startTranslation()');
    check('unready page polls 15 times', h.pings === 15, h.pings);
    check('unready page resets the UI', state(h) === false && idleUI(h));
    check('unready page reports the connection error', h.toasts[0] && h.toasts[0].message === 't:toast.error', h.toasts);
}
{
    const h = boot({
        respond: message => {
            if (message.type === 'PING') return { pong: true };
            throw new Error('lost');
        }
    });
    await run(h, 'startTranslation()');
    check('lost connection on START resets the UI', state(h) === false && idleUI(h));
    check('lost connection on START shows an error toast', h.toasts[0] && h.toasts[0].message === 't:toast.error', h.toasts);
}

// --- cancel ---
{
    const h = boot();
    run(h, 'isTranslating = true');
    h.translateBtn.disabled = true;
    h.cancelBtn.hidden = false;
    await run(h, 'cancelTranslation()');
    check('cancel sends CANCEL_TRANSLATION', h.calls[0] && h.calls[0].message.type === 'CANCEL_TRANSLATION', h.calls);
    check('cancel restores the idle UI', state(h) === false && idleUI(h));
}
{
    const h = boot({ respond: () => { throw new Error('gone'); } });
    run(h, 'isTranslating = true');
    await run(h, 'cancelTranslation()');
    check('cancel tolerates a failed message', state(h) === false && idleUI(h));
    check('cancel logs the failure', h.errors.some(e => e.includes('Cancel error')), h.errors);
}

// --- restore toggle ---
{
    const h = boot({ respond: () => ({ showing: 'translated' }) });
    await run(h, 'toggleTranslation()');
    check('toggle asks the tab to toggle', h.calls[0] && h.calls[0].message.type === 'TOGGLE_TRANSLATION', h.calls[0]);
    check('showing translations offers "original"', h.restoreBtn.textContent === 't:restore.original', h.restoreBtn.textContent);
}
{
    const h = boot({ respond: () => ({ showing: 'original', hasCache: true }) });
    await run(h, 'toggleTranslation()');
    check('cached original offers "translated"', h.restoreBtn.textContent === 't:restore.translated', h.restoreBtn.textContent);
}
{
    const h = boot({ respond: () => ({ showing: 'original', hasCache: false }) });
    await run(h, 'toggleTranslation()');
    check('uncached original offers "restore"', h.restoreBtn.textContent === 't:restore.restore', h.restoreBtn.textContent);
}
{
    const h = boot({ respond: () => { throw new Error('gone'); } });
    h.restoreBtn.textContent = 'keep';
    await run(h, 'toggleTranslation()');
    check('toggle failure leaves the label alone', h.restoreBtn.textContent === 'keep', h.restoreBtn.textContent);
    check('toggle failure is logged', h.errors.some(e => e.includes('Toggle error')), h.errors);
}

// --- shared tab helpers (popup/tab-helpers.js) ---
{
    const h = boot();
    const tab = await run(h, 'getActiveTab()');
    check('getActiveTab returns the active tab', tab && tab.id === 7 && tab.url === 'https://example.com/a', tab);
}
{
    const h = boot({ tab: null });
    check('getActiveTab is null without an active tab', await run(h, 'getActiveTab()') === null);
}
{
    const h = boot({ respond: message => (message.type === 'PING' ? { pong: true } : {}) });
    const ready = await run(h, 'ensureContentScriptReady(7)');
    check('ensureContentScriptReady reports ready on pong', ready === true);
    check('ensureContentScriptReady injects the content scripts first',
        h.scriptCalls.length === 1 && h.scriptCalls[0].target.tabId === 7
        && h.scriptCalls[0].files === h.ctx.CONTENT_SCRIPTS, h.scriptCalls[0]);
    check('ensureContentScriptReady stops at the first pong', h.pings === 1, h.pings);
}
{
    const h = boot({ respond: () => ({}) });
    const ready = await run(h, 'ensureContentScriptReady(7)');
    check('ensureContentScriptReady gives up after 15 pings', ready === false && h.pings === 15, h.pings);
}
{
    const h = boot({
        respond: message => (message.type === 'PING' ? { pong: true } : {}),
        executeScript: () => { throw new Error('cannot inject'); }
    });
    check('ensureContentScriptReady tolerates an injection failure',
        await run(h, 'ensureContentScriptReady(7)') === true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
