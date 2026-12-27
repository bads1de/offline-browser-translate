/**
 * Options page core: shared state, pickers, settings load/save, model and
 * cache helpers, UI-language plumbing, and the page entry point.
 *
 * The feature sections live in sibling classic scripts loaded after this one
 * (prompts.js, glossary.js, autotranslate.js, events.js). They share these
 * globals: elements, currentSettings, settingsClient/browserAPI, the pickers,
 * and showToast(). init() runs on DOMContentLoaded, after every script loaded.
 */

// Use browser API with chrome fallback for Firefox compatibility
const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
const settingsClient = SettingsClient.createSettingsClient(browserAPI);

// DEFAULT_SETTINGS lives in ../settings/defaults.js, shared with the other pages.

// DOM Elements
const elements = {
    providerPickerEl: document.getElementById('providerPickerEl'),
    providerTrigger: document.getElementById('providerTrigger'),
    providerTriggerLabel: document.getElementById('providerTriggerLabel'),
    providerMenu: document.getElementById('providerMenu'),
    providerList: document.getElementById('providerList'),
    ollamaUrl: document.getElementById('ollamaUrl'),
    lmstudioUrl: document.getElementById('lmstudioUrl'),
    modelPickerEl: document.getElementById('modelPickerEl'),
    modelTrigger: document.getElementById('modelTrigger'),
    modelTriggerLabel: document.getElementById('modelTriggerLabel'),
    modelMenu: document.getElementById('modelMenu'),
    modelSearch: document.getElementById('modelSearch'),
    modelList: document.getElementById('modelList'),
    refreshModels: document.getElementById('refreshModels'),
    sourceLanguagePickerEl: document.getElementById('sourceLanguagePickerEl'),
    sourceLanguageTrigger: document.getElementById('sourceLanguageTrigger'),
    sourceLanguageTriggerLabel: document.getElementById('sourceLanguageTriggerLabel'),
    sourceLanguageMenu: document.getElementById('sourceLanguageMenu'),
    sourceLanguageList: document.getElementById('sourceLanguageList'),
    sourceLanguageGroup: document.getElementById('sourceLanguageGroup'),
    targetLangPickerEl: document.getElementById('targetLangPickerEl'),
    targetLangTrigger: document.getElementById('targetLangTrigger'),
    targetLangTriggerLabel: document.getElementById('targetLangTriggerLabel'),
    targetLangMenu: document.getElementById('targetLangMenu'),
    targetLangSearch: document.getElementById('targetLangSearch'),
    targetLangList: document.getElementById('targetLangList'),
    requestFormatPickerEl: document.getElementById('requestFormatPickerEl'),
    requestFormatTrigger: document.getElementById('requestFormatTrigger'),
    requestFormatTriggerLabel: document.getElementById('requestFormatTriggerLabel'),
    requestFormatMenu: document.getElementById('requestFormatMenu'),
    requestFormatList: document.getElementById('requestFormatList'),
    formatDescription: document.getElementById('formatDescription'),
    promptEditor: document.getElementById('promptEditor'),
    promptEditorHint: document.getElementById('promptEditorHint'),
    systemPrompt: document.getElementById('systemPrompt'),
    userPrompt: document.getElementById('userPrompt'),
    maxTokens: document.getElementById('maxTokens'),
    maxItems: document.getElementById('maxItems'),
    maxConcurrent: document.getElementById('maxConcurrent'),
    maxConcurrentValue: document.getElementById('maxConcurrentValue'),
    temperature: document.getElementById('temperature'),
    temperatureValue: document.getElementById('temperatureValue'),
    useStructuredOutput: document.getElementById('useStructuredOutput'),
    plainTextFallback: document.getElementById('plainTextFallback'),
    showGlow: document.getElementById('showGlow'),
    pageBilingualMode: document.getElementById('pageBilingualMode'),
    bilingualStyle: document.getElementById('bilingualStyle'),
    cacheModePickerEl: document.getElementById('cacheModePickerEl'),
    cacheModeTrigger: document.getElementById('cacheModeTrigger'),
    cacheModeTriggerLabel: document.getElementById('cacheModeTriggerLabel'),
    cacheModeMenu: document.getElementById('cacheModeMenu'),
    cacheModeList: document.getElementById('cacheModeList'),
    cacheBackendWarning: document.getElementById('cacheBackendWarning'),
    cacheAdmissionGroup: document.getElementById('cacheAdmissionGroup'),
    cacheAdmissionMode: document.getElementById('cacheAdmissionMode'),
    cacheAutoCandidates: document.getElementById('cacheAutoCandidates'),
    clearCache: document.getElementById('clearCache'),
    cacheCount: document.getElementById('cacheCount'),
    cacheStatsBar: document.getElementById('cacheStatsBar'),
    cacheStatStoredLabel: document.getElementById('cacheStatStoredLabel'),
    cacheStatStored: document.getElementById('cacheStatStored'),
    cacheStatHits: document.getElementById('cacheStatHits'),
    cacheStatPromoted: document.getElementById('cacheStatPromoted'),
    toggleCacheBrowser: document.getElementById('toggleCacheBrowser'),
    cacheBrowser: document.getElementById('cacheBrowser'),
    cacheSearchInput: document.getElementById('cacheSearchInput'),
    cacheSortSelect: document.getElementById('cacheSortSelect'),
    refreshCacheList: document.getElementById('refreshCacheList'),
    deleteShownCache: document.getElementById('deleteShownCache'),
    cacheBrowserMeta: document.getElementById('cacheBrowserMeta'),
    cacheBrowserList: document.getElementById('cacheBrowserList'),
    cacheBrowserPager: document.getElementById('cacheBrowserPager'),
    cachePrevPage: document.getElementById('cachePrevPage'),
    cachePageInfo: document.getElementById('cachePageInfo'),
    cacheNextPage: document.getElementById('cacheNextPage'),
    debugLogging: document.getElementById('debugLogging'),
    useGlossary: document.getElementById('useGlossary'),
    glossarySettings: document.getElementById('glossarySettings'),
    glossaryCandidatesBox: document.getElementById('glossaryCandidatesBox'),
    glossaryCandidatesBadge: document.getElementById('glossaryCandidatesBadge'),
    glossaryCandidatesList: document.getElementById('glossaryCandidatesList'),
    refreshGlossaryCandidates: document.getElementById('refreshGlossaryCandidates'),
    applyGlossaryCandidates: document.getElementById('applyGlossaryCandidates'),
    glossaryInsightsBox: document.getElementById('glossaryInsightsBox'),
    refreshGlossaryInsights: document.getElementById('refreshGlossaryInsights'),
    glossaryDomainProfiles: document.getElementById('glossaryDomainProfiles'),
    glossaryStaleBadge: document.getElementById('glossaryStaleBadge'),
    glossaryStaleList: document.getElementById('glossaryStaleList'),
    pruneStaleGlossary: document.getElementById('pruneStaleGlossary'),
    // new glossary UI elements
    glossaryTargetLangPickerEl: document.getElementById('glossaryTargetLangPickerEl'),
    glossaryTargetLangTrigger: document.getElementById('glossaryTargetLangTrigger'),
    glossaryTargetLangTriggerLabel: document.getElementById('glossaryTargetLangTriggerLabel'),
    glossaryTargetLangMenu: document.getElementById('glossaryTargetLangMenu'),
    glossaryTargetLangList: document.getElementById('glossaryTargetLangList'),
    glossaryRows: document.getElementById('glossaryRows'),
    glossaryFilter: document.getElementById('glossaryFilter'),
    glossaryRowsNote: document.getElementById('glossaryRowsNote'),
    glossaryStatusBadge: document.getElementById('glossaryStatusBadge'),
    glossaryTargetInfo: document.getElementById('glossaryTargetInfo'),
    glossaryUnsavedHint: document.getElementById('glossaryUnsavedHint'),
    newTermSource: document.getElementById('newTermSource'),
    newTermTarget: document.getElementById('newTermTarget'),
    addGlossaryTerm: document.getElementById('addGlossaryTerm'),
    saveGlossary: document.getElementById('saveGlossary'),
    clearGlossary: document.getElementById('clearGlossary'),
    glossaryImportFile: document.getElementById('glossaryImportFile'),
    glossaryExportBtn: document.getElementById('glossaryExportBtn'),
    floatingButton: document.getElementById('floatingButton'),
    hoverTranslateEnabled: document.getElementById('hoverTranslateEnabled'),
    hoverTranslateOptions: document.getElementById('hoverTranslateOptions'),
    hoverTranslateKey: document.getElementById('hoverTranslateKey'),
    autoTranslatePages: document.getElementById('autoTranslatePages'),
    autoTranslateOptions: document.getElementById('autoTranslateOptions'),
    mailBannerEnabled: document.getElementById('mailBannerEnabled'),
    youtubeCaptionAutoEnable: document.getElementById('youtubeCaptionAutoEnable'),
    youtubeCaptionPrefetchSeconds: document.getElementById('youtubeCaptionPrefetchSeconds'),
    youtubeCaptionPrefetchValue: document.getElementById('youtubeCaptionPrefetchValue'),
    composeTranslationEnabled: document.getElementById('composeTranslationEnabled'),
    composeOptions: document.getElementById('composeOptions'),
    composeSourceLanguagePickerEl: document.getElementById('composeSourceLanguagePickerEl'),
    composeSourceLanguageTrigger: document.getElementById('composeSourceLanguageTrigger'),
    composeSourceLanguageTriggerLabel: document.getElementById('composeSourceLanguageTriggerLabel'),
    composeSourceLanguageMenu: document.getElementById('composeSourceLanguageMenu'),
    composeSourceLanguageList: document.getElementById('composeSourceLanguageList'),
    composeTargetLanguagePickerEl: document.getElementById('composeTargetLanguagePickerEl'),
    composeTargetLanguageTrigger: document.getElementById('composeTargetLanguageTrigger'),
    composeTargetLanguageTriggerLabel: document.getElementById('composeTargetLanguageTriggerLabel'),
    composeTargetLanguageMenu: document.getElementById('composeTargetLanguageMenu'),
    composeTargetLanguageList: document.getElementById('composeTargetLanguageList'),
    pdfAutoRedirect: document.getElementById('pdfAutoRedirect'),
    pdfOcrEnabled: document.getElementById('pdfOcrEnabled'),
    imageTranslationEnabled: document.getElementById('imageTranslationEnabled'),
    pdfOcrOptions: document.getElementById('pdfOcrOptions'),
    pdfOcrModelPickerEl: document.getElementById('pdfOcrModelPickerEl'),
    pdfOcrModelTrigger: document.getElementById('pdfOcrModelTrigger'),
    pdfOcrModelTriggerLabel: document.getElementById('pdfOcrModelTriggerLabel'),
    pdfOcrModelMenu: document.getElementById('pdfOcrModelMenu'),
    pdfOcrModelSearch: document.getElementById('pdfOcrModelSearch'),
    pdfOcrModelList: document.getElementById('pdfOcrModelList'),
    pdfOcrProfile: document.getElementById('pdfOcrProfile'),
    pdfOcrMaxEdge: document.getElementById('pdfOcrMaxEdge'),
    pdfOcrMaxTokens: document.getElementById('pdfOcrMaxTokens'),
    neverLanguagePickerEl: document.getElementById('neverLanguagePickerEl'),
    neverLanguageTrigger: document.getElementById('neverLanguageTrigger'),
    neverLanguageTriggerLabel: document.getElementById('neverLanguageTriggerLabel'),
    neverLanguageMenu: document.getElementById('neverLanguageMenu'),
    neverLanguagePickerList: document.getElementById('neverLanguagePickerList'),
    addNeverLanguage: document.getElementById('addNeverLanguage'),
    neverLanguageList: document.getElementById('neverLanguageList'),
    neverSiteInput: document.getElementById('neverSiteInput'),
    addNeverSite: document.getElementById('addNeverSite'),
    neverSiteList: document.getElementById('neverSiteList'),
    translateGemmaHelp: document.getElementById('translateGemmaHelp'),
    copyTemplate: document.getElementById('copyTemplate'),
    saveSettings: document.getElementById('saveSettings'),
    resetSettings: document.getElementById('resetSettings'),
    unsavedIndicator: document.getElementById('unsavedIndicator'),
    confirmDialog: document.getElementById('confirmDialog'),
    confirmDialogTitle: document.getElementById('confirmDialogTitle'),
    confirmDialogMessage: document.getElementById('confirmDialogMessage'),
    confirmDialogCancel: document.getElementById('confirmDialogCancel'),
    confirmDialogConfirm: document.getElementById('confirmDialogConfirm'),
    uiLanguagePickerEl: document.getElementById('uiLanguagePickerEl'),
    uiLanguageTrigger: document.getElementById('uiLanguageTrigger'),
    uiLanguageTriggerLabel: document.getElementById('uiLanguageTriggerLabel'),
    uiLanguageMenu: document.getElementById('uiLanguageMenu'),
    uiLanguageList: document.getElementById('uiLanguageList'),
    toast: document.getElementById('toast')
};

