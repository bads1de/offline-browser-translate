/**
 * Fetch an image for the image-translation feature and hand it to the content
 * script as a data URL.
 *
 * The background has the <all_urls> host grant (shared with the other
 * all-sites features), so it can fetch cross-origin images that a plain
 * content-script fetch would be blocked from. blob: URLs are tied to the page
 * origin and stay a content-script fallback.
 *
 * Exposed as `LctBgImage` on the global object. Loaded by background/entry.js
 * (importScripts) and by manifest `background.scripts` for Firefox.
 */

(function (root) {
    'use strict';
    if (root.LctBgImage) return;

    const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
    const IMAGE_DATA_URL = /^data:image\/[a-z0-9.+-]+;base64,/i;
    const EXTENSION_MIME = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        bmp: 'image/bmp',
        avif: 'image/avif',
        svg: 'image/svg+xml'
    };

    function guessMimeFromUrl(url) {
        const path = String(url || '').split(/[?#]/)[0].toLowerCase();
        const match = path.match(/\.([a-z0-9]+)$/);
        return (match && EXTENSION_MIME[match[1]]) || '';
    }

    function bytesToBase64(bytes) {
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    }

    // Returns a data URL for http(s)/data image URLs, or null when the image
    // cannot be fetched here. Never throws: the caller falls back to a
    // content-script fetch or shows a toast.
    async function fetchImageDataUrl(srcUrl) {
        const url = typeof srcUrl === 'string' ? srcUrl.trim() : '';
        if (!url) return null;

        if (/^data:/i.test(url)) {
            if (!IMAGE_DATA_URL.test(url)) return null;
            const payloadLength = url.length - url.indexOf(',') - 1;
            if (payloadLength > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) return null;
            return url;
        }

        if (!/^https?:\/\//i.test(url)) return null;

        try {
            const resp = await fetch(url, { credentials: 'include', redirect: 'follow' });
            if (!resp || !resp.ok) return null;

            const rawType = resp.headers && typeof resp.headers.get === 'function'
                ? String(resp.headers.get('content-type') || '')
                : '';
            const headerType = rawType.split(';')[0].trim().toLowerCase();
            // A non-image Content-Type (e.g. a login/error HTML page at an
            // image URL) is a failure, not something to guess around.
            const contentType = headerType
                ? (headerType.startsWith('image/') ? headerType : '')
                : guessMimeFromUrl(url);
            if (!contentType) return null;

            const buf = await resp.arrayBuffer();
            if (!buf || !buf.byteLength || buf.byteLength > MAX_IMAGE_BYTES) return null;
            return `data:${contentType};base64,${bytesToBase64(new Uint8Array(buf))}`;
        } catch (e) {
            return null;
        }
    }

    root.LctBgImage = { fetchImageDataUrl, MAX_IMAGE_BYTES };
})(typeof self !== 'undefined' ? self : globalThis);
