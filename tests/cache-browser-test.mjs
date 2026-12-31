// Regression tests for translation cache browsing, search, and partial deletion.
// Run: node tests/cache-browser-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  ok  ' + name); }
    else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail) console.log('      ' + String(detail));
    }
}

function loadCacheModule(indexedDBImpl) {
    const ctx = {
        console,
        Date,
        Math,
        Map,
        Array,
        Promise,
        indexedDB: indexedDBImpl
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('cache/store.js'), ctx);
    vm.runInContext(read('cache/cache.js'), ctx);
    return ctx;
}

// ============================================================================
// 1. parseCacheKey & memory-only fallback (hardened browsers without IDB)
// ============================================================================
console.log('1. parseCacheKey & memory-only cacheList / cacheDeleteMany:');
{
    const failingIdb = {
        open() {
            const req = {};
            queueMicrotask(() => {
                req.error = new Error('IDB blocked');
                if (req.onerror) req.onerror();
            });
            return req;
        }
    };
    const c = loadCacheModule(failingIdb);
    const k1 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Hello world');
    const k2 = c.cacheKey('qwen3', 'en', 'ja', 'simple', 'Good morning');
    const k3 = c.cacheKey('plamo-3', 'fr', 'en', 'default', 'Bonjour');

    const parsed = c.parseCacheKey(k1);
    check('parseCacheKey extracts model, source, target, format, sourceText',
        parsed.model === 'plamo-3' && parsed.source === 'en' && parsed.target === 'ja'
        && parsed.format === 'default' && parsed.sourceText === 'Hello world');

    await c.cacheSetMany([
        [k1, 'こんにちは世界'],
        [k2, 'おはようございます'],
        [k3, 'Good day']
    ]);

    const all = await c.cacheList({ limit: 10, offset: 0 });
    check('memory cacheList returns all 3 entries newest-first',
        all.total === 3 && all.items.length === 3 && all.items[0].key === k3 && all.items[2].key === k1);

    const byTrans = await c.cacheList({ query: 'おはよう' });
    check('memory cacheList searches translated text',
        byTrans.total === 1 && byTrans.items[0].key === k2);

    const byModel = await c.cacheList({ query: 'PLAMO-3' });
    check('memory cacheList searches model case-insensitively',
        byModel.total === 2 && byModel.items.every(i => i.model === 'plamo-3'));

    const page1 = await c.cacheList({ limit: 2, offset: 0 });
    const page2 = await c.cacheList({ limit: 2, offset: 2 });
    check('memory cacheList paginates with hasMore',
        page1.items.length === 2 && page1.hasMore === true
        && page2.items.length === 1 && page2.hasMore === false);

    const del = await c.cacheDeleteMany([k2]);
    const afterDel = await c.cacheList({});
    const countAfter = await c.cacheCount();
    check('memory cacheDeleteMany removes only the targeted entry',
        del.deleted === 1 && afterDel.total === 2 && countAfter === 2
        && !afterDel.items.some(i => i.key === k2));
}

