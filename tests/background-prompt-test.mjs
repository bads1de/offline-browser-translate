// Unit tests for the background prompt/response layer (background/prompt.js):
// prompt assembly, translation cleanup, garbage detection, and the response
// parser's JSON, fenced, embedded-JSON, ID-remap, marker and truncation paths.
// Run: node tests/background-prompt-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sharedTemplates = fs.readFileSync(path.join(here, '..', 'prompt-templates.js'), 'utf8');
const source = fs.readFileSync(path.join(here, '..', 'background', 'prompt.js'), 'utf8');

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

const warnings = [];
const context = vm.createContext({
    console,
    LctBgCore: { debugWarn: message => warnings.push(message) }
});
vm.runInContext(sharedTemplates, context);
vm.runInContext(source, context);
const prompt = context.LctBgPrompt;

check('prompt module is exported', !!prompt && typeof prompt.parseTranslationResponse === 'function');
check('templates cover the four request formats',
    ['default', 'translategemma', 'simple', 'hunyuan'].every(name => name in prompt.PROMPT_TEMPLATES));
check('JSON schema requires translations', prompt.TRANSLATION_JSON_SCHEMA.required.includes('translations'));

// ---------------------------------------------------------------------------
// formatTextsForPrompt / buildPrompt
// ---------------------------------------------------------------------------

check('texts are formatted with their IDs',
    prompt.formatTextsForPrompt([{ id: 0, text: 'hello' }, { id: 7, text: 'world' }])
        === '[0]: hello\n[7]: world');

check('placeholders are replaced everywhere',
    prompt.buildPrompt('{{x}} and {{x}} / {{y}}', { x: 'A', y: 'B' }) === 'A and A / B');
check('unknown placeholders are left alone',
    prompt.buildPrompt('{{x}} {{y}}', { x: 'A' }) === 'A {{y}}');

// ---------------------------------------------------------------------------
// cleanTranslationText
// ---------------------------------------------------------------------------

check('leading [id]: prefix is stripped', prompt.cleanTranslationText('[99]: hello') === 'hello');
check('leading plain id: prefix is stripped', prompt.cleanTranslationText('99: hello') === 'hello');
check('leaked inline HTML is stripped', prompt.cleanTranslationText('<span>hello</span> world') === 'hello world');
check('non-tag angle brackets survive', prompt.cleanTranslationText('a < b and <3') === 'a < b and <3');
check('repeated spaces collapse', prompt.cleanTranslationText('a  b   c') === 'a b c');
check('empty input is returned as-is', prompt.cleanTranslationText('') === '');
check('null input is returned as-is', prompt.cleanTranslationText(null) === null);

// ---------------------------------------------------------------------------
// isSuspiciousTranslation
// ---------------------------------------------------------------------------

for (const [name, text] of [
    ['plain Spanish', 'Hola, mundo'],
    ['Japanese', 'こんにちは'],
    ['text with comparison operators', 'a < b']
]) {
    check(`${name} is not suspicious`, prompt.isSuspiciousTranslation(text) === false);
}
for (const [name, text] of [
    ['null', null],
    ['empty string', ''],
    ['whitespace only', '   \n\t'],
    ['punctuation only', '123 !!!'],
    ['leaked translations key', '{"translations": []}'],
    ['leaked id key', 'id: 3'],
    ['JSON array container', '["hello"]'],
    ['markdown fence', '```json\n{"translations":[]}\n```']
]) {
    check(`${name} is suspicious`, prompt.isSuspiciousTranslation(text) === true);
}

// ---------------------------------------------------------------------------
// parseTranslationResponse: JSON shapes
// ---------------------------------------------------------------------------

const twoItems = [{ id: 10, text: 'uno' }, { id: 11, text: 'dos' }];

{
    const result = prompt.parseTranslationResponse(
        '{"translations":[{"id":10,"text":"one"},{"id":11,"text":"two"}]}', twoItems);
    check('plain JSON with matching IDs is kept', result.length === 2
        && result[0].id === 10 && result[0].text === 'one'
        && result[1].id === 11 && result[1].text === 'two', result);
}

{
    const result = prompt.parseTranslationResponse(
        '```json\n{"translations":[{"id":10,"text":"one"}]}\n```', [twoItems[0]]);
    check('JSON inside a markdown fence parses', result.length === 1 && result[0].text === 'one', result);
}

