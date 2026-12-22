// End-to-end guard for cancellable caption translation: booting the real
// background worker against a fake browser API, a TRANSLATE carrying a
// requestId receives the signal, CANCEL_TRANSLATE aborts the provider call,
// and the request fails once instead of retrying.
// Run: node tests/background-cancel-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { backgroundFiles, read } from './background-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

let pass = 0, fail = 0;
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

const storedSettings = {
    provider: 'lmstudio',
    selectedModel: 'test-model',
    lmstudioUrl: 'http://localhost:1234',
    ollamaUrl: 'http://localhost:11434',
    targetLanguage: 'ja',
    sourceLanguage: 'en',
    requestFormat: 'default',
    temperature: 0.3,
    useStructuredOutput: false,
    maxOutputRetries: 2,
    plainTextFallback: true,
    cacheMode: 'off',
    debug: false,
    customPrompts: {},
    numCtx: 0,
    useGlossary: false
};

const listeners = {};
const on = name => ({ addListener: fn => { (listeners[name] = listeners[name] || []).push(fn); } });
const consoleErrors = [];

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
    contextMenus: { onClicked: on('menu'), create: () => {}, removeAll: (cb) => { if (cb) cb(); } },
    tabs: {
        query: async () => [],
        sendMessage: async () => ({})
    },
    scripting: {
        executeScript: async () => [{ result: null }],
        registerContentScripts: async () => {},
        updateContentScripts: async () => {},
        unregisterContentScripts: async () => {},
        getRegisteredContentScripts: async () => []
    },
    storage: {
        local: {
            get: async () => ({ settings: storedSettings }),
            set: async () => {}
        },
        onChanged: on('changed')
    }
};

const context = vm.createContext({
    browserAPI,
    chrome: browserAPI,
    browser: browserAPI,
    console: {
        log() {}, warn() {}, info() {}, debug() {},
        error(...args) { consoleErrors.push(args.map(String).join(' ')); }
    },
    setTimeout,
    clearTimeout,
    Promise,
    URL,
    AbortController,
    performance,
    navigator: { language: 'en' },
    DEFAULT_SETTINGS: storedSettings,
    Intl
});
for (const file of backgroundFiles()) {
    vm.runInContext(read(file), context, { filename: file });
}

let postJsonCalls = 0;
let capturedOptions = null;
context.ProviderTransport.postJson = (url, body, options) => {
    postJsonCalls++;
    capturedOptions = { url, body, options };
    return new Promise((resolve, reject) => {
        const signal = options && options.signal;
        if (!signal) {
            reject(new Error('missing abort signal'));
            return;
        }
        const failAborted = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
        };
        if (signal.aborted) failAborted();
        else signal.addEventListener('abort', failAborted, { once: true });
    });
};

function send(message) {
    return new Promise((resolve, reject) => {
        const handler = (listeners.message || [])[0];
        if (!handler) {
            reject(new Error('background message listener not registered'));
            return;
        }
        try {
            handler(message, { tab: { id: 7 } }, response => resolve(response));
        } catch (e) {
            reject(e);
        }
    });
}

async function waitFor(condition, label) {
    const deadline = Date.now() + 1000;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for ' + label);
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
};

{
    const unknown = await send({ type: 'CANCEL_TRANSLATE', requestId: 'missing' });
    check('cancel: unknown request id reports false', unknown && unknown.ok === false, unknown);
}

{
    const pending = send({
        type: 'TRANSLATE',
        texts: [{ id: 1, text: 'hello', priority: 10 }],
        targetLanguage: 'ja',
        sourceLanguage: 'en',
        silentPartials: true,
        requestId: 'caption-request-1'
    });
    await waitFor(() => postJsonCalls === 1, 'provider request');
    check('translate: request id creates an abort signal for the provider call',
        capturedOptions && capturedOptions.options && !!capturedOptions.options.signal,
        capturedOptions && capturedOptions.options);
    check('translate: signal starts un-aborted',
        capturedOptions && capturedOptions.options.signal.aborted === false);

    const cancelled = await send({ type: 'CANCEL_TRANSLATE', requestId: 'caption-request-1' });
    check('cancel: active request aborts', cancelled && cancelled.ok === true, cancelled);
    check('cancel: provider signal becomes aborted',
        capturedOptions && capturedOptions.options.signal.aborted === true);

    const response = await pending;
    await flush();
    check('translate: aborted request responds with an error',
        response && response.error === 'Translation aborted', response);
    check('translate: aborted request is not retried or sent through fallbacks',
        postJsonCalls === 1, postJsonCalls);
    check('translate: cancellation is not logged as a background error',
        consoleErrors.length === 0, consoleErrors);

    const again = await send({ type: 'CANCEL_TRANSLATE', requestId: 'caption-request-1' });
    check('cancel: completed request no longer accepts cancellation',
        again && again.ok === false, again);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
