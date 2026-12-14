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
const store = window.LctPdfStore;
const $ = id => document.getElementById(id);
const dbg = (...a) => { if (localStorage.getItem('lctPdfDebug') === '1') console.log('[pdf-viewer]', ...a); };

const FONT = '"Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Noto Sans JP", "Meiryo", system-ui, sans-serif';
const measureCtx = document.createElement('canvas').getContext('2d');
const measureWith = ctx => (text, size) => { ctx.font = size + 'px ' + FONT; return ctx.measureText(text).width; };

const MODE_KEY = 'pdfViewMode';
const THEME_KEY = 'pdfTheme';
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const CHUNK_SIZE = 8;
const MODES = ['overlay', 'original', 'bilingual'];

const state = {
    doc: null,
    pdfHash: '',
    ocrRunning: false,
    meta: { name: '', url: '' },
    pages: [],
    paraMap: new Map(),
    totalParas: 0,
    translating: false,
    generation: 0,
    consecutiveFailures: 0,
    llmFailBanner: false,
    settings: null,
    mode: 'overlay',
    scale: 1,
    currentPage: 1,
    sidebar: null,
    scrollTicking: false,
    redirected: false,
    observer: null,
    resizeTimer: null,
    searchQuery: '',
    searchMatches: [],
    searchIndex: -1
};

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
    $('pdfStartBtn').addEventListener('click', startTranslation);
    $('pdfCancelBtn').addEventListener('click', cancelTranslation);
    $('pdfExportTxtBtn').addEventListener('click', exportTxt);
    $('pdfExportBtn').addEventListener('click', exportPdf);
    $('pdfOriginalLink').addEventListener('click', e => {
        if (!hasExt || !state.meta.url || !/^https?:/i.test(state.meta.url)) return;
        e.preventDefault();
        openOriginalInBrowser(state.meta.url, { sameTab: false });
    });
    setupSidebar();
    setupPageNav();
    setupSearch();
    syncLayoutOffsets();
    window.addEventListener('resize', () => {
        clearTimeout(state.resizeTimer);
        state.resizeTimer = setTimeout(() => {
            syncLayoutOffsets();
            markUnrendered();
            renderVisible();
        }, 200);
    });
}

function syncLayoutOffsets() {
    const toolbar = document.querySelector('.pdf-toolbar');
    const bar = $('pdfSearchBar');
    if (toolbar && bar && !bar.hidden) syncSearchBarOffset();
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
            markUnrendered();
            renderVisible();
        },
        renderThumbnail: renderPageThumbnail
    });
}

async function renderPageThumbnail(pageObj, canvas, width, height) {
    if (!pageObj || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = width;
    canvas.height = height;
    if (pageObj.rendered && pageObj.canvas && pageObj.canvas.width > 0) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(pageObj.canvas, 0, 0, width, height);
        return;
    }
    const scale = width / pageObj.vp.width;
    const viewport = pageObj.page.getViewport({ scale });
    const tmp = document.createElement('canvas');
    tmp.width = width;
    tmp.height = height;
    await pageObj.page.render({ canvasContext: tmp.getContext('2d'), viewport }).promise;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(tmp, 0, 0, width, height);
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
    renderPage(pageObj);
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
    markUnrendered();
    renderVisible();
    if (mode === 'overlay') for (const p of state.pages) if (p.rendered) layoutOverlay(p);
    if (state.searchMatches.length && state.searchIndex >= 0) {
        activateMatch(state.searchIndex, { scroll: false });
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
    markUnrendered();
    renderVisible();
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
        const id = await store.savePdf(bytes, { name: file.name });
        history.replaceState(null, '', '?id=' + encodeURIComponent(id));
        await openDoc(bytes, { name: file.name, url: '' });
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
    const total = state.totalParas;
    let answered = 0, errors = 0;
    for (const ref of state.paraMap.values()) {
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
    if (bytes.byteLength > MAX_PDF_BYTES) { showBanner('error', 'PDF が大きすぎます (100MB 超)。読み込めません。'); return; }
    state.pdfHash = Ocr ? Ocr.hashText(bytes) : '';
    state.ocrRunning = false;
    closeSearch();
    hideBanner();
    state.doc = null; state.pages = []; state.paraMap = new Map(); state.totalParas = 0;
    state.generation++; state.translating = false;
    state.currentPage = 1;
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
            const paraEl = document.createElement('div');
            paraEl.className = 'pdf-para';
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
            if (p.bbox) positionBox(box, p.bbox, vp);
            overlay.appendChild(box);

            const ref = { key, orig, trans, box, paraEl, bbox: p.bbox, fontSize: p.fontSize || 10, page: null };
            paras.push(ref);
            state.paraMap.set(key, ref);
        });
        el.appendChild(textCol);
        main.appendChild(el);

        const pageObj = { i, page, vp, el, sheet, canvasWrap, canvas, overlay, ctx: canvas.getContext('2d'), paras, rendered: false, ocrPending, ocrState: ocrPending ? 'pending' : 'skipped', ocrPositioned: false, head };
        for (const r of paras) r.page = pageObj;
        state.pages.push(pageObj);
        state.totalParas += ex.paragraphs.length;
    }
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
    setupObserver();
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
    if (!hasExt) { showBanner('info', '拡張機能の外で開いているため翻訳はできません (表示のみ)。'); return; }
    await ensureOcrPages();
    startTranslation();
}

