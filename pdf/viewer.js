/**
 * PDF translation viewer — canvas-first.
 *
 * Renders every page as the real PDF (white sheet on a gray desk) and overlays
 * the Japanese translation at each paragraph's original position, so the result
 * looks like the original document. Three modes (localStorage.pdfViewMode):
 *   overlay    original layout with Japanese painted over the text (default)
 *   original   the original PDF only
 *   bilingual  original page + a flowing original/translation text block below
 *
 * "訳 PDF を保存" exports a PDF with the Japanese painted onto each page
 * (dependency-free JPEG-per-page writer, pdf/pdf-write.js).
 *
 * Debug: localStorage.lctPdfDebug = '1'.
 */
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

const browserAPI = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);
const hasExt = !!(browserAPI && browserAPI.runtime && browserAPI.runtime.id);
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const P = window.LctPdfParagraphs;
const Ocr = window.LctPdfOcr;
const Layout = window.LctPdfLayout;
const PdfWrite = window.LctPdfWrite;
const Helpers = window.LctPdfViewerHelpers;
const Nav = window.LctPdfNavigation;
const Sidebar = window.LctPdfSidebar;
const Search = window.LctPdfSearch;
const OcrViewer = window.LctPdfOcrViewer;
const Renderer = window.LctPdfRenderer;
const TranslateRunner = window.LctPdfTranslateRunner;
const Export = window.LctPdfExport;
const store = window.LctPdfStore;
const $ = id => document.getElementById(id);
const dbg = (...a) => { if (localStorage.getItem('lctPdfDebug') === '1') console.log('[pdf-viewer]', ...a); };

const MODE_KEY = 'pdfViewMode';
const THEME_KEY = 'pdfTheme';
const MAX_PDF_BYTES = 250 * 1024 * 1024;
const AUTO_START_MAX_PAGES = 50;
const MODES = ['overlay', 'original', 'bilingual'];

const state = {
    doc: null,
    pdfHash: '',
    ocrRunning: false,
    meta: { name: '', url: '' },
    pages: [],
    paraMap: new Map(),
    totalParas: 0,
    pageRange: null,
    translating: false,
    generation: 0,
    consecutiveFailures: 0,
    llmFailBanner: false,
    settings: null,
    mode: 'overlay',
    scale: 1,
    currentPage: 1,
    memoryOnly: false,
    sidebar: null,
    scrollTicking: false,
    redirected: false,
    observer: null,
    resizeTimer: null,
    searchQuery: '',
    searchMatches: [],
    searchIndex: -1
};

if (Renderer) {
    Renderer.configure({
        state,
        Layout,
        dbg
    });
}

if (Search) {
    Search.configure({
        state,
        $,
        helpers: Helpers,
        toHelperPages,
        syncLayoutOffsets,
        renderPage: p => Renderer.renderPage(p)
    });
}

if (OcrViewer) {
    OcrViewer.configure({
        state,
        Ocr,
        paragraphs: P,
        store,
        browserAPI,
        hasExt,
        dbg,
        $,
        showBanner,
        getSettings,
        renderPageToCanvas: (page, vp, opts) => Renderer.renderPageToCanvas(page, vp, opts),
        createParaRef,
        applyMode,
        getAnchorPageNumber,
        setProgressText,
        updateProgressUI
    });
}

if (TranslateRunner) {
    TranslateRunner.configure({
        state,
        Helpers,
        OcrViewer,
        Search,
        Renderer,
        browserAPI,
        hasExt,
        dbg,
        showBanner,
        hideBanner,
        getSettings,
        toHelperPages,
        getAnchorPageNumber,
        updateProgressUI,
        setProgressText,
        saveProgress
    });
}

if (Export) {
    Export.configure({
        state,
        Helpers,
        Layout,
        PdfWrite,
        Renderer,
        hasExt,
        $,
        getSettings,
        toHelperPages,
        showBanner,
        setProgressText
    });
}

init();

