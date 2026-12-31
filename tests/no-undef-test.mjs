// Static undefined-reference check (a tiny `no-undef` lint).
//
// The extension is made of classic scripts that communicate through globals,
// and every module is an IIFE that destructures its dependencies from a
// namespace object (LctBgCore, ...) or declares its own helpers. A bare
// identifier that is neither declared in its file, nor a known global, nor
// provided by a shared script is a ReferenceError waiting to happen — prompt.js
// had exactly that bug with `debugWarn`, which the unit test masked by
// injecting the missing global. This test catches the class of bug instead of
// the instance: it scans every non-vendor JS file for free identifiers and
// fails if any is not explained by a declaration or a known global.
//
// It is intentionally a heuristic, run-time-free check. Scanning works in two
// steps: first comments, strings, template literal text and regex literals are
// blanked out (regex-vs-division is decided from the previous significant
// token, the usual heuristic; template interpolations ${...} stay as code),
// then declarations are collected file-wide as a superset (variables incl.
// comma lists and destructuring, functions, arrow/method parameters, catch
// bindings, imports) and any remaining identifier read that is neither
// declared nor a known global is reported. Read-shaped positions that are not
// reads — property names after `.`, object keys/labels before `:`, method
// definition names — are skipped. The scan errs toward collecting
// declarations, so a pass means "no unexplained bare references". False
// positives should be fixed by declaring the name properly, or — for genuine
// cross-file globals — by adding it to the allowlist below with a comment
// saying which script provides it.
//
// Run: node tests/no-undef-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { read } from './background-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');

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

// ---------------------------------------------------------------------------
// Collect every JS file that ships, excluding vendor/ and tests/.
// ---------------------------------------------------------------------------

function listJsFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'vendor' || entry.name === 'tests' || entry.name === '.git') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) listJsFiles(full, out);
        else if (entry.name.endsWith('.js')) out.push(path.relative(repo, full).split(path.sep).join('/'));
    }
    return out.sort();
}

const files = listJsFiles(repo);
check('found the extension sources', files.length > 30, files.length);

// ---------------------------------------------------------------------------
// Names provided by shared scripts: run each file once in a fresh VM context
// with benign stubs and harvest the globals it installs. Module bodies run
// their top level (IIFE registration), which is safe with stubs for the
// browser APIs they touch at load time; files that throw partway still expose
// whatever they managed to define first, which is fine for a superset.
// ---------------------------------------------------------------------------

const BUILTIN_GLOBALS = new Set([
    // ECMAScript / Node builtins reachable as bare identifiers
    'globalThis', 'undefined', 'NaN', 'Infinity',
    'Object', 'Array', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt',
    'Math', 'JSON', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError',
    'SyntaxError', 'ReferenceError', 'Promise', 'Map', 'Set', 'WeakMap',
    'WeakSet', 'WeakRef', 'Proxy', 'Reflect', 'Int8Array', 'Uint8Array',
    'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array',
    'Uint32Array', 'Float32Array', 'Float64Array', 'ArrayBuffer',
    'DataView', 'SharedArrayBuffer', 'Atomics', 'parseInt', 'parseFloat',
    'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
    'encodeURI', 'decodeURI', 'queueMicrotask', 'TextEncoder', 'TextDecoder',
    'Intl', 'URL', 'URLSearchParams', 'console', 'setTimeout', 'clearTimeout',
    'setInterval', 'clearInterval', 'requestAnimationFrame',
    'cancelAnimationFrame', 'structuredClone', 'atob', 'btoa', 'fetch',
    'alert', 'confirm', 'prompt', 'eval', 'arguments',
    // browser environment globals these scripts may reference bare
    'window', 'document', 'navigator', 'location', 'self', 'chrome', 'browser',
    'localStorage', 'sessionStorage', 'Node', 'Element', 'HTMLElement',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement',
    'SVGSVGElement', 'SVGElement', 'DOMParser', 'XMLSerializer', 'MutationObserver',
    'IntersectionObserver', 'ResizeObserver', 'getComputedStyle',
    'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'InputEvent',
    'ClipboardItem', 'Image', 'Blob', 'File', 'FileReader', 'FormData',
    'Headers', 'Request', 'Response', 'AbortController', 'AbortSignal',
    'performance', 'crypto', 'speechSynthesis', 'SpeechSynthesisUtterance',
    'PDFViewerApplication', 'pdfjsLib', 'pdfjsViewer', 'importScripts',
    'indexedDB', 'IDBKeyRange', 'IDBDatabase', 'IDBObjectStore', 'IDBRequest',
    'IDBTransaction', 'IDBCursor', 'IDBOpenDBRequest',
    // Node/vm test harness globals (only tests/ use these, but several
    // extension sources are loaded in that context)
    'process', 'Buffer', '__dirname', '__filename', 'module', 'exports', 'require'
]);

