// Unit tests for pdf/renderer.js, pdf/translate-runner.js, and pdf/export.js.
// Browser-free: runs each classic script inside node:vm with minimal DOM/canvas stubs.
// Run: node tests/pdf-viewer-modules-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0, fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) {
            console.log('      ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)));
        }
    }
}

function makeEl(tag = 'div') {
    return {
        tagName: tag.toUpperCase(),
        style: {},
        dataset: {},
        textContent: '',
        disabled: false,
        href: '',
        download: '',
        clientWidth: 200,
        clientHeight: 100,
        removed: false,
        clicked: false,
        children: [],
        appendChild(c) { this.children.push(c); return c; },
        click() { this.clicked = true; },
        remove() { this.removed = true; }
    };
}

// ============================================================================
// 1. LctPdfRenderer (pdf/renderer.js)
// ============================================================================
console.log('1. LctPdfRenderer:');
{
    const doc = {
        createElement(tag) {
            if (tag === 'canvas') {
                return {
                    width: 0,
                    height: 0,
                    getContext() {
                        return {
                            font: '',
                            measureText(t) { return { width: String(t).length * 8 }; },
                            fillStyle: '',
                            fillRect() {},
                            drawImage() {},
                            getImageData() { return { data: [255, 255, 255, 255] }; }
                        };
                    }
                };
            }
            return makeEl(tag);
        }
    };
    const ctx = {
        window: null,
        document: doc,
        console,
        Math,
        Number,
        String,
        Array,
        Promise,
        devicePixelRatio: 1
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('pdf/renderer.js'), ctx, { filename: 'pdf/renderer.js' });
    const R = ctx.LctPdfRenderer;

    check('LctPdfRenderer exposes expected API',
        !!R && typeof R.FONT === 'string'
        && typeof R.configure === 'function'
        && typeof R.measureWith === 'function'
        && typeof R.renderPageToCanvas === 'function'
        && typeof R.renderPageThumbnail === 'function'
        && typeof R.setupObserver === 'function'
        && typeof R.markUnrendered === 'function'
        && typeof R.renderVisible === 'function'
        && typeof R.renderPage === 'function'
        && typeof R.sampleBg === 'function'
        && typeof R.layoutOverlay === 'function');

    // sampleBg: zero-sized canvas fallback
    const zeroRes = R.sampleBg({}, { width: 0, height: 0 }, { width: 100, height: 100 }, { x0: 0, x1: 10, top: 20, bottom: 10 });
    check('sampleBg falls back to white/#111 for zero-sized canvas',
        zeroRes.bg === '#ffffff' && zeroRes.color === '#111', zeroRes);

    // sampleBg: picks lightest corner (light bg -> #111)
    {
        const corners = [
            [10, 10, 10, 255],
            [240, 240, 240, 255],
            [50, 50, 50, 255],
            [20, 20, 20, 255]
        ];
        let idx = 0;
        const fakeCtx = { getImageData: () => ({ data: corners[idx++ % corners.length] }) };
        const res = R.sampleBg(fakeCtx, { width: 100, height: 100 }, { width: 100, height: 100 }, { x0: 10, x1: 90, top: 90, bottom: 10 });
        check('sampleBg picks lightest corner and chooses dark ink on light bg',
            res.bg === 'rgb(240,240,240)' && res.color === '#111', res);
    }

    // sampleBg: dark background -> #f5f5f5
    {
        const fakeCtx = { getImageData: () => ({ data: [15, 20, 25, 255] }) };
        const res = R.sampleBg(fakeCtx, { width: 100, height: 100 }, { width: 100, height: 100 }, { x0: 10, x1: 90, top: 90, bottom: 10 });
        check('sampleBg chooses light ink (#f5f5f5) on dark bg',
            res.bg === 'rgb(15,20,25)' && res.color === '#f5f5f5', res);
    }

    // layoutOverlay
    {
        const fitCalls = [];
        const state = {
            mode: 'bilingual',
            scale: 1,
            pages: [{ rendered: true }, { rendered: true }],
            observer: null
        };
        R.configure({
            state,
            Layout: {
                fitText(measure, text, bw, bh, startSize, minSize, lineHeight) {
                    fitCalls.push({ text, bw, bh, startSize, minSize, lineHeight });
                    return { size: 12, lineHeight: 1.2, lines: ['訳文行1', '訳文行2'] };
                }
            },
            dbg() {}
        });

        const pendingBox = makeEl();
        const noBboxBox = makeEl();
        const doneBox = makeEl();
        const pageObj = {
            vp: { width: 400, height: 600 },
            canvasWrap: { clientWidth: 800 },
            canvas: { width: 800, height: 1200 },
            ctx: { getImageData: () => ({ data: [250, 250, 250, 255] }) },
            paras: [
                { box: pendingBox, trans: { dataset: { state: 'pending' }, textContent: '' }, bbox: { x0: 0, x1: 100, top: 100, bottom: 50 }, fontSize: 10 },
                { box: noBboxBox, trans: { dataset: { state: 'done' }, textContent: 'abc' }, bbox: null, fontSize: 10 },
                { box: doneBox, trans: { dataset: { state: 'done' }, textContent: 'こんにちは' }, bbox: { x0: 10, x1: 210, top: 500, bottom: 400 }, fontSize: 10 }
            ]
        };

        R.layoutOverlay(pageObj);
        check('layoutOverlay is a no-op when state.mode !== "overlay"',
            fitCalls.length === 0 && doneBox.style.display === undefined);

        state.mode = 'overlay';
        R.layoutOverlay(pageObj);
        check('layoutOverlay hides pending and bbox-less boxes',
            pendingBox.style.display === 'none' && noBboxBox.style.display === 'none');
        check('layoutOverlay lays out done box via Layout.fitText',
            fitCalls.length === 1
            && fitCalls[0].text === 'こんにちは'
            && fitCalls[0].startSize === 20
            && doneBox.style.display === 'block'
            && doneBox.style.fontSize === '12px'
            && doneBox.style.lineHeight === '1.2'
            && doneBox.textContent === '訳文行1\n訳文行2',
            { fitCalls, style: doneBox.style, text: doneBox.textContent });

        R.markUnrendered();
        check('markUnrendered resets rendered flag on all pages',
            state.pages.every(p => p.rendered === false));
    }
}