async function init() {
    applyStoredPrefs();
    setupToolbar();
    setupDropzone();
    window.addEventListener('unhandledrejection', e => {
        showBanner('error', 'エラー: ' + ((e.reason && e.reason.message) || e.reason));
    });
    const params = new URLSearchParams(location.search);
    const errParam = params.get('error');
    if (errParam) showBanner('error', errParam);

    const redirectUrl = Nav ? Nav.extractRedirectUrl(location.search) : null;
    if (redirectUrl) {
        await handleRedirectLanding(redirectUrl);
        return;
    }

    const id = params.get('id');
    const redirected = params.get('redirected') === '1';
    if (!id) { showEmpty(); return; }
    try {
        const rec = await store.loadPdf(id);
        if (!rec) { showBanner('error', 'PDF が見つかりません。もう一度開いてください。'); showEmpty(); return; }
        await openDoc(rec.bytes, { name: rec.name || '', url: rec.url || '', redirected });
    } catch (e) {
        showBanner('error', 'PDF を読み込めませんでした: ' + (e && e.message || e));
        showEmpty();
    }
}

function applyStoredPrefs() {
    let mode = localStorage.getItem(MODE_KEY);
    if (mode === 'replace') mode = 'overlay';            // legacy migration
    if (mode === 'side-by-side') mode = 'bilingual';
    if (!MODES.includes(mode)) mode = 'overlay';
    state.mode = mode;
    applyMode(mode, true);
    applyTheme(localStorage.getItem(THEME_KEY) || 'auto', true);
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------
function setupToolbar() {
    document.querySelectorAll('.pdf-mode-switch button').forEach(btn => {
        btn.addEventListener('click', () => applyMode(btn.dataset.mode, false));
    });
    $('zoomIn').addEventListener('click', () => setScale(state.scale + 0.25));
    $('zoomOut').addEventListener('click', () => setScale(state.scale - 0.25));
    $('themeToggle').addEventListener('click', () => {
        applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', false);
    });
    $('openPdfBtn').addEventListener('click', () => $('pdfFileInput').click());
    $('pdfStartBtn').addEventListener('click', () => TranslateRunner.startTranslation());
    $('pdfCancelBtn').addEventListener('click', () => TranslateRunner.cancelTranslation());
    $('pdfExportTxtBtn').addEventListener('click', () => Export.exportTxt());
    $('pdfExportMdBtn').addEventListener('click', () => Export.exportMd());
    $('pdfExportHtmlBtn').addEventListener('click', () => Export.exportHtml());
    $('pdfExportBtn').addEventListener('click', () => Export.exportPdf());
    const rangeInput = $('pdfPageRange');
    if (rangeInput) {
        rangeInput.addEventListener('input', () => {
            if (!Helpers || typeof Helpers.parsePageRange !== 'function') return;
            const parsed = Helpers.parsePageRange(rangeInput.value, state.pages.length || Infinity);
            rangeInput.classList.toggle('invalid', !parsed.ok);
            if (parsed.ok) {
                state.pageRange = parsed.set;
                updateProgressUI();
            }
        });
    }
    $('pdfOriginalLink').addEventListener('click', e => {
        if (!hasExt || !state.meta.url || !/^https?:/i.test(state.meta.url)) return;
        e.preventDefault();
        openOriginalInBrowser(state.meta.url, { sameTab: false });
    });
    setupSidebar();
    setupPageNav();
    if (Search) Search.setupSearch();
    syncLayoutOffsets();
    window.addEventListener('resize', () => {
        clearTimeout(state.resizeTimer);
        state.resizeTimer = setTimeout(() => {
            syncLayoutOffsets();
            Renderer.markUnrendered();
            Renderer.renderVisible();
        }, 200);
    });
}

function syncLayoutOffsets() {
    const toolbar = document.querySelector('.pdf-toolbar');
    const bar = $('pdfSearchBar');
    if (toolbar && bar && !bar.hidden && Search) Search.syncSearchBarOffset();
    const toolbarH = toolbar ? toolbar.offsetHeight : 0;
    const searchH = (bar && !bar.hidden) ? bar.offsetHeight : 0;
    const total = toolbarH + searchH;
    document.documentElement.style.setProperty('--pdf-header-offset', total + 'px');
    document.documentElement.style.setProperty('--pdf-scroll-offset', (total + 12) + 'px');
}

function setupSidebar() {
    if (!Sidebar) return;
    state.sidebar = Sidebar.createSidebar({
        els: {
            sidebar: $('pdfSidebar'),
            toggleBtn: $('pdfSidebarToggle'),
            closeBtn: $('pdfSidebarClose'),
            tabOutline: $('pdfTabOutline'),
            tabThumbs: $('pdfTabThumbnails'),
            outlinePanel: $('pdfOutlinePanel'),
            thumbPanel: $('pdfThumbPanel')
        },
        onSelectPage: pageNum => goToPage(pageNum),
        onToggle: () => {
            Renderer.markUnrendered();
            Renderer.renderVisible();
        },
        renderThumbnail: (pageObj, canvas, width, height) => Renderer.renderPageThumbnail(pageObj, canvas, width, height)
    });
}

function setupPageNav() {
    const input = $('pdfPageInput');
    $('pdfPagePrev').addEventListener('click', () => goToPage(state.currentPage - 1));
    $('pdfPageNext').addEventListener('click', () => goToPage(state.currentPage + 1));

    const commitInput = () => {
        if (!state.pages.length || !Nav) return;
        const parsed = Nav.parsePageJump(input.value, state.pages.length);
        if (parsed === null) {
            input.value = String(state.currentPage);
            return;
        }
        goToPage(parsed);
    };

    input.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            commitInput();
            input.blur();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            input.value = String(state.currentPage);
            input.blur();
        }
    });
    input.addEventListener('change', commitInput);
    input.addEventListener('blur', () => {
        if (state.pages.length && input.value.trim() !== String(state.currentPage)) {
            commitInput();
        }
    });
    input.addEventListener('focus', () => input.select());

    window.addEventListener('scroll', () => {
        if (!state.doc || !state.pages.length || state.scrollTicking) return;
        state.scrollTicking = true;
        requestAnimationFrame(() => {
            state.scrollTicking = false;
            if (!state.doc || !state.pages.length) return;
            const anchor = getAnchorPageNumber();
            if (anchor !== state.currentPage) updateCurrentPageUI(anchor);
        });
    }, { passive: true });
}

