// Unit tests for background/provider-calls.js (LctBgProviderCalls).
// Browser-free: loads prompt/provider dependencies and tests endpoint helpers,
// error formatting, localhost guard, structured-output retry, OCR requests,
// and plain-text translation.
// Run: node tests/background-provider-calls-test.mjs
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

function createHarness({ provider = 'lmstudio', postJsonImpl } = {}) {
    const calls = [];
    const ctx = {
        console: { log() {}, warn() {}, error() {} },
        URL,
        Math,
        Array,
        Object,
        String,
        Number,
        JSON,
        Promise,
        Error,
        ProviderTransport: {
            resolveTemperature: (s) => (typeof s?.temperature === 'number' ? s.temperature : 0.3),
            async postJson(url, body, opts) {
                calls.push({ url, body, opts });
                if (postJsonImpl) return postJsonImpl(url, body, opts, calls.length);
                return { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] };
            }
        },
        LctBgCore: {
            debugLog() {},
            debugWarn() {}
        },
        LctBgProviders: {
            normalizeServerUrl: (u) => String(u || '').replace(/\/+$/, ''),
            detectModelProvider: async () => provider
        }
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('languages.js'), ctx, { filename: 'languages.js' });
    vm.runInContext(read('prompt-templates.js'), ctx, { filename: 'prompt-templates.js' });
    vm.runInContext(read('background/prompt.js'), ctx, { filename: 'background/prompt.js' });
    vm.runInContext(read('background/provider-calls.js'), ctx, { filename: 'background/provider-calls.js' });
    return { api: ctx.LctBgProviderCalls, calls };
}

function httpError(status, responseText) {
    const e = new Error('HTTP ' + status);
    e.status = status;
    e.responseText = responseText;
    return e;
}

console.log('background/provider-calls.js:');

// 1. chatEndpoint
{
    const { api } = createHarness();
    const s = { ollamaUrl: 'http://localhost:11434///', lmstudioUrl: 'http://localhost:1234/' };
    check('chatEndpoint formats ollama and lmstudio endpoints with normalized base URLs',
        api.chatEndpoint('ollama', s) === 'http://localhost:11434/api/chat'
        && api.chatEndpoint('lmstudio', s) === 'http://localhost:1234/v1/chat/completions');
}

// 2. chatResult
{
    const { api } = createHarness();
    const o1 = api.chatResult('ollama', { message: { content: 'a' }, done_reason: 'stop' });
    const o2 = api.chatResult('ollama', { response: 'b' });
    const l1 = api.chatResult('lmstudio', { choices: [{ message: { content: 'c' }, finish_reason: 'length' }] });
    check('chatResult extracts content and finishReason for both providers',
        o1.content === 'a' && o1.finishReason === 'stop'
        && o2.content === 'b' && o2.finishReason === null
        && l1.content === 'c' && l1.finishReason === 'length',
        { o1, o2, l1 });
}

// 3. httpError
{
    const { api } = createHarness();
    const defErr = api.httpError(httpError(500, 'boom'), 'Server');
    const plainErr = api.httpError(httpError(400, 'bad'), 'LMStudio', 'plain');
    const raw = new Error('network down');
    check('httpError formats default, plain, and passes non-HTTP errors through',
        defErr.message === 'Server error (500): boom'
        && plainErr.message === 'LMStudio error: bad'
        && api.httpError(raw, 'Server') === raw);
}

// 4. assertLocalhostUrl
{
    const { api } = createHarness();
    let okLocal = false;
    try {
        api.assertLocalhostUrl('http://localhost:11434');
        api.assertLocalhostUrl('http://127.0.0.1:1234');
        api.assertLocalhostUrl('http://[::1]:8080');
        okLocal = true;
    } catch { okLocal = false; }

    let blockedRemote = false;
    try { api.assertLocalhostUrl('https://example.com/v1'); }
    catch { blockedRemote = true; }

    let blockedInvalid = false;
    try { api.assertLocalhostUrl('not-a-url'); }
    catch { blockedInvalid = true; }

    check('assertLocalhostUrl allows loopback hosts and rejects remote/invalid URLs',
        okLocal && blockedRemote && blockedInvalid, { okLocal, blockedRemote, blockedInvalid });
}

// 5. friendlyVisionError
{
    const { api } = createHarness();
    const e501 = api.friendlyVisionError('OCR', httpError(501, 'no vision'), ' (use VL)');
    const e400 = api.friendlyVisionError('OCR', httpError(400, 'context exceeded'), '');
    const e503 = api.friendlyVisionError('Ollama OCR', httpError(503, 'down'), '');
    const raw = new Error('plain');
    check('friendlyVisionError maps 501, 400 exceed, HTTP status, and passthrough errors',
        e501.message.includes('does not accept image input (use VL)')
        && e400.message.includes('exceeds the server context size')
        && e503.message === 'Ollama OCR error (503): down'
        && api.friendlyVisionError('OCR', raw) === raw);
}

