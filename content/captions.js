// Fragment of the Local LLM Translator content script.
//
// Glue between the content script and captions/ (bridge, toast, mode).
//
// Loaded in order by CONTENT_SCRIPTS (background/content-injection.js, popup)
// together with the other content/*.js fragments. They deliberately share one
// global scope, exactly like the single content.js they were split out of: a
// top-level declaration here is visible to every later fragment.

// ============================================================================
// YouTube captions: the feature itself lives in captions/ (parser, fetcher,
// session). This is the only glue it needs from the page script.
// ============================================================================

window.LctCaptionDebugEnabled = false;
window.LctBridge = {
    send: (message) => browserAPI.runtime.sendMessage(message),
    toast: (text) => showToast(text)
};

function captionSession() {
    return window.LctCaptionSession;
}

// Keeps the session's display mode in step with the saved setting.
function applyCaptionMode(mode) {
    const next = mode === 'bilingual' ? 'bilingual' : 'replace';
    if (window.LctCaptionSession) window.LctCaptionSession.setMode(next);
    return next;
}

// Applies saved or live-updated subtitle style (size, opacity, drag offset).
function applyCaptionStyle(input) {
    if (!input || typeof input !== 'object') return null;
    const style = {};
    if (input.youtubeCaptionFontScale !== undefined) style.fontScale = input.youtubeCaptionFontScale;
    else if (input.fontScale !== undefined) style.fontScale = input.fontScale;
    if (input.youtubeCaptionBgOpacity !== undefined) style.bgOpacity = input.youtubeCaptionBgOpacity;
    else if (input.bgOpacity !== undefined) style.bgOpacity = input.bgOpacity;
    if (input.youtubeCaptionOffsetX !== undefined) style.offsetX = input.youtubeCaptionOffsetX;
    else if (input.offsetX !== undefined) style.offsetX = input.offsetX;
    if (input.youtubeCaptionOffsetY !== undefined) style.offsetY = input.youtubeCaptionOffsetY;
    else if (input.offsetY !== undefined) style.offsetY = input.offsetY;
    if (window.LctCaptionSession && typeof window.LctCaptionSession.setStyle === 'function') {
        return window.LctCaptionSession.setStyle(style);
    }
    return style;
}

function resetCaptionPosition() {
    if (window.LctCaptionSession && typeof window.LctCaptionSession.resetPosition === 'function') {
        return window.LctCaptionSession.resetPosition({ persist: false, notify: false });
    }
    return { offsetX: 0, offsetY: 0 };
}

function applyCaptionPrefetch(seconds) {
    if (window.LctCaptionSession && typeof window.LctCaptionSession.setPrefetchSeconds === 'function') {
        return window.LctCaptionSession.setPrefetchSeconds(seconds);
    }
    return seconds;
}

function applyCaptionAutoEnable(enabled, targetLanguage) {
    if (window.LctCaptionSession && typeof window.LctCaptionSession.setAutoEnable === 'function') {
        return window.LctCaptionSession.setAutoEnable(!!enabled, targetLanguage);
    }
    return !!enabled;
}

function rebuildCaptionSessionForLanguage(language) {
    if (window.LctCaptionSession) window.LctCaptionSession.rebuildForLanguage(language);
}

