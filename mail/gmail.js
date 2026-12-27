/**
 * Gmail body finder for the mail banner.
 *
 * Gmail's DOM is obfuscated-class soup that changes without notice, so the
 * selectors live here in one thin layer: when they rot, only this file needs
 * surgery. Candidates are tried from most to least stable; a body must also
 * look like readable mail text (see `looksLikeBody`) before it is accepted,
 * which keeps list previews and compose drafts out of the banner's reach.
 */
(function (root) {
    'use strict';
    if (root.LctMailGmail) return;
    const Finder = root.LctMailBodyFinder;

    // Expanded-message bodies, most stable first. `div.a3s` is the classic
    // message-body container; the attribute/role fallbacks stay scoped to an
    // opened message container so inbox list rows in `[role="main"]` never match.
    const BODY_SELECTORS = [
        'div.a3s',
        '[data-message-id] div[dir="auto"]',
        'div[role="listitem"] div[dir="auto"]',
        '[role="main"] [data-message-body]'
    ];

    // Mail list rows/grids live inside `[role="main"]` too; never attach a
    // banner to a list preview row even if a fallback selector matches inside it.
    const LIST_CONTAINER_SELECTOR = '[role="row"], [role="grid"], [role="gridcell"], tr.zA';

    function looksLikeBody(el) {
        if (!Finder.looksReadable(el)) return false;
        return !el.closest(LIST_CONTAINER_SELECTOR);
    }

    // All currently expanded message bodies, in document order. Collapsed
    // thread messages keep their bodies mounted but hidden — those must not
    // get banners (the banner would sit inside an invisible subtree).
    function findBodies(doc = document) {
        return Finder.findBodiesBySelectors(doc, BODY_SELECTORS, {
            accept: looksLikeBody,
            excludeNested: true
        });
    }

    root.LctMailGmail = { findBodies };
})(typeof window !== 'undefined' ? window : globalThis);