// Explicit allowlist for globals a file may reference bare because another
// shipped script (or an HTML page) provides them at runtime, even though the
// harvesting run below cannot execute that provider in isolation. Keep this
// small and justified: the whole point is that new cross-file references go
// through the namespace objects instead.
const KNOWN_CROSS_FILE_GLOBALS = new Set([
    // background worker namespaces and shared-script globals (cache.js,
    // languages.js, settings/defaults.js install these on the global object)
    'LctBgCore', 'LctBgPrompt', 'LctBgProviderCalls', 'LctBgTranslate', 'LctBgProviders',
    'LctBgSettings', 'LctBgGlossary', 'LctBgCandidates', 'LctBgContentInjection', 'LctBgCaptions',
    'LctBgPdfBridge', 'LctBgPdfRedirect', 'LctBgMessages', 'LctPdfStore',
    'LctPdfParagraphs', 'LctSettingsDefaults',
    'cacheGet', 'cacheSet', 'cacheDelete', 'cacheDeleteMany', 'cacheClear', 'cacheGetMany',
    'cacheStats', 'cacheList', 'cacheKey', 'parseCacheKey', 'getLanguageName', 'getLanguageCode', 'resolveRequestFormat',
    'SUPPORTED_LANGUAGES', 'LANGUAGE_NAMES', 'MODEL_FORMAT_RULES',
    // extension-page globals from i18n.js / components/toast.js / components/picker.js; browserAPI
    // is declared at the top of options.js / popup.js / translator.js /
    // content/core.js and read bare by their siblings; and plain browser
    // builtins the harvester cannot provide in a VM context
    'translateInterface', 'applyI18n', 'createPicker', 'showToast',
    'browserAPI', 'NodeFilter', 'history', 'LctTranslateClient'
]);

// Per-directory shared globals. content/, options/ and popup/ are classic
// scripts that share one global scope per directory by design (see the
// header of content/core.js); the state variables are declared in one file
// (dom.js / core.js / widget.js, options.js, popup.js) and read bare by the
// siblings. These names are allowed ONLY inside their own directory — that
// scoping is what makes the lint catch e.g. prompt.js using `debugWarn`
// without importing it from LctBgCore: background/ has no such allowance.
const GROUP_GLOBALS = new Map([
    ['content/', new Set([
        'browserAPI', 'debugLog', 'debugWarn', 'perfMark', 'debugEnabled',
        'i18n', 'state', 'translationInProgress', 'translationCancelled',
        'currentTargetLanguage', 'currentSourceLanguage', 'maxConcurrentRequests',
        'autoTranslateEnabled', 'showGlow', 'mutationObserver', 'pendingNewNodes',
        'autoTranslateDebounceTimer', 'hasTranslationCache', 'isShowingTranslations',
        'pendingTranslationQueue', 'scrollDebounceTimer', 'perfRunStartTs',
        'streamedAppliedCount', 'MIN_TEXT_LENGTH', 'textNodeMap',
        'segmentToNodeIdMap', 'translatedNodeSet', 'nextNodeId',
        'suppressFloatingBtn', 'suppressCancelMessage',
        'floatingButtonEnabled', 'hoverTranslateEnabled', 'hoverTranslateKey',
        'pageTranslationMode', 'activeBatchRequestIds', 'pageTranslationGeneration',
        'imageTranslationGeneration'
    ])],
    ['options/', new Set([
        'currentSettings', 'settingsClient', 'modelPicker', 'langPicker',
        'pdfOcrModelPicker', 'sourceLanguagePicker',
        'composeSourceLanguagePicker', 'composeTargetLanguagePicker',
        'uiLanguagePicker', 'ALL_SIMPLE_SELECTS',
        'providerPicker', 'requestFormatPicker', 'neverLanguagePicker',
        'promptDrafts', 'activePromptFormat', 'glossaryEditorRows',
        'glossaryEditorLoaded', 'glossaryTargetLangPicker',
        'glossaryEditorTargetLang', 'GLOSSARY_RENDER_MAX',
        'CACHE_BROWSER_PAGE_SIZE', 'cacheBrowserState',
        'cacheModePicker', 'cachePersistentAvailable',
        'els', 'elements', 'state', 'uiLanguage'
    ])],
    ['popup/', new Set([
        'currentSettings', 'settingsClient', 'modelPicker',
        'isTranslating', 'providersAvailable', 'providersBlocked',
        'detectedPageLanguage', 'CONTENT_SCRIPTS', 'els', 'elements', 'state'
    ])]
]);

