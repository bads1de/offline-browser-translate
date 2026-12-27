// Fragment of the Local LLM Translator content script.
//
// Selection DOM helpers: open shadow-root collection, selection range
// resolution, partial text-node registration, selection extraction, and
// input-field selection text. Loaded after content/dom.js (shared text-node
// registry) and before content/selection.js; shares the content script's
// global scope.

function collectOpenShadowRoots(root = document, limit = 500) {
    const roots = [];
    const start = root === document ? (document.documentElement || document.body) : root;
    if (!start) return roots;
    const queue = [start];
    while (queue.length > 0 && roots.length < limit) {
        const el = queue.shift();
        if (!el) continue;
        if (el.shadowRoot) {
            roots.push(el.shadowRoot);
            queue.push(el.shadowRoot);
        }
        const children = el.children || el.childNodes || [];
        for (const child of children) {
            if (child && child.nodeType === Node.ELEMENT_NODE) queue.push(child);
        }
    }
    return roots;
}

function getSelectionRanges(selection) {
    if (!selection) return [];
    const regular = [];
    for (let i = 0; i < selection.rangeCount; i++) {
        const r = selection.getRangeAt(i);
        if (r && !r.collapsed) regular.push(r);
    }

    if (typeof selection.getComposedRanges === 'function') {
        try {
            const shadowRoots = collectOpenShadowRoots(document);
            let composed;
            try { composed = selection.getComposedRanges({ shadowRoots }); }
            catch (_) { composed = selection.getComposedRanges(...shadowRoots); }
            if (Array.isArray(composed)) {
                const validComposed = composed.filter(r => r && !r.collapsed && r.startContainer && r.endContainer);
                const touchesShadow = validComposed.some(r =>
                    (r.startContainer.getRootNode && r.startContainer.getRootNode() !== document) ||
                    (r.endContainer.getRootNode && r.endContainer.getRootNode() !== document));
                if (touchesShadow || (regular.length === 0 && validComposed.length > 0)) {
                    return validComposed;
                }
            }
        } catch (_) {
            // Fall back to regular ranges
        }
    }

    if (regular.length > 0) return regular;

    const active = document.activeElement;
    if (active && active.shadowRoot && typeof active.shadowRoot.getSelection === 'function') {
        const srSel = active.shadowRoot.getSelection();
        if (srSel && srSel.rangeCount > 0) {
            const srRanges = [];
            for (let i = 0; i < srSel.rangeCount; i++) {
                const r = srSel.getRangeAt(i);
                if (r && !r.collapsed) srRanges.push(r);
            }
            if (srRanges.length > 0) return srRanges;
        }
    }
    return [];
}

function getNodeSelectionBounds(range, node) {
    const len = (node.textContent || '').length;
    const start = (node === range.startContainer) ? Math.max(0, Math.min(len, range.startOffset)) : 0;
    const end = (node === range.endContainer) ? Math.max(0, Math.min(len, range.endOffset)) : len;
    if (end <= start) return null;
    return { start, end };
}

function isVisibleSelectionNode(node) {
    const parent = node.parentElement;
    if (!parent || shouldSkipElement(parent, { forSelection: true })) return false;
    const style = window.getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return true;
}

