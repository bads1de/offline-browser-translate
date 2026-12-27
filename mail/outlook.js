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
    const Finder = root.LctMailBodyFinder;

    const BODY_SELECTORS = [
        '[data-testid="message-body"]',
        '[data-app-section="MessageViewBody"]',
        'div[role="document"] div[dir="auto"]'
    ];

    function looksLikeBody(el) {
        return Finder.looksReadable(el);
    }

    function findBodies(doc = document) {
        return Finder.findBodiesBySelectors(doc, BODY_SELECTORS, { accept: looksLikeBody });
    }

    root.LctMailOutlook = { findBodies };
})(typeof window !== 'undefined' ? window : globalThis);
