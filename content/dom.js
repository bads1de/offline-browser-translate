// Fragment of the Local LLM Translator content script.
//
// Text-node registry, extraction, sentence splitting and replacement/restore,
// plus the translation state those paths maintain.
//
// Loaded in order by CONTENT_SCRIPTS (background/content-injection.js, popup)
// together with the other content/*.js fragments. They deliberately share one
// global scope, exactly like the single content.js they were split out of: a
// top-level declaration here is visible to every later fragment.


// Track text nodes and their segments
const textNodeMap = new Map(); // Maps nodeId -> { node, originalText, segments: [...] }
const segmentToNodeIdMap = new Map(); // Maps segmentId -> nodeId
const translatedNodeSet = new Set(); // Track which nodes have been translated
const translatedBlockSet = new Set(); // Track which block elements have been translated in bilingual mode
const activeBatchRequestIds = new Set(); // In-flight background TRANSLATE requestIds for cancellation
let pageTranslationGeneration = 0; // Bumped on cancel/restore so late batch responses are ignored
let translationInProgress = false;
let translationCancelled = false;  // Flag to cancel ongoing translation
let nextNodeId = 0;
let nextSegmentId = 0;
let currentTargetLanguage = 'en';
let currentSourceLanguage = 'auto';
let maxConcurrentRequests = 4; // Default parallel requests (1-32, tunable in Settings > Performance)
let autoTranslateEnabled = false;
let showGlow = false; // Setting for glow effect (disabled by default)
let pageTranslationMode = 'replace'; // 'replace' | 'bilingual'
let mutationObserver = null;
let pendingNewNodes = [];
let autoTranslateDebounceTimer = null;

// Translation state for toggle functionality
let hasTranslationCache = false; // True if we have cached translations
let isShowingTranslations = false; // True if currently showing translations

// Queue of pending text items to translate (with dynamic priority)
let pendingTranslationQueue = [];
let scrollDebounceTimer = null;

// Streaming state shared with the PARTIAL_TRANSLATION message handler: the
// current run's start timestamp (for perf marks) and how many items have
// already landed on the page via partial messages.
let perfRunStartTs = 0;
let streamedAppliedCount = 0;

// Elements to skip during full-page translation
const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED',
    'SVG', 'CANVAS', 'VIDEO', 'AUDIO', 'CODE', 'PRE', 'KBD',
    'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);

// Elements that must still be skipped even for explicit user selections
const SELECTION_SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED',
    'SVG', 'CANVAS', 'VIDEO', 'AUDIO',
    'INPUT', 'TEXTAREA', 'SELECT']);

// Minimum text length to consider for translation
const MIN_TEXT_LENGTH = 2;

/**
 * Check if an element should be skipped
 */
function shouldSkipElement(element, { forSelection = false } = {}) {
    if (!element || !element.tagName) return true;
    if (element.isContentEditable) return true;

    const skipSet = forSelection ? SELECTION_SKIP_TAGS : SKIP_TAGS;

    // Check element and ancestors for skip tags, translate="no", or our extension elements
    let curr = element;
    while (curr) {
        if (curr.tagName && skipSet.has(curr.tagName)) {
            return true;
        }
        if (!forSelection && curr.getAttribute && curr.getAttribute('translate') === 'no') {
            return true;
        }
        if (curr.id === 'llm-translator-status'
            || curr.id === 'llm-translator-float-btn'
            || curr.id === 'llm-translator-selection-popup') {
            return true;
        }
        curr = curr.parentElement || (curr.getRootNode && curr.getRootNode().host) || null;
    }

    return false;
}

/**
 * Check if text is worth translating
 */
function isTranslatableText(text) {
    if (!text) return false;
    // Trim and check minimum length
    const trimmed = text.trim();
    if (trimmed.length < MIN_TEXT_LENGTH) return false;
    // Skip if it's only whitespace, numbers, or punctuation
    // Use Unicode-aware check - look for any letter character
    const hasLetters = /\p{L}/u.test(trimmed);
    return hasLetters;
}

