// Unit tests for the PDF context menu (background/pdf-bridge.js + background/lifecycle.js).
// Run: node tests/pdf-context-menu-test.mjs
import vm from 'node:vm';
import { backgroundFiles, read } from './background-source.mjs';

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS', name); }
    else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

function boot({ fetchImpl, savePdfImpl } = {}) {
    const menus = [];
    const createdTabs = [];
    const listeners = {};
    const on = name => ({ addListener: fn => { (listeners[name] = listeners[name] || []).push(fn); } });

    const browserAPI = {
        runtime: {
            onInstalled: on('installed'),
            onMessage: on('message'),
            onStartup: on('startup'),
            onSuspend: on('suspend'),
            lastError: null,
            getURL: rel => rel,
            sendMessage: async () => ({})
        },
        contextMenus: {
            onClicked: on('menu'),
            create: (props, cb) => {
                menus.push(props);
                if (cb) cb();
            },
            removeAll: (cb) => { if (cb) cb(); }
        },
        tabs: {
            query: async () => [],
            create: async opts => { createdTabs.push(opts); return { id: 99, ...opts }; },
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
                get: async () => ({ settings: {} }),
                set: async () => {}
            },
            onChanged: on('changed')
        }
    };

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
        fetch: fetchImpl || (async () => ({ ok: false, status: 404 })),
        navigator: { language: 'en' },
        Intl
    };
    ctx.self = ctx;
    vm.createContext(ctx);
    for (const file of backgroundFiles()) {
        vm.runInContext(read(file), ctx, { filename: file });
    }
    if (savePdfImpl) {
        ctx.LctPdfStore.savePdf = savePdfImpl;
    }

    async function fireInstalled() {
        for (const fn of listeners.installed || []) {
            await fn({ reason: 'install' });
        }
    }

    async function fireMenu(info, tab) {
        for (const fn of listeners.menu || []) {
            await fn(info, tab);
        }
    }

    return { menus, createdTabs, fireInstalled, fireMenu };
}

console.log('PDF context menu:');

// 1. onInstalled registers translate-pdf alongside existing menus
{
    const app = boot();
    await app.fireInstalled();
    const ids = app.menus.map(m => m.id);
    check('keeps existing context menu items',
        ids.includes('translate-page') && ids.includes('translate-selection') && ids.includes('translate-youtube-captions'),
        ids);
    const pdfMenu = app.menus.find(m => m.id === 'translate-pdf');
    check('registers translate-pdf context menu item', !!pdfMenu);
    check('translate-pdf uses page and frame contexts',
        !!pdfMenu && Array.isArray(pdfMenu.contexts)
        && pdfMenu.contexts.includes('page')
        && pdfMenu.contexts.includes('frame'),
        pdfMenu);
    const patterns = (pdfMenu && pdfMenu.documentUrlPatterns) || [];
    check('translate-pdf matches http/https/arxiv/file PDF URLs',
        patterns.includes('http://*/*.pdf')
        && patterns.includes('https://*/*.pdf')
        && patterns.includes('https://arxiv.org/pdf/*')
        && patterns.includes('file:///*.pdf'),
        patterns);
}

// 2. Clicking translate-pdf on a fetchable PDF opens viewer?id=...
{
    const bytes = new TextEncoder().encode('%PDF-1.4\n%fake');
    const app = boot({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            headers: { get: () => 'application/pdf' },
            arrayBuffer: async () => bytes.buffer
        }),
        savePdfImpl: async () => 'pdf_saved_1'
    });
    await app.fireMenu({ menuItemId: 'translate-pdf' }, { id: 10, url: 'https://example.com/paper.pdf' });
    check('successful PDF fetch opens viewer with ?id=',
        app.createdTabs.length === 1 && app.createdTabs[0].url === 'pdf/viewer.html?id=pdf_saved_1',
        app.createdTabs);
}

// 3. HTTP 403 failure opens viewer with ?error=... guidance
{
    const app = boot({
        fetchImpl: async () => ({
            ok: false,
            status: 403,
            headers: { get: () => 'text/html' }
        })
    });
    await app.fireMenu({ menuItemId: 'translate-pdf' }, { id: 10, url: 'https://example.com/paywall.pdf' });
    const createdUrl = app.createdTabs[0] && app.createdTabs[0].url;
    check('403 failure opens viewer with ?error=',
        typeof createdUrl === 'string' && createdUrl.startsWith('pdf/viewer.html?error=') && decodeURIComponent(createdUrl).includes('403'),
        app.createdTabs);
}

// 4. file:// failure opens viewer with file-access guidance
{
    const app = boot({
        fetchImpl: async () => { throw new Error('NetworkError'); }
    });
    await app.fireMenu({ menuItemId: 'translate-pdf' }, { id: 10, url: 'file:///C:/docs/local.pdf' });
    const createdUrl = app.createdTabs[0] && app.createdTabs[0].url;
    check('file:// failure opens viewer with ?error= guidance',
        typeof createdUrl === 'string'
        && createdUrl.startsWith('pdf/viewer.html?error=')
        && decodeURIComponent(createdUrl).includes('ファイルの URL へのアクセス'),
        app.createdTabs);
}

// 5. Missing URL does nothing
{
    const app = boot();
    await app.fireMenu({ menuItemId: 'translate-pdf' }, null);
    check('missing tab/url does not open a tab', app.createdTabs.length === 0, app.createdTabs);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