function collectTextNodesInRange(range) {
    const hits = [];
    if (!range || !range.startContainer || !range.endContainer) return hits;

    if (range.startContainer.nodeType === Node.TEXT_NODE && range.startContainer === range.endContainer) {
        const node = range.startContainer;
        const bounds = getNodeSelectionBounds(range, node);
        if (bounds && isVisibleSelectionNode(node)
            && isTranslatableText(node.textContent.slice(bounds.start, bounds.end))) {
            hits.push({ node, start: bounds.start, end: bounds.end });
        }
        return hits;
    }

    const startRoot = range.startContainer.getRootNode ? range.startContainer.getRootNode() : document;
    const endRoot = range.endContainer.getRootNode ? range.endContainer.getRootNode() : document;

    if (startRoot === endRoot) {
        let root = range.commonAncestorContainer;
        if (!root) {
            root = startRoot === document ? (document.body || document.documentElement) : startRoot;
        } else if (root.nodeType === Node.TEXT_NODE) {
            root = root.parentElement;
        }
        if (!root) return hits;

        let intersectChecker = range;
        if (typeof range.intersectsNode !== 'function' && typeof document.createRange === 'function') {
            const tmp = document.createRange();
            tmp.setStart(range.startContainer, range.startOffset);
            tmp.setEnd(range.endContainer, range.endOffset);
            intersectChecker = tmp;
        }

        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => {
                if (typeof intersectChecker.intersectsNode === 'function' && !intersectChecker.intersectsNode(node)) {
                    return NodeFilter.FILTER_REJECT;
                }
                if (!isVisibleSelectionNode(node)) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        let node;
        while (node = walker.nextNode()) {
            const bounds = getNodeSelectionBounds(range, node);
            if (!bounds) continue;
            if (isTranslatableText(node.textContent.slice(bounds.start, bounds.end))) {
                hits.push({ node, start: bounds.start, end: bounds.end });
            }
        }
        return hits;
    }

    // Cross-tree (Shadow DOM) pre-order traversal
    const rootNode = document.body || document.documentElement;
    if (!rootNode) return hits;
    let started = false;
    let finished = false;
    const walkShadow = (curr) => {
        if (finished || !curr) return;
        if (curr === range.startContainer) started = true;

        if (curr.nodeType === Node.TEXT_NODE) {
            if (started) {
                const bounds = getNodeSelectionBounds(range, curr);
                if (bounds && isVisibleSelectionNode(curr)
                    && isTranslatableText(curr.textContent.slice(bounds.start, bounds.end))) {
                    hits.push({ node: curr, start: bounds.start, end: bounds.end });
                }
            }
            if (curr === range.endContainer) {
                finished = true;
                return;
            }
        }

        if (curr.shadowRoot) walkShadow(curr.shadowRoot);
        for (const child of (curr.childNodes || [])) {
            walkShadow(child);
            if (finished) return;
        }
        if (curr === range.endContainer) finished = true;
    };
    walkShadow(rootNode);
    return hits;
}

function registerPartialTextNode(node, selStart, selEnd) {
    const originalText = node.textContent;
    if (selStart === 0 && selEnd === originalText.length) {
        return registerTextNode(node);
    }

    const nodeId = nextNodeId++;
    const priority = calculatePriority(node);
    const segments = [];
    const textItems = [];

    if (selStart > 0) {
        segments.push({
            id: null, originalText: originalText.slice(0, selStart),
            translatedText: null, processedTranslatedText: null, translated: false
        });
    }

    const selectedSlice = originalText.slice(selStart, selEnd);
    const built = buildTranslatedSegments(selectedSlice, nodeId, priority);
    segments.push(...built.segments);
    textItems.push(...built.textItems);

    if (selEnd < originalText.length) {
        segments.push({
            id: null, originalText: originalText.slice(selEnd),
            translatedText: null, processedTranslatedText: null, translated: false
        });
    }

    textNodeMap.set(nodeId, { node, originalText, segments });
    translatedNodeSet.add(node);
    return textItems;
}

function selectFromExistingEntry(nodeId, entry, selStart, selEnd, priority) {
    const textItems = [];
    const newSegments = [];
    let pos = 0;

    for (const seg of entry.segments) {
        const rendered = (seg.translated && seg.processedTranslatedText !== null)
            ? seg.processedTranslatedText
            : seg.originalText;
        const segEnd = pos + rendered.length;
        const overlaps = segEnd > selStart && pos < selEnd;

        if (!overlaps) {
            newSegments.push(seg);
        } else if (seg.id !== null) {
            newSegments.push(seg);
            textItems.push({
                id: seg.id,
                text: seg.originalText.trim(),
                priority
            });
        } else {
            const ovStart = Math.max(0, selStart - pos);
            const ovEnd = Math.min(seg.originalText.length, selEnd - pos);
            const before = seg.originalText.slice(0, ovStart);
            const selected = seg.originalText.slice(ovStart, ovEnd);
            const after = seg.originalText.slice(ovEnd);

            if (before) {
                newSegments.push({
                    id: null, originalText: before,
                    translatedText: null, processedTranslatedText: null, translated: false
                });
            }
            if (selected) {
                const built = buildTranslatedSegments(selected, nodeId, priority);
                newSegments.push(...built.segments);
                textItems.push(...built.textItems);
            }
            if (after) {
                newSegments.push({
                    id: null, originalText: after,
                    translatedText: null, processedTranslatedText: null, translated: false
                });
            }
        }
        pos = segEnd;
    }

    entry.segments = newSegments;
    return textItems;
}

function extractSelectionTextNodes(selection) {
    const textItems = [];
    const seenNodes = new Set();
    const ranges = getSelectionRanges(selection);

    for (const range of ranges) {
        const hits = collectTextNodesInRange(range);
        for (const { node, start, end } of hits) {
            if (seenNodes.has(node)) continue;
            seenNodes.add(node);

            let existingNodeId = null;
            let existingEntry = null;
            for (const [nodeId, entry] of textNodeMap) {
                if (entry.node === node) {
                    existingNodeId = nodeId;
                    existingEntry = entry;
                    break;
                }
            }

            if (existingEntry !== null) {
                const priority = calculatePriority(node);
                textItems.push(...selectFromExistingEntry(existingNodeId, existingEntry, start, end, priority));
            } else {
                textItems.push(...registerPartialTextNode(node, start, end));
            }
        }
    }

    return textItems;
}

function getSelectedInputText() {
    const el = document.activeElement;
    if (!el || !el.tagName) return '';
    const tag = el.tagName.toUpperCase();
    if (tag !== 'TEXTAREA' && tag !== 'INPUT') return '';
    if (tag === 'INPUT' && String(el.type || '').toLowerCase() === 'password') return '';
    if (typeof el.selectionStart !== 'number' || typeof el.selectionEnd !== 'number') return '';
    if (el.selectionEnd <= el.selectionStart) return '';
    return String(el.value || '').slice(el.selectionStart, el.selectionEnd).trim();
}