/**
 * Split text into sentence-level segments while preserving all whitespace and punctuation
 */
function splitIntoSentences(text) {
    if (!text) return [];
    const segments = [];
    let current = '';

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        current += ch;

        if ('。？！'.includes(ch)) {
            segments.push(current);
            current = '';
            continue;
        }

        if (!'.!?'.includes(ch)) continue;

        const prev = text[i - 1] || '';
        const next = text[i + 1] || '';
        if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) {
            continue;
        }

        while (i + 1 < text.length && '.!?'.includes(text[i + 1])) {
            current += text[++i];
        }

        if (i + 1 >= text.length || /\s/.test(text[i + 1])) {
            while (i + 1 < text.length && /\s/.test(text[i + 1])) {
                current += text[++i];
            }
            segments.push(current);
            current = '';
        }
    }

    if (current) segments.push(current);
    return segments.length > 0 ? segments : [text];
}

/**
 * Check if a text node has already been processed
 */
function isNodeProcessed(node) {
    return translatedNodeSet.has(node);
}

/**
 * Calculate priority score for a text node (higher = more important, translate first)
 * Factors: viewport visibility, semantic context (main vs sidebar), parent tag type.
 */
const TAG_PRIORITY = {
    P: 80, H1: 70, H2: 60, H3: 50, H4: 40, H5: 40, H6: 40,
    LI: 30, BLOCKQUOTE: 25, FIGCAPTION: 25, TD: 20, TH: 20,
    SPAN: 5, DIV: 5, A: -10, LABEL: -30, BUTTON: -50
};

function calculatePriority(node) {
    const parent = node && node.nodeType === 1 ? node : (node && node.parentElement);
    if (!parent) return 0;

    let priority = 0;
    const rect = parent.getBoundingClientRect();

    // Viewport visibility (dominant factor)
    if (rect.top < window.innerHeight && rect.bottom > 0 &&
        rect.left < window.innerWidth && rect.right > 0) {
        priority += 1000;
    }

    // Semantic context via closest() — main content vs sidebar/nav
    if (parent.closest('main, article, [role="main"], [role="article"]')) {
        priority += 500;
    } else if (parent.closest('nav, aside, footer, header, [role="navigation"], [role="complementary"]')) {
        priority -= 300;
    }

    // Tag type
    priority += TAG_PRIORITY[parent.tagName] || 0;

    return Math.max(0, priority);
}

/**
 * Split text into segments and assign IDs to translatable pieces.
 */
function buildTranslatedSegments(text, nodeId, priority) {
    const segments = [];
    const textItems = [];
    const rawSegments = text.length > 200
        ? splitIntoSentences(text) : [text];

    for (const rawSeg of rawSegments) {
        if (isTranslatableText(rawSeg)) {
            const segmentId = nextSegmentId++;
            segmentToNodeIdMap.set(segmentId, nodeId);
            segments.push({
                id: segmentId, originalText: rawSeg,
                translatedText: null, processedTranslatedText: null, translated: false
            });
            textItems.push({ id: segmentId, text: rawSeg.trim(), priority });
        } else {
            segments.push({
                id: null, originalText: rawSeg,
                translatedText: null, processedTranslatedText: null, translated: false
            });
        }
    }

    return { segments, textItems };
}

/**
 * Register a text node: split into segments, add to maps, return text items for translation.
 */
function registerTextNode(node) {
    const nodeId = nextNodeId++;
    const priority = calculatePriority(node);
    const originalText = node.textContent;
    const { segments, textItems } = buildTranslatedSegments(originalText, nodeId, priority);

    textNodeMap.set(nodeId, { node, originalText, segments });
    translatedNodeSet.add(node);
    return textItems;
}