function allowedGlobalsFor(file) {
    const allowed = new Set(providedGlobals);
    for (const [prefix, names] of GROUP_GLOBALS) {
        if (file.startsWith(prefix)) {
            for (const name of names) allowed.add(name);
        }
    }
    return allowed;
}

function benignStub() {
    // A callable, constructible, indexable no-op: enough for module top levels
    // that read properties off browser APIs or register listeners at load.
    const fn = function () { return stub; };
    const stub = new Proxy(fn, {
        get: (target, prop) => {
            if (prop === Symbol.toPrimitive) return () => '';
            return stub;
        },
        set: () => true,
        apply: () => stub,
        construct: () => stub
    });
    return stub;
}

const providedGlobals = new Set(BUILTIN_GLOBALS);
for (const name of KNOWN_CROSS_FILE_GLOBALS) providedGlobals.add(name);

for (const file of files) {
    const source = read(file);
    const context = vm.createContext({
        console,
        self: null,
        window: null,
        setTimeout, clearTimeout, setInterval, clearInterval,
        queueMicrotask,
        chrome: benignStub(),
        browser: benignStub(),
        document: benignStub(),
        navigator: benignStub(),
        location: benignStub(),
        localStorage: benignStub(),
        sessionStorage: benignStub(),
        MutationObserver: benignStub(),
        IntersectionObserver: benignStub(),
        ResizeObserver: benignStub(),
        DOMParser: benignStub(),
        XMLSerializer: benignStub(),
        getComputedStyle: () => benignStub(),
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        performance: benignStub(),
        crypto: benignStub(),
        fetch: () => Promise.resolve(benignStub()),
        AbortController: benignStub(),
        TextEncoder, TextDecoder, URL, URLSearchParams, Blob: benignStub()
    });
    // `self`/`window` must alias the context global so `root.LctX = ...`
    // assignments land on it, exactly as in the worker/pages.
    context.self = context;
    context.window = context;
    context.globalThis = context;
    const before = new Set(Object.keys(context));
    try {
        new vm.Script(source, { filename: file }).runInContext(context);
    } catch (e) {
        // Partial execution is fine: harvest whatever was installed.
    }
    for (const key of Object.keys(context)) {
        if (!before.has(key)) providedGlobals.add(key);
    }
}

// Sanity: the harvester really saw the shared providers.
for (const expected of ['LctBgCore', 'LctBgPrompt', 'LctBgProviderCalls', 'LctBgTranslate']) {
    check(`harvested global ${expected}`, providedGlobals.has(expected));
}

// ---------------------------------------------------------------------------
// Step 1: blank out comments, strings, template literal text and regex
// literals (template interpolations ${...} stay as code), preserving newlines
// so line numbers still line up with the original source.
// ---------------------------------------------------------------------------

const REGEX_PREFIX_KEYWORDS = new Set([
    'return', 'typeof', 'case', 'delete', 'void', 'in', 'instanceof', 'new',
    'throw', 'yield', 'await', 'else', 'do'
]);

const IDENT_START = /[A-Za-z_$]/;
const IDENT_CHAR = /[\w$]/;

const KEYWORDS = new Set([
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
    'default', 'delete', 'do', 'else', 'export', 'extends', 'finally', 'for',
    'function', 'if', 'import', 'in', 'instanceof', 'new', 'return', 'super',
    'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void', 'while', 'with',
    'yield', 'async', 'await', 'let', 'static', 'get', 'set', 'of', 'from',
    'as', 'true', 'false', 'null'
]);

// ---------------------------------------------------------------------------
// Step 2: collect declared names file-wide (a superset: scope is ignored, so
// a name declared anywhere counts everywhere in the file — that only ever
// causes false negatives, never the false positives we are hunting).
// ---------------------------------------------------------------------------

function skipWs(src, i) {
    while (i < src.length && /\s/.test(src[i])) i++;
    return i;
}