function updateCurrentPageUI(pageNum) {
    const total = state.pages.length;
    if (!total) return;
    const n = Math.min(total, Math.max(1, Math.floor(Number(pageNum) || 1)));
    state.currentPage = n;
    $('pdfPagePrev').disabled = n <= 1;
    $('pdfPageNext').disabled = n >= total;
    const input = $('pdfPageInput');
    if (document.activeElement !== input) {
        input.value = String(n);
    }
    if (state.sidebar) state.sidebar.setActivePage(n);
}

function goToPage(pageNumber, { behavior = 'smooth' } = {}) {
    const total = state.pages.length;
    if (!total) return;
    const n = Math.min(total, Math.max(1, Math.floor(Number(pageNumber) || 1)));
    const pageObj = state.pages[n - 1];
    if (!pageObj) return;
    Renderer.renderPage(pageObj);
    if (pageObj.el && typeof pageObj.el.scrollIntoView === 'function') {
        pageObj.el.scrollIntoView({ behavior, block: 'start' });
    }
    updateCurrentPageUI(n);
}

function setOriginalLink(url, redirected) {
    const link = $('pdfOriginalLink');
    if (!link) return;
    if (url && /^https?:/.test(url)) {
        link.href = url;
        link.textContent = redirected ? '元の組み込みビューアで開く' : '元の PDF';
        link.hidden = false;
    } else {
        link.hidden = true;
    }
}

async function openOriginalInBrowser(url, { sameTab = false } = {}) {
    if (!url || !/^https?:/i.test(url)) return;
    if (!hasExt) {
        if (sameTab) location.href = url;
        else window.open(url, '_blank', 'noopener');
        return;
    }
    try {
        const resp = await browserAPI.runtime.sendMessage({
            type: 'OPEN_ORIGINAL_PDF',
            url,
            sameTab
        });
        if (!resp || !resp.ok) {
            if (sameTab) location.href = url;
            else window.open(url, '_blank', 'noopener');
        }
    } catch (_) {
        if (sameTab) location.href = url;
        else window.open(url, '_blank', 'noopener');
    }
}