const BILINGUAL_BLOCK_TAGS = new Set([
    'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'LI', 'BLOCKQUOTE', 'TD', 'TH', 'DD', 'DT', 'FIGCAPTION', 'SUMMARY'
]);
const BILINGUAL_FALLBACK_TAGS = new Set(['DIV', 'ARTICLE', 'SECTION']);
const BILINGUAL_MAX_CHARS = 4000;

const BILINGUAL_VALID_STYLES = new Set(['accent', 'subtle', 'contrast']);
let currentBilingualStyle = 'accent';

function applyBilingualStyle(style) {
    const normalized = BILINGUAL_VALID_STYLES.has(style) ? style : 'accent';
    currentBilingualStyle = normalized;
    if (typeof document !== 'undefined' && document.documentElement
        && typeof document.documentElement.setAttribute === 'function') {
        document.documentElement.setAttribute('data-lct-bilingual-style', normalized);
    }
    return normalized;
}

function ensureBilingualStyle() {
    if (typeof document.getElementById !== 'function' || document.getElementById('lct-bilingual-style')) return;
    const style = document.createElement('style');
    style.id = 'lct-bilingual-style';
    style.textContent = `
.lct-bilingual-translation {
    display: block;
    margin-top: 0.35em;
    padding: 0.25em 0.6em;
    border-left: 3px solid #D64560;
    background: rgba(214, 69, 96, 0.06);
    border-radius: 0 4px 4px 0;
    font-size: 0.94em;
    line-height: 1.55;
    font-weight: 400;
    color: inherit;
    white-space: pre-wrap;
}
html[data-lct-bilingual-style="subtle"] .lct-bilingual-translation {
    background: transparent;
    border-left: 2px solid rgba(214, 69, 96, 0.45);
    padding: 0.15em 0.55em;
    font-size: 0.92em;
    opacity: 0.9;
}
html[data-lct-bilingual-style="contrast"] .lct-bilingual-translation {
    margin-top: 0.45em;
    padding: 0.4em 0.75em;
    border-left: 4px solid #D64560;
    background: rgba(214, 69, 96, 0.13);
    border-radius: 0 6px 6px 0;
    font-size: 1em;
    line-height: 1.6;
    font-weight: 500;
}
`;
    (document.head || document.documentElement).appendChild(style);
}

function removeBilingualTranslations() {
    if (typeof document.querySelectorAll !== 'function') return;
    for (const el of document.querySelectorAll('.lct-bilingual-translation')) {
        if (typeof el.remove === 'function') el.remove();
    }
}

function extractBlockText(block) {
    if (!block) return '';
    let out = '';
    const walk = (node) => {
        if (!node) return;
        if (node.nodeType === 3) {
            out += node.textContent || '';
            return;
        }
        if (node.nodeType !== 1) return;
        if (SKIP_TAGS.has(node.tagName)) return;
        if (node.classList && (node.classList.contains('lct-bilingual-translation') || node.classList.contains('lct-hover-translation'))) return;
        if (node.getAttribute && node.getAttribute('translate') === 'no') return;
        for (const child of (node.childNodes || [])) walk(child);
    };
    walk(block);
    return out.replace(/\s+/g, ' ').trim();
}

function hasNestedBilingualBlock(el) {
    if (!el || !el.childNodes) return false;
    for (const child of el.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child.classList && (child.classList.contains('lct-bilingual-translation') || child.classList.contains('lct-hover-translation'))) continue;
        if (BILINGUAL_BLOCK_TAGS.has(child.tagName) || BILINGUAL_FALLBACK_TAGS.has(child.tagName)) {
            if (isTranslatableText(extractBlockText(child))) return true;
        }
        if (hasNestedBilingualBlock(child)) return true;
    }
    return false;
}

function registerBilingualBlock(block, text) {
    const nodeId = nextNodeId++;
    const priority = calculatePriority(block);
    const { segments, textItems } = buildTranslatedSegments(text, nodeId, priority);
    textNodeMap.set(nodeId, {
        mode: 'bilingual',
        block,
        node: block,
        originalText: text,
        translationEl: null,
        segments
    });
    translatedBlockSet.add(block);
    return textItems;
}

