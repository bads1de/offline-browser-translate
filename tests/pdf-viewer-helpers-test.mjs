// Tests for pdf/viewer-helpers.js: viewport-priority chunk picking, export
// filename formatting, plain-text export, and in-viewer search matching.
// Run: node tests/pdf-viewer-helpers-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const helperPath = path.join(repo, 'pdf', 'viewer-helpers.js');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS', name); }
    else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

const ctx = vm.createContext({ window: {}, console });
vm.runInContext(fs.readFileSync(helperPath, 'utf8'), ctx);
const H = ctx.window.LctPdfViewerHelpers;

check('module exposed',
    !!H
    && typeof H.pickNextChunk === 'function'
    && typeof H.buildExportFilename === 'function'
    && typeof H.formatPagesAsText === 'function'
    && typeof H.findParagraphMatches === 'function');

// --- pickNextChunk ----------------------------------------------------------
{
    const pages = [1, 2, 3, 4, 5, 6].map(n => ({
        pageNumber: n,
        paras: [
            { key: `${n}:0`, text: `p${n}-0`, state: 'pending' },
            { key: `${n}:1`, text: `p${n}-1`, state: 'pending' }
        ]
    }));

    const from1 = H.pickNextChunk(pages, 1, 3);
    check('anchor=1 picks pages in order',
        from1.map(c => c.key).join(',') === '1:0,1:1,2:0', from1);

    const from4 = H.pickNextChunk(pages, 4, 12);
    const pageOrder = from4.map(c => c.pageNumber).filter((v, i, a) => i === 0 || a[i - 1] !== v);
    check('anchor=4 orders pages 4,5,3,6,2,1',
        pageOrder.join(',') === '4,5,3,6,2,1', pageOrder);

    const mixedPages = [
        {
            pageNumber: 1,
            paras: [
                { key: '1:0', text: 'done-p', state: 'done' },
                { key: '1:1', text: 'todo-1', state: 'pending' }
            ]
        },
        {
            pageNumber: 2,
            paras: [
                { key: '2:0', text: 'attempted-p', state: 'error' },
                { key: '2:1', text: 'todo-2', state: 'pending' }
            ]
        }
    ];
    const attempted = new Set(['2:0']);
    const picked = H.pickNextChunk(mixedPages, 2, 5, attempted);
    check('skips done and attemptedKeys and fills across pages',
        picked.map(c => c.key).join(',') === '2:1,1:1', picked);

    const allDone = [
        { pageNumber: 1, paras: [{ key: '1:0', text: 'a', state: 'done' }] }
    ];
    check('returns [] when nothing left', H.pickNextChunk(allDone, 1, 8).length === 0);

    const outOfRange = H.pickNextChunk(pages, 99, 2);
    check('out-of-range anchor falls back to page 1',
        outOfRange.map(c => c.key).join(',') === '1:0,1:1', outOfRange);

    const unspecAnchor = H.pickNextChunk(pages, undefined, 2);
    check('unspecified anchor falls back to page 1',
        unspecAnchor.map(c => c.key).join(',') === '1:0,1:1', unspecAnchor);
}

// --- buildExportFilename ----------------------------------------------------
check('buildExportFilename ja pdf',
    H.buildExportFilename('paper.pdf', 'ja', 'pdf') === 'paper-ja.pdf');
check('buildExportFilename uppercase .PDF en',
    H.buildExportFilename('paper.PDF', 'en', 'pdf') === 'paper-en.pdf');
check('buildExportFilename zh-CN txt',
    H.buildExportFilename('doc.pdf', 'zh-CN', 'txt') === 'doc-zh-cn.txt');
check('buildExportFilename empty defaults',
    H.buildExportFilename('', '', 'pdf') === 'document-translated.pdf');
check('buildExportFilename auto targetLanguage',
    H.buildExportFilename('report.pdf', 'auto', 'txt') === 'report-translated.txt');
check('buildExportFilename sanitizes symbols and leading dot in ext',
    H.buildExportFilename('notes.pdf', 'fr/..!', '.txt') === 'notes-fr.txt',
    H.buildExportFilename('notes.pdf', 'fr/..!', '.txt'));

// --- formatPagesAsText ------------------------------------------------------
{
    const pages = [
        {
            pageNumber: 1,
            paras: [
                { original: 'Hello world.', translation: 'こんにちは世界。', state: 'done' },
                { original: 'Pending line.', translation: 'Ignored.', state: 'pending' }
            ]
        },
        {
            pageNumber: 2,
            paras: []
        },
        {
            pageNumber: 3,
            paras: [
                { original: 'Second section.', translation: '第2節。', state: 'done' }
            ]
        }
    ];

    const overlayTxt = H.formatPagesAsText(pages, { mode: 'overlay' });
    check('overlay mode uses translation when done and falls back to original',
        overlayTxt === '--- ページ 1 ---\nこんにちは世界。\n\nPending line.\n\n--- ページ 3 ---\n第2節。',
        overlayTxt);

    const bilingualTxt = H.formatPagesAsText(pages, { mode: 'bilingual' });
    check('bilingual mode outputs original + translation and skips empty page',
        bilingualTxt === '--- ページ 1 ---\nHello world.\nこんにちは世界。\n\nPending line.\n\n--- ページ 3 ---\nSecond section.\n第2節。',
        bilingualTxt);

    const originalTxt = H.formatPagesAsText(pages, { mode: 'original' });
    check('original mode outputs original only',
        originalTxt === '--- ページ 1 ---\nHello world.\n\nPending line.\n\n--- ページ 3 ---\nSecond section.',
        originalTxt);

    check('empty pages return empty string',
        H.formatPagesAsText([{ pageNumber: 1, paras: [] }], { mode: 'bilingual' }) === '');
}

// --- findParagraphMatches ---------------------------------------------------
{
    const pages = [
        {
            pageNumber: 1,
            paras: [
                { key: '1:0', original: 'Attention Is All You Need', translation: '注意機構がすべて', state: 'done' },
                { key: '1:1', original: 'Transformer model', translation: 'Transformer モデル', state: 'done' },
                { key: '1:2', original: 'Untranslated line', translation: 'Attention leak', state: 'pending' }
            ]
        },
        {
            pageNumber: 2,
            paras: [
                { key: '2:0', original: 'Scaling laws', translation: 'スケーリング則の注意', state: 'done' }
            ]
        }
    ];

    check('empty query returns []', H.findParagraphMatches(pages, '').length === 0);
    check('whitespace query returns []', H.findParagraphMatches(pages, '   ').length === 0);
    check('non-string query returns []', H.findParagraphMatches(pages, null).length === 0);

    const caseInsensitive = H.findParagraphMatches(pages, 'attention');
    check('case-insensitive match ignores pending translation',
        caseInsensitive.length === 1 && caseInsensitive[0].key === '1:0' && caseInsensitive[0].matchedIn === 'original',
        caseInsensitive);

    const transOnly = H.findParagraphMatches(pages, '注意');
    check('matches translation when done',
        transOnly.length === 2
        && transOnly[0].key === '1:0' && transOnly[0].matchedIn === 'translation'
        && transOnly[1].key === '2:0' && transOnly[1].matchedIn === 'translation',
        transOnly);

    const both = H.findParagraphMatches(pages, 'transformer');
    check('reports both when original and translation match',
        both.length === 1 && both[0].key === '1:1' && both[0].matchedIn === 'both',
        both);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
