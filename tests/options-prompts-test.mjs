// Unit tests for options/prompts.js: variable highlighting (with HTML escaping),
// format description & draft preservation on switch, and section visibility rules.
// Run: node tests/options-prompts-test.mjs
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

function makeTextarea() {
    let dispatched = 0;
    return {
        value: '',
        dispatchEvent() { dispatched++; },
        get dispatched() { return dispatched; }
    };
}

function createHarness({ model = 'plamo-2-translate', format = 'auto', customPrompts = {} } = {}) {
    let currentModel = model;
    let currentFormat = format;
    const elements = {
        formatDescription: { textContent: '' },
        promptEditor: { hidden: false },
        promptEditorHint: { textContent: '' },
        systemPrompt: makeTextarea(),
        userPrompt: makeTextarea(),
        translateGemmaHelp: { hidden: true },
        sourceLanguageGroup: { hidden: true },
        useStructuredOutput: { disabled: false }
    };

    const ctx = {
        Event: class Event { constructor(type) { this.type = type; } },
        elements,
        currentSettings: {
            selectedModel: currentModel,
            customPrompts
        },
        modelPicker: {
            getValue: () => currentModel
        },
        requestFormatPicker: {
            getValue: () => currentFormat
        },
        formatOptionLabel: (fmt) => `Label(${fmt})`,
        t(key, vars) {
            return vars ? `${key}:${JSON.stringify(vars)}` : key;
        },
        Object,
        Set
    };
    vm.createContext(ctx);
    vm.runInContext(read('languages.js'), ctx);
    vm.runInContext(read('prompt-templates.js'), ctx);
    vm.runInContext(read('options/prompts.js'), ctx);

    return {
        ctx,
        elements,
        setModel(m) { currentModel = m; ctx.currentSettings.selectedModel = m; },
        setFormat(f) { currentFormat = f; }
    };
}

console.log('1. highlightVariables (HTML escaping & variable spans):');
{
    const { ctx } = createHarness();
    check('highlightVariables returns falsy input unchanged',
        ctx.highlightVariables('') === '' && ctx.highlightVariables(null) === null);

    const out = ctx.highlightVariables('<script>a & b</script> Translate to {{targetLanguage}}: {{texts}}');
    check('highlightVariables escapes HTML entities and wraps {{var}} tokens',
        out === '&lt;script&gt;a &amp; b&lt;/script&gt; Translate to <span class="highlight-var">{{targetLanguage}}</span>: <span class="highlight-var">{{texts}}</span>',
        out);
}

console.log('2. updateFormatDescription & draft preservation across format switches:');
{
    const h = createHarness({ model: 'plamo-2-translate', format: 'auto' });

    // auto hides editor and appends detected format hint
    h.ctx.updateFormatDescription('auto');
    check('auto format hides prompt editor and shows detected format label',
        h.elements.promptEditor.hidden === true
        && h.elements.formatDescription.textContent.includes('formatDesc.auto')
        && h.elements.formatDescription.textContent.includes('Label(plamo)'),
        h.elements.formatDescription.textContent);

    // Switch to 'default' populates built-in template
    h.ctx.updateFormatDescription('default');
    check('switching to concrete format reveals editor and loads built-in template',
        h.elements.promptEditor.hidden === false
        && h.elements.systemPrompt.value.includes('professional translator')
        && h.elements.userPrompt.value.includes('{{texts}}'));

    // Edit in-place and call updateFormatDescription('default') again -> must NOT clobber edit
    h.elements.userPrompt.value = 'MY UNSAVED DRAFT {{texts}}';
    h.ctx.updateFormatDescription('default');
    check('re-calling updateFormatDescription for active format preserves unsaved edits',
        h.elements.userPrompt.value === 'MY UNSAVED DRAFT {{texts}}');

    // Switch to 'simple', then back to 'default' -> draft must be restored
    h.ctx.updateFormatDescription('simple');
    check('switching to simple loads simple template',
        h.elements.systemPrompt.value.includes('Output JSON only'));

    h.ctx.updateFormatDescription('default');
    check('switching back to default restores in-memory draft',
        h.elements.userPrompt.value === 'MY UNSAVED DRAFT {{texts}}');
}

console.log('3. updateVisibility (TranslateGemma & plain-text structured output disable):');
{
    const h = createHarness({ model: 'translategemma-12b', format: 'auto' });
    h.ctx.updateVisibility();
    check('translategemma shows help + source language and disables structured output',
        h.elements.translateGemmaHelp.hidden === false
        && h.elements.sourceLanguageGroup.hidden === false
        && h.elements.useStructuredOutput.disabled === true);

    h.setFormat('default');
    h.ctx.updateVisibility();
    check('default JSON format hides TranslateGemma help/source language and enables structured output',
        h.elements.translateGemmaHelp.hidden === true
        && h.elements.sourceLanguageGroup.hidden === true
        && h.elements.useStructuredOutput.disabled === false);

    h.setFormat('hunyuan');
    h.ctx.updateVisibility();
    check('hunyuan plain-text format disables structured output while hiding TranslateGemma help',
        h.elements.translateGemmaHelp.hidden === true
        && h.elements.useStructuredOutput.disabled === true);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
