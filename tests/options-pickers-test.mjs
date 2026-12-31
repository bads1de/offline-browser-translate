// Unit tests for options/pickers.js.
// Browser-free: evaluates options/pickers.js in node:vm with minimal picker/DOM stubs.
// Run: node tests/options-pickers-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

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

function makeFakePicker(config = {}) {
    let value = config.initialValue ?? '';
    return {
        els: config.els || {},
        getOptions: config.getOptions || null,
        value,
        pinned: [],
        models: [],
        initialized: false,
        onChange: null,
        onPinnedChange: null,
        init() { this.initialized = true; },
        getValue() { return value; },
        setValue(v) { value = v; },
        setPinned(p) { this.pinned = [...p]; },
        setModels(m) { this.models = [...m]; }
    };
}

function makeHarness({ sendMessageImpl } = {}) {
    const calls = {
        dirty: 0,
        saved: 0,
        formatUpdates: [],
        visibility: 0,
        cacheAdmissionVis: 0,
        previewUi: [],
        messages: []
    };
    const elements = {
        targetLangPickerEl: {}, targetLangTrigger: {}, targetLangTriggerLabel: {}, targetLangMenu: {}, targetLangSearch: {}, targetLangList: {},
        modelPickerEl: {}, modelTrigger: { disabled: false }, modelTriggerLabel: { textContent: '' }, modelMenu: {}, modelSearch: {}, modelList: {},
        pdfOcrModelPickerEl: {}, pdfOcrModelTrigger: { disabled: false }, pdfOcrModelTriggerLabel: { textContent: '' }, pdfOcrModelMenu: {}, pdfOcrModelSearch: {}, pdfOcrModelList: {},
        providerPickerEl: {}, providerTrigger: {}, providerTriggerLabel: {}, providerMenu: {}, providerList: {},
        sourceLanguagePickerEl: {}, sourceLanguageTrigger: {}, sourceLanguageTriggerLabel: {}, sourceLanguageMenu: {}, sourceLanguageList: {},
        composeSourceLanguagePickerEl: {}, composeSourceLanguageTrigger: {}, composeSourceLanguageTriggerLabel: {}, composeSourceLanguageMenu: {}, composeSourceLanguageList: {},
        composeTargetLanguagePickerEl: {}, composeTargetLanguageTrigger: {}, composeTargetLanguageTriggerLabel: {}, composeTargetLanguageMenu: {}, composeTargetLanguageList: {},
        requestFormatPickerEl: {}, requestFormatTrigger: {}, requestFormatTriggerLabel: {}, requestFormatMenu: {}, requestFormatList: {},
        cacheModePickerEl: {}, cacheModeTrigger: {}, cacheModeTriggerLabel: {}, cacheModeMenu: {}, cacheModeList: {},
        glossaryTargetLangPickerEl: {}, glossaryTargetLangTrigger: {}, glossaryTargetLangTriggerLabel: {}, glossaryTargetLangMenu: {}, glossaryTargetLangList: {},
        neverLanguagePickerEl: {}, neverLanguageTrigger: {}, neverLanguageTriggerLabel: {}, neverLanguageMenu: {}, neverLanguagePickerList: {},
        uiLanguagePickerEl: {}, uiLanguageTrigger: {}, uiLanguageTriggerLabel: {}, uiLanguageMenu: {}, uiLanguageList: {}
    };
    const currentSettings = {
        targetLanguage: 'ja',
        selectedModel: 'm2',
        pinnedModels: ['m1'],
        pinnedLanguages: ['ja'],
        composeSourceLanguage: 'auto',
        composeTargetLanguage: 'en',
        pdfOcrModel: 'ocr1'
    };
    const ctx = {
        elements,
        currentSettings,
        LANGUAGES: { ja: 'Japanese', en: 'English', fr: 'French' },
        t: (key) => ({
            'formatOpt.plamo': 'PLaMo',
            'model.loading': 'Loading...',
            'model.noneFound': 'No models found',
            'model.loadError': 'Load error'
        }[key] || key),
        browserAPI: {
            runtime: {
                sendMessage: async (msg) => {
                    calls.messages.push(msg);
                    if (sendMessageImpl) return sendMessageImpl(msg);
                    return { models: [{ id: 'm1' }, { id: 'm2' }] };
                }
            }
        },
        console: { log() {}, warn() {}, error() {} },
        createLanguagePicker: makeFakePicker,
        createModelPicker: makeFakePicker,
        createSimpleSelect: makeFakePicker,
        updateDirtyState: () => { calls.dirty++; },
        saveCurrentSettings: () => { calls.saved++; },
        updateFormatDescription: (v) => { calls.formatUpdates.push(v); },
        updateVisibility: () => { calls.visibility++; },
        updateCacheAdmissionVisibility: () => { calls.cacheAdmissionVis++; },
        previewUiLanguage: (v) => { calls.previewUi.push(v); }
    };
    vm.createContext(ctx);
    vm.runInContext(read('options/pickers.js'), ctx, { filename: 'options/pickers.js' });
    return { ctx, calls, elements, currentSettings };
}

console.log('options/pickers.js:');