function readIdent(src, i) {
    let j = i;
    while (j < src.length && IDENT_CHAR.test(src[j])) j++;
    return [src.slice(i, j), j];
}

// src[start] must be '(' '[' or '{'. Returns [innerText, indexAfterClose].
function extractBalanced(src, start) {
    const open = src[start];
    const close = open === '(' ? ')' : open === '[' ? ']' : '}';
    let depth = 0;
    for (let i = start; i < src.length; i++) {
        if (src[i] === open) depth++;
        else if (src[i] === close) {
            depth--;
            if (depth === 0) return [src.slice(start + 1, i), i + 1];
        }
    }
    return [src.slice(start + 1), src.length];
}

function splitTopLevel(text, sep) {
    const parts = [];
    let depth = 0;
    let cur = '';
    for (const ch of text) {
        if ('([{'.includes(ch)) depth++;
        else if (')]}'.includes(ch)) depth--;
        if (ch === sep && depth === 0) { parts.push(cur); cur = ''; continue; }
        cur += ch;
    }
    parts.push(cur);
    return parts;
}

function topLevelIndex(text, target) {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if ('([{'.includes(ch)) depth++;
        else if (')]}'.includes(ch)) depth--;
        else if (ch === target && depth === 0) return i;
    }
    return -1;
}

// Collect binding names from one pattern piece (identifier, {..} or [..],
// possibly followed by a default value that must not be collected).
function collectPattern(text, into) {
    const eq = topLevelIndex(text, '=');
    let lhs = (eq === -1 ? text : text.slice(0, eq)).trim();
    if (lhs.startsWith('...')) lhs = lhs.slice(3).trim();
    if (!lhs) return;
    if (lhs[0] === '{' || lhs[0] === '[') {
        const isObject = lhs[0] === '{';
        const [inner] = extractBalanced(lhs, 0);
        for (const part of splitTopLevel(inner, ',')) {
            const entry = part.trim();
            if (!entry) continue;
            if (isObject) {
                const colon = topLevelIndex(entry, ':');
                if (colon !== -1) { collectPattern(entry.slice(colon + 1), into); continue; }
            }
            collectPattern(entry, into);
        }
        return;
    }
    if (/^[A-Za-z_$][\w$]*$/.test(lhs)) into.add(lhs);
}

function collectParams(inner, into) {
    for (const part of splitTopLevel(inner, ',')) {
        if (part.trim()) collectPattern(part, into);
    }
}

// Parse a const/let/var declarator list starting at `start` (just past the
// keyword): bindings, then initializers skipped to the next top-level comma.
function parseDeclarators(src, start, into) {
    let i = start;
    while (i < src.length) {
        i = skipWs(src, i);
        const c = src[i];
        if (c === '{' || c === '[') {
            const [, end] = extractBalanced(src, i);
            collectPattern(src.slice(i, end), into);
            i = end;
        } else if (c && IDENT_START.test(c)) {
            const [name, end] = readIdent(src, i);
            into.add(name);
            i = end;
        } else {
            break;
        }
        i = skipWs(src, i);
        if (src[i] === '=') {
            i++;
            let depth = 0;
            while (i < src.length) {
                const ch = src[i];
                if ('([{'.includes(ch)) depth++;
                else if (')]}'.includes(ch)) { if (depth === 0) break; depth--; }
                else if (depth === 0 && ch === ',') break;
                else if (depth === 0 && ch === ';') break;
                else if (depth === 0 && /\s/.test(ch)) {
                    // for-of / for-in heads end the declarator list here.
                    const rest = src.slice(i + 1);
                    if (/^(?:of|in)\b/.test(rest)) break;
                }
                i++;
            }
        }
        i = skipWs(src, i);
        if (src[i] === ',') { i++; continue; }
        break;
    }
}

