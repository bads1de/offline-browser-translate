(function (root) {
    'use strict';

    // Tried in order; the last match in the window wins so a chunk lands as
    // close to the limit as the boundary allows. Concatenating every piece
    // (text + trailing) reproduces the original draft exactly, which keeps the
    // replace step from silently rewriting the user's line breaks or spacing.
    const BREAKS = [
        /\n[^\S\n]*\n/g,
        /\n/g,
        /[。．！？!?…]+[」』）)\]"'”’]*[^\S\n]*|\.(?=[^\S\n])/g,
        /[^\S\n]+/g
    ];

    function lastEnd(text, pattern) {
        pattern.lastIndex = 0;
        let end = -1;
        let match;
        while ((match = pattern.exec(text))) {
            if (match[0].length === 0) {
                pattern.lastIndex++;
                continue;
            }
            end = match.index + match[0].length;
        }
        return end;
    }

    // A hard cut can land between the two halves of a surrogate pair. Back off
    // one code unit so the pair stays in the same chunk.
    function safeCut(text, index) {
        if (index > 0) {
            const code = text.charCodeAt(index - 1);
            if (code >= 0xD800 && code <= 0xDBFF) return index - 1;
        }
        return index;
    }

    function toPiece(raw) {
        const text = raw.replace(/\s+$/u, '');
        return { text, trailing: raw.slice(text.length) };
    }

    // Returns [{ text, trailing }] where `text` carries no trailing whitespace
    // and `trailing` is the verbatim separator after it. A piece with an empty
    // `text` is pure whitespace and is kept without translation.
    function split(text, maxChars) {
        const source = String(text === null || text === undefined ? '' : text);
        const max = Math.max(1, Math.floor(Number(maxChars) || 1));
        if (!source) return [];
        if (source.length <= max) return [toPiece(source)];

        const pieces = [];
        let offset = 0;
        while (offset < source.length) {
            const remaining = source.length - offset;
            if (remaining <= max) {
                pieces.push(toPiece(source.slice(offset)));
                break;
            }
            const window = source.slice(offset, offset + max);
            let cut = 0;
            for (const pattern of BREAKS) {
                cut = lastEnd(window, pattern);
                if (cut > 0) break;
            }
            if (cut <= 0) cut = safeCut(window, max) || Math.min(2, window.length);
            pieces.push(toPiece(source.slice(offset, offset + cut)));
            offset += cut;
        }
        return pieces;
    }

    root.LctComposeSplit = { split };
})(typeof window !== 'undefined' ? window : globalThis);
