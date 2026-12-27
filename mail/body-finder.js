/**
 * Shared body-finder scaffold for the Gmail / Outlook mail banners.
 *
 * Site finders supply their selector list and site-specific acceptance rules;
 * candidate scanning, readability checks, visibility filtering, and optional
 * nested-body deduplication live here.
 */
(function (root) {
    'use strict';
    if (root.LctMailBodyFinder) return;

    function looksReadable(el) {
        if (!el || !el.isConnected) return false;
        const text = (el.innerText || el.textContent || '').trim();
        if (text.length < 40) return false;
        if (el.isContentEditable) return false;
        if (el.closest('[contenteditable="true"]')) return false;
        return true;
    }

    function isAncestor(ancestor, node) {
        let cur = node && (node.parentElement || node.parentNode);
        while (cur) {
            if (cur === ancestor) return true;
            cur = cur.parentElement || cur.parentNode;
        }
        return false;
    }

    function findBodiesBySelectors(doc, selectors, {
        accept = looksReadable,
        excludeNested = false
    } = {}) {
        const seen = new Set();
        const bodies = [];
        for (const selector of selectors) {
            for (const el of doc.querySelectorAll(selector)) {
                if (seen.has(el)) continue;
                seen.add(el);
                if (!accept(el)) continue;
                const style = doc.defaultView ? doc.defaultView.getComputedStyle(el) : null;
                if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
                if (excludeNested && bodies.some(parent => isAncestor(parent, el))) continue;
                bodies.push(el);
            }
            if (bodies.length) break;
        }
        return bodies;
    }

    root.LctMailBodyFinder = { looksReadable, isAncestor, findBodiesBySelectors };
})(typeof window !== 'undefined' ? window : globalThis);
