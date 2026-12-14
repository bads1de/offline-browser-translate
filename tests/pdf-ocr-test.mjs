// Scanned-PDF OCR helpers: page targeting, parsing, bbox conversion, keys.
//
// Pure-function checks for pdf/ocr.js (no DOM, no pdf.js, no live server), per
// docs/pdf-ocr-requirements.md FR-1/FR-3/FR-5/FR-6 and acceptance criterion 11.
//
// Run: node tests/pdf-ocr-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'pdf', 'ocr.js'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('PASS ' + name);
    } else {
        fail++;
        console.log('FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''));
    }
}

const context = vm.createContext({ console });
vm.runInContext(source, context);
const O = context.LctPdfOcr;
check('module is exported', !!O && typeof O.parseOcrOutput === 'function');

// --- FR-1 page targeting ----------------------------------------------------
check('needsOcr: image page with no text', O.needsOcr([], true) === true);
check('needsOcr: blank page without image is skipped', O.needsOcr([], false) === false);
check('needsOcr: punctuation-only text layer still needs OCR',
    O.needsOcr([{ text: '--- *** ...' }], true) === true);
check('needsOcr: real text page is untouched',
    O.needsOcr([{ text: 'This is a perfectly readable paragraph of body text.' }], true) === false);
check('realCharCount ignores whitespace and punctuation',
    O.realCharCount('  a b-c! ') === 3);
check('hasPaintedImage detects paintImageXObject',
    O.hasPaintedImage({ fnArray: [{ name: 'showText' }, { name: 'paintImageXObject' }] }) === true);
check('hasPaintedImage false without images',
    O.hasPaintedImage({ fnArray: [{ name: 'showText' }] }) === false);

// --- Profiles -----------------------------------------------------------------
check('inferProfile: paddle model', O.inferProfile('PaddleOCR-VL-1.8-GGUF.gguf') === 'paddle-ocr');
check('inferProfile: spotting model', O.inferProfile('paddle-spotting-v2') === 'paddle-spotting');
check('inferProfile: dots model', O.inferProfile('dots.ocr-3b') === 'dots-json');
check('inferProfile: glm model', O.inferProfile('glm-ocr') === 'glm-json');
check('inferProfile: unknown model falls back to generic', O.inferProfile('qwen2-vl-7b') === 'generic');
check('resolveProfile honors explicit choice',
    O.resolveProfile({ pdfOcrProfile: 'generic', pdfOcrModel: 'PaddleOCR-VL-1.8-GGUF.gguf' }) === 'generic');
check('resolveProfile auto infers from model',
    O.resolveProfile({ pdfOcrProfile: 'auto', pdfOcrModel: 'PaddleOCR-VL-1.8-GGUF.gguf' }) === 'paddle-ocr');

// --- Plain-text parsing ---------------------------------------------------------
const plain = O.parseOcrOutput('## Title\n\n**Bold** line\n| a | b |\n|---|---|\n| 1 | 2 |\n', 'paddle-ocr', 1200, 1600);
check('plain parse strips heading/bold markup',
    plain.lines[0].text === 'Title' && plain.lines[1].text === 'Bold line', plain.lines);
check('plain parse joins table cells with / and drops separator row',
    plain.lines.some(l => l.text === 'a / b') && plain.lines.some(l => l.text === '1 / 2')
    && !plain.lines.some(l => l.text.includes('---')), plain.lines);
check('plain parse is not positioned', plain.positioned === false);

// --- JSON parsing ---------------------------------------------------------------
const jsonRaw = 'Here is the result:\n```json\n[{"bbox":[100,200,600,260],"category":"text","text":"Hello"}]\n```';
const json = O.parseOcrOutput(jsonRaw, 'dots-json', 2000, 1000);
check('json parse extracts array from fenced prose', json.lines.length === 1 && json.lines[0].text === 'Hello', json.lines);
check('json 0..1000 bbox normalized to pixels',
    !!json.lines[0].box && json.lines[0].box.x0 === 200 && json.lines[0].box.y1 === 260, json.lines[0].box);
