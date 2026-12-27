// Unit tests for FR-13 PDF auto-redirect (settings, manifest, DNR rules, bypass, fetchPdf).
// Run: node tests/pdf-redirect-test.mjs
import vm from 'node:vm';
import { backgroundFiles, read } from './background-source.mjs';

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS', name); }
    else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

function boot({
    storedSettings = {},
    hasAllUrls = true,
    hasDnr = true,
    rejectResponseHeaders = false,
    rejectSessionRegex = false,
    fetchImpl = null,
    savePdfImpl = null
} = {}) {
    const dnrDynamicCalls = [];
    const dnrSessionCalls = [];
    const createdTabs = [];
    const updatedTabs = [];
    const savedStorage = [];
    const listeners = {};
    const on = name => ({ addListener: fn => { (listeners[name] = listeners[name] || []).push(fn); } });

    const browserAPI = {
        runtime: {
            onInstalled: on('installed'),
            onMessage: on('message'),
            onStartup: on('startup'),
            onSuspend: on('suspend'),
            lastError: null,
            getURL: rel => 'chrome-extension://ext-id/' + rel.replace(/^\/+/, ''),
            sendMessage: async () => ({})
        },
        contextMenus: {
            onClicked: on('menu'),
            create: (props, cb) => { if (cb) cb(); },
            removeAll: (cb) => { if (cb) cb(); }
        },
        tabs: {
            query: async () => [],
            create: async opts => { createdTabs.push({ ...opts, order: ++opSeq }); return { id: 99, ...opts }; },
            update: async (tabId, opts) => { updatedTabs.push({ tabId, ...opts, order: ++opSeq }); return { id: tabId, ...opts }; },
            sendMessage: async () => ({})
        },
        scripting: {
            executeScript: async () => [{}],
            registerContentScripts: async () => {},
            unregisterContentScripts: async () => {},
            getRegisteredContentScripts: async () => []
        },
        storage: {
            local: {
                get: async () => ({ settings: storedSettings }),
                set: async obj => { savedStorage.push(obj); }
            },
            onChanged: on('changed')
        },
        permissions: {
            contains: async () => hasAllUrls,
            onRemoved: on('permRemoved')
        }
    };

    let opSeq = 0;
    if (hasDnr) {
        browserAPI.declarativeNetRequest = {
            updateDynamicRules: async (opts) => {
                dnrDynamicCalls.push({ ...opts, order: ++opSeq });
                if (rejectResponseHeaders && Array.isArray(opts.addRules)
                    && opts.addRules.some(r => r.condition && r.condition.responseHeaders)) {
                    throw new Error('responseHeaders condition is not supported');
                }
            },
            updateSessionRules: async (opts) => {
                dnrSessionCalls.push({ ...opts, order: ++opSeq });
                if (rejectSessionRegex && Array.isArray(opts.addRules)
                    && opts.addRules.some(r => r.condition && r.condition.regexFilter)) {
                    throw new Error('regexFilter too complex');
                }
            }
        };
    }

    const ctx = {
        browserAPI,
        chrome: browserAPI,
        browser: browserAPI,
        console: { log() {}, error() {}, warn() {}, info() {} },
        setTimeout,
        clearTimeout,
        Promise,
        URL,
        Uint8Array,
        TextEncoder,
        fetch: fetchImpl || (async () => ({ ok: false, status: 404, headers: { get: () => '' } })),
        navigator: { language: 'en' },
        Intl
    };
    ctx.self = ctx;
    vm.createContext(ctx);
    for (const file of backgroundFiles()) {
        vm.runInContext(read(file), ctx, { filename: file });
    }
    if (savePdfImpl) ctx.LctPdfStore.savePdf = savePdfImpl;

    async function sendMessage(message, sender = {}) {
        const handler = (listeners.message || [])[0];
        return new Promise((resolve) => {
            handler(message, sender, resolve);
        });
    }

    async function firePermissionsRemoved(perms) {
        for (const fn of listeners.permRemoved || []) {
            await fn(perms);
        }
    }

    return {
        ctx,
        dnrDynamicCalls,
        dnrSessionCalls,
        createdTabs,
        updatedTabs,
        savedStorage,
        sendMessage,
        firePermissionsRemoved
    };
}

console.log('PDF auto-redirect:');

