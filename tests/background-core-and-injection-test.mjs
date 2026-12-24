// Unit tests for background/core.js (LctBgCore) and background/content-injection.js (LctBgContent).
// Browser-free: stubs chrome/browser APIs in Node vm.
// Run: node tests/background-core-and-injection-test.mjs
import vm from 'node:vm';
import { read } from './background-source.mjs';

let pass = 0, fail = 0;
function check(name, condition, detail) {
    if (condition) {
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
// 1. background/core.js (LctBgCore)
// ============================================================================
console.log('1. background/core.js (LctBgCore):');
{
    const logs = [];
    const warns = [];
    const tabMessages = [];
    const ctx = {
        console: {
            log: (...a) => logs.push(a.join(' ')),
            warn: (...a) => warns.push(a.join(' '))
        },
        chrome: {
            tabs: {
                sendMessage(tabId, msg, opts) {
                    tabMessages.push({ tabId, msg, opts });
                    if (tabId === 999) return Promise.reject(new Error('tab closed'));
                    return Promise.resolve({ ok: true });
                }
            }
        },
        Math,
        Object,
        Promise
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('hash.js'), ctx);
    vm.runInContext(read('background/core.js'), ctx);

    const core = ctx.LctBgCore;

    // Debug gating
    core.debugLog('hidden');
    core.debugWarn('hidden-warn');
    check('debugLog/debugWarn stay silent while debug is disabled',
        logs.length === 0 && warns.length === 0);

    core.setDebug(true);
    core.debugLog('visible');
    core.debugWarn('visible-warn');
    check('debugLog/debugWarn emit once setDebug(true) is called',
        logs.length === 1 && logs[0] === 'visible' && warns.length === 1 && warns[0] === 'visible-warn');

    // perfMark rounding + __perfTrace recording
    core.perfMark('llm.batch', 123.456, { n: 5 });
    check('perfMark records rounded ms and extra fields to globalThis.__perfTrace',
        Array.isArray(ctx.__perfTrace)
        && ctx.__perfTrace.length === 1
        && ctx.__perfTrace[0].label === 'llm.batch'
        && ctx.__perfTrace[0].ms === 123.5
        && ctx.__perfTrace[0].n === 5, ctx.__perfTrace);

    // hashString uses LctHash.cyrb53 and returns compact base36 token
    const tok1 = core.hashString('prompt-v1');
    const tok2 = core.hashString('prompt-v2');
    check('hashString produces stable base36 tokens that differ across inputs',
        /^[0-9a-z]+$/.test(tok1) && tok1 === core.hashString('prompt-v1') && tok1 !== tok2, { tok1, tok2 });

    // makePartialReporter
    check('makePartialReporter returns null without a numeric sender.tab.id',
        core.makePartialReporter(null) === null
        && core.makePartialReporter({}) === null
        && core.makePartialReporter({ tab: {} }) === null);

    const repTop = core.makePartialReporter({ tab: { id: 7 } });
    repTop({ id: 0, text: 'こんにちは' });
    const repFrame = core.makePartialReporter({ tab: { id: 7 }, frameId: 3 });
    repFrame({ id: 1, text: '世界' });
    check('makePartialReporter sends PARTIAL_TRANSLATION with optional frameId',
        tabMessages.length === 2
        && tabMessages[0].tabId === 7 && tabMessages[0].opts === undefined
        && tabMessages[0].msg.type === 'PARTIAL_TRANSLATION'
        && tabMessages[0].msg.translations[0].text === 'こんにちは'
        && tabMessages[1].opts && tabMessages[1].opts.frameId === 3, tabMessages);

    // Rejected sendMessage (closed tab) must not throw
    const repClosed = core.makePartialReporter({ tab: { id: 999 } });
    let threw = false;
    try {
        repClosed({ id: 2, text: 'ignored' });
        await Promise.resolve();
    } catch (_) {
        threw = true;
    }
    check('makePartialReporter swallows tab-closed rejection cleanly', !threw);
}

// ============================================================================
// 2. background/content-injection.js (LctBgContent)
// ============================================================================
console.log('2. background/content-injection.js (LctBgContent):');
{
    function createInjectionHarness({
        settings = {},
        registerFail = false,
        hasUpdateApi = true,
        sendBehavior = async () => ({ ok: true }),
        executeScriptBehavior = async () => [{ result: null }]
    } = {}) {
        const calls = {
            register: [],
            update: [],
            unregister: [],
            executeScript: [],
            sendMessage: []
        };
        let currentSettings = { ...settings };

        const scripting = {
            async registerContentScripts(defs) {
                calls.register.push(defs);
                if (registerFail && calls.register.length === 1) {
                    throw new Error('Duplicate script ID');
                }
            },
            async unregisterContentScripts(arg) {
                calls.unregister.push(arg);
            },
            async executeScript(arg) {
                calls.executeScript.push(arg);
                return executeScriptBehavior(arg);
            }
        };
        if (hasUpdateApi) {
            scripting.updateContentScripts = async (defs) => {
                calls.update.push(defs);
            };
        }

        const ctx = {
            console,
            setTimeout: (fn) => { fn(); return 1; },
            Promise,
            Array,
            String,
            LctBgCore: {
                browserAPI: {
                    scripting,
                    tabs: {
                        async sendMessage(tabId, msg, opts) {
                            calls.sendMessage.push({ tabId, msg, opts });
                            return sendBehavior(tabId, msg, opts, calls.sendMessage.length);
                        }
                    }
                },
                debugLog() {}
            },
            LctBgSettings: {
                async getSettings() { return currentSettings; }
            }
        };
        ctx.self = ctx;
        ctx.globalThis = ctx;
        vm.createContext(ctx);
        vm.runInContext(read('background/content-injection.js'), ctx);

        return {
            api: ctx.LctBgContent,
            calls,
            setSettings(s) { currentSettings = { ...s }; }
        };
    }

    // needsContentScript union logic
    const h = createInjectionHarness();
    check('needsContentScript is false when all proactive features are disabled',
        h.api.needsContentScript({}) === false && h.api.needsContentScript(null) === false);
    check('needsContentScript is true if any one proactive feature is enabled',
        ['floatingButton', 'hoverTranslateEnabled', 'autoTranslatePages', 'composeTranslationEnabled', 'youtubeCaptionAutoEnable']
            .every(k => h.api.needsContentScript({ [k]: true }) === true));

    // syncContentScriptRegistration: register -> update fallback -> unregister
    const hReg = createInjectionHarness({ settings: { floatingButton: true } });
    const regOk = await hReg.api.syncContentScriptRegistration();
    check('syncContentScriptRegistration registers script when needed',
        regOk === true && hReg.calls.register.length === 1
        && hReg.calls.register[0][0].id === 'llm-translator-content');

    const hUpd = createInjectionHarness({ settings: { hoverTranslateEnabled: true }, registerFail: true, hasUpdateApi: true });
    const updOk = await hUpd.api.syncContentScriptRegistration();
    check('syncContentScriptRegistration falls back to updateContentScripts when already registered',
        updOk === true && hUpd.calls.register.length === 1 && hUpd.calls.update.length === 1);

    const hReReg = createInjectionHarness({ settings: { autoTranslatePages: true }, registerFail: true, hasUpdateApi: false });
    const reRegOk = await hReReg.api.syncContentScriptRegistration();
    check('syncContentScriptRegistration unregisters then re-registers when updateContentScripts is absent',
        reRegOk === true && hReReg.calls.unregister.length === 1 && hReReg.calls.register.length === 2);

    const hOff = createInjectionHarness({ settings: {} });
    const offOk = await hOff.api.syncContentScriptRegistration();
    check('syncContentScriptRegistration unregisters and returns false when no feature needs it',
        offOk === false && hOff.calls.unregister.length === 1 && hOff.calls.register.length === 0);

    // resolveSourceLanguage: explicit setting skips scripting, 'auto' probes page/frame
    const hLangExplicit = createInjectionHarness();
    const explicitLang = await hLangExplicit.api.resolveSourceLanguage(10, { sourceLanguage: 'de' });
    check('resolveSourceLanguage returns explicit sourceLanguage without executeScript',
        explicitLang === 'de' && hLangExplicit.calls.executeScript.length === 0);

    const hLangFrame = createInjectionHarness({
        executeScriptBehavior: async (arg) => {
            if (arg.target.frameIds && arg.target.frameIds[0] === 5) return [{ result: null }];
            return [{ result: 'fr' }];
        }
    });
    const frameFallback = await hLangFrame.api.resolveSourceLanguage(10, { sourceLanguage: 'auto' }, 5);
    check('resolveSourceLanguage falls back from subframe to top-level page language',
        frameFallback === 'fr' && hLangFrame.calls.executeScript.length === 2, { frameFallback, calls: hLangFrame.calls.executeScript.length });

    // sendToContent: injects CONTENT_SCRIPTS on first failure and retries
    const hSend = createInjectionHarness({
        sendBehavior: async (_tabId, _msg, _opts, attempt) => {
            if (attempt <= 2) throw new Error('Could not establish connection. Receiving end does not exist.');
            return { delivered: true };
        }
    });
    const sendRes = await hSend.api.sendToContent(42, { type: 'START_TRANSLATION' }, { frameId: 2 });
    check('sendToContent injects CONTENT_SCRIPTS into target frame and succeeds on retry',
        sendRes && sendRes.delivered === true
        && hSend.calls.executeScript.length === 1
        && hSend.calls.executeScript[0].target.frameIds[0] === 2
        && hSend.calls.sendMessage.length === 3, { sendRes, exec: hSend.calls.executeScript.length, sends: hSend.calls.sendMessage.length });

    // sendToContent: non-connection error on retry throws immediately without 10 retries
    const hNonConn = createInjectionHarness({
        sendBehavior: async (_tabId, _msg, _opts, attempt) => {
            if (attempt === 1) throw new Error('Receiving end does not exist');
            throw new Error('Unexpected permission error');
        }
    });
    let nonConnErr = null;
    try {
        await hNonConn.api.sendToContent(42, { type: 'PING' });
    } catch (e) {
        nonConnErr = e.message;
    }
    check('sendToContent stops retrying immediately on non-connection errors',
        nonConnErr === 'Unexpected permission error' && hNonConn.calls.sendMessage.length === 2,
        { nonConnErr, sends: hNonConn.calls.sendMessage.length });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