// ============================================================================
// 2. LctPdfTranslateRunner (pdf/translate-runner.js)
// ============================================================================
console.log('2. LctPdfTranslateRunner:');
{
    function makeRunnerHarness({ translateImpl, settings = { selectedModel: 'm1', targetLanguage: 'ja', sourceLanguage: 'en' } } = {}) {
        const banners = [];
        let hiddenBanners = 0;
        const progressTexts = [];
        const laidOut = [];
        const searchRuns = [];
        let progressUpdates = 0;

        const makeRef = (key, text, page) => ({
            key,
            page,
            orig: { textContent: text },
            trans: { textContent: '', dataset: { state: 'pending' } },
            box: { dataset: { state: 'pending' } }
        });

        const page1 = { i: 1, paras: [] };
        const r1 = makeRef('1:0', 'Hello', page1);
        const r2 = makeRef('1:1', 'World', page1);
        page1.paras.push(r1, r2);

        const state = {
            pages: [page1],
            paraMap: new Map([['1:0', r1], ['1:1', r2]]),
            totalParas: 2,
            translating: false,
            ocrRunning: false,
            generation: 0,
            consecutiveFailures: 0,
            llmFailBanner: false,
            searchQuery: 'Hel'
        };

        const ctx = {
            window: null,
            console,
            Set,
            Map,
            Array,
            String,
            Promise,
            LctTranslateClient: {
                translate: translateImpl || (async () => ({
                    translations: [
                        { id: '1:0', text: 'こんにちは' },
                        { id: '1:1', error: 'bad item' }
                    ]
                }))
            }
        };
        ctx.window = ctx;
        ctx.globalThis = ctx;
        vm.createContext(ctx);
        vm.runInContext(read('pdf/translate-runner.js'), ctx, { filename: 'pdf/translate-runner.js' });
        const Runner = ctx.LctPdfTranslateRunner;

        Runner.configure({
            state,
            Helpers: {
                pickNextChunk(pages, _anchor, limit, attempted = new Set()) {
                    const out = [];
                    for (const p of pages) {
                        for (const para of p.paras) {
                            if (para.state === 'pending' && !attempted.has(para.key)) {
                                out.push({ key: para.key, text: para.text });
                                if (out.length >= limit) return out;
                            }
                        }
                    }
                    return out;
                }
            },
            OcrViewer: { async ensureOcrPages() {} },
            Search: { runSearch: (q, opts) => searchRuns.push({ q, opts }) },
            Renderer: { layoutOverlay: (pg) => laidOut.push(pg.i) },
            browserAPI: { runtime: { sendMessage: async () => ({}) } },
            hasExt: true,
            dbg() {},
            showBanner: (kind, msg) => banners.push({ kind, msg }),
            hideBanner: () => { hiddenBanners++; },
            getSettings: async () => settings,
            toHelperPages: () => state.pages.map(p => ({
                pageNumber: p.i,
                paras: p.paras.map(r => ({ key: r.key, text: r.orig.textContent, state: r.trans.dataset.state }))
            })),
            getAnchorPageNumber: () => 1,
            updateProgressUI: () => { progressUpdates++; },
            setProgressText: (t) => progressTexts.push(t)
        });

        return { Runner, state, r1, r2, banners, getHiddenBanners: () => hiddenBanners, progressTexts, laidOut, searchRuns, getProgressUpdates: () => progressUpdates };
    }

    // Early return while translating / ocrRunning
    {
        let called = false;
        const h = makeRunnerHarness({ translateImpl: async () => { called = true; return { translations: [] }; } });
        h.state.translating = true;
        await h.Runner.startTranslation();
        h.state.translating = false;
        h.state.ocrRunning = true;
        await h.Runner.startTranslation();
        check('startTranslation returns early when translating or ocrRunning', !called);
    }

    // Missing model error banner
    {
        const h = makeRunnerHarness({ settings: { selectedModel: '' } });
        await h.Runner.startTranslation();
        check('startTranslation shows error banner when no model is selected',
            h.banners.length === 1 && h.banners[0].kind === 'error', h.banners);
    }

    // Normal chunk + partial error
    {
        const h = makeRunnerHarness();
        await h.Runner.startTranslation();
        check('startTranslation updates successful item to done and triggers layoutOverlay',
            h.r1.trans.textContent === 'こんにちは'
            && h.r1.trans.dataset.state === 'done'
            && h.r1.box.dataset.state === 'done'
            && h.laidOut.includes(1));
        check('startTranslation keeps original and marks error on partial failure',
            h.r2.trans.textContent === 'World'
            && h.r2.trans.dataset.state === 'error'
            && h.r2.box.dataset.state === 'error');
        check('startTranslation refreshes search results and resets translating flag',
            h.searchRuns.length >= 1 && h.searchRuns[0].q === 'Hel' && h.state.translating === false);
    }

    // Two consecutive all-failure chunks -> error banner, then success hides it
    {
        const h = makeRunnerHarness();
        const r3 = { key: '1:2', page: h.state.pages[0], orig: { textContent: 'C' }, trans: { textContent: '', dataset: { state: 'pending' } }, box: { dataset: { state: 'pending' } } };
        h.state.pages[0].paras.push(r3);
        h.state.paraMap.set('1:2', r3);
        h.state.totalParas = 3;
        let callCount = 0;
        const origCtx = h.Runner;
        // Re-run with custom translate stub that fails two single-item chunks then succeeds on 3rd.
        const h2 = makeRunnerHarness({
            translateImpl: async (_send, items) => {
                callCount++;
                if (callCount <= 2) return null;
                return { translations: items.map(it => ({ id: it.id, text: 'OK:' + it.text })) };
            }
        });
        const p2 = h2.state.pages[0];
        const r3b = { key: '1:2', page: p2, orig: { textContent: 'Third' }, trans: { textContent: '', dataset: { state: 'pending' } }, box: { dataset: { state: 'pending' } } };
        p2.paras.push(r3b);
        h2.state.paraMap.set('1:2', r3b);
        h2.state.totalParas = 3;
        // Override Helpers.pickNextChunk via a fresh configure? Simpler: check via consecutiveFailures banner directly.
        await origCtx.startTranslation();
        h2.Runner.configure({
            state: h2.state,
            Helpers: {
                pickNextChunk(pages, _anchor, _limit, attempted = new Set()) {
                    for (const p of pages) {
                        for (const para of p.paras) {
                            if (para.state === 'pending' && !attempted.has(para.key)) {
                                return [{ key: para.key, text: para.text }];
                            }
                        }
                    }
                    return [];
                }
            },
            OcrViewer: { async ensureOcrPages() {} },
            Search: null,
            Renderer: { layoutOverlay() {} },
            browserAPI: { runtime: { sendMessage: async () => ({}) } },
            hasExt: true,
            dbg() {},
            showBanner: (kind, msg) => h2.banners.push({ kind, msg }),
            hideBanner: () => { h2.state._hid = (h2.state._hid || 0) + 1; },
            getSettings: async () => ({ selectedModel: 'm1', targetLanguage: 'ja', sourceLanguage: 'en' }),
            toHelperPages: () => h2.state.pages.map(p => ({
                pageNumber: p.i,
                paras: p.paras.map(r => ({ key: r.key, text: r.orig.textContent, state: r.trans.dataset.state }))
            })),
            getAnchorPageNumber: () => 1,
            updateProgressUI() {},
            setProgressText() {}
        });
        await h2.Runner.startTranslation();
        check('two consecutive failed chunks show LLM banner and later success hides it',
            h2.banners.some(b => b.kind === 'error' && b.msg.includes('ローカル LLM'))
            && h2.state._hid === 1
            && h2.state.llmFailBanner === false,
            { banners: h2.banners, hid: h2.state._hid, flag: h2.state.llmFailBanner });
    }

    // cancelTranslation ignores stale in-flight response
    {
        let resolveFlight;
        let markStarted;
        const started = new Promise(res => { markStarted = res; });
        const h = makeRunnerHarness({
            translateImpl: () => new Promise(res => {
                resolveFlight = res;
                markStarted();
            })
        });
        const p = h.Runner.startTranslation();
        await started;
        h.Runner.cancelTranslation();
        check('cancelTranslation bumps generation, clears translating, updates progress text',
            h.state.generation === 2 && h.state.translating === false && h.progressTexts.includes('キャンセルしました'));
        resolveFlight({ translations: [{ id: '1:0', text: 'STALE' }] });
        await p;
        check('stale in-flight response is ignored after cancelTranslation',
            h.r1.trans.textContent === '' && h.r1.trans.dataset.state === 'pending');
    }

    // pageRange, saveProgress callback, and LctTranslateClient.cancel wiring
    {
        const cancelledIds = [];
        let savedCalls = 0;
        let receivedAllowed = null;
        let resolveFlight;
        let markStarted;
        const started = new Promise(res => { markStarted = res; });
        const sentOpts = [];

        const page1 = { i: 1, paras: [] };
        const page2 = { i: 2, paras: [] };
        const r1 = { key: '1:0', page: page1, orig: { textContent: 'P1' }, trans: { textContent: '', dataset: { state: 'pending' } }, box: { dataset: { state: 'pending' } } };
        const r2 = { key: '2:0', page: page2, orig: { textContent: 'P2' }, trans: { textContent: '', dataset: { state: 'pending' } }, box: { dataset: { state: 'pending' } } };
        page1.paras.push(r1);
        page2.paras.push(r2);

        const state = {
            pages: [page1, page2],
            paraMap: new Map([['1:0', r1], ['2:0', r2]]),
            totalParas: 2,
            pageRange: new Set([1]),
            translating: false,
            ocrRunning: false,
            generation: 0,
            consecutiveFailures: 0,
            llmFailBanner: false,
            searchQuery: ''
        };

        const ctx = {
            window: null,
            console,
            Set, Map, Array, String, Number, Math, Date, Promise,
            LctTranslateClient: {
                translate: async (_send, items, opts) => {
                    sentOpts.push(opts);
                    return { translations: items.map(it => ({ id: it.id, text: 'TR:' + it.text })) };
                },
                cancel: async (_send, id) => {
                    cancelledIds.push(id);
                    return true;
                }
            }
        };
        ctx.window = ctx;
        ctx.globalThis = ctx;
        vm.createContext(ctx);
        vm.runInContext(read('pdf/translate-runner.js'), ctx, { filename: 'pdf/translate-runner.js' });
        const Runner = ctx.LctPdfTranslateRunner;

        Runner.configure({
            state,
            Helpers: {
                pickNextChunk(pages, _anchor, _limit, attempted = new Set(), allowedPages = null) {
                    receivedAllowed = allowedPages;
                    const out = [];
                    for (const pg of pages) {
                        if (allowedPages && !allowedPages.has(pg.pageNumber)) continue;
                        for (const para of pg.paras) {
                            if (para.state === 'pending' && !attempted.has(para.key)) out.push({ key: para.key, text: para.text });
                        }
                    }
                    return out;
                }
            },
            OcrViewer: null,
            Search: null,
            Renderer: { layoutOverlay() {} },
            browserAPI: { runtime: { sendMessage: async () => ({}) } },
            hasExt: true,
            dbg() {},
            showBanner() {},
            hideBanner() {},
            getSettings: async () => ({ selectedModel: 'm1', targetLanguage: 'ja', sourceLanguage: 'en' }),
            toHelperPages: () => state.pages.map(pg => ({
                pageNumber: pg.i,
                paras: pg.paras.map(r => ({ key: r.key, text: r.orig.textContent, state: r.trans.dataset.state }))
            })),
            getAnchorPageNumber: () => 1,
            updateProgressUI() {},
            setProgressText() {},
            saveProgress: async () => { savedCalls++; }
        });

        await Runner.startTranslation();
        check('startTranslation passes state.pageRange to pickNextChunk and calls saveProgress',
            receivedAllowed === state.pageRange
            && r1.trans.textContent === 'TR:P1'
            && r2.trans.dataset.state === 'pending'
            && savedCalls === 1
            && typeof sentOpts[0].requestId === 'string',
            { savedCalls, r2State: r2.trans.dataset.state, opts: sentOpts[0] });

        // Test cancel forwards active requestId
        r1.trans.dataset.state = 'pending';
        r1.trans.textContent = '';
        ctx.LctTranslateClient.translate = () => new Promise(res => {
            resolveFlight = res;
            markStarted();
        });
        const pendingRun = Runner.startTranslation();
        await started;
        Runner.cancelTranslation();
        resolveFlight({ translations: [{ id: '1:0', text: 'STALE' }] });
        await pendingRun;
        check('cancelTranslation forwards active requestId to LctTranslateClient.cancel',
            cancelledIds.length === 1 && typeof cancelledIds[0] === 'string',
            cancelledIds);
    }
}