async function handleRedirectLanding(redirectUrl) {
    state.meta = { name: '', url: redirectUrl };
    state.redirected = true;
    setOriginalLink(redirectUrl, true);
    if (!hasExt) {
        showBanner('error', '拡張機能の外ではリダイレクトされた PDF を読み込めません。');
        return;
    }
    setProgressText('PDF を取得しています…');
    $('pdfProgress').hidden = false;
    $('pdfStartBtn').hidden = true;
    $('pdfCancelBtn').hidden = true;
    try {
        const resp = await browserAPI.runtime.sendMessage({
            type: 'FETCH_PDF',
            url: redirectUrl,
            fromRedirect: true
        });
        if (!resp || !resp.ok || !resp.id) {
            const err = (resp && resp.error) || 'unknown error';
            showBanner('error', 'PDF を取得できませんでした: ' + err, {
                label: '元のページをそのまま開く',
                onClick: () => openOriginalInBrowser(redirectUrl, { sameTab: true })
            });
            $('pdfProgress').hidden = true;
            return;
        }
        history.replaceState(null, '', '?id=' + encodeURIComponent(resp.id) + '&redirected=1');
        const rec = await store.loadPdf(resp.id);
        if (!rec) {
            showBanner('error', 'PDF が見つかりません。もう一度開いてください。', {
                label: '元のページをそのまま開く',
                onClick: () => openOriginalInBrowser(redirectUrl, { sameTab: true })
            });
            $('pdfProgress').hidden = true;
            return;
        }
        await openDoc(rec.bytes, { name: rec.name || '', url: rec.url || redirectUrl, redirected: true });
    } catch (e) {
        showBanner('error', 'PDF を取得できませんでした: ' + ((e && e.message) || e), {
            label: '元のページをそのまま開く',
            onClick: () => openOriginalInBrowser(redirectUrl, { sameTab: true })
        });
        $('pdfProgress').hidden = true;
    }
}

function applyMode(mode, silent) {
    if (!MODES.includes(mode)) mode = 'overlay';
    state.mode = mode;
    if (!silent) localStorage.setItem(MODE_KEY, mode);
    document.body.dataset.pdfMode = mode;
    document.querySelectorAll('.pdf-mode-switch button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    Renderer.markUnrendered();
    Renderer.renderVisible();
    if (mode === 'overlay') for (const p of state.pages) if (p.rendered) Renderer.layoutOverlay(p);
    if (state.searchMatches.length && state.searchIndex >= 0) {
        if (Search) Search.activateMatch(state.searchIndex, { scroll: false });
    }
}

function applyTheme(theme, silent) {
    if (!silent) localStorage.setItem(THEME_KEY, theme);
    const dark = theme === 'dark' || (theme === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('themeToggle').textContent = dark ? '☀️' : '🌙';
}

function setScale(s) {
    state.scale = Math.min(2.5, Math.max(0.5, s));
    $('zoomLabel').textContent = Math.round(state.scale * 100) + '%';
    $('pdfPages').style.setProperty('--pdf-scale', state.scale);
    Renderer.markUnrendered();
    Renderer.renderVisible();
}

// ---------------------------------------------------------------------------
// Dropzone / file input
// ---------------------------------------------------------------------------
function setupDropzone() {
    const dz = $('pdfDropzone');
    const input = $('pdfFileInput');
    dz.addEventListener('click', () => input.click());
    input.addEventListener('change', () => { handleFile(input.files && input.files[0]); input.value = ''; });
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', e => {
        e.preventDefault(); dz.classList.remove('dragover');
        handleFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
    });
}

