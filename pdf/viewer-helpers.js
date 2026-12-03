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
     * Pick the next translation chunk prioritizing pages closest to the visible
     * anchor page (on tie, prefer pages at or below the anchor in reading order).
     */
    function pickNextChunk(pages, anchorPageNumber, chunkSize, attemptedKeys) {
        if (!Array.isArray(pages) || !pages.length) return [];
        const limit = Math.max(1, Math.floor(Number(chunkSize) || 1));
        const pageNums = pages.map(p => p.pageNumber).filter(n => typeof n === 'number' && Number.isFinite(n));
        const rawAnchor = Number(anchorPageNumber);
        const anchor = (Number.isFinite(rawAnchor) && pageNums.includes(rawAnchor)) ? rawAnchor : 1;

        const ordered = [...pages].sort((a, b) => {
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

    /**
     * Format viewer pages as plain text according to the active display mode.
     */
    function formatPagesAsText(pages, options) {
        if (!Array.isArray(pages) || !pages.length) return '';
        const mode = (options && options.mode) || 'bilingual';
        const sections = [];

        for (const page of pages) {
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
        pickNextChunk,
        buildExportFilename,
        formatPagesAsText,
        findParagraphMatches
    };
})(typeof window !== 'undefined' ? window : globalThis);