function stripCommentsAndStrings(source) {
    let out = '';
    let i = 0;
    const n = source.length;
    const stack = []; // {type:'template'} | {type:'expr', depth}
    let canBeRegex = true; // previous significant token allows a regex here

    const blank = (ch) => { out += ch === '\n' ? '\n' : ' '; };

    while (i < n) {
        const top = stack[stack.length - 1];
        const c = source[i];

        if (top && top.type === 'template') {
            if (c === '\\') { blank(c); if (i + 1 < n) blank(source[i + 1]); i += 2; continue; }
            if (c === '`') { stack.pop(); blank(c); canBeRegex = false; i++; continue; }
            if (c === '$' && source[i + 1] === '{') {
                stack.push({ type: 'expr', depth: 1 });
                out += '  '; i += 2;
                canBeRegex = true;
                continue;
            }
            blank(c); i++; continue;
        }

        // Code mode (top level, or inside a template interpolation).
        if (top && top.type === 'expr') {
            if (c === '{') { top.depth++; out += c; canBeRegex = true; i++; continue; }
            if (c === '}') {
                top.depth--;
                if (top.depth === 0) { stack.pop(); blank(c); }
                else out += c;
                canBeRegex = true; i++; continue;
            }
            // fall through: code inside ${ ... } is real code
        }

        if (c === '/' && source[i + 1] === '/') {
            while (i < n && source[i] !== '\n') { out += ' '; i++; }
            continue;
        }
        if (c === '/' && source[i + 1] === '*') {
            out += '  '; i += 2;
            while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
                blank(source[i]); i++;
            }
            if (i < n) { out += '  '; i += 2; }
            continue;
        }
        if (c === "'" || c === '"') {
            const quote = c;
            blank(c); i++;
            while (i < n && source[i] !== quote) {
                if (source[i] === '\\') { blank(source[i]); if (i + 1 < n) blank(source[i + 1]); i += 2; continue; }
                blank(source[i]); i++;
            }
            if (i < n) { blank(source[i]); i++; }
            canBeRegex = false;
            continue;
        }
        if (c === '`') { stack.push({ type: 'template' }); blank(c); i++; continue; }
        if (c === '/' && canBeRegex) {
            // Regex literal: consume to the closing slash outside [] classes.
            blank(c); i++;
            let inClass = false;
            let closed = false;
            while (i < n) {
                const rc = source[i];
                if (rc === '\n') break; // unterminated — bail out as division
                blank(rc); i++;
                if (rc === '\\') { if (i < n) { blank(source[i]); i++; } continue; }
                if (rc === '[') inClass = true;
                else if (rc === ']') inClass = false;
                else if (rc === '/' && !inClass) { closed = true; break; }
            }
            if (closed) {
                while (i < n && IDENT_CHAR.test(source[i])) { blank(source[i]); i++; }
                canBeRegex = false;
            } else {
                canBeRegex = true;
            }
            continue;
        }
        if (IDENT_START.test(c)) {
            let j = i;
            while (j < n && IDENT_CHAR.test(source[j])) j++;
            const word = source.slice(i, j);
            out += word;
            canBeRegex = REGEX_PREFIX_KEYWORDS.has(word);
            i = j;
            continue;
        }
        if (/[0-9]/.test(c)) {
            let j = i;
            while (j < n && /[\w.]/.test(source[j])) j++;
            out += source.slice(i, j);
            canBeRegex = false;
            i = j;
            continue;
        }
        if (c === '.') {
            if (source.startsWith('...', i)) { out += '...'; canBeRegex = true; i += 3; }
            else { out += c; canBeRegex = false; i++; }
            continue;
        }
        if (c === '+' || c === '-') {
            if (source[i + 1] === c) {
                // ++/--: keep the previous regex context either way.
                out += c + c; i += 2;
                continue;
            }
            out += c; canBeRegex = true; i++;
            continue;
        }
        if (c === ')' || c === ']') { out += c; canBeRegex = false; i++; continue; }
        if (c === '}') { out += c; canBeRegex = true; i++; continue; }
        if (/\s/.test(c)) { out += c; i++; continue; }
        out += c; canBeRegex = true; i++;
    }
    return out;
}

