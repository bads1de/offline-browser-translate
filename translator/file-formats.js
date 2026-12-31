/**
 * Structure-preserving file parsers and builders for whole-file translation.
 *
 * Supports:
 *   - Subtitles: .srt, .vtt
 *   - Documents: .md / .markdown, .txt
 *   - Bilingual HTML export (used for any format including PDF text export)
 *   - Format detection, page/cue/paragraph range parsing, safe output filenames
 *
 * Classic script (no build, no ES modules); exposes `LctFileFormats`.
 */
(function (root) {
    'use strict';
    if (root.LctFileFormats) return;

    const DEFAULT_MAX_CHARS = 1800;

    function detectFormat(filename, mimeType) {
        const name = typeof filename === 'string' ? filename.trim().toLowerCase() : '';
        if (name.endsWith('.srt')) return 'srt';
        if (name.endsWith('.vtt')) return 'vtt';
        if (name.endsWith('.md') || name.endsWith('.markdown')) return 'md';
        if (name.endsWith('.txt')) return 'txt';
        if (name.endsWith('.pdf')) return 'pdf';

        const mime = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
        if (mime === 'application/pdf') return 'pdf';
        if (mime === 'text/vtt') return 'vtt';
        if (mime === 'text/markdown' || mime === 'text/x-markdown') return 'md';
        if (mime === 'application/x-subrip') return 'srt';
        if (mime === 'text/plain') return 'txt';
        return null;
    }

    function normalizeFullWidth(str) {
        return String(str)
            .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
            .replace(/[−ー―–—－]/g, '-')
            .replace(/[、，]/g, ',');
    }

    /**
     * Parse a 1-indexed range expression (e.g. "1-3, 5, 8-10").
     * Returns { ok: true, set: null } for empty input (meaning all units),
     * { ok: true, set: Set<number> } for valid ranges, or { ok: false, error }.
     */
    function parseRange(expr, maxCount) {
        if (expr === null || expr === undefined) return { ok: true, set: null };
        const raw = normalizeFullWidth(expr).trim();
        if (!raw) return { ok: true, set: null };

        const max = (typeof maxCount === 'number' && Number.isFinite(maxCount) && maxCount > 0)
            ? Math.floor(maxCount)
            : Infinity;
        const set = new Set();
        const parts = raw.split(',');

        for (const part of parts) {
            const token = part.trim();
            if (!token) continue;
            const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
            if (rangeMatch) {
                const start = parseInt(rangeMatch[1], 10);
                const end = parseInt(rangeMatch[2], 10);
                if (start < 1 || end < 1) {
                    return { ok: false, error: 'Range numbers must be 1 or greater' };
                }
                if (end < start) {
                    return { ok: false, error: 'Invalid reversed range: ' + token };
                }
                if (start > max) {
                    return { ok: false, error: 'Range start exceeds maximum: ' + start };
                }
                const cappedEnd = Math.min(end, max);
                for (let i = start; i <= cappedEnd; i++) set.add(i);
                continue;
            }
            const singleMatch = token.match(/^(\d+)$/);
            if (singleMatch) {
                const n = parseInt(singleMatch[1], 10);
                if (n < 1) return { ok: false, error: 'Range numbers must be 1 or greater' };
                if (n > max) return { ok: false, error: 'Number exceeds maximum: ' + n };
                set.add(n);
                continue;
            }
            return { ok: false, error: 'Invalid range token: ' + token };
        }

        if (set.size === 0) return { ok: false, error: 'No valid numbers in range' };
        return { ok: true, set };
    }

    function detectBomAndEol(text) {
        const src = String(text === null || text === undefined ? '' : text);
        const bom = src.startsWith('\uFEFF') ? '\uFEFF' : '';
        const body = bom ? src.slice(1) : src;
        const eol = body.includes('\r\n') ? '\r\n' : '\n';
        return { bom, eol, body };
    }

    function splitLinesPreserve(body) {
        return body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    }

    function splitLeadingAssTags(text) {
        const m = String(text).match(/^((?:\{\\[^}]*\})+)/);
        if (!m) return { tag: '', body: String(text) };
        return { tag: m[1], body: String(text).slice(m[1].length) };
    }

    function formatCueText(original, translated, eol, bilingual) {
        const hasTrans = typeof translated === 'string' && translated.trim() !== '';
        if (!hasTrans) return original;
        const normOrig = original.replace(/\r\n/g, '\n').replace(/\n/g, eol);
        const normTrans = translated.replace(/\r\n/g, '\n').replace(/\n/g, eol);
        if (!bilingual || normOrig.trim() === normTrans.trim()) return normTrans;
        return normOrig + eol + normTrans;
    }

    function parseSrt(rawText) {
        const { bom, eol, body } = detectBomAndEol(rawText);
        const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const trailingNewlines = (normalized.match(/\n+$/) || [''])[0];
        const blocks = [];
        const segments = [];
        const re = /(?:^|\n)([ \t]*\n)+/g;
        let lastIndex = 0;
        let cueIndex = 0;
        let match;

        const pushBlock = (blockText, sepAfter) => {
            const lines = blockText.split('\n');
            const tcIdx = lines.findIndex(line => line.includes('-->'));
            if (tcIdx === -1 || tcIdx + 1 >= lines.length) {
                blocks.push({ kind: 'raw', raw: blockText, sepAfter });
                return;
            }
            const header = lines.slice(0, tcIdx + 1).join('\n');
            const payload = lines.slice(tcIdx + 1).join('\n');
            if (!payload.trim()) {
                blocks.push({ kind: 'raw', raw: blockText, sepAfter });
                return;
            }
            cueIndex++;
            const { tag, body: text } = splitLeadingAssTags(payload);
            const id = 'srt-' + cueIndex;
            const timeLabel = lines[tcIdx].trim().split('-->')[0].trim();
            segments.push({ id, unitIndex: cueIndex, label: `#${cueIndex} ${timeLabel}`, text });
            blocks.push({ kind: 'cue', id, header, tag, text, sepAfter });
        };

        const trimmedEnd = trailingNewlines ? normalized.slice(0, normalized.length - trailingNewlines.length) : normalized;
        while ((match = re.exec(trimmedEnd)) !== null) {
            const blockText = trimmedEnd.slice(lastIndex, match.index);
            const sep = match[0];
            if (blockText !== '') {
                pushBlock(blockText, sep);
            } else {
                blocks.push({ kind: 'raw', raw: '', sepAfter: sep });
            }
            lastIndex = match.index + match[0].length;
        }
        const tail = trimmedEnd.slice(lastIndex);
        if (tail !== '') pushBlock(tail, trailingNewlines);
        else if (trailingNewlines) blocks.push({ kind: 'raw', raw: '', sepAfter: trailingNewlines });

        return {
            format: 'srt',
            bom,
            eol,
            blocks,
            segments,
            unitCount: cueIndex
        };
    }

    function buildSrt(doc, translations, options = {}) {
        if (!doc || !Array.isArray(doc.blocks)) return '';
        const eol = doc.eol || '\n';
        const bilingual = !!options.bilingual;
        const map = translations || {};
        const out = [];

        for (const block of doc.blocks) {
            if (block.kind === 'raw') {
                out.push(block.raw.replace(/\n/g, eol) + block.sepAfter.replace(/\n/g, eol));
                continue;
            }
            const header = block.header.replace(/\n/g, eol);
            const text = formatCueText(block.text, map[block.id], eol, bilingual);
            out.push(header + eol + (block.tag || '') + text + block.sepAfter.replace(/\n/g, eol));
        }

        return (doc.bom || '') + out.join('');
    }

    function parseVtt(rawText) {
        const { bom, eol, body } = detectBomAndEol(rawText);
        const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const trailingNewlines = (normalized.match(/\n+$/) || [''])[0];
        const trimmedEnd = trailingNewlines ? normalized.slice(0, normalized.length - trailingNewlines.length) : normalized;
        const blocks = [];
        const segments = [];
        const re = /\n(?:[ \t]*\n)+/g;
        let lastIndex = 0;
        let cueIndex = 0;
        let isFirst = true;
        let match;

        const pushBlock = (blockText, sepAfter) => {
            if (isFirst && /^WEBVTT(?:\s|$)/.test(blockText)) {
                isFirst = false;
                blocks.push({ kind: 'raw', raw: blockText, sepAfter });
                return;
            }
            isFirst = false;
            if (/^(?:NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/m.test(blockText.split('\n')[0])) {
                blocks.push({ kind: 'raw', raw: blockText, sepAfter });
                return;
            }
            const lines = blockText.split('\n');
            const tcIdx = lines.findIndex(line => line.includes('-->'));
            if (tcIdx === -1 || tcIdx + 1 >= lines.length) {
                blocks.push({ kind: 'raw', raw: blockText, sepAfter });
                return;
            }
            const header = lines.slice(0, tcIdx + 1).join('\n');
            const payload = lines.slice(tcIdx + 1).join('\n');
            if (!payload.trim()) {
                blocks.push({ kind: 'raw', raw: blockText, sepAfter });
                return;
            }
            cueIndex++;
            const id = 'vtt-' + cueIndex;
            const timeLabel = lines[tcIdx].trim().split('-->')[0].trim();
            segments.push({ id, unitIndex: cueIndex, label: `#${cueIndex} ${timeLabel}`, text: payload });
            blocks.push({ kind: 'cue', id, header, tag: '', text: payload, sepAfter });
        };

        while ((match = re.exec(trimmedEnd)) !== null) {
            const blockText = trimmedEnd.slice(lastIndex, match.index);
            const sep = match[0];
            pushBlock(blockText, sep);
            lastIndex = match.index + match[0].length;
        }
        const tail = trimmedEnd.slice(lastIndex);
        if (tail !== '') pushBlock(tail, trailingNewlines);
        else if (trailingNewlines) blocks.push({ kind: 'raw', raw: '', sepAfter: trailingNewlines });

        return {
            format: 'vtt',
            bom,
            eol,
            blocks,
            segments,
            unitCount: cueIndex
        };
    }

    function buildVtt(doc, translations, options = {}) {
        return buildSrt(doc, translations, options);
    }

    function splitLongText(text, maxChars) {
        const limit = Math.max(1, Math.floor(Number(maxChars) || DEFAULT_MAX_CHARS));
        if (text.length <= limit) return [{ text, trailing: '' }];
        if (root.LctComposeSplit && typeof root.LctComposeSplit.split === 'function') {
            return root.LctComposeSplit.split(text, limit);
        }
        const parts = [];
        for (let i = 0; i < text.length; i += limit) {
            parts.push({ text: text.slice(i, i + limit), trailing: '' });
        }
        return parts;
    }

    function isNonTranslatableLine(trimmed) {
        if (!trimmed) return true;
        if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) return true; // hr
        if (trimmed.includes('|') && /^\|?[\s|:-]+$/.test(trimmed) && /-{3,}/.test(trimmed)) return true; // table separator
        if (/^\[[^\]]+\]:\s*\S+/.test(trimmed)) return true; // reference link definition
        if (/^https?:\/\/\S+$/.test(trimmed)) return true; // bare URL
        if (/^`[^`]+`$/.test(trimmed)) return true; // inline code only
        return false;
    }

    function matchMarkdownPrefix(line) {
        const heading = line.match(/^([ \t]*#{1,6}[ \t]+)(.*)$/);
        if (heading) return { prefix: heading[1], body: heading[2], kind: 'heading' };
        const quote = line.match(/^([ \t]*(?:>[ \t]?)+)(.*)$/);
        if (quote) return { prefix: quote[1], body: quote[2], kind: 'quote' };
        const task = line.match(/^([ \t]*[-*+][ \t]+\[[ xX]\][ \t]+)(.*)$/);
        if (task) return { prefix: task[1], body: task[2], kind: 'list' };
        const bullet = line.match(/^([ \t]*[-*+][ \t]+)(.*)$/);
        if (bullet) return { prefix: bullet[1], body: bullet[2], kind: 'list' };
        const ordered = line.match(/^([ \t]*\d+[.)][ \t]+)(.*)$/);
        if (ordered) return { prefix: ordered[1], body: ordered[2], kind: 'list' };
        return null;
    }

    function parseMarkdown(rawText, maxChars) {
        const { bom, eol, body } = detectBomAndEol(rawText);
        const lines = splitLinesPreserve(body);
        const max = Math.max(1, Math.floor(Number(maxChars) || DEFAULT_MAX_CHARS));
        const items = [];
        const segments = [];
        let unitIndex = 0;
        let segCounter = 0;
        let i = 0;

        const addTranslatable = (text, prefix, labelPrefix) => {
            if (!text.trim() || isNonTranslatableLine(text.trim())) {
                items.push({ kind: 'raw', text: prefix + text });
                return;
            }
            unitIndex++;
            const pieces = splitLongText(text, max);
            const refs = [];
            for (const piece of pieces) {
                if (!piece.text) {
                    refs.push({ id: null, text: '', trailing: piece.trailing });
                    continue;
                }
                segCounter++;
                const id = 'md-' + segCounter;
                segments.push({
                    id,
                    unitIndex,
                    label: `${labelPrefix} #${unitIndex}`,
                    text: piece.text
                });
                refs.push({ id, text: piece.text, trailing: piece.trailing });
            }
            items.push({ kind: 'trans', prefix, text, pieces: refs });
        };

        // YAML frontmatter at top of document
        if (lines.length >= 2 && /^---[ \t]*$/.test(lines[0])) {
            let end = -1;
            for (let j = 1; j < lines.length; j++) {
                if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[j])) { end = j; break; }
            }
            if (end !== -1) {
                for (let j = 0; j <= end; j++) {
                    items.push({ kind: 'raw', text: lines[j] });
                }
                i = end + 1;
            }
        }

        while (i < lines.length) {
            const line = lines[i];

            // Fenced code block (``` or ~~~, optionally indented)
            const fenceMatch = line.match(/^[ \t]*(`{3,}|~{3,})/);
            if (fenceMatch) {
                const fenceChar = fenceMatch[1][0];
                const fenceLen = fenceMatch[1].length;
                items.push({ kind: 'raw', text: line });
                i++;
                while (i < lines.length) {
                    items.push({ kind: 'raw', text: lines[i] });
                    const closeRe = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*$`);
                    if (closeRe.test(lines[i])) { i++; break; }
                    i++;
                }
                continue;
            }

            // HTML comment block <!-- ... -->
            if (/^[ \t]*<!--/.test(line)) {
                items.push({ kind: 'raw', text: line });
                if (!line.includes('-->')) {
                    i++;
                    while (i < lines.length) {
                        items.push({ kind: 'raw', text: lines[i] });
                        if (lines[i].includes('-->')) { i++; break; }
                        i++;
                    }
                    continue;
                }
                i++;
                continue;
            }

            if (!line.trim() || isNonTranslatableLine(line.trim())) {
                items.push({ kind: 'raw', text: line });
                i++;
                continue;
            }

            const prefixed = matchMarkdownPrefix(line);
            if (prefixed) {
                addTranslatable(prefixed.body, prefixed.prefix, prefixed.kind);
                i++;
                continue;
            }

            // Regular paragraph: group consecutive plain lines
            const paraLines = [];
            while (i < lines.length) {
                const cur = lines[i];
                if (!cur.trim()
                    || /^[ \t]*(`{3,}|~{3,})/.test(cur)
                    || /^[ \t]*<!--/.test(cur)
                    || isNonTranslatableLine(cur.trim())
                    || matchMarkdownPrefix(cur)) {
                    break;
                }
                paraLines.push(cur);
                i++;
            }
            addTranslatable(paraLines.join('\n'), '', 'p');
        }

        return {
            format: 'md',
            bom,
            eol,
            items,
            segments,
            unitCount: unitIndex
        };
    }

    function assemblePieces(pieces, map) {
        let out = '';
        for (const piece of pieces) {
            if (!piece.id) {
                out += piece.trailing;
                continue;
            }
            const t = map[piece.id];
            const val = (typeof t === 'string' && t.trim() !== '') ? t.replace(/\s+$/u, '') : piece.text;
            out += val + piece.trailing;
        }
        return out;
    }

    function hasAnyTranslation(pieces, map) {
        return pieces.some(p => p.id && typeof map[p.id] === 'string' && map[p.id].trim() !== '');
    }

    function prefixEachLine(prefix, text, eol) {
        if (!prefix) return text.replace(/\n/g, eol);
        return text.split('\n').map(l => prefix + l).join(eol);
    }

    function buildMarkdown(doc, translations, options = {}) {
        if (!doc || !Array.isArray(doc.items)) return '';
        const eol = doc.eol || '\n';
        const bilingual = !!options.bilingual;
        const map = translations || {};
        const lines = [];

        for (const item of doc.items) {
            if (item.kind === 'raw') {
                lines.push(item.text);
                continue;
            }
            const origBody = item.text;
            if (!hasAnyTranslation(item.pieces, map)) {
                lines.push(prefixEachLine(item.prefix, origBody, eol));
                continue;
            }
            const transBody = assemblePieces(item.pieces, map);
            if (!bilingual || transBody.trim() === origBody.trim()) {
                lines.push(prefixEachLine(item.prefix, transBody, eol));
            } else {
                lines.push(
                    prefixEachLine(item.prefix, origBody, eol)
                    + eol
                    + prefixEachLine(item.prefix, transBody, eol)
                );
            }
        }

        return (doc.bom || '') + lines.join(eol);
    }

    function parseTxt(rawText, maxChars) {
        const { bom, eol, body } = detectBomAndEol(rawText);
        const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const max = Math.max(1, Math.floor(Number(maxChars) || DEFAULT_MAX_CHARS));
        const blocks = [];
        const segments = [];
        let unitIndex = 0;
        let segCounter = 0;

        // Split into alternating non-blank paragraphs and blank separator runs
        const parts = normalized.split(/(\n(?:[ \t]*\n)+)/);
        for (const part of parts) {
            if (!part) continue;
            if (/^\n(?:[ \t]*\n)+$/.test(part) || !part.trim()) {
                blocks.push({ kind: 'raw', text: part });
                continue;
            }
            unitIndex++;
            const pieces = splitLongText(part, max);
            const refs = [];
            for (const piece of pieces) {
                if (!piece.text) {
                    refs.push({ id: null, text: '', trailing: piece.trailing });
                    continue;
                }
                segCounter++;
                const id = 'txt-' + segCounter;
                segments.push({
                    id,
                    unitIndex,
                    label: `p#${unitIndex}`,
                    text: piece.text
                });
                refs.push({ id, text: piece.text, trailing: piece.trailing });
            }
            blocks.push({ kind: 'trans', text: part, pieces: refs });
        }

        return {
            format: 'txt',
            bom,
            eol,
            blocks,
            segments,
            unitCount: unitIndex
        };
    }

    function buildTxt(doc, translations, options = {}) {
        if (!doc || !Array.isArray(doc.blocks)) return '';
        const eol = doc.eol || '\n';
        const bilingual = !!options.bilingual;
        const map = translations || {};
        const out = [];

        for (const block of doc.blocks) {
            if (block.kind === 'raw') {
                out.push(block.text.replace(/\n/g, eol));
                continue;
            }
            const orig = block.text.replace(/\n/g, eol);
            if (!hasAnyTranslation(block.pieces, map)) {
                out.push(orig);
                continue;
            }
            const trans = assemblePieces(block.pieces, map).replace(/\n/g, eol);
            if (!bilingual || trans.trim() === orig.trim()) out.push(trans);
            else out.push(orig + eol + trans);
        }

        return (doc.bom || '') + out.join('');
    }

    function escapeHtml(str) {
        return String(str === null || str === undefined ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function buildBilingualHtml({ title, segments, translations, sourceLang, targetLang, bilingual = true } = {}) {
        const list = Array.isArray(segments) ? segments : [];
        const map = translations || {};
        const safeTitle = escapeHtml(title || 'Translation');
        const pairLabel = (sourceLang || targetLang)
            ? `${escapeHtml(sourceLang || 'auto')} → ${escapeHtml(targetLang || '')}`
            : '';

        const bodyRows = list.map(seg => {
            const orig = escapeHtml(seg.text || '');
            const rawTrans = map[seg.id];
            const hasTrans = typeof rawTrans === 'string' && rawTrans.trim() !== '';
            const trans = hasTrans ? escapeHtml(rawTrans) : '';
            const label = seg.label ? `<div class="seg-label">${escapeHtml(seg.label)}</div>` : '';
            if (!bilingual) {
                return `<section class="seg">${label}<div class="seg-trans">${trans || orig}</div></section>`;
            }
            return `<section class="seg">${label}<div class="seg-orig">${orig}</div><div class="seg-trans">${trans || '<span class="pending">—</span>'}</div></section>`;
        }).join('\n');

        return `<!DOCTYPE html>
<html lang="${escapeHtml(targetLang || 'ja')}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeTitle}</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 920px; margin: 0 auto; padding: 2rem 1.25rem; background: #0D0D13; color: #F2EDEE; line-height: 1.7; }
  header { border-bottom: 1px solid #262635; padding-bottom: 1rem; margin-bottom: 1.5rem; }
  h1 { font-size: 1.4rem; color: #D64560; margin: 0 0 0.25rem; }
  .meta { font-size: 0.85rem; color: #9A94A3; }
  .seg { padding: 0.85rem 1rem; margin-bottom: 0.75rem; background: #12121A; border: 1px solid #1E1E2B; border-radius: 8px; }
  .seg-label { font-size: 0.75rem; color: #9A94A3; margin-bottom: 0.25rem; font-family: monospace; }
  .seg-orig { color: #B8B2BE; white-space: pre-wrap; margin-bottom: 0.45rem; padding-bottom: 0.45rem; border-bottom: 1px dashed #262635; }
  .seg-trans { color: #F2EDEE; white-space: pre-wrap; }
  .pending { color: #9A94A3; font-style: italic; }
  @media print { body { background: #fff; color: #111; } .seg { background: #fff; border-color: #ccc; break-inside: avoid; } .seg-orig { color: #444; } .seg-trans { color: #111; } }
</style>
</head>
<body>
<header>
  <h1>${safeTitle}</h1>
  ${pairLabel ? `<div class="meta">${pairLabel}</div>` : ''}
</header>
<main>
${bodyRows}
</main>
</body>
</html>`;
    }

    function buildOutputFilename(originalName, targetLang, ext, options = {}) {
        const rawBase = typeof originalName === 'string' ? originalName.trim() : '';
        const withoutExt = rawBase.replace(/\.[^.\/\\]+$/, '');
        const sanitizedBase = (withoutExt || 'document').replace(/[<>:"/\\|?*\x00-\x1F]/g, '-').trim() || 'document';
        const cleanedLang = typeof targetLang === 'string'
            ? targetLang.trim().toLowerCase().replace(/[^a-z0-9-]/g, '')
            : '';
        const lang = (!cleanedLang || cleanedLang === 'auto') ? 'translated' : cleanedLang;
        const cleanExt = (typeof ext === 'string' && ext.trim())
            ? ext.trim().replace(/^\.+/, '').toLowerCase()
            : 'txt';
        const biSuffix = options.bilingual ? '-bilingual' : '';
        return `${sanitizedBase}-${lang}${biSuffix}.${cleanExt}`;
    }

    root.LctFileFormats = {
        detectFormat,
        parseRange,
        parseSrt,
        buildSrt,
        parseVtt,
        buildVtt,
        parseMarkdown,
        buildMarkdown,
        parseTxt,
        buildTxt,
        buildBilingualHtml,
        buildOutputFilename,
        escapeHtml
    };
})(typeof window !== 'undefined' ? window : globalThis);
