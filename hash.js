/**
 * Shared non-cryptographic string hash (cyrb53) for cache keys.
 *
 * Loaded as a classic script by the background worker (before pdf/ocr.js and
 * background/core.js) and by the PDF viewer page (before pdf/ocr.js).
 * Exposed as `LctHash`.
 */
(function (root) {
    'use strict';
    if (root.LctHash) return;

    // Returns the two 32-bit lanes of cyrb53 for a string.
    function cyrb53(str) {
        const s = String(str == null ? '' : str);
        let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
        for (let i = 0; i < s.length; i++) {
            const ch = s.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        return [h1 >>> 0, h2 >>> 0];
    }

    root.LctHash = { cyrb53 };
})(typeof self !== 'undefined' ? self : globalThis);
