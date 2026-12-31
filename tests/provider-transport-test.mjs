import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { readBackgroundSources } from './background-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

function loadTransport({ fetchImpl, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
    const context = {
        fetch: fetchImpl,
        AbortController,
        setTimeout: setTimeoutImpl,
        clearTimeout: clearTimeoutImpl,
        console
    };
    vm.createContext(context);
    vm.runInContext(read('provider-transport.js'), context);
    return context.ProviderTransport;
}

let pass = 0, fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('PASS ' + name);
    } else {
        fail++;
        console.log('FAIL ' + name);
        if (detail !== undefined) console.log('     ' + JSON.stringify(detail));
    }
}

{
    let captured;
    const cleared = [];
    const transport = loadTransport({
        fetchImpl: async (url, init) => {
            captured = { url, init };
            return { ok: true, json: async () => ({ response: 'ok' }) };
        },
        setTimeoutImpl: () => 42,
        clearTimeoutImpl: id => cleared.push(id)
    });

    const result = await transport.postJson('http://localhost/api/generate', { model: 'test', stream: false });
    check('transport: sends a JSON POST', captured.url === 'http://localhost/api/generate' &&
        captured.init.method === 'POST' &&
        isDeepStrictEqual(structuredClone(captured.init.headers), { 'Content-Type': 'application/json' }) &&
        isDeepStrictEqual(JSON.parse(captured.init.body), { model: 'test', stream: false }));
    check('transport: returns parsed JSON', isDeepStrictEqual(result, { response: 'ok' }));
    check('transport: clears the timeout after success', cleared.length === 1);
}

{
    const timeouts = [];
    const cleared = [];
    const transport = loadTransport({
        fetchImpl: (url, init) => new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => {
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
            });
        }),
        setTimeoutImpl: (callback, ms) => {
            timeouts.push({ callback, ms });
            return 42;
        },
        clearTimeoutImpl: id => cleared.push(id)
    });

    let error = null;
    const pending = transport.postJson('http://localhost/api', {}, {
        timeoutMs: 123,
        timeoutMessage: 'custom timeout'
    }).catch(e => { error = e; });
    timeouts[0].callback();
    await pending;

    check('transport: timeout aborts the request', timeouts[0].ms === 123);
    check('transport: timeout uses the provider-specific message', error && error.message === 'custom timeout');
    check('transport: clears the timeout after abort', isDeepStrictEqual(cleared, [42]));
}

{
    const timeouts = [];
    const cleared = [];
    let fetchCalls = 0;
    const transport = loadTransport({
        fetchImpl: (url, init) => {
            fetchCalls++;
            return new Promise((resolve, reject) => {
                init.signal.addEventListener('abort', () => {
                    const error = new Error('aborted');
                    error.name = 'AbortError';
                    reject(error);
                });
            });
        },
        setTimeoutImpl: (callback, ms) => {
            timeouts.push({ callback, ms });
            return 42;
        },
        clearTimeoutImpl: id => cleared.push(id)
    });
    const controller = new AbortController();
    let error = null;
    const pending = transport.postJson('http://localhost/api', {}, {
        signal: controller.signal,
        timeoutMessage: 'should not be used'
    }).catch(e => { error = e; });
    controller.abort();
    await pending;
    check('transport: external abort rejects with AbortError',
        error && error.name === 'AbortError', error && error.message);
    check('transport: external abort is not reported as a timeout',
        error && error.message !== 'should not be used', error && error.message);
    check('transport: clears the timeout after an external abort',
        isDeepStrictEqual(cleared, [42]), cleared);
    check('transport: fetches once and registers the timeout before abort',
        fetchCalls === 1 && timeouts.length === 1, { fetchCalls, timeouts: timeouts.length });
}

{
    let fetchCalls = 0;
    const controller = new AbortController();
    controller.abort();
    const transport = loadTransport({
        fetchImpl: async () => {
            fetchCalls++;
            return { ok: true, json: async () => ({}) };
        }
    });
    let error = null;
    try {
        await transport.postJson('http://localhost/api', {}, { signal: controller.signal });
    } catch (e) {
        error = e;
    }
    check('transport: a pre-aborted signal rejects before fetch',
        error && error.name === 'AbortError' && fetchCalls === 0,
        { name: error && error.name, fetchCalls });
}

{
    const transport = loadTransport({
        fetchImpl: async () => { throw new TypeError('network unavailable'); }
    });
    let error = null;
    try {
        await transport.postJson('http://localhost/api', {}, { connectionErrorMessage: 'server offline' });
    } catch (e) {
        error = e;
    }
    check('transport: maps connection errors when requested', error && error.message === 'server offline');
}

{
    const transport = loadTransport({
        fetchImpl: async () => { throw new TypeError('network unavailable'); }
    });
    let error = null;
    try {
        await transport.postJson('http://localhost/api', {});
    } catch (e) {
        error = e;
    }
    check('transport: preserves connection errors without an override',
        error && error.name === 'TypeError' && error.message === 'network unavailable');
}

{
    const cleared = [];
    const transport = loadTransport({
        fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'Forbidden' }),
        setTimeoutImpl: () => 42,
        clearTimeoutImpl: id => cleared.push(id)
    });
    let error = null;
    try {
        await transport.postJson('http://localhost/api', {});
    } catch (e) {
        error = e;
    }
    check('transport: exposes HTTP status and body for provider-specific formatting',
        error && error.status === 403 && error.responseText === 'Forbidden');
    check('transport: clears the timeout after an HTTP error', cleared.length === 1);
}

{
    const transport = loadTransport({ fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
    check('transport: resolveTemperature keeps an explicit 0',
        transport.resolveTemperature({ temperature: 0 }) === 0);
    check('transport: resolveTemperature falls back only when unset',
        transport.resolveTemperature({}) === 0.3 &&
        transport.resolveTemperature({ temperature: null }) === 0.3 &&
        transport.resolveTemperature(null) === 0.3);
    check('transport: resolveTemperature passes values through',
        transport.resolveTemperature({ temperature: 0.7 }) === 0.7 &&
        transport.resolveTemperature({ temperature: 0 }, 0.9) === 0);
}

{
    const manifest = JSON.parse(read('manifest.json'));
    const scripts = manifest.background.scripts;
    check('wiring: manifest loads provider transport before background',
        scripts.includes('provider-transport.js') &&
        scripts.indexOf('provider-transport.js') < scripts.indexOf('background/core.js'));
    check('wiring: service worker imports provider transport',
        /importScripts\([^)]*provider-transport\.js/.test(read('background/entry.js')));
    check('wiring: background uses the shared transport',
        (readBackgroundSources().match(/ProviderTransport\.postJson\(/g) || []).length >= 2 &&
        !/\bfetch\(/.test(read('background/translate.js')) &&
        !/\bfetch\(/.test(read('background/provider-calls.js')));
    check('wiring: provider-specific recovery behavior remains',
        readBackgroundSources().includes("Ollama returned 403 Forbidden") &&
        readBackgroundSources().includes('Server rejected structured output; retrying without response_format'));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