let currentSettings = { ...DEFAULT_SETTINGS };

// Snapshot of what is actually persisted, used by the unsaved-changes indicator.
let savedSettingsBaseline = null;

// The picker factories and createSimpleSelect() live in
// ../components/picker.js, shared with the popup page.

// Full language list as { value, label } options, sorted by display name —
// shared by every simple-select that offers a language choice.
function sortedLanguageOptions() {
    return Object.entries(LANGUAGES)
        .sort((a, b) => a[1].localeCompare(b[1]))
        .map(([code, name]) => ({ value: code, label: name }));
}

const langPicker = createLanguagePicker({
    els: {
        picker: elements.targetLangPickerEl,
        trigger: elements.targetLangTrigger,
        label: elements.targetLangTriggerLabel,
        menu: elements.targetLangMenu,
        search: elements.targetLangSearch,
        list: elements.targetLangList,
    },
});

const modelPicker = createModelPicker({
    els: {
        picker: elements.modelPickerEl,
        trigger: elements.modelTrigger,
        label: elements.modelTriggerLabel,
        menu: elements.modelMenu,
        search: elements.modelSearch,
        list: elements.modelList,
    },
});

// Same server model list as the translation model, picked from a dropdown
// instead of typed by hand: the id is whatever /v1/models returned.
const pdfOcrModelPicker = elements.pdfOcrModelPickerEl ? createModelPicker({
    els: {
        picker: elements.pdfOcrModelPickerEl,
        trigger: elements.pdfOcrModelTrigger,
        label: elements.pdfOcrModelTriggerLabel,
        menu: elements.pdfOcrModelMenu,
        search: elements.pdfOcrModelSearch,
        list: elements.pdfOcrModelList,
    },
}) : null;