function extractBilingualBlocks(root = document.body, onlyNew = false) {
    const textItems = [];
    if (!root) return textItems;

    const visit = (el) => {
        if (!el || el.nodeType !== 1) return;
        if (shouldSkipElement(el)) return;
        if (el.classList && (el.classList.contains('lct-bilingual-translation') || el.classList.contains('lct-hover-translation'))) return;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return;
        if (onlyNew && translatedBlockSet.has(el)) return;

        const isSemantic = BILINGUAL_BLOCK_TAGS.has(el.tagName);
        const isFallback = !isSemantic && BILINGUAL_FALLBACK_TAGS.has(el.tagName) && !hasNestedBilingualBlock(el);

        if (isSemantic || isFallback) {
            // For semantic containers like <li> or <blockquote> that wrap nested <p> blocks,
            // descend into the inner blocks rather than duplicating the whole container.
            if (isSemantic && hasNestedBilingualBlock(el)) {
                for (const child of (el.childNodes || [])) visit(child);
                return;
            }
            const text = extractBlockText(el);
            if (text.length <= BILINGUAL_MAX_CHARS && isTranslatableText(text)) {
                textItems.push(...registerBilingualBlock(el, text));
            }
            return;
        }

        for (const child of (el.childNodes || [])) visit(child);
    };

    visit(root);
    textItems.sort((a, b) => b.priority - a.priority);
    return textItems;
}

/**
 * Extract visible text nodes from the page (or from a specific root)
 */
