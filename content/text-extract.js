// Fragment of the Local LLM Translator content script.
//
// Shared normalized text extraction for block/hover scanning: walks descendant
// text nodes while skipping the caller's excluded tags, extension translation
// nodes and translate="no" subtrees, then collapses whitespace. Loaded before
// dom.js and hover.js so both delegate their tag-specific wrappers here.

function extractNormalizedBlockText(block, skipTags) {
    if (!block) return '';
    let out = '';
    const walk = (node) => {
        if (!node) return;
        if (node.nodeType === 3) {
            const value = node.nodeValue != null ? node.nodeValue : (node.textContent || '');
            out += value;
            return;
        }
        if (node.nodeType !== 1) return;
        if (skipTags && skipTags.has(node.tagName)) return;
        if (node.classList && (node.classList.contains('lct-bilingual-translation') || node.classList.contains('lct-hover-translation'))) return;
        if (node.getAttribute && node.getAttribute('translate') === 'no') return;
        for (const child of node.childNodes || []) walk(child);
    };
    walk(block);
    return out.replace(/\s+/g, ' ').trim();
}
