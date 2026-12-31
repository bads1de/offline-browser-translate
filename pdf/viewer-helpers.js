/**
 * Pure helper functions for the PDF translation viewer:
 *   - pickNextChunk: viewport-priority translation queue ordering
 *   - buildExportFilename: target-language-aware export filename builder
 *   - formatPagesAsText: plain-text export across viewer modes
 *   - findParagraphMatches: case-insensitive search across original/translated text
 *
 * No DOM / pdf.js dependency. Loaded as a classic script in pdf/viewer.html
 * and tested directly in Node via tests/pdf-viewer-helpers-test.mjs.
 */
(function (scope) {
    'use strict';

    /**
     * Parse a 1-indexed page range expression (e.g. "1-10, 15, 20-30").
     */
    function parsePageRange(expr, maxPages) {
        if (expr === null || expr === undefined) return { ok: true, set: null };
        const raw = String(expr)
            .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
            .replace(/[−ー―–—－]/g, '-')
            .replace(/[、，]/g, ',')
            .trim();
        if (!raw) return { ok: true, set: null };
        const max = (typeof maxPages === 'number' && Number.isFinite(maxPages) && maxPages > 0)
            ? Math.floor(maxPages)
            : Infinity;
        const set = new Set();
        for (const part of raw.split(',')) {
            const token = part.trim();
            if (!token) continue;
            const range = token.match(/^(\d+)\s*-\s*(\d+)$/);
            if (range) {
                const start = parseInt(range[1], 10);
                const end = parseInt(range[2], 10);
                if (start < 1 || end < 1 || end < start || start > max) {
                    return { ok: false, error: 'Invalid page range: ' + token };
                }
                for (let p = start; p <= Math.min(end, max); p++) set.add(p);
                continue;
            }
            const single = token.match(/^(\d+)$/);
            if (single) {
                const n = parseInt(single[1], 10);
                if (n < 1 || n > max) return { ok: false, error: 'Invalid page number: ' + token };
                set.add(n);
                continue;
            }
            return { ok: false, error: 'Invalid page range: ' + token };
        }
        return set.size ? { ok: true, set } : { ok: false, error: 'Empty page range' };
    }

    /**
     * Pick the next translation chunk prioritizing pages closest to the visible
     * anchor page (on tie, prefer pages at or below the anchor in reading order).
     */
    function pickNextChunk(pages, anchorPageNumber, chunkSize, attemptedKeys, allowedPages) {
        if (!Array.isArray(pages) || !pages.length) return [];
        const limit = Math.max(1, Math.floor(Number(chunkSize) || 1));
        const scoped = allowedPages
            ? pages.filter(p => allowedPages.has(p.pageNumber))
            : pages;
        if (!scoped.length) return [];
        const pageNums = scoped.map(p => p.pageNumber).filter(n => typeof n === 'number' && Number.isFinite(n));
        const rawAnchor = Number(anchorPageNumber);
        const anchor = (Number.isFinite(rawAnchor) && pageNums.includes(rawAnchor)) ? rawAnchor : (pageNums[0] || 1);

        const ordered = [...scoped].sort((a, b) => {
            const da = Math.abs(a.pageNumber - anchor);
            const db = Math.abs(b.pageNumber - anchor);
            if (da !== db) return da - db;
            return b.pageNumber - a.pageNumber;
        });

        const chunk = [];
        for (const page of ordered) {
            for (const para of (page.paras || [])) {
                if (para.state === 'done') continue;
                if (attemptedKeys && attemptedKeys.has(para.key)) continue;
                chunk.push({ key: para.key, text: para.text, pageNumber: page.pageNumber });
                if (chunk.length >= limit) return chunk;
            }
        }
        return chunk;
    }

    /**
     * Build a safe download filename with the active target language suffix.
     */
    function buildExportFilename(originalName, targetLanguage, ext) {
        const rawBase = typeof originalName === 'string' ? originalName.trim() : '';
        const base = (rawBase || 'document.pdf').replace(/\.pdf$/i, '') || 'document';
        const cleanedLang = typeof targetLanguage === 'string'
            ? targetLanguage.trim().toLowerCase().replace(/[^a-z0-9-]/g, '')
            : '';
        const lang = (!cleanedLang || cleanedLang === 'auto') ? 'translated' : cleanedLang;
        const cleanExt = (typeof ext === 'string' && ext.trim())
            ? ext.trim().replace(/^\.+/, '').toLowerCase()
            : 'pdf';
        return `${base}-${lang}.${cleanExt}`;
    }

    function escapeHtml(str) {
        return String(str === null || str === undefined ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Format viewer pages as plain text according to the active display mode.
     */
    function formatPagesAsText(pages, options) {
        if (!Array.isArray(pages) || !pages.length) return '';
        const mode = (options && options.mode) || 'bilingual';
        const allowedPages = (options && options.allowedPages) || null;
        const sections = [];

        for (const page of pages) {
            if (allowedPages && !allowedPages.has(page.pageNumber)) continue;
            const paras = Array.isArray(page.paras) ? page.paras : [];
            if (!paras.length) continue;

            const blocks = [];
            for (const para of paras) {
                const orig = para.original || '';
                const trans = para.translation || '';
                const hasTrans = para.state === 'done' && trans.trim() !== '';

                if (mode === 'original') {
                    blocks.push(orig);
                } else if (mode === 'overlay') {
                    blocks.push(hasTrans ? trans : orig);
                } else {
                    blocks.push(hasTrans ? `${orig}\n${trans}` : orig);
                }
            }

            if (blocks.length) {
                sections.push(`--- ページ ${page.pageNumber} ---\n` + blocks.join('\n\n'));
            }
        }

        return sections.join('\n\n');
    }

    function formatPagesAsMarkdown(pages, options) {
        if (!Array.isArray(pages) || !pages.length) return '';
        const mode = (options && options.mode) || 'bilingual';
        const allowedPages = (options && options.allowedPages) || null;
        const sections = [];

        for (const page of pages) {
            if (allowedPages && !allowedPages.has(page.pageNumber)) continue;
            const paras = Array.isArray(page.paras) ? page.paras : [];
            if (!paras.length) continue;
            const blocks = [];
            for (const para of paras) {
                const orig = para.original || '';
                const trans = para.translation || '';
                const hasTrans = para.state === 'done' && trans.trim() !== '';
                if (mode === 'original') blocks.push(orig);
                else if (mode === 'overlay') blocks.push(hasTrans ? trans : orig);
                else blocks.push(hasTrans ? `${orig}\n\n${trans}` : orig);
            }
            if (blocks.length) sections.push(`## ページ ${page.pageNumber}\n\n` + blocks.join('\n\n'));
        }
        return sections.join('\n\n');
    }

    function formatPagesAsHtml(pages, options) {
        const list = Array.isArray(pages) ? pages : [];
        const mode = (options && options.mode) || 'bilingual';
        const allowedPages = (options && options.allowedPages) || null;
        const safeTitle = escapeHtml((options && options.title) || 'PDF Translation');
        const sections = [];

        for (const page of list) {
            if (allowedPages && !allowedPages.has(page.pageNumber)) continue;
            const paras = Array.isArray(page.paras) ? page.paras : [];
            if (!paras.length) continue;
            const rows = [];
            for (const para of paras) {
                const orig = escapeHtml(para.original || '');
                const rawTrans = para.translation || '';
                const hasTrans = para.state === 'done' && rawTrans.trim() !== '';
                const trans = hasTrans ? escapeHtml(rawTrans) : '';
                if (mode === 'original') {
                    rows.push(`<div class="para"><div class="orig">${orig}</div></div>`);
                } else if (mode === 'overlay') {
                    rows.push(`<div class="para"><div class="trans">${trans || orig}</div></div>`);
                } else {
                    rows.push(`<div class="para"><div class="orig">${orig}</div>${trans ? `<div class="trans">${trans}</div>` : ''}</div>`);
                }
            }
            if (rows.length) {
                sections.push(`<section class="page"><h2>ページ ${page.pageNumber}</h2>${rows.join('\n')}</section>`);
            }
        }

        if (!sections.length) return '';

        return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeTitle}</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 920px; margin: 0 auto; padding: 2rem 1.25rem; background: #0D0D13; color: #F2EDEE; line-height: 1.75; }
  h1 { font-size: 1.4rem; color: #D64560; margin: 0 0 1.2rem; }
  h2 { font-size: 1rem; color: #9A94A3; border-bottom: 1px solid #262635; padding-bottom: 0.35rem; margin: 1.8rem 0 0.85rem; }
  .para { padding: 0.65rem 0.9rem; margin-bottom: 0.6rem; background: #12121A; border: 1px solid #1E1E2B; border-radius: 8px; }
  .orig { color: #B8B2BE; white-space: pre-wrap; }
  .trans { color: #F2EDEE; white-space: pre-wrap; margin-top: 0.35rem; padding-top: 0.35rem; border-top: 1px dashed #262635; }
  .para > .trans:first-child { margin-top: 0; padding-top: 0; border-top: 0; }
  @media print { body { background: #fff; color: #111; } .para { background: #fff; border-color: #ccc; break-inside: avoid; } .orig { color: #444; } .trans { color: #111; } }
</style>
</head>
<body>
<h1>${safeTitle}</h1>
${sections.join('\n')}
</body>
</html>`;
    }

    /**
     * Find paragraphs matching query (case-insensitive) in original or done translation.
     */
    function findParagraphMatches(pages, query) {
        if (typeof query !== 'string' || query.trim() === '' || !Array.isArray(pages)) return [];
        const q = query.trim().toLowerCase();
        const matches = [];

        for (const page of pages) {
            for (const para of (page.paras || [])) {
                const origHit = typeof para.original === 'string' && para.original.toLowerCase().includes(q);
                const transHit = para.state === 'done'
                    && typeof para.translation === 'string'
                    && para.translation.toLowerCase().includes(q);
                if (!origHit && !transHit) continue;
                matches.push({
                    key: para.key,
                    pageNumber: page.pageNumber,
                    matchedIn: (origHit && transHit) ? 'both' : (transHit ? 'translation' : 'original')
                });
            }
        }

        return matches;
    }

    scope.LctPdfViewerHelpers = {
        parsePageRange,
        pickNextChunk,
        buildExportFilename,
        formatPagesAsText,
        formatPagesAsMarkdown,
        formatPagesAsHtml,
        findParagraphMatches
    };
})(typeof window !== 'undefined' ? window : globalThis);
