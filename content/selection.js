// Fragment of the Local LLM Translator content script.
//
// Floating translate button shown on text selection.
//
// Loaded in order by CONTENT_SCRIPTS (background/content-injection.js, popup)
// together with the other content/*.js fragments. They deliberately share one
// global scope, exactly like the single content.js they were split out of: a
// top-level declaration here is visible to every later fragment.

// ============================================================================
// Floating translate button (only active when auto-injected via optional permission)
// ============================================================================

let floatingTranslateBtn = null;
let suppressFloatingBtn = false;
let hideFloatingBtnTimer = null;

function getLanguageName(code) {
    try {
        return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(code);
    } catch (e) {
        return code.toUpperCase();
    }
}

function updateFloatingBtnTitle() {
    if (floatingTranslateBtn) {
        floatingTranslateBtn.title = `Translate to ${getLanguageName(currentTargetLanguage)}`;
    }
}

function getFloatingTranslateBtn() {
    if (floatingTranslateBtn) return floatingTranslateBtn;

    const btn = document.createElement('div');
    btn.id = 'llm-translator-float-btn';
    btn.setAttribute('translate', 'no');
    btn.title = `Translate to ${getLanguageName(currentTargetLanguage)}`;
    btn.style.cssText = [
        'position:absolute', 'width:2em', 'height:2em', 'cursor:pointer',
        'z-index:999999', 'display:none', 'align-items:center', 'justify-content:center',
        'transition:opacity 0.1s,transform 0.1s', 'opacity:0', 'transform:scale(0.8)'    ].join(';');

    const img = document.createElement('img');
    img.src = browserAPI.runtime.getURL('icons/icon48.png');
    img.style.cssText = 'width:100%;height:100%;pointer-events:none;filter:drop-shadow(0 1px 3px rgba(0,0,0,0.35))';
    btn.appendChild(img);

    btn.addEventListener('mouseenter', () => { btn.style.opacity = '1'; });
    btn.addEventListener('mouseleave', () => { btn.style.opacity = '0.65'; });
    btn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    btn.addEventListener('mouseup', (e) => { e.stopPropagation(); });
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideFloatingBtn();
        const srcLang = (typeof currentSourceLanguage === 'string' && currentSourceLanguage && currentSourceLanguage !== 'auto')
            ? currentSourceLanguage
            : getPageLanguage();
        translateSelection(currentTargetLanguage, srcLang);
    });

    document.body.appendChild(btn);
    floatingTranslateBtn = btn;
    return btn;
}

function showFloatingBtn(selection) {
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    if (hideFloatingBtnTimer) {
        clearTimeout(hideFloatingBtnTimer);
        hideFloatingBtnTimer = null;
    }
    const range = selection.getRangeAt(selection.rangeCount - 1);
    const rects = range.getClientRects();
    const rect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const btn = getFloatingTranslateBtn();
    const btnSize = 36;
    const minLeft = window.scrollX + 8;
    const maxLeft = window.scrollX + Math.max(8, (window.innerWidth || 0) - btnSize - 8);
    const left = Math.max(minLeft, Math.min(rect.right + window.scrollX + 4, maxLeft));
    const minTop = window.scrollY + 8;
    const top = Math.max(minTop, rect.bottom + window.scrollY + 4);

    btn.style.left = left + 'px';
    btn.style.top = top + 'px';
    btn.style.display = 'flex';
    requestAnimationFrame(() => { btn.style.opacity = '0.65'; btn.style.transform = 'scale(1)'; });
}

function hideFloatingBtn() {
    if (!floatingTranslateBtn) return;
    if (hideFloatingBtnTimer) clearTimeout(hideFloatingBtnTimer);
    floatingTranslateBtn.style.opacity = '0';
    floatingTranslateBtn.style.transform = 'scale(0.8)';
    hideFloatingBtnTimer = setTimeout(() => {
        hideFloatingBtnTimer = null;
        if (floatingTranslateBtn) floatingTranslateBtn.style.display = 'none';
    }, 80);
}