// ---------------------------------------------------------------------------
// Scanned-page OCR (docs/pdf-ocr-requirements.md FR-1..FR-8)
// The OCR pass runs to completion before translation starts, so a
// single-slot server never swaps models page by page.
// ---------------------------------------------------------------------------
function ocrEnabled(settings) {
    return !!(hasExt && Ocr && settings && settings.pdfOcrEnabled && settings.pdfOcrModel);
}

function setOcrBadge(pageObj, label) {
    if (!pageObj.head) return;
    let badge = pageObj.head.querySelector('.pdf-ocr-badge');
    if (!label) { if (badge) badge.remove(); return; }
    if (!badge) {
        badge = document.createElement('span');
        badge.className = 'pdf-ocr-badge';
        pageObj.head.appendChild(badge);
    }
    badge.textContent = label;
}

let ocrContextLengthPromise = null;

function getOcrContextLength() {
    if (!ocrContextLengthPromise) {
        ocrContextLengthPromise = (async () => {
            try {
                const resp = await browserAPI.runtime.sendMessage({ type: 'GET_MODEL_CONTEXT' });
                return (resp && Number(resp.contextLength) > 0) ? Number(resp.contextLength) : null;
            } catch (e) {
                return null;
            }
        })();
    }
    return ocrContextLengthPromise;
}

async function resolveOcrMaxEdge(settings) {
    if (!Ocr.isAutoMaxEdge(settings && settings.pdfOcrMaxEdge)) {
        return Ocr.clampMaxEdge(settings.pdfOcrMaxEdge);
    }
    const ctx = await getOcrContextLength();
    return Ocr.resolveMaxEdge(settings, ctx);
}

function ocrCacheKey(pageObj, settings, maxEdge) {
    return Ocr.cacheKey(
        state.pdfHash, pageObj.i, settings.pdfOcrModel,
        Ocr.resolveProfile(settings), maxEdge
    );
}

async function renderOcrImage(pageObj, maxEdge) {
    const vp1 = pageObj.page.getViewport({ scale: 1 });
    const scale = Math.min(2, maxEdge / Math.max(vp1.width, vp1.height));
    const viewport = pageObj.page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const tmp = document.createElement('canvas');
    tmp.width = canvas.width; tmp.height = canvas.height;
    await pageObj.page.render({ canvasContext: tmp.getContext('2d'), viewport }).promise;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(tmp, 0, 0);
    return { imageBase64: canvas.toDataURL('image/jpeg', 0.85).split(',')[1] || '', width: canvas.width, height: canvas.height, scale };
}

function applyOcrResult(pageObj, parsed) {
    const vp = pageObj.vp;
    const items = parsed.positioned
        ? parsed.lines.filter(l => l.box).map(l => Ocr.boxToItem(l.box, l.text, pageObj.ocrScale || 1, vp.height))
        : Ocr.linesToItems(parsed.lines.map(l => l.text), vp.width, vp.height);
    const ex = P.extractParagraphs(items, vp);
    // Drop the page's (near-empty) text-layer paragraphs and rebuild its refs.
    for (const ref of pageObj.paras) {
        state.paraMap.delete(ref.key);
        ref.paraEl.remove();
        ref.box.remove();
    }
    state.totalParas -= pageObj.paras.length;
    const textCol = pageObj.el.querySelector('.pdf-text');
    const overlay = pageObj.overlay;
    const paras = [];
    ex.paragraphs.forEach((p, idx) => {
        const key = `${pageObj.i}:${idx}`;
        const paraEl = document.createElement('div');
        paraEl.className = 'pdf-para';
        paraEl.dataset.source = 'ocr';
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
        if (p.bbox && parsed.positioned) positionBox(box, p.bbox, vp);
        overlay.appendChild(box);
        const ref = { key, orig, trans, box, paraEl, bbox: p.bbox, fontSize: p.fontSize || 10, page: pageObj };
        paras.push(ref);
        state.paraMap.set(key, ref);
    });
    pageObj.paras = paras;
    pageObj.ocrPositioned = parsed.positioned;
    state.totalParas += paras.length;
}