function initTargetLangPicker() {
    langPicker.onChange = (code) => {
        currentSettings.targetLanguage = code;
        updateDirtyState();
    };
    langPicker.onPinnedChange = (pinned) => {
        currentSettings.pinnedLanguages = pinned;
        saveCurrentSettings();
    };
    langPicker.init();
}

function initModelPicker() {
    modelPicker.onChange = (id) => {
        currentSettings.selectedModel = id;
        updateFormatDescription(requestFormatPicker.getValue());
        updateVisibility();
        updateDirtyState();
    };
    modelPicker.onPinnedChange = (pinned) => {
        currentSettings.pinnedModels = pinned;
        saveCurrentSettings();
    };
    modelPicker.init();
    if (pdfOcrModelPicker) {
        pdfOcrModelPicker.onChange = (id) => {
            currentSettings.pdfOcrModel = id;
            updateDirtyState();
        };
        pdfOcrModelPicker.init();
    }
}


// ============================================================================
// Simple-select pickers: provider, source language, request format, cache
// mode, glossary target language, and the "never auto-translate" language
// combo. None of these need search or pinning, just a styled stand-in for
// the plain <select> they used to be.
// ============================================================================

const providerPicker = createSimpleSelect({
    els: {
        picker: elements.providerPickerEl,
        trigger: elements.providerTrigger,
        label: elements.providerTriggerLabel,
        menu: elements.providerMenu,
        list: elements.providerList,
    },
    getOptions: () => {
        return [
            { value: 'auto', label: t('provider.auto') },
            { value: 'ollama', label: t('provider.ollama') },
            { value: 'lmstudio', label: t('provider.lmstudio') },
        ];
    },
    initialValue: 'auto',
});

const sourceLanguagePicker = createSimpleSelect({
    els: {
        picker: elements.sourceLanguagePickerEl,
        trigger: elements.sourceLanguageTrigger,
        label: elements.sourceLanguageTriggerLabel,
        menu: elements.sourceLanguageMenu,
        list: elements.sourceLanguageList,
    },
    getOptions: () => [{ value: 'auto', label: t('sourceLang.auto') }, ...sortedLanguageOptions()],
    initialValue: 'auto',
});

const composeSourceLanguagePicker = createSimpleSelect({
    els: {
        picker: elements.composeSourceLanguagePickerEl,
        trigger: elements.composeSourceLanguageTrigger,
        label: elements.composeSourceLanguageTriggerLabel,
        menu: elements.composeSourceLanguageMenu,
        list: elements.composeSourceLanguageList,
    },
    getOptions: () => [{ value: 'auto', label: t('compose.sourceAuto') }, ...sortedLanguageOptions()],
    initialValue: 'auto',
});

const composeTargetLanguagePicker = createSimpleSelect({
    els: {
        picker: elements.composeTargetLanguagePickerEl,
        trigger: elements.composeTargetLanguageTrigger,
        label: elements.composeTargetLanguageTriggerLabel,
        menu: elements.composeTargetLanguageMenu,
        list: elements.composeTargetLanguageList,
    },
    getOptions: sortedLanguageOptions,
    initialValue: 'en',
});

// Localized display label for a request format id (also used by the
// "Detected for this model" hint).
function formatOptionLabel(format) {
    return t('formatOpt.' + format);
}

const requestFormatPicker = createSimpleSelect({
    els: {
        picker: elements.requestFormatPickerEl,
        trigger: elements.requestFormatTrigger,
        label: elements.requestFormatTriggerLabel,
        menu: elements.requestFormatMenu,
        list: elements.requestFormatList,
    },
    getOptions: () => ['auto', 'default', 'translategemma', 'hunyuan', 'plamo', 'simple', 'custom']
        .map(value => ({ value, label: formatOptionLabel(value) })),
    initialValue: 'auto',
});

// Greyed out (not removed) when the browser can't persist IndexedDB — see refreshCacheBackend().
let cachePersistentAvailable = true;

const cacheModePicker = createSimpleSelect({
    els: {
        picker: elements.cacheModePickerEl,
        trigger: elements.cacheModeTrigger,
        label: elements.cacheModeTriggerLabel,
        menu: elements.cacheModeMenu,
        list: elements.cacheModeList,
    },
    getOptions: () => [
        { value: 'off', label: t('cache.mode.off') },
        { value: 'session', label: t('cache.mode.session') },
        { value: 'persistent', label: t('cache.mode.persistent'), disabled: !cachePersistentAvailable },
    ],
    initialValue: 'off',
});

const glossaryTargetLangPicker = createSimpleSelect({
    els: {
        picker: elements.glossaryTargetLangPickerEl,
        trigger: elements.glossaryTargetLangTrigger,
        label: elements.glossaryTargetLangTriggerLabel,
        menu: elements.glossaryTargetLangMenu,
        list: elements.glossaryTargetLangList,
    },
    getOptions: () => [{ value: '', label: t('glossary.anyLang') }, ...sortedLanguageOptions()],
    initialValue: '',
});

const neverLanguagePicker = createSimpleSelect({
    els: {
        picker: elements.neverLanguagePickerEl,
        trigger: elements.neverLanguageTrigger,
        label: elements.neverLanguageTriggerLabel,
        menu: elements.neverLanguageMenu,
        list: elements.neverLanguagePickerList,
    },
    getOptions: () => sortedLanguageOptions(),
    initialValue: (sortedLanguageOptions()[0] || {}).value || '',
});

const uiLanguagePicker = createSimpleSelect({
    els: {
        picker: elements.uiLanguagePickerEl,
        trigger: elements.uiLanguageTrigger,
        label: elements.uiLanguageTriggerLabel,
        menu: elements.uiLanguageMenu,
        list: elements.uiLanguageList,
    },
    getOptions: () => [
        { value: 'auto', label: t('uiLang.auto') },
        { value: 'en', label: 'English' },
        { value: 'ja', label: '日本語' },
    ],
    initialValue: 'auto',
});