const CYRILLIC_TARGET_LANGUAGES = new Set(['ru', 'uk', 'bg', 'sr', 'be', 'mk']);
const ARABIC_TARGET_LANGUAGES = new Set(['ar', 'fa', 'ur']);
const NON_LATIN_SCRIPT_PATTERNS = [
    /[\u3040-\u30ff]/, // Kana
    /[\u4e00-\u9fff]/, // Han
    /[\uac00-\ud7af]/, // Hangul
    /[\u0400-\u04ff]/, // Cyrillic
    /[\u0600-\u06ff]/, // Arabic
    /[\u0590-\u05ff]/, // Hebrew
    /[\u0e00-\u0e7f]/, // Thai
    /[\u0370-\u03ff]/  // Greek
];

function isSelectionLikelySameLanguage(selectedText, targetLang, declaredPageLang) {
    const target = String(targetLang || '').split('-')[0].toLowerCase();
    if (!declaredPageLang || !target || declaredPageLang !== target) return false;

    const text = String(selectedText || '');
    const hasLatin = /[A-Za-z]/.test(text);
    const hasKana = /[\u3040-\u30ff]/.test(text);
    const hasHan = /[\u4e00-\u9fff]/.test(text);
    const hasHangul = /[\uac00-\ud7af]/.test(text);
    const hasCyrillic = /[\u0400-\u04ff]/.test(text);
    const hasArabic = /[\u0600-\u06ff]/.test(text);
    const hasHebrew = /[\u0590-\u05ff]/.test(text);
    const hasThai = /[\u0e00-\u0e7f]/.test(text);
    const hasGreek = /[\u0370-\u03ff]/.test(text);

    if (target === 'ja') return !(!hasKana && hasLatin);
    if (target === 'zh') return !(!hasHan && hasLatin);
    if (target === 'ko') return !(!hasHangul && hasLatin);
    if (CYRILLIC_TARGET_LANGUAGES.has(target)) return !(!hasCyrillic && hasLatin);
    if (ARABIC_TARGET_LANGUAGES.has(target)) return !(!hasArabic && hasLatin);
    if (target === 'he') return !(!hasHebrew && hasLatin);
    if (target === 'th') return !(!hasThai && hasLatin);
    if (target === 'el') return !(!hasGreek && hasLatin);

    // For Latin-script targets (en, fr, de, es, ...), don't suppress when selection contains non-Latin scripts.
    if (NON_LATIN_SCRIPT_PATTERNS.some(pattern => pattern.test(text))) return false;
    return true;
}

function tryShowFloatingBtn() {
    if (!floatingButtonEnabled) return;
    const selection = window.getSelection();
    const selectedText = selection?.toString().trim() || '';
    const declaredLang = getDeclaredPageLanguage();
    const sameLanguage = isSelectionLikelySameLanguage(selectedText, currentTargetLanguage, declaredLang);
    const selectionReady = selection && !selection.isCollapsed
        && selectedText.length >= MIN_TEXT_LENGTH;
    if (selectionReady && !sameLanguage && !translationInProgress && !suppressFloatingBtn) {
        showFloatingBtn(selection);
    }
}

// mouseup/keyup: selection is final, safe to show the button.
// selectionchange: only used to hide when selection is cleared, avoiding
// the double-click problem where it briefly collapses before expanding.
document.addEventListener('mouseup', tryShowFloatingBtn);
document.addEventListener('keyup', (e) => {
    if (e.shiftKey || e.key === 'End' || e.key === 'Home') tryShowFloatingBtn();
});

document.addEventListener('selectionchange', () => {
    const selection = window.getSelection();
    const selectedText = selection?.toString().trim() || '';
    if (!selection || selection.isCollapsed || selectedText.length < MIN_TEXT_LENGTH) {
        hideFloatingBtn();
    }
});

window.addEventListener('scroll', () => {
    if (floatingTranslateBtn && floatingTranslateBtn.style.display !== 'none') hideFloatingBtn();
}, { passive: true });