async function handleFile(file) {
    if (!file) return;
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name || '')) { showBanner('error', 'PDF ファイルを選んでください。'); return; }
    setProgressText('ファイルを読み込んでいます…');
    try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let memoryOnly = false;
        try {
            const id = await store.savePdf(bytes, { name: file.name });
            history.replaceState(null, '', '?id=' + encodeURIComponent(id));
        } catch (saveErr) {
            memoryOnly = true;
            dbg('savePdf skipped (memory fallback):', saveErr && saveErr.message);
        }
        await openDoc(bytes, { name: file.name, url: '', memoryOnly });
    } catch (e) {
        showBanner('error', 'ファイルを読み込めませんでした: ' + (e && e.message || e));
    }
}

// ---------------------------------------------------------------------------
// Empty / banner / progress
// ---------------------------------------------------------------------------
function showEmpty() {
    $('pdfEmpty').hidden = false;
    $('pdfPages').hidden = true;
    $('pdfProgress').hidden = true;
    $('pdfPageNav').hidden = true;
    $('pdfTitle').textContent = 'PDF 翻訳';
    $('pdfOriginalLink').hidden = true;
    if (state.sidebar) state.sidebar.clear();
}

function showBanner(kind, message, action) {
    const b = $('pdfBanner');
    b.className = 'pdf-banner';
    b.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = message;
    b.appendChild(span);
    if (action) {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.textContent = action.label;
        btn.addEventListener('click', action.onClick);
        b.appendChild(btn);
    }
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'pdf-banner-close'; close.textContent = '✕';
    close.addEventListener('click', () => { b.hidden = true; });
    b.appendChild(close);
    b.hidden = false;
}
function hideBanner() { $('pdfBanner').hidden = true; }
function setProgressText(text) { $('pdfProgressText').textContent = text; }

function updateProgressUI() {
    const allowed = state.pageRange || null;
    let total = 0, answered = 0, errors = 0;
    for (const ref of state.paraMap.values()) {
        if (allowed && ref.page && !allowed.has(ref.page.i)) continue;
        total++;
        const s = ref.trans.dataset.state;
        if (s !== 'pending') answered++;
        if (s === 'error') errors++;
    }
    $('pdfProgress').hidden = !state.doc;
    if (state.translating) setProgressText(`翻訳中… ${answered} / ${total} 段落`);
    else if (total > 0 && answered >= total) setProgressText(errors > 0 ? `完了 (${total} 段落、${errors} 失敗)` : `完了 (${total} 段落)`);
    else setProgressText(`未翻訳 ${answered} / ${total} 段落`);
    $('pdfProgressBar').style.width = total ? (answered / total * 100).toFixed(1) + '%' : '0%';
    $('pdfStartBtn').hidden = state.translating;
    $('pdfCancelBtn').hidden = !state.translating;
    $('pdfStartBtn').textContent = answered > 0 ? '再開' : '翻訳';
}

// ---------------------------------------------------------------------------
// Document loading
// ---------------------------------------------------------------------------
async function openDoc(bytes, meta) {
    if (bytes.byteLength > MAX_PDF_BYTES) { showBanner('error', 'PDF が大きすぎます (250MB 超)。読み込めません。'); return; }
    state.pdfHash = Ocr ? Ocr.hashText(bytes) : '';
    state.ocrRunning = false;
    state.pageRange = null;
    if ($('pdfPageRange')) { $('pdfPageRange').value = ''; $('pdfPageRange').classList.remove('invalid'); }
    if (Search) Search.closeSearch();
    hideBanner();
    state.doc = null; state.pages = []; state.paraMap = new Map(); state.totalParas = 0;
    state.generation++; state.translating = false;
    state.currentPage = 1;
    state.memoryOnly = !!(meta && meta.memoryOnly);
    state.redirected = !!(meta && meta.redirected);
    $('pdfPages').innerHTML = '';
    $('pdfEmpty').hidden = true;
    $('pdfPages').hidden = false;
    state.meta = meta;
    $('pdfTitle').textContent = meta.name || 'PDF';
    setOriginalLink(meta.url, state.redirected);
    setProgressText('PDF を読み込んでいます…');
    $('pdfProgress').hidden = false;
    $('pdfStartBtn').hidden = true;
    $('pdfCancelBtn').hidden = true;

    let doc;
    try {
        doc = await pdfjs.getDocument({
            data: bytes, isEvalSupported: false,
            standardFontDataUrl: new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href,
            cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href,
            cMapPacked: true, maxImageSize: -1
        }).promise;
    } catch (e) {
        showBanner('error', 'PDF の解析に失敗しました: ' + ((e && e.message) || e));
        setProgressText('読み込み失敗');
        return;
    }
    state.doc = doc;
    try { await buildPages(doc); }
    catch (e) { showBanner('error', 'ページの処理に失敗しました: ' + ((e && e.message) || e)); }
    await afterLoad();
}

