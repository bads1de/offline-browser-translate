// Unit & wiring tests for translator/file-ui.js and Translator file tab integration.
// Run: node tests/translator-file-ui-test.mjs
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
        if (detail !== undefined) {
            console.log('      ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)));
        }
    }
}

console.log('1. translator.html script order & DOM IDs:');
{
    const html = read('translator/translator.html');
    const order = [
        '../settings/defaults.js',
        '../settings/client.js',
        '../languages.js',
        '../i18n.js',
        '../hash.js',
        '../components/toast.js',
        '../components/provider-status.js',
        '../compose/split.js',
        '../translate-client.js',
        '../pdf/paragraphs.js',
        '../pdf/pdf-store.js',
        'i18n.js',
        'file-formats.js',
        'file-store.js',
        'file-runner.js',
        'file-ui.js',
        'translator.js'
    ];
    let prev = -1;
    let inOrder = true;
    for (const src of order) {
        const idx = html.indexOf(`src="${src}"`);
        if (idx === -1 || idx <= prev) {
            inOrder = false;
            check(`translator.html loads ${src} in order`, false, { idx, prev });
        }
        prev = idx;
    }
    check('translator.html loads all file-translation scripts in dependency order', inOrder);

    for (const id of [
        'modeTabText', 'modeTabFile', 'textModeSection', 'fileModeSection',
        'fileLangPair', 'fileSwapBtn', 'fileDropzone', 'fileInput', 'filePickBtn',
        'fileWorkspace', 'fileName', 'fileMeta', 'fileChangeBtn', 'fileOpenPdfViewerBtn',
        'fileRangeInput', 'fileRangeError', 'fileBilingualToggle', 'fileExportFormat',
        'fileStartBtn', 'filePauseBtn', 'fileCancelBtn', 'fileRetryBtn', 'fileDownloadBtn',
        'fileProgressText', 'fileProgressBar', 'fileProgressMeta',
        'filePreviewList', 'filePreviewMoreBtn',
        'savedJobsSection', 'savedJobsList'
    ]) {
        check(`translator.html has #${id}`, html.includes(`id="${id}"`));
    }
}

