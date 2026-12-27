// Options page UX guards: unsaved-changes indicator, confirmation dialog,
// progressive disclosure for PDF OCR, accessibility wiring, and translations
// for every static i18n key in options.html.
//
// Browser-free: HTML/JS sources are inspected as text and the i18n dictionary
// is evaluated in a VM, so this catches broken references and missing strings
// without launching a browser.
//
// Run: node tests/options-ux-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { read } from './background-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');

let pass = 0, fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)));
    }
}

const html = read('options/options.html');
const optionsJs = read('options/options.js');
const eventsJs = read('options/events.js');
const autoJs = read('options/autotranslate.js');

// --- Unsaved-changes indicator & save UX ------------------------------------
check('options HTML has the unsaved indicator',
    /id="unsavedIndicator"[^>]*role="status"[^>]*aria-live="polite"[^>]*hidden/.test(html));
check('unsaved indicator is translated', html.includes('data-i18n="footer.unsaved"'));
check('options.js tracks a persisted baseline', optionsJs.includes('savedSettingsBaseline'));
check('options.js defines the dirty-state helpers',
    ['function updateDirtyState', 'function resetDirtyBaseline', 'async function persistSettings',
        'function adoptPersistedValues', 'function collectSettings', 'function hasUnsavedChanges']
        .every(name => optionsJs.includes(name)));
check('settings are diffed against the persisted baseline',
    /\bSettingsClient\.settingsPatch\(savedSettingsBaseline,\s*collectSettings\(\)\)/.test(optionsJs));