function positionBox(box, bbox, vp) {
    const W = vp.width, H = vp.height;
    box.style.left = (bbox.x0 / W * 100) + '%';
    box.style.top = ((H - bbox.top) / H * 100) + '%';
    box.style.width = ((bbox.x1 - bbox.x0) / W * 100) + '%';
    box.style.height = ((bbox.top - bbox.bottom) / H * 100) + '%';
}

// Build the DOM for one paragraph (text column + overlay box) and register it.
function createParaRef(pageObj, key, p, { overlay, textCol, vp, showBox = true, source = null }) {
    const paraEl = document.createElement('div');
    paraEl.className = 'pdf-para';
    if (source) paraEl.dataset.source = source;
    const orig = document.createElement('p');
    orig.className = 'pdf-para-original';
    orig.textContent = p.text;
    const trans = document.createElement('p');
    trans.className = 'pdf-para-translation';
    trans.dataset.key = key;
    trans.dataset.state = 'pending';
    paraEl.append(orig, trans);
    textCol.appendChild(paraEl);

    const box = document.createElement('div');
    box.className = 'pdf-overlay-box';
    box.dataset.key = key;
    box.dataset.state = 'pending';
    if (showBox && p.bbox) positionBox(box, p.bbox, vp);
    overlay.appendChild(box);

    const ref = { key, orig, trans, box, paraEl, bbox: p.bbox, fontSize: p.fontSize || 10, page: pageObj };
    state.paraMap.set(key, ref);
    return ref;
}

