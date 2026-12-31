/**
 * Low-level provider HTTP calls for Ollama and OpenAI-compatible servers
 * (chat, structured JSON, PLaMo, plain-text fallback, and vision OCR).
 *
 * Exposed as `LctBgProviderCalls` on the global object. Loaded by
 * background/entry.js (importScripts) and manifest `background.scripts`
 * immediately before background/translate.js.
 */

(function (root) {
    'use strict';
    if (root.LctBgProviderCalls) return;
    const { debugLog, debugWarn } = root.LctBgCore;
    const { normalizeServerUrl, detectModelProvider } = root.LctBgProviders;
    const { cleanTranslationText, TRANSLATION_JSON_SCHEMA } = root.LctBgPrompt;

// Provider chat endpoint URL.
function chatEndpoint(provider, settings) {
    return provider === 'ollama'
        ? `${normalizeServerUrl(settings.ollamaUrl)}/api/chat`
        : `${normalizeServerUrl(settings.lmstudioUrl)}/v1/chat/completions`;
}

// Pull { content, finishReason } out of either provider's chat response.
function chatResult(provider, data) {
    if (provider === 'ollama') {
        return {
            content: data.message?.content || data.response || '',
            finishReason: data.done_reason || null
        };
    }
    return {
        content: data.choices?.[0]?.message?.content || '',
        finishReason: data.choices?.[0]?.finish_reason || null
    };
}

// Format an HTTP error from a provider. 'plain' keeps the older
// "Label error: body" form; the default includes the status code.
function httpError(e, label, style) {
    if (!e || !e.status) return e;
    const detail = e.responseText || '(empty response)';
    return new Error(style === 'plain'
        ? `${label} error: ${e.responseText}`
        : `${label} error (${e.status}): ${detail}`);
}

// Send one chat request to the selected provider and return { content, finishReason }.
// options: { temperature, ollamaOptions, openaiExtras, keepAlive,
//            timeoutMs, timeoutMessage, connectionErrorMessage }
async function postChat(provider, settings, modelId, messages, options = {}) {
    let body;
    if (provider === 'ollama') {
        body = {
            model: modelId,
            stream: false,
            messages,
            options: { ...(options.ollamaOptions || {}) }
        };
        if (options.keepAlive) body.keep_alive = options.keepAlive;
    } else {
        body = {
            model: modelId,
            messages,
            temperature: options.temperature !== undefined
                ? options.temperature
                : ProviderTransport.resolveTemperature(settings),
            stream: false,
            ...(options.openaiExtras || {})
        };
    }
    const data = await ProviderTransport.postJson(chatEndpoint(provider, settings), body, {
        timeoutMs: options.timeoutMs,
        timeoutMessage: options.timeoutMessage,
        connectionErrorMessage: options.connectionErrorMessage,
        signal: options.signal
    });
    return chatResult(provider, data);
}

async function callOllama(settings, modelId, systemPrompt, userPrompt, jsonOutput, options = {}) {
    const body = {
        model: modelId,
        stream: false
    };

    // Request a schema-constrained JSON object when the caller wants structure.
    // Passing the full schema (not just 'json') makes Ollama enforce the shape,
    // not just valid-JSON-ness.
    if (jsonOutput) {
        body.format = TRANSLATION_JSON_SCHEMA;
    }

    body.prompt = systemPrompt ? `${systemPrompt}\n\n${userPrompt}` : userPrompt;
    body.keep_alive = '30m';
    body.options = {};
    body.options.temperature = ProviderTransport.resolveTemperature(settings);
    if (settings.numCtx) body.options.num_ctx = settings.numCtx;

    let data;
    try {
        data = await ProviderTransport.postJson(
            `${normalizeServerUrl(settings.ollamaUrl)}/api/generate`,
            body,
            {
                timeoutMessage: 'Ollama request timed out after 5 minutes',
                signal: options.signal
            }
        );
    } catch (e) {
        if (e.status === 403) {
            throw new Error('Ollama returned 403 Forbidden. The extension is being blocked by Ollama\'s CORS policy. You need to enable CORS in Ollama.');
        }
        if (e.status) throw httpError(e, 'Ollama');
        throw e;
    }
    // done_reason tells us WHY generation stopped ('stop' = the model chose to end,
    // 'length' = it hit num_predict/context and was cut off mid-output). Only
    // present on newer Ollama versions; undefined on older ones.
    debugLog(`[Background] callOllama: response length=${data.response?.length || 0} done_reason=${data.done_reason || 'unknown'}`);
    return { content: data.response, finishReason: data.done_reason || null };
}

async function callLMStudio(settings, modelId, systemPrompt, userPrompt, jsonOutput, options = {}) {
    const messages = [];

    if (systemPrompt) {
        messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push({ role: 'user', content: userPrompt });

    const openaiExtras = {};
    if (jsonOutput) {
        openaiExtras.response_format = {
            "type": "json_schema",
            "json_schema": {
                "name": "translation_response",
                "strict": true,
                "schema": TRANSLATION_JSON_SCHEMA
            }
        };
    }

    let result;
    try {
        result = await postChat('lmstudio', settings, modelId, messages, {
            openaiExtras,
            timeoutMessage: 'LMStudio request timed out after 5 minutes',
            connectionErrorMessage: 'Failed to connect to LMStudio. The extension is being blocked by LMStudio\'s CORS policy or the server is offline. You need to enable CORS in LMStudio.',
            signal: options.signal
        });
    } catch (e) {
        // Older OpenAI-compatible servers (llama.cpp before mid-2024, older vLLM)
        // reject response_format json_schema with a 400. Retry once without it —
        // the prompt already asks for JSON and the parser tolerates loose output.
        if (e.status === 400 && jsonOutput && /response_format|json_schema|guided/i.test(e.responseText || '')) {
            debugWarn('[Background] Server rejected structured output; retrying without response_format');
            return callLMStudio(settings, modelId, systemPrompt, userPrompt, false, options);
        }
        if (e.status) throw httpError(e, 'LMStudio', 'plain');
        throw e;
    }
    // Clean up markdown code blocks if present
    const content = (result.content || '').replace(/^```json\s*/, '').replace(/^```\s*/, '').replace(/\s*```$/, '');

    // finish_reason: 'stop' = the model chose to end on its own, 'length' = it hit
    // max_tokens/context and was cut off mid-output. Tells us definitively whether
    // a short batch was a token-budget truncation instead of having to guess from
    // the label pattern alone.
    debugLog(`[Background] callLMStudio: finish_reason=${result.finishReason || 'unknown'}`);
    return { content, finishReason: result.finishReason };
}

// Low-level call to whichever provider, returning { content, finishReason }.
async function callProvider(provider, settings, modelId, systemPrompt, userPrompt, jsonOutput, options = {}) {
    if (provider === 'ollama') {
        return callOllama(settings, modelId, systemPrompt, userPrompt, jsonOutput, options);
    }
    return callLMStudio(settings, modelId, systemPrompt, userPrompt, jsonOutput, options);
}

// --------------------------------------------------------------- OCR vision

const OCR_TIMEOUT_MS = 180000;

function assertLocalhostUrl(rawUrl) {
    let parsed;
    try { parsed = new URL(String(rawUrl || '')); }
    catch (e) { throw new Error('OCR requires a local server URL'); }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
        throw new Error('OCR only sends page images to a local server (localhost)');
    }
    return parsed;
}

function friendlyVisionError(prefix, e, notVisionHint) {
    if (e && e.status === 501) {
        return new Error(`${prefix}: the selected model does not accept image input${notVisionHint || ''}`);
    }
    if (e && e.status === 400 && /exceed/i.test(e.responseText || '')) {
        return new Error(`${prefix}: the page image exceeds the server context size. Lower the max image edge in PDF settings or raise the server context length (LM Studio: load with a larger context). Server said: ${e.responseText}`);
    }
    if (e && e.status) {
        return new Error(`${prefix} error (${e.status}): ${e.responseText || '(empty response)'}`);
    }
    return e;
}

/**
 * One OCR request: image (bare base64) + prompt -> { content, finishReason }.
 * Deliberately separate from the translation path: no prompt templates, no
 * cleanup, no JSON schema — the raw model output goes back to the viewer,
 * which owns parsing (pdf/ocr.js).
 */
async function ocrPage(request, settings) {
    const { imageBase64, mimeType, prompt, maxTokens } = request || {};
    const modelId = settings.pdfOcrModel || '';
    if (!modelId) throw new Error('OCR model is not configured');
    if (!imageBase64 || typeof imageBase64 !== 'string') {
        throw new Error('OCR image is missing');
    }
    const timeoutMs = OCR_TIMEOUT_MS;
    const tokens = Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : 4096;

    let provider = settings.provider;
    if (provider === 'auto') {
        provider = await detectModelProvider(modelId, settings);
        if (!provider) throw new Error('Could not detect OCR model provider');
    }

    const isOllama = provider === 'ollama';
    if (isOllama) assertLocalhostUrl(settings.ollamaUrl);
    else assertLocalhostUrl(settings.lmstudioUrl);

    const mime = mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
    const messages = isOllama
        ? [{ role: 'user', content: prompt || '', images: [imageBase64] }]
        : [{
            role: 'user',
            content: [
                { type: 'text', text: prompt || '' },
                { type: 'image_url', image_url: { url: `data:${mime};base64,${imageBase64}` } }
            ]
        }];

    try {
        return await postChat(provider, settings, modelId, messages, {
            ollamaOptions: { temperature: 0, num_predict: tokens },
            keepAlive: '30m',
            temperature: 0,
            openaiExtras: { temperature: 0, max_tokens: tokens },
            timeoutMs,
            timeoutMessage: isOllama
                ? 'Ollama OCR timed out after 3 minutes'
                : 'OCR request timed out after 3 minutes',
            connectionErrorMessage: isOllama
                ? undefined
                : 'Failed to connect to the local server for OCR. Is it running?'
        });
    } catch (e) {
        throw friendlyVisionError(isOllama ? 'Ollama OCR' : 'OCR', e,
            ' (load a vision model such as PaddleOCR-VL)');
    }
}

// PLaMo Translate models use a dedicated PFML3 chat template: the source text goes
// in a single user message, the target language is passed via chat_template_kwargs,
// and the reply is a bare translation (no JSON). This helper handles that contract
// for both the OpenAI-compatible (llama.cpp / LM Studio) and Ollama paths.
async function translatePlamoItem(provider, settings, modelId, text, targetLangCode, options = {}) {
    const lang = (targetLangCode || 'ja').toLowerCase();
    const isOllama = provider === 'ollama';
    const stop = ['<|plamo:tag|>', '<|plamo:bos|>'];
    const temperature = ProviderTransport.resolveTemperature(settings);
    const ollamaOptions = { temperature };
    if (settings.numCtx) ollamaOptions.num_ctx = settings.numCtx;
    ollamaOptions.stop = stop;

    let result;
    try {
        result = await postChat(provider, settings, modelId, [{ role: 'user', content: text }], {
            ollamaOptions,
            temperature,
            openaiExtras: { stop, chat_template_kwargs: { target_lang: lang } },
            timeoutMessage: isOllama
                ? 'Ollama request timed out after 5 minutes'
                : 'Request timed out after 5 minutes',
            connectionErrorMessage: isOllama
                ? undefined
                : 'Failed to connect to the server. CORS policy or server offline.',
            signal: options.signal
        });
    } catch (e) {
        if (e.status) throw httpError(e, isOllama ? 'Ollama' : 'Server');
        throw e;
    }
    return cleanTranslationText((result.content || '').trim());
}

// Translate a single text as plain text (no JSON), used as the last-resort
// fallback when structured output keeps failing. The whole response IS the
// translation — nothing to parse, nothing to break the page.
async function translatePlainItem(provider, settings, modelId, text, vars, options = {}) {
    const systemPrompt = `You are a professional translator. Translate the user's text into ${vars.targetLang}. Output ONLY the translation, with no quotes, labels, JSON, or commentary.`;
    const userPrompt = text;
    const { content } = await callProvider(provider, settings, modelId, systemPrompt, userPrompt, false, options);
    return cleanTranslationText((content || '').trim());
}

    root.LctBgProviderCalls = {
        chatEndpoint,
        chatResult,
        httpError,
        postChat,
        callOllama,
        callLMStudio,
        callProvider,
        assertLocalhostUrl,
        friendlyVisionError,
        ocrPage,
        translatePlamoItem,
        translatePlainItem
    };
})(typeof self !== 'undefined' ? self : globalThis);
