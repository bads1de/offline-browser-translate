/**
 * Extension lifecycle: first-run setup, context menu and keyboard shortcuts.
 *
 * Exposed as `LctBgLifecycle` on the global object. Loaded by background/entry.js
 * (importScripts) and by manifest `background.scripts` for Firefox.
 */

(function (root) {
    'use strict';
    if (root.LctBgLifecycle) return;
    const { browserAPI, debugLog } = root.LctBgCore;
    const { getSettings, saveSettings } = root.LctBgSettings;
    const { autoDetectAndSelectModel } = root.LctBgProviders;
    const { CONTENT_SCRIPTS, syncContentScriptRegistration, sendToContent, translatePageInTab,
        translateSelectionInTab, translateImageInTab, toggleTranslationInTab,
        translateComposeInTab } = root.LctBgContent;
    const { PDF_DOCUMENT_URL_PATTERNS, openPdfInViewer } = root.LctBgPdf;

async function syncPdfRedirectSafe() {
    const redirectMod = root.LctBgPdfRedirect;
    if (redirectMod && typeof redirectMod.syncPdfRedirectRules === 'function') {
        try {
            await redirectMod.syncPdfRedirectRules();
        } catch (e) {
            debugLog('[Background] PDF redirect rule sync failed:', e);
        }
    }
}

// Serialize context-menu rebuilds so concurrent startup/settings/permission
// triggers cannot interleave removeAll() and create().
let menuSyncChain = Promise.resolve();

// Rebuild the whole menu: the image item is only present while image
// translation is enabled, and removeAll is the only cross-browser way to drop
// an item when the setting is turned off again.
function ensureContextMenus(settings) {
    const run = async () => {
        let effective = settings;
        if (!effective) {
            try { effective = await getSettings(); } catch (e) { effective = null; }
        }
        await new Promise(resolve => {
            try {
                if (typeof browserAPI.contextMenus.removeAll === 'function') {
                    browserAPI.contextMenus.removeAll(() => resolve());
                } else {
                    resolve();
                }
            } catch (e) {
                resolve();
            }
        });
        createContextMenus(effective);
    };
    menuSyncChain = menuSyncChain.then(run, run);
    return menuSyncChain;
}

function createContextMenus(settings) {

    browserAPI.contextMenus.create({
        id: "translate-page",
        title: "Translate Page",
        contexts: ["page"]
    }, () => { if (browserAPI.runtime.lastError) {} });

    browserAPI.contextMenus.create({
        id: "translate-selection",
        title: "Translate Selection",
        contexts: ["selection"]
    }, () => { if (browserAPI.runtime.lastError) {} });

    browserAPI.contextMenus.create({
        id: "translate-youtube-captions",
        title: "Translate YouTube captions",
        contexts: ["page"],
        documentUrlPatterns: ["https://www.youtube.com/*", "https://m.youtube.com/*", "https://youtube.com/*"]
    }, () => { if (browserAPI.runtime.lastError) {} });

    browserAPI.contextMenus.create({
        id: "translate-pdf",
        title: "Translate this PDF",
        contexts: ["page", "frame"],
        documentUrlPatterns: PDF_DOCUMENT_URL_PATTERNS
    }, () => { if (browserAPI.runtime.lastError) {} });

    if (settings && settings.imageTranslationEnabled) {
        browserAPI.contextMenus.create({
            id: "translate-image",
            title: "Translate this image",
            contexts: ["image"]
        }, () => { if (browserAPI.runtime.lastError) {} });
    }
}

// On browser startup, wipe the translation cache if the user chose the
// 'session' mode (keep until the browser closes). onStartup fires when the
// profile launches but not on extension reload/update, so within-session
// worker restarts don't lose the cache — only a real browser restart does.
browserAPI.runtime.onStartup.addListener(async () => {
    try {
        const settings = await getSettings();
        await ensureContextMenus(settings);
        if (settings.cacheMode === 'session' && typeof cacheClear === 'function') {
            await cacheClear();
        }
    } catch (e) {
        // Best-effort; a failed clear just leaves the previous session's cache.
        await ensureContextMenus();
    }
    await syncPdfRedirectSafe();
});
// ============================================================================
// Context Menu
// ============================================================================

browserAPI.runtime.onInstalled.addListener(async () => {
    // Auto-detect and select a model on fresh install (when none is configured yet)
    await autoDetectAndSelectModel();

    await ensureContextMenus();

    // Re-register content script auto-injection if a feature still needs it.
    // registerContentScripts() registrations are cleared on extension update/reinstall.
    await syncContentScriptRegistration();
    await syncPdfRedirectSafe();
});

if (browserAPI.permissions && browserAPI.permissions.onRemoved
    && typeof browserAPI.permissions.onRemoved.addListener === 'function') {
    browserAPI.permissions.onRemoved.addListener(async (permissions) => {
        const origins = (permissions && permissions.origins) || [];
        if (!origins.includes('<all_urls>')) return;
        try {
            const settings = await getSettings();
            if (settings) {
                const patch = {};
                if (settings.pdfAutoRedirect) patch.pdfAutoRedirect = false;
                if (settings.imageTranslationEnabled) patch.imageTranslationEnabled = false;
                if (settings.youtubeCaptionAutoEnable) patch.youtubeCaptionAutoEnable = false;
                if (Object.keys(patch).length && typeof saveSettings === 'function') {
                    await saveSettings(patch);
                }
            }
        } catch (e) {
            debugLog('[Background] Failed to reset settings on permission removal:', e);
        }
        await syncPdfRedirectSafe();
        try {
            await ensureContextMenus();
        } catch (e) {
            debugLog('[Background] Context menu sync failed after permission removal:', e);
        }
    });
}

browserAPI.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId === "translate-page") {
        if (!tab || !tab.id) return;

        try {
            await translatePageInTab(tab.id);
        } catch (e) {
            console.error('[Background] Context menu translation failed:', e);
        }
    } else if (info.menuItemId === "translate-youtube-captions") {
        if (!tab || !tab.id) return;

        try {
            const settings = await getSettings();

            const sendToggleMessage = async () => {
                await browserAPI.tabs.sendMessage(tab.id, {
                    type: 'TOGGLE_YOUTUBE_CAPTIONS',
                    targetLanguage: settings.targetLanguage,
                    mode: settings.youtubeCaptionMode || 'replace'
                });
            };

            try {
                await sendToggleMessage();
            } catch (e) {
                console.log('[Background] Caption toggle message failed, injecting content script:', e);
                await browserAPI.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_SCRIPTS });
                await new Promise(resolve => setTimeout(resolve, 200));
                await sendToggleMessage();
            }

        } catch (e) {
            console.error('[Background] YouTube caption toggle failed:', e);
        }
    } else if (info.menuItemId === "translate-selection") {
        if (!tab || !tab.id) return;

        try {
            await translateSelectionInTab(tab.id, {
                frameId: typeof info.frameId === 'number' ? info.frameId : undefined,
                selectionText: typeof info.selectionText === 'string' ? info.selectionText : ''
            });
        } catch (e) {
            console.error('[Background] Context menu selection translation failed:', e);
        }
    } else if (info.menuItemId === "translate-pdf") {
        const url = (tab && tab.url) || info.pageUrl;
        if (!url) return;

        try {
            await openPdfInViewer(url);
        } catch (e) {
            console.error('[Background] Context menu PDF translation failed:', e);
        }
    } else if (info.menuItemId === "translate-image") {
        if (!tab || !tab.id) return;

        try {
            const settings = await getSettings();
            if (!settings.imageTranslationEnabled) return;
            const srcUrl = typeof info.srcUrl === 'string' ? info.srcUrl : '';
            if (!srcUrl) return;
            const frameId = typeof info.frameId === 'number' ? info.frameId : undefined;
            const sendOptions = typeof frameId === 'number' ? { frameId } : {};

            if (!settings.pdfOcrModel) {
                const isJa = String((typeof navigator !== 'undefined' && navigator.language) || '')
                    .toLowerCase().startsWith('ja');
                await sendToContent(tab.id, {
                    type: 'SHOW_TOAST',
                    message: isJa
                        ? '先にオプションの PDF セクションで OCR モデルを設定してください'
                        : 'Set an OCR model in Options (PDF section) to translate images',
                    isError: true
                }, sendOptions);
                return;
            }

            // Prefetch in the background with the <all_urls> grant so CDN images
            // work. Failure is not fatal: the content script retries the fetch
            // (blob: URLs only resolve in the page) or shows a toast.
            let imageDataUrl = '';
            try {
                const bridge = root.LctBgImage;
                if (bridge && typeof bridge.fetchImageDataUrl === 'function') {
                    imageDataUrl = (await bridge.fetchImageDataUrl(srcUrl)) || '';
                }
            } catch (e) {
                debugLog('[Background] Image prefetch failed; content script will retry:', e);
            }

            await translateImageInTab(tab.id, { srcUrl, imageDataUrl, frameId });
        } catch (e) {
            console.error('[Background] Context menu image translation failed:', e);
        }
    }
});