async function buildPages(doc) {
    const main = $('pdfPages');
    const N = doc.numPages;
    for (let i = 1; i <= N; i++) {
        const page = await doc.getPage(i);
        const vp = page.getViewport({ scale: 1 });
        const tc = await page.getTextContent();
        const ex = P.extractParagraphs(tc.items, vp);
        let ocrPending = false;
        if (Ocr) {
            try {
                const ops = await page.getOperatorList();
                ocrPending = Ocr.needsOcr(ex.paragraphs, Ocr.hasPaintedImage(ops));
            } catch (e) { ocrPending = false; }
        }
        dbg(`page ${i}: ${ex.paragraphs.length} paragraphs, twoColumn=${ex.twoColumn}, quality=${ex.quality}`);

        const el = document.createElement('section');
        el.className = 'pdf-page';
        const head = document.createElement('div');
        head.className = 'pdf-page-head';
        const headText = document.createElement('span');
        headText.textContent = `ページ ${i} / ${N}`;
        head.appendChild(headText);
        if (ex.twoColumn) { const tag = document.createElement('span'); tag.textContent = '2カラム'; head.appendChild(tag); }
        el.appendChild(head);

        const sheet = document.createElement('div');
        sheet.className = 'pdf-sheet';
        const canvasWrap = document.createElement('div');
        canvasWrap.className = 'pdf-canvas-wrap';
        canvasWrap.style.aspectRatio = vp.width + ' / ' + vp.height;
        const canvas = document.createElement('canvas');
        const overlay = document.createElement('div');
        overlay.className = 'pdf-overlay';
        canvasWrap.append(canvas, overlay);
        sheet.appendChild(canvasWrap);
        el.appendChild(sheet);

        const textCol = document.createElement('div');
        textCol.className = 'pdf-text';
        const paras = [];
        ex.paragraphs.forEach((p, idx) => {
            const key = `${i}:${idx}`;
            paras.push(createParaRef(null, key, p, { overlay, textCol, vp }));
        });
        el.appendChild(textCol);
        main.appendChild(el);

        const pageObj = { i, page, vp, el, sheet, canvasWrap, canvas, overlay, ctx: canvas.getContext('2d'), paras, rendered: false, ocrPending, ocrState: ocrPending ? 'pending' : 'skipped', ocrPositioned: false, head };
        for (const r of paras) r.page = pageObj;
        state.pages.push(pageObj);
        state.totalParas += ex.paragraphs.length;

        if (i % 10 === 0 || i === N) {
            setProgressText(`PDF を解析中… ${i} / ${N} ページ`);
            $('pdfProgressBar').style.width = (i / N * 100).toFixed(1) + '%';
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }
}

async function progressKey() {
    if (!state.pdfHash) return '';
    let settings = state.settings;
    if (!settings && hasExt) {
        try { settings = await getSettings(); } catch (_) { settings = null; }
    }
    const src = (settings && settings.sourceLanguage) || 'auto';
    const tgt = (settings && settings.targetLanguage) || 'ja';
    return `${state.pdfHash}:${src}:${tgt}`;
}

async function saveProgress() {
    if (!store || typeof store.putTranslationProgress !== 'function') return;
    const key = await progressKey();
    if (!key) return;
    const entries = {};
    let doneCount = 0;
    for (const [k, ref] of state.paraMap.entries()) {
        if (ref.trans.dataset.state === 'done' && ref.trans.textContent.trim() !== '') {
            entries[k] = {
                orig: ref.orig.textContent,
                text: ref.trans.textContent
            };
            doneCount++;
        }
    }
    if (!doneCount) return;
    await store.putTranslationProgress({
        key,
        name: state.meta.name || '',
        pdfHash: state.pdfHash,
        sourceLang: (state.settings && state.settings.sourceLanguage) || 'auto',
        targetLang: (state.settings && state.settings.targetLanguage) || 'ja',
        totalParas: state.totalParas,
        doneCount,
        entries
    });
}

async function clearProgress() {
    if (state.translating && TranslateRunner) TranslateRunner.cancelTranslation();
    if (!store || typeof store.deleteTranslationProgress !== 'function') return;
    const key = await progressKey();
    if (key) {
        try { await store.deleteTranslationProgress(key); } catch (_) {}
    }
    for (const ref of state.paraMap.values()) {
        ref.trans.textContent = '';
        ref.trans.dataset.state = 'pending';
        ref.box.dataset.state = 'pending';
    }
    for (const p of state.pages) Renderer.layoutOverlay(p);
    updateProgressUI();
    hideBanner();
}

async function restoreProgress() {
    if (!store || typeof store.getTranslationProgress !== 'function') return 0;
    const key = await progressKey();
    if (!key) return 0;
    let saved = null;
    try { saved = await store.getTranslationProgress(key); } catch (_) { return 0; }
    if (!saved || !saved.entries) return 0;
    let restored = 0;
    const touched = new Set();
    for (const [k, val] of Object.entries(saved.entries)) {
        const ref = state.paraMap.get(k);
        if (!ref || ref.trans.dataset.state !== 'pending') continue;
        let text = '';
        if (typeof val === 'string') {
            text = val;
        } else if (val && typeof val === 'object' && typeof val.text === 'string') {
            if (typeof val.orig === 'string' && val.orig !== ref.orig.textContent) continue;
            text = val.text;
        }
        if (!text.trim()) continue;
        ref.trans.textContent = text;
        ref.trans.dataset.state = 'done';
        ref.box.dataset.state = 'done';
        touched.add(ref.page);
        restored++;
    }
    for (const pg of touched) Renderer.layoutOverlay(pg);
    return restored;
}

async function afterLoad() {
    let outline = [];
    if (state.doc && typeof state.doc.getOutline === 'function' && Nav) {
        try {
            const rawOutline = await state.doc.getOutline();
            outline = await Nav.resolveOutline(rawOutline, state.doc, state.pages.length);
        } catch (e) {
            dbg('getOutline failed:', e && e.message);
            outline = [];
        }
    }
    if (state.sidebar) state.sidebar.setDocument(state.pages, outline);
    if (state.pages.length) {
        $('pdfPageNav').hidden = false;
        $('pdfPageTotal').textContent = '/ ' + state.pages.length;
        updateCurrentPageUI(1);
    } else {
        $('pdfPageNav').hidden = true;
    }
    syncLayoutOffsets();
    applyMode(state.mode, true);
    Renderer.setupObserver();
    const restoredCount = await restoreProgress();
    updateProgressUI();
    let total = 0;
    for (const p of state.pages) total += p.paras.length;
    if (total === 0 && !state.pages.some(p => p.ocrPending)) {
        showBanner('info', 'テキストが見つかりません。', {
            label: '設定を開く',
            onClick: () => { browserAPI.runtime.openOptionsPage && browserAPI.runtime.openOptionsPage(); }
        });
        return;
    }
    const allText = state.pages.map(p => p.paras.map(r => r.orig.textContent).join('\n')).join('\n');
    if (P.assessQuality(allText) === 'low') {
        showBanner('info', 'テキスト抽出の品質が低い可能性があります。対訳モードをご利用ください。', {
            label: '対訳に切り替え', onClick: () => applyMode('bilingual', false)
        });
    }
    if (restoredCount > 0) {
        showBanner('info', `前回の途中訳を復元しました (${restoredCount} / ${state.totalParas} 段落)。`, {
            label: '最初からやり直す',
            onClick: () => { clearProgress(); }
        });
    } else if (state.memoryOnly && state.pages.length <= AUTO_START_MAX_PAGES) {
        showBanner('info', '大容量 PDF のためブラウザ保存をスキップし、メモリ上で開きました（途中訳の自動保存は有効です）。');
    }
    if (!hasExt) { showBanner('info', '拡張機能の外で開いているため翻訳はできません (表示のみ)。'); return; }
    if (state.pages.length > AUTO_START_MAX_PAGES) {
        const prefix = state.memoryOnly ? 'メモリ上で開きました（途中訳の自動保存は有効）。' : '';
        showBanner('info', `${prefix}大容量 PDF (${state.pages.length} ページ) です。ページ範囲を指定するか「翻訳」を押して開始してください。`);
        return;
    }
    if (OcrViewer) {
        await OcrViewer.ensureOcrPages();
        const ocrRestored = await restoreProgress();
        if (ocrRestored > 0) updateProgressUI();
    }
    TranslateRunner.startTranslation();
}

// ---------------------------------------------------------------------------
// Shared view helpers
// ---------------------------------------------------------------------------
function toHelperPages() {
    return state.pages.map(p => ({
        pageNumber: p.i,
        paras: p.paras.map(r => ({
            key: r.key,
            text: r.orig.textContent,
            original: r.orig.textContent,
            translation: r.trans.textContent,
            state: r.trans.dataset.state
        }))
    }));
}

function getAnchorPageNumber() {
    if (!state.pages.length) return 1;
    const mid = (window.innerHeight || 0) / 2;
    let bestPage = state.pages[0].i;
    let bestDist = Infinity;
    for (const p of state.pages) {
        const rect = p.el.getBoundingClientRect();
        if (rect.height === 0 && rect.width === 0) continue;
        const dist = Math.abs((rect.top + rect.bottom) / 2 - mid);
        if (dist < bestDist) {
            bestDist = dist;
            bestPage = p.i;
        }
    }
    return bestPage;
}

async function getSettings() {
    if (state.settings) return state.settings;
    const resp = await browserAPI.runtime.sendMessage({ type: 'GET_SETTINGS' });
    state.settings = (resp && resp.settings) || null;
    return state.settings;
}

// Debug-only test hook (set localStorage.lctPdfDebug='1').
if (localStorage.getItem('lctPdfDebug') === '1') window.__pdfViewer = { state, exportPdf: Export.exportPdf, exportTxt: Export.exportTxt, applyMode, layoutOverlay: Renderer.layoutOverlay, runSearch: Search.runSearch, getAnchorPageNumber };
