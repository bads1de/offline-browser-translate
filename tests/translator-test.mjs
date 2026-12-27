// Unit tests for translator/translator.js, translator/translator.html, and translator/i18n.js.
// Covers model auto-selection, pinnedLanguages setting support, chunked long-text
// translation via LctComposeSplit, cancellation, and HTML/i18n wiring.
// Run: node tests/translator-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS', name); }
    else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

function makeEl(tag = 'div') {
    const el = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        value: '',
        hidden: false,
        disabled: false,
        dataset: {},
        style: {},
        children: [],
        listeners: {},
        classList: {
            add: () => {},
            remove: () => {},
            contains: () => false,
            toggle: () => {}
        },
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        querySelector(sel) {
            if (sel === '.translated-text') {
                return this.children.find(c => c.className === 'translated-text') || null;
            }
            if (sel === '.btn-text') return this._btnText || (this._btnText = makeEl('span'));
            if (sel === '.btn-loading') return this._btnLoading || (this._btnLoading = makeEl('span'));
            if (sel === '.status-dot') return this._statusDot || (this._statusDot = makeEl('span'));
            return null;
        },
        querySelectorAll() { return []; },
        addEventListener(type, fn) {
            (this.listeners[type] = this.listeners[type] || []).push(fn);
        },
        focus() {}
    };
    return el;
}

function boot({ sendMessage, pinnedLanguages = [], sourceLang = 'en', targetLang = 'ja' } = {}) {
    const byId = new Map();
    const getEl = id => {
        if (!byId.has(id)) byId.set(id, makeEl());
        return byId.get(id);
    };
    // Ensure .translated-text check works cleanly when setting textContent = ''
    const origTargetOutput = makeEl('div');
    Object.defineProperty(origTargetOutput, 'textContent', {
        get() { return this.children.map(c => c.textContent).join(''); },
        set(v) { if (v === '') this.children = []; else this._text = v; }
    });
    byId.set('targetOutput', origTargetOutput);

    const toasts = [];
    const sent = [];

    const document = {
        documentElement: { setAttribute: () => {} },
        getElementById: getEl,
        createElement: tag => makeEl(tag),
        addEventListener: () => {}
    };

    const runtimeMock = {
        runtime: {
            sendMessage: async msg => {
                sent.push(msg);
                if (sendMessage) return sendMessage(msg, sent.length);
                return { translations: [{ id: 0, text: 'ok' }] };
            }
        }
    };

    const ctx = {
        window: {},
        document,
        localStorage: { getItem: () => null, setItem: () => {} },
        navigator: { language: 'en' },
        console: { log() {}, error() {}, warn() {} },
        setTimeout,
        clearTimeout,
        requestAnimationFrame: fn => fn(),
        URL,
        Intl,
        chrome: runtimeMock,
        browser: runtimeMock,
        SettingsClient: {
            createSettingsClient: () => ({
                load: async defs => ({ ...defs }),
                save: async s => s
            })
        },
        createToast: () => (msg, type) => toasts.push({ msg, type }),
        t: (key, vars) => 't:' + key + (vars
            ? '|' + Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(',')
            : ''),
        setUiLanguage: () => {},
        applyI18nStatic: () => {},
        uiLanguageFromSettings: () => 'en'
    };
    ctx.window = ctx;

    vm.createContext(ctx);
    vm.runInContext(read('settings/defaults.js'), ctx);
    vm.runInContext(read('languages.js'), ctx);
    vm.runInContext(read('compose/split.js'), ctx);
    vm.runInContext(read('translate-client.js'), ctx);
    vm.runInContext(read('components/provider-status.js'), ctx);
    vm.runInContext(read('translator/translator.js'), ctx);

    vm.runInContext(`
        selectedModel = 'test-model';
        sourceLanguage = ${JSON.stringify(sourceLang)};
        targetLanguage = ${JSON.stringify(targetLang)};
        currentSettings = { ...DEFAULT_SETTINGS, pinnedLanguages: ${JSON.stringify(pinnedLanguages)} };
    `, ctx);

    return { ctx, byId, sent, toasts, run: code => vm.runInContext(code, ctx) };
}

console.log('Translator page:');

// 1. Model auto-selection priority aligns with detectRequestFormat()
{
    const h = boot();
    const pick = models => h.run(`autoSelectModel(${JSON.stringify(models)})`);

    check('prefers PLaMo via detectRequestFormat',
        pick([{ id: 'llama3:8b' }, { id: 'pfnet/plamo-3-translate-0.8b-GGUF' }])?.id === 'pfnet/plamo-3-translate-0.8b-GGUF');
    check('prefers Hunyuan-MT via detectRequestFormat',
        pick([{ id: 'qwen3' }, { id: 'tencent.hunyuan-mt-7b' }])?.id === 'tencent.hunyuan-mt-7b');
    check('prefers TranslateGemma via detectRequestFormat',
        pick([{ id: 'qwen3' }, { id: 'translategemma-4b-it' }])?.id === 'translategemma-4b-it');
    check('falls back to *translat* name if format is default',
        pick([{ id: 'qwen3' }, { id: 'my-translator-v1' }])?.id === 'my-translator-v1');
    check('falls back to first model when no match',
        pick([{ id: 'qwen3' }, { id: 'gemma3' }])?.id === 'qwen3');
    check('returns null for empty list', pick([]) === null);
}

