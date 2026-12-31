/**
 * Options page pickers (language, model, simple selects) and model list loader.
 *
 * Sibling classic script loaded immediately after options.js and before the
 * feature modules (prompts.js, glossary.js, cache.js, autotranslate.js,
 * events.js). Shares `elements`, `currentSettings`, `browserAPI`, `t`, and the
 * update helpers declared in options.js and the feature modules.
 */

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