{
    const result = prompt.parseTranslationResponse('["one","two"]', twoItems);
    check('bare JSON array is accepted as translations', result.length === 2);
}

{
    const result = prompt.parseTranslationResponse(
        'Sure! Here is the JSON:\n{"translations":[{"id":10,"text":"one"}]}\nHope that helps.', [twoItems[0]]);
    check('JSON embedded in prose is extracted', result.length === 1 && result[0].text === 'one', result);
}

{
    const result = prompt.parseTranslationResponse(
        '{"translations":[{"id":0,"text":"one"},{"id":1,"text":"two"}]}', twoItems);
    check('sequential LLM IDs are remapped to our IDs', result.length === 2
        && result[0].id === 10 && result[1].id === 11, result);
}

{
    const result = prompt.parseTranslationResponse(
        '{"translations":[{"id":1,"text":"one"},{"id":2,"text":"two"}]}',
        [{ id: 1, text: 'uno' }, { id: 2, text: 'dos' }]);
    check('matching non-sequential IDs are preserved', result[0].id === 1 && result[1].id === 2, result);
}

{
    const result = prompt.parseTranslationResponse(
        '{"translations":[{"id":0,"text":"[0]: one"},{"id":1,"text":"<b>two</b>"}]}', twoItems);
    check('IDs and markup are cleaned inside JSON translations',
        result[0].text === 'one' && result[1].text === 'two', result);
}

{
    const result = prompt.parseTranslationResponse(
        '{"translations":[{"id":0,"text":"one","error":"boom"}]}', [{ id: 5, text: 'uno' }]);
    check('per-item error survives the ID remap', result[0].error === 'boom', result);
}

// ---------------------------------------------------------------------------
// parseTranslationResponse: single item / markers / truncation
// ---------------------------------------------------------------------------

{
    const result = prompt.parseTranslationResponse('  [42]: Hola\n  mundo  ', [{ id: 42, text: 'Hello' }]);
    check('single item: the whole response is the translation',
        result.length === 1 && result[0].id === 42 && result[0].text === 'Hola\n mundo', result);
}

{
    const result = prompt.parseTranslationResponse('[10]: Hola\nmundo\n[11]: Adiós', twoItems);
    check('marker format keeps continuation lines with their segment',
        result.length === 2 && result[0].text === 'Hola\nmundo' && result[1].text === 'Adiós', result);
}

{
    const result = prompt.parseTranslationResponse('[10]: Hola\n[11]: ', twoItems);
    check('empty marker segments are dropped', result.length === 1 && result[0].id === 10, result);
}

{
    warnings.length = 0;
    const result = prompt.parseTranslationResponse('[10]: Hola\n[11]: Adiós\n[12]: Extra', twoItems);
    check('labels outside the batch are rejected', result.length === 0, result);
    check('rejection is logged', warnings.some(w => w.includes('numbering unreliable')));
}

{
    const result = prompt.parseTranslationResponse('[10]: Hola\n[10]: Adiós', twoItems);
    check('a repeated label rejects the batch', result.length === 0, result);
}

{
    const result = prompt.parseTranslationResponse('[10]: Hola', twoItems);
    check('a short but valid prefix is kept', result.length === 1 && result[0].id === 10, result);
}

{
    const three = [{ id: 0, text: 'a' }, { id: 1, text: 'b' }, { id: 2, text: 'c' }];
    const result = prompt.parseTranslationResponse('[0]: uno\n[1]: dos', three, 'stop');
    check('finish_reason=stop keeps the prefix for a retry of the tail', result.length === 2, result);
}

{
    const cut = prompt.parseTranslationResponse('[0]: uno\n[1]: dos',
        [{ id: 0, text: 'a' }, { id: 1, text: 'b' }], 'length');
    check('finish_reason=length discards the in-progress last segment',
        cut.length === 1 && cut[0].id === 0, cut);
}

{
    const cut = prompt.parseTranslationResponse('[10]: uno', twoItems, 'length');
    check('cutting the only segment yields nothing', cut.length === 0, cut);
}

{
    const result = prompt.parseTranslationResponse('Hola\n\nAdiós\nsobra', twoItems);
    check('unlabelled lines map to our IDs up to the expected count',
        result.length === 2 && result[0].id === 10 && result[1].id === 11, result);
}

{
    const result = prompt.parseTranslationResponse('{"translations":[{"id":0,"text":"one"}', [{ id: 3, text: 'a' }]);
    check('unbalanced JSON does not throw', Array.isArray(result));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
