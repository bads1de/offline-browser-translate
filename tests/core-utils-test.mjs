// Unit tests for shared root utilities: hash.js, translate-client.js, and i18n.js.
// Browser-free: runs each classic script inside a minimal Node vm context.
// Run: node tests/core-utils-test.mjs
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
// 1. hash.js (LctHash.cyrb53)
// ============================================================================
console.log('1. hash.js (LctHash.cyrb53):');
{
    const ctx = { Math, String };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('hash.js'), ctx);

    const { cyrb53 } = ctx.LctHash;
    const h1 = cyrb53('Hello world');
    const h2 = cyrb53('Hello world');
    const h3 = cyrb53('Hello world!');
    check('cyrb53 is deterministic for identical input',
        Array.isArray(h1) && h1.length === 2 && h1[0] === h2[0] && h1[1] === h2[1], h1);
    check('cyrb53 returns unsigned 32-bit integers in both lanes',
        Number.isInteger(h1[0]) && h1[0] >= 0 && h1[0] <= 0xffffffff
        && Number.isInteger(h1[1]) && h1[1] >= 0 && h1[1] <= 0xffffffff, h1);
    check('cyrb53 distinguishes similar strings',
        h1[0] !== h3[0] || h1[1] !== h3[1], { h1, h3 });

    const hEmpty = cyrb53('');
    const hNull = cyrb53(null);
    const hUndef = cyrb53(undefined);
    check('cyrb53 normalizes null and undefined to empty string',
        hEmpty[0] === hNull[0] && hEmpty[1] === hNull[1]
        && hEmpty[0] === hUndef[0] && hEmpty[1] === hUndef[1], { hEmpty, hNull, hUndef });

    const hJa1 = cyrb53('こんにちは世界🌍');
    const hJa2 = cyrb53('こんにちは世界🌎');
    check('cyrb53 handles Unicode and distinguishes surrogate pairs',
        hJa1[0] !== hJa2[0] || hJa1[1] !== hJa2[1], { hJa1, hJa2 });

    // Double-load guard preserves existing reference
    const refBefore = ctx.LctHash;
    vm.runInContext(read('hash.js'), ctx);
    check('double-loading hash.js keeps existing LctHash reference', ctx.LctHash === refBefore);
}

// ============================================================================
// 2. translate-client.js (LctTranslateClient)
// ============================================================================
console.log('2. translate-client.js (LctTranslateClient):');
{
    const ctx = { Error, Array, Promise };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('translate-client.js'), ctx);

    const client = ctx.LctTranslateClient;

    // translate(): default silentPartials=true and optional fields forwarding
    const sent = [];
    const sendOk = async (msg) => {
        sent.push(msg);
        return { translations: [{ id: 0, text: 'こんにちは' }], fromCache: 1, total: 1 };
    };
    const res = await client.translate(sendOk, [{ id: 0, text: 'Hello' }], {
        targetLanguage: 'ja',
        sourceLanguage: 'en',
        priority: 'high',
        requestId: 'req-42'
    });
    check('translate sends expected message shape and preserves extra response fields',
        sent.length === 1
        && sent[0].type === 'TRANSLATE'
        && sent[0].targetLanguage === 'ja'
        && sent[0].sourceLanguage === 'en'
        && sent[0].silentPartials === true
        && sent[0].priority === 'high'
        && sent[0].requestId === 'req-42'
        && res.fromCache === 1 && res.total === 1, { sent: sent[0], res });

    // translate(): silentPartials=false omits silentPartials flag
    sent.length = 0;
    await client.translate(sendOk, [{ id: 0, text: 'Hi' }], {
        targetLanguage: 'ja',
        silentPartials: false
    });
    check('translate omits silentPartials when explicitly false and omits unset optionals',
        !('silentPartials' in sent[0]) && !('priority' in sent[0]) && !('requestId' in sent[0]), sent[0]);

    // translate(): undefined response (asleep worker) throws stable error
    let asleepErr = null;
    try {
        await client.translate(async () => undefined, [{ id: 0, text: 'Hi' }]);
    } catch (e) {
        asleepErr = e.message;
    }
    check('translate throws on empty response (worker asleep)',
        asleepErr === 'No response from background (worker asleep?)', asleepErr);

    // translate(): response.error throws that message
    let respErr = null;
    try {
        await client.translate(async () => ({ error: 'Model not loaded' }), [{ id: 0, text: 'Hi' }]);
    } catch (e) {
        respErr = e.message;
    }
    check('translate throws response.error when present',
        respErr === 'Model not loaded', respErr);

    // cancel(): falsy requestId returns false without sending
    let cancelCalls = 0;
    const cEmpty = await client.cancel(async () => { cancelCalls++; return { ok: true }; }, '');
    check('cancel returns false without calling send when requestId is empty',
        cEmpty === false && cancelCalls === 0);

    // cancel(): true on { ok: true }, false on { ok: false }, false on throw
    const cOk = await client.cancel(async (m) => ({ ok: m.type === 'CANCEL_TRANSLATE' && m.requestId === 'r1' }), 'r1');
    const cNo = await client.cancel(async () => ({ ok: false }), 'r2');
    const cThrow = await client.cancel(async () => { throw new Error('disconnected'); }, 'r3');
    check('cancel returns boolean for ok / not-ok / rejected send',
        cOk === true && cNo === false && cThrow === false, { cOk, cNo, cThrow });

    // firstTranslation(): matches id, falls back to first, rejects error/blank/missing
    const multi = {
        translations: [
            { id: 'a', text: 'Alpha' },
            { id: 'b', text: 'Beta' }
        ]
    };
    check('firstTranslation picks matching id',
        client.firstTranslation(multi, 'b').text === 'Beta');
    check('firstTranslation picks first entry when id is omitted',
        client.firstTranslation(multi).text === 'Alpha');
    check('firstTranslation falls back to first entry when id is not found',
        client.firstTranslation(multi, 'missing').text === 'Alpha');

    let itemErr = null;
    try {
        client.firstTranslation({ translations: [{ id: 0, error: 'Context exceeded' }] }, 0);
    } catch (e) {
        itemErr = e.message;
    }
    check('firstTranslation throws item-level error message',
        itemErr === 'Context exceeded', itemErr);

    let blankErr = null;
    try {
        client.firstTranslation({ translations: [{ id: 0, text: '   ' }] }, 0, 'Custom fallback');
    } catch (e) {
        blankErr = e.message;
    }
    check('firstTranslation throws fallbackMessage on whitespace-only text',
        blankErr === 'Custom fallback', blankErr);

    let emptyListErr = null;
    try {
        client.firstTranslation({ translations: [] }, 0);
    } catch (e) {
        emptyListErr = e.message;
    }
    check('firstTranslation throws default message when translations array is empty',
        emptyListErr === 'Translation failed', emptyListErr);
}

