/**
 * Popup: active-tab lookup and content-script readiness.
 *
 * A classic script loaded after popup.js; uses its globals (browserAPI,
 * CONTENT_SCRIPTS, debugLog). Every popup feature that talks to the page
 * goes through these two helpers instead of repeating the tab query and the
 * inject-then-PING handshake.
 */

// The tab the popup was opened on, or null when there is none.
async function getActiveTab() {
    const [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true });
    return tab || null;
}

// Inject the content scripts (best effort: injection can fail on pages that
// forbid scripts, or simply mean the script is already resident), then poll
// PING until the page answers. Returns true when the script is reachable;
// callers that can proceed either way ignore the result.
async function ensureContentScriptReady(tabId) {
    try {
        await browserAPI.scripting.executeScript({ target: { tabId }, files: CONTENT_SCRIPTS });
    } catch (e) {
        debugLog('[Popup] Script injection note:', e && e.message);
    }
    for (let i = 0; i < 15; i++) {
        try {
            const resp = await browserAPI.tabs.sendMessage(tabId, { type: 'PING' });
            if (resp && resp.pong) return true;
        } catch { }
        await new Promise(r => setTimeout(r, 100));
    }
    return false;
}
