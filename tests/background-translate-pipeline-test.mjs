// End-to-end pipeline unit tests for background/translate.js (LctBgTranslate).
// Exercises deduplication, whole-segment glossary shortcuts, cache hit/miss
// splitting, JSON batch translation, PLaMo newline batching + partial streaming,
// AbortSignal handling, and ocrPage across Ollama and LMStudio.
// Run: node tests/background-translate-pipeline-test.mjs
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

function createPipelineHarness({
    provider = 'lmstudio',
    exactGlossary = null,
    initialCache = new Map(),
    postJsonImpl
} = {}) {
    const cacheStore = new Map(initialCache);
    const httpCalls = [];
    const glossaryBuildCalls = [];
    const glossaryHitCalls = [];

    const ctx = {
        console: { log() {}, warn() {}, error() {} },
        performance: { now: () => Date.now() },
        Date,
        URL,
        Math,
        Map,
        Set,
        Array,
        Object,
        String,
        JSON,
        Promise,
        Error,
        cacheKey: (model, src, tgt, sig, text) => `${model}|${src}|${tgt}|${sig}|${text}`,
        cacheGetMany: async (keys) => {
            const hits = new Map();
            for (const k of keys) {
                if (cacheStore.has(k)) hits.set(k, cacheStore.get(k));
            }
            return hits;
        },
        cacheSetMany: async (entries) => {
            for (const [k, v] of entries) cacheStore.set(k, v);
        },
        ProviderTransport: {
            resolveTemperature: (s) => (typeof s.temperature === 'number' ? s.temperature : 0.1),
            async postJson(url, body, opts) {
                httpCalls.push({ url, body, opts });
                return postJsonImpl(url, body, opts, httpCalls.length);
            }
        },
        LctBgCore: {
            browserAPI: {},
            debugLog() {},
            debugWarn() {},
            perfMark() {},
            hashString: (s) => 'h' + String(s).length
        },
        LctBgProviders: {
            normalizeServerUrl: (u) => String(u || '').replace(/\/+$/, ''),
            detectModelProvider: async () => provider
        },
        LctBgGlossary: {
            buildGlossaryBlock: async (_settings, text, target, options) => {
                glossaryBuildCalls.push({ text, target, options });
                return '';
            },
            getGlossarySignature: async () => 'g0',
            getGlossaryExactIndex: async () => exactGlossary
        },
        LctBgCandidates: {
            async recordGlossaryHits(sources, opts) {
                glossaryHitCalls.push({ sources, opts });
                return sources.length;
            }
        }
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('languages.js'), ctx);
    vm.runInContext(read('prompt-templates.js'), ctx);
    vm.runInContext(read('background/prompt.js'), ctx);
    vm.runInContext(read('background/provider-calls.js'), ctx);
    vm.runInContext(read('background/translate.js'), ctx);

    return {
        api: ctx.LctBgTranslate,
        cacheStore,
        httpCalls,
        glossaryBuildCalls,
        glossaryHitCalls
    };
}

const BASE_SETTINGS = {
    provider: 'lmstudio',
    ollamaUrl: 'http://localhost:11434',
    lmstudioUrl: 'http://localhost:1234',
    selectedModel: 'qwen3-8b',
    requestFormat: 'default',
    sourceLanguage: 'en',
    temperature: 0.1,
    useStructuredOutput: true,
    plainTextFallback: true,
    cacheMode: 'on'
};

console.log('1. Pre-aborted AbortSignal & missing model guards:');
{
    const h = createPipelineHarness({ postJsonImpl: async () => { throw new Error('should not call'); } });
    const ac = new AbortController();
    ac.abort();
    let abortName = null;
    try {
        await h.api.translate([{ id: 0, text: 'Hello' }], 'ja', BASE_SETTINGS, null, { signal: ac.signal });
    } catch (e) {
        abortName = e.name;
    }
    check('translate throws AbortError immediately when signal is already aborted',
        abortName === 'AbortError' && h.httpCalls.length === 0, abortName);

    let noModelErr = null;
    try {
        await h.api.translate([{ id: 0, text: 'Hello' }], 'ja', { ...BASE_SETTINGS, selectedModel: '' });
    } catch (e) {
        noModelErr = e.message;
    }
    check('translate throws when no model is selected',
        typeof noModelErr === 'string' && noModelErr.length > 0 && h.httpCalls.length === 0, noModelErr);
}

