/**
 * Default settings for Local LLM Translator — the single source of truth.
 *
 * The background worker merges these underneath whatever is stored, and every
 * page (popup, options, translator) starts from the same object, so there is
 * exactly one answer to "what is the default for X?".
 *
 * Loaded as a classic script before the page scripts, and imported by the
 * background worker (manifest `background.scripts` / importScripts()).
 *
 * Every key here must have its default in exactly one place — this file. If a
 * page needs a default that only it uses, that is a sign the setting belongs
 * in the shared settings object, because the background worker is what
 * ultimately answers SETTINGS_GET for all callers.
 */

const DEFAULT_SETTINGS = {
    provider: 'auto', // 'auto', 'ollama', 'lmstudio'
    ollamaUrl: 'http://localhost:11434',
    lmstudioUrl: 'http://localhost:1234',
    selectedModel: '',
    targetLanguage: 'en',
    sourceLanguage: 'auto', // 'auto' = detect from page, or specific code
    pinnedLanguages: [], // picker favourites, edited on the options page
    pinnedModels: [],
    maxTokensPerBatch: 2000,
    maxItemsPerBatch: 8,
    maxConcurrentRequests: 4, // 1-32 parallel requests (LMStudio 0.4.0+ supports parallelism)
    // Per-format prompt overrides: { [format]: { system, user } }. A format with
    // no entry here falls back to its built-in PROMPT_TEMPLATES text. There's no
    // 'auto' entry — auto resolves to a concrete format first, and that format's
    // (possibly overridden) prompt is what's actually used.
    customPrompts: {},
    requestFormat: 'auto', // 'auto' (detect from model), 'default', 'translategemma', 'hunyuan', 'simple', 'custom'
    temperature: 0.3,
    useStructuredOutput: true,
    maxOutputRetries: 2, // Extra attempts when the model returns malformed/missing translations
    plainTextFallback: true, // After JSON retries fail, translate the failed items one-by-one as plain text
    showGlow: false, // Glow the translated text on the page; off by default
    pageTranslationMode: 'replace', // 'replace': replace original text / 'bilingual': show translation below each paragraph
    bilingualStyle: 'accent', // 'accent' | 'subtle' | 'contrast' — visual style for bilingual and hover translations
    numCtx: 0, // Ollama context window size (0 = model default)
    // Translation cache: 'persistent' (kept across browser sessions), 'session'
    // (kept in memory until the browser is closed), or 'off'. Off by default.
    cacheMode: 'off',
    // Adaptive cache admission: 'adaptive' persists entries on 2nd hit / multi-domain
    // (short texts only); 'all' persists every short entry on first translation.
    cacheAdmissionMode: 'adaptive',
    // Automatically collect frequent / drifting short terms as personal glossary
    // candidates for one-click batch review in Options. Off by default.
    cacheAutoCandidates: false,
    // Options page UI language: 'auto' (from browser locale), or 'en' / 'ja'
    uiLanguage: 'auto',
    debug: false, // Enable verbose logging
    floatingButton: false, // Show floating translate button on text selection (requires <all_urls> permission)
    hoverTranslateEnabled: false, // Tap a modifier key while hovering a paragraph for inline bilingual translation (requires <all_urls> permission)
    hoverTranslateKey: 'Control', // 'Control' | 'Alt' | 'Shift'
    useGlossary: false, // Off by default; when on, injects matching glossary terms into the prompt for consistent proper-noun translation
    // Translate a page as soon as it loads when it declares a language other
    // than the target one (requires <all_urls> permission). Off by default:
    // every page load costs real inference time on the user's own machine.
    autoTranslatePages: false,
    autoTranslateNeverLanguages: [], // language codes to leave alone
    autoTranslateNeverSites: [], // hostnames to leave alone (subdomains included)
    // Mail banner on Gmail / Outlook: shows a translate banner above an opened
    // message whose language differs from the target. Off by default; the
    // content scripts are registered for the mail hosts only and stay inert
    // while this is off.
    mailBannerEnabled: false,
    youtubeCaptionMode: 'replace', // 'replace': translated line only / 'bilingual': original + translation
    youtubeCaptionAutoEnable: false, // Auto-enable YouTube caption translation on watch/Shorts pages (requires <all_urls> permission)
    youtubeCaptionPrefetchSeconds: 20, // 5-60 seconds ahead to prefetch caption translations
    youtubeCaptionFontScale: 100, // 60-180 (%)
    youtubeCaptionBgOpacity: 72, // 0-100 (%)
    youtubeCaptionOffsetX: 0, // -45 to 45 (% of player width)
    youtubeCaptionOffsetY: 0, // -6 to 80 (% of player height above base 8%)
    composeTranslationEnabled: false,
    composeSourceLanguage: 'auto',
    composeTargetLanguage: 'en',
    // Scanned-PDF OCR via a vision model on the existing local server.
    // Off by default with no model configured: nothing is sent anywhere
    // until the user picks an OCR model (see docs/pdf-ocr-requirements.md).
    pdfOcrEnabled: false,
    pdfOcrModel: '', // e.g. 'PaddleOCR-VL-1.8-GGUF.gguf'
    pdfOcrProfile: 'auto', // 'auto' infers from the model id; or 'paddle-ocr' | 'paddle-spotting' | 'dots-json' | 'glm-json' | 'generic'
    pdfOcrMaxEdge: 'auto', // 'auto' fits the image to the server context length; or a number (800-2400)
    pdfOcrMaxTokens: 4096,
    pdfAutoRedirect: false,
    // Right-click "Translate this image": OCRs the image with the same local
    // vision model as scanned PDFs and overlays the translation on the page.
    // Requires <all_urls> permission (shared with the other all-sites features).
    imageTranslationEnabled: false
};

// Export for the other classic scripts. The background worker shares this
// global scope after importScripts(), so it reads the binding directly.
if (typeof window !== 'undefined') {
    window.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
}