// ============================================================================
// 2. IndexedDB-backed cacheList & cacheDeleteMany
// ============================================================================
console.log('2. IndexedDB-backed cacheList & cacheDeleteMany:');
{
    const records = new Map();
    let cursorSteps = 0;
    let advanceCalls = [];
    const mockDb = {
        objectStoreNames: { contains: () => true },
        transaction() {
            const tx = {
                oncomplete: null,
                onerror: null,
                objectStore() {
                    return {
                        put(rec) { records.set(rec.k, { ...rec }); },
                        delete(k) { records.delete(k); },
                        clear() {
                            const r = {};
                            queueMicrotask(() => { records.clear(); if (r.onsuccess) r.onsuccess(); });
                            return r;
                        },
                        count() {
                            const r = {};
                            queueMicrotask(() => { r.result = records.size; if (r.onsuccess) r.onsuccess(); });
                            return r;
                        },
                        get(k) {
                            const r = {};
                            queueMicrotask(() => { r.result = records.get(k); if (r.onsuccess) r.onsuccess(); });
                            return r;
                        },
                        index() {
                            return {
                                openCursor(_range, dir) {
                                    const sorted = Array.from(records.values())
                                        .sort((a, b) => dir === 'prev' ? (b.ts - a.ts) : (a.ts - b.ts));
                                    let idx = 0;
                                    const req = {};
                                    const step = () => {
                                        queueMicrotask(() => {
                                            cursorSteps++;
                                            if (idx >= sorted.length) {
                                                req.result = null;
                                            } else {
                                                const curIdx = idx;
                                                const val = sorted[idx++];
                                                req.result = {
                                                    value: val,
                                                    delete() { records.delete(val.k); },
                                                    advance(n) {
                                                        advanceCalls.push(n);
                                                        idx = curIdx + n;
                                                        step();
                                                    },
                                                    continue: step
                                                };
                                            }
                                            if (req.onsuccess) req.onsuccess();
                                        });
                                    };
                                    step();
                                    return req;
                                }
                            };
                        }
                    };
                }
            };
            queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
            return tx;
        }
    };
    const mockIdb = {
        open() {
            const req = { result: mockDb };
            queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
            return req;
        }
    };

    const c = loadCacheModule(mockIdb);
    const k1 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Older text');
    const k2 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Newer text');
    records.set(k1, { k: k1, v: '古い訳文', ts: 1000 });
    records.set(k2, { k: k2, v: '新しい訳文', ts: 2000 });

    const list = await c.cacheList({ limit: 10, offset: 0 });
    check('IDB cacheList orders by timestamp descending',
        list.total === 2 && list.items[0].key === k2 && list.items[0].ts === 2000 && list.items[1].key === k1);

    const filtered = await c.cacheList({ query: 'older' });
    check('IDB cacheList filters by source text',
        filtered.total === 1 && filtered.items[0].key === k1);

    // Fast path verification: advance(offset) + early stop without scanning trailing rows
    const k3 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Third text');
    const k4 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Fourth text');
    const k5 = c.cacheKey('plamo-3', 'en', 'ja', 'default', 'Fifth text');
    records.set(k3, { k: k3, v: '3番目', ts: 3000 });
    records.set(k4, { k: k4, v: '4番目', ts: 4000 });
    records.set(k5, { k: k5, v: '5番目', ts: 5000 });
    cursorSteps = 0;
    advanceCalls = [];
    const paged = await c.cacheList({ limit: 2, offset: 2 });
    check('IDB unfiltered cacheList uses advance(offset) and stops early at limit',
        paged.total === 5
        && paged.hasMore === true
        && paged.items.length === 2
        && paged.items[0].key === k3
        && paged.items[1].key === k2
        && advanceCalls.length === 1 && advanceCalls[0] === 2
        && cursorSteps === 3, // 1 initial (advance) + 2 items collected, never visits k1
        `steps=${cursorSteps} advance=${JSON.stringify(advanceCalls)} items=${paged.items.map(i => i.sourceText)}`);

    const del = await c.cacheDeleteMany([k1, k1]);
    const remaining = await c.cacheList({});
    const count = await c.cacheCount();
    check('IDB cacheDeleteMany deduplicates keys, deletes from IndexedDB, and updates count',
        del.deleted === 1 && remaining.total === 4 && count === 4 && !remaining.items.some(i => i.key === k1));
}

