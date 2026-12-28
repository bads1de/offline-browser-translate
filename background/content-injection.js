/**
 * Content script registration and the translation entry points shared by the
 * context menu and the keyboard shortcuts.
 *
 * Exposed as `LctBgContent` on the global object. Loaded by background/entry.js
 * (importScripts) and by manifest `background.scripts` for Firefox.
 */

(function (root) {
    'use strict';
    if (root.LctBgContent) return;
    const { browserAPI, debugLog } = root.LctBgCore;
    const { getSettings } = root.LctBgSettings;

// ============================================================================
// Content script auto-injection
//
// Most of the extension works by injecting the content script on demand when the user
// asks for a translation. Proactive features instead need it present before the
// user does anything. Registration is therefore keyed off their union — turning
// one off must not pull the script out from under the others.
// ============================================================================

const CONTENT_SCRIPT_ID = 'llm-translator-content';

// Compose modules must load before the content fragments, which initialize the
// controller. The content/*.js fragments share one global scope and must stay
// in this order. Caption modules attach to window and are wired at the end.
const CONTENT_SCRIPTS = [
    'translate-client.js',
    'hash.js',
    'pdf/ocr.js',
    'compose/policy.js',
    'compose/session.js',
    'compose/split.js',
    'compose/textarea.js',
    'compose/contenteditable.js',
    'compose/ui.js',
    'compose/controller.js',
    'content/core.js',
    'content/text-extract.js',
    'content/dom.js',
    'content/selection-dom.js',
    'content/widget.js',
    'content/page.js',
    'content/messages.js',
    'content/selection.js',
    'content/hover.js',
    'content/image-overlay.js',
    'content/image.js',
    'content/captions.js',
    'content/startup.js',
    'captions/parser.js',
    'captions/fetcher.js',
    'captions/session.js'
];

// Proactive settings that need the content script injected on every page.
const CONTENT_SCRIPT_FEATURE_KEYS = [
    'floatingButton',
    'hoverTranslateEnabled',
    'autoTranslatePages',
    'composeTranslationEnabled',
    'youtubeCaptionAutoEnable'
];

function needsContentScript(settings) {
    if (!settings) return false;
    return CONTENT_SCRIPT_FEATURE_KEYS.some(key => !!settings[key]);
}

async function syncContentScriptRegistration() {
    const settings = await getSettings();
    if (needsContentScript(settings)) {
        const scriptDef = {
            id: CONTENT_SCRIPT_ID,
            matches: ['http://*/*', 'https://*/*'],
            js: CONTENT_SCRIPTS,
            runAt: 'document_idle'
        };
        try {
            await browserAPI.scripting.registerContentScripts([scriptDef]);
        } catch (e) {
            // Already registered — update so the registered file list stays current.
            try {
                if (typeof browserAPI.scripting.updateContentScripts === 'function') {
                    await browserAPI.scripting.updateContentScripts([scriptDef]);
                } else {
                    await browserAPI.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] });
                    await browserAPI.scripting.registerContentScripts([scriptDef]);
                }
            } catch (_) {
                // Best-effort update
            }
        }
        return true;
    }

    try {
        await browserAPI.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] });
    } catch (e) {
        // Not registered — not an error
    }
    return false;
}

// ============================================================================
// Translation entry points
//
// The context menu and the keyboard shortcuts both land here, so a shortcut
// behaves exactly like the menu item it mirrors.
// ============================================================================

// Resolve 'auto' into the language the page declares, so the model gets a real
// source language instead of guessing.
async function detectTabLanguage(tabId, frameId) {
    const readLangFunc = () => {
        const htmlLang = document.documentElement.lang || document.querySelector('html')?.getAttribute('lang');
        if (htmlLang) return htmlLang.split('-')[0].toLowerCase();
        const metaLang = document.querySelector('meta[http-equiv="content-language"]')?.getAttribute('content');
        if (metaLang) return metaLang.split('-')[0].toLowerCase();
        return null;
    };
    try {
        if (typeof frameId === 'number') {
            const frameResult = await browserAPI.scripting.executeScript({
                target: { tabId, frameIds: [frameId] },
                func: readLangFunc
            });
            const frameLang = frameResult && frameResult[0] ? frameResult[0].result : null;
            if (frameLang) return frameLang;
            if (frameId === 0) return null;
        }
        const result = await browserAPI.scripting.executeScript({
            target: { tabId },
            func: readLangFunc
        });
        return result && result[0] ? result[0].result : null;
    } catch (e) {
        debugLog('[Background] Could not detect page language:', e);
        return null;
    }
}