// 6. callLMStudio retries without response_format on 400 and strips markdown fences
{
    const { api, calls } = createHarness({
        postJsonImpl: async (_url, body, _opts, n) => {
            if (n === 1) throw httpError(400, 'response_format json_schema is unsupported');
            return { choices: [{ message: { content: '```json\n{"translations":[]}\n```' }, finish_reason: 'stop' }] };
        }
    });
    const res = await api.callLMStudio(
        { lmstudioUrl: 'http://localhost:1234', temperature: 0.2 },
        'm1', 'sys', 'usr', true
    );
    check('callLMStudio retries once without response_format and strips markdown fences',
        calls.length === 2
        && !!calls[0].body.response_format
        && !calls[1].body.response_format
        && res.content === '{"translations":[]}'
        && res.finishReason === 'stop',
        { callsLen: calls.length, res });
}

// 7. ocrPage guards and request shapes
{
    const { api: apiGuard } = createHarness();
    let noModelErr = '';
    try { await apiGuard.ocrPage({ imageBase64: 'AAA', prompt: 'OCR:' }, { pdfOcrModel: '' }); }
    catch (e) { noModelErr = e.message; }
    let noImgErr = '';
    try { await apiGuard.ocrPage({ imageBase64: '', prompt: 'OCR:' }, { pdfOcrModel: 'vl' }); }
    catch (e) { noImgErr = e.message; }
    let remoteErr = '';
    try {
        await apiGuard.ocrPage(
            { imageBase64: 'AAA', prompt: 'OCR:' },
            { pdfOcrModel: 'vl', provider: 'lmstudio', lmstudioUrl: 'https://example.com' }
        );
    } catch (e) { remoteErr = e.message; }
    check('ocrPage rejects missing model, missing image, and remote server URL',
        noModelErr.includes('not configured')
        && noImgErr.includes('missing')
        && remoteErr.includes('localhost'),
        { noModelErr, noImgErr, remoteErr });

    const { api: apiOllama, calls: ollamaCalls } = createHarness({
        postJsonImpl: async () => ({ message: { content: 'text' }, done_reason: 'stop' })
    });
    await apiOllama.ocrPage(
        { imageBase64: 'BASE64', prompt: 'OCR:', maxTokens: 2048 },
        { pdfOcrModel: 'paddle', provider: 'ollama', ollamaUrl: 'http://localhost:11434' }
    );
    check('ocrPage sends bare base64 images array for Ollama',
        ollamaCalls[0].url === 'http://localhost:11434/api/chat'
        && ollamaCalls[0].body.messages[0].images[0] === 'BASE64'
        && ollamaCalls[0].body.options.num_predict === 2048);

    const { api: apiOai, calls: oaiCalls } = createHarness({
        postJsonImpl: async () => { throw httpError(501, 'not supported'); }
    });
    let visionErr = '';
    try {
        await apiOai.ocrPage(
            { imageBase64: 'IMG', mimeType: 'image/png', prompt: 'OCR:' },
            { pdfOcrModel: 'txt', provider: 'lmstudio', lmstudioUrl: 'http://127.0.0.1:1234' }
        );
    } catch (e) { visionErr = e.message; }
    check('ocrPage sends image_url data URI for OpenAI-compatible servers and maps 501',
        oaiCalls[0].body.messages[0].content[1].image_url.url === 'data:image/png;base64,IMG'
        && visionErr.includes('does not accept image input'),
        { url: oaiCalls[0]?.body?.messages?.[0]?.content?.[1]?.image_url?.url, visionErr });
}

// 8. translatePlainItem
{
    const { api, calls } = createHarness({
        postJsonImpl: async () => ({ choices: [{ message: { content: '  こんにちは  ' }, finish_reason: 'stop' }] })
    });
    const out = await api.translatePlainItem(
        'lmstudio',
        { lmstudioUrl: 'http://localhost:1234', temperature: 0.1 },
        'qwen3',
        'Hello',
        { targetLang: 'Japanese' }
    );
    check('translatePlainItem includes targetLang in system prompt and cleans output',
        out === 'こんにちは'
        && calls[0].body.messages[0].role === 'system'
        && calls[0].body.messages[0].content.includes('Japanese'),
        { out, sys: calls[0]?.body?.messages?.[0]?.content });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