// ============================================================================
// 3. Background & Options wiring (including cache -> glossary quick-fix)
// ============================================================================
console.log('3. Background & Options wiring:');
{
    const bgMsg = read('background/messages.js');
    const optsHtml = read('options/options.html');
    const cacheJs = read('options/cache.js');
    const glossaryJs = read('options/glossary.js');
    const optsI18n = read('options/i18n.js');

    check('background/messages.js handles CACHE_LIST, CACHE_DELETE, and ADD_GLOSSARY_TERM',
        bgMsg.includes("case 'CACHE_LIST':")
        && bgMsg.includes("case 'CACHE_DELETE':")
        && bgMsg.includes("case 'ADD_GLOSSARY_TERM':"));
    check('ADD_GLOSSARY_TERM deletes only targeted cacheKey rather than clearing entire cache',
        (() => {
            const start = bgMsg.indexOf("case 'ADD_GLOSSARY_TERM':");
            const end = bgMsg.indexOf("case 'GET_GLOSSARY_INFO':", start);
            const block = bgMsg.slice(start, end);
            return block.includes('cacheDeleteMany([message.cacheKey]') && !block.includes('cacheClear(');
        })());
    check('options.html contains cache browser elements',
        optsHtml.includes('id="toggleCacheBrowser"')
        && optsHtml.includes('id="cacheBrowser"')
        && optsHtml.includes('id="cacheSearchInput"')
        && optsHtml.includes('id="deleteShownCache"'));
    check('options/cache.js wires inline glossary quick-fix form and registerCacheEntryToGlossary',
        cacheJs.includes('function registerCacheEntryToGlossary')
        && cacheJs.includes("type: 'ADD_GLOSSARY_TERM'")
        && cacheJs.includes('cache-glossary-form')
        && glossaryJs.includes('function syncGlossaryEditorTerm'));
    check('options/i18n.js defines cache browser & glossary quick-fix strings in both en and ja',
        optsI18n.includes("'cache.browseOpen': '🔍 Browse cache'")
        && optsI18n.includes("'cache.browseOpen': '🔍 キャッシュを閲覧・検索'")
        && optsI18n.includes("'cache.deleteShown': 'Delete shown'")
        && optsI18n.includes("'cache.deleteShown': '表示中を削除'")
        && optsI18n.includes("'cache.addToGlossary': '+ Glossary'")
        && optsI18n.includes("'cache.addToGlossary': '用語集へ'")
        && optsI18n.includes("'cache.glossarySaveAndDrop': 'Save & drop cache'")
        && optsI18n.includes("'cache.glossarySaveAndDrop': '登録してキャッシュ削除'"));
}

