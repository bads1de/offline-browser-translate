// Unit tests for languages.js request-format detection and host permissions:
// model-family matching, explicit vs. auto format resolution, match-pattern
// building for remote servers, and permission request de-duplication/failure.
// Run: node tests/languages-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'languages.js'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + JSON.stringify(detail));
    }
}

let permissionHandler = async () => true;
let lastOrigins = null;
const errors = [];
const context = vm.createContext({
    URL,
    console: { error: (...args) => errors.push(args.join(' ')) },
    browser: {
        permissions: {
            async request({ origins }) {
                lastOrigins = origins;
                return permissionHandler(origins);
            }
        }
    }
});
vm.runInContext('var self = globalThis;', context);
vm.runInContext(source, context);

const detectRequestFormat = context.detectRequestFormat;
const resolveRequestFormat = context.resolveRequestFormat;
const hostPermissionPattern = context.hostPermissionPattern;
const ensureHostPermissions = context.ensureHostPermissions;

check('format helpers are exported',
    [detectRequestFormat, resolveRequestFormat, hostPermissionPattern, ensureHostPermissions]
        .every(fn => typeof fn === 'function'));

// ---------------------------------------------------------------------------
// detectRequestFormat
// ---------------------------------------------------------------------------

for (const modelId of [undefined, null, '', 'llama3.2:8b', 'gemma-3-27b']) {
    check(`${JSON.stringify(modelId)} uses the default format`,
        detectRequestFormat(modelId) === 'default', detectRequestFormat(modelId));
}

for (const [modelId, format] of [
    ['TranslateGemma-4b', 'translategemma'],
    ['bartowski/translate-gemma-GGUF', 'translategemma'],
    ['translate_gemma-2b', 'translategemma'],
    ['hunyuan-mt-7b', 'hunyuan'],
    ['HunyuanMT-7B', 'hunyuan'],
    ['hy-mt1.5', 'hunyuan'],
    ['plamo-2-translate', 'plamo']
]) {
    check(`${modelId} is detected as ${format}`, detectRequestFormat(modelId) === format,
        detectRequestFormat(modelId));
}

check('the first matching rule wins (translategemma before plamo)',
    detectRequestFormat('translategemma-plamo') === 'translategemma');
check('hunyuan is matched before plamo',
    detectRequestFormat('plamo-hunyuan-mt') === 'hunyuan');
check('all plain-text formats are registered',
    ['translategemma', 'hunyuan', 'plamo'].every(fmt => context.PLAIN_TEXT_FORMATS.has(fmt))
    && !context.PLAIN_TEXT_FORMATS.has('default'));

// ---------------------------------------------------------------------------
// resolveRequestFormat
// ---------------------------------------------------------------------------

check('missing settings fall back to the default',
    resolveRequestFormat(undefined) === 'default');
check('an auto format is derived from the selected model',
    resolveRequestFormat({ requestFormat: 'auto', selectedModel: 'translate-gemma-2b' }) === 'translategemma');
check('an explicit format is respected',
    resolveRequestFormat({ requestFormat: 'simple', selectedModel: 'translate-gemma-2b' }) === 'simple');
check('an explicit default is respected',
    resolveRequestFormat({ requestFormat: 'default', selectedModel: 'plamo-2' }) === 'default');
check('a missing requestFormat behaves like auto',
    resolveRequestFormat({ selectedModel: 'plamo-2' }) === 'plamo');
check('the modelId argument overrides the selected model',
    resolveRequestFormat({ requestFormat: 'auto', selectedModel: 'llama3' }, 'PLAMO-2') === 'plamo');

// ---------------------------------------------------------------------------
// hostPermissionPattern
// ---------------------------------------------------------------------------

for (const rawUrl of [null, undefined, '', 'not a url']) {
    check(`${JSON.stringify(rawUrl)} needs no permission`, hostPermissionPattern(rawUrl) === null);
}

for (const rawUrl of [
    'http://localhost:11434',
    'http://127.0.0.1:1234',
    'http://[::1]:11434',
    'HTTP://LOCALHOST:11434',
    'https://localhost/v1'
]) {
    check(`${rawUrl} is covered by the static localhost permission`,
        hostPermissionPattern(rawUrl) === null, hostPermissionPattern(rawUrl));
}

check('the port is dropped from the match pattern',
    hostPermissionPattern('http://192.168.1.50:8080') === 'http://192.168.1.50/*',
    hostPermissionPattern('http://192.168.1.50:8080'));
check('the path is dropped from the match pattern',
    hostPermissionPattern('https://ollama.example.com:8443/v1/api') === 'https://ollama.example.com/*',
    hostPermissionPattern('https://ollama.example.com:8443/v1/api'));
check('a hostname that merely starts with localhost is not local',
    hostPermissionPattern('http://localhost.evil.com:8080') === 'http://localhost.evil.com/*',
    hostPermissionPattern('http://localhost.evil.com:8080'));

// ---------------------------------------------------------------------------
// ensureHostPermissions
// ---------------------------------------------------------------------------

lastOrigins = null;
check('no URLs needs no request', await ensureHostPermissions([]) === true && lastOrigins === null);
check('undefined URLs needs no request', await ensureHostPermissions() === true && lastOrigins === null);
check('localhost URLs need no request',
    await ensureHostPermissions(['http://localhost:11434', 'http://127.0.0.1:1234']) === true
    && lastOrigins === null);

lastOrigins = null;
const granted = await ensureHostPermissions([
    'http://192.168.1.50:8080',
    'http://192.168.1.50:11434',
    'https://ollama.example.com/v1',
    'http://localhost:11434',
    'not a url'
]);
check('non-local origins are requested once and deduped',
    JSON.stringify(lastOrigins) === JSON.stringify(['http://192.168.1.50/*', 'https://ollama.example.com/*']),
    lastOrigins);
check('a granted request returns true', granted === true);

permissionHandler = async () => false;
check('a denied request returns false',
    await ensureHostPermissions(['http://192.168.1.50:8080']) === false);

errors.length = 0;
permissionHandler = async () => { throw new Error('denied by policy'); };
check('a failing request returns false',
    await ensureHostPermissions(['http://192.168.1.50:8080']) === false);
check('the failure is logged', errors.some(line => line.includes('Host permission request failed')));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