// 1. sortedLanguageOptions & formatOptionLabel
{
    const h = makeHarness();
    const opts = vm.runInContext('sortedLanguageOptions()', h.ctx);
    check('sortedLanguageOptions returns options sorted by label',
        opts.length === 3
        && opts[0].label === 'English' && opts[0].value === 'en'
        && opts[1].label === 'French' && opts[1].value === 'fr'
        && opts[2].label === 'Japanese' && opts[2].value === 'ja',
        opts);
    const fmt = vm.runInContext('formatOptionLabel("plamo")', h.ctx);
    check('formatOptionLabel delegates to t("formatOpt.<format>")', fmt === 'PLaMo', fmt);
}

// 2. initTargetLangPicker / initModelPicker / initSimpleSelects wiring
{
    const h = makeHarness();
    vm.runInContext('initTargetLangPicker(); initModelPicker(); initSimpleSelects();', h.ctx);
    const lp = vm.runInContext('langPicker', h.ctx);
    const mp = vm.runInContext('modelPicker', h.ctx);
    const op = vm.runInContext('pdfOcrModelPicker', h.ctx);
    const rfp = vm.runInContext('requestFormatPicker', h.ctx);
    const cmp = vm.runInContext('cacheModePicker', h.ctx);
    const ulp = vm.runInContext('uiLanguagePicker', h.ctx);

    lp.onChange('fr');
    lp.onPinnedChange(['fr']);
    mp.onChange('m1');
    mp.onPinnedChange(['m1']);
    op.onChange('ocr2');
    rfp.onChange('plamo');
    cmp.onChange('persistent');
    ulp.onChange('ja');

    check('initTargetLangPicker wires onChange and onPinnedChange',
        h.currentSettings.targetLanguage === 'fr'
        && h.currentSettings.pinnedLanguages.join(',') === 'fr'
        && h.calls.saved >= 1);
    check('initModelPicker wires modelPicker and pdfOcrModelPicker',
        h.currentSettings.selectedModel === 'm1'
        && h.currentSettings.pdfOcrModel === 'ocr2'
        && h.calls.formatUpdates.includes('m1' ? rfp.getValue() : '')
        && h.calls.visibility >= 2);
    check('initSimpleSelects wires requestFormat, cacheMode, and uiLanguage',
        h.calls.formatUpdates.includes('plamo')
        && h.calls.cacheAdmissionVis === 1
        && h.calls.previewUi[0] === 'ja'
        && h.calls.dirty >= 5);
}

// 3. cacheModePicker disables persistent when unavailable
{
    const h = makeHarness();
    const before = vm.runInContext('cacheModePicker.getOptions()', h.ctx);
    vm.runInContext('cachePersistentAvailable = false;', h.ctx);
    const after = vm.runInContext('cacheModePicker.getOptions()', h.ctx);
    const pBefore = before.find(o => o.value === 'persistent');
    const pAfter = after.find(o => o.value === 'persistent');
    check('cacheModePicker disables persistent when cachePersistentAvailable is false',
        pBefore.disabled === false && pAfter.disabled === true, { pBefore, pAfter });
}

// 4. loadModels: keeps selected model and forwards forceRefresh
{
    const h = makeHarness();
    await vm.runInContext('loadModels(true)', h.ctx);
    const mp = vm.runInContext('modelPicker', h.ctx);
    const op = vm.runInContext('pdfOcrModelPicker', h.ctx);
    check('loadModels forwards forceRefresh and keeps matching selectedModel',
        h.calls.messages[0].type === 'LIST_MODELS'
        && h.calls.messages[0].forceRefresh === true
        && mp.getValue() === 'm2'
        && op.getValue() === 'ocr1'
        && h.elements.modelTrigger.disabled === false
        && h.elements.pdfOcrModelTrigger.disabled === false);
}

// 5. loadModels: falls back to first model when saved model is missing
{
    const h = makeHarness({
        sendMessageImpl: async () => ({ models: [{ id: 'x1' }, { id: 'x2' }] })
    });
    await vm.runInContext('loadModels(false)', h.ctx);
    check('loadModels falls back to first model when current model is unavailable',
        h.currentSettings.selectedModel === 'x1'
        && vm.runInContext('modelPicker.getValue()', h.ctx) === 'x1');
}

// 6. loadModels: empty list & error handling always re-enable triggers
{
    const hEmpty = makeHarness({ sendMessageImpl: async () => ({ models: [] }) });
    await vm.runInContext('loadModels()', hEmpty.ctx);
    check('loadModels shows noneFound text and re-enables triggers on empty list',
        hEmpty.elements.modelTriggerLabel.textContent === 'No models found'
        && hEmpty.elements.modelTrigger.disabled === false
        && hEmpty.elements.pdfOcrModelTrigger.disabled === false);

    const hErr = makeHarness({ sendMessageImpl: async () => { throw new Error('offline'); } });
    await vm.runInContext('loadModels()', hErr.ctx);
    check('loadModels shows loadError text and re-enables triggers on exception',
        hErr.elements.modelTriggerLabel.textContent === 'Load error'
        && hErr.elements.modelTrigger.disabled === false
        && hErr.elements.pdfOcrModelTrigger.disabled === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