const ALL_SIMPLE_SELECTS = [
    providerPicker,
    sourceLanguagePicker,
    composeSourceLanguagePicker,
    composeTargetLanguagePicker,
    requestFormatPicker,
    cacheModePicker,
    glossaryTargetLangPicker,
    neverLanguagePicker,
    uiLanguagePicker,
];

function initSimpleSelects() {
    providerPicker.init();
    sourceLanguagePicker.onChange = () => {
        updateDirtyState();
    };
    sourceLanguagePicker.init();
    composeSourceLanguagePicker.onChange = (value) => {
        currentSettings.composeSourceLanguage = value;
        updateDirtyState();
    };
    composeSourceLanguagePicker.init();
    composeTargetLanguagePicker.onChange = (value) => {
        currentSettings.composeTargetLanguage = value;
        updateDirtyState();
    };
    composeTargetLanguagePicker.init();
    requestFormatPicker.onChange = (value) => {
        updateFormatDescription(value);
        updateVisibility();
        updateDirtyState();
    };
    requestFormatPicker.init();
    cacheModePicker.onChange = () => {
        updateCacheAdmissionVisibility();
        updateDirtyState();
    };
    cacheModePicker.init();
    glossaryTargetLangPicker.init();
    neverLanguagePicker.init();
    // Paint the trigger label for the default selection picked at construction time.
    neverLanguagePicker.setValue(neverLanguagePicker.getValue());
    uiLanguagePicker.onChange = (value) => {
        previewUiLanguage(value);
    };
    uiLanguagePicker.init();
}

// ============================================================================
// UI language (English / Japanese)
//
// The options page is translated via options/i18n.js: static HTML carries
// data-i18n attributes, and runtime-built strings go through t(). The choice
// is persisted in settings.uiLanguage ('auto' resolves from the browser
// locale); every JS-rendered surface is refreshed on switch.
// ============================================================================

function resolveUiLanguage() {
    return uiLanguageFromSettings(currentSettings);
}

function initUiLanguage() {
    setUiLanguage(resolveUiLanguage());
}

// Re-render everything options.js builds at runtime. Static HTML is covered by
// applyI18nStatic(); these are the pieces whose text is computed in JS.
function refreshI18nDynamic() {
    // Simple-select trigger labels come from getOptions() at call time.
    for (const picker of ALL_SIMPLE_SELECTS) {
        picker.setValue(picker.getValue());
    }
    if (modelPicker.getValue()) modelPicker.setValue(modelPicker.getValue());
    if (pdfOcrModelPicker && pdfOcrModelPicker.getValue()) {
        pdfOcrModelPicker.setValue(pdfOcrModelPicker.getValue());
    }

    // Format description + prompt editor hint (updateFormatDescription skips
    // the hint when the format didn't change, so set it here).
    updateFormatDescription(requestFormatPicker.getValue());
    if (elements.promptEditorHint && activePromptFormat && activePromptFormat !== 'auto') {
        elements.promptEditorHint.textContent = t('prompt.editorHint', { format: activePromptFormat });
    }

    renderGlossaryRows();
    updateGlossaryBadge(glossaryEditorRows.length);
    renderAutoTranslateLists();
    if (elements.toggleCacheBrowser && elements.cacheBrowser) {
        const isOpen = !elements.cacheBrowser.hidden;
        elements.toggleCacheBrowser.textContent = isOpen ? t('cache.browseClose') : t('cache.browseOpen');
        if (isOpen) renderCacheBrowser();
    }
}

// Preview the newly chosen UI language immediately without auto-saving
// unrelated unsaved edits; the Save button persists uiLanguage with the rest.
function previewUiLanguage(settingValue) {
    const nextSetting = (settingValue === 'en' || settingValue === 'ja') ? settingValue : 'auto';
    currentSettings.uiLanguage = nextSetting;
    const resolved = uiLanguageFromSettings({ uiLanguage: nextSetting });
    if (uiLanguage !== resolved) {
        setUiLanguage(resolved);
        applyI18nStatic();
        refreshI18nDynamic();
    }
    updateDirtyState();
}

// ============================================================================
// Confirmation dialog (promise-based wrapper around <dialog>)
// ============================================================================

let confirmDialogResolve = null;
let confirmDialogReturnFocus = null;

function initConfirmDialog() {
    if (!elements.confirmDialog) return;
    elements.confirmDialogCancel.addEventListener('click', () => closeConfirmDialog(false));
    elements.confirmDialogConfirm.addEventListener('click', () => closeConfirmDialog(true));
    elements.confirmDialog.addEventListener('click', (e) => {
        if (e.target === elements.confirmDialog) closeConfirmDialog(false);
    });
    elements.confirmDialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeConfirmDialog(false);
    });
}

function closeConfirmDialog(result) {
    if (!elements.confirmDialog || !elements.confirmDialog.open) return;
    elements.confirmDialog.close();
    const resolve = confirmDialogResolve;
    confirmDialogResolve = null;
    const returnFocus = confirmDialogReturnFocus;
    confirmDialogReturnFocus = null;
    if (resolve) resolve(result);
    if (returnFocus && typeof returnFocus.focus === 'function') returnFocus.focus();
}

// Focus starts on Cancel (least destructive). Escape or a backdrop click resolves
// false, and focus returns to whatever opened the dialog.
function confirmAction({ title, message, confirmLabel }) {
    if (!elements.confirmDialog) return Promise.resolve(window.confirm(message));
    if (confirmDialogResolve) closeConfirmDialog(false);
    elements.confirmDialogTitle.textContent = title;
    elements.confirmDialogMessage.textContent = message;
    elements.confirmDialogConfirm.textContent = confirmLabel;
    confirmDialogReturnFocus = document.activeElement;
    elements.confirmDialog.showModal();
    elements.confirmDialogCancel.focus();
    return new Promise((resolve) => { confirmDialogResolve = resolve; });
}

// Initialize
async function init() {
    initTargetLangPicker();
    initModelPicker();
    initSimpleSelects();
    await loadSettings();
    initUiLanguage();
    applyI18nStatic();
    applySettingsToUI();
    initPromptEditors(); // Initialize editors
    await loadModels();
    initConfirmDialog();
    setupEventListeners();
    await refreshGlossaryStatus();
    initSidebarNavigation();
    refreshCacheCount();
    await refreshCacheBackend();
    resetDirtyBaseline();

    // The options page opens in a persistent tab, so init() only runs once. Refresh
    // the cached-entry count whenever the tab is re-focused (e.g. after translating
    // a page in another tab) so it doesn't show a stale value.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) { refreshCacheCount(); }
    });
}