async function runOcrPage(pageObj, settings, gen) {
    const profile = Ocr.resolveProfile(settings);
    const prompt = (Ocr.PROFILES[profile] || Ocr.PROFILES.generic).prompt;
    const maxEdge = await resolveOcrMaxEdge(settings);
    const maxTokens = Number(settings.pdfOcrMaxTokens) || Ocr.DEFAULT_MAX_TOKENS;
    const key = ocrCacheKey(pageObj, settings, maxEdge);

    let cached = null;
    try { cached = await store.getOcr(key); } catch (e) { cached = null; }
    if (gen !== state.generation) return false;

    let parsed = cached && cached.lines ? cached : null;
    if (!parsed) {
        pageObj.ocrState = 'running';
        setOcrBadge(pageObj, 'OCR 中…');
        const image = await renderOcrImage(pageObj, maxEdge);
        pageObj.ocrScale = image.scale;
        const resp = await browserAPI.runtime.sendMessage({
            type: 'OCR_PAGE',
            imageBase64: image.imageBase64,
            mimeType: 'image/jpeg',
            prompt,
            maxTokens
        });
        if (gen !== state.generation) return false;
        if (!resp || !resp.ok) {
            throw new Error((resp && resp.error) || 'OCR に失敗しました');
        }
        if (resp.finishReason === 'length') {
            throw new Error('OCR の出力が途中で切れました（コンテキスト不足の可能性があります）');
        }
        parsed = Ocr.parseOcrOutput(resp.content, profile, image.width, image.height);
        if (!parsed.lines.length || Ocr.realCharCount(parsed.lines.map(l => l.text).join('\n')) < 2) {
            const retry = await browserAPI.runtime.sendMessage({
                type: 'OCR_PAGE',
                imageBase64: image.imageBase64,
                mimeType: 'image/jpeg',
                prompt: Ocr.PROFILES.generic.prompt,
                maxTokens
            });
            if (gen !== state.generation) return false;
            if (retry && retry.ok) {
                const retryParsed = Ocr.parseOcrOutput(retry.content, 'generic', image.width, image.height);
                if (retryParsed.lines.length) parsed = retryParsed;
            }
        }
        if (!parsed.lines.length) throw new Error('OCR の結果が空でした');
        try { await store.putOcr(key, { ...parsed, scale: image.scale }); } catch (e) { /* cache is best-effort */ }
    }

    if (gen !== state.generation) return false;
    pageObj.ocrScale = (cached && cached.scale) || pageObj.ocrScale || 1;
    applyOcrResult(pageObj, parsed);
    pageObj.ocrState = 'done';
    pageObj.el.dataset.ocr = 'done';
    setOcrBadge(pageObj, parsed.positioned ? 'OCR' : 'OCR・位置なし');
    if (!parsed.positioned) applyMode('bilingual', false);
    return true;
}

