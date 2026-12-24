// Cross-page i18n consistency tests for options, popup, and translator pages.
// Verifies en/ja key parity, placeholder variable parity, static HTML data-i18n
// coverage, and shared component (picker.*) keys across consuming dictionaries.
// Run: node tests/i18n-consistency-test.mjs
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

function loadDict(file) {
    let registered = null;
    const ctx = vm.createContext({
        i18nRegister(_ns, dict) { registered = dict; },
        i18nUse() {},
        applyI18nStatic() {}
    });
    vm.runInContext(read(file), ctx);
    return registered;
}

function extractPlaceholders(str) {
    const vars = new Set();
    for (const m of String(str).matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
        vars.add(m[1]);
    }
    return [...vars].sort();
}

const PAGES = [
    { name: 'options', dictFile: 'options/i18n.js', htmlFile: 'options/options.html', usesPicker: true },
    { name: 'popup', dictFile: 'popup/popup-i18n.js', htmlFile: 'popup/popup.html', usesPicker: true },
    { name: 'translator', dictFile: 'translator/i18n.js', htmlFile: 'translator/translator.html', usesPicker: false }
];

// Extract all picker.* keys referenced by components/picker.js
const pickerSrc = read('components/picker.js');
const pickerKeys = [...new Set(
    [...pickerSrc.matchAll(/\bt\(\s*'(picker\.[^']+)'/g)].map(m => m[1])
)].sort();

for (const page of PAGES) {
    console.log(`${page.name} (${page.dictFile} + ${page.htmlFile}):`);
    const dict = loadDict(page.dictFile);
    check(`${page.name}: registers en and ja dictionaries`,
        !!(dict && dict.en && dict.ja));

    const enKeys = Object.keys(dict.en);
    const jaKeys = Object.keys(dict.ja);
    const enSet = new Set(enKeys);
    const jaSet = new Set(jaKeys);

    const missingInJa = enKeys.filter(k => !jaSet.has(k));
    const missingInEn = jaKeys.filter(k => !enSet.has(k));
    check(`${page.name}: en and ja have identical key sets`,
        missingInJa.length === 0 && missingInEn.length === 0,
        { missingInJa, missingInEn });

    const emptyValues = [];
    for (const lang of ['en', 'ja']) {
        for (const [k, v] of Object.entries(dict[lang])) {
            if (typeof v !== 'string' || !v.trim()) emptyValues.push(`${lang}.${k}`);
        }
    }
    check(`${page.name}: all dictionary values are non-empty strings`,
        emptyValues.length === 0, emptyValues);

    const placeholderMismatches = [];
    for (const k of enKeys) {
        if (!jaSet.has(k)) continue;
        const enVars = extractPlaceholders(dict.en[k]);
        const jaVars = extractPlaceholders(dict.ja[k]);
        if (enVars.join(',') !== jaVars.join(',')) {
            placeholderMismatches.push({ key: k, en: enVars, ja: jaVars });
        }
    }
    check(`${page.name}: en and ja interpolation placeholders match`,
        placeholderMismatches.length === 0, placeholderMismatches);

    // Every data-i18n* attribute in HTML must exist in both languages
    const html = read(page.htmlFile);
    const htmlKeys = new Set();
    for (const m of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
        htmlKeys.add(m[1]);
    }
    const missingHtmlKeys = [...htmlKeys].filter(k => !enSet.has(k) || !jaSet.has(k));
    check(`${page.name}: all ${htmlKeys.size} static HTML data-i18n* keys exist in en & ja`,
        missingHtmlKeys.length === 0, missingHtmlKeys);

    check(`${page.name}: page.title exists in both en & ja`,
        enSet.has('page.title') && jaSet.has('page.title'));

    if (page.usesPicker) {
        const missingPicker = pickerKeys.filter(k => !enSet.has(k) || !jaSet.has(k));
        check(`${page.name}: includes all shared components/picker.js keys (${pickerKeys.length})`,
            missingPicker.length === 0, missingPicker);
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