// ============================================================================
// 3. i18n.js (core dictionary, variable substitution, applyI18nStatic)
// ============================================================================
console.log('3. i18n.js (t, language resolution, applyI18nStatic):');
{
    function makeEl(dataset = {}) {
        const attrs = {};
        return {
            dataset,
            textContent: '',
            placeholder: '',
            title: '',
            attrs,
            setAttribute(k, v) { attrs[k] = String(v); }
        };
    }

    const elsBySelector = {
        '[data-i18n]': [makeEl({ i18n: 'heading.main' })],
        '[data-i18n-placeholder]': [makeEl({ i18nPlaceholder: 'input.search' })],
        '[data-i18n-title]': [makeEl({ i18nTitle: 'btn.refresh' })],
        '[data-i18n-aria-label]': [makeEl({ i18nAriaLabel: 'input.aria' })]
    };
    const doc = {
        title: '',
        documentElement: { lang: '' },
        querySelectorAll(sel) { return elsBySelector[sel] || []; }
    };
    const ctx = {
        navigator: { language: 'ja-JP' },
        document: doc,
        Object,
        String
    };
    vm.createContext(ctx);
    vm.runInContext(read('i18n.js'), ctx);

    ctx.i18nRegister('test', {
        en: {
            'page.title': 'Test Page',
            'heading.main': 'Settings',
            'input.search': 'Search...',
            'btn.refresh': 'Refresh',
            'input.aria': 'Search box',
            'greeting': 'Hello {name}, {count} of {count}',
            'en.only': 'English fallback'
        },
        ja: {
            'page.title': 'テストページ',
            'heading.main': '設定',
            'input.search': '検索...',
            'btn.refresh': '更新',
            'input.aria': '検索ボックス',
            'greeting': 'こんにちは {name}さん、{count}/{count}'
        }
    });
    ctx.i18nUse('test');

    check('detectUiLanguage detects ja from ja-JP navigator',
        ctx.detectUiLanguage() === 'ja');
    check('uiLanguageFromSettings honors explicit en/ja and falls back on auto',
        ctx.uiLanguageFromSettings({ uiLanguage: 'en' }) === 'en'
        && ctx.uiLanguageFromSettings({ uiLanguage: 'ja' }) === 'ja'
        && ctx.uiLanguageFromSettings({ uiLanguage: 'auto' }) === 'ja'
        && ctx.uiLanguageFromSettings(null) === 'ja');

    ctx.setUiLanguage('ja');
    check('t() interpolates repeated variables in active language',
        ctx.t('greeting', { name: 'Taro', count: 3 }) === 'こんにちは Taroさん、3/3');
    check('t() falls back to English when key is absent in ja',
        ctx.t('en.only') === 'English fallback');
    check('t() returns raw key when absent in all languages',
        ctx.t('unknown.key') === 'unknown.key');

    ctx.applyI18nStatic();
    check('applyI18nStatic updates title, html lang, textContent, placeholder, title+aria-label, and aria-label',
        doc.title === 'テストページ'
        && doc.documentElement.lang === 'ja'
        && elsBySelector['[data-i18n]'][0].textContent === '設定'
        && elsBySelector['[data-i18n-placeholder]'][0].placeholder === '検索...'
        && elsBySelector['[data-i18n-title]'][0].title === '更新'
        && elsBySelector['[data-i18n-title]'][0].attrs['aria-label'] === '更新'
        && elsBySelector['[data-i18n-aria-label]'][0].attrs['aria-label'] === '検索ボックス');

    ctx.setUiLanguage('en');
    ctx.applyI18nStatic();
    check('switching to en re-applies English strings',
        doc.title === 'Test Page'
        && doc.documentElement.lang === 'en'
        && elsBySelector['[data-i18n]'][0].textContent === 'Settings');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
