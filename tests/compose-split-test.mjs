import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'compose', 'split.js'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + String(detail));
    }
}

const context = vm.createContext({});
vm.runInContext(source, context);
const { split } = context.LctComposeSplit;

function rebuild(pieces) {
    return pieces.map(piece => piece.text + piece.trailing).join('');
}

function withinLimit(pieces, max) {
    return pieces.every(piece => piece.text.length + piece.trailing.length <= max);
}

check('splitter is exported', typeof split === 'function');
check('empty draft produces no pieces', split('', 100).length === 0);

{
    const pieces = split('短い下書き', 100);
    check('short draft stays a single piece', pieces.length === 1 && pieces[0].text === '短い下書き');
    check('short draft carries no separator', pieces[0].trailing === '');
}

{
    const draft = 'あ'.repeat(2500) + '\n\n' + 'い'.repeat(1500);
    const pieces = split(draft, 3000);
    check('long draft is split into several pieces', pieces.length === 2, pieces.length);
    check('split pieces reproduce the draft', rebuild(pieces) === draft);
    check('every piece stays within the limit', withinLimit(pieces, 3000),
        pieces.map(piece => piece.text.length + piece.trailing.length));
    check('paragraph break ends the first piece', pieces[0].trailing === '\n\n', JSON.stringify(pieces[0].trailing));
    check('next piece starts at the new paragraph', pieces[1].text === 'い'.repeat(1500));
}

{
    const draft = 'あ'.repeat(20) + '。' + 'い'.repeat(20) + '。' + 'う'.repeat(20);
    const pieces = split(draft, 30);
    check('sentence punctuation is preferred over a hard cut', pieces[0].text.endsWith('。'), pieces[0].text);
    check('sentence split reproduces the draft', rebuild(pieces) === draft);
}

{
    const draft = 'word '.repeat(60).trim();
    const pieces = split(draft, 50);
    check('word boundaries are used when there is no punctuation',
        pieces.slice(0, -1).every(piece => piece.trailing === ' ') && pieces.length > 1,
        pieces.map(piece => JSON.stringify(piece.trailing)));
    check('word split reproduces the draft', rebuild(pieces) === draft);
}

{
    const draft = '絵文字😀😀😀😀😀😀😀😀';
    const pieces = split(draft, 7);
    check('surrogate pairs are never cut in half',
        pieces.every(piece => !/[\uD800-\uDBFF]$/.test(piece.text + piece.trailing)
            && !/^[\uDC00-\uDFFF]/.test(piece.text)));
    check('surrogate split reproduces the draft', rebuild(pieces) === draft);
}

{
    const draft = '\n\n' + 'あ'.repeat(50);
    const pieces = split(draft, 20);
    check('leading whitespace is preserved verbatim',
        pieces[0].text === '' && pieces[0].trailing === '\n\n', JSON.stringify(pieces[0]));
    check('leading whitespace rebuilds the draft', rebuild(pieces) === draft);
}

{
    const draft = 'x'.repeat(100);
    const pieces = split(draft, 30);
    check('unbroken text falls back to a hard cut', pieces.length === 4, pieces.length);
    check('hard cut respects the limit', withinLimit(pieces, 30));
    check('hard cut reproduces the draft', rebuild(pieces) === draft);
}

{
    const draft = 'a\r\nb\r\n'.repeat(20);
    const pieces = split(draft, 17);
    check('CRLF text rebuilds exactly', rebuild(pieces) === draft);
    check('CRLF pieces stay within the limit', withinLimit(pieces, 17));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