// Grey out "Keep across sessions" when the browser blocks IndexedDB (e.g. hardened
// Firefox forks like Mullvad/Tor), since persistence can't work there.
async function refreshCacheBackend() {
    let persistent = true;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'CACHE_BACKEND' });
        persistent = !(res && res.persistent === false);
    } catch (e) { /* assume available on error */ }

    cachePersistentAvailable = persistent;
    if (elements.cacheBackendWarning) elements.cacheBackendWarning.hidden = persistent;
    // If persistence isn't available but it was the saved choice, fall back to session.
    if (!persistent && cacheModePicker.getValue() === 'persistent') {
        cacheModePicker.setValue('session');
        currentSettings.cacheMode = 'session';
    }
    updateCacheAdmissionVisibility();
}

function updateCacheAdmissionVisibility() {
    if (!elements.cacheAdmissionGroup) return;
    const mode = cacheModePicker.getValue() || 'off';
    elements.cacheAdmissionGroup.hidden = mode !== 'persistent';
}

// Render the compact cache growth summary bar in the Cache tab.
function renderCacheStats(stats) {
    if (!elements.cacheStatsBar) return;
    const s = stats || {};
    const stored = typeof s.storedCount === 'number' ? s.storedCount : 0;
    const hits = typeof s.sessionHits === 'number' ? s.sessionHits : 0;
    const promoted = typeof s.sessionPromotions === 'number' ? s.sessionPromotions : 0;
    const hitRate = typeof s.hitRate === 'number' ? s.hitRate : null;
    const mode = s.mode || (cacheModePicker ? cacheModePicker.getValue() : 'off');

    if (elements.cacheStatStoredLabel) {
        elements.cacheStatStoredLabel.textContent = mode === 'session'
            ? t('cache.stats.storedMemory')
            : t('cache.stats.stored');
    }
    if (elements.cacheStatStored) {
        elements.cacheStatStored.textContent = stored.toLocaleString();
    }
    if (elements.cacheStatHits) {
        elements.cacheStatHits.textContent = hitRate !== null
            ? `${hits.toLocaleString()} (${hitRate}%)`
            : hits.toLocaleString();
    }
    if (elements.cacheStatPromoted) {
        elements.cacheStatPromoted.textContent = promoted.toLocaleString();
    }
}

// Show how many translations are currently cached and refresh the stats bar.
async function refreshCacheCount() {
    if (!elements.cacheCount && !elements.cacheStatsBar) return;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'CACHE_STATS' });
        if (res && typeof res.storedCount === 'number') {
            if (elements.cacheCount) elements.cacheCount.textContent = res.storedCount.toLocaleString();
            renderCacheStats(res);
            return;
        }
    } catch (e) { /* fall back to CACHE_COUNT */ }
    if (!elements.cacheCount) return;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'CACHE_COUNT' });
        const count = (res && typeof res.count === 'number') ? res.count : 0;
        elements.cacheCount.textContent = count.toLocaleString();
        renderCacheStats({ storedCount: count });
    } catch (e) {
        elements.cacheCount.textContent = '0';
        renderCacheStats({ storedCount: 0 });
    }
}

const CACHE_BROWSER_PAGE_SIZE = 50;
let cacheBrowserState = { query: '', offset: 0, total: 0, items: [], truncated: false };
let cacheBrowserSeq = 0;

function formatCacheTimestamp(ts) {
    if (!ts) return '';
    try {
        return new Date(ts).toLocaleString(undefined, {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
        });
    } catch (e) {
        return '';
    }
}

function renderCacheBrowser() {
    if (!elements.cacheBrowserList) return;
    const { items, total, offset, query, truncated } = cacheBrowserState;
    elements.cacheBrowserList.replaceChildren();

    if (elements.deleteShownCache) {
        elements.deleteShownCache.disabled = items.length === 0;
    }

    if (elements.cacheBrowserMeta) {
        if (total === 0) {
            elements.cacheBrowserMeta.textContent = truncated ? t('cache.scanTruncatedHint') : '';
        } else {
            const start = offset + 1;
            const end = Math.min(total, offset + items.length);
            const base = t('cache.showingRange')
                .replace('{start}', start.toLocaleString())
                .replace('{end}', end.toLocaleString())
                .replace('{total}', total.toLocaleString());
            elements.cacheBrowserMeta.textContent = truncated
                ? `${base} ${t('cache.scanTruncatedHint')}`
                : base;
        }
    }

    if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'cache-browser-empty';
        empty.textContent = query ? t('cache.noMatches') : t('cache.empty');
        elements.cacheBrowserList.appendChild(empty);
    } else {
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'cache-entry';
            row.setAttribute('role', 'listitem');

            const main = document.createElement('div');
            main.className = 'cache-entry-main';

            const meta = document.createElement('div');
            meta.className = 'cache-entry-meta';
            const langBadge = document.createElement('span');
            langBadge.className = 'cache-badge';
            langBadge.textContent = `${item.source || 'auto'} → ${item.target || '?'}`;
            meta.appendChild(langBadge);
            if (item.model) {
                const modelBadge = document.createElement('span');
                modelBadge.className = 'cache-badge';
                modelBadge.textContent = item.model;
                meta.appendChild(modelBadge);
            }
            if (typeof item.hits === 'number' && item.hits > 1) {
                const hitsBadge = document.createElement('span');
                hitsBadge.className = 'cache-badge cache-badge-hits';
                hitsBadge.textContent = `×${item.hits}`;
                meta.appendChild(hitsBadge);
            }
            if (Array.isArray(item.domains) && item.domains.length > 0) {
                const domainBadge = document.createElement('span');
                domainBadge.className = 'cache-badge';
                domainBadge.textContent = item.domains[0];
                meta.appendChild(domainBadge);
            }
            const tsText = formatCacheTimestamp(item.lastHitAt || item.ts);
            if (tsText) {
                const tsEl = document.createElement('span');
                tsEl.textContent = tsText;
                meta.appendChild(tsEl);
            }

            const orig = document.createElement('div');
            orig.className = 'cache-entry-orig';
            orig.textContent = item.sourceText;
            orig.title = item.sourceText;

            const trans = document.createElement('div');
            trans.className = 'cache-entry-trans';
            trans.textContent = item.translatedText;
            trans.title = item.translatedText;

            main.append(meta, orig, trans);

            const actions = document.createElement('div');
            actions.className = 'cache-entry-actions';

            const glossaryBtn = document.createElement('button');
            glossaryBtn.type = 'button';
            glossaryBtn.className = 'cache-entry-glossary';
            glossaryBtn.textContent = t('cache.addToGlossary');
            glossaryBtn.setAttribute('aria-expanded', 'false');

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'cache-entry-delete';
            delBtn.textContent = t('cache.entryDelete');
            delBtn.addEventListener('click', () => deleteCacheKeys([item.key], true));

            actions.append(glossaryBtn, delBtn);

            const top = document.createElement('div');
            top.className = 'cache-entry-top';
            top.append(main, actions);

            let inlineForm = null;
            const closeInlineForm = () => {
                if (inlineForm) {
                    inlineForm.remove();
                    inlineForm = null;
                }
                glossaryBtn.setAttribute('aria-expanded', 'false');
            };

            glossaryBtn.addEventListener('click', () => {
                if (inlineForm) {
                    closeInlineForm();
                    return;
                }
                const form = document.createElement('div');
                form.className = 'cache-glossary-form';

                const fields = document.createElement('div');
                fields.className = 'cache-glossary-fields';

                const srcInput = document.createElement('input');
                srcInput.type = 'text';
                srcInput.className = 'cache-glossary-input';
                srcInput.value = item.sourceText || '';
                srcInput.placeholder = t('cache.glossarySourceLabel');
                srcInput.setAttribute('aria-label', t('cache.glossarySourceLabel'));

                const tgtInput = document.createElement('input');
                tgtInput.type = 'text';
                tgtInput.className = 'cache-glossary-input';
                tgtInput.value = item.translatedText || '';
                tgtInput.placeholder = t('cache.glossaryTargetLabel');
                tgtInput.setAttribute('aria-label', t('cache.glossaryTargetLabel'));

                fields.append(srcInput, tgtInput);

                const formActions = document.createElement('div');
                formActions.className = 'cache-glossary-actions';

                const saveBtn = document.createElement('button');
                saveBtn.type = 'button';
                saveBtn.className = 'primary-btn btn-sm';
                saveBtn.textContent = t('cache.glossarySaveAndDrop');

                const cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.className = 'secondary-btn btn-sm';
                cancelBtn.textContent = t('cache.glossaryCancel');
                cancelBtn.addEventListener('click', closeInlineForm);

                const submitQuickFix = async () => {
                    const source = srcInput.value.trim();
                    const target = tgtInput.value.trim();
                    if (!source) {
                        showToast(t('cache.glossarySourceRequired'), 'error');
                        srcInput.focus();
                        return;
                    }
                    saveBtn.disabled = true;
                    const ok = await registerCacheEntryToGlossary(item, source, target);
                    if (!ok) saveBtn.disabled = false;
                };

                saveBtn.addEventListener('click', submitQuickFix);
                [srcInput, tgtInput].forEach((input) => {
                    input.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            submitQuickFix();
                        } else if (e.key === 'Escape') {
                            e.preventDefault();
                            closeInlineForm();
                            glossaryBtn.focus();
                        }
                    });
                });

                formActions.append(saveBtn, cancelBtn);
                form.append(fields, formActions);
                row.appendChild(form);
                inlineForm = form;
                glossaryBtn.setAttribute('aria-expanded', 'true');
                tgtInput.focus();
                tgtInput.select();
            });

            row.appendChild(top);
            elements.cacheBrowserList.appendChild(row);
        }
    }

    if (elements.cacheBrowserPager) {
        const totalPages = Math.max(1, Math.ceil(total / CACHE_BROWSER_PAGE_SIZE));
        const currentPage = Math.floor(offset / CACHE_BROWSER_PAGE_SIZE) + 1;
        elements.cacheBrowserPager.hidden = total <= CACHE_BROWSER_PAGE_SIZE;
        if (elements.cachePrevPage) elements.cachePrevPage.disabled = offset <= 0;
        if (elements.cacheNextPage) elements.cacheNextPage.disabled = offset + items.length >= total;
        if (elements.cachePageInfo) elements.cachePageInfo.textContent = `${currentPage} / ${totalPages}`;
    }
}

