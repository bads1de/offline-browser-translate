/**
 * Pure navigation helpers for the PDF translation viewer:
 *   - parsePageJump: parse and clamp 1-based page numbers (supports full-width digits)
 *   - resolveOutline: resolve PDF.js outline items into 1-based page numbers
 *   - flattenOutline: flatten an outline tree in depth-first order
 *   - findActiveOutlineIndex: find the active outline node for a page number
 *   - computeThumbnailSize: compute aspect-preserving thumbnail canvas dimensions
 *   - extractRedirectUrl: extract and validate http(s) redirectUrl from query string
 *
 * No DOM / pdf.js dependency. Loaded as a classic script in pdf/viewer.html
 * and tested directly in Node via tests/pdf-navigation-test.mjs.
 */
(function (scope) {
    'use strict';

    const DEFAULT_MAX_DEPTH = 12;
    const DEFAULT_MAX_ITEMS = 2000;

    /**
     * Normalize full-width digits/minus and parse an integer page jump target,
     * clamping valid integers into [1, totalPages]. Returns null on invalid input.
     */
    function parsePageJump(raw, totalPages) {
        const total = Math.floor(Number(totalPages));
        if (!Number.isFinite(total) || total <= 0) return null;
        if (raw === null || raw === undefined) return null;

        let str = typeof raw === 'number'
            ? (Number.isFinite(raw) && Number.isInteger(raw) ? String(raw) : '')
            : String(raw);

        str = str
            .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
            .replace(/[－−]/g, '-')
            .trim();

        if (!/^[+-]?\d+$/.test(str)) return null;
        const n = parseInt(str, 10);
        if (!Number.isFinite(n)) return null;
        if (n < 1) return 1;
        if (n > total) return total;
        return n;
    }

    function sanitizeHttpUrl(rawUrl) {
        if (typeof rawUrl !== 'string') return null;
        const trimmed = rawUrl.trim();
        if (!trimmed) return null;
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                return parsed.href;
            }
        } catch (_) {
            // ignore invalid URL
        }
        return null;
    }

    async function resolveDestPageNumber(dest, resolver, totalPages) {
        if (!dest || !resolver) return null;
        let explicit = dest;
        if (typeof dest === 'string') {
            if (typeof resolver.getDestination !== 'function') return null;
            try {
                explicit = await resolver.getDestination(dest);
            } catch (_) {
                return null;
            }
        }
        if (!Array.isArray(explicit) || !explicit.length) return null;

        const ref = explicit[0];
        let pageNum = null;
        if (ref && typeof ref === 'object') {
            if (typeof resolver.getPageIndex !== 'function') return null;
            try {
                const idx = await resolver.getPageIndex(ref);
                if (Number.isInteger(idx)) pageNum = idx + 1;
            } catch (_) {
                return null;
            }
        } else if (Number.isInteger(ref)) {
            pageNum = ref + 1;
        }

        if (pageNum === null || !Number.isFinite(totalPages)) return null;
        if (pageNum < 1 || pageNum > totalPages) return null;
        return pageNum;
    }

    /**
     * Recursively resolve a PDF.js outline tree into safe, bounded UI nodes.
     */
    async function resolveOutline(rawOutline, resolver, totalPages, options) {
        if (!Array.isArray(rawOutline) || !rawOutline.length) return [];
        const opts = options || {};
        const maxDepth = Number.isFinite(opts.maxDepth) ? Math.max(0, Math.floor(opts.maxDepth)) : DEFAULT_MAX_DEPTH;
        const maxItems = Number.isFinite(opts.maxItems) ? Math.max(1, Math.floor(opts.maxItems)) : DEFAULT_MAX_ITEMS;
        const total = Math.floor(Number(totalPages)) || 0;
        const counter = { count: 0 };

        async function walk(list, depth) {
            if (!Array.isArray(list) || depth > maxDepth || counter.count >= maxItems) return [];
            const out = [];
            for (const item of list) {
                if (counter.count >= maxItems) break;
                if (!item || typeof item !== 'object') continue;
                counter.count++;
                const title = typeof item.title === 'string' && item.title.trim()
                    ? item.title.trim()
                    : '(無題)';
                const pageNumber = await resolveDestPageNumber(item.dest, resolver, total);
                const url = sanitizeHttpUrl(item.url);
                const children = (depth < maxDepth && Array.isArray(item.items) && item.items.length && counter.count < maxItems)
                    ? await walk(item.items, depth + 1)
                    : [];
                out.push({ title, pageNumber, url, depth, items: children });
            }
            return out;
        }

        return walk(rawOutline, 0);
    }

    /**
     * Flatten a resolved outline tree in depth-first pre-order.
     */
    function flattenOutline(tree) {
        if (!Array.isArray(tree) || !tree.length) return [];
        const flat = [];
        function visit(nodes) {
            for (const node of nodes) {
                if (!node) continue;
                flat.push(node);
                if (Array.isArray(node.items) && node.items.length) visit(node.items);
            }
        }
        visit(tree);
        return flat;
    }

    /**
     * Return the index of the last outline node whose pageNumber <= currentPage.
     */
    function findActiveOutlineIndex(flatNodes, currentPage) {
        if (!Array.isArray(flatNodes) || !flatNodes.length) return -1;
        const page = Number(currentPage);
        if (!Number.isFinite(page) || page < 1) return -1;
        let best = -1;
        for (let i = 0; i < flatNodes.length; i++) {
            const n = flatNodes[i];
            if (n && typeof n.pageNumber === 'number' && Number.isFinite(n.pageNumber) && n.pageNumber <= page) {
                best = i;
            }
        }
        return best;
    }

    function isFiniteNumber(value) {
        return typeof value === 'number' && Number.isFinite(value);
    }

    function isPositiveNumber(value) {
        return isFiniteNumber(value) && value > 0;
    }

    /**
     * Compute thumbnail canvas pixel dimensions keeping aspect ratio within maxWidth.
     */
    function computeThumbnailSize(vpWidth, vpHeight, maxWidth) {
        const cap = (isFiniteNumber(maxWidth) && maxWidth >= 1)
            ? Math.round(maxWidth)
            : 140;
        if (!isPositiveNumber(vpWidth) || !isPositiveNumber(vpHeight)) {
            return { width: cap, height: Math.max(1, Math.round(cap * 1.414)) };
        }
        const width = cap;
        const height = Math.max(1, Math.round(cap * (vpHeight / vpWidth)));
        return { width, height };
    }

    /**
     * Extract redirectUrl from location.search.
     * Supports both percent-encoded values and raw DNR regexSubstitution output
     * where the target URL itself may contain `?` and `&`.
     */
    function extractRedirectUrl(search) {
        if (typeof search !== 'string' || !search) return null;
        const raw = search.startsWith('?') ? search.slice(1) : search;
        if (!raw) return null;

        const marker = /(?:^|&)redirectUrl=/;
        const m = marker.exec(raw);
        if (!m) return null;

        const tail = raw.slice(m.index + m[0].length);
        if (!tail) return null;

        // If the value is already a raw URL (e.g. from DNR regexSubstitution \1),
        // it starts with http:// or https:// and may legitimately contain `&` query params.
        if (/^https?:\/\//i.test(tail)) {
            return sanitizeHttpUrl(tail);
        }

        // Otherwise treat it as a standard percent-encoded query parameter up to `&`.
        const amp = tail.indexOf('&');
        const encoded = amp === -1 ? tail : tail.slice(0, amp);
        try {
            const decoded = decodeURIComponent(encoded);
            return sanitizeHttpUrl(decoded);
        } catch (_) {
            return null;
        }
    }

    scope.LctPdfNavigation = {
        parsePageJump,
        resolveOutline,
        flattenOutline,
        findActiveOutlineIndex,
        computeThumbnailSize,
        extractRedirectUrl
    };
})(typeof window !== 'undefined' ? window : globalThis);
