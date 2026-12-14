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

    // Expanded-message bodies, most stable first. `div.a3s` is the classic
    // message-body container; the role-based fallbacks survive class renames.
    const BODY_SELECTORS = [
        'div.a3s',
        '[role="main"] div[dir="auto"]',
        'div[role="listitem"] div[dir="auto"]',
        '[role="main"] [data-message-body]',
        'div[role="main"] div'
    ];

    function looksLikeBody(el) {
        if (!el || !el.isConnected) return false;
        // Skip our own banner if the caller already inserted it above the body.
        const text = (el.innerText || el.textContent || '').trim();
        if (text.length < 40) return false;
        // Compose drafts also live in div[dir="auto"]; the editor is
        // contenteditable, opened messages are not.
        if (el.isContentEditable) return false;
        if (el.closest('[contenteditable="true"]')) return false;
        return true;
    }

    function hasParagraphLikeText(el) {
        const hasBlockChild = [...el.children].some((child) => {
            const tag = child.tagName;
            return tag === 'P' || tag === 'DIV' || tag === 'BLOCKQUOTE';
        });
        return hasBlockChild || (el.innerText || '').includes('\n');
    }

    // All currently expanded message bodies, in document order. Collapsed
    // thread messages keep their bodies mounted but hidden — those must not
    // get banners (the banner would sit inside an invisible subtree).
    function findBodies(doc = document) {
        const seen = new Set();
        const bodies = [];
        for (let idx = 0; idx < BODY_SELECTORS.length; idx++) {
            const selector = BODY_SELECTORS[idx];
            const isGenericFallback = selector === 'div[role="main"] div';
            for (const el of doc.querySelectorAll(selector)) {
                if (seen.has(el)) continue;
                seen.add(el);
                if (!looksLikeBody(el)) continue;
                if (isGenericFallback && !hasParagraphLikeText(el)) continue;
                const style = doc.defaultView
                    ? doc.defaultView.getComputedStyle(el)
                    : null;
                if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
                if (isGenericFallback && style && style.position === 'fixed') continue;
                bodies.push(el);
            }
            if (bodies.length) break;
        }
        return bodies;
    }

    root.LctMailGmail = { findBodies };
})(typeof window !== 'undefined' ? window : globalThis);
