// Wiring regression test for pdf/viewer.html, pdf/viewer.js, and pdf/viewer.css.
// Verifies viewport-priority translation, target-language export filename,
// TXT export, in-viewer search, and error query banner wiring.
// Run: node tests/pdf-viewer-wiring-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

const html = read('pdf/viewer.html');
const js = read('pdf/viewer.js');
const css = read('pdf/viewer.css');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS', name); }
    else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

console.log('PDF viewer wiring:');

// 1. HTML script load order & UI controls
const helpersScriptIdx = html.indexOf('../pdf/viewer-helpers.js');
const viewerModuleIdx = html.indexOf('viewer.js');
check('viewer.html loads ../pdf/viewer-helpers.js before viewer.js',
    helpersScriptIdx !== -1 && viewerModuleIdx !== -1 && helpersScriptIdx < viewerModuleIdx);

for (const id of [
    'pdfExportTxtBtn',
    'pdfSearchToggle',
    'pdfSearchBar',
    'pdfSearchInput',
    'pdfSearchCount',
    'pdfSearchPrev',
    'pdfSearchNext',
    'pdfSearchClose'
]) {
    check(`viewer.html has #${id}`, html.includes(`id="${id}"`));
}

// 2. viewer.js wiring to LctPdfViewerHelpers
check('viewer.js references window.LctPdfViewerHelpers', /window\.LctPdfViewerHelpers/.test(js));
check('viewer.js calls pickNextChunk', /\.pickNextChunk\s*\(/.test(js));
check('viewer.js calls buildExportFilename', /\.buildExportFilename\s*\(/.test(js));
check('viewer.js calls formatPagesAsText', /\.formatPagesAsText\s*\(/.test(js));
check('viewer.js calls findParagraphMatches', /\.findParagraphMatches\s*\(/.test(js));
check('viewer.js no longer hardcodes -ja.pdf', !js.includes("'-ja.pdf'") && !js.includes('"-ja.pdf"'));
check('viewer.js handles ?error= query parameter in init()', /params\.get\(['"]error['"]\)/.test(js));
check('activateMatch checks pending state and bbox for box visibility',
    /function activateMatch[\s\S]*?dataset\.state\s*!==\s*'pending'[\s\S]*?ref\.bbox/.test(js));
check('startTranslation guards final state reset by generation',
    /if\s*\(\s*gen\s*===\s*state\.generation\s*\)\s*\{\s*state\.translating\s*=\s*false;/.test(js));
check('openDoc clears previous banner via hideBanner()',
    /async function openDoc[\s\S]{0,300}?hideBanner\(\)/.test(js));
check('syncSearchBarOffset tracks .pdf-toolbar offsetHeight',
    /function syncSearchBarOffset[\s\S]*?\.pdf-toolbar[\s\S]*?offsetHeight/.test(js));

// 3. viewer.css search styles
for (const cls of ['.pdf-search-bar', '.pdf-search-match', '.pdf-search-active']) {
    check(`viewer.css defines ${cls}`, css.includes(cls));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