// 1. defaults, manifest, and entry.js load order
{
    const defaults = vm.runInContext(read('settings/defaults.js') + '\nDEFAULT_SETTINGS;', vm.createContext({}));
    check('DEFAULT_SETTINGS.pdfAutoRedirect defaults to false', defaults.pdfAutoRedirect === false);

    const manifest = JSON.parse(read('manifest.json'));
    const entry = read('background/entry.js');
    check('manifest permissions includes declarativeNetRequestWithHostAccess',
        Array.isArray(manifest.permissions) && manifest.permissions.includes('declarativeNetRequestWithHostAccess'));
    check('manifest web_accessible_resources includes pdf/viewer.html',
        Array.isArray(manifest.web_accessible_resources)
        && manifest.web_accessible_resources.some(w => Array.isArray(w.resources) && w.resources.includes('pdf/viewer.html')));

    const scripts = manifest.background?.scripts || [];
    const bridgeIdx = scripts.indexOf('background/pdf-bridge.js');
    const redirectIdx = scripts.indexOf('background/pdf-redirect.js');
    check('manifest background.scripts loads background/pdf-redirect.js after background/pdf-bridge.js',
        bridgeIdx !== -1 && redirectIdx === bridgeIdx + 1);

    const entryBridgeIdx = entry.indexOf('/background/pdf-bridge.js');
    const entryRedirectIdx = entry.indexOf('/background/pdf-redirect.js');
    check('background/entry.js importScripts loads /background/pdf-redirect.js after /background/pdf-bridge.js',
        entryBridgeIdx !== -1 && entryRedirectIdx !== -1 && entryRedirectIdx > entryBridgeIdx);
}

// 2. syncPdfRedirectRules when disabled
{
    const app = boot({ storedSettings: { pdfAutoRedirect: false } });
    const res = await app.ctx.LctBgPdfRedirect.syncPdfRedirectRules();
    check('disabled setting removes rule IDs [9001, 9002] and returns mode off',
        res.ok === true && res.enabled === false && res.mode === 'off'
        && app.dnrDynamicCalls.length === 1
        && app.dnrDynamicCalls[0].removeRuleIds.join(',') === '9001,9002'
        && app.dnrDynamicCalls[0].addRules.length === 0,
        { res, calls: app.dnrDynamicCalls });
}

// 3. syncPdfRedirectRules when enabled (Chrome 128+ responseHeaders mode)
{
    const app = boot({ storedSettings: { pdfAutoRedirect: true }, hasAllUrls: true });
    const res = await app.ctx.LctBgPdfRedirect.syncPdfRedirectRules();
    const call = app.dnrDynamicCalls[0];
    const rule = call && call.addRules && call.addRules[0];
    check('enabled setting registers response-headers rule on Chrome 128+',
        res.ok === true && res.enabled === true && res.mode === 'response-headers'
        && call.addRules.length === 1
        && rule.id === 9001
        && rule.priority === 1
        && rule.action.type === 'redirect'
        && rule.action.redirect.regexSubstitution === 'chrome-extension://ext-id/pdf/viewer.html?redirectUrl=\\1'
        && Array.isArray(rule.condition.resourceTypes)
        && rule.condition.resourceTypes.length === 1 && rule.condition.resourceTypes[0] === 'main_frame'
        && Array.isArray(rule.condition.responseHeaders)
        && rule.condition.responseHeaders.some(h => h.header === 'content-type' && h.values.includes('application/pdf*'))
        && Array.isArray(rule.condition.excludedResponseHeaders)
        && rule.condition.excludedResponseHeaders.some(h => h.header === 'content-disposition' && h.values.includes('*attachment*')),
        { res, rule });
}

// 4. syncPdfRedirectRules fallback to url-pattern when responseHeaders is unsupported
{
    const app = boot({ storedSettings: { pdfAutoRedirect: true }, hasAllUrls: true, rejectResponseHeaders: true });
    const res = await app.ctx.LctBgPdfRedirect.syncPdfRedirectRules();
    const secondCall = app.dnrDynamicCalls[1];
    const rules = secondCall && secondCall.addRules;
    check('falls back to url-pattern rules [9001, 9002] when responseHeaders throws',
        res.ok === true && res.enabled === true && res.mode === 'url-pattern'
        && app.dnrDynamicCalls.length === 2
        && Array.isArray(rules) && rules.length === 2
        && rules[0].id === 9001 && rules[1].id === 9002
        && rules.every(r => r.action.type === 'redirect' && r.condition.resourceTypes.includes('main_frame')),
        { res, calls: app.dnrDynamicCalls });
}

