// Fragment of the Locallate content script.
//
// Hover translation: move the pointer over a paragraph and tap the configured
// modifier key (Ctrl / Alt / Shift) to toggle a bilingual translation below it.
//
// Loaded in order by CONTENT_SCRIPTS (background/content-injection.js, popup)
// together with the other content/*.js fragments. They share one global scope.

// ============================================================================
// Hover paragraph translation (only active when enabled via optional permission)
// ============================================================================

const HOVER_BLOCK_TAGS = new Set([
    'P', 'LI', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'TD', 'TH', 'DD', 'DT', 'FIGCAPTION', 'SUMMARY'
]);
const HOVER_FALLBACK_TAGS = new Set(['DIV', 'ARTICLE', 'SECTION', 'SPAN', 'A']);
const HOVER_SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'INPUT', 'TEXTAREA', 'SELECT',
    'OPTION', 'BUTTON', 'CODE', 'PRE', 'SVG', 'CANVAS', 'VIDEO', 'AUDIO'
]);
const HOVER_MAX_CHARS = 4000;
const HOVER_MIN_CHARS = 2;
const HOVER_TAP_MAX_MS = 600;

let lastHoverX = 0;
let lastHoverY = 0;
let hasHoverPoint = false;
let hoverKeyDownAt = 0;
let hoverKeyDirty = false;
let hoverRequestSeq = 0;
const hoverInflight = new Map(); // box -> { requestId, box, block }

function nextHoverRequestId() {
    hoverRequestSeq++;
    return `hover-${Date.now().toString(36)}-${hoverRequestSeq}-${Math.random().toString(36).slice(2, 8)}`;
}

function cancelHoverBox(box) {
    const entry = hoverInflight.get(box);
    if (!entry) return false;
    hoverInflight.delete(box);
    if (entry.block && entry.block.dataset) delete entry.block.dataset.lctHoverBusy;
    if (entry.box && typeof entry.box.remove === 'function') entry.box.remove();
    if (window.LctTranslateClient && typeof window.LctTranslateClient.cancel === 'function') {
        try {
            const maybe = window.LctTranslateClient.cancel(
                (message) => browserAPI.runtime.sendMessage(message),
                entry.requestId
            );
            if (maybe && typeof maybe.catch === 'function') maybe.catch(() => {});
        } catch (e) { /* best-effort cancel */ }
    }
    return true;
}