// ============================================================================
// Keyboard shortcuts (commands API)
// ============================================================================

// Commands fire for the active tab; `tab` is present on Chrome and Firefox, but
// query it as a fallback so a stray invocation cannot do nothing silently.
async function activeTabForCommand(tab) {
    if (tab && tab.id) return tab;
    const tabs = await browserAPI.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs[0];
}

function isRestrictedUrl(url) {
    return !!url && /^(about:|chrome:|chrome-extension:|moz-extension:|edge:|view-source:)/.test(url);
}

if (browserAPI.commands && browserAPI.commands.onCommand) {
    browserAPI.commands.onCommand.addListener(async (command, tab) => {
        const target = await activeTabForCommand(tab);
        if (!target || !target.id) return;
        if (isRestrictedUrl(target.url)) return;

        try {
            switch (command) {
                case 'translate-page':
                    await translatePageInTab(target.id);
                    break;
                case 'toggle-translation':
                    await toggleTranslationInTab(target.id);
                    break;
                case 'translate-selection':
                    await translateSelectionInTab(target.id);
                    break;
                case 'translate-compose':
                    await translateComposeInTab(target.id);
                    break;
                default:
                    debugLog('[Background] Unknown shortcut:', command);
            }
        } catch (e) {
            console.error(`[Background] Shortcut ${command} failed:`, e);
        }
    });
}

    root.LctBgLifecycle = { ensureContextMenus };
})(typeof self !== 'undefined' ? self : globalThis);