async function ensureOcrPages() {
    if (state.ocrRunning) return;
    let settings;
    try { settings = await getSettings(); } catch (e) { settings = null; }
    if (!ocrEnabled(settings)) {
        const anyPending = state.pages.some(p => p.ocrPending);
        if (anyPending) {
            showBanner('info', 'テキスト層のないページがあります。OCR を有効化するには設定画面で OCR モデルを選んでください。', {
                label: '設定を開く',
                onClick: () => { browserAPI.runtime.openOptionsPage && browserAPI.runtime.openOptionsPage(); }
            });
        }
        return;
    }
    const targets = state.pages.filter(p => p.ocrPending && p.ocrState !== 'done' && p.ocrState !== 'failed');
    if (!targets.length) return;

    state.ocrRunning = true;
    const gen = state.generation;
    const ordered = [...targets].sort((a, b) => {
        const anchor = getAnchorPageNumber();
        return Math.abs(a.i - anchor) - Math.abs(b.i - anchor);
    });
    let done = 0;
    try {
        for (const pageObj of ordered) {
            if (gen !== state.generation) break;
            setProgressText(`OCR ${done + 1}/${ordered.length} ページ…`);
            try {
                await runOcrPage(pageObj, settings, gen);
            } catch (e) {
                pageObj.ocrState = 'failed';
                pageObj.el.dataset.ocr = 'failed';
                setOcrBadge(pageObj, 'OCR 失敗');
                const reason = (e && e.message) || String(e);
                dbg('OCR failed for page', pageObj.i, reason);
                showBanner('error', `OCR に失敗しました (ページ ${pageObj.i}): ${reason}`);
            }
            done++;
        }
    } finally {
        state.ocrRunning = false;
        updateProgressUI();
    }
}

// ---------------------------------------------------------------------------
// Canvas rendering (all modes) + overlay layout
// ---------------------------------------------------------------------------
function setupObserver() {
    if (state.observer) state.observer.disconnect();
    state.observer = new IntersectionObserver(entries => {
        for (const en of entries) {
            if (!en.isIntersecting) continue;
            const p = state.pages.find(x => x.canvasWrap === en.target);
            if (p) renderPage(p);
        }
    }, { rootMargin: '400px' });
    for (const p of state.pages) state.observer.observe(p.canvasWrap);
}

function markUnrendered() { for (const p of state.pages) p.rendered = false; }

async function renderVisible() {
    for (const p of state.pages) {
        const r = p.canvasWrap.getBoundingClientRect();
        if (r.bottom > -400 && r.top < window.innerHeight + 400) await renderPage(p);
    }
}

async function renderPage(p) {
    if (p.rendered) return;
    const wrapW = p.canvasWrap.clientWidth;
    if (!wrapW) return;
    const dpr = window.devicePixelRatio || 1;
    const scale = (wrapW / p.vp.width) * state.scale * dpr;
    const viewport = p.page.getViewport({ scale });
    p.canvas.width = Math.max(1, Math.floor(viewport.width));
    p.canvas.height = Math.max(1, Math.floor(viewport.height));
    try {
        // pdf.js leaves the canvas transparent; composite onto white so the
        // paper is white (and background sampling / JPEG export are correct).
        const tmp = document.createElement('canvas');
        tmp.width = p.canvas.width; tmp.height = p.canvas.height;
        await p.page.render({ canvasContext: tmp.getContext('2d'), viewport }).promise;
        p.ctx.fillStyle = '#ffffff';
        p.ctx.fillRect(0, 0, p.canvas.width, p.canvas.height);
        p.ctx.drawImage(tmp, 0, 0);
        p.rendered = true;
        layoutOverlay(p);
        if (state.sidebar) state.sidebar.syncThumbnailFromMain(p);
    } catch (e) {
        if (e && e.name === 'RenderingCancelledException') return;
        dbg('render failed for page', p.i, e && e.message);
    }
}

function sampleBg(ctx, canvas, vp, bbox) {
    if (!canvas.width || !canvas.height) return { bg: '#ffffff', color: '#111' };
    const dk = canvas.width / vp.width;
    const H = vp.height;
    // Sample the four corners (in the bbox padding zone, usually paper) and keep
    // the lightest, so a corner landing on a dark glyph does not poison the mask.
    const pts = [
        [bbox.x0 + 1, bbox.top - 1], [bbox.x1 - 1, bbox.top - 1],
        [bbox.x0 + 1, bbox.bottom + 1], [bbox.x1 - 1, bbox.bottom + 1]
    ];
    let best = [255, 255, 255], bestLum = -1;
    for (const [px, py] of pts) {
        const sx = Math.max(0, Math.min(canvas.width - 1, Math.floor(px * dk)));
        const sy = Math.max(0, Math.min(canvas.height - 1, Math.floor((H - py) * dk)));
        try {
            const d = ctx.getImageData(sx, sy, 1, 1).data;
            const lum = 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
            if (lum > bestLum) { bestLum = lum; best = [d[0], d[1], d[2]]; }
        } catch (e) { /* ignore */ }
    }
    const lum = (0.299 * best[0] + 0.587 * best[1] + 0.114 * best[2]) / 255;
    return { bg: `rgb(${best[0]},${best[1]},${best[2]})`, color: lum > 0.5 ? '#111' : '#f5f5f5' };
}