console.log('2. Deduplication, glossary whole-segment shortcut, and cache reuse:');
{
    const exactGlossary = new Map([['OpenAI', 'OpenAI']]);
    const h = createPipelineHarness({
        exactGlossary,
        postJsonImpl: async (_url, body) => {
            // Only the 1 unresolved unique text ("Hello world") should reach the LLM
            return {
                choices: [{
                    message: {
                        content: JSON.stringify({
                            translations: [{ id: 1, text: 'こんにちは世界' }]
                        })
                    },
                    finish_reason: 'stop'
                }]
            };
        }
    });

    const items = [
        { id: 0, text: 'OpenAI' },       // resolved via exact glossary (no LLM, not cached)
        { id: 1, text: 'Hello world' },  // sent to LLM once
        { id: 2, text: 'Hello world' }   // deduplicated with id 1
    ];
    const r1 = await h.api.translate(items, 'ja', BASE_SETTINGS);
    check('resolves exact glossary without LLM, deduplicates identical items, and fans out result',
        h.httpCalls.length === 1
        && r1.translations.length === 3
        && r1.translations[0].text === 'OpenAI'
        && r1.translations[1].text === 'こんにちは世界'
        && r1.translations[2].text === 'こんにちは世界'
        && r1.fromCache === 0 && r1.cacheActive === true,
        { calls: h.httpCalls.length, r1 });

    // Second call with the same items should hit cache for both "Hello world" items and make 0 LLM calls
    const r2 = await h.api.translate(items, 'ja', BASE_SETTINGS);
    check('second identical translate serves both non-glossary items from cache with 0 LLM calls',
        h.httpCalls.length === 1 && r2.fromCache === 2
        && r2.translations[1].text === 'こんにちは世界'
        && r2.translations[2].text === 'こんにちは世界',
        { calls: h.httpCalls.length, fromCache: r2.fromCache });
}

console.log('3. PLaMo newline batching & partial streaming callback:');
{
    const partials = [];
    const h = createPipelineHarness({
        postJsonImpl: async () => ({
            choices: [{
                message: { content: 'おはよう\nこんにちは' },
                finish_reason: 'stop'
            }]
        })
    });
    const plamoSettings = {
        ...BASE_SETTINGS,
        selectedModel: 'plamo-2-translate',
        requestFormat: 'plamo',
        cacheMode: 'off'
    };
    const res = await h.api.translate(
        [{ id: 10, text: 'Good morning' }, { id: 11, text: 'Hello' }],
        'ja',
        plamoSettings,
        (p) => partials.push(p)
    );
    check('PLaMo batches multiple lines in one request and streams each item to onPartial',
        h.httpCalls.length === 1
        && res.translations[0].text === 'おはよう'
        && res.translations[1].text === 'こんにちは'
        && partials.length === 2
        && res.cacheActive === false,
        { calls: h.httpCalls.length, res, partials });
}