// ============================================================================
// 4. Options cache browser rendering of the truncated-scan hint
// ============================================================================
console.log('4. Options cache browser truncated-scan hint:');
{
    const makeEl = (tag = 'div') => {
        const listeners = new Map();
        const children = [];
        return {
            tagName: tag.toUpperCase(),
            className: '',
            type: '',
            value: '',
            textContent: '',
            title: '',
            hidden: false,
            disabled: false,
            checked: false,
            children,
            append(...nodes) { children.push(...nodes); },
            appendChild(node) { children.push(node); return node; },
            replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
            setAttribute(name, value) { this[`attr:${name}`] = value; },
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
            },
            trigger(type) {
                for (const fn of listeners.get(type) || []) fn();
            },
            remove() {},
            focus() {},
            select() {}
        };
    };
    const makePicker = () => ({
        init() {},
        onChange: null,
        onPinnedChange: null,
        pinned: [],
        setPinned() {},
        setModels() {},
        setValue() {},
        getValue() { return ''; }
    });
    const sent = [];
    let nextResponse = null;
    const ctx = {
        console,
        Date,
        Math,
        Number,
        String,
        JSON,
        Error,
        Map,
        Set,
        Array,
        Object,
        Promise,
        parseInt,
        parseFloat,
        isNaN,
        structuredClone: (value) => JSON.parse(JSON.stringify(value)),
        document: {
            getElementById: () => null,
            querySelectorAll: () => [],
            addEventListener() {},
            createElement: (tag) => makeEl(tag),
            hidden: false,
            activeElement: null
        },
        browser: {
            runtime: {
                async sendMessage(message) {
                    sent.push(message);
                    if (nextResponse instanceof Error) throw nextResponse;
                    return nextResponse;
                }
            },
            storage: {
                onChanged: { addListener() {} }
            }
        },
        SettingsClient: {
            createSettingsClient: () => ({ save: async (s) => s, load: async () => ({}) })
        },
        createLanguagePicker: makePicker,
        createModelPicker: makePicker,
        createSimpleSelect: makePicker,
        createToast: () => () => {},
        DEFAULT_SETTINGS: {},
        LANGUAGES: { en: 'English', ja: '日本語' },
        t: (key) => ({
            'cache.loading': 'Loading…',
            'cache.showingRange': 'Showing {start}–{end} of {total}',
            'cache.scanTruncatedHint': 'HINT: searched latest 20,000 entries',
            'cache.empty': 'No cached translations yet',
            'cache.noMatches': 'No matching entries',
            'cache.addToGlossary': '+ Glossary',
            'cache.entryDelete': 'Delete',
            'cache.glossarySourceLabel': 'Source',
            'cache.glossaryTargetLabel': 'Translation',
            'cache.glossarySaveAndDrop': 'Save & drop cache',
            'cache.glossaryCancel': 'Cancel'
        }[key] || key)
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('options/options.js'), ctx);
    vm.runInContext(read('options/pickers.js'), ctx);
    vm.runInContext(read('options/cache.js'), ctx);

    const elements = vm.runInContext('elements', ctx);
    elements.cacheBrowser = makeEl('div');
    elements.cacheBrowser.hidden = false;
    elements.cacheBrowserMeta = makeEl('div');
    elements.cacheBrowserList = makeEl('div');
    elements.deleteShownCache = makeEl('button');
    elements.cacheSearchInput = makeEl('input');
    elements.cacheSortSelect = makeEl('select');
    elements.cacheSortSelect.value = 'recent';
    elements.cacheBrowserPager = makeEl('div');
    elements.cachePrevPage = makeEl('button');
    elements.cacheNextPage = makeEl('button');
    elements.cachePageInfo = makeEl('span');

    const item = {
        key: 'k1',
        sourceText: 'Hello',
        translatedText: 'こんにちは',
        source: 'en',
        target: 'ja',
        model: 'qwen3',
        ts: 1700000000000
    };

    nextResponse = { items: [item], total: 1, truncated: true };
    await ctx.loadCacheBrowserPage(0);
    check('truncated search shows the scan-limit hint alongside the showing range',
        elements.cacheBrowserMeta.textContent === 'Showing 1–1 of 1 HINT: searched latest 20,000 entries'
        && elements.cacheBrowserList.children.length === 1
        && sent[0].type === 'CACHE_LIST' && sent[0].limit === 50 && sent[0].offset === 0,
        { meta: elements.cacheBrowserMeta.textContent, sent: sent[0] });

    nextResponse = { items: [item], total: 1, truncated: false };
    await ctx.loadCacheBrowserPage(0);
    check('non-truncated search omits the hint and reports truncated=false by default',
        elements.cacheBrowserMeta.textContent === 'Showing 1–1 of 1'
        && !elements.cacheBrowserMeta.textContent.includes('HINT'),
        elements.cacheBrowserMeta.textContent);

    nextResponse = { items: [], total: 0, truncated: true };
    await ctx.loadCacheBrowserPage(0);
    check('empty truncated result shows the hint alone and the empty state',
        elements.cacheBrowserMeta.textContent === 'HINT: searched latest 20,000 entries'
        && elements.cacheBrowserList.children[0].textContent === 'No cached translations yet',
        { meta: elements.cacheBrowserMeta.textContent, empty: elements.cacheBrowserList.children[0].textContent });

    nextResponse = new Error('background unavailable');
    await ctx.loadCacheBrowserPage(0);
    check('failed cache list request resets the meta line and truncated state',
        elements.cacheBrowserMeta.textContent === ''
        && elements.cacheBrowserList.children[0].textContent === 'No cached translations yet',
        { meta: elements.cacheBrowserMeta.textContent });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