// 2. Pinned languages from settings.pinnedLanguages
{
    const h = boot({ pinnedLanguages: ['ja', 'invalid-xx', 'ja', 'fr'] });
    h.run("buildLanguageSelector('target')");
    const targetChips = h.byId.get('targetLangPinned').children.map(c => c.dataset.code);
    check('uses valid deduplicated pinnedLanguages from settings',
        JSON.stringify(targetChips) === JSON.stringify(['ja', 'fr']), targetChips);

    h.run("buildLanguageSelector('source')");
    const sourceChips = h.byId.get('sourceLangPinned').children.map(c => c.dataset.code);
    check('source selector keeps auto chip before pinnedLanguages',
        JSON.stringify(sourceChips) === JSON.stringify(['auto', 'ja', 'fr']), sourceChips);

    const hDefault = boot({ pinnedLanguages: [] });
    hDefault.run("buildLanguageSelector('target')");
    const defChips = hDefault.byId.get('targetLangPinned').children.map(c => c.dataset.code);
    check('empty pinnedLanguages falls back to defaults',
        JSON.stringify(defChips) === JSON.stringify(['en', 'es', 'fr', 'de', 'zh', 'ja']), defChips);
}

// 3. Short text translation preserves existing whitespace / CJK behavior
{
    const h = boot({
        sourceLang: 'ja',
        targetLang: 'en',
        sendMessage: async () => ({ translations: [{ id: 0, text: 'Hello' }] })
    });
    h.byId.get('sourceText').value = '  こんにちは';
    await h.run('translateText()');
    check('short text sends 1 TRANSLATE request with silentPartials',
        h.sent.length === 1 && h.sent[0].silentPartials === true, h.sent);
    check('short text keeps leading space and CJK trailing space',
        h.byId.get('targetOutput').textContent === '  Hello ',
        JSON.stringify(h.byId.get('targetOutput').textContent));
}

// 4. Long text translation splits with LctComposeSplit and restores separators
{
    const progressTexts = [];
    const h = boot({
        sourceLang: 'ja',
        targetLang: 'en',
        sendMessage: async (msg, n) => {
            progressTexts.push(h.byId.get('translateLoadingText').textContent);
            return { translations: [{ id: 0, text: `PART_${n}` }] };
        }
    });
    const draft = 'あ'.repeat(2500) + '\n\n' + 'い'.repeat(1500);
    h.byId.get('sourceText').value = draft;
    await h.run('translateText()');

    check('long text splits into 2 sequential TRANSLATE requests',
        h.sent.length === 2
        && h.sent[0].texts[0].text === 'あ'.repeat(2500)
        && h.sent[1].texts[0].text === 'い'.repeat(1500),
        h.sent.map(m => m.texts[0].text.length));
    check('shows chunk progress during multi-chunk translation',
        progressTexts[0] === 't:translate.progress|done=0,total=2'
        && progressTexts[1] === 't:translate.progress|done=1,total=2',
        progressTexts);
    check('restores separator between translated chunks',
        h.byId.get('targetOutput').textContent === 'PART_1\n\nPART_2 ',
        JSON.stringify(h.byId.get('targetOutput').textContent));
}

// 5. Error in chunk 2 reports error and resets isTranslating
{
    const h = boot({
        sendMessage: async (_msg, n) => {
            if (n === 2) return { error: 'Server error' };
            return { translations: [{ id: 0, text: 'OK1' }] };
        }
    });
    h.byId.get('sourceText').value = 'a'.repeat(2500) + '\n\n' + 'b'.repeat(1500);
    await h.run('translateText()');
    check('resets isTranslating on chunk error', h.run('isTranslating') === false);
    check('shows error prefix in output on chunk failure',
        h.byId.get('targetOutput').textContent.includes('t:error.prefix|message=Server error'),
        h.byId.get('targetOutput').textContent);
}

// 6. Cancellation stops subsequent chunks and ignores stale response
{
    let releaseFirst;
    const h = boot({
        sendMessage: () => new Promise(resolve => {
            releaseFirst = resolve;
        })
    });
    h.byId.get('sourceText').value = 'a'.repeat(2500) + '\n\n' + 'b'.repeat(1500);
    const pending = h.run('translateText()');
    await new Promise(r => setTimeout(r, 10));

    check('cancelBtn is shown while translating', h.byId.get('cancelBtn').hidden === false);
    h.run('cancelTranslation()');
    check('cancelTranslation resets isTranslating', h.run('isTranslating') === false);
    check('cancelTranslation hides cancelBtn', h.byId.get('cancelBtn').hidden === true);
    check('cancelTranslation shows cancelled toast',
        h.toasts.some(t => t.msg === 't:toast.cancelled'), h.toasts);

    releaseFirst({ translations: [{ id: 0, text: 'LATE_RESULT' }] });
    await pending;

    check('does not send chunk 2 after cancellation', h.sent.length === 1, h.sent.length);
    check('does not apply late result after cancellation',
        !h.byId.get('targetOutput').textContent.includes('LATE_RESULT'),
        h.byId.get('targetOutput').textContent);
}