console.log('2. LctTranslatorFileUI behavior:');
{
    function makeEl(tag = 'div') {
        const classSet = new Set();
        return {
            tagName: tag.toUpperCase(),
            className: '',
            textContent: '',
            value: '',
            checked: false,
            hidden: false,
            disabled: false,
            href: '',
            download: '',
            type: '',
            dataset: {},
            style: {},
            children: [],
            listeners: {},
            classList: {
                add: (...cs) => cs.forEach(c => classSet.add(c)),
                remove: (...cs) => cs.forEach(c => classSet.delete(c)),
                contains: c => classSet.has(c),
                toggle: (c, force) => {
                    if (force === undefined) {
                        if (classSet.has(c)) classSet.delete(c);
                        else classSet.add(c);
                    } else if (force) classSet.add(c);
                    else classSet.delete(c);
                }
            },
            setAttribute(k, v) { this.dataset['attr_' + k] = String(v); },
            getAttribute(k) { return this.dataset['attr_' + k]; },
            appendChild(c) { this.children.push(c); return c; },
            append(...cs) { cs.forEach(c => this.children.push(c)); },
            click() { (this.listeners.click || []).forEach(fn => fn({ preventDefault() {}, stopPropagation() {} })); },
            remove() {},
            addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
            dispatch(type, evt = {}) {
                return (this.listeners[type] || []).map(fn => fn({
                    preventDefault() {},
                    stopPropagation() {},
                    target: this,
                    ...evt
                }));
            }
        };
    }

    function createHarness({ translateImpl, extractPdfPages, onOpenUrl } = {}) {
        const byId = new Map();
        const getEl = id => {
            if (!byId.has(id)) {
                const el = makeEl();
                if (id === 'filePreviewList' || id === 'savedJobsList') {
                    const collectText = node => (node === el ? '' : String(node.textContent || '')) + (node.children || []).map(collectText).join('');
                    Object.defineProperty(el, 'textContent', {
                        get() { return collectText(this); },
                        set(v) { if (v === '') this.children = []; }
                    });
                }
                if (id === 'fileExportFormat') el.value = 'native';
                byId.set(id, el);
            }
            return byId.get(id);
        };
        const downloads = [];
        const openedUrls = [];
        const savedPdfs = [];
        const toasts = [];
        const sent = [];
        let sourceLang = 'en';
        let targetLang = 'ja';
        let selectedModel = 'mock-model';
        const memoryJobs = new Map();

        const document = {
            body: makeEl('body'),
            getElementById: getEl,
            createElement: tag => {
                const el = makeEl(tag);
                if (tag === 'a') {
                    el.click = () => downloads.push({ href: el.href, download: el.download });
                }
                return el;
            }
        };

        const blobs = [];
        class FakeBlob {
            constructor(parts, opts) {
                this.parts = parts;
                this.textContent = parts.join('');
                this.type = opts && opts.type;
                blobs.push(this);
            }
        }

        const ctx = {
            window: null,
            document,
            Blob: FakeBlob,
            URL: {
                createObjectURL: blob => 'blob:test-' + blobs.indexOf(blob),
                revokeObjectURL: () => {}
            },
            Uint8Array,
            ArrayBuffer,
            Set, Map, Array, Object, String, Number, Math, Date, JSON, Promise, Error, RegExp,
            setTimeout: fn => { fn(); return 0; },
            clearTimeout: () => {},
            console: { log() {}, warn() {}, error() {} },
            LctPdfStore: {
                savePdf: async (bytes, meta) => {
                    savedPdfs.push({ size: bytes.byteLength, meta });
                    return 'saved-pdf-123';
                }
            }
        };
        ctx.window = ctx;
        ctx.globalThis = ctx;
        vm.createContext(ctx);
        vm.runInContext(read('compose/split.js'), ctx);
        vm.runInContext(read('translate-client.js'), ctx);
        vm.runInContext(read('translator/file-formats.js'), ctx);
        vm.runInContext(read('translator/file-store.js'), ctx);
        vm.runInContext(read('translator/file-runner.js'), ctx);
        vm.runInContext(read('translator/file-ui.js'), ctx);

        // Replace job store methods with clean test-local Map so tests are isolated
        ctx.LctFileJobStore.saveJob = async job => {
            const id = job.id || 'job-' + (memoryJobs.size + 1);
            const rec = { ...job, id, updatedAt: Date.now() };
            memoryJobs.set(id, rec);
            return id;
        };
        ctx.LctFileJobStore.loadJob = async id => memoryJobs.get(id) || null;
        ctx.LctFileJobStore.deleteJob = async id => { memoryJobs.delete(id); };
        ctx.LctFileJobStore.listJobs = async () => [...memoryJobs.values()]
            .map(r => ({
                id: r.id, signature: r.signature, name: r.name, format: r.format,
                sourceLang: r.sourceLang, targetLang: r.targetLang, rangeExpr: r.rangeExpr,
                bilingual: !!r.bilingual, unitCount: r.unitCount, totalSegments: r.totalSegments,
                doneCount: r.doneCount, failedCount: (r.failedIds || []).length, updatedAt: r.updatedAt
            }))
            .sort((a, b) => b.updatedAt - a.updatedAt);
        ctx.LctFileJobStore.findJobBySignature = async sig =>
            [...memoryJobs.values()].find(r => r.signature === sig) || null;

        const UI = ctx.LctTranslatorFileUI;
        UI.configure({
            browserAPI: {
                runtime: {
                    getURL: rel => 'chrome-extension://ext-id/' + rel,
                    sendMessage: async msg => {
                        sent.push(msg);
                        if (translateImpl) return translateImpl(msg);
                        if (msg.type === 'TRANSLATE') {
                            return {
                                translations: msg.texts.map(item => ({ id: item.id, text: '訳:' + item.text }))
                            };
                        }
                        return { ok: true };
                    }
                }
            },
            getLanguages: () => ({ sourceLanguage: sourceLang, targetLanguage: targetLang }),
            setLanguages: (src, tgt) => {
                if (src) sourceLang = src;
                if (tgt) targetLang = tgt;
                UI.syncLanguageUI();
            },
            getLanguageLabel: code => code === 'auto' ? 'Auto' : code.toUpperCase(),
            swapLanguages: () => {
                const tmp = sourceLang;
                sourceLang = targetLang;
                targetLang = tmp;
                UI.syncLanguageUI();
            },
            getSelectedModel: () => selectedModel,
            showToast: (msg, kind) => toasts.push({ msg, kind }),
            t: (key, vars) => key + (vars ? '|' + JSON.stringify(vars) : ''),
            openUrl: url => { openedUrls.push(url); if (onOpenUrl) onOpenUrl(url); },
            extractPdfPages: extractPdfPages || (async () => ({
                pageCount: 2,
                pages: [
                    { pageNumber: 1, paragraphs: ['First page text.'] },
                    { pageNumber: 2, paragraphs: ['Second page text.'] }
                ]
            }))
        });
        UI.init();

        return { UI, byId, getEl, blobs, downloads, openedUrls, savedPdfs, toasts, sent, memoryJobs, getLangs: () => ({ sourceLang, targetLang }) };
    }

    // Tab switching
    {
        const h = createHarness();
        h.UI.setMode('file');
        check('setMode("file") hides text section and shows file section',
            h.byId.get('textModeSection').hidden === true
            && h.byId.get('fileModeSection').hidden === false);
        h.UI.setMode('text');
        check('setMode("text") restores text section and hides file section',
            h.byId.get('textModeSection').hidden === false
            && h.byId.get('fileModeSection').hidden === true);
    }

    // SRT load -> range -> bilingual translate -> download
    {
        const h = createHarness();
        const srtContent = '1\n00:00:01,000 --> 00:00:02,000\nLine one\n\n2\n00:00:03,000 --> 00:00:04,000\nLine two\n';
        const fakeFile = {
            name: 'episode.srt',
            type: 'application/x-subrip',
            size: srtContent.length,
            text: async () => srtContent
        };
        await h.UI.loadFile(fakeFile);
        check('loadFile(.srt) reveals workspace and populates metadata',
            h.byId.get('fileWorkspace').hidden === false
            && h.byId.get('fileName').textContent === 'episode.srt'
            && h.byId.get('fileOpenPdfViewerBtn').hidden === true);

        h.getEl('fileRangeInput').value = '1';
        h.getEl('fileBilingualToggle').checked = true;
        await h.UI.startTranslation();

        check('startTranslation translates only selected range and renders preview',
            h.sent.length === 1
            && h.sent[0].texts.length === 1
            && h.byId.get('filePreviewList').children.length === 1);

        h.UI.downloadResult();
        check('downloadResult writes bilingual SRT preserving timecode and untouched cue 2',
            h.downloads.length === 1
            && h.downloads[0].download === 'episode-ja-bilingual.srt'
            && h.blobs[0].textContent.includes('00:00:01,000 --> 00:00:02,000\nLine one\n訳:Line one')
            && h.blobs[0].textContent.includes('00:00:03,000 --> 00:00:04,000\nLine two'),
            { downloads: h.downloads, content: h.blobs[0]?.textContent });

        // Re-loading the same file restores saved progress
        await h.UI.loadFile(fakeFile);
        check('reloading same file restores persisted translations',
            h.toasts.some(x => x.msg.includes('file.toast.restored'))
            && h.byId.get('fileDownloadBtn').disabled === false,
            h.toasts);
    }

    // PDF load -> open in PDF viewer + whole-file translate to HTML
    {
        const h = createHarness();
        const fakePdf = {
            name: 'book.pdf',
            type: 'application/pdf',
            size: 16,
            arrayBuffer: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer
        };
        await h.UI.loadFile(fakePdf);
        check('loadFile(.pdf) shows PDF viewer button and extracts pages',
            h.byId.get('fileOpenPdfViewerBtn').hidden === false
            && h.byId.get('fileName').textContent === 'book.pdf'
            && h.byId.get('filePreviewList').children.length === 2);

        await h.UI.openInPdfViewer();
        check('openInPdfViewer saves bytes to LctPdfStore and opens viewer URL',
            h.savedPdfs.length === 1
            && h.openedUrls.length === 1
            && h.openedUrls[0].includes('pdf/viewer.html?id=saved-pdf-123'),
            { savedPdfs: h.savedPdfs, openedUrls: h.openedUrls });

        h.getEl('fileRangeInput').value = '1';
        h.getEl('fileExportFormat').value = 'html';
        h.getEl('fileBilingualToggle').checked = true;
        await h.UI.startTranslation();
        h.UI.downloadResult();
        check('PDF whole-file translation exports bilingual HTML for selected page range',
            h.downloads.length === 1
            && h.downloads[0].download === 'book-ja-bilingual.html'
            && h.blobs[0].textContent.includes('訳:First page text.')
            && !h.blobs[0].textContent.includes('訳:Second page text.'),
            { dl: h.downloads[0], html: h.blobs[0]?.textContent?.slice(0, 600) });
    }

    // Saved jobs list resume & delete
    {
        const h = createHarness();
        await h.memoryJobs.set('saved-1', {
            id: 'saved-1',
            signature: 'sig-1',
            name: 'notes.md',
            format: 'md',
            sourceLang: 'en',
            targetLang: 'ja',
            rangeExpr: '',
            bilingual: false,
            unitCount: 1,
            totalSegments: 1,
            doneCount: 1,
            failedIds: [],
            parsedDoc: { format: 'md', bom: '', eol: '\n', items: [], segments: [{ id: 'md-1', unitIndex: 1, label: 'p #1', text: 'Hi' }], unitCount: 1 },
            segments: [{ id: 'md-1', unitIndex: 1, label: 'p #1', text: 'Hi' }],
            translations: { 'md-1': 'やあ' },
            updatedAt: Date.now()
        });
        await h.UI.refreshSavedJobs();
        check('refreshSavedJobs renders saved job card',
            h.byId.get('savedJobsSection').hidden === false
            && h.byId.get('savedJobsList').children.length === 1);

        await h.UI.resumeSavedJob('saved-1');
        check('resumeSavedJob loads saved job into workspace',
            h.byId.get('fileName').textContent === 'notes.md'
            && h.byId.get('fileWorkspace').hidden === false);

        await h.UI.deleteSavedJob('saved-1');
        check('deleteSavedJob removes job and hides empty list',
            h.memoryJobs.size === 0 && h.byId.get('savedJobsSection').hidden === true);
    }

    // Regression: language switch resets translations so old/new languages never mix
    {
        const h = createHarness();
        const srtContent = '1\n00:00:01,000 --> 00:00:02,000\nHello\n';
        await h.UI.loadFile({ name: 'lang.srt', type: 'application/x-subrip', size: srtContent.length, text: async () => srtContent });
        await h.UI.startTranslation();
        check('initial translation enables download', h.getEl('fileDownloadBtn').disabled === false);
        // Swap en -> ja to ja -> en
        h.getEl('fileSwapBtn').click();
        await new Promise(r => setTimeout(r, 0));
        check('switching language pair clears old translations and disables download until translated',
            h.getEl('fileDownloadBtn').disabled === true
            && !h.getEl('filePreviewList').textContent.includes('訳:Hello'),
            { disabled: h.getEl('fileDownloadBtn').disabled, preview: h.getEl('filePreviewList').textContent });
    }

    // Regression: resuming a saved job switches UI language pair to match the job
    {
        const h = createHarness();
        h.memoryJobs.set('fr-job', {
            id: 'fr-job',
            signature: 'srt:h:fr.srt:fr->de',
            contentHash: 'h',
            name: 'fr.srt',
            format: 'srt',
            sourceLang: 'fr',
            targetLang: 'de',
            rangeExpr: '',
            bilingual: false,
            unitCount: 1,
            totalSegments: 1,
            doneCount: 1,
            failedIds: [],
            parsedDoc: { format: 'srt', bom: '', eol: '\n', blocks: [], segments: [{ id: 'srt-1', unitIndex: 1, label: '#1', text: 'Bonjour' }], unitCount: 1 },
            segments: [{ id: 'srt-1', unitIndex: 1, label: '#1', text: 'Bonjour' }],
            translations: { 'srt-1': 'Hallo' },
            updatedAt: Date.now()
        });
        await h.UI.resumeSavedJob('fr-job');
        const langs = h.getLangs();
        check('resumeSavedJob restores the job language pair and keeps its translation',
            langs.sourceLang === 'fr'
            && langs.targetLang === 'de'
            && h.getEl('filePreviewList').textContent.includes('Hallo'),
            { langs, preview: h.getEl('filePreviewList').textContent });
    }

    // Regression: switching files while translating ignores stale response from file A
    {
        let releaseA;
        let startedA;
        const pStartA = new Promise(r => { startedA = r; });
        const h = createHarness({
            translateImpl: msg => {
                if (msg.type === 'TRANSLATE' && msg.texts[0].text === 'FILE_A') {
                    startedA();
                    return new Promise(res => { releaseA = res; });
                }
                return Promise.resolve({ translations: msg.texts.map(t => ({ id: t.id, text: 'TR:' + t.text })) });
            }
        });
        await h.UI.loadFile({ name: 'a.txt', type: 'text/plain', size: 6, text: async () => 'FILE_A' });
        const runA = h.UI.startTranslation();
        await pStartA;
        await h.UI.loadFile({ name: 'b.txt', type: 'text/plain', size: 6, text: async () => 'FILE_B' });
        releaseA({ translations: [{ id: 'txt-1', text: 'STALE_A' }] });
        await runA;
        check('stale run from file A does not overwrite file B state or preview',
            h.getEl('fileName').textContent === 'b.txt'
            && !h.getEl('filePreviewList').textContent.includes('STALE_A')
            && h.getEl('fileDownloadBtn').disabled === true,
            { name: h.getEl('fileName').textContent, preview: h.getEl('filePreviewList').textContent });
    }

    // Regression: scanned PDF (0 text segments) informs user to open PDF viewer (OCR)
    {
        const h = createHarness({
            extractPdfPages: async () => ({
                pageCount: 2,
                pages: [
                    { pageNumber: 1, paragraphs: [] },
                    { pageNumber: 2, paragraphs: [] }
                ]
            })
        });
        await h.UI.loadFile({
            name: 'scan.pdf',
            type: 'application/pdf',
            size: 16,
            arrayBuffer: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer
        });
        check('scanned PDF with 0 segments guides user to PDF viewer OCR via progress and toast',
            h.getEl('fileProgressText').textContent.includes('file.pdfNoText')
            && h.toasts.some(x => x.msg.includes('file.pdfNoText'))
            && h.getEl('fileOpenPdfViewerBtn').hidden === false,
            { progress: h.getEl('fileProgressText').textContent, toasts: h.toasts });
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
