/**
 * Shared TRANSLATE client for every sender context.
 *
 * The content script, the translator page, the compose controller, the
 * caption session and the PDF viewer all send the same `TRANSLATE` message
 * to the background and then re-implement the same response checks (worker
 * asleep → no response, `response.error`, per-item entries). This module is
 * the one place that speaks the protocol:
 *
 *   - `translate(send, texts, { targetLanguage, sourceLanguage })` posts one
 *     batch and resolves with the raw response, throwing an Error with a
 *     stable message when the background did not answer or reported an
 *     error. Extra fields on the response (fromCache, total, cacheActive)
 *     pass through untouched.
 *   - `firstTranslation(response, id)` picks the entry for one requested id
 *     (or the first entry) and throws the item's own error — or the caller's
 *     fallback message — when there is no usable translation.
 *
 * `send` is the caller's own transport ((message) => Promise<response>), so
 * each context keeps its existing plumbing: `browserAPI.runtime.sendMessage`
 * in the content script and pages, the injected `send` in compose, and the
 * `LctBridge`-backed `Bridge().send` in the caption session (which resolves
 * the bridge lazily because of the re-injection aborts described there).
 *
 * Loaded as a classic script on the global object (`LctTranslateClient`) in
 * every context that translates: content script (first in CONTENT_SCRIPTS,
 * before the compose/controller fragments), translator page, PDF viewer.
 */
(function (root) {
    'use strict';

    async function translate(send, texts, options = {}) {
        const message = {
            type: 'TRANSLATE',
            texts,
            targetLanguage: options.targetLanguage,
            sourceLanguage: options.sourceLanguage
        };
        if (options.silentPartials !== false) message.silentPartials = true;
        if (options.priority !== undefined) message.priority = options.priority;

        const response = await send(message);
        // sendMessage resolves undefined when the worker was asleep or a
        // handler returned without responding — callers treat this alike.
        if (!response) {
            throw new Error('No response from background (worker asleep?)');
        }
        if (response.error) {
            throw new Error(response.error);
        }
        return response;
    }

    function firstTranslation(response, id, fallbackMessage = 'Translation failed') {
        const entries = response && Array.isArray(response.translations)
            ? response.translations
            : [];
        const entry = (id !== undefined && id !== null)
            ? entries.find(item => item && item.id === id) || entries[0] || null
            : (entries[0] || null);
        if (!entry || entry.error || typeof entry.text !== 'string' || !entry.text.trim()) {
            throw new Error((entry && entry.error) || fallbackMessage);
        }
        return entry;
    }

    root.LctTranslateClient = { translate, firstTranslation };
})(typeof window !== 'undefined' ? window : globalThis);