// ============================================================================
// 3. LctPdfExport (pdf/export.js)
// ============================================================================
console.log('3. LctPdfExport:');
{
    function makeExportHarness({ formatText = 'hello', buildPdfThrow = false, cancelDuringExport = false } = {}) {
        const downloads = [];
        const revoked = [];
        const banners = [];
        const progressTexts = [];
        const exportBtn = makeEl('button');
        const createdLinks = [];

        const state = {
            doc: { numPages: 1 },
            settings: { targetLanguage: 'ja' },
            meta: { name: 'sample.pdf' },
            generation: 1,
            pages: [{
                vp: { width: 100, height: 100 },
                page: { getViewport: ({ scale }) => ({ width: 100 * scale, height: 100 * scale }) },
                paras: [{
                    bbox: { x0: 10, x1: 90, top: 80, bottom: 20 },
                    fontSize: 10,
                    trans: { dataset: { state: 'done' }, textContent: 'テスト' }
                }]
            }]
        };

        const ctx = {
            window: null,
            document: {
                body: { appendChild(el) { createdLinks.push(el); } },
                createElement(tag) {
                    const el = makeEl(tag);
                    if (tag === 'a') {
                        const origClick = el.click.bind(el);
                        el.click = () => { origClick(); downloads.push({ href: el.href, download: el.download }); };
                    }
                    return el;
                }
            },
            Blob: class FakeBlob {
                constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; }
            },
            URL: {
                createObjectURL: () => 'blob:fake-url',
                revokeObjectURL: (u) => revoked.push(u)
            },
            Uint8Array,
            Promise,
            setTimeout: (fn) => { fn(); return 0; },
            console
        };
        ctx.window = ctx;
        ctx.globalThis = ctx;
        vm.createContext(ctx);
        vm.runInContext(read('pdf/export.js'), ctx, { filename: 'pdf/export.js' });
        const Export = ctx.LctPdfExport;

        const fakeCanvas = {
            width: 200,
            height: 200,
            getContext() {
                return {
                    fillStyle: '',
                    font: '',
                    textBaseline: '',
                    fillRect() {},
                    fillText() {}
                };
            },
            toBlob(cb) {
                if (cancelDuringExport) state.generation++;
                cb({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
            }
        };

        Export.configure({
            state,
            Helpers: {
                formatPagesAsText: () => formatText,
                buildExportFilename: (name, lang, ext) => `${name.replace(/\.pdf$/i, '')}-${lang}.${ext}`
            },
            Layout: {
                fitText: () => ({ size: 10, lineHeight: 1.2, lines: ['テスト'] })
            },
            PdfWrite: {
                buildPdfFromImages(pages) {
                    if (buildPdfThrow) throw new Error('write boom');
                    return new Uint8Array(pages.length);
                }
            },
            Renderer: {
                FONT: 'sans-serif',
                measureWith: () => (t) => String(t).length * 8,
                renderPageToCanvas: async () => fakeCanvas,
                sampleBg: () => ({ bg: '#ffffff', color: '#111' })
            },
            hasExt: true,
            $: (id) => (id === 'pdfExportBtn' ? exportBtn : null),
            getSettings: async () => state.settings,
            toHelperPages: () => [],
            showBanner: (kind, msg) => banners.push({ kind, msg }),
            setProgressText: (t) => progressTexts.push(t)
        });

        return { Export, state, exportBtn, downloads, revoked, banners, progressTexts, createdLinks };
    }

    // exportTxt: empty text
    {
        const h = makeExportHarness({ formatText: '' });
        await h.Export.exportTxt();
        check('exportTxt shows info banner and does not download when text is empty',
            h.banners.length === 1 && h.banners[0].kind === 'info' && h.downloads.length === 0);
    }

    // exportHtml: empty HTML shows info banner and does not download
    {
        const h = makeExportHarness({ formatText: '' });
        h.Export.configure({
            state: h.state,
            Helpers: {
                formatPagesAsText: () => '',
                formatPagesAsMarkdown: () => '',
                formatPagesAsHtml: () => '',
                buildExportFilename: (n, l, e) => `${n}-${l}.${e}`
            },
            Layout: { fitText: () => ({ size: 10, lineHeight: 1.2, lines: [] }) },
            PdfWrite: { buildPdfFromImages: () => new Uint8Array([1]) },
            Renderer: { FONT: 'sans-serif', measureWith: () => () => 8, renderPageToCanvas: async () => ({}), sampleBg: () => ({ bg: '#fff', color: '#111' }) },
            hasExt: true,
            $: () => h.exportBtn,
            getSettings: async () => h.state.settings,
            toHelperPages: () => [],
            showBanner: (k, m) => h.banners.push({ kind: k, msg: m }),
            setProgressText: t => h.progressTexts.push(t)
        });
        await h.Export.exportHtml();
        check('exportHtml shows info banner and does not download when empty',
            h.banners.length === 1 && h.banners[0].kind === 'info' && h.downloads.length === 0,
            { banners: h.banners, downloads: h.downloads });
    }

    // exportTxt: non-empty text
    {
        const h = makeExportHarness({ formatText: '原文\n訳文' });
        await h.Export.exportTxt();
        check('exportTxt downloads txt with buildExportFilename and revokes URL',
            h.downloads.length === 1
            && h.downloads[0].download === 'sample-ja.txt'
            && h.revoked.includes('blob:fake-url')
            && h.progressTexts.includes('テキストを保存しました'),
            { downloads: h.downloads, revoked: h.revoked, progressTexts: h.progressTexts });
    }

    // exportPdf: normal flow
    {
        const h = makeExportHarness();
        await h.Export.exportPdf();
        check('exportPdf writes PDF, downloads with buildExportFilename, and re-enables button',
            h.downloads.length === 1
            && h.downloads[0].download === 'sample-ja.pdf'
            && h.exportBtn.disabled === false
            && h.progressTexts.some(t => t.includes('1 ページ')),
            { downloads: h.downloads, disabled: h.exportBtn.disabled, progressTexts: h.progressTexts });
    }

    // exportPdf: cancelled before any page completed
    {
        const h = makeExportHarness();
        h.state.pages = [{
            vp: { width: 100, height: 100 },
            page: { getViewport: ({ scale }) => ({ width: 100 * scale, height: 100 * scale }) },
            paras: []
        }];
        const origGen = h.state.generation;
        h.Export.configure({
            state: h.state,
            Helpers: {
                formatPagesAsText: () => '',
                buildExportFilename: (n, l, e) => `${n}-${l}.${e}`
            },
            Layout: { fitText: () => ({ size: 10, lineHeight: 1.2, lines: [] }) },
            PdfWrite: { buildPdfFromImages: () => new Uint8Array([1]) },
            Renderer: {
                FONT: 'sans-serif',
                measureWith: () => () => 8,
                renderPageToCanvas: async () => { h.state.generation = origGen + 1; return {}; },
                sampleBg: () => ({ bg: '#fff', color: '#111' })
            },
            hasExt: true,
            $: () => h.exportBtn,
            getSettings: async () => h.state.settings,
            toHelperPages: () => [],
            showBanner: (k, m) => h.banners.push({ kind: k, msg: m }),
            setProgressText: (t) => h.progressTexts.push(t)
        });
        await h.Export.exportPdf();
        check('exportPdf cancels cleanly and re-enables button when generation changes',
            h.downloads.length === 0
            && h.exportBtn.disabled === false
            && h.progressTexts.includes('PDF 作成をキャンセルしました'));
    }

    // exportPdf: error handling
    {
        const h = makeExportHarness({ buildPdfThrow: true });
        await h.Export.exportPdf();
        check('exportPdf shows error banner and re-enables button on failure',
            h.banners.some(b => b.kind === 'error' && b.msg.includes('write boom'))
            && h.exportBtn.disabled === false
            && h.progressTexts.includes('PDF 作成失敗'));
    }

    // exportMd, exportHtml, pageRange filtering, and lightweight scale (>50 pages)
    {
        const h = makeExportHarness({ formatText: 'unused' });
        const scalesSeen = [];
        h.Export.configure({
            state: h.state,
            Helpers: {
                formatPagesAsText: () => 'TXT',
                formatPagesAsMarkdown: () => '## ページ 1\n\nテスト',
                formatPagesAsHtml: () => '<html><body>テスト</body></html>',
                buildExportFilename: (n, l, e) => `${n.replace(/\.pdf$/i, '')}-${l}.${e}`
            },
            Layout: { fitText: () => ({ size: 10, lineHeight: 1.2, lines: ['テスト'] }) },
            PdfWrite: { buildPdfFromImages: pages => new Uint8Array(pages.length) },
            Renderer: {
                FONT: 'sans-serif',
                measureWith: () => () => 8,
                renderPageToCanvas: async (_p, vp) => {
                    scalesSeen.push(vp.width / 100);
                    return {
                        width: vp.width, height: vp.height,
                        getContext: () => ({ fillStyle: '', font: '', textBaseline: '', fillRect() {}, fillText() {} }),
                        toBlob: cb => cb({ arrayBuffer: async () => new Uint8Array([1]).buffer })
                    };
                },
                sampleBg: () => ({ bg: '#fff', color: '#111' })
            },
            hasExt: true,
            $: () => h.exportBtn,
            getSettings: async () => h.state.settings,
            toHelperPages: () => [],
            showBanner: (k, m) => h.banners.push({ kind: k, msg: m }),
            setProgressText: t => h.progressTexts.push(t)
        });

        await h.Export.exportMd();
        await h.Export.exportHtml();
        check('exportMd and exportHtml download .md and .html files',
            h.downloads.some(d => d.download === 'sample-ja.md')
            && h.downloads.some(d => d.download === 'sample-ja.html'),
            h.downloads);

        h.state.pages = Array.from({ length: 52 }, (_, idx) => ({
            i: idx + 1,
            vp: { width: 100, height: 100 },
            page: { getViewport: ({ scale }) => ({ width: 100 * scale, height: 100 * scale }) },
            paras: []
        }));
        h.state.pageRange = null;
        await h.Export.exportPdf();
        check('exportPdf uses lightweight scale 1.5 when exporting > 50 pages',
            scalesSeen.length === 52 && scalesSeen[0] === 1.5,
            { count: scalesSeen.length, firstScale: scalesSeen[0] });

        scalesSeen.length = 0;
        h.state.pageRange = new Set([1, 3]);
        await h.Export.exportPdf();
        check('exportPdf filters pages by state.pageRange and uses scale 2 for <=50 pages',
            scalesSeen.length === 2 && scalesSeen[0] === 2,
            { count: scalesSeen.length, firstScale: scalesSeen[0] });
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