check('every options save goes through persistSettings',
    !/settingsClient\.save\s*\(/.test(autoJs)
    && !/settingsClient\.save\s*\(/.test(eventsJs)
    && (optionsJs.match(/settingsClient\.save\s*\(/g) || []).length === 1);
check('events.js refreshes dirty state on edits and has the Ctrl/Cmd+S shortcut',
    /addEventListener\('input',\s*updateDirtyState\)/.test(eventsJs)
    && /addEventListener\('change',\s*updateDirtyState\)/.test(eventsJs)
    && /e\.ctrlKey \|\| e\.metaKey/.test(eventsJs));
check('events.js warns before leaving with unsaved changes', eventsJs.includes("addEventListener('beforeunload'"));
check('save and reset failures surface a translated error toast',
    eventsJs.includes("t('toast.saveFailed')") && eventsJs.includes("t('toast.resetFailed')"));

// --- Confirmation dialog ------------------------------------------------------
check('options HTML has a native confirmation dialog',
    /<dialog id="confirmDialog"[^>]*aria-labelledby="confirmDialogTitle"[^>]*aria-describedby="confirmDialogMessage"/.test(html));
check('confirm dialog has cancel and confirm buttons',
    html.includes('id="confirmDialogCancel"') && html.includes('id="confirmDialogConfirm"'));
check('options.js defines the confirmAction dialog helper',
    optionsJs.includes('function confirmAction') && optionsJs.includes('function initConfirmDialog'));
check('reset, clear cache, delete shown cache, and clear glossary all ask through confirmAction',
    (eventsJs.match(/await confirmAction\(/g) || []).length === 4);
check('no native confirm() calls remain in options scripts',
    !/\bconfirm\(/.test(eventsJs.replace(/confirmAction\(/g, '')));

// --- PDF OCR progressive disclosure -----------------------------------------
check('OCR settings live inside a hidden #pdfOcrOptions wrapper',
    html.includes('<div id="pdfOcrOptions" hidden>'));
const pdfOcrStart = html.indexOf('<div id="pdfOcrOptions" hidden>');
const pdfOcrEnd = html.indexOf('</section>', pdfOcrStart);
check('OCR fields and server note are inside the wrapper',
    pdfOcrStart !== -1
    && html.indexOf('id="pdfOcrModelTrigger"', pdfOcrStart) > pdfOcrStart
    && html.indexOf('id="pdfOcrModelTrigger"', pdfOcrStart) < pdfOcrEnd
    && html.indexOf('data-i18n="pdf.ocrServerNote"', pdfOcrStart) < pdfOcrEnd);
check('options.js toggles the OCR fields visibility',
    optionsJs.includes('function updatePdfOcrVisibility') && optionsJs.includes('updatePdfOcrVisibility();')
    && eventsJs.includes("updatePdfOcrVisibility"));
check('long PDF notes are consolidated into the redirect description (legacy details notes removed)',
    html.includes('data-i18n="pdf.autoRedirectDesc"')
    && !html.includes('pdf.downloadNote')
    && !html.includes('pdf.nativeViewerNote'));

// --- Accessibility wiring -----------------------------------------------------
check('skip link precedes the layout', html.indexOf('class="skip-link"') !== -1
    && html.indexOf('class="skip-link"') < html.indexOf('class="app-layout"'));
check('main content is a focusable skip target', /<main[^>]*id="content-main"[^>]*tabindex="-1"/.test(html));
check('toast is a polite live region', /<div id="toast"[^>]*role="status"[^>]*aria-live="polite"/.test(html));
check('navigation icons are decorative', !/<span class="nav-icon">/.test(html)
    && (html.match(/<span class="nav-icon" aria-hidden="true">/g) || []).length === 7);

const ids = new Set();
const duplicateIds = [];
for (const m of html.matchAll(/\sid="([^"]+)"/g)) {
    if (ids.has(m[1])) duplicateIds.push(m[1]);
    ids.add(m[1]);
}
check('no duplicate ids in options.html', duplicateIds.length === 0, duplicateIds);

const badReferences = [];
for (const attr of ['aria-labelledby', 'aria-describedby']) {
    for (const m of html.matchAll(new RegExp(attr + '="([^"]+)"', 'g'))) {
        for (const id of m[1].split(/\s+/)) if (!ids.has(id)) badReferences.push([attr, id]);
    }
}
for (const m of html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)) {
    if (!ids.has(m[1])) badReferences.push(['label for', m[1]]);
}
check('every aria-labelledby / aria-describedby / label-for points at a real id',
    badReferences.length === 0, badReferences);

const toggleIds = [
    'pageBilingualMode', 'autoTranslatePages', 'floatingButton', 'hoverTranslateEnabled', 'mailBannerEnabled', 'composeTranslationEnabled',
    'pdfAutoRedirect', 'pdfOcrEnabled', 'imageTranslationEnabled', 'useStructuredOutput', 'plainTextFallback',
    'showGlow', 'useGlossary', 'debugLogging'
];
const unlabeled = toggleIds.filter(id => {
    const m = html.match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'));
    return !m || !/aria-labelledby="[^"]+"/.test(m[0]);
});
check('every toggle switch has an accessible name', unlabeled.length === 0, unlabeled);

// --- i18n coverage & picker wiring -------------------------------------------
const dict = vm.runInContext(
    read('options/i18n.js') + '\nOPTIONS_I18N;',
    vm.createContext({ i18nRegister() {}, i18nUse() {}, applyI18nStatic() {} })
);
const staticKeys = new Set();
for (const m of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) staticKeys.add(m[1]);
const missingStatic = [...staticKeys].filter(k => !dict.en[k] || !dict.ja[k]);
check('every static data-i18n key exists in both languages',
    missingStatic.length === 0, missingStatic);

const requiredNewKeys = [
    'a11y.skipToContent', 'common.cancel', 'common.details', 'footer.unsaved',
    'glossary.filterLabel', 'glossary.newTermLabel', 'glossary.newTranslationLabel', 'glossary.tsvSummary',
    'toast.saveFailed', 'toast.resetFailed',
    'confirm.resetTitle', 'confirm.resetMessage', 'confirm.resetConfirm',
    'confirm.clearCacheTitle', 'confirm.clearCacheMessage', 'confirm.clearCacheConfirm',
    'confirm.clearGlossaryTitle', 'confirm.clearGlossary', 'confirm.clearGlossaryConfirm'
];
const missingNew = requiredNewKeys.filter(k => !dict.en[k] || !dict.ja[k]);
check('new UX strings exist in both languages', missingNew.length === 0, missingNew);

check('data-i18n-aria-label is applied by the shared i18n core',
    read('i18n.js').includes("data-i18n-aria-label")
    && html.includes('data-i18n-aria-label="model.searchPlaceholder"'));
check('hidden search inputs are labelled', html.includes('data-i18n-aria-label="lang.searchPlaceholder"')
    && (html.match(/data-i18n-aria-label="model.searchPlaceholder"/g) || []).length === 2);

check('picker returns focus to its trigger after selection',
    read('components/picker.js').includes('els.trigger.focus();'));

check('sidebar has cross-category search input and empty state',
    html.includes('id="settingsSearch"') && html.includes('id="settingsSearchEmpty"'));
check('options.html defaults to showing only the first tab panel',
    html.includes('id="section-general">')
    && ['section-browsing', 'section-compose', 'section-pdf', 'section-glossary', 'section-cache', 'section-advanced']
        .every(id => html.includes(`id="${id}" hidden`)));
check('sidebar navigation switches tabs and maps legacy hashes',
    eventsJs.includes('function initSidebarNavigation()')
    && eventsJs.includes('LEGACY_HASH_MAP')
    && eventsJs.includes('function applySearchFilter'));
check('options.js initializes sidebar tab navigation',
    optionsJs.includes('initSidebarNavigation();'));

// --- collectCustomPrompts normalization --------------------------------------
const promptCtx = vm.createContext({
    currentSettings: { customPrompts: {} },
    elements: {
        systemPrompt: { value: '' },
        userPrompt: { value: '' }
    }
});
vm.runInContext(read('prompt-templates.js'), promptCtx);
vm.runInContext(read('options/prompts.js'), promptCtx);
const promptResult = vm.runInContext(`(() => {
    const fallback = PROMPT_TEMPLATES.default;
    activePromptFormat = 'default';
    elements.systemPrompt.value = fallback.system;
    elements.userPrompt.value = fallback.user;
    const untouched = collectCustomPrompts();
    elements.userPrompt.value = fallback.user + ' extra';
    const edited = collectCustomPrompts();
    promptDrafts = { simple: { system: 'x', user: 'y' } };
    activePromptFormat = 'auto';
    const withDraft = collectCustomPrompts();
    return { untouched, edited, withDraft };
})()`, promptCtx);
check('collectCustomPrompts drops an untouched built-in template',
    Object.keys(promptResult.untouched).length === 0, promptResult.untouched);
check('collectCustomPrompts keeps an edited prompt',
    promptResult.edited.default === undefined ? false
        : promptResult.edited.default.user.endsWith(' extra'), promptResult.edited);
check('collectCustomPrompts keeps drafts and saved overrides',
    promptResult.withDraft.simple?.system === 'x');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