async function loadCacheBrowserPage(offset = 0) {
    if (!elements.cacheBrowser || elements.cacheBrowser.hidden) return;
    const seq = ++cacheBrowserSeq;
    const query = elements.cacheSearchInput ? elements.cacheSearchInput.value.trim() : '';
    const sort = elements.cacheSortSelect ? elements.cacheSortSelect.value : 'recent';
    if (elements.cacheBrowserMeta) elements.cacheBrowserMeta.textContent = t('cache.loading');
    try {
        const res = await browserAPI.runtime.sendMessage({
            type: 'CACHE_LIST',
            query,
            sort,
            limit: CACHE_BROWSER_PAGE_SIZE,
            offset: Math.max(0, offset)
        });
        if (seq !== cacheBrowserSeq) return;
        const items = Array.isArray(res && res.items) ? res.items : [];
        const total = (res && typeof res.total === 'number') ? res.total : items.length;
        const truncated = !!(res && res.truncated);
        if (items.length === 0 && offset > 0 && total > 0) {
            const lastOffset = Math.floor((total - 1) / CACHE_BROWSER_PAGE_SIZE) * CACHE_BROWSER_PAGE_SIZE;
            return loadCacheBrowserPage(Math.max(0, lastOffset));
        }
        cacheBrowserState = { query, offset: Math.max(0, offset), total, items, truncated };
        renderCacheBrowser();
    } catch (e) {
        if (seq !== cacheBrowserSeq) return;
        cacheBrowserState = { query, offset: 0, total: 0, items: [], truncated: false };
        renderCacheBrowser();
    }
}

async function registerCacheEntryToGlossary(item, source, target) {
    try {
        const res = await browserAPI.runtime.sendMessage({
            type: 'ADD_GLOSSARY_TERM',
            source,
            target,
            cacheKey: item && item.key ? item.key : ''
        });
        if (!res || !res.ok) throw new Error((res && res.error) || 'Failed to save glossary term');
        if (elements.cacheCount && typeof res.cacheCount === 'number') {
            elements.cacheCount.textContent = res.cacheCount.toLocaleString();
        } else {
            await refreshCacheCount();
        }
        if (typeof syncGlossaryEditorTerm === 'function') {
            syncGlossaryEditorTerm(source, target);
        }
        const glossaryEnabled = !!(elements.useGlossary && elements.useGlossary.checked);
        const toastMsg = !glossaryEnabled
            ? t('cache.glossaryAddedEnableHint')
            : (res.updated ? t('cache.glossaryUpdated') : t('cache.glossaryAdded'));
        showToast(toastMsg);
        await loadCacheBrowserPage(cacheBrowserState.offset);
        return true;
    } catch (e) {
        showToast(t('cache.glossaryAddFailed'), 'error');
        return false;
    }
}

async function deleteCacheKeys(keys, single = false) {
    if (!Array.isArray(keys) || keys.length === 0) return;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'CACHE_DELETE', keys });
        if (!res || !res.ok) throw new Error((res && res.error) || 'Delete failed');
        if (elements.cacheCount && typeof res.count === 'number') {
            elements.cacheCount.textContent = res.count.toLocaleString();
        } else {
            await refreshCacheCount();
        }
        showToast(single
            ? t('cache.deletedOne')
            : t('cache.deletedMany').replace('{count}', String(res.deleted || keys.length)));
        await loadCacheBrowserPage(cacheBrowserState.offset);
    } catch (e) {
        showToast(t('cache.deleteFailed'), 'error');
    }
}