function extractTextNodes(root = document.body, onlyNew = false) {
    if (!onlyNew) {
        if (isShowingTranslations && textNodeMap.size > 0) {
            restoreOriginalText();
        }
        removeBilingualTranslations();
        textNodeMap.clear();
        segmentToNodeIdMap.clear();
        translatedNodeSet.clear();
        translatedBlockSet.clear();
        nextNodeId = 0;
        nextSegmentId = 0;
    }

    if (pageTranslationMode === 'bilingual') {
        return extractBilingualBlocks(root, onlyNew);
    }

    const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT,
        {
            acceptNode: (node) => {
                // Skip if already processed
                if (onlyNew && isNodeProcessed(node)) {
                    return NodeFilter.FILTER_REJECT;
                }
                const parent = node.parentElement;
                if (!parent || shouldSkipElement(parent)) {
                    return NodeFilter.FILTER_REJECT;
                }
                if (!isTranslatableText(node.textContent)) {
                    return NodeFilter.FILTER_REJECT;
                }
                const style = window.getComputedStyle(parent);
                if (style.display === 'none' || style.visibility === 'hidden') {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        }
    );

    const textItems = [];
    let node;
    while (node = walker.nextNode()) {
        textItems.push(...registerTextNode(node));
    }

    // Sort by priority (highest first) - visible headings get translated first
    textItems.sort((a, b) => b.priority - a.priority);

    return textItems;
}

/**
 * Extract text nodes from newly added elements
 */
function extractNewTextNodes(addedNodes) {
    const textItems = [];

    for (const node of addedNodes) {
        if (pageTranslationMode === 'bilingual') {
            if (node.nodeType === Node.ELEMENT_NODE) {
                if (node.classList && (node.classList.contains('lct-bilingual-translation') || node.classList.contains('lct-hover-translation'))) {
                    continue;
                }
                textItems.push(...extractBilingualBlocks(node, true));
            }
            continue;
        }
        if (node.nodeType === Node.TEXT_NODE) {
            if (!isNodeProcessed(node) && isTranslatableText(node.textContent)) {
                const parent = node.parentElement;
                if (parent && !shouldSkipElement(parent)) {
                    textItems.push(...registerTextNode(node));
                }
            }
        } else if (node.nodeType === Node.ELEMENT_NODE) {
            // Extract text nodes from the added element (already sorted)
            const items = extractTextNodes(node, true);
            textItems.push(...items);
        }
    }

    // Sort by priority (highest first)
    textItems.sort((a, b) => b.priority - a.priority);

    return textItems;
}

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

// Opens a runtime.connect port that keeps the background service worker alive
// during long translation requests (Firefox MV3 terminates idle service workers).
function startKeepAlive() {
    let port = null;
    let interval = null;
    try {
        port = browserAPI.runtime.connect({ name: 'keepalive' });
        port.onDisconnect.addListener(() => {
            port = null;
            if (interval) { clearInterval(interval); interval = null; }
        });
        interval = setInterval(() => {
            if (port) {
                try { port.postMessage({ type: 'ping' }); }
                catch (e) { clearInterval(interval); interval = null; }
            }
        }, 20000);
    } catch (e) {
        console.warn('[Translator] Could not open keep-alive port:', e.message);
    }
    return function stopKeepAlive() {
        if (interval) clearInterval(interval);
        if (port) { try { port.disconnect(); } catch (e) {} }
    };
}

/**
 * Replace text node content with translation
 */
function replaceTextNode(segmentId, translatedText) {
    const nodeId = segmentToNodeIdMap.get(segmentId);
    if (nodeId === undefined) {
        console.warn(`[Translator] Segment ID ${segmentId} not found in lookup map`);
        return false;
    }

    const entry = textNodeMap.get(nodeId);
    if (!entry) {
        console.warn(`[Translator] Node ID ${nodeId} not found in map`);
        return false;
    }

    const { node, originalText, segments } = entry;
    const segment = segments.find(s => s.id === segmentId);
    if (!segment) {
        console.warn(`[Translator] Segment ${segmentId} not found in node ${nodeId}`);
        return false;
    }

    try {
        const segOriginalText = segment.originalText;
        const leadingSpace = segOriginalText.match(/^\s*/)[0];
        const trailingSpace = segOriginalText.match(/\s*$/)[0];

        // Trim LLM's response to get pure text content first, so we don't end up with doubled spaces
        const trimmedTranslation = (translatedText || '').trim();

        // For spaceless languages (Japanese, Chinese, etc.), add spacing when translating
        // to spaced languages if there was no original spacing
        let effectiveTrailingSpace = trailingSpace;
        if (!effectiveTrailingSpace && trimmedTranslation) {
            // Check if original text looks like a spaceless language (contains CJK characters)
            const hasCJK = /[\u3000-\u9fff\uff00-\uffef]/.test(segOriginalText);
            if (hasCJK) {
                // Always add trailing space for CJK source
                effectiveTrailingSpace = ' ';
            }
        }

        const processedText = leadingSpace + trimmedTranslation + effectiveTrailingSpace;
        segment.translatedText = translatedText;
        segment.processedTranslatedText = processedText;
        segment.translated = true;

        if (entry.mode === 'bilingual' && entry.block) {
            ensureBilingualStyle();
            const bilingualText = segments
                .filter(s => s.translated && s.processedTranslatedText !== null)
                .map(s => s.processedTranslatedText)
                .join('')
                .trim();
            if (!entry.translationEl) {
                const box = document.createElement('span');
                box.className = 'lct-bilingual-translation';
                box.setAttribute('translate', 'no');
                entry.translationEl = box;
                entry.block.appendChild(box);
            } else if (!entry.translationEl.parentNode) {
                entry.block.appendChild(entry.translationEl);
            }
            entry.translationEl.textContent = bilingualText;
            if (showGlow && entry.translationEl.style) {
                entry.translationEl.style.textShadow = '0 0 8px #C93A52, 0 0 2px #C93A52';
            }
            if (entry.translationEl.dataset) entry.translationEl.dataset.translated = 'true';
            translatedBlockSet.add(entry.block);
            debugLog(`[Translator] Bilingual segment ${segmentId} in block ${nodeId}: "${segOriginalText}" -> "${processedText}"`);
            return true;
        }

        // Reconstruct full node text
        const joinedText = segments.map(s => s.translated && s.processedTranslatedText !== null ? s.processedTranslatedText : s.originalText).join('');
        node.textContent = joinedText;

        // Add blue glow effect to parent element (if enabled)
        const parent = node.parentElement;
        if (parent) {
            if (showGlow) {
                parent.style.textShadow = '0 0 8px #C93A52, 0 0 2px #C93A52';
            }
            parent.dataset.translated = 'true';
        }

        translatedNodeSet.add(node);
        debugLog(`[Translator] Replaced segment ${segmentId} in node ${nodeId}: "${segOriginalText}" -> "${processedText}"`);
        return true;
    } catch (e) {
        console.error(`[Translator] Failed to replace segment ${segmentId} in node ${nodeId}:`, e);
        return false;
    }
}

/**
 * Restore original text for all translated nodes
 */
function restoreOriginalText() {
    pageTranslationGeneration++;
    if (translationInProgress && typeof stopCurrentTranslation === 'function') {
        stopCurrentTranslation({ silent: true });
    }
    for (const [nodeId, entry] of textNodeMap) {
        let hasAnyTranslated = entry.segments.some(s => s.translated);
        if (hasAnyTranslated) {
            try {
                if (entry.mode === 'bilingual') {
                    if (entry.translationEl && typeof entry.translationEl.remove === 'function') {
                        entry.translationEl.remove();
                    }
                    translatedBlockSet.delete(entry.block);
                } else {
                    entry.node.textContent = entry.originalText;
                    const parent = entry.node.parentElement;
                    if (parent) {
                        if (parent.style) parent.style.textShadow = '';
                        if (parent.dataset) delete parent.dataset.translated;
                    }
                    translatedNodeSet.delete(entry.node);
                }
            } catch (e) {
                // Node may have been removed
            }
        }
    }
    isShowingTranslations = false;
    if (typeof removeAllHoverTranslations === 'function') {
        removeAllHoverTranslations();
    }
    // Stop auto-translate when restoring
    stopAutoTranslate();
}

/**
 * Restore cached translations (toggle back to translated view)
 */
function restoreCachedTranslations() {
    if (!hasTranslationCache) return false;

    let restoredCount = 0;
    for (const [nodeId, entry] of textNodeMap) {
        let hasAnyTranslated = entry.segments.some(s => s.translated && s.processedTranslatedText !== null);
        if (hasAnyTranslated) {
            try {
                if (entry.mode === 'bilingual' && entry.block) {
                    ensureBilingualStyle();
                    const bilingualText = entry.segments
                        .filter(s => s.translated && s.processedTranslatedText !== null)
                        .map(s => s.processedTranslatedText)
                        .join('')
                        .trim();
                    if (!entry.translationEl) {
                        const box = document.createElement('span');
                        box.className = 'lct-bilingual-translation';
                        box.setAttribute('translate', 'no');
                        entry.translationEl = box;
                    }
                    entry.translationEl.textContent = bilingualText;
                    if (!entry.translationEl.parentNode) entry.block.appendChild(entry.translationEl);
                    translatedBlockSet.add(entry.block);
                    restoredCount++;
                } else {
                    const joinedText = entry.segments.map(s => s.translated && s.processedTranslatedText !== null ? s.processedTranslatedText : s.originalText).join('');
                    entry.node.textContent = joinedText;
                    const parent = entry.node.parentElement;
                    if (parent) {
                        if (showGlow && parent.style) {
                            parent.style.textShadow = '0 0 8px #C93A52, 0 0 2px #C93A52';
                        }
                        if (parent.dataset) parent.dataset.translated = 'true';
                    }
                    translatedNodeSet.add(entry.node);
                    restoredCount++;
                }
            } catch (e) {
                // Node may have been removed
            }
        }
    }
    isShowingTranslations = true;
    return restoredCount > 0;
}
