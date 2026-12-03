/**
 * Optional PDF auto-redirect (FR-13) via declarativeNetRequest dynamic/session rules.
 *
 * Exposed as `LctBgPdfRedirect` on the global object. Loaded by background/entry.js
 * (importScripts) and by manifest `background.scripts` for Firefox.
 */

(function (root) {
    'use strict';
    if (root.LctBgPdfRedirect) return;

    const { browserAPI, debugLog } = root.LctBgCore || {};
    const { getSettings } = root.LctBgSettings || {};

    const PDF_REDIRECT_RULE_IDS = [9001, 9002];
    const PDF_BYPASS_RULE_BASE = 9100;
    const PDF_BYPASS_MAX = 50;
    let bypassSeq = 0;

    function escapeRegexForDnr(str) {
        return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function buildResponseHeaderRule(viewerUrl) {
        return {
            id: PDF_REDIRECT_RULE_IDS[0],
            priority: 1,
            action: {
                type: 'redirect',
                redirect: {
                    regexSubstitution: `${viewerUrl}?redirectUrl=\\1`
                }
            },
            condition: {
                regexFilter: '^(https?://.+)$',
                resourceTypes: ['main_frame'],
                responseHeaders: [
                    {
                        header: 'content-type',
                        values: ['application/pdf*', 'application/x-pdf*']
                    }
                ],
                excludedResponseHeaders: [
                    {
                        header: 'content-disposition',
                        values: ['*attachment*']
                    }
                ]
            }
        };
    }

    function buildUrlFallbackRules(viewerUrl) {
        return [
            {
                id: PDF_REDIRECT_RULE_IDS[0],
                priority: 1,
                action: {
                    type: 'redirect',
                    redirect: {
                        regexSubstitution: `${viewerUrl}?redirectUrl=\\1`
                    }
                },
                condition: {
                    regexFilter: '^(https?://[^?#]+\\.pdf(?:[?#].*)?)$',
                    isUrlFilterCaseSensitive: false,
                    resourceTypes: ['main_frame']
                }
            },
            {
                id: PDF_REDIRECT_RULE_IDS[1],
                priority: 1,
                action: {
                    type: 'redirect',
                    redirect: {
                        regexSubstitution: `${viewerUrl}?redirectUrl=\\1`
                    }
                },
                condition: {
                    regexFilter: '^(https?://arxiv\\.org/pdf/.+)$',
                    isUrlFilterCaseSensitive: false,
                    resourceTypes: ['main_frame']
                }
            }
        ];
    }

    function buildBypassRule(id, url, { useUrlFilter = false } = {}) {
        const target = String(url).split('#')[0];
        const canUseUrlFilter = !/[|*^]/.test(target);
        const condition = (useUrlFilter && canUseUrlFilter)
            ? { urlFilter: '|' + target + '|', resourceTypes: ['main_frame'] }
            : { regexFilter: '^' + escapeRegexForDnr(target) + '$', resourceTypes: ['main_frame'] };
        return {
            id,
            priority: 100,
            action: { type: 'allow' },
            condition
        };
    }

    async function hasAllUrlsPermission() {
        if (!browserAPI || !browserAPI.permissions || typeof browserAPI.permissions.contains !== 'function') {
            return true;
        }
        try {
            return await browserAPI.permissions.contains({ origins: ['<all_urls>'] });
        } catch (_) {
            return false;
        }
    }

    async function clearDynamicRules(dnr) {
        await dnr.updateDynamicRules({
            removeRuleIds: PDF_REDIRECT_RULE_IDS,
            addRules: []
        });
    }

    async function syncPdfRedirectRules() {
        const dnr = browserAPI && browserAPI.declarativeNetRequest;
        if (!dnr || typeof dnr.updateDynamicRules !== 'function') {
            return { ok: false, enabled: false, mode: 'unsupported' };
        }

        const settings = typeof getSettings === 'function' ? await getSettings() : {};
        if (!settings || !settings.pdfAutoRedirect) {
            try {
                await clearDynamicRules(dnr);
            } catch (e) {
                debugLog('[Background] Failed to clear PDF redirect rules:', e);
            }
            return { ok: true, enabled: false, mode: 'off' };
        }

        const permitted = await hasAllUrlsPermission();
        if (!permitted) {
            try {
                await clearDynamicRules(dnr);
            } catch (_) {}
            return { ok: false, enabled: false, mode: 'no-permission' };
        }

        const viewerUrl = browserAPI.runtime.getURL('pdf/viewer.html');
        try {
            await dnr.updateDynamicRules({
                removeRuleIds: PDF_REDIRECT_RULE_IDS,
                addRules: [buildResponseHeaderRule(viewerUrl)]
            });
            return { ok: true, enabled: true, mode: 'response-headers' };
        } catch (err) {
            debugLog('[Background] responseHeaders DNR rule unsupported, falling back to URL pattern:', err && err.message);
            try {
                await dnr.updateDynamicRules({
                    removeRuleIds: PDF_REDIRECT_RULE_IDS,
                    addRules: buildUrlFallbackRules(viewerUrl)
                });
                return { ok: true, enabled: true, mode: 'url-pattern' };
            } catch (fallbackErr) {
                return {
                    ok: false,
                    enabled: false,
                    mode: 'error',
                    error: (fallbackErr && fallbackErr.message) || String(fallbackErr)
                };
            }
        }
    }

    async function addPdfBypass(url) {
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
            return { ok: false, error: 'Invalid URL' };
        }
        const dnr = browserAPI && browserAPI.declarativeNetRequest;
        if (!dnr || typeof dnr.updateSessionRules !== 'function') {
            return { ok: true, bypassed: false };
        }
        const id = PDF_BYPASS_RULE_BASE + (bypassSeq % PDF_BYPASS_MAX);
        bypassSeq++;
        const target = url.split('#')[0];
        const canUseUrlFilter = !/[|*^]/.test(target);
        const preferUrlFilter = target.length > 512 && canUseUrlFilter;
        try {
            await dnr.updateSessionRules({
                removeRuleIds: [id],
                addRules: [buildBypassRule(id, target, { useUrlFilter: preferUrlFilter })]
            });
            return { ok: true, bypassed: true, ruleId: id };
        } catch (err) {
            if (!preferUrlFilter && canUseUrlFilter) {
                await dnr.updateSessionRules({
                    removeRuleIds: [id],
                    addRules: [buildBypassRule(id, target, { useUrlFilter: true })]
                });
                return { ok: true, bypassed: true, ruleId: id, fallback: 'urlFilter' };
            }
            throw err;
        }
    }

    async function openOriginalPdf(url, { tabId = null, sameTab = false } = {}) {
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
            return { ok: false, error: 'Invalid URL' };
        }
        await addPdfBypass(url);
        if (sameTab && tabId && browserAPI.tabs && typeof browserAPI.tabs.update === 'function') {
            await browserAPI.tabs.update(tabId, { url });
            return { ok: true };
        }
        if (browserAPI.tabs && typeof browserAPI.tabs.create === 'function') {
            await browserAPI.tabs.create({ url });
            return { ok: true };
        }
        return { ok: false, error: 'tabs API unavailable' };
    }

    root.LctBgPdfRedirect = {
        PDF_REDIRECT_RULE_IDS,
        PDF_BYPASS_RULE_BASE,
        PDF_BYPASS_MAX,
        escapeRegexForDnr,
        buildResponseHeaderRule,
        buildUrlFallbackRules,
        buildBypassRule,
        syncPdfRedirectRules,
        addPdfBypass,
        openOriginalPdf
    };
})(typeof self !== 'undefined' ? self : globalThis);