// 5. syncPdfRedirectRules without <all_urls> permission
{
    const app = boot({ storedSettings: { pdfAutoRedirect: true }, hasAllUrls: false });
    const res = await app.ctx.LctBgPdfRedirect.syncPdfRedirectRules();
    check('returns no-permission and clears rules when <all_urls> is missing',
        res.ok === false && res.enabled === false && res.mode === 'no-permission'
        && app.dnrDynamicCalls.length === 1
        && app.dnrDynamicCalls[0].addRules.length === 0,
        { res, calls: app.dnrDynamicCalls });
}

// 6. syncPdfRedirectRules without declarativeNetRequest API
{
    const app = boot({ storedSettings: { pdfAutoRedirect: true }, hasDnr: false });
    const res = await app.ctx.LctBgPdfRedirect.syncPdfRedirectRules();
    check('returns unsupported gracefully when declarativeNetRequest is absent',
        res.ok === false && res.enabled === false && res.mode === 'unsupported',
        res);
}

// 7. OPEN_ORIGINAL_PDF registers session allow rule before opening URL
{
    const targetUrl = 'https://example.com/papers/test.pdf?a=1+2&b=3';
    const app = boot({ storedSettings: { pdfAutoRedirect: true } });
    const resp = await app.sendMessage({ type: 'OPEN_ORIGINAL_PDF', url: targetUrl, sameTab: false });
    const sessionCall = app.dnrSessionCalls[0];
    const rule = sessionCall && sessionCall.addRules && sessionCall.addRules[0];
    const tabCall = app.createdTabs[0];
    const rx = rule && new RegExp(rule.condition.regexFilter);
    check('OPEN_ORIGINAL_PDF adds session allow rule before tabs.create',
        resp.ok === true
        && !!sessionCall && !!tabCall && sessionCall.order < tabCall.order
        && rule.priority === 100
        && rule.action.type === 'allow'
        && rule.condition.resourceTypes.includes('main_frame')
        && rx.test(targetUrl) && !rx.test(targetUrl + '&extra=1')
        && tabCall.url === targetUrl,
        { resp, sessionCall, tabCall });

    const appSame = boot({ storedSettings: { pdfAutoRedirect: true } });
    const respSame = await appSame.sendMessage({ type: 'OPEN_ORIGINAL_PDF', url: targetUrl, sameTab: true }, { tab: { id: 42 } });
    check('OPEN_ORIGINAL_PDF with sameTab updates sender tab after session rule',
        respSame.ok === true
        && appSame.dnrSessionCalls.length === 1
        && appSame.updatedTabs.length === 1
        && appSame.updatedTabs[0].tabId === 42
        && appSame.updatedTabs[0].url === targetUrl
        && appSame.dnrSessionCalls[0].order < appSame.updatedTabs[0].order,
        { respSame, updatedTabs: appSame.updatedTabs });

    const bad = await app.sendMessage({ type: 'OPEN_ORIGINAL_PDF', url: 'javascript:alert(1)' });
    check('OPEN_ORIGINAL_PDF rejects non-http(s) URLs', bad.ok === false);

    // Fragment URL: bypass strips #page=3 while tabs.create keeps it
    const fragUrl = 'https://example.com/a.pdf#page=3';
    const appFrag = boot({ storedSettings: { pdfAutoRedirect: true } });
    const respFrag = await appFrag.sendMessage({ type: 'OPEN_ORIGINAL_PDF', url: fragUrl, sameTab: false });
    const fragRule = appFrag.dnrSessionCalls[0] && appFrag.dnrSessionCalls[0].addRules[0];
    const fragRx = fragRule && new RegExp(fragRule.condition.regexFilter);
    check('OPEN_ORIGINAL_PDF strips URL fragment in bypass regexFilter and preserves fragment in tabs.create',
        respFrag.ok === true
        && fragRx.test('https://example.com/a.pdf')
        && !fragRx.test(fragUrl)
        && appFrag.createdTabs[0].url === fragUrl,
        { fragRule, createdTabs: appFrag.createdTabs });

    // Session regexFilter rejection falls back to urlFilter
    const appFallback = boot({ storedSettings: { pdfAutoRedirect: true }, rejectSessionRegex: true });
    const respFallback = await appFallback.sendMessage({ type: 'OPEN_ORIGINAL_PDF', url: 'https://example.com/a.pdf', sameTab: false });
    const fbRule = appFallback.dnrSessionCalls[1] && appFallback.dnrSessionCalls[1].addRules[0];
    check('OPEN_ORIGINAL_PDF falls back to urlFilter when session regexFilter throws',
        respFallback.ok === true
        && appFallback.dnrSessionCalls.length === 2
        && fbRule && fbRule.condition && fbRule.condition.urlFilter === '|https://example.com/a.pdf|'
        && appFallback.createdTabs.length === 1,
        { respFallback, calls: appFallback.dnrSessionCalls });
}

