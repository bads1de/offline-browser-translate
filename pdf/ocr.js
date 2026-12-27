/**
 * Scanned-PDF OCR helpers for Local LLM Translator.
 *
 * Pure logic, no DOM / no pdf.js dependency: page targeting, prompt-profile
 * inference, model-output parsing, bbox normalization, bbox -> pdf.js item
 * conversion and cache keys. The viewer renders page images and talks to the
 * background vision path; everything that can be unit-tested without a live
 * server lives here. Loaded as a classic script in the viewer page and the
 * background worker; exposed as `LctPdfOcr`.
 *
 * Unit tests: node tests/pdf-ocr-test.mjs
 * Requirements: docs/pdf-ocr-requirements.md (FR-1..FR-8)
 */
(function (scope) {
    'use strict';

    const DEFAULT_MAX_EDGE = 1600;
    const DEFAULT_MAX_TOKENS = 4096;
    const MIN_REAL_CHARS = 20;

    // Image-token budget model for vision models (PaddleOCR-VL measured on a
    // local server): an A4 page at edge E costs roughly
    //   tokens(E) = IMAGE_TOKEN_BASE + IMAGE_TOKENS_PER_EDGE_PX * E
    // Measured prompt_tokens (image + 'OCR:' + overhead): edge 800 -> ~592,
    // 1131x1600 (edge 1600, portrait) -> 1272, 1200px landscape -> 614.
    // Portrait pages cost ~2x per edge px, so we budget for the worst case
    // (portrait) when auto-sizing. The linear fit is deliberately rough —
    // auto mode only needs "small enough to fit, big enough to read".
    const IMAGE_TOKEN_BASE = 240;
    const IMAGE_TOKENS_PER_EDGE_PX = 0.65;
    // Reserve for the prompt, the OCR output text, and server slack.
    const AUTOSIZE_OUTPUT_RESERVE = 1024;

    // ------------------------------------------------------------- page targeting

    /** Effective (non-whitespace, non-punctuation) character count. */
    function realCharCount(text) {
        return String(text || '').replace(/[\s\p{P}\p{S}]/gu, '').length;
    }

    /**
     * FR-1: is this page OCR territory? True when the text layer yields
     * nothing meaningful AND the page actually paints an image (otherwise it
     * is a blank page and OCR would only burn a request).
     */
    function needsOcr(paragraphs, hasImage) {
        if (!hasImage) return false;
        const text = (paragraphs || []).map(p => p.text || '').join('\n');
        return realCharCount(text) < MIN_REAL_CHARS;
    }

    // pdf.js OPS codes (vendor/pdfjs/pdf.min.mjs): fnArray holds these numeric
    // codes directly, not {name} objects — verified against a real page whose
    // operators were [10, 12, 1, 85, 11] (save/transform/dependency/
    // paintImageXObject/restore). Matching fn.name always missed, so every
    // scanned page was classified as blank and OCR never ran.
    const OPS_PAINT_IMAGE = 85;       // paintImageXObject
    const OPS_PAINT_INLINE_IMAGE = 86; // paintInlineImageXObject

    /** Does a pdf.js operator list paint at least one image XObject? */
    function hasPaintedImage(ops) {
        if (!ops) return false;
        const fns = ops.fnArray || [];
        for (const fn of fns) {
            if (fn === OPS_PAINT_IMAGE || fn === OPS_PAINT_INLINE_IMAGE) return true;
            const name = fn && typeof fn === 'object' ? fn.name : null;
            if (name === 'paintImageXObject' || name === 'paintInlineImageXObject') return true;
        }
        return false;
    }

    // ------------------------------------------------------------- profiles

    const PROFILES = {
        'paddle-ocr': { prompt: 'OCR:', kind: 'plain', positioned: false },
        'paddle-spotting': { prompt: 'Spotting:', kind: 'spotting', positioned: true },
        'dots-json': {
            prompt: 'Return a JSON array of objects with keys "bbox" ([x0,y0,x1,y1] in 0..1000 coordinates), "category" and "text" for every text block, in reading order.',
            kind: 'json',
            positioned: true
        },
        'glm-json': {
            prompt: 'OCR the image. Return JSON: {"lines":[{"text":"...","bbox":[x0,y0,x1,y1]}]} with coordinates in 0..1000.',
            kind: 'json',
            positioned: true
        },
        'generic': {
            prompt: 'Transcribe all text in this image in reading order as plain text. Tables: one row per line, cells joined by tabs. No explanations or preamble.',
            kind: 'plain',
            positioned: false
        }
    };

    /** Infer a profile from a model id; falls back to generic. */
    function inferProfile(modelId) {
        const id = String(modelId || '').toLowerCase();
        if (/spotting/.test(id)) return 'paddle-spotting';
        if (/paddle/.test(id)) return 'paddle-ocr';
        if (/dots/.test(id)) return 'dots-json';
        if (/glm/.test(id)) return 'glm-json';
        return 'generic';
    }

    function resolveProfile(settings) {
        const requested = (settings && settings.pdfOcrProfile) || 'auto';
        if (requested && requested !== 'auto' && PROFILES[requested]) return requested;
        return inferProfile(settings && settings.pdfOcrModel);
    }

    // ------------------------------------------------------------- output parsing

    /** Strip Markdown decoration, keeping one visual line per output line. */
    function normalizePlainText(raw) {
        return String(raw || '')
            .split(/\r?\n/)
            .map(line => {
                let s = line;
                s = s.replace(/^\s*#{1,6}\s+/, '');                 // headings
                s = s.replace(/\*\*([^*]+)\*\*/g, '$1');            // bold
                s = s.replace(/__([^_]+)__/g, '$1');                // bold (underscore)
                s = s.replace(/`([^`]+)`/g, '$1');                  // code
                if (/^\s*\|?[\s:|-]+\|?\s*$/.test(s) && s.includes('-')) return ''; // table separator
                if (s.includes('|')) {
                    s = s.split('|').map(c => c.trim()).filter(Boolean).join(' / ');
                }
                return s.replace(/\s+/g, ' ').trim();
            })
            .filter(Boolean)
            .join('\n');
    }

    function extractJsonArray(raw) {
        const text = String(raw || '').replace(/```(?:json)?/gi, '');
        // Bracket-match the first balanced [...] or the { ... } wrapper.
        const start = text.search(/[[{]/);
        if (start === -1) return null;
        let depth = 0;
        let inStr = false;
        let esc = false;
        for (let i = start; i < text.length; i++) {
            const ch = text[i];
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
                continue;
            }
            if (ch === '"') inStr = true;
            else if (ch === '[' || ch === '{') depth++;
            else if (ch === ']' || ch === '}') {
                depth--;
                if (depth === 0) {
                    try { return JSON.parse(text.slice(start, i + 1)); }
                    catch (e) { return null; }
                }
            }
        }
        return null;
    }

    /**
     * Normalize any bbox spelling into image pixels:
     *   [x0,y0,x1,y1] arrays, {x,y,w,h} objects, 0..1000 normalized coords.
     * Returns null when the shape is unusable.
     */
    function normalizeBox(raw, imgW, imgH) {
        if (!raw || typeof raw !== 'object') return null;
        let x0, y0, x1, y1;
        if (Array.isArray(raw)) {
            if (raw.length < 4) return null;
            [x0, y0, x1, y1] = raw.map(Number);
        } else {
            if ('x0' in raw) { x0 = Number(raw.x0); y0 = Number(raw.y0); x1 = Number(raw.x1); y1 = Number(raw.y1); }
            else if ('x' in raw && 'w' in raw) {
                x0 = Number(raw.x); y0 = Number(raw.y);
                x1 = x0 + Number(raw.w); y1 = y0 + Number(raw.h);
            } else return null;
        }
        if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
        if (x1 < x0) [x0, x1] = [x1, x0];
        if (y1 < y0) [y0, y1] = [y1, y0];
        // 0..1000 normalized space (dots.ocr / GLM style).
        const maxCoord = Math.max(x1, y1);
        if (maxCoord <= 1000 && imgW > 1000) {
            x0 = x0 / 1000 * imgW; x1 = x1 / 1000 * imgW;
            y0 = y0 / 1000 * imgH; y1 = y1 / 1000 * imgH;
        }
        return {
            x0: Math.max(0, Math.min(x0, imgW)),
            y0: Math.max(0, Math.min(y0, imgH)),
            x1: Math.max(0, Math.min(x1, imgW)),
            y1: Math.max(0, Math.min(y1, imgH))
        };
    }

    /** bbox -> pdf.js text item (FR-5). S = render scale, H = viewport height. */
    function boxToItem(box, text, scale, viewportHeight) {
        const S = scale || 1;
        const fs = Math.max(1, (box.y1 - box.y0) / S);
        return {
            str: String(text || ''),
            transform: [fs, 0, 0, fs, box.x0 / S, viewportHeight - (box.y1 / S)],
            width: Math.max(1, (box.x1 - box.x0) / S),
            height: fs
        };
    }

    /**
     * Positionless lines -> pseudo items stacked top-to-bottom (FR-5).
     *
     * pdf.js Y grows upwards (origin at the bottom-left), and the paragraph
     * builder sorts by descending Y. Line 0 (the page top) therefore needs
     * the LARGEST Y. Growing Y with the index reversed the whole page —
     * verified against a real OCR run whose text came back bottom-to-top.
     * Passing the page height keeps the stack inside the page; without it
     * we fall back to a tall virtual page.
     */
    function linesToItems(lines, pageWidth, pageHeight) {
        const W = pageWidth || 612;
        const H = pageHeight || 792;
        const fs = 10;
        const step = fs * 1.6;
        const list = lines || [];
        return list.map((line, idx) => ({
            str: line,
            transform: [fs, 0, 0, fs, 36, H - (idx + 1) * step],
            width: Math.max(10, W - 72),
            height: fs
        }));
    }

    /**
     * Parse one OCR response into { lines: [{text, box|null}], positioned }.
     * Spotting output degrades to plain lines when no position tokens survive.
     */
    function parseOcrOutput(raw, profile, imgW, imgH) {
        const spec = PROFILES[profile] || PROFILES.generic;
        const text = String(raw || '');

        if (spec.kind === 'json') {
            const parsed = extractJsonArray(text);
            const rows = Array.isArray(parsed) ? parsed
                : (parsed && Array.isArray(parsed.lines) ? parsed.lines : null);
            if (rows) {
                const lines = [];
                for (const row of rows) {
                    const lineText = String((row && (row.text ?? row.content)) || '').trim();
                    if (!lineText) continue;
                    lines.push({ text: lineText, box: normalizeBox(row.bbox ?? row.box, imgW, imgH) });
                }
                if (lines.length) {
                    const positioned = lines.some(l => l.box);
                    return { lines, positioned };
                }
            }
            // JSON failed: fall through to plain text.
        }

        if (spec.kind === 'spotting') {
            // PaddleOCR-VL spotting emits tokens like <|loc_123|><|loc_456|>text.
            // Servers that strip them leave plain lines behind — handled below.
            const lines = [];
            for (const rawLine of text.split(/\r?\n/)) {
                const locs = [...rawLine.matchAll(/loc_(\d{1,4})/g)].map(m => Number(m[1]));
                const clean = rawLine.replace(/<\|[^|]*\|>/g, '').replace(/loc_\d+/g, '').trim();
                const cleaned = normalizePlainText(clean);
                if (!cleaned) continue;
                let box = null;
                if (locs.length >= 4) {
                    box = normalizeBox(locs.slice(0, 4), imgW, imgH);
                }
                lines.push({ text: cleaned, box });
            }
            return { lines, positioned: lines.some(l => l.box) };
        }

        const plain = normalizePlainText(text);
        const lines = plain ? plain.split('\n').map(t => ({ text: t, box: null })) : [];
        return { lines, positioned: false };
    }

    // ------------------------------------------------------------- cache key

    function hashText(s) {
        const [h1, h2] = scope.LctHash.cyrb53(s);
        return h2.toString(16).padStart(8, '0') + h1.toString(16).padStart(8, '0');
    }

    /** FR-6: pdf hash + page + model + profile + maxEdge. */
    function cacheKey(pdfHash, pageNumber, model, profile, maxEdge) {
        return ['ocr', pdfHash, pageNumber, model || '', profile || '', maxEdge || DEFAULT_MAX_EDGE]
            .join('|');
    }

    function clampMaxEdge(value) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_EDGE;
        return Math.max(800, Math.min(2400, Math.round(n)));
    }

    /** True when the max-edge setting asks for automatic sizing ('auto', '', null). */
    function isAutoMaxEdge(value) {
        return value === 'auto' || value === '' || value == null;
    }

    /** Estimated prompt tokens for a portrait page image at the given edge. */
    function estimateImageTokens(edge) {
        const e = Number(edge);
        if (!Number.isFinite(e) || e <= 0) return 0;
        return IMAGE_TOKEN_BASE + IMAGE_TOKENS_PER_EDGE_PX * e;
    }

    /**
     * Pick a max edge that fits a context window. An explicit number in
     * settings wins; 'auto' derives the edge from the server context length
     * (null/unknown context falls back to the safe default edge).
     */
    function resolveMaxEdge(settings, contextLength) {
        const raw = settings && settings.pdfOcrMaxEdge;
        if (!isAutoMaxEdge(raw)) return clampMaxEdge(raw);
        const ctx = Number(contextLength);
        if (!Number.isFinite(ctx) || ctx <= 0) return DEFAULT_MAX_EDGE;
        const budget = ctx - AUTOSIZE_OUTPUT_RESERVE;
        if (budget <= IMAGE_TOKEN_BASE) return 800;
        const edge = Math.floor((budget - IMAGE_TOKEN_BASE) / IMAGE_TOKENS_PER_EDGE_PX);
        return Math.max(800, Math.min(2400, edge));
    }

    function buildOcrRequest(imageBase64, promptText, maxTokens) {
        return {
            type: 'OCR_PAGE',
            imageBase64,
            mimeType: 'image/jpeg',
            prompt: promptText,
            maxTokens
        };
    }

    /**
     * Send one OCR request, parse it, and retry once with the generic prompt
     * when the structured result is empty or too short. Shared by the PDF
     * viewer and the right-click image translation flow.
     *
     * sendOcr(promptText) must return the background OCR_PAGE response promise.
     * Returns null when isCancelled() becomes true after a request.
     */
    async function requestParsedOcr(sendOcr, {
        profile,
        prompt,
        width,
        height,
        isCancelled = null,
        messages = {}
    } = {}) {
        const cancelled = () => typeof isCancelled === 'function' && isCancelled();
        const resp = await sendOcr(prompt);
        if (cancelled()) return null;
        if (!resp || !resp.ok) {
            throw new Error((resp && resp.error) || messages.failed || 'OCR failed');
        }
        if (resp.finishReason === 'length') {
            throw new Error(messages.truncated || 'OCR output was truncated (context limit?)');
        }
        let parsed = parseOcrOutput(resp.content, profile, width, height);
        if (!parsed.lines.length || realCharCount(parsed.lines.map(line => line.text).join('\n')) < 2) {
            const retry = await sendOcr(PROFILES.generic.prompt);
            if (cancelled()) return null;
            if (retry && retry.ok) {
                const retryParsed = parseOcrOutput(retry.content, 'generic', width, height);
                if (retryParsed.lines.length) parsed = retryParsed;
            }
        }
        if (!parsed.lines.length) {
            throw new Error(messages.empty || 'No text found');
        }
        return parsed;
    }

    scope.LctPdfOcr = {
        DEFAULT_MAX_EDGE,
        DEFAULT_MAX_TOKENS,
        MIN_REAL_CHARS,
        PROFILES,
        realCharCount,
        needsOcr,
        hasPaintedImage,
        inferProfile,
        resolveProfile,
        normalizePlainText,
        extractJsonArray,
        normalizeBox,
        boxToItem,
        linesToItems,
        parseOcrOutput,
        buildOcrRequest,
        requestParsedOcr,
        hashText,
        cacheKey,
        clampMaxEdge,
        isAutoMaxEdge,
        estimateImageTokens,
        resolveMaxEdge
    };
})(typeof window !== 'undefined' ? window : globalThis);
