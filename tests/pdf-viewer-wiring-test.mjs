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
const searchJs = read('pdf/search.js');
const ocrViewerJs = read('pdf/ocr-viewer.js');
const rendererJs = read('pdf/renderer.js');
const translateRunnerJs = read('pdf/translate-runner.js');
const exportJs = read('pdf/export.js');
const css = read('pdf/viewer.css');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS', name); }
    else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

console.log('PDF viewer wiring:');

// 1. HTML script load order & UI controls
const helpersScriptIdx = html.indexOf('../pdf/viewer-helpers.js');
const navScriptIdx = html.indexOf('../pdf/navigation.js');
const sidebarScriptIdx = html.indexOf('../pdf/sidebar.js');
const searchScriptIdx = html.indexOf('../pdf/search.js');
const ocrViewerScriptIdx = html.indexOf('../pdf/ocr-viewer.js');
const rendererScriptIdx = html.indexOf('../pdf/renderer.js');
const translateRunnerScriptIdx = html.indexOf('../pdf/translate-runner.js');
const exportScriptIdx = html.indexOf('../pdf/export.js');
const viewerModuleIdx = html.indexOf('src="viewer.js"');
check('viewer.html loads ../pdf/viewer-helpers.js before viewer.js',
    helpersScriptIdx !== -1 && viewerModuleIdx !== -1 && helpersScriptIdx < viewerModuleIdx);
check('viewer.html loads ../pdf/navigation.js before ../pdf/sidebar.js and viewer.js',
    navScriptIdx !== -1 && sidebarScriptIdx !== -1 && navScriptIdx < sidebarScriptIdx && sidebarScriptIdx < viewerModuleIdx);
check('viewer.html loads search.js and ocr-viewer.js before viewer.js',
    searchScriptIdx !== -1 && ocrViewerScriptIdx !== -1
    && searchScriptIdx < viewerModuleIdx && ocrViewerScriptIdx < viewerModuleIdx);
check('viewer.html loads renderer.js, translate-runner.js, and export.js before viewer.js',
    rendererScriptIdx !== -1 && translateRunnerScriptIdx !== -1 && exportScriptIdx !== -1
    && rendererScriptIdx < viewerModuleIdx && translateRunnerScriptIdx < viewerModuleIdx && exportScriptIdx < viewerModuleIdx);

for (const id of [
    'pdfExportTxtBtn',
    'pdfExportMdBtn',
    'pdfExportHtmlBtn',
    'pdfPageRange',
    'pdfSearchToggle',
    'pdfSearchBar',
    'pdfSearchInput',
    'pdfSearchCount',
    'pdfSearchPrev',
    'pdfSearchNext',
    'pdfSearchClose',
    'pdfSidebarToggle',
    'pdfPageNav',
    'pdfPagePrev',
    'pdfPageInput',
    'pdfPageTotal',
    'pdfPageNext',
    'pdfWorkspace',
    'pdfSidebar',
    'pdfTabOutline',
    'pdfTabThumbnails',
    'pdfOutlinePanel',
    'pdfThumbPanel',
    'pdfSidebarClose'
]) {
    check(`viewer.html has #${id}`, html.includes(`id="${id}"`));
}

// 2. viewer.js wiring to LctPdfViewerHelpers, LctPdfNavigation, LctPdfSidebar
check('viewer.js references window.LctPdfViewerHelpers', /window\.LctPdfViewerHelpers/.test(js));
check('viewer.js references window.LctPdfNavigation', /window\.LctPdfNavigation/.test(js));
check('viewer.js references window.LctPdfSidebar', /window\.LctPdfSidebar/.test(js));
check('pdf/translate-runner.js calls pickNextChunk', /\.pickNextChunk\s*\(/.test(translateRunnerJs));
check('pdf/export.js calls buildExportFilename', /\.buildExportFilename\s*\(/.test(exportJs));
check('pdf/export.js calls formatPagesAsText', /\.formatPagesAsText\s*\(/.test(exportJs));
check('pdf/search.js calls findParagraphMatches', /\.findParagraphMatches\s*\(/.test(searchJs));
check('viewer.js configures LctPdfSearch, LctPdfOcrViewer, LctPdfRenderer, LctPdfTranslateRunner, and LctPdfExport',
    /Search\.configure\s*\(/.test(js)
    && /OcrViewer\.configure\s*\(/.test(js)
    && /Renderer\.configure\s*\(/.test(js)
    && /TranslateRunner\.configure\s*\(/.test(js)
    && /Export\.configure\s*\(/.test(js));
check('pdf/ocr-viewer.js uses the shared OCR request pipeline',
    /\.requestParsedOcr\s*\(/.test(ocrViewerJs) && /\.buildOcrRequest\s*\(/.test(ocrViewerJs));
check('viewer.js calls extractRedirectUrl', /\.extractRedirectUrl\s*\(/.test(js));
check('viewer.js calls parsePageJump', /\.parsePageJump\s*\(/.test(js));
check('viewer.js calls resolveOutline', /\.resolveOutline\s*\(/.test(js));
check('viewer.js sends FETCH_PDF with fromRedirect', /fromRedirect\s*:\s*true/.test(js));
check('viewer.js sends OPEN_ORIGINAL_PDF', /OPEN_ORIGINAL_PDF/.test(js));
check('viewer.js and export.js no longer hardcode -ja.pdf',
    !js.includes("'-ja.pdf'") && !js.includes('"-ja.pdf"')
    && !exportJs.includes("'-ja.pdf'") && !exportJs.includes('"-ja.pdf"'));
check('viewer.js handles ?error= query parameter in init()', /params\.get\(['"]error['"]\)/.test(js));
check('activateMatch checks pending state and bbox for box visibility',
    /function activateMatch[\s\S]*?dataset\.state\s*!==\s*'pending'[\s\S]*?ref\.bbox/.test(searchJs));
check('startTranslation guards final state reset by generation',
    /if\s*\(\s*gen\s*===\s*state\.generation\s*\)\s*\{\s*state\.translating\s*=\s*false;/.test(translateRunnerJs));
check('openDoc clears previous banner via hideBanner()',
    /async function openDoc[\s\S]{0,500}?hideBanner\(\)/.test(js));
check('syncSearchBarOffset tracks .pdf-toolbar offsetHeight',
    /function syncSearchBarOffset[\s\S]*?\.pdf-toolbar[\s\S]*?offsetHeight/.test(searchJs));

// 3. viewer.css search & navigation/sidebar styles
for (const cls of [
    '.pdf-search-bar',
    '.pdf-search-match',
    '.pdf-search-active',
    '.pdf-icon-btn',
    '.pdf-page-nav',
    '.pdf-workspace',
    '.pdf-sidebar',
    '.pdf-outline-list',
    '.pdf-thumb-grid',
    '.pdf-thumb-item'
]) {
    check(`viewer.css defines ${cls}`, css.includes(cls));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