// 6b. clearSource() and swapLanguages() silently cancel an in-flight translation
{
    let releaseFirst;
    const h = boot({
        sendMessage: (_msg, n) => (n === 1
            ? new Promise(resolve => { releaseFirst = resolve; })
            : Promise.resolve({ translations: [{ id: 0, text: 'CHUNK2' }] }))
    });
    h.byId.get('sourceText').value = 'a'.repeat(2500) + '\n\n' + 'b'.repeat(1500);
    const pending = h.run('translateText()');
    await new Promise(r => setTimeout(r, 10));

    h.run('clearSource()');
    check('clearSource resets isTranslating silently',
        h.run('isTranslating') === false && !h.toasts.some(t => t.msg === 't:toast.cancelled'),
        h.toasts);
    releaseFirst({ translations: [{ id: 0, text: 'STALE_AFTER_CLEAR' }] });
    await pending;
    check('clearSource stops chunk 2 and ignores stale result',
        h.sent.length === 1 && !h.byId.get('targetOutput').textContent.includes('STALE_AFTER_CLEAR'),
        { sent: h.sent.length, out: h.byId.get('targetOutput').textContent });
}
{
    let releaseFirst;
    const h = boot({
        sourceLang: 'en',
        targetLang: 'ja',
        sendMessage: (_msg, n) => (n === 1
            ? new Promise(resolve => { releaseFirst = resolve; })
            : Promise.resolve({ translations: [{ id: 0, text: 'CHUNK2' }] }))
    });
    h.byId.get('sourceText').value = 'a'.repeat(2500) + '\n\n' + 'b'.repeat(1500);
    const pending = h.run('translateText()');
    await new Promise(r => setTimeout(r, 10));

    h.run('swapLanguages()');
    check('swapLanguages resets isTranslating silently',
        h.run('isTranslating') === false && !h.toasts.some(t => t.msg === 't:toast.cancelled'),
        h.toasts);
    releaseFirst({ translations: [{ id: 0, text: 'STALE_AFTER_SWAP' }] });
    await pending;
    check('swapLanguages stops chunk 2 and ignores stale result',
        h.sent.length === 1 && !h.byId.get('targetOutput').textContent.includes('STALE_AFTER_SWAP'),
        { sent: h.sent.length, out: h.byId.get('targetOutput').textContent });
}

// 6c. checkStatus renders the shared resolveProviderStatus decision
{
    const h = boot({
        sendMessage: msg => (msg.type === 'DETECT_PROVIDERS'
            ? { ollama: true, lmstudio: true }
            : { translations: [{ id: 0, text: 'ok' }] })
    });
    await h.run('checkStatus()');
    const dot = h.byId.get('statusIndicator').querySelector('.status-dot');
    check('checkStatus marks the dot connected when a provider answers',
        dot.className === 'status-dot connected', dot.className);
    check('checkStatus lists both connected providers',
        h.byId.get('statusText').textContent === 'Ollama + LMStudio',
        h.byId.get('statusText').textContent);
}
{
    const h = boot({
        sendMessage: msg => (msg.type === 'DETECT_PROVIDERS'
            ? { ollama: false, lmstudio: false, lmstudio_blocked: true }
            : { translations: [{ id: 0, text: 'ok' }] })
    });
    h.run("selectedModelProvider = 'lmstudio'");
    await h.run('checkStatus()');
    check('checkStatus shows the CORS-blocked state for the selected provider',
        h.byId.get('statusText').textContent === 't:status.corsBlocked'
        && h.byId.get('statusIndicator').title === 't:status.title.corsLmstudio',
        { text: h.byId.get('statusText').textContent, title: h.byId.get('statusIndicator').title });
}

// 7. HTML & i18n wiring
{
    const html = read('translator/translator.html');
    const splitIdx = html.indexOf('../compose/split.js');
    const transIdx = html.indexOf('translator.js');
    check('translator.html loads ../compose/split.js before translator.js',
        splitIdx !== -1 && transIdx !== -1 && splitIdx < transIdx);
    check('translator.html has #cancelBtn', html.includes('id="cancelBtn"'));
    check('translator.html has #translateLoadingText', html.includes('id="translateLoadingText"'));

    const i18nCtx = vm.createContext({
        i18nRegister: (ns, dict) => { i18nCtx._dict = dict; },
        i18nUse: () => {},
        applyI18nStatic: () => {}
    });
    vm.runInContext(read('translator/i18n.js'), i18nCtx);
    for (const lang of ['en', 'ja']) {
        for (const key of ['translate.cancel', 'translate.progress', 'toast.cancelled']) {
            check(`translator/i18n.js (${lang}) defines ${key}`,
                typeof i18nCtx._dict?.[lang]?.[key] === 'string' && i18nCtx._dict[lang][key].length > 0);
        }
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