check('json parse reports positioned', json.positioned === true);

const glm = O.parseOcrOutput('{"lines":[{"text":"Line one","bbox":{"x":10,"y":20,"w":300,"h":40}}]}', 'glm-json', 1000, 800);
check('glm lines wrapper + {x,y,w,h} box',
    glm.lines.length === 1 && glm.lines[0].box && glm.lines[0].box.x1 === 310 && glm.lines[0].box.y1 === 60, glm.lines);

// --- Spotting -------------------------------------------------------------------
const spot = O.parseOcrOutput('<|loc_100|><|loc_200|><|loc_600|><|loc_260|>Hello world', 'paddle-spotting', 2000, 1000);
check('spotting loc tokens become a box', spot.lines.length === 1 && !!spot.lines[0].box, spot.lines);
check('spotting text is cleaned', spot.lines[0].text === 'Hello world');
const spotPlain = O.parseOcrOutput('Just a plain line', 'paddle-spotting', 2000, 1000);
check('spotting without tokens degrades to plain', spotPlain.positioned === false && spotPlain.lines[0].text === 'Just a plain line');

// --- Box normalization ------------------------------------------------------------
check('normalizeBox swaps inverted corners',
    (() => { const b = O.normalizeBox([600, 260, 100, 200], 2000, 1000); return b && b.x0 === 200 && b.x1 === 1200; })());
check('normalizeBox rejects garbage', O.normalizeBox('nope', 100, 100) === null && O.normalizeBox([1, 2], 100, 100) === null);

// --- bbox -> item conversion (FR-5 round trip) -------------------------------------
const item = O.boxToItem({ x0: 200, y0: 100, x1: 1000, y1: 140 }, 'Hello', 2, 800);
check('boxToItem transform: x = x0/S', item.transform[4] === 100);
check('boxToItem transform: y = H - y1/S (baseline)', item.transform[5] === 800 - 70);
check('boxToItem font size = height/S', item.transform[3] === 20 && item.height === 20);
check('boxToItem width = (x1-x0)/S', item.width === 400);

const pseudo = O.linesToItems(['first', 'second'], 612);
check('linesToItems stacks pseudo items with growing y',
    pseudo.length === 2 && pseudo[1].transform[5] > pseudo[0].transform[5] && pseudo[0].str === 'first');

// --- Cache keys (FR-6) ---------------------------------------------------------------
const k1 = O.cacheKey('abc123', 3, 'PaddleOCR-VL-1.8-GGUF.gguf', 'paddle-ocr', 1600);
const k2 = O.cacheKey('abc123', 3, 'PaddleOCR-VL-1.8-GGUF.gguf', 'paddle-ocr', 1600);
const k3 = O.cacheKey('abc123', 4, 'PaddleOCR-VL-1.8-GGUF.gguf', 'paddle-ocr', 1600);
const k4 = O.cacheKey('abc123', 3, 'PaddleOCR-VL-1.6-GGUF.gguf', 'paddle-ocr', 1600);
check('cacheKey is deterministic', k1 === k2);
check('cacheKey varies by page and model', k1 !== k3 && k1 !== k4);
check('hashText is stable 16-hex', /^[0-9a-f]{16}$/.test(O.hashText('sample-pdf-bytes')) && O.hashText('a') !== O.hashText('b'));
check('clampMaxEdge bounds', O.clampMaxEdge(99999) === 2400 && O.clampMaxEdge(10) === 800 && O.clampMaxEdge('x') === 1600);

// --- JSON extraction edge cases -----------------------------------------------------
check('extractJsonArray handles nested braces in strings',
    JSON.stringify(O.extractJsonArray('pre [{"text":"a } b"}] post')) === JSON.stringify([{ text: 'a } b' }]));
check('extractJsonArray returns null without JSON', O.extractJsonArray('no json here') === null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