async function resolveSourceLanguage(tabId, settings, frameId) {
    const configured = settings.sourceLanguage;
    if (configured && configured !== 'auto') return configured;
    const detected = await detectTabLanguage(tabId, frameId);
    if (detected) debugLog(`[Background] Detected page language: ${detected}`);
    return detected || 'auto';
}

function isConnectionError(err) {
    return /Receiving end does not exist|Could not establish connection|message port closed|Extension context/i
        .test(String(err && err.message || err));
}

// The content script is only registered up front when a page-wide feature is
// on, so every entry point has to be able to inject it on demand.
async function sendToContent(tabId, message, options = {}) {
    const hasFrameId = typeof options.frameId === 'number';
    const sendMsg = (payload) => (hasFrameId
        ? browserAPI.tabs.sendMessage(tabId, payload, { frameId: options.frameId })
        : browserAPI.tabs.sendMessage(tabId, payload));

    try {
        return await sendMsg(message);
    } catch (e) {
        debugLog('[Background] Content script not ready, injecting:', e);
        const target = hasFrameId ? { tabId, frameIds: [options.frameId] } : { tabId };
        await browserAPI.scripting.executeScript({ target, files: CONTENT_SCRIPTS });

        // Retry directly (without a separate PING) so a normal single-retry path
        // keeps tabs.sendMessage calls minimal while tolerating startup lag.
        await new Promise(resolve => setTimeout(resolve, 50));
        let lastErr = null;
        for (let attempt = 0; attempt < 10; attempt++) {
            try {
                return await sendMsg(message);
            } catch (retryErr) {
                lastErr = retryErr;
                if (!isConnectionError(retryErr) || attempt === 9) throw retryErr;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }
        throw lastErr;
    }
}

async function findSelectionFrameId(tabId) {
    try {
        const results = await browserAPI.scripting.executeScript({
            target: { tabId, allFrames: true },
            func: () => {
                const hasText = (str) => typeof str === 'string' && str.trim().length > 0;
                const hasInputSelection = (el) => !!el
                    && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')
                    && typeof el.selectionStart === 'number'
                    && typeof el.selectionEnd === 'number'
                    && el.selectionEnd > el.selectionStart;
                const sel = window.getSelection();
                if (sel && (!sel.isCollapsed || hasText(sel.toString()))) return true;
                if (sel && typeof sel.getComposedRanges === 'function') {
                    try {
                        const roots = [];
                        const queue = [document.documentElement];
                        while (queue.length && roots.length < 500) {
                            const el = queue.shift();
                            if (!el) continue;
                            if (el.shadowRoot) {
                                roots.push(el.shadowRoot);
                                queue.push(el.shadowRoot);
                            }
                            for (const child of el.children || []) queue.push(child);
                        }
                        if (roots.length) {
                            let composed;
                            try { composed = sel.getComposedRanges({ shadowRoots: roots }); }
                            catch (_) { composed = sel.getComposedRanges(...roots); }
                            if (Array.isArray(composed) && composed.some(r => r && !r.collapsed)) return true;
                        }
                    } catch (_) {}
                }
                const active = document.activeElement;
                if (hasInputSelection(active)) return true;
                if (active && active.shadowRoot && typeof active.shadowRoot.getSelection === 'function') {
                    const srSel = active.shadowRoot.getSelection();
                    if (srSel && (!srSel.isCollapsed || hasText(srSel.toString()))) return true;
                }
                return false;
            }
        });
        if (!Array.isArray(results)) return null;
        const hit = results.find(r => r && r.result === true && typeof r.frameId === 'number' && r.frameId > 0);
        return hit ? hit.frameId : null;
    } catch (e) {
        debugLog('[Background] Could not scan frames for selection:', e);
        return null;
    }
}

async function translatePageInTab(tabId) {
    const settings = await getSettings();
    return sendToContent(tabId, {
        type: 'START_TRANSLATION',
        targetLanguage: settings.targetLanguage,
        sourceLanguage: await resolveSourceLanguage(tabId, settings),
        showGlow: settings.showGlow,
        pageTranslationMode: settings.pageTranslationMode || 'replace',
        maxConcurrentRequests: settings.maxConcurrentRequests || 4
    });
}

async function translateSelectionInTab(tabId, options = {}) {
    const settings = await getSettings();
    const hasExplicitFrame = typeof options.frameId === 'number';
    const fallbackText = typeof options.selectionText === 'string' ? options.selectionText : '';

    const buildMsg = async (frameId, silentNoSelection) => ({
        type: 'TRANSLATE_SELECTION',
        targetLanguage: settings.targetLanguage,
        sourceLanguage: await resolveSourceLanguage(tabId, settings, frameId),
        showGlow: settings.showGlow,
        maxConcurrentRequests: settings.maxConcurrentRequests || 4,
        ...(fallbackText ? { fallbackText } : {}),
        ...(silentNoSelection ? { silentNoSelection: true } : {})
    });

    if (hasExplicitFrame) {
        return sendToContent(tabId, await buildMsg(options.frameId, false), { frameId: options.frameId });
    }

    const res = await sendToContent(tabId, await buildMsg(undefined, true));
    if (res && res.started === false && res.reason === 'no-selection') {
        const subFrameId = await findSelectionFrameId(tabId);
        if (typeof subFrameId === 'number') {
            return sendToContent(tabId, await buildMsg(subFrameId, false), { frameId: subFrameId });
        }
        await sendToContent(tabId, { type: 'SHOW_TOAST', message: 'No text selected', isError: true });
    }
    return res;
}

// Right-click "Translate this image": hand the image (prefetched by the
// background when possible) to the content script, which OCRs it and overlays
// the translation on the page. Keep 'auto' as-is instead of calling
// resolveSourceLanguage(): images frequently contain text in a different
// language than the host page's <html lang>.
async function translateImageInTab(tabId, options = {}) {
    const settings = await getSettings();
    const hasExplicitFrame = typeof options.frameId === 'number';
    const srcUrl = typeof options.srcUrl === 'string' ? options.srcUrl : '';
    return sendToContent(tabId, {
        type: 'TRANSLATE_IMAGE',
        srcUrl,
        imageDataUrl: typeof options.imageDataUrl === 'string' ? options.imageDataUrl : '',
        targetLanguage: settings.targetLanguage,
        sourceLanguage: settings.sourceLanguage || 'auto'
    }, hasExplicitFrame ? { frameId: options.frameId } : {});
}

// Alt+B: translated <-> original. With nothing translated and no cache there is
// nothing to switch back to; start a run instead of doing nothing.
async function toggleTranslationInTab(tabId) {
    const response = await sendToContent(tabId, { type: 'TOGGLE_TRANSLATION' });
    if (response && response.showing === 'original' && !response.hasCache) {
        return translatePageInTab(tabId);
    }
    return response;
}

// Alt+T: translate the field the caret is in. The compose feature owns the
// policy (eligibility, limits, IME) and falls back to a toast when it is off.
async function translateComposeInTab(tabId) {
    return sendToContent(tabId, { type: 'TRANSLATE_COMPOSE' });
}


    root.LctBgContent = {
        CONTENT_SCRIPTS,
        needsContentScript,
        syncContentScriptRegistration,
        sendToContent,
        detectTabLanguage,
        resolveSourceLanguage,
        translatePageInTab,
        translateSelectionInTab,
        translateImageInTab,
        toggleTranslationInTab,
        translateComposeInTab
    };
})(typeof self !== 'undefined' ? self : globalThis);