// Load available models from providers. forceRefresh bypasses the background's
// 60s model-list cache (used by the refresh button and provider switches).
async function loadModels(forceRefresh = false) {
    if (!elements.modelTrigger) return;

    elements.modelTrigger.disabled = true;
    if (elements.pdfOcrModelTrigger) elements.pdfOcrModelTrigger.disabled = true;
    elements.modelTriggerLabel.textContent = t('model.loading');
    try {
        const response = await browserAPI.runtime.sendMessage({ type: 'LIST_MODELS', forceRefresh });
        const models = response.models || [];

        modelPicker.setModels(models);
        modelPicker.setPinned(currentSettings.pinnedModels || []);
        if (pdfOcrModelPicker) {
            pdfOcrModelPicker.setModels(models);
            pdfOcrModelPicker.setValue(currentSettings.pdfOcrModel || '');
        }

        if (models.length === 0) {
            elements.modelTriggerLabel.textContent = t('model.noneFound');
        } else {
            // Select current model if still available, else the first one
            const targetId = currentSettings.selectedModel && models.some(m => m.id === currentSettings.selectedModel)
                ? currentSettings.selectedModel
                : models[0].id;
            modelPicker.setValue(targetId);
            currentSettings.selectedModel = targetId;

            // Refresh the "Auto → detected format" hint for the selected model
            updateFormatDescription(requestFormatPicker.getValue());
            updateVisibility();
        }
    } catch (e) {
        console.error('Failed to load models:', e);
        elements.modelTriggerLabel.textContent = t('model.loadError');
    } finally {
        elements.modelTrigger.disabled = false;
        if (elements.pdfOcrModelTrigger) elements.pdfOcrModelTrigger.disabled = false;
    }
}

// Load settings from storage
async function loadSettings() {
    try {
        currentSettings = await settingsClient.load(DEFAULT_SETTINGS);
    } catch (e) {
        console.error('Failed to load settings:', e);
    }
}

// Apply settings to UI
function applySettingsToUI() {
    providerPicker.setValue(currentSettings.provider);
    elements.ollamaUrl.value = currentSettings.ollamaUrl;
    elements.lmstudioUrl.value = currentSettings.lmstudioUrl;
    modelPicker.setPinned(currentSettings.pinnedModels || []);
    modelPicker.setValue(currentSettings.selectedModel || '');
    sourceLanguagePicker.setValue(currentSettings.sourceLanguage || 'auto');
    langPicker.setPinned(currentSettings.pinnedLanguages || []);
    langPicker.setValue(currentSettings.targetLanguage);
    requestFormatPicker.setValue(currentSettings.requestFormat);
    elements.maxTokens.value = currentSettings.maxTokensPerBatch;
    elements.maxItems.value = currentSettings.maxItemsPerBatch || 8;
    elements.temperature.value = currentSettings.temperature;
    elements.temperatureValue.textContent = currentSettings.temperature;
    // Parallel requests slider
    if (elements.maxConcurrent) {
        elements.maxConcurrent.value = currentSettings.maxConcurrentRequests || 4;
        if (elements.maxConcurrentValue) {
            elements.maxConcurrentValue.textContent = currentSettings.maxConcurrentRequests || 4;
        }
    }
    elements.useStructuredOutput.checked = currentSettings.useStructuredOutput;
    if (elements.plainTextFallback) elements.plainTextFallback.checked = currentSettings.plainTextFallback !== false;
    elements.showGlow.checked = currentSettings.showGlow !== false;
    if (elements.pageBilingualMode) elements.pageBilingualMode.checked = currentSettings.pageTranslationMode === 'bilingual';
    if (elements.bilingualStyle) elements.bilingualStyle.value = currentSettings.bilingualStyle || 'accent';
    uiLanguagePicker.setValue(currentSettings.uiLanguage || 'auto');
    cacheModePicker.setValue(currentSettings.cacheMode || 'off');
    if (elements.cacheAdmissionMode) {
        elements.cacheAdmissionMode.value = currentSettings.cacheAdmissionMode || 'adaptive';
    }
    if (elements.cacheAutoCandidates) {
        elements.cacheAutoCandidates.checked = !!currentSettings.cacheAutoCandidates;
    }
    updateCacheAdmissionVisibility();
    elements.debugLogging.checked = !!currentSettings.debug;
    if (elements.useGlossary) elements.useGlossary.checked = currentSettings.useGlossary !== false;
    updateGlossaryVisibility();
    elements.floatingButton.checked = !!currentSettings.floatingButton;
    if (elements.hoverTranslateEnabled) {
        elements.hoverTranslateEnabled.checked = !!currentSettings.hoverTranslateEnabled;
    }
    if (elements.hoverTranslateKey) {
        elements.hoverTranslateKey.value = currentSettings.hoverTranslateKey || 'Control';
    }
    if (elements.hoverTranslateOptions) {
        elements.hoverTranslateOptions.hidden = !currentSettings.hoverTranslateEnabled;
    }
    if (elements.autoTranslatePages) {
        elements.autoTranslatePages.checked = !!currentSettings.autoTranslatePages;
    }
    if (elements.mailBannerEnabled) {
        elements.mailBannerEnabled.checked = !!currentSettings.mailBannerEnabled;
    }
    if (elements.youtubeCaptionAutoEnable) {
        elements.youtubeCaptionAutoEnable.checked = !!currentSettings.youtubeCaptionAutoEnable;
    }
    if (elements.youtubeCaptionPrefetchSeconds) {
        const sec = Math.max(5, Math.min(60, parseInt(currentSettings.youtubeCaptionPrefetchSeconds, 10) || 20));
        elements.youtubeCaptionPrefetchSeconds.value = sec;
        if (elements.youtubeCaptionPrefetchValue) elements.youtubeCaptionPrefetchValue.textContent = sec + 's';
    }
    elements.composeTranslationEnabled.checked = !!currentSettings.composeTranslationEnabled;
    composeSourceLanguagePicker.setValue(currentSettings.composeSourceLanguage || 'auto');
    composeTargetLanguagePicker.setValue(currentSettings.composeTargetLanguage || 'en');
    updateComposeVisibility();
    if (elements.pdfAutoRedirect) {
        elements.pdfAutoRedirect.checked = !!currentSettings.pdfAutoRedirect;
    }
    if (elements.pdfOcrEnabled) elements.pdfOcrEnabled.checked = !!currentSettings.pdfOcrEnabled;
    if (elements.imageTranslationEnabled) elements.imageTranslationEnabled.checked = !!currentSettings.imageTranslationEnabled;
    updatePdfOcrVisibility();
    if (pdfOcrModelPicker) pdfOcrModelPicker.setValue(currentSettings.pdfOcrModel || '');
    if (elements.pdfOcrProfile) elements.pdfOcrProfile.value = currentSettings.pdfOcrProfile || 'auto';
    if (elements.pdfOcrMaxEdge) {
        const v = currentSettings.pdfOcrMaxEdge;
        elements.pdfOcrMaxEdge.value = (v === 'auto' || v === '' || v == null) ? 'auto' : String(v);
        if (![...elements.pdfOcrMaxEdge.options].some(o => o.value === elements.pdfOcrMaxEdge.value)) {
            elements.pdfOcrMaxEdge.value = 'auto';
        }
    }
    if (elements.pdfOcrMaxTokens) elements.pdfOcrMaxTokens.value = currentSettings.pdfOcrMaxTokens || 4096;
    renderAutoTranslateLists();

    // Pickers constructed before the saved UI language was resolved painted
    // their trigger labels with the detected locale — repaint them now.
    neverLanguagePicker.setValue(neverLanguagePicker.getValue());

    // Update format description
    updateFormatDescription(currentSettings.requestFormat);

    // Show/hide sections based on format
    updateVisibility();
}