function layoutOverlay(p) {
    if (state.mode !== 'overlay') return;
    const k = p.canvasWrap.clientWidth / p.vp.width;   // CSS px per PDF unit
    if (!k) return;
    const measure = measureWith(measureCtx);
    for (const ref of p.paras) {
        const box = ref.box;
        const st = ref.trans.dataset.state;
        if (st === 'pending' || !ref.bbox) { box.style.display = 'none'; continue; }
        box.style.display = 'block';
        const { bg, color } = sampleBg(p.ctx, p.canvas, p.vp, ref.bbox);
        box.style.background = bg;
        box.style.color = color;
        const bw = box.clientWidth - 2, bh = box.clientHeight - 2;
        if (bw <= 0 || bh <= 0) continue;
        const fit = Layout.fitText(measure, ref.trans.textContent, bw, bh, ref.fontSize * k, 5, 1.2);
        box.style.fontSize = fit.size + 'px';
        box.style.lineHeight = String(fit.lineHeight);
        box.textContent = fit.lines.join('\n');
    }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
function setupSearch() {
    $('pdfSearchToggle').addEventListener('click', () => {
        if (!state.doc) return;
        const bar = $('pdfSearchBar');
        if (bar.hidden) openSearch();
        else closeSearch();
    });
    $('pdfSearchClose').addEventListener('click', closeSearch);
    $('pdfSearchInput').addEventListener('input', e => runSearch(e.target.value, { scroll: true }));
    $('pdfSearchInput').addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            jumpToMatch(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            closeSearch();
        }
    });
    $('pdfSearchPrev').addEventListener('click', () => jumpToMatch(-1));
    $('pdfSearchNext').addEventListener('click', () => jumpToMatch(1));
    window.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && state.doc) {
            e.preventDefault();
            openSearch();
        }
    });
}

function syncSearchBarOffset() {
    const toolbar = document.querySelector('.pdf-toolbar');
    const bar = $('pdfSearchBar');
    if (toolbar && bar) bar.style.top = toolbar.offsetHeight + 'px';
}

function openSearch() {
    const bar = $('pdfSearchBar');
    bar.hidden = false;
    syncLayoutOffsets();
    const input = $('pdfSearchInput');
    input.focus();
    input.select();
    if (input.value) runSearch(input.value, { scroll: false });
}

function closeSearch() {
    const bar = $('pdfSearchBar');
    if (bar) bar.hidden = true;
    syncLayoutOffsets();
    const input = $('pdfSearchInput');
    if (input) input.value = '';
    const count = $('pdfSearchCount');
    if (count) count.textContent = '';
    state.searchQuery = '';
    state.searchMatches = [];
    state.searchIndex = -1;
    clearSearchHighlights();
}

function clearSearchHighlights() {
    for (const el of document.querySelectorAll('.pdf-search-match, .pdf-search-active')) {
        el.classList.remove('pdf-search-match', 'pdf-search-active');
    }
}

function runSearch(query, { keepActiveKey = false, scroll = true } = {}) {
    const prevKey = (keepActiveKey && state.searchIndex >= 0 && state.searchMatches[state.searchIndex])
        ? state.searchMatches[state.searchIndex].key
        : null;
    state.searchQuery = query;
    clearSearchHighlights();
    const matches = Helpers.findParagraphMatches(toHelperPages(), query);
    state.searchMatches = matches;

    for (const m of matches) {
        const ref = state.paraMap.get(m.key);
        if (!ref) continue;
        if (ref.box) ref.box.classList.add('pdf-search-match');
        if (ref.paraEl) ref.paraEl.classList.add('pdf-search-match');
    }

    const countEl = $('pdfSearchCount');
    if (!matches.length) {
        state.searchIndex = -1;
        if (countEl) countEl.textContent = (typeof query === 'string' && query.trim()) ? '0 件' : '';
        return;
    }

    let nextIdx = 0;
    if (prevKey) {
        const found = matches.findIndex(m => m.key === prevKey);
        if (found >= 0) nextIdx = found;
    }
    activateMatch(nextIdx, { scroll });
}

function jumpToMatch(delta) {
    if (!state.searchMatches.length) return;
    const next = state.searchIndex < 0 ? 0 : state.searchIndex + delta;
    activateMatch(next, { scroll: true });
}

