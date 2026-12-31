/**
 * Whole-file translation tab controller for the Translator page.
 *
 * Orchestrates file upload/drop (.srt, .vtt, .md, .txt, .pdf), range selection,
 * bilingual export, pause/resume/cancel via LctFileTranslateRunner, persistence
 * via LctFileJobStore, and hand-off to the PDF viewer via LctPdfStore.
 *
 * Classic script (no build, no ES modules); exposes `LctTranslatorFileUI`.
 */
(function (root) {
    'use strict';
    if (root.LctTranslatorFileUI) return;

    const MAX_TEXT_BYTES = 25 * 1024 * 1024;
    const MAX_PDF_BYTES = 250 * 1024 * 1024;
    const PREVIEW_PAGE_SIZE = 50;

    let ctx = null;
    let runner = null;
    let previewLimit = PREVIEW_PAGE_SIZE;
    let loadGeneration = 0;

    const state = {
        mode: 'text',
        jobId: null,
        signature: '',
        contentHash: '',
        sourceLang: '',
        targetLang: '',
        name: '',
        format: '',
        rawPdfBytes: null,
        parsedDoc: null,
        segments: [],
        unitCount: 0,
        translations: {},
        failedIds: [],
        status: 'idle' // 'idle' | 'extracting' | 'running' | 'paused' | 'cancelled' | 'done'
    };

    const $ = id => document.getElementById(id);

    function tr(key, vars) {
        if (ctx && typeof ctx.t === 'function') return ctx.t(key, vars);
        return key;
    }

    function toast(msg, kind) {
        if (ctx && typeof ctx.showToast === 'function') ctx.showToast(msg, kind);
    }

    function getLangPair() {
        if (ctx && typeof ctx.getLanguages === 'function') {
            return ctx.getLanguages() || { sourceLanguage: 'auto', targetLanguage: 'ja' };
        }
        return { sourceLanguage: 'auto', targetLanguage: 'ja' };
    }

    function langLabel(code) {
        if (ctx && typeof ctx.getLanguageLabel === 'function') return ctx.getLanguageLabel(code);
        return code;
    }

    function hashString(str) {
        if (root.LctHash && typeof root.LctHash.cyrb53 === 'function') {
            const [h1, h2] = root.LctHash.cyrb53(str);
            return h1.toString(36) + h2.toString(36);
        }
        let h = 2166136261;
        const s = String(str || '');
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(36);
    }

    function hashBytes(bytes) {
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        const len = u8.byteLength;
        const sampleSize = 16384;
        const parts = ['len:' + len];
        const offsets = len <= sampleSize * 3
            ? [0]
            : [0, Math.floor((len - sampleSize) / 2), len - sampleSize];
        const chunkLen = len <= sampleSize * 3 ? len : sampleSize;
        for (const off of offsets) {
            let s = '';
            for (let i = 0; i < chunkLen; i += 16) {
                s += String.fromCharCode(u8[off + i]);
            }
            parts.push(s);
        }
        return hashString(parts.join('|'));
    }

    function buildSignature(format, name, contentHash, sourceLang, targetLang) {
        return `${format}:${contentHash}:${name}:${sourceLang}->${targetLang}`;
    }

    function syncLanguageUI() {
        const el = $('fileLangPair');
        const { sourceLanguage, targetLanguage } = getLangPair();
        if (el) {
            el.textContent = `${langLabel(sourceLanguage)} → ${langLabel(targetLanguage)}`;
        }
        if (!state.segments.length) {
            state.sourceLang = sourceLanguage;
            state.targetLang = targetLanguage;
            return;
        }
        if (state.sourceLang === sourceLanguage && state.targetLang === targetLanguage) {
            return;
        }
        const myGen = ++loadGeneration;
        if (runner && runner.isRunning()) {
            runner.cancel(msg => ctx.browserAPI.runtime.sendMessage(msg));
        }
        state.sourceLang = sourceLanguage;
        state.targetLang = targetLanguage;
        state.jobId = null;
        state.translations = {};
        state.failedIds = [];
        state.status = 'idle';
        state.signature = state.contentHash
            ? buildSignature(state.format, state.name, state.contentHash, sourceLanguage, targetLanguage)
            : '';
        renderPreview();
        updateProgressBar(0, state.segments.length, tr('file.progressReady'), '');
        updateActionButtons();

        if (state.signature && root.LctFileJobStore) {
            root.LctFileJobStore.findJobBySignature(state.signature).then(async existing => {
                if (myGen !== loadGeneration || !existing) return;
                await applyRestoredJob(existing);
                if (myGen !== loadGeneration) return;
                const done = countTranslated(state.segments);
                renderPreview();
                updateProgressBar(
                    done,
                    state.segments.length,
                    done > 0 ? tr('file.progressPaused', { done, total: state.segments.length }) : tr('file.progressReady'),
                    ''
                );
                updateActionButtons();
            }).catch(() => {});
        }
    }

    function setMode(mode) {
        const next = mode === 'file' ? 'file' : 'text';
        state.mode = next;
        const textTab = $('modeTabText');
        const fileTab = $('modeTabFile');
        const textSec = $('textModeSection');
        const fileSec = $('fileModeSection');

        if (textTab) {
            textTab.classList.toggle('active', next === 'text');
            textTab.setAttribute('aria-selected', next === 'text' ? 'true' : 'false');
        }
        if (fileTab) {
            fileTab.classList.toggle('active', next === 'file');
            fileTab.setAttribute('aria-selected', next === 'file' ? 'true' : 'false');
        }
        if (textSec) textSec.hidden = next !== 'text';
        if (fileSec) fileSec.hidden = next !== 'file';
        if (next === 'file') {
            syncLanguageUI();
            refreshSavedJobs();
        }
    }

    function readRange() {
        const input = $('fileRangeInput');
        const errEl = $('fileRangeError');
        const expr = input ? input.value : '';
        const res = root.LctFileFormats.parseRange(expr, state.unitCount || Infinity);
        if (!res.ok) {
            if (errEl) {
                errEl.textContent = res.error;
                errEl.hidden = false;
            }
            return { ok: false, set: null, expr };
        }
        if (errEl) {
            errEl.textContent = '';
            errEl.hidden = true;
        }
        return { ok: true, set: res.set, expr: String(expr || '').trim() };
    }

    function getScopedSegments(rangeSet) {
        if (!rangeSet) return state.segments;
        return state.segments.filter(seg => rangeSet.has(seg.unitIndex));
    }

    function countTranslated(segments) {
        let count = 0;
        for (const seg of segments) {
            const v = state.translations[seg.id];
            if (typeof v === 'string' && v.trim() !== '') count++;
        }
        return count;
    }

    function updateProgressBar(done, total, text, meta) {
        const textEl = $('fileProgressText');
        const metaEl = $('fileProgressMeta');
        const barEl = $('fileProgressBar');
        if (textEl && text !== undefined) textEl.textContent = text;
        if (metaEl && meta !== undefined) metaEl.textContent = meta;
        if (barEl) {
            const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
            barEl.style.width = pct + '%';
        }
    }

    function updateActionButtons() {
        const startBtn = $('fileStartBtn');
        const pauseBtn = $('filePauseBtn');
        const cancelBtn = $('fileCancelBtn');
        const retryBtn = $('fileRetryBtn');
        const dlBtn = $('fileDownloadBtn');
        const rangeInfo = readRange();
        const scoped = rangeInfo.ok ? getScopedSegments(rangeInfo.set) : state.segments;
        const doneTotal = countTranslated(state.segments);
        const doneScoped = countTranslated(scoped);
        const running = state.status === 'running';
        const extracting = state.status === 'extracting';

        if (startBtn) {
            startBtn.hidden = running || extracting;
            startBtn.disabled = !state.segments.length || running || extracting;
            startBtn.textContent = doneScoped > 0 && doneScoped < scoped.length
                ? tr('file.resumeBtn')
                : tr('file.startBtn');
        }
        if (pauseBtn) pauseBtn.hidden = !running;
        if (cancelBtn) cancelBtn.hidden = !running;
        if (retryBtn) {
            const failedCount = state.failedIds.length;
            retryBtn.hidden = running || extracting || failedCount === 0;
            retryBtn.textContent = tr('file.retryFailedBtn', { count: failedCount });
        }
        if (dlBtn) dlBtn.disabled = !state.segments.length || doneTotal === 0 || extracting;
    }

    function renderWorkspaceMeta() {
        const nameEl = $('fileName');
        const metaEl = $('fileMeta');
        const pdfBtn = $('fileOpenPdfViewerBtn');
        const exportSel = $('fileExportFormat');
        const nativeOpt = exportSel && exportSel.options
            ? Array.from(exportSel.options).find(o => o.value === 'native')
            : null;

        if (nameEl) nameEl.textContent = state.name || '';
        if (metaEl) {
            metaEl.textContent = tr('file.metaSummary', {
                format: (state.format || '').toUpperCase(),
                units: state.unitCount,
                segments: state.segments.length
            });
        }
        if (pdfBtn) pdfBtn.hidden = state.format !== 'pdf';
        if (nativeOpt) {
            nativeOpt.hidden = state.format === 'pdf';
        }
        if (exportSel && state.format === 'pdf' && exportSel.value === 'native') {
            exportSel.value = 'md';
        }
    }

    function renderPreview() {
        const list = $('filePreviewList');
        const moreBtn = $('filePreviewMoreBtn');
        if (!list) return;
        list.textContent = '';

        const rangeInfo = readRange();
        const scoped = rangeInfo.ok ? getScopedSegments(rangeInfo.set) : state.segments;
        const failedSet = new Set(state.failedIds);
        const visible = scoped.slice(0, previewLimit);

        for (const seg of visible) {
            const item = document.createElement('div');
            item.className = 'file-preview-item' + (failedSet.has(seg.id) ? ' failed' : '');

            const label = document.createElement('div');
            label.className = 'file-preview-label';
            label.textContent = (seg.label || seg.id) + (failedSet.has(seg.id) ? ' · ' + tr('file.failedLabel') : '');

            const orig = document.createElement('div');
            orig.className = 'file-preview-orig';
            orig.textContent = seg.text;

            const trans = document.createElement('div');
            const val = state.translations[seg.id];
            if (typeof val === 'string' && val.trim() !== '') {
                trans.className = 'file-preview-trans';
                trans.textContent = val;
            } else {
                trans.className = 'file-preview-trans pending';
                trans.textContent = tr('file.pending');
            }

            item.append(label, orig, trans);
            list.appendChild(item);
        }

        if (moreBtn) {
            const remaining = scoped.length - visible.length;
            moreBtn.hidden = remaining <= 0;
            if (remaining > 0) moreBtn.textContent = tr('file.showMore', { remaining });
        }
    }

    function showWorkspace(visible) {
        const ws = $('fileWorkspace');
        const dz = $('fileDropzone');
        if (ws) ws.hidden = !visible;
        if (dz) dz.hidden = visible;
    }

    async function persistJobSnapshot(override) {
        if (!root.LctFileJobStore || !state.parsedDoc || !state.segments.length) return;
        const { sourceLanguage, targetLanguage } = getLangPair();
        const rangeInput = $('fileRangeInput');
        const biToggle = $('fileBilingualToggle');
        const translations = (override && override.translations) || state.translations;
        const failedIds = (override && override.failedIds) || state.failedIds;
        const doneCount = (override && typeof override.doneCount === 'number')
            ? override.doneCount
            : countTranslated(state.segments);

        const id = await root.LctFileJobStore.saveJob({
            id: state.jobId || undefined,
            signature: state.signature,
            contentHash: state.contentHash,
            name: state.name,
            format: state.format,
            sourceLang: sourceLanguage,
            targetLang: targetLanguage,
            rangeExpr: rangeInput ? rangeInput.value.trim() : '',
            bilingual: !!(biToggle && biToggle.checked),
            unitCount: state.unitCount,
            totalSegments: state.segments.length,
            doneCount,
            failedIds: [...failedIds],
            parsedDoc: state.parsedDoc,
            segments: state.segments,
            translations: { ...translations }
        });
        state.jobId = id;
    }

    async function defaultExtractPdfPages(bytes, onProgress) {
        const pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
        if (ctx && ctx.browserAPI && ctx.browserAPI.runtime && typeof ctx.browserAPI.runtime.getURL === 'function') {
            pdfjs.GlobalWorkerOptions.workerSrc = ctx.browserAPI.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
        }
        const doc = await pdfjs.getDocument({
            data: bytes,
            isEvalSupported: false,
            standardFontDataUrl: ctx.browserAPI.runtime.getURL('vendor/pdfjs/standard_fonts/'),
            cMapUrl: ctx.browserAPI.runtime.getURL('vendor/pdfjs/cmaps/'),
            cMapPacked: true,
            maxImageSize: -1
        }).promise;
        const total = doc.numPages;
        const pages = [];
        for (let i = 1; i <= total; i++) {
            const page = await doc.getPage(i);
            const vp = page.getViewport({ scale: 1 });
            const tc = await page.getTextContent();
            const ex = root.LctPdfParagraphs.extractParagraphs(tc.items, vp);
            pages.push({
                pageNumber: i,
                paragraphs: ex.paragraphs.map(p => p.text)
            });
            if (typeof onProgress === 'function' && (i % 5 === 0 || i === total)) {
                onProgress(i, total);
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }
        return { pageCount: total, pages };
    }

    function buildPdfDocFromPages(extracted) {
        const segments = [];
        const pages = [];
        for (const pg of extracted.pages) {
            const segIds = [];
            pg.paragraphs.forEach((text, idx) => {
                const clean = String(text || '').trim();
                if (!clean) return;
                const id = `pdf-${pg.pageNumber}-${idx + 1}`;
                segments.push({
                    id,
                    unitIndex: pg.pageNumber,
                    label: `p.${pg.pageNumber} #${idx + 1}`,
                    text: clean
                });
                segIds.push(id);
            });
            pages.push({ pageNumber: pg.pageNumber, segIds });
        }
        return {
            parsedDoc: { format: 'pdf', pages, unitCount: extracted.pageCount },
            segments,
            unitCount: extracted.pageCount
        };
    }

    async function applyRestoredJob(saved) {
        state.jobId = saved.id;
        state.translations = { ...(saved.translations || {}) };
        state.failedIds = Array.isArray(saved.failedIds) ? [...saved.failedIds] : [];
        if ($('fileRangeInput') && saved.rangeExpr) $('fileRangeInput').value = saved.rangeExpr;
        if ($('fileBilingualToggle')) $('fileBilingualToggle').checked = !!saved.bilingual;
        const done = countTranslated(state.segments);
        if (done > 0) {
            toast(tr('file.toast.restored', { done, total: state.segments.length }));
        }
    }

    async function loadFile(file) {
        if (!file) return;
        const F = root.LctFileFormats;
        const format = F.detectFormat(file.name, file.type);
        if (!format) {
            toast(tr('file.toast.unsupported'), 'error');
            return;
        }
        const limit = format === 'pdf' ? MAX_PDF_BYTES : MAX_TEXT_BYTES;
        if (typeof file.size === 'number' && file.size > limit) {
            toast(tr('file.toast.tooLarge', { mb: Math.round(limit / (1024 * 1024)) }), 'error');
            return;
        }

        if (runner && runner.isRunning()) {
            runner.cancel(msg => ctx.browserAPI.runtime.sendMessage(msg));
        }

        const myGen = ++loadGeneration;
        const { sourceLanguage, targetLanguage } = getLangPair();
        previewLimit = PREVIEW_PAGE_SIZE;
        state.jobId = null;
        state.contentHash = '';
        state.sourceLang = sourceLanguage;
        state.targetLang = targetLanguage;
        state.name = file.name || 'document';
        state.format = format;
        state.rawPdfBytes = null;
        state.translations = {};
        state.failedIds = [];
        state.status = 'extracting';
        if ($('fileRangeInput')) $('fileRangeInput').value = '';
        if ($('fileRangeError')) $('fileRangeError').hidden = true;

        try {
            if (format === 'pdf') {
                showWorkspace(true);
                updateProgressBar(0, 1, tr('file.progressExtracting', { done: 0, total: '?' }), '');
                const bytes = new Uint8Array(await file.arrayBuffer());
                if (myGen !== loadGeneration) return;
                state.rawPdfBytes = bytes;
                state.contentHash = hashBytes(bytes);
                state.signature = buildSignature(format, state.name, state.contentHash, sourceLanguage, targetLanguage);
                const extractor = (ctx && typeof ctx.extractPdfPages === 'function')
                    ? ctx.extractPdfPages
                    : defaultExtractPdfPages;
                const extracted = await extractor(bytes, (done, total) => {
                    if (myGen === loadGeneration) {
                        updateProgressBar(done, total, tr('file.progressExtracting', { done, total }), '');
                    }
                });
                if (myGen !== loadGeneration) return;
                const built = buildPdfDocFromPages(extracted);
                state.parsedDoc = built.parsedDoc;
                state.segments = built.segments;
                state.unitCount = built.unitCount;
            } else {
                const text = await file.text();
                if (myGen !== loadGeneration) return;
                state.contentHash = hashString(text);
                state.signature = buildSignature(format, state.name, state.contentHash, sourceLanguage, targetLanguage);
                let parsed;
                if (format === 'srt') parsed = F.parseSrt(text);
                else if (format === 'vtt') parsed = F.parseVtt(text);
                else if (format === 'md') parsed = F.parseMarkdown(text);
                else parsed = F.parseTxt(text);
                state.parsedDoc = parsed;
                state.segments = parsed.segments;
                state.unitCount = parsed.unitCount;
                showWorkspace(true);
            }

            if (root.LctFileJobStore) {
                const existing = await root.LctFileJobStore.findJobBySignature(state.signature);
                if (myGen !== loadGeneration) return;
                if (existing) await applyRestoredJob(existing);
            }

            state.status = 'idle';
            const done = countTranslated(state.segments);
            renderWorkspaceMeta();
            renderPreview();
            if (format === 'pdf' && state.segments.length === 0) {
                const msg = tr('file.pdfNoText');
                updateProgressBar(0, 0, msg, '');
                toast(msg);
            } else {
                updateProgressBar(
                    done,
                    state.segments.length,
                    done > 0 ? tr('file.progressPaused', { done, total: state.segments.length }) : tr('file.progressReady'),
                    ''
                );
            }
            updateActionButtons();
            await refreshSavedJobs();
        } catch (e) {
            if (myGen !== loadGeneration) return;
            state.status = 'idle';
            showWorkspace(false);
            toast(tr('file.toast.extractError', { message: (e && e.message) || String(e) }), 'error');
        }
    }

    async function startTranslation({ onlyFailed = false } = {}) {
        if (!state.segments.length || !runner) return;
        const model = ctx && typeof ctx.getSelectedModel === 'function' ? ctx.getSelectedModel() : null;
        if (!model) {
            toast(tr('error.noModel'), 'error');
            return;
        }
        const rangeInfo = readRange();
        if (!rangeInfo.ok) return;

        const myLoadGen = loadGeneration;
        const { sourceLanguage, targetLanguage } = getLangPair();
        state.sourceLang = sourceLanguage;
        state.targetLang = targetLanguage;
        state.status = 'running';
        updateActionButtons();

        const send = message => ctx.browserAPI.runtime.sendMessage(message);
        const res = await runner.run({
            segments: state.segments,
            translations: state.translations,
            failedIds: state.failedIds,
            allowedUnits: rangeInfo.set,
            onlyFailed,
            sourceLanguage,
            targetLanguage,
            send,
            onProgress: p => {
                if (myLoadGen !== loadGeneration) return;
                const meta = p.etaSeconds !== null ? tr('file.eta', { seconds: p.etaSeconds }) : '';
                updateProgressBar(
                    p.done,
                    p.total,
                    tr('file.progressRunning', { done: p.done, total: p.total, percent: p.percent }),
                    meta
                );
            },
            onSave: async snap => {
                if (myLoadGen !== loadGeneration) return;
                state.translations = snap.translations;
                state.failedIds = snap.failedIds;
                renderPreview();
                updateActionButtons();
                await persistJobSnapshot(snap);
            }
        });

        if (myLoadGen !== loadGeneration) return;
        state.translations = res.translations;
        state.failedIds = res.failedIds;
        state.status = res.status;
        renderPreview();
        updateActionButtons();
        await refreshSavedJobs();

        if (res.status === 'done') {
            updateProgressBar(res.doneCount, res.totalSegments, tr('file.progressDone', { done: res.doneCount, total: res.totalSegments }), '');
            toast(tr('file.toast.done'));
        } else if (res.status === 'paused') {
            updateProgressBar(res.doneCount, res.totalSegments, tr('file.progressPaused', { done: res.doneCount, total: res.totalSegments }), '');
            toast(res.error ? tr('error.prefix', { message: res.error }) : tr('file.toast.paused'), res.error ? 'error' : undefined);
        } else if (res.status === 'cancelled') {
            updateProgressBar(res.doneCount, res.totalSegments, tr('file.progressCancelled', { done: res.doneCount, total: res.totalSegments }), '');
            toast(tr('file.toast.cancelled'));
        }
    }

    function pauseTranslation() {
        if (!runner) return;
        runner.pause(msg => ctx.browserAPI.runtime.sendMessage(msg));
    }

    function cancelTranslation() {
        if (!runner) return;
        runner.cancel(msg => ctx.browserAPI.runtime.sendMessage(msg));
    }

    function buildPdfPlainOrMd(format, bilingual, rangeSet) {
        const segMap = new Map(state.segments.map(s => [s.id, s]));
        const pages = (state.parsedDoc && Array.isArray(state.parsedDoc.pages)) ? state.parsedDoc.pages : [];
        const sections = [];

        for (const pg of pages) {
            if (rangeSet && !rangeSet.has(pg.pageNumber)) continue;
            const blocks = [];
            for (const id of (pg.segIds || [])) {
                const seg = segMap.get(id);
                if (!seg) continue;
                const val = state.translations[id];
                const hasTrans = typeof val === 'string' && val.trim() !== '';
                if (!bilingual) {
                    blocks.push(hasTrans ? val : seg.text);
                } else {
                    blocks.push(hasTrans ? `${seg.text}\n${val}` : seg.text);
                }
            }
            if (!blocks.length) continue;
            const heading = format === 'md'
                ? `## ページ ${pg.pageNumber}`
                : `--- ページ ${pg.pageNumber} ---`;
            sections.push(heading + '\n\n' + blocks.join('\n\n'));
        }
        return sections.join('\n\n');
    }

    function downloadResult() {
        if (!state.segments.length || !state.parsedDoc) return;
        const F = root.LctFileFormats;
        const { sourceLanguage, targetLanguage } = getLangPair();
        const biToggle = $('fileBilingualToggle');
        const exportSel = $('fileExportFormat');
        const bilingual = !!(biToggle && biToggle.checked);
        const requested = (exportSel && exportSel.value) || 'native';
        const effectiveFormat = requested === 'native' ? state.format : requested;
        const rangeInfo = readRange();
        const rangeSet = rangeInfo.ok ? rangeInfo.set : null;

        let content = '';
        let mime = 'text/plain;charset=utf-8';
        let ext = effectiveFormat;

        if (effectiveFormat === 'html') {
            content = F.buildBilingualHtml({
                title: state.name,
                segments: getScopedSegments(rangeSet),
                translations: state.translations,
                sourceLang: sourceLanguage,
                targetLang: targetLanguage,
                bilingual
            });
            mime = 'text/html;charset=utf-8';
        } else if (state.format === 'pdf') {
            content = buildPdfPlainOrMd(effectiveFormat === 'md' ? 'md' : 'txt', bilingual, rangeSet);
            ext = effectiveFormat === 'md' ? 'md' : 'txt';
            mime = effectiveFormat === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
        } else if (effectiveFormat === 'srt') {
            content = F.buildSrt(state.parsedDoc, state.translations, { bilingual });
        } else if (effectiveFormat === 'vtt') {
            content = F.buildVtt(state.parsedDoc, state.translations, { bilingual });
            mime = 'text/vtt;charset=utf-8';
        } else if (effectiveFormat === 'md' && state.format === 'md') {
            content = F.buildMarkdown(state.parsedDoc, state.translations, { bilingual });
            mime = 'text/markdown;charset=utf-8';
        } else if (effectiveFormat === 'txt' && state.format === 'txt') {
            content = F.buildTxt(state.parsedDoc, state.translations, { bilingual });
        } else {
            // Cross-format export (e.g. .srt -> .md / .txt)
            const scoped = getScopedSegments(rangeSet);
            content = scoped.map(seg => {
                const val = state.translations[seg.id];
                const hasTrans = typeof val === 'string' && val.trim() !== '';
                if (!bilingual) return hasTrans ? val : seg.text;
                return hasTrans ? `${seg.text}\n${val}` : seg.text;
            }).join('\n\n');
            mime = effectiveFormat === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
        }

        const filename = F.buildOutputFilename(state.name, targetLanguage, ext, { bilingual });
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        toast(tr('file.toast.downloaded', { name: filename }));
    }

    async function openInPdfViewer() {
        if (state.format !== 'pdf') return;
        if (!state.rawPdfBytes) {
            toast(tr('file.toast.noPdfBytes'), 'error');
            return;
        }
        if (!root.LctPdfStore) return;
        const id = await root.LctPdfStore.savePdf(state.rawPdfBytes, { name: state.name });
        const url = ctx.browserAPI.runtime.getURL('pdf/viewer.html?id=' + encodeURIComponent(id));
        if (typeof ctx.openUrl === 'function') {
            ctx.openUrl(url);
        } else if (ctx.browserAPI.tabs && typeof ctx.browserAPI.tabs.create === 'function') {
            ctx.browserAPI.tabs.create({ url });
        } else {
            window.open(url, '_blank', 'noopener');
        }
    }

    async function refreshSavedJobs() {
        const section = $('savedJobsSection');
        const list = $('savedJobsList');
        if (!section || !list || !root.LctFileJobStore) return;
        const jobs = await root.LctFileJobStore.listJobs();
        list.textContent = '';
        if (!jobs.length) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        for (const job of jobs) {
            const row = document.createElement('div');
            row.className = 'saved-job-row';

            const info = document.createElement('div');
            info.className = 'saved-job-info';
            const name = document.createElement('span');
            name.className = 'saved-job-name';
            name.textContent = job.name;
            const meta = document.createElement('span');
            meta.className = 'saved-job-meta';
            meta.textContent = tr('file.jobProgress', {
                done: job.doneCount,
                total: job.totalSegments,
                lang: `${job.sourceLang} → ${job.targetLang}`
            });
            info.append(name, meta);

            const actions = document.createElement('div');
            actions.className = 'saved-job-actions';
            const resumeBtn = document.createElement('button');
            resumeBtn.type = 'button';
            resumeBtn.className = 'file-secondary-btn';
            resumeBtn.textContent = tr('file.jobResume');
            resumeBtn.addEventListener('click', () => resumeSavedJob(job.id));

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'file-secondary-btn';
            delBtn.textContent = tr('file.jobDelete');
            delBtn.addEventListener('click', () => deleteSavedJob(job.id));

            actions.append(resumeBtn, delBtn);
            row.append(info, actions);
            list.appendChild(row);
        }
    }

    async function resumeSavedJob(jobId) {
        if (!root.LctFileJobStore) return;
        const job = await root.LctFileJobStore.loadJob(jobId);
        if (!job) return;
        if (runner && runner.isRunning()) {
            runner.cancel(msg => ctx.browserAPI.runtime.sendMessage(msg));
        }
        loadGeneration++;
        previewLimit = PREVIEW_PAGE_SIZE;
        state.jobId = job.id;
        state.signature = job.signature || '';
        state.contentHash = job.contentHash || '';
        state.sourceLang = job.sourceLang || getLangPair().sourceLanguage;
        state.targetLang = job.targetLang || getLangPair().targetLanguage;
        state.name = job.name || 'document';
        state.format = job.format || 'txt';
        state.rawPdfBytes = null;
        state.parsedDoc = job.parsedDoc || null;
        state.segments = Array.isArray(job.segments) ? job.segments : [];
        state.unitCount = job.unitCount || 0;
        state.translations = { ...(job.translations || {}) };
        state.failedIds = Array.isArray(job.failedIds) ? [...job.failedIds] : [];
        state.status = 'idle';

        if (ctx && typeof ctx.setLanguages === 'function') {
            ctx.setLanguages(state.sourceLang, state.targetLang);
        }

        if ($('fileRangeInput')) $('fileRangeInput').value = job.rangeExpr || '';
        if ($('fileBilingualToggle')) $('fileBilingualToggle').checked = !!job.bilingual;

        showWorkspace(true);
        renderWorkspaceMeta();
        renderPreview();
        const done = countTranslated(state.segments);
        updateProgressBar(done, state.segments.length, tr('file.progressPaused', { done, total: state.segments.length }), '');
        updateActionButtons();
    }

    async function deleteSavedJob(jobId) {
        if (!root.LctFileJobStore) return;
        await root.LctFileJobStore.deleteJob(jobId);
        if (state.jobId === jobId) state.jobId = null;
        await refreshSavedJobs();
    }

    function configure(options) {
        ctx = options;
    }

    function init() {
        if (!runner && root.LctFileTranslateRunner) {
            runner = root.LctFileTranslateRunner.createRunner();
        }
        const textTab = $('modeTabText');
        const fileTab = $('modeTabFile');
        const dz = $('fileDropzone');
        const input = $('fileInput');
        const pickBtn = $('filePickBtn');

        if (textTab) textTab.addEventListener('click', () => setMode('text'));
        if (fileTab) fileTab.addEventListener('click', () => setMode('file'));
        if ($('fileSwapBtn')) {
            $('fileSwapBtn').addEventListener('click', () => {
                if (ctx && typeof ctx.swapLanguages === 'function') ctx.swapLanguages();
            });
        }
        if (pickBtn && input) {
            pickBtn.addEventListener('click', e => { e.stopPropagation(); input.click(); });
        }
        if (dz && input) {
            dz.addEventListener('click', () => input.click());
            dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
            dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
            dz.addEventListener('drop', e => {
                e.preventDefault();
                dz.classList.remove('dragover');
                const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
                loadFile(file);
            });
        }
        if (input) {
            input.addEventListener('change', () => {
                const file = input.files && input.files[0];
                loadFile(file);
                input.value = '';
            });
        }
        if ($('fileChangeBtn')) {
            $('fileChangeBtn').addEventListener('click', () => {
                loadGeneration++;
                if (runner && runner.isRunning()) cancelTranslation();
                showWorkspace(false);
            });
        }
        if ($('fileOpenPdfViewerBtn')) $('fileOpenPdfViewerBtn').addEventListener('click', openInPdfViewer);
        if ($('fileStartBtn')) $('fileStartBtn').addEventListener('click', () => startTranslation());
        if ($('filePauseBtn')) $('filePauseBtn').addEventListener('click', pauseTranslation);
        if ($('fileCancelBtn')) $('fileCancelBtn').addEventListener('click', cancelTranslation);
        if ($('fileRetryBtn')) $('fileRetryBtn').addEventListener('click', () => startTranslation({ onlyFailed: true }));
        if ($('fileDownloadBtn')) $('fileDownloadBtn').addEventListener('click', downloadResult);
        if ($('fileRangeInput')) {
            $('fileRangeInput').addEventListener('input', () => {
                previewLimit = PREVIEW_PAGE_SIZE;
                renderPreview();
                updateActionButtons();
            });
        }
        if ($('filePreviewMoreBtn')) {
            $('filePreviewMoreBtn').addEventListener('click', () => {
                previewLimit += PREVIEW_PAGE_SIZE;
                renderPreview();
            });
        }

        syncLanguageUI();
        refreshSavedJobs();
    }

    root.LctTranslatorFileUI = {
        configure,
        init,
        setMode,
        syncLanguageUI,
        loadFile,
        startTranslation,
        pauseTranslation,
        cancelTranslation,
        downloadResult,
        openInPdfViewer,
        refreshSavedJobs,
        resumeSavedJob,
        deleteSavedJob
    };
})(typeof window !== 'undefined' ? window : globalThis);
