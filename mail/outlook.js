/**
 * Outlook on the web body finder for the mail banner.
 *
 * Outlook identifies its reading pane with data-testid hooks, which are far
 * more stable than Gmail's classes; the generic fallbacks cover builds where
 * the testids are absent. Like the Gmail finder, candidates must look like a
 * readable message body before they are accepted.
 */
(function (root) {
    'use strict';
    if (root.LctMailOutlook) return;

    const BODY_SELECTORS = [
        '[data-testid="message-body"]',
        '[data-app-section="MessageViewBody"]',
        'div[role="document"] div[dir="auto"]'
    ];

    function looksLikeBody(el) {
        if (!el || !el.isConnected) return false;
        const text = (el.innerText || el.textContent || '').trim();
        if (text.length < 40) return false;
        if (el.isContentEditable) return false;
        if (el.closest('[contenteditable="true"]')) return false;
        return true;
    }

    function findBodies(doc = document) {
        const seen = new Set();
        const bodies = [];
        for (const selector of BODY_SELECTORS) {
            for (const el of doc.querySelectorAll(selector)) {
                if (seen.has(el)) continue;
                seen.add(el);
                if (!looksLikeBody(el)) continue;
                const style = doc.defaultView
                    ? doc.defaultView.getComputedStyle(el)
                    : null;
                if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
                bodies.push(el);
            }
            if (bodies.length) break;
        }
        return bodies;
    }

    root.LctMailOutlook = { findBodies };
})(typeof window !== 'undefined' ? window : globalThis);
