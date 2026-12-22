(function (root) {
    'use strict';

    const DEFAULT_TIMEOUT_MS = 300000;

    function abortError(message) {
        const error = new Error(message || 'Request aborted');
        error.name = 'AbortError';
        return error;
    }

    // One fetch with an abort-after-timeout guard. Callers get the raw
    // Response (probe flows need the status even on failure), or — via
    // requestJson below — the parsed JSON body with the same error shape
    // postJson has always thrown (status/responseText on HTTP errors).
    // An optional external AbortSignal cancels the request immediately while
    // staying distinguishable from a timeout.
    async function fetchWithTimeout(url, init = {}, options = {}) {
        const externalSignal = options.signal || (init && init.signal) || null;
        if (externalSignal && externalSignal.aborted) {
            throw abortError(options.abortMessage);
        }
        const controller = new AbortController();
        let abortedExternally = false;
        const onExternalAbort = () => {
            abortedExternally = true;
            controller.abort();
        };
        if (externalSignal) {
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
        const timeoutId = setTimeout(
            () => controller.abort(),
            options.timeoutMs ?? DEFAULT_TIMEOUT_MS
        );
        try {
            return await fetch(url, { ...init, signal: controller.signal });
        } catch (e) {
            if (e.name === 'AbortError') {
                if (abortedExternally || (externalSignal && externalSignal.aborted)) {
                    throw abortError(options.abortMessage);
                }
                throw new Error(options.timeoutMessage || 'Request timed out');
            }
            if (e.name === 'TypeError' && options.connectionErrorMessage) {
                throw new Error(options.connectionErrorMessage);
            }
            throw e;
        } finally {
            clearTimeout(timeoutId);
            if (externalSignal) {
                externalSignal.removeEventListener('abort', onExternalAbort);
            }
        }
    }

    async function requestJson(url, init = {}, options = {}) {
        const response = await fetchWithTimeout(url, init, options);
        if (!response.ok) {
            const responseText = await response.text();
            const error = new Error(`HTTP ${response.status}`);
            error.status = response.status;
            error.responseText = responseText;
            throw error;
        }
        return response.json();
    }

    async function postJson(url, body, options = {}) {
        return requestJson(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }, options);
    }

    // Resolve the sampling temperature for a request. 0 is a legitimate
    // deterministic setting, so only undefined/null fall back to the default
    // — a `|| 0.3` here would silently turn an explicit 0 into 0.3.
    function resolveTemperature(settings, fallback = 0.3) {
        const value = settings ? settings.temperature : undefined;
        return value === undefined || value === null ? fallback : value;
    }

    root.ProviderTransport = { postJson, requestJson, fetchWithTimeout, resolveTemperature };
})(typeof window !== 'undefined' ? window : globalThis);
