// Unit tests for the popup's PDF controls (popup/pdf.js): URL detection,
// HEAD-probe caching, button visibility, viewer opening, and the fetch flow.
// Uses the real pdf/paragraphs.js isPdfUrl. Run: node tests/popup-pdf-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + JSON.stringify(detail));
    }
}

// Boots popup/pdf.js on top of the real pdf/paragraphs.js module.
function boot({
    respond = () => ({ ok: true, id: 'doc1' }),
    tab = { id: 7, url: 'https://example.com/paper.pdf' },
    query,
    withButtons = true
} = {}) {
    const calls = [];
    const toasts = [];
    const created = [];
    const getURLs = [];
    let probes = 0;

    const btn = { hidden: true, disabled: false, textContent: 'Download & Translate' };
    const localBtn = { hidden: true };

    const ctx = { window: {}, URL };
    vm.createContext(ctx);
    // Real isPdfUrl keeps the test honest about which URLs count as PDFs.
    vm.runInContext(read('pdf/paragraphs.js'), ctx);
    ctx.LctPdfParagraphs = ctx.window.LctPdfParagraphs;

    ctx.browserAPI = {
        tabs: {
            query: query || (async () => (tab ? [tab] : [])),
            create: async opts => { created.push(opts); return { id: 1 }; }
        },
        runtime: {
            sendMessage: async (message, ...rest) => {
                calls.push({ message });
                if (message.type === 'PROBE_PDF') probes++;
                return respond(message, calls.length, { btn });
            },
            getURL: rel => {
                getURLs.push(rel);
                return 'chrome-extension://test/' + rel;
            }
        }
    };
    ctx.elements = {
        pdfTranslateBtn: withButtons ? btn : null,
        pdfOpenLocalBtn: withButtons ? localBtn : null
    };
    ctx.t = key => 't:' + key;
    ctx.showToast = (message, type, duration) => toasts.push({ message, type, duration });

    vm.runInContext(read('popup/tab-helpers.js'), ctx);
    vm.runInContext(read('popup/pdf.js'), ctx);
    return {
        ctx, calls, toasts, created, getURLs, btn, localBtn, tab,
        get probes() { return probes; }
    };
}

const run = (h, code) => vm.runInContext(code, h.ctx);

console.log('Popup PDF controls:');

// --- URL detection (real isPdfUrl) ---
{
    const h = boot();
    check('plain .pdf URL is detected', run(h, 'isPdfTabUrl("https://example.com/paper.pdf")') === true);
    check('uppercase .PDF is detected', run(h, 'isPdfTabUrl("https://example.com/PAPER.PDF")') === true);
    check('.pdf with a query is detected', run(h, 'isPdfTabUrl("https://example.com/paper.pdf?dl=1")') === true);
    check('arxiv /pdf/ path is detected', run(h, 'isPdfTabUrl("https://arxiv.org/pdf/2401.00001")') === true);
    check('html page is not a PDF', run(h, 'isPdfTabUrl("https://example.com/paper.html")') === false);
    check('non-web URL is not a PDF', run(h, 'isPdfTabUrl("chrome-extension://abc/viewer.html")') === false);
    check('empty URL is not a PDF', run(h, 'isPdfTabUrl(null)') === false);
}

// --- button visibility ---
{
    const h = boot();
    const shown = await run(h, 'refreshPdfButtons()');
    check('pdf tab shows both buttons', shown === true
        && h.btn.hidden === false && h.localBtn.hidden === false);
    check('pdf tab needs no HEAD probe', h.probes === 0 && h.calls.length === 0);
}
{
    const h = boot({
        tab: { id: 7, url: 'https://example.com/article' },
        respond: message => (message.type === 'PROBE_PDF' ? { isPdf: true } : {})
    });
    const shown = await run(h, 'refreshPdfButtons()');
    check('extensionless PDF is revealed by the probe', shown === true
        && h.btn.hidden === false && h.localBtn.hidden === false);
    check('probe sends the tab URL', h.calls[0].message.type === 'PROBE_PDF'
        && h.calls[0].message.url === 'https://example.com/article', h.calls[0]);
    await run(h, 'refreshPdfButtons()');
    check('probe result is cached per URL', h.probes === 1, h.probes);
}
{
    const h = boot({
        tab: { id: 7, url: 'https://example.com/article' },
        respond: () => ({ isPdf: false })
    });
    const shown = await run(h, 'refreshPdfButtons()');
    check('non-PDF probe hides the buttons', shown === false
        && h.btn.hidden === true && h.localBtn.hidden === true);
}
{
    const h = boot({
        tab: { id: 7, url: 'https://example.com/article' },
        respond: () => { throw new Error('probe failed'); }
    });
    const shown = await run(h, 'refreshPdfButtons()');
    check('failed probe hides the buttons', shown === false && h.btn.hidden === true);
    await run(h, 'refreshPdfButtons()');
    check('failed probe is cached as not-PDF', h.probes === 1, h.probes);
}
{
    const h = boot({ tab: { id: 7, url: 'file:///C:/docs/notes.txt' } });
    const shown = await run(h, 'refreshPdfButtons()');
    check('non-PDF local file hides the buttons', shown === false && h.btn.hidden === true);
    check('non-web URL is never probed', h.probes === 0);
}
{
    const h = boot({ tab: { id: 7 } });
    const shown = await run(h, 'refreshPdfButtons()');
    check('tab without a URL hides the buttons', shown === false && h.btn.hidden === true);
}
{
    const h = boot({ query: async () => { throw new Error('no tabs'); } });
    const shown = await run(h, 'refreshPdfButtons()');
    check('tab query failure hides the buttons', shown === false
        && h.btn.hidden === true && h.localBtn.hidden === true);
}
{
    const h = boot();
    await run(h, 'refreshPdfButtons()');
    h.tab.url = 'https://example.com/page.html';
    const shown = await run(h, 'refreshPdfButtons()');
    check('navigating away hides previously shown buttons', shown === false
        && h.btn.hidden === true && h.localBtn.hidden === true);
}
{
    const h = boot({ withButtons: false });
    check('missing buttons are a quiet no-op', await run(h, 'refreshPdfButtons()') === false);
    check('missing buttons trigger no probe', h.calls.length === 0);
}