console.log('4. ocrPage across Ollama and LMStudio:');
{
    const hLm = createPipelineHarness({
        provider: 'lmstudio',
        postJsonImpl: async (url, body) => {
            return {
                choices: [{
                    message: { content: `LM_OCR:${url.endsWith('/v1/chat/completions')}:${body.messages[0].content.length}` },
                    finish_reason: 'stop'
                }]
            };
        }
    });
    const lmOut = await hLm.api.ocrPage(
        { imageBase64: 'AAAA', mimeType: 'image/png', prompt: 'Read text', maxTokens: 512 },
        { ...BASE_SETTINGS, pdfOcrModel: 'qwen2.5-vl' }
    );
    check('ocrPage sends OpenAI-compatible vision chat payload to LMStudio',
        lmOut.content === 'LM_OCR:true:2' && lmOut.finishReason === 'stop', lmOut);

    const hOl = createPipelineHarness({
        provider: 'ollama',
        postJsonImpl: async (url, body) => ({
            message: { content: `OL_OCR:${url.endsWith('/api/chat')}:${body.messages[0].images[0]}` },
            done_reason: 'stop'
        })
    });
    const olOut = await hOl.api.ocrPage(
        { imageBase64: 'BBBB', mimeType: 'image/png', prompt: 'Read text' },
        { ...BASE_SETTINGS, provider: 'ollama', pdfOcrModel: 'qwen2.5-vl' }
    );
    check('ocrPage sends Ollama images payload to /api/chat',
        olOut.content === 'OL_OCR:true:BBBB' && olOut.finishReason === 'stop', olOut);

    // Privacy invariant: ocrPage rejects non-localhost URLs
    let remoteErr = null;
    try {
        await hLm.api.ocrPage(
            { imageBase64: 'CCCC', mimeType: 'image/png', prompt: 'Read text' },
            { ...BASE_SETTINGS, lmstudioUrl: 'https://' + 'remote.example.test', pdfOcrModel: 'qwen2.5-vl' }
        );
    } catch (e) {
        remoteErr = e.message;
    }
    check('ocrPage rejects non-localhost server URLs (privacy invariant)',
        typeof remoteErr === 'string' && remoteErr.includes('local'), remoteErr);
}

console.log('5. Glossary host propagation and exact-match usage recording:');
{
    const exactGlossary = new Map([['OpenAI', 'OpenAI（エーピーアイ）']]);
    const reply = {
        choices: [{
            message: { content: JSON.stringify({ translations: [{ id: 1, text: 'こんにちは世界' }] }) },
            finish_reason: 'stop'
        }]
    };
    const h = createPipelineHarness({
        exactGlossary,
        postJsonImpl: async () => reply
    });
    const res = await h.api.translate(
        [{ id: 0, text: 'OpenAI' }, { id: 1, text: 'Hello world' }],
        'ja',
        BASE_SETTINGS,
        null,
        { host: 'GitHub.com' }
    );
    check('translate records exact whole-segment glossary hits with the page host',
        res.translations[0].text === 'OpenAI（エーピーアイ）'
        && h.glossaryHitCalls.length === 1
        && JSON.stringify(h.glossaryHitCalls[0].sources) === JSON.stringify(['OpenAI'])
        && h.glossaryHitCalls[0].opts.host === 'GitHub.com',
        h.glossaryHitCalls);
    check('requestBatch forwards the page host to buildGlossaryBlock',
        h.glossaryBuildCalls.length === 1
        && h.glossaryBuildCalls[0].options && h.glossaryBuildCalls[0].options.host === 'GitHub.com'
        && h.glossaryBuildCalls[0].text.includes('Hello world')
        && h.glossaryBuildCalls[0].target === 'ja',
        h.glossaryBuildCalls);

    const hNoHost = createPipelineHarness({
        exactGlossary,
        postJsonImpl: async () => reply
    });
    await hNoHost.api.translate(
        [{ id: 0, text: 'OpenAI' }, { id: 1, text: 'Hello world' }],
        'ja',
        BASE_SETTINGS
    );
    check('translate defaults the host to an empty string when no options are passed',
        hNoHost.glossaryHitCalls.length === 1 && hNoHost.glossaryHitCalls[0].opts.host === ''
        && hNoHost.glossaryBuildCalls.length === 1 && hNoHost.glossaryBuildCalls[0].options.host === '',
        { hits: hNoHost.glossaryHitCalls, builds: hNoHost.glossaryBuildCalls });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