function ensureHoverStyle() {
    if (document.getElementById('lct-hover-style')) return;
    const style = document.createElement('style');
    style.id = 'lct-hover-style';
    style.textContent = `
.lct-hover-translation {
    display: block;
    margin-top: 0.35em;
    padding: 0.3em 0.65em;
    border-left: 3px solid #D64560;
    background: rgba(214, 69, 96, 0.07);
    border-radius: 0 4px 4px 0;
    font-size: 0.95em;
    line-height: 1.55;
    white-space: pre-wrap;
    color: inherit;
    font-weight: 400;
}
.lct-hover-translation.lct-hover-loading {
    opacity: 0.6;
}
html[data-lct-bilingual-style="subtle"] .lct-hover-translation {
    background: transparent;
    border-left: 2px solid rgba(214, 69, 96, 0.45);
    padding: 0.15em 0.55em;
    font-size: 0.92em;
    opacity: 0.9;
}
html[data-lct-bilingual-style="contrast"] .lct-hover-translation {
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

function isEditableElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
}

function isAbortLikeError(e) {
    return !!e && (e.name === 'AbortError' || /aborted/i.test(String(e.message || '')));
}

function isPlainEscapeKey(e) {
    return e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
}

function isInsideSkippedElement(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        if (HOVER_SKIP_TAGS.has(cur.tagName)) return true;
        if (cur.id === 'llm-translator-float-btn' || cur.id === 'lct-caption-overlay') return true;
        if (cur.getAttribute && cur.getAttribute('translate') === 'no'
            && !cur.classList?.contains('lct-hover-translation')) {
            return true;
        }
        cur = cur.parentElement;
    }
    return false;
}

function extractHoverText(block) {
    if (!block) return '';
    let out = '';
    const walk = (node) => {
        if (!node) return;
        if (node.nodeType === 3) {
            out += node.nodeValue || '';
            return;
        }
        if (node.nodeType !== 1) return;
        if (node.classList && (node.classList.contains('lct-hover-translation') || node.classList.contains('lct-bilingual-translation'))) return;
        if (node.getAttribute && node.getAttribute('translate') === 'no') return;
        if (HOVER_SKIP_TAGS.has(node.tagName)) return;
        for (const child of node.childNodes || []) walk(child);
    };
    walk(block);
    return out.replace(/\s+/g, ' ').trim();
}

function hasNestedBlockText(el) {
    if (!el || !el.children) return false;
    for (const child of el.children) {
        if (child.classList && (child.classList.contains('lct-hover-translation') || child.classList.contains('lct-bilingual-translation'))) continue;
        if (HOVER_BLOCK_TAGS.has(child.tagName) || child.tagName === 'DIV' || child.tagName === 'SECTION') {
            if (extractHoverText(child).length >= HOVER_MIN_CHARS) return true;
        }
    }
    return false;
}

function findHoverBlock(startEl) {
    if (!startEl || startEl.nodeType !== 1) return null;
    if (startEl.classList && startEl.classList.contains('lct-hover-translation')) {
        return startEl.parentElement || null;
    }
    if (isInsideSkippedElement(startEl)) return null;

    let fallback = null;
    let cur = startEl;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
        if (HOVER_SKIP_TAGS.has(cur.tagName)) return null;
        if (HOVER_BLOCK_TAGS.has(cur.tagName)) {
            const text = extractHoverText(cur);
            if (text.length >= HOVER_MIN_CHARS && text.length <= HOVER_MAX_CHARS) return cur;
            return null;
        }
        if (!fallback && HOVER_FALLBACK_TAGS.has(cur.tagName) && !hasNestedBlockText(cur)) {
            const text = extractHoverText(cur);
            if (text.length >= HOVER_MIN_CHARS && text.length <= HOVER_MAX_CHARS) {
                fallback = cur;
            }
        }
        cur = cur.parentElement;
    }
    return fallback;
}

function findExistingHoverNode(block) {
    if (!block || !block.children) return null;
    for (const child of block.children) {
        if (child.classList && child.classList.contains('lct-hover-translation')) return child;
    }
    return null;
}

function removeAllHoverTranslations() {
    let count = 0;
    for (const box of Array.from(hoverInflight.keys())) {
        if (cancelHoverBox(box)) count++;
    }
    for (const node of document.querySelectorAll('.lct-hover-translation')) {
        node.remove();
        count++;
    }
    return count;
}

async function triggerHoverTranslateAt(x, y) {
    if (typeof document.elementFromPoint !== 'function') return { ok: false, reason: 'no-hit-test' };
    const hit = document.elementFromPoint(x, y);
    if (!hit) return { ok: false, reason: 'no-element' };

    // Tapping on an already-inserted hover translation toggles it off (and cancels if in flight).
    const existingSelf = hit.closest ? hit.closest('.lct-hover-translation') : null;
    if (existingSelf) {
        const cancelled = cancelHoverBox(existingSelf);
        if (!cancelled) existingSelf.remove();
        return cancelled ? { ok: true, toggledOff: true, cancelled: true } : { ok: true, toggledOff: true };
    }

    const block = findHoverBlock(hit);
    if (!block) return { ok: false, reason: 'no-block' };

    const existing = findExistingHoverNode(block);
    if (existing) {
        const cancelled = cancelHoverBox(existing);
        if (!cancelled) existing.remove();
        return cancelled ? { ok: true, toggledOff: true, cancelled: true } : { ok: true, toggledOff: true };
    }

    if (block.dataset && block.dataset.lctHoverBusy === '1') {
        return { ok: false, reason: 'busy' };
    }

    const text = extractHoverText(block);
    if (text.length < HOVER_MIN_CHARS) return { ok: false, reason: 'too-short' };

    ensureHoverStyle();
    const box = document.createElement('span');
    box.className = 'lct-hover-translation lct-hover-loading';
    box.setAttribute('translate', 'no');
    box.textContent = '…';
    block.appendChild(box);
    if (block.dataset) block.dataset.lctHoverBusy = '1';

    const requestId = nextHoverRequestId();
    hoverInflight.set(box, { requestId, box, block });

    const srcLang = (typeof currentSourceLanguage === 'string' && currentSourceLanguage && currentSourceLanguage !== 'auto')
        ? currentSourceLanguage
        : getPageLanguage();

    try {
        const res = await window.LctTranslateClient.translate(
            (message) => browserAPI.runtime.sendMessage(message),
            [{ id: 1, text, priority: 10 }],
            { targetLanguage: currentTargetLanguage, sourceLanguage: srcLang, requestId }
        );
        const current = hoverInflight.get(box);
        if (!current || current.requestId !== requestId) {
            return { ok: false, cancelled: true };
        }
        const ok = window.LctTranslateClient.firstTranslation(res, 1, 'Translation failed');
        const translated = String(ok.text || '').trim();
        if (!translated) throw new Error('Empty translation');
        if (box.isConnected !== false) {
            box.textContent = translated;
            box.classList.remove('lct-hover-loading');
        }
        return { ok: true, text: translated };
    } catch (e) {
        const current = hoverInflight.get(box);
        const isCancelled = !current || current.requestId !== requestId || isAbortLikeError(e);
        if (isCancelled) {
            debugLog('[Hover] Translation cancelled');
            if (box.remove) box.remove();
            return { ok: false, cancelled: true };
        }
        debugLog('[Hover] Translation failed:', e && e.message);
        if (box.remove) box.remove();
        if (typeof showToast === 'function') {
            showToast(e && e.message ? e.message : 'Translation failed', 'error');
        }
        return { ok: false, error: (e && e.message) || String(e) };
    } finally {
        const current = hoverInflight.get(box);
        if (current && current.requestId === requestId) {
            hoverInflight.delete(box);
            if (block.dataset) delete block.dataset.lctHoverBusy;
        }
    }
}

function isOtherModifierPressed(e, key) {
    if (key === 'Control') return e.altKey || e.shiftKey || e.metaKey;
    if (key === 'Alt') return e.ctrlKey || e.shiftKey || e.metaKey;
    if (key === 'Shift') return e.ctrlKey || e.altKey || e.metaKey;
    return false;
}

document.addEventListener('mousemove', (e) => {
    if (!hoverTranslateEnabled) return;
    lastHoverX = e.clientX;
    lastHoverY = e.clientY;
    hasHoverPoint = true;
}, { passive: true });

document.addEventListener('keydown', (e) => {
    if (isPlainEscapeKey(e) && !isEditableElement(document.activeElement)) {
        if (hoverInflight.size > 0 || (typeof document.querySelector === 'function' && document.querySelector('.lct-hover-translation'))) {
            removeAllHoverTranslations();
        }
        return;
    }
    if (!hoverTranslateEnabled) return;
    const key = hoverTranslateKey || 'Control';
    if (e.key === key) {
        if (!e.repeat && !isOtherModifierPressed(e, key)) {
            hoverKeyDownAt = Date.now();
            hoverKeyDirty = false;
        }
    } else if (hoverKeyDownAt > 0) {
        hoverKeyDirty = true;
    }
}, true);

document.addEventListener('keyup', (e) => {
    if (!hoverTranslateEnabled) return;
    const key = hoverTranslateKey || 'Control';
    if (e.key !== key) return;
    const elapsed = Date.now() - hoverKeyDownAt;
    const shouldTrigger = hoverKeyDownAt > 0 && !hoverKeyDirty && elapsed < HOVER_TAP_MAX_MS;
    hoverKeyDownAt = 0;
    hoverKeyDirty = false;
    if (!shouldTrigger || !hasHoverPoint) return;
    if (key === 'Shift' && isEditableElement(document.activeElement)) return;
    triggerHoverTranslateAt(lastHoverX, lastHoverY);
}, true);

const markHoverDirty = () => {
    if (hoverKeyDownAt > 0) hoverKeyDirty = true;
};
document.addEventListener('mousedown', markHoverDirty, { passive: true });
document.addEventListener('wheel', markHoverDirty, { passive: true });
window.addEventListener('blur', () => {
    hoverKeyDownAt = 0;
    hoverKeyDirty = false;
});

window.LctHoverTranslate = {
    findHoverBlock,
    extractHoverText,
    triggerHoverTranslateAt,
    removeAllHoverTranslations
};