// 8. permissions.onRemoved resets pdfAutoRedirect and clears rules
{
    const app = boot({ storedSettings: { pdfAutoRedirect: true } });
    await app.firePermissionsRemoved({ origins: ['<all_urls>'] });
    check('permissions.onRemoved resets pdfAutoRedirect to false and removes rules',
        app.savedStorage.some(s => s.settings && s.settings.pdfAutoRedirect === false)
        && app.dnrDynamicCalls.some(c => c.addRules.length === 0 && c.removeRuleIds.includes(9001)),
        { savedStorage: app.savedStorage, dnrDynamicCalls: app.dnrDynamicCalls });
}

// 9. FETCH_PDF with fromRedirect skips HEAD and extracts Content-Disposition filename
{
    const bytes = new TextEncoder().encode('%PDF-1.4\n%fake');
    let headCalled = false;
    let savedMeta = null;
    const app = boot({
        fetchImpl: async (_url, opts) => {
            if (opts && opts.method === 'HEAD') {
                headCalled = true;
                return { ok: false, status: 405, headers: { get: () => '' } };
            }
            return {
                ok: true,
                status: 200,
                headers: {
                    get: name => name.toLowerCase() === 'content-disposition'
                        ? 'inline; filename="report.pdf"'
                        : 'application/pdf'
                },
                arrayBuffer: async () => bytes.buffer
            };
        },
        savePdfImpl: async (_bytes, meta) => { savedMeta = meta; return 'pdf_redir_1'; }
    });
    const resp = await app.sendMessage({
        type: 'FETCH_PDF',
        url: 'https://example.com/download?id=123',
        fromRedirect: true
    });
    check('FETCH_PDF fromRedirect skips HEAD and succeeds on %PDF-',
        resp.ok === true && resp.id === 'pdf_redir_1' && headCalled === false,
        { resp, headCalled });
    check('FETCH_PDF extracts filename from Content-Disposition',
        savedMeta && savedMeta.name === 'report.pdf',
        savedMeta);
}

// 10. Options wiring & i18n (FR-13 opt-in toggle)
{
    const optionsHtml = read('options/options.html');
    check('options.html contains #section-pdf', optionsHtml.includes('id="section-pdf"'));
    check('options.html contains #pdfAutoRedirect', optionsHtml.includes('id="pdfAutoRedirect"'));
    check('options.html nav contains #section-pdf link', optionsHtml.includes('data-section="section-pdf"'));

    const optionsJoined = ['options.js', 'autotranslate.js', 'events.js']
        .map(f => read('options/' + f))
        .join('\n');
    check('options reads currentSettings.pdfAutoRedirect',
        optionsJoined.includes('currentSettings.pdfAutoRedirect'));
    check('options sends SYNC_PDF_REDIRECT',
        optionsJoined.includes('SYNC_PDF_REDIRECT'));
    check('shared <all_urls> permission release guards composeTranslationEnabled and pdfAutoRedirect',
        read('options/autotranslate.js').includes('function hasAnyAllSitesFeature')
        && read('options/autotranslate.js').includes('const ALL_SITES_FEATURE_KEYS = [')
        && read('options/autotranslate.js').includes("'composeTranslationEnabled'")
        && read('options/autotranslate.js').includes("'pdfAutoRedirect'")
        && read('options/autotranslate.js').includes('function releaseAllSitesPermissionIfUnused'));
    check('events.js reset permission removal goes through the shared release helper',
        read('options/events.js').includes('releaseAllSitesPermissionIfUnused()'));

    const translations = vm.runInContext(
        read('options/i18n.js') + '\nOPTIONS_I18N;',
        vm.createContext({ i18nRegister() {}, i18nUse() {}, applyI18nStatic() {} })
    );
    const requiredKeys = [
        'nav.pdf',
        'pdf.sectionTitle',
        'pdf.sectionDesc',
        'pdf.autoRedirectTitle',
        'pdf.autoRedirectDesc',
        'toast.pdfRedirectDenied',
        'toast.pdfRedirectEnabled',
        'toast.pdfRedirectEnabledUrlFallback',
        'toast.pdfRedirectDisabled',
        'toast.pdfRedirectFailed'
    ];
    for (const lang of ['en', 'ja']) {
        const missing = requiredKeys.filter(k => !translations[lang][k]);
        check(`${lang} options translations cover PDF auto-redirect UI`, missing.length === 0, missing.join(', '));
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