function updateComposeVisibility() {
    if (elements.composeOptions) {
        elements.composeOptions.hidden = !elements.composeTranslationEnabled.checked;
    }
}

// Hide the OCR model/profile fields until OCR is actually switched on — the
// same progressive disclosure used by compose translation and the glossary.
function updatePdfOcrVisibility() {
    if (elements.pdfOcrOptions && elements.pdfOcrEnabled) {
        const enabled = elements.pdfOcrEnabled.checked
            || !!(elements.imageTranslationEnabled && elements.imageTranslationEnabled.checked);
        elements.pdfOcrOptions.hidden = !enabled;
    }
}

// ============================================================================
// Unsaved-changes tracking
// ============================================================================

function collectSettings() {
    return {
        ...currentSettings,
        provider: providerPicker.getValue(),
        ollamaUrl: elements.ollamaUrl.value,
        lmstudioUrl: elements.lmstudioUrl.value,
        selectedModel: modelPicker.getValue() || currentSettings.selectedModel,
        pinnedModels: [...modelPicker.pinned],
        sourceLanguage: sourceLanguagePicker.getValue(),
        targetLanguage: langPicker.getValue(),
        pinnedLanguages: [...langPicker.pinned],
        requestFormat: requestFormatPicker.getValue(),
        uiLanguage: uiLanguagePicker.getValue() || 'auto',
        maxTokensPerBatch: parseInt(elements.maxTokens.value) || 2000,
        maxItemsPerBatch: parseInt(elements.maxItems.value) || 8,
        maxConcurrentRequests: parseInt(elements.maxConcurrent?.value) || 4,
        temperature: (() => { const v = parseFloat(elements.temperature.value); return Number.isNaN(v) ? 0.3 : v; })(),
        useStructuredOutput: elements.useStructuredOutput.checked,
        plainTextFallback: elements.plainTextFallback ? elements.plainTextFallback.checked : true,
        showGlow: elements.showGlow.checked,
        pageTranslationMode: (elements.pageBilingualMode && elements.pageBilingualMode.checked) ? 'bilingual' : 'replace',
        bilingualStyle: elements.bilingualStyle ? (elements.bilingualStyle.value || 'accent') : 'accent',
        cacheMode: cacheModePicker.getValue() || 'off',
        cacheAdmissionMode: elements.cacheAdmissionMode ? (elements.cacheAdmissionMode.value || 'adaptive') : 'adaptive',
        cacheAutoCandidates: elements.cacheAutoCandidates ? elements.cacheAutoCandidates.checked : false,
        debug: elements.debugLogging.checked,
        useGlossary: elements.useGlossary ? elements.useGlossary.checked : false,
        floatingButton: elements.floatingButton.checked,
        hoverTranslateEnabled: elements.hoverTranslateEnabled ? elements.hoverTranslateEnabled.checked : false,
        hoverTranslateKey: elements.hoverTranslateKey ? (elements.hoverTranslateKey.value || 'Control') : 'Control',
        youtubeCaptionAutoEnable: elements.youtubeCaptionAutoEnable ? elements.youtubeCaptionAutoEnable.checked : false,
        youtubeCaptionPrefetchSeconds: elements.youtubeCaptionPrefetchSeconds ? (parseInt(elements.youtubeCaptionPrefetchSeconds.value, 10) || 20) : 20,
        composeTranslationEnabled: elements.composeTranslationEnabled.checked,
        composeSourceLanguage: composeSourceLanguagePicker.getValue(),
        composeTargetLanguage: composeTargetLanguagePicker.getValue(),
        pdfAutoRedirect: elements.pdfAutoRedirect ? elements.pdfAutoRedirect.checked : false,
        pdfOcrEnabled: elements.pdfOcrEnabled ? elements.pdfOcrEnabled.checked : false,
        imageTranslationEnabled: elements.imageTranslationEnabled ? elements.imageTranslationEnabled.checked : false,
        pdfOcrModel: pdfOcrModelPicker ? (pdfOcrModelPicker.getValue() || '') : '',
        pdfOcrProfile: elements.pdfOcrProfile ? elements.pdfOcrProfile.value : 'auto',
        pdfOcrMaxEdge: elements.pdfOcrMaxEdge
            ? (elements.pdfOcrMaxEdge.value === 'auto' ? 'auto' : (parseInt(elements.pdfOcrMaxEdge.value, 10) || 'auto'))
            : 'auto',
        pdfOcrMaxTokens: elements.pdfOcrMaxTokens ? (parseInt(elements.pdfOcrMaxTokens.value, 10) || 4096) : 4096,
        customPrompts: collectCustomPrompts(),
    };
}

function hasUnsavedChanges() {
    if (!savedSettingsBaseline) return false;
    return Object.keys(SettingsClient.settingsPatch(savedSettingsBaseline, collectSettings())).length > 0;
}

function updateDirtyState() {
    const dirty = hasUnsavedChanges();
    if (elements.unsavedIndicator) elements.unsavedIndicator.hidden = !dirty;
    if (elements.saveSettings) elements.saveSettings.classList.toggle('is-dirty', dirty);
    return dirty;
}

function resetDirtyBaseline() {
    savedSettingsBaseline = structuredClone(collectSettings());
    updateDirtyState();
}

async function persistSettings(nextSettings) {
    const saved = await settingsClient.save(nextSettings);
    savedSettingsBaseline = structuredClone(saved);
    updateDirtyState();
    return saved;
}

// Merge values another tab saved (via the storage listener) into the persisted
// baseline so adopting them does not look like a local unsaved edit.
function adoptPersistedValues(values) {
    if (!savedSettingsBaseline) return;
    savedSettingsBaseline = { ...savedSettingsBaseline, ...structuredClone(values) };
    updateDirtyState();
}

// Save current settings
async function saveCurrentSettings() {
    const nextSettings = collectSettings();
    currentSettings = await persistSettings(nextSettings);
}

// Show toast notification (shared with the popup and translator pages).
const showToast = createToast(elements.toast);

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', init);
