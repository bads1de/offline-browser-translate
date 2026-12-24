// Unit tests for content/startup.js and content/captions.js.
// Verifies double-injection guard, initial GET_SETTINGS hydration, storage
// onChanged live sync, caption bridge wiring, and caption mode/style helpers.
// Run: node tests/content-startup-captions-test.mjs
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

console.log('1. content/captions.js (LctBridge & caption helper glue):');
{
    const calls = {
        send: [],
        toast: [],
        setMode: [],
        setStyle: [],
        resetPosition: [],
        setPrefetch: [],
        setAutoEnable: [],
        rebuild: []
    };
    const ctx = {
        browserAPI: {
            runtime: {
                sendMessage: (m) => { calls.send.push(m); return Promise.resolve({ ok: true }); }
            }
        },
        showToast: (text) => calls.toast.push(text),
        Object
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('content/captions.js'), ctx);

    // Without LctCaptionSession attached yet: safe fallbacks
    check('applyCaptionMode normalizes unknown mode to replace',
        ctx.applyCaptionMode('bilingual') === 'bilingual'
        && ctx.applyCaptionMode('anything') === 'replace');
    check('applyCaptionStyle maps youtubeCaption* and short keys without session',
        ctx.applyCaptionStyle(null) === null
        && ctx.applyCaptionStyle({ youtubeCaptionFontScale: 1.2, bgOpacity: 0.7 }).fontScale === 1.2
        && ctx.applyCaptionStyle({ youtubeCaptionOffsetX: 10, youtubeCaptionOffsetY: -5 }).offsetY === -5);
    check('resetCaptionPosition returns zero offset when session is absent',
        ctx.resetCaptionPosition().offsetX === 0 && ctx.resetCaptionPosition().offsetY === 0);

    // Attach LctCaptionSession and verify delegation
    ctx.LctCaptionSession = {
        setMode: (m) => calls.setMode.push(m),
        setStyle: (s) => { calls.setStyle.push(s); return s; },
        resetPosition: (opts) => { calls.resetPosition.push(opts); return { offsetX: 0, offsetY: 0 }; },
        setPrefetchSeconds: (sec) => { calls.setPrefetch.push(sec); return sec; },
        setAutoEnable: (en, lang) => { calls.setAutoEnable.push({ en, lang }); return en; },
        rebuildForLanguage: (lang) => calls.rebuild.push(lang)
    };

    await ctx.LctBridge.send({ type: 'PING' });
    ctx.LctBridge.toast('Hello');
    ctx.applyCaptionMode('bilingual');
    ctx.applyCaptionStyle({ youtubeCaptionFontScale: 1.5, youtubeCaptionBgOpacity: 0.8 });
    ctx.resetCaptionPosition();
    ctx.applyCaptionPrefetch(45);
    ctx.applyCaptionAutoEnable(1, 'ja');
    ctx.rebuildCaptionSessionForLanguage('fr');

    check('LctBridge and helpers delegate cleanly to runtime, toast, and LctCaptionSession',
        calls.send.length === 1 && calls.send[0].type === 'PING'
        && calls.toast[0] === 'Hello'
        && calls.setMode[0] === 'bilingual'
        && calls.setStyle[0].fontScale === 1.5 && calls.setStyle[0].bgOpacity === 0.8
        && calls.resetPosition[0].persist === false && calls.resetPosition[0].notify === false
        && calls.setPrefetch[0] === 45
        && calls.setAutoEnable[0].en === true && calls.setAutoEnable[0].lang === 'ja'
        && calls.rebuild[0] === 'fr', calls);
}

