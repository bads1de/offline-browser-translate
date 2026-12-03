/**
 * PDF fetch bridge: HEAD-probes and byte fetches for the PDF viewer (FR-1/FR-12).
 *
 * Exposed as `LctBgPdf` on the global object. Loaded by background/entry.js
 * (importScripts) and by manifest `background.scripts` for Firefox.
 */

(function (root) {
    'use strict';
    if (root.LctBgPdf) return;
    const { browserAPI } = root.LctBgCore || {};

// FR-1/NFR-3: hard cap on PDF bytes we park in IndexedDB (100MB).
const MAX_PDF_BYTES = 100 * 1024 * 1024;

const PDF_DOCUMENT_URL_PATTERNS = [
    'http://*/*.pdf',
    'http://*/*.pdf?*',
    'https://*/*.pdf',
    'https://*/*.pdf?*',
    'http://*/*.PDF',
    'http://*/*.PDF?*',
    'https://*/*.PDF',
    'https://*/*.PDF?*',
    'https://arxiv.org/pdf/*',
    'http://arxiv.org/pdf/*',
    'file:///*.pdf',
    'file:///*.PDF'
];

// FR-12: HEAD-probe a URL so the popup can show the PDF button on
// extensionless URLs that serve application/pdf.
async function probePdf(url) {
    try {
        const Pdf = self.LctPdfParagraphs;
        if (!url || !/^https?:/i.test(url)) return { ok: false, isPdf: false };
        if (Pdf?.isPdfUrl(url)) return { ok: true, isPdf: true, contentType: 'application/pdf' };
        const head = await fetch(url, { method: 'HEAD', credentials: 'include', redirect: 'follow' });
        const ct = head.headers.get('content-type') || '';
        return { ok: head.ok, isPdf: head.ok && !!Pdf?.isPdfContentType(ct), contentType: ct, status: head.status };
    } catch (e) {
        return { ok: false, isPdf: false, error: e && e.message || String(e) };
    }
}

function extractFilenameFromDisposition(header) {
    if (typeof header !== 'string' || !header) return '';
    // RFC 5987: filename*=UTF-8''encoded-name.pdf
    const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\r\n]+)/i.exec(header);
    if (star && star[1]) {
        try {
            const decoded = decodeURIComponent(star[1].trim().replace(/^["']|["']$/g, ''));
            const base = decoded.split(/[\\/]/).pop().trim();
            if (base) return base;
        } catch (_) {}
    }
    const quoted = /filename\s*=\s*"([^"\r\n]+)"/i.exec(header);
    if (quoted && quoted[1]) {
        const base = quoted[1].split(/[\\/]/).pop().trim();
        if (base) return base;
    }
    const bare = /filename\s*=\s*([^;\r\n]+)/i.exec(header);
    if (bare && bare[1]) {
        const base = bare[1].trim().replace(/^["']|["']$/g, '').split(/[\\/]/).pop().trim();
        if (base) return base;
    }
    return '';
}

// FR-1: fetch the PDF bytes with the activeTab grant (invoked from the popup
// click) and park them in IndexedDB for the viewer page. Never send bytes back
// through the message.
async function fetchPdf(url, requestedName, { fromRedirect = false } = {}) {
    try {
        const Pdf = self.LctPdfParagraphs;
        let likelyPdf = !!(fromRedirect && url && /^https?:/i.test(url)) || !!(url && Pdf?.isPdfUrl(url));
        if (url && !likelyPdf) {
            // FR-12: extensionless URL — HEAD probe for application/pdf.
            try {
                const head = await fetch(url, { method: 'HEAD', credentials: 'include', redirect: 'follow' });
                likelyPdf = head.ok && !!Pdf?.isPdfContentType(head.headers.get('content-type'));
            } catch (e) { likelyPdf = false; }
        }
        if (!likelyPdf) {
            return { ok: false, status: 0, error: 'Not a PDF URL: ' + String(url) };
        }
        const resp = await fetch(url, { credentials: 'include', redirect: 'follow' });
        if (!resp.ok) {
            return { ok: false, status: resp.status, error: 'HTTP ' + resp.status };
        }
        const buf = await resp.arrayBuffer();
        if (buf.byteLength > MAX_PDF_BYTES) {
            return { ok: false, status: 0, size: buf.byteLength, error: 'PDF too large (over 100MB)' };
        }
        // Reject non-PDF payloads (e.g. a login / soft-404 HTML page served at a
        // .pdf URL) before parking them in IndexedDB.
        const head = new Uint8Array(buf, 0, Math.min(1024, buf.byteLength));
        if (!String.fromCharCode(...head).includes('%PDF-')) {
            return { ok: false, status: 0, error: 'Server did not return a PDF file' };
        }
        const dispositionName = extractFilenameFromDisposition(
            resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-disposition') : ''
        );
        const urlName = (url.split('/').pop() || 'document.pdf').split('?')[0];
        const name = requestedName || dispositionName || urlName || 'document.pdf';
        const id = await LctPdfStore.savePdf(new Uint8Array(buf), { url, name });
        return { ok: true, id, size: buf.byteLength };
    } catch (e) {
        return { ok: false, status: 0, error: e && e.message || String(e) };
    }
}

function formatPdfOpenError(url, resp) {
    if (resp && resp.status === 403) {
        return 'PDF を取得できませんでした (HTTP 403)。Ctrl+S で保存してから下の枠にドロップしてください。';
    }
    if (resp && resp.size) {
        return 'PDF が大きすぎます (100MB 超)。読み込めません。';
    }
    if (url.startsWith('file://') && (!resp || !resp.status)) {
        return 'ローカル PDF へのアクセスが許可されていません。拡張機能の設定で「ファイルの URL へのアクセス」を許可するか、下の枠にファイルをドロップしてください。';
    }
    return 'PDF を取得できませんでした: ' + ((resp && resp.error) || 'unknown error');
}

async function openPdfInViewer(url, requestedName) {
    if (!url || !/^(https?|file):/i.test(url)) {
        return { ok: false, error: 'Not a PDF URL' };
    }
    const resp = await fetchPdf(url, requestedName);
    const base = browserAPI.runtime.getURL('pdf/viewer.html');
    if (resp && resp.ok) {
        await browserAPI.tabs.create({ url: base + '?id=' + encodeURIComponent(resp.id) });
        return resp;
    }
    const msg = formatPdfOpenError(url, resp);
    await browserAPI.tabs.create({ url: base + '?error=' + encodeURIComponent(msg) });
    return resp;
}

    root.LctBgPdf = { PDF_DOCUMENT_URL_PATTERNS, probePdf, fetchPdf, openPdfInViewer };
})(typeof self !== 'undefined' ? self : globalThis);