// --- viewer opening ---
{
    const h = boot();
    await run(h, 'openPdfViewer(null)');
    check('viewer opens through runtime.getURL', h.getURLs[0] === 'pdf/viewer.html', h.getURLs);
    check('local viewer URL has no id', h.created[0].url === 'chrome-extension://test/pdf/viewer.html', h.created[0]);
}
{
    const h = boot();
    await run(h, 'openPdfViewer("a b&c")');
    check('viewer id is encoded', h.created[0].url === 'chrome-extension://test/pdf/viewer.html?id=a%20b%26c', h.created[0]);
}

// --- translate flow ---
{
    const h = boot();
    h.btn.disabled = true;
    await run(h, 'translateThisPdf()');
    check('disabled button does nothing', h.calls.length === 0 && h.created.length === 0);
}
{
    const h = boot({ withButtons: false });
    await run(h, 'translateThisPdf()');
    check('missing button does nothing', h.calls.length === 0);
}
{
    const h = boot({ tab: { id: 7, url: 'chrome://settings' } });
    await run(h, 'translateThisPdf()');
    check('browser page shows the pdfOnly toast', h.toasts[0] && h.toasts[0].message === 't:toast.pdfOnly', h.toasts);
    check('browser page never fetches', !h.calls.some(c => c.message.type === 'FETCH_PDF'));
}
{
    let during = null;
    const h = boot({
        respond: (message, n, refs) => {
            if (message.type === 'FETCH_PDF') {
                during = { disabled: refs.btn.disabled, text: refs.btn.textContent };
            }
            return { ok: true, id: 'doc1' };
        }
    });
    await run(h, 'translateThisPdf()');
    check('fetch asks for the tab URL', h.calls[0].message.type === 'FETCH_PDF'
        && h.calls[0].message.url === 'https://example.com/paper.pdf', h.calls[0]);
    check('button is disabled and labelled while preparing', during
        && during.disabled === true && during.text === 't:pdf.preparing', during);
    check('successful fetch opens the viewer with the id', h.created[0]
        && h.created[0].url === 'chrome-extension://test/pdf/viewer.html?id=doc1', h.created[0]);
    check('button is restored after success', h.btn.disabled === false
        && h.btn.textContent === 'Download & Translate', h.btn);
}
{
    const h = boot({ respond: () => ({ ok: false, status: 403 }) });
    await run(h, 'translateThisPdf()');
    check('403 shows the forbidden toast', h.toasts[0] && h.toasts[0].message === 't:toast.pdfForbidden', h.toasts);
    check('403 toast stays up longer', h.toasts[0] && h.toasts[0].duration === 8000, h.toasts[0]);
    check('403 restores the button', h.btn.disabled === false
        && h.btn.textContent === 'Download & Translate');
}
{
    const h = boot({ respond: () => ({ ok: false, status: 200, size: 99999999 }) });
    await run(h, 'translateThisPdf()');
    check('oversized PDF shows the tooLarge toast', h.toasts[0] && h.toasts[0].message === 't:toast.pdfTooLarge', h.toasts);
}
{
    const h = boot({
        tab: { id: 7, url: 'file:///C:/docs/paper.pdf' },
        respond: () => ({ ok: false })
    });
    await run(h, 'translateThisPdf()');
    check('file URL without status shows the file hint', h.toasts[0] && h.toasts[0].message === 't:toast.pdfFileHint', h.toasts);
}
{
    const h = boot({ respond: () => ({ ok: false, error: 'network down' }) });
    await run(h, 'translateThisPdf()');
    check('generic failure shows the pdfFail toast', h.toasts[0] && h.toasts[0].message === 't:toast.pdfFail', h.toasts);
    check('generic failure restores the button', h.btn.disabled === false
        && h.btn.textContent === 'Download & Translate');
}
{
    const h = boot({ respond: () => { throw new Error('background died'); } });
    await run(h, 'translateThisPdf()');
    check('thrown failure shows the pdfFail toast', h.toasts[0] && h.toasts[0].message === 't:toast.pdfFail', h.toasts);
    check('thrown failure restores the button', h.btn.disabled === false
        && h.btn.textContent === 'Download & Translate');
}
{
    const h = boot({ tab: { id: 7 } });
    await run(h, 'translateThisPdf()');
    check('tab without a URL shows the pdfOnly toast', h.toasts[0] && h.toasts[0].message === 't:toast.pdfOnly', h.toasts);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