function collectDeclared(source) {
    const declared = new Set();

    // Variable declarations (incl. comma lists, destructuring, for-of/in heads).
    for (const m of source.matchAll(/\b(?:const|let|var)\b/g)) {
        parseDeclarators(source, m.index + m[0].length, declared);
    }

    // Function declarations/expressions: name + parameters.
    for (const m of source.matchAll(/\bfunction\b/g)) {
        let i = skipWs(source, m.index + m[0].length);
        if (source[i] === '*') i = skipWs(source, i + 1);
        if (i < source.length && IDENT_START.test(source[i])) {
            const [name, end] = readIdent(source, i);
            declared.add(name);
            i = skipWs(source, end);
        }
        if (source[i] === '(') {
            const [inner] = extractBalanced(source, i);
            collectParams(inner, declared);
        }
    }

    // Arrow function parameters: (a, b) => ... and a => ...
    for (const m of source.matchAll(/=>/g)) {
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(source[j])) j--;
        if (j < 0) continue;
        if (source[j] === ')') {
            let depth = 0;
            let k = j;
            for (; k >= 0; k--) {
                if (source[k] === ')') depth++;
                else if (source[k] === '(') { depth--; if (depth === 0) break; }
            }
            if (k >= 0) {
                const [inner] = extractBalanced(source, k);
                collectParams(inner, declared);
            }
        } else if (IDENT_CHAR.test(source[j])) {
            let k = j;
            while (k >= 0 && IDENT_CHAR.test(source[k])) k--;
            declared.add(source.slice(k + 1, j + 1));
        }
    }

    // Object/class method parameters: name(params) { — a call followed by a
    // bare block is not valid JS, so this shape is unambiguous.
    const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);
    for (const m of source.matchAll(/\(/g)) {
        const [, end] = extractBalanced(source, m.index);
        const after = skipWs(source, end);
        if (source[after] !== '{') continue;
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(source[j])) j--;
        if (j < 0 || !IDENT_CHAR.test(source[j])) continue;
        let k = j;
        while (k >= 0 && IDENT_CHAR.test(source[k])) k--;
        const name = source.slice(k + 1, j + 1);
        if (CONTROL.has(name)) continue;
        if (source[k] === '.') continue; // a call: obj.method(...)
        const [inner] = extractBalanced(source, m.index);
        collectParams(inner, declared);
    }

    // catch bindings: catch (e) / catch ({ message })
    for (const m of source.matchAll(/\bcatch\b/g)) {
        const i = skipWs(source, m.index + m[0].length);
        if (source[i] === '(') {
            const [inner] = extractBalanced(source, i);
            collectPattern(inner, declared);
        }
    }

    // class NAME
    for (const m of source.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);

    // import bindings: import X, { a, b as c } from ... / import * as ns
    for (const m of source.matchAll(/\bimport\s+([\s\S]*?)\s+from\b/g)) {
        const clause = m[1];
        for (const part of clause.split(',')) {
            const p = part.trim().replace(/^\*\s*as\s*/, '').replace(/[{}]/g, '').trim();
            const asMatch = p.match(/^[\w$]+\s+as\s+([\w$]+)$/);
            if (p && /^[A-Za-z_$][\w$]*$/.test(p)) declared.add(p);
            else if (asMatch) declared.add(asMatch[1]);
        }
    }
    for (const m of source.matchAll(/\bimport\s*\*\s*as\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);

    return declared;
}

// ---------------------------------------------------------------------------
// Step 3: report identifier reads that nothing declares or provides.
// ---------------------------------------------------------------------------

function findFreeIdentifiers(source, allowed) {
    const declared = collectDeclared(source);
    const free = new Map(); // name -> line numbers
    const re = /(?<![\w$.#])[A-Za-z_$][\w$]*/g;
    let line = 1;
    let scannedUpTo = 0;
    let m;
    while ((m = re.exec(source)) !== null) {
        for (let k = scannedUpTo; k < m.index; k++) {
            if (source[k] === '\n') line++;
        }
        scannedUpTo = m.index;
        const name = m[0];
        if (KEYWORDS.has(name)) continue;
        if (declared.has(name)) continue;
        if (allowed.has(name)) continue;
        const j = skipWs(source, m.index + name.length);
        // `name:` — object key or label, not a read.
        if (source[j] === ':') continue;
        // `name(...) {` — method/function definition name, not a read.
        if (source[j] === '(') {
            const [, end] = extractBalanced(source, j);
            if (source[skipWs(source, end)] === '{') continue;
        }
        if (!free.has(name)) free.set(name, []);
        free.get(name).push(line);
    }
    return free;
}

const failures = [];
for (const file of files) {
    const cleaned = stripCommentsAndStrings(read(file));
    const free = findFreeIdentifiers(cleaned, allowedGlobalsFor(file));
    if (free.size > 0) {
        const detail = [...free.entries()].map(([name, lns]) =>
            `${name} (lines ${[...new Set(lns)].slice(0, 5).join(', ')})`).join('; ');
        failures.push(`${file}: ${detail}`);
    }
}

check('no unexplained bare identifiers in shipped scripts', failures.length === 0,
    failures.length ? failures.slice(0, 20) : undefined);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
