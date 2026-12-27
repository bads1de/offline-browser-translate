/**
 * Mail banner session (Gmail / Outlook on the web): shared core for both
 * sites. The site finder (`mail/gmail.js` / `mail/outlook.js`) decides which
 * elements are opened message bodies; this module owns everything else:
 *
 *   - Watching for message bodies appearing (SPA navigation, thread switches)
 *   - Showing a banner above a body whose language differs from the target
 *   - Translating that one body on click, chunk by chunk, in place
 *   - Restoring the exact original text nodes afterwards, or hiding the
 *     banner for that message with ×
 *
 * Translations ride the existing background TRANSLATE path through
 * `LctTranslateClient` (silentPartials: the DOM pipeline must not see these
 * items). The page-translation primitives (textNodeMap and friends) are NOT
 * used: they are page-global singletons keyed to the whole document, and
 * driving them from here would corrupt an Alt+A run in progress. Each body
 * keeps its own restore list instead.
 *
 * Loaded as a classic script on mail hosts only (manifest content_scripts),
 * after `translate-client.js` and `mail/lang-detect.js`. Self-contained:
 * `browserAPI` is defined locally because the content/ fragments that
 * normally provide it are not loaded on these pages.
 */
(function (root) {
    'use strict';
    if (root.LctMailSession) return;

    const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
    const Detector = root.LctMailLangDetect;

    const BATCH_SIZE = 8;
    const SCAN_DEBOUNCE_MS = 350;
    const MIN_BANNER_TEXT = 40;

    const jaUI = () => (navigator.language || '').toLowerCase().startsWith('ja');
    const t = (en, jp) => (jaUI() ? jp : en);

    // Detector returns ISO codes ('en', 'ja', …); the banner speaks in
    // language names. Intl.DisplayNames gives the name in the UI language
    // without shipping a translation table for every code.
    function languageName(code) {
        if (!code) return '';
        try {
            const locale = jaUI() ? 'ja' : 'en';
            return new Intl.DisplayNames([locale], { type: 'language' }).of(code) || code;
        } catch (e) {
            return code;
        }
    }

    // The finders register themselves; pick by host so session.js can be
    // loaded on both sites' pages regardless of which finder is present.
    function finderForHost(hostname) {
        const host = hostname || location.hostname || '';
        if (host === 'mail.google.com') return root.LctMailGmail || null;
        if (host.startsWith('outlook.')) return root.LctMailOutlook || null;
        return null;
    }

    // Banner dismissal is per message body *content*: when the same thread is
    // reopened Gmail rebuilds the DOM, so element identity alone is not
    // enough. Keying on the leading text keeps × effective across rebuilds.
    function bodyKey(bodyEl) {
        const text = (bodyEl.innerText || bodyEl.textContent || '').trim();
        return text.slice(0, 240);
    }

    // ------------------------------------------------------------------ setup

    let settings = null;          // null until GET_SETTINGS resolves
    let observer = null;
    let scanTimer = null;
    let generation = 0;           // bumped by disable(); stale runs check it
    const banners = new Map();    // bodyEl -> banner record
    const dismissed = new Set();  // bodyKey()s the user closed with ×

    function isEnabled() {
        return !!(settings && settings.mailBannerEnabled);
    }

    function targetLanguage() {
        return String((settings && settings.targetLanguage) || '')
            .split('-')[0].toLowerCase();
    }

    function debug(...args) {
        if (settings && settings.debug) console.log('[MailBanner]', ...args);
    }

    // ------------------------------------------------------------ banner DOM

    function buildBanner(record) {
        const host = document.createElement('div');
        host.className = 'lct-mail-banner-host';
        host.style.cssText = 'display:block;';
        host.setAttribute('translate', 'no');
        const shadow = host.attachShadow({ mode: 'closed' });

        const style = document.createElement('style');
        style.textContent = `
:host{display:block}
.bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 12px;padding:8px 12px;border-radius:8px;
 font:13px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,'Noto Sans',sans-serif;
 color:#F2EDEE;background:#12121A;border:1px solid #D64560}
.bar[hidden]{display:none}
.label{font-weight:600}
button{font:inherit;font-weight:600;border:0;border-radius:6px;padding:4px 10px;cursor:pointer;background:#D64560;color:#fff}
button:hover{background:#E85A72}
button.secondary{background:transparent;color:#F2EDEE;border:1px solid #D64560}
button.secondary:hover{background:rgba(214,69,96,0.18)}
button[disabled]{opacity:.6;cursor:default}
button:focus-visible{outline:2px solid #E85A72;outline-offset:2px}
.status{color:#9A94A3}
.error{color:#E85A72}
.close{margin-left:auto;background:transparent;color:#9A94A3;border:0;font-size:15px;line-height:1;padding:2px 6px}
.close:hover{background:rgba(214,69,96,0.18);color:#F2EDEE}
@media (prefers-color-scheme:light){
 .bar{color:#1C1A1E;background:#ffffff;border-color:#A62B42}
 .status{color:#6b6770}.error{color:#A62B42}
 button{background:#A62B42;color:#fff}
 button:hover{background:#D64560}
 button.secondary{color:#1C1A1E;border-color:#A62B42;background:transparent}
 button.secondary:hover{background:#FDEEF1}
 .close{color:#6b6770}.close:hover{background:#FDEEF1;color:#1C1A1E}
}`;
        const bar = document.createElement('div');
        bar.className = 'bar';

        const label = document.createElement('span');
        label.className = 'label';

        const translateBtn = document.createElement('button');
        translateBtn.type = 'button';
        translateBtn.addEventListener('click', () => { void startTranslation(record); });

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'secondary';
        toggleBtn.hidden = true;
        toggleBtn.addEventListener('click', () => { toggleOriginal(record); });

        const status = document.createElement('span');
        status.className = 'status';

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'close';
        closeBtn.textContent = '×';
        closeBtn.title = t('Hide banner for this message', 'このメールではバナーを隠す');
        closeBtn.addEventListener('click', () => { dismiss(record); });

        bar.append(label, translateBtn, toggleBtn, status, closeBtn);
        shadow.append(style, bar);
        return { host, label, translateBtn, toggleBtn, status, closeBtn };
    }

    function refreshBanner(record) {
        if (!record || !record.ui) return;
        const { label, translateBtn, toggleBtn, status } = record.ui;
        const langName = languageName(record.detectedLanguage);
        label.textContent = langName
            ? t(`This message looks like it is in ${langName}.`, `このメールは${langName}のようです。`)
            : t('This message is in another language.', 'このメールは別の言語のようです。');
        translateBtn.textContent = t('Translate', '翻訳');
        toggleBtn.textContent = record.showingTranslation
            ? t('Show original', '原文を表示')
            : t('Show translation', '訳を表示');
        translateBtn.hidden = record.state === 'translating' || record.state === 'done';
        translateBtn.disabled = record.state === 'translating';
        toggleBtn.hidden = record.state !== 'done';
        if (record.state === 'translating') {
            const total = record.items ? record.items.length : 0;
            status.textContent = total
                ? t(`Translating… ${record.applied}/${total}`, `翻訳中… ${record.applied}/${total}`)
                : t('Translating…', '翻訳中…');
            status.className = 'status';
        } else if (record.state === 'error') {
            status.textContent = record.error || t('Translation failed', '翻訳に失敗しました');
            status.className = 'status error';
        } else if (record.state === 'done') {
            status.textContent = t('Translated', '翻訳済み');
            status.className = 'status';
        } else {
            status.textContent = '';
            status.className = 'status';
        }
    }

    // ------------------------------------------------------------- translation

    // Long mails can leave part of the body mounted off-screen; collecting
    // without a visibility filter avoids leaving chunks untranslated.
    function collectItems(bodyEl) {
        const walker = document.createTreeWalker(bodyEl, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const parent = node.parentElement;
                if (!parent || !parent.isConnected) return NodeFilter.FILTER_REJECT;
                if (parent.closest('script,style,code,pre,[translate="no"]')) {
                    return NodeFilter.FILTER_REJECT;
                }
                const text = node.textContent || '';
                if (!text.trim()) return NodeFilter.FILTER_REJECT;
                if (!/\p{L}/u.test(text)) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        const items = [];
        let node;
        let id = 0;
        while ((node = walker.nextNode())) {
            const original = node.textContent;
            const trimmed = original.trim();
            if (trimmed.length < 2) continue;
            items.push({
                id: id++,
                node,
                original,
                // Keep leading/trailing whitespace of the node itself; the
                // model only ever sees the trimmed core.
                leading: original.slice(0, original.length - original.trimStart().length),
                trailing: original.slice(original.trimEnd().length),
                core: trimmed
            });
        }
        return items;
    }

    function applyTranslation(item, translated) {
        item.node.textContent = item.leading + translated + item.trailing;
    }

    function restoreItem(item) {
        item.node.textContent = item.original;
    }

    async function startTranslation(record) {
        if (!record || record.state === 'translating') return;
        // A re-translate after a partial failure restarts from the originals,
        // so stale half-applied text never mixes into the next attempt.
        for (const done of record.doneItems || []) restoreItem(done);
        record.doneItems = [];

        const gen = generation;
        record.state = 'translating';
        record.error = '';
        record.applied = 0;
        record.items = collectItems(record.body);
        refreshBanner(record);
        if (!record.items.length) {
            record.state = 'idle';
            refreshBanner(record);
            return;
        }

        const target = targetLanguage();
        const source = record.detectedLanguage || 'auto';
        try {
            for (let start = 0; start < record.items.length; start += BATCH_SIZE) {
                if (gen !== generation || record.state !== 'translating') return;
                const batch = record.items.slice(start, start + BATCH_SIZE);
                const response = await root.LctTranslateClient.translate(
                    (message) => browserAPI.runtime.sendMessage(message),
                    batch.map((item) => ({ id: item.id, text: item.core })),
                    { targetLanguage: target, sourceLanguage: source }
                );
                if (gen !== generation || record.state !== 'translating') return;

                const byId = new Map();
                for (const entry of (response && response.translations) || []) {
                    if (entry && !entry.error && typeof entry.text === 'string' && entry.text.trim()) {
                        byId.set(entry.id, entry.text.trim());
                    }
                }
                for (const item of batch) {
                    const translated = byId.get(item.id);
                    if (translated === undefined) continue;
                    applyTranslation(item, translated);
                    record.translatedByNode.set(item.node, translated);
                    record.doneItems.push(item);
                    record.applied++;
                }
                refreshBanner(record);
            }
            if (gen !== generation || record.state !== 'translating') return;
            record.state = record.doneItems.length ? 'done' : 'error';
            if (!record.doneItems.length) {
                record.error = t('Translation failed', '翻訳に失敗しました');
            }
            record.showingTranslation = record.state === 'done';
        } catch (e) {
            if (gen !== generation) return;
            record.state = 'error';
            record.error = (e && e.message) || t('Translation failed', '翻訳に失敗しました');
        }
        refreshBanner(record);
    }

    function toggleOriginal(record) {
        if (!record || record.state !== 'done') return;
        if (record.showingTranslation) {
            for (const item of record.doneItems) restoreItem(item);
            record.showingTranslation = false;
        } else {
            for (const item of record.doneItems) {
                const translated = record.translatedByNode && record.translatedByNode.get(item.node);
                if (typeof translated === 'string') applyTranslation(item, translated);
            }
            record.showingTranslation = true;
        }
        refreshBanner(record);
    }

    function dismiss(record) {
        if (!record) return;
        if (record.state === 'translating') record.state = 'idle';
        for (const item of record.doneItems || []) restoreItem(item);
        dismissed.add(record.key);
        removeRecord(record);
    }

    function removeRecord(record) {
        if (!record) return;
        if (record.ui && record.ui.host) record.ui.host.remove();
        banners.delete(record.body);
    }

    function teardown() {
        generation++;
        for (const record of [...banners.values()]) {
            if (record.state === 'translating') record.state = 'idle';
            for (const item of record.doneItems || []) restoreItem(item);
            removeRecord(record);
        }
        banners.clear();
    }

    // ---------------------------------------------------------------- scanning

    function scan() {
        if (!isEnabled()) return;
        const finder = finderForHost(location.hostname);
        if (!finder) {
            debug('scan: no finder for host', location.hostname);
            return;
        }

        const bodies = finder.findBodies(document);
        const live = new Set(bodies);
        debug('scan: bodies=', bodies.length, 'target=', targetLanguage());

        for (const body of bodies) {
            if (banners.has(body)) continue;
            const key = bodyKey(body);
            if (dismissed.has(key)) {
                debug('scan: dismissed', key.slice(0, 40));
                continue;
            }
            const text = body.innerText || body.textContent || '';
            if (text.trim().length < MIN_BANNER_TEXT) {
                debug('scan: too short', text.trim().length);
                continue;
            }
            const detected = Detector ? Detector.detectLanguage(text) : null;
            const confidentDetection = detected && detected.language && detected.confidence >= 0.55;
            if (!confidentDetection || detected.language === targetLanguage()) {
                debug('scan: no banner needed', detected);
                continue;
            }
            const record = {
                body,
                key,
                state: 'idle',
                detectedLanguage: detected.language,
                items: null,
                doneItems: [],
                translatedByNode: new Map(),
                applied: 0,
                error: '',
                showingTranslation: false,
                ui: null
            };
            // Remember each translation as it lands so "Show translation"
            // after a restore reapplies the same text instead of re-sending.
            record.ui = buildBanner(record);
            if (body.parentNode) body.parentNode.insertBefore(record.ui.host, body);
            banners.set(body, record);
            refreshBanner(record);
        }

        for (const [body, record] of [...banners.entries()]) {
            if (!live.has(body) || !body.isConnected) removeRecord(record);
        }
    }

    function scheduleScan() {
        if (scanTimer) return;
        scanTimer = setTimeout(() => {
            scanTimer = null;
            scan();
        }, SCAN_DEBOUNCE_MS);
    }

    function startObserving() {
        if (observer) return;
        observer = new MutationObserver((mutations) => {
            // Our own banner insertions and text replacements also mutate;
            // rescanning is idempotent, and the debounce keeps it cheap.
            let relevant = false;
            for (const mutation of mutations) {
                if (mutation.type === 'childList') { relevant = true; break; }
            }
            if (relevant) scheduleScan();
        });
        observer.observe(document.body || document.documentElement, {
            childList: true,
            subtree: true
        });
    }

    function stopObserving() {
        if (observer) { observer.disconnect(); observer = null; }
        if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    }

    // ------------------------------------------------------------------ wiring

    async function loadSettings() {
        try {
            const res = await browserAPI.runtime.sendMessage({ type: 'GET_SETTINGS' });
            if (res && res.settings) settings = res.settings;
        } catch (e) { /* background asleep: retry on next storage change */ }
        // Observe even while the first GET_SETTINGS is still pending or failed:
        // the storage listener flips `settings` in place, and a scan scheduled
        // before that resolves would otherwise never be re-run.
        startObserving();
        if (isEnabled()) scan();
        debug('settings loaded, enabled=', isEnabled(), 'target=', targetLanguage());
    }

    browserAPI.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.settings) return;
        const next = changes.settings.newValue;
        if (!next) return;
        const wasEnabled = isEnabled();
        settings = next;
        if (isEnabled()) {
            startObserving();
            scheduleScan();
        } else if (wasEnabled) {
            teardown();
            stopObserving();
        }
    });

    root.LctMailSession = {
        scan,
        isEnabled,
        _test: {
            collectItems,
            applyTranslation,
            restoreItem,
            bodyKey,
            startTranslation,
            MANAGED: { BATCH_SIZE, MIN_BANNER_TEXT }
        }
    };

    void loadSettings();
})(typeof window !== 'undefined' ? window : globalThis);