function activateMatch(idx, { scroll = true } = {}) {
    const len = state.searchMatches.length;
    if (!len) return;
    const normalized = ((idx % len) + len) % len;
    state.searchIndex = normalized;

    for (const el of document.querySelectorAll('.pdf-search-active')) {
        el.classList.remove('pdf-search-active');
    }

    const match = state.searchMatches[normalized];
    const ref = state.paraMap.get(match.key);
    const countEl = $('pdfSearchCount');
    if (countEl) countEl.textContent = `${normalized + 1} / ${len}`;
    if (!ref) return;

    const boxVisible = state.mode === 'overlay'
        && !!ref.box
        && ref.trans.dataset.state !== 'pending'
        && !!ref.bbox
        && ref.box.style.display !== 'none';

    if (ref.box) ref.box.classList.add('pdf-search-active');
    if (ref.paraEl) ref.paraEl.classList.add('pdf-search-active');
    if (!boxVisible) {
        if (ref.page && ref.page.sheet) ref.page.sheet.classList.add('pdf-search-active');
    }

    if (scroll && ref.page) {
        renderPage(ref.page);
        let target = ref.page.el;
        if (state.mode === 'bilingual' && ref.paraEl) target = ref.paraEl;
        else if (boxVisible) target = ref.box;
        if (target && typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }
}

// ---------------------------------------------------------------------------
// Translation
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

async function startTranslation() {
    if (state.translating || state.ocrRunning) return;
    if (!hasExt) { showBanner('error', '拡張機能の外では翻訳できません。'); return; }
    await ensureOcrPages();
    let settings;
    try { settings = await getSettings(); }
    catch (e) { showBanner('error', '設定を取得できませんでした: ' + (e && e.message || e)); return; }
    if (!settings || !settings.selectedModel) { showBanner('error', 'モデルが選択されていません。拡張機能のポップアップでモデルを選んでください。'); return; }
    const initialRemaining = Helpers.pickNextChunk(toHelperPages(), getAnchorPageNumber(), state.totalParas || 1);
    if (!initialRemaining.length) { updateProgressUI(); return; }

    state.translating = true;
    state.consecutiveFailures = 0;
    const gen = ++state.generation;
    const attempted = new Set();
    updateProgressUI();

    let chunkIdx = 0;
    while (gen === state.generation) {
        const anchor = getAnchorPageNumber();
        const chunk = Helpers.pickNextChunk(toHelperPages(), anchor, CHUNK_SIZE, attempted);
        if (!chunk.length) break;
        for (const c of chunk) attempted.add(c.key);
        chunkIdx++;

        let resp = null;
        try {
            resp = await window.LctTranslateClient.translate(
                message => browserAPI.runtime.sendMessage(message),
                chunk.map(c => ({ id: c.key, text: c.text })),
                { targetLanguage: settings.targetLanguage, sourceLanguage: settings.sourceLanguage }
            );
        } catch (e) { dbg('TRANSLATE failed:', e && e.message); }
        if (gen !== state.generation) break;

        let failed = 0;
        const touched = new Set();
        if (resp && Array.isArray(resp.translations)) {
            for (const t of resp.translations) {
                const ref = typeof t.id === 'string' ? state.paraMap.get(t.id) : null;
                if (!ref) continue;
                if (t.error || !t.text) { failed++; markFailed(ref); }
                else { ref.trans.textContent = t.text; ref.trans.dataset.state = 'done'; ref.box.dataset.state = 'done'; }
                touched.add(ref.page);
            }
        } else {
            failed = chunk.length;
            for (const c of chunk) { const ref = state.paraMap.get(c.key); if (ref) { markFailed(ref); touched.add(ref.page); } }
        }
        for (const pg of touched) layoutOverlay(pg);
        if (state.searchQuery) runSearch(state.searchQuery, { keepActiveKey: true, scroll: false });
        state.consecutiveFailures = (failed === chunk.length) ? state.consecutiveFailures + 1 : 0;
        if (state.consecutiveFailures >= 2) { state.llmFailBanner = true; showBanner('error', '翻訳に失敗しました。ローカル LLM を確認してください。'); }
        else if (state.llmFailBanner && failed < chunk.length) { state.llmFailBanner = false; hideBanner(); }
        updateProgressUI();
        dbg(`chunk ${chunkIdx}: ${chunk.length - failed}/${chunk.length} ok`);
    }
    if (gen === state.generation) {
        state.translating = false;
        updateProgressUI();
        for (const p of state.pages) layoutOverlay(p);
    }
}

function markFailed(ref) {
    ref.trans.textContent = ref.orig.textContent;
    ref.trans.dataset.state = 'error';
    ref.box.dataset.state = 'error';
}

function cancelTranslation() {
    state.generation++;
    state.translating = false;
    updateProgressUI();
    setProgressText('キャンセルしました');
}

// ---------------------------------------------------------------------------
// Export: paint Japanese onto each page and write a PDF (no dependencies)
// ---------------------------------------------------------------------------
async function exportTxt() {
    if (!state.doc) return;
    if (!state.settings && hasExt) {
        try { await getSettings(); } catch (_) {}
    }
    const text = Helpers.formatPagesAsText(toHelperPages(), { mode: state.mode });
    if (!text) {
        showBanner('info', '保存できるテキストがありません。');
        return;
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = Helpers.buildExportFilename(state.meta.name, state.settings && state.settings.targetLanguage, 'txt');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    setProgressText('テキストを保存しました');
}

async function exportPdf() {
    if (!state.doc) return;
    if (!state.settings && hasExt) {
        try { await getSettings(); } catch (_) {}
    }
    const btn = $('pdfExportBtn');
    btn.disabled = true;
    const gen = state.generation;
    setProgressText('訳 PDF を作成中…');
    try {
        const exportScale = 2;
        const pages = [];
        for (const p of state.pages) {
            if (gen !== state.generation) break;
            const viewport = p.page.getViewport({ scale: exportScale });
            const cv = document.createElement('canvas');
            cv.width = Math.max(1, Math.floor(viewport.width));
            cv.height = Math.max(1, Math.floor(viewport.height));
            const ctx = cv.getContext('2d');
            const tmp = document.createElement('canvas');
            tmp.width = cv.width; tmp.height = cv.height;
            await p.page.render({ canvasContext: tmp.getContext('2d'), viewport }).promise;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, cv.width, cv.height);
            ctx.drawImage(tmp, 0, 0);
            const k = exportScale, H = p.vp.height;
            const measure = measureWith(ctx);
            for (const ref of p.paras) {
                if (ref.trans.dataset.state !== 'done' || !ref.bbox) continue;
                const b = ref.bbox;
                const x = b.x0 * k, y = (H - b.top) * k, w = (b.x1 - b.x0) * k, h = (b.top - b.bottom) * k;
                const { bg, color } = sampleBg(ctx, cv, p.vp, b);
                ctx.fillStyle = bg;
                ctx.fillRect(x, y, w, h);
                ctx.fillStyle = color;
                const fit = Layout.fitText(measure, ref.trans.textContent, w - 2, h - 2, ref.fontSize * k, 5, 1.2);
                ctx.font = fit.size + 'px ' + FONT;
                ctx.textBaseline = 'top';
                let ty = y + 1;
                for (const line of fit.lines) { ctx.fillText(line, x + 1, ty); ty += fit.size * fit.lineHeight; }
            }
            const blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', 0.92));
            const jpeg = new Uint8Array(await blob.arrayBuffer());
            pages.push({ jpeg, width: p.vp.width, height: p.vp.height, pxWidth: cv.width, pxHeight: cv.height });
            setProgressText(`訳 PDF を作成中… ${pages.length}/${state.pages.length}`);
        }
        if (!pages.length) { setProgressText('PDF 作成をキャンセルしました'); return; }
        const pdf = PdfWrite.buildPdfFromImages(pages);
        const blob = new Blob([pdf], { type: 'application/pdf' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = Helpers.buildExportFilename(state.meta.name, state.settings && state.settings.targetLanguage, 'pdf');
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        setProgressText(`訳 PDF を保存しました (${pages.length} ページ)`);
    } catch (e) {
        showBanner('error', 'PDF の作成に失敗しました: ' + (e && e.message || e));
        setProgressText('PDF 作成失敗');
    } finally {
        btn.disabled = false;
    }
}

// Debug-only test hook (set localStorage.lctPdfDebug='1').
if (localStorage.getItem('lctPdfDebug') === '1') window.__pdfViewer = { state, exportPdf, exportTxt, applyMode, layoutOverlay, runSearch, getAnchorPageNumber };