console.log('2. content/startup.js (hydration, double-inject guard, live storage sync):');
{
    let storageListener = null;
    let captionActive = true;
    const calls = {
        captionMode: [],
        captionStyle: [],
        captionPrefetch: [],
        captionAutoEnable: [],
        bilingualStyle: [],
        compose: [],
        autoTranslate: [],
        updateFloatingBtnTitle: 0,
        hideFloatingBtn: 0,
        rebuildLang: []
    };

    const initialSettings = {
        debug: true,
        targetLanguage: 'ja',
        sourceLanguage: 'en',
        showGlow: false,
        maxConcurrentRequests: 99, // should clamp to 32
        youtubeCaptionMode: 'bilingual',
        youtubeCaptionPrefetchSeconds: 30,
        youtubeCaptionAutoEnable: true,
        pageTranslationMode: 'bilingual',
        bilingualStyle: 'subtle',
        floatingButton: true,
        hoverTranslateEnabled: true,
        hoverTranslateKey: 'Alt'
    };

    const ctx = {
        Math,
        Error,
        Promise,
        debugEnabled: false,
        currentTargetLanguage: 'en',
        currentSourceLanguage: 'auto',
        showGlow: true,
        maxConcurrentRequests: 4,
        pageTranslationMode: 'replace',
        floatingButtonEnabled: false,
        hoverTranslateEnabled: false,
        hoverTranslateKey: 'Shift',
        browserAPI: {
            runtime: {
                sendMessage: async (m) => (m.type === 'GET_SETTINGS' ? { settings: initialSettings } : {})
            },
            storage: {
                onChanged: {
                    addListener(fn) { storageListener = fn; }
                }
            }
        },
        applyCaptionMode: (m) => calls.captionMode.push(m),
        applyCaptionStyle: (s) => calls.captionStyle.push(s),
        applyCaptionPrefetch: (s) => calls.captionPrefetch.push(s),
        applyCaptionAutoEnable: (en, lang) => calls.captionAutoEnable.push({ en, lang }),
        applyBilingualStyle: (st) => calls.bilingualStyle.push(st),
        configureComposeTranslation: (s) => calls.compose.push(s),
        maybeAutoTranslatePage: (s) => calls.autoTranslate.push(s),
        updateFloatingBtnTitle: () => { calls.updateFloatingBtnTitle++; },
        hideFloatingBtn: () => { calls.hideFloatingBtn++; },
        captionSession: () => ({ status: () => ({ enabled: captionActive }) }),
        rebuildCaptionSessionForLanguage: (l) => calls.rebuildLang.push(l)
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('content/startup.js'), ctx);

    // Wait for GET_SETTINGS promise resolution
    await new Promise(r => setTimeout(r, 0));

    check('initial GET_SETTINGS hydrates state and clamps maxConcurrentRequests to 32',
        ctx.debugEnabled === true
        && ctx.currentTargetLanguage === 'ja'
        && ctx.currentSourceLanguage === 'en'
        && ctx.showGlow === false
        && ctx.maxConcurrentRequests === 32
        && ctx.pageTranslationMode === 'bilingual'
        && ctx.floatingButtonEnabled === true
        && ctx.hoverTranslateEnabled === true
        && ctx.hoverTranslateKey === 'Alt'
        && calls.captionMode[0] === 'bilingual'
        && calls.captionPrefetch[0] === 30
        && calls.bilingualStyle[0] === 'subtle'
        && calls.compose.length === 1
        && calls.autoTranslate.length === 1);

    // Double injection throws guard error
    let dupError = null;
    try {
        vm.runInContext(read('content/startup.js'), ctx);
    } catch (e) {
        dupError = e.message;
    }
    check('duplicate injection of content/startup.js throws startup already wired',
        dupError === 'startup already wired', dupError);

    // Non-local storage changes are ignored
    storageListener({ settings: { newValue: { targetLanguage: 'es' } } }, 'sync');
    check('storage.onChanged ignores non-local area', ctx.currentTargetLanguage === 'ja');

    // Local storage update syncs language, rebuilds active caption session, hides floating button, clamps min concurrency
    storageListener({
        settings: {
            newValue: {
                targetLanguage: 'fr',
                maxConcurrentRequests: 0,
                floatingButton: false,
                youtubeCaptionFontScale: 1.3,
                youtubeCaptionAutoEnable: false
            }
        }
    }, 'local');

    check('storage.onChanged updates language, rebuilds active caption session, hides floating button, and clamps concurrency to 1',
        ctx.currentTargetLanguage === 'fr'
        && ctx.maxConcurrentRequests === 1
        && ctx.floatingButtonEnabled === false
        && calls.updateFloatingBtnTitle === 1
        && calls.rebuildLang[0] === 'fr'
        && calls.hideFloatingBtn === 1
        && calls.captionStyle.length === 2,
        { lang: ctx.currentTargetLanguage, conc: ctx.maxConcurrentRequests, calls });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
