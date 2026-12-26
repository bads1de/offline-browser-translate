// Unit tests for options/glossary.js: TSV parsing, capped/filtered rendering,
// dirty-state tracking, background sync, and quick-fix term synchronization.
// Run: node tests/options-glossary-test.mjs
import vm from 'node:vm';
import { read } from './background-source.mjs';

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
    const listeners = new Map();
    const children = [];
    return {
        tagName: tag.toUpperCase(),
        className: '',
        type: '',
        value: '',
        placeholder: '',
        textContent: '',
        title: '',
        hidden: false,
        checked: false,
        disabled: false,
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
        }
    };
}

function createHarness(sendMessageImpl, options = {}) {
    const elements = {
        glossaryRows: makeEl('div'),
        glossaryFilter: makeEl('input'),
        glossaryRowsNote: makeEl('div'),
        glossaryUnsavedHint: makeEl('span'),
        glossarySettings: makeEl('div'),
        useGlossary: makeEl('input'),
        glossaryStatusBadge: makeEl('span')
    };
    if (options.withInsights) {
        elements.glossaryInsightsBox = makeEl('div');
        elements.glossaryDomainProfiles = makeEl('div');
        elements.glossaryStaleBadge = makeEl('span');
        elements.glossaryStaleList = makeEl('div');
        elements.pruneStaleGlossary = makeEl('button');
    }
    const toasts = [];
    let refreshCacheCountCalls = 0;
    let pickerVal = '';
    const tImpl = options.tImpl || ((key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key));
    const ctx = {
        elements,
        document: { createElement: (tag) => makeEl(tag) },
        glossaryTargetLangPicker: {
            setValue(v) { pickerVal = v; },
            getValue() { return pickerVal; }
        },
        browserAPI: {
            runtime: {
                sendMessage: sendMessageImpl || (async () => ({ entries: [], target: '' }))
            }
        },
        t: tImpl,
        showToast(message, type) { toasts.push({ message, type: type || 'info' }); },
        refreshCacheCount: async () => { refreshCacheCountCalls++; },
        Map,
        Array,
        Promise
    };
    vm.createContext(ctx);
    vm.runInContext(read('options/glossary.js'), ctx);
    return {
        ctx,
        elements,
        toasts,
        getRefreshCacheCountCalls: () => refreshCacheCountCalls,
        getPickerVal: () => pickerVal,
        getState: () => vm.runInContext(
            '({ rows: glossaryEditorRows, dirty: glossaryEditorDirty, target: glossaryEditorTargetLang, loaded: glossaryEditorLoaded })',
            ctx
        )
    };
}

console.log('1. parseGlossaryTSV:');
{
    const { ctx } = createHarness();
    const tsv = [
        '# Glossary file',
        '# target: ja-JP',
        '',
        'OpenAI\tOpenAI',
        'LLM\t大規模言語モデル',
        'Locallate',
        '  Token  \t  トークン  ',
        'LLM\tエルエルエム',
        '\tignored-empty-source'
    ].join('\r\n');

    const parsed = ctx.parseGlossaryTSV(tsv);
    check('parseGlossaryTSV extracts normalized #target directive',
        parsed.target === 'ja', parsed.target);
    check('parseGlossaryTSV parses entries, keeps empty target for no-tab lines, trims, skips comments/blank/empty-source, and keeps last duplicate',
        parsed.entries.length === 4
        && parsed.entries[0][0] === 'OpenAI' && parsed.entries[0][1] === 'OpenAI'
        && parsed.entries[1][0] === 'LLM' && parsed.entries[1][1] === 'エルエルエム'
        && parsed.entries[2][0] === 'Locallate' && parsed.entries[2][1] === ''
        && parsed.entries[3][0] === 'Token' && parsed.entries[3][1] === 'トークン',
        parsed.entries);
}

console.log('2. refreshGlossaryStatus (success & failure lock):');
{
    const hOk = createHarness(async () => ({
        entries: [['API', 'エーピーアイ'], ['Cache', 'キャッシュ']],
        target: 'ja'
    }));
    await hOk.ctx.refreshGlossaryStatus();
    const st = hOk.getState();
    check('refreshGlossaryStatus populates rows, badge, target picker, and marks clean',
        st.loaded === true
        && st.dirty === false
        && st.rows.length === 2
        && st.target === 'ja'
        && hOk.getPickerVal() === 'ja'
        && hOk.elements.glossaryStatusBadge.className === 'glossary-badge loaded'
        && hOk.elements.glossaryUnsavedHint.hidden === true, st);

    const hFail = createHarness(async () => { throw new Error('worker unavailable'); });
    await hFail.ctx.refreshGlossaryStatus();
    const stFail = hFail.getState();
    check('refreshGlossaryStatus locks glossaryEditorLoaded=false on failure to prevent accidental wipe',
        stFail.loaded === false
        && stFail.rows.length === 0
        && hFail.elements.glossaryRowsNote.textContent === 'glossary.loadFailed'
        && hFail.elements.glossaryStatusBadge.textContent === 'glossary.badgeZero', stFail);
}

console.log('3. filtered editing, deletion, dirty flag, and 300-row render cap:');
{
    const h = createHarness(async () => ({
        entries: Array.from({ length: 305 }, (_, i) => [`Term${i}`, `訳語${i}`]),
        target: 'ja'
    }));
    await h.ctx.refreshGlossaryStatus();

    check('renderGlossaryRows caps DOM nodes at GLOSSARY_RENDER_MAX (300) and shows capped note',
        h.elements.glossaryRows.children.length === 300
        && h.elements.glossaryRowsNote.textContent.startsWith('glossary.noteCapped:'),
        { count: h.elements.glossaryRows.children.length, note: h.elements.glossaryRowsNote.textContent });

    // Filter down to Term304 (beyond the 300-row cap) and edit it
    h.elements.glossaryFilter.value = 'term304';
    h.ctx.renderGlossaryRows();
    check('filtering reaches entries past the 300-row cap',
        h.elements.glossaryRows.children.length === 1
        && h.elements.glossaryRowsNote.textContent.startsWith('glossary.noteFiltered:'));

    const row = h.elements.glossaryRows.children[0];
    const tgtInput = row.children[1];
    tgtInput.value = '更新された訳語304';
    tgtInput.trigger('input');
    const afterEdit = h.getState();
    check('editing a filtered row updates the full backing array at the right index and marks dirty',
        afterEdit.rows[304].target === '更新された訳語304'
        && afterEdit.dirty === true
        && h.elements.glossaryUnsavedHint.hidden === false);

    // Delete that filtered row
    const delBtn = row.children[2];
    delBtn.trigger('click');
    const afterDel = h.getState();
    check('deleting a filtered row removes only that entry from the backing array',
        afterDel.rows.length === 304
        && !afterDel.rows.some(r => r.source === 'Term304')
        && h.elements.glossaryRows.children.length === 0);
}

console.log('4. syncGlossaryEditorTerm & updateGlossaryVisibility:');
{
    let refreshCalls = 0;
    const h = createHarness(async () => {
        refreshCalls++;
        return { entries: [['GPU', 'GPU']], target: 'ja' };
    });

    // When not loaded yet, syncGlossaryEditorTerm triggers refreshGlossaryStatus
    h.ctx.syncGlossaryEditorTerm('CPU', 'CPU');
    await Promise.resolve();
    check('syncGlossaryEditorTerm triggers refresh when editor has not loaded yet',
        refreshCalls === 1);

    // Once loaded, updates existing entry or appends new entry in-place
    await h.ctx.refreshGlossaryStatus();
    h.ctx.syncGlossaryEditorTerm('GPU', 'グラフィック処理装置');
    h.ctx.syncGlossaryEditorTerm('NPU', 'ニューラル処理装置');
    const st = h.getState();
    check('syncGlossaryEditorTerm updates existing term and appends new term',
        st.rows.length === 2
        && st.rows[0].target === 'グラフィック処理装置'
        && st.rows[1].source === 'NPU' && st.rows[1].target === 'ニューラル処理装置', st.rows);

    h.elements.useGlossary.checked = false;
    h.ctx.updateGlossaryVisibility();
    const hiddenWhenOff = h.elements.glossarySettings.hidden;
    h.elements.useGlossary.checked = true;
    h.ctx.updateGlossaryVisibility();
    const visibleWhenOn = !h.elements.glossarySettings.hidden;
    check('updateGlossaryVisibility mirrors useGlossary checkbox',
        hiddenWhenOff && visibleWhenOn);
}

console.log('5. Glossary insights UI & stale-term pruning (Phase 3):');
{
    const tImpl = (key, vars) => {
        const templates = {
            'glossary.domainTermsSummary': '{terms}語 · ×{hits}',
            'glossary.staleUnusedDays': '{days}日間未使用',
            'glossary.stalePruned': '{count} 件の未参照用語を用語集から削除しました'
        };
        let out = templates[key] || key;
        if (vars) {
            for (const [k, v] of Object.entries(vars)) out = out.replace(`{${k}}`, String(v));
        }
        return out;
    };
    const sent = [];
    let insightsResponse = {
        ok: true,
        domainProfiles: [
            { domain: 'github.com', termCount: 2, totalHits: 5, lastUsedAt: 100, topTerms: ['Pull Request', 'Commit'] }
        ],
        staleTerms: [
            { source: 'OldTerm', target: '古い用語', hits: 0, lastUsedAt: 0, unusedDays: 75 },
            { source: 'OldUsed', target: '昔の用語', hits: 2, lastUsedAt: 10, unusedDays: 90 }
        ]
    };
    const pruneResponse = { ok: true, removed: 1, glossaryCount: 2 };
    const h = createHarness(async (message) => {
        sent.push(message);
        if (!message || typeof message !== 'object') return {};
        if (message.type === 'GLOSSARY_INSIGHTS') return insightsResponse;
        if (message.type === 'GLOSSARY_CANDIDATES_LIST') return { items: [], total: 0 };
        if (message.type === 'GET_GLOSSARY_ENTRIES') {
            return {
                entries: [['OldUsed', '昔の用語'], ['Pull Request', 'プルリクエスト']],
                target: 'ja'
            };
        }
        if (message.type === 'GLOSSARY_PRUNE_STALE') return pruneResponse;
        return {};
    }, { withInsights: true, tImpl });

    await h.ctx.refreshGlossaryStatus();
    await new Promise(resolve => setTimeout(resolve, 0));

    const insightsMsg = sent.find(m => m.type === 'GLOSSARY_INSIGHTS');
    check('refreshGlossaryInsights requests GLOSSARY_INSIGHTS with the 60-day threshold',
        insightsMsg && insightsMsg.staleDays === 60, sent);

    const domainCards = h.elements.glossaryDomainProfiles.children;
    const head = domainCards[0] && domainCards[0].children[0];
    const termBtns = domainCards[0] && domainCards[0].children[1];
    check('domain profile cards render the hostname, term/hit summary, and clickable top terms',
        domainCards.length === 1
        && head.children[0].textContent === 'github.com'
        && head.children[1].textContent === '2語 · ×5'
        && termBtns.children.length === 2
        && termBtns.children[0].textContent === 'Pull Request'
        && termBtns.children[1].textContent === 'Commit',
        domainCards);

    const staleRows = h.elements.glossaryStaleList.children;
    const firstBody = staleRows[0] && staleRows[0].children[1];
    check('stale term rows render source→target, days-unused badge, and count badge',
        staleRows.length === 2
        && h.elements.glossaryStaleBadge.textContent === '2'
        && h.elements.glossaryStaleBadge.className === 'glossary-badge loaded'
        && firstBody.children[0].textContent === 'OldTerm → 古い用語'
        && firstBody.children[1].children[0].textContent === '75日間未使用'
        && h.elements.pruneStaleGlossary.disabled === true,
        staleRows);

    const checkbox = staleRows[0].children[0];
    checkbox.checked = true;
    checkbox.trigger('change');
    check('selecting a stale term enables the prune button',
        h.elements.pruneStaleGlossary.disabled === false);

    termBtns.children[0].trigger('click');
    check('clicking a top term filters the glossary editor to that term',
        h.elements.glossaryFilter.value === 'Pull Request'
        && h.elements.glossaryRows.children.length === 1,
        { filter: h.elements.glossaryFilter.value, rows: h.elements.glossaryRows.children.length });

    await h.ctx.pruneSelectedStaleGlossary();
    const pruneMsg = sent.find(m => m.type === 'GLOSSARY_PRUNE_STALE');
    check('pruneSelectedStaleGlossary sends the selected sources, shows success toast, and refreshes counts',
        pruneMsg && JSON.stringify(pruneMsg.sources) === JSON.stringify(['OldTerm'])
        && h.toasts.some(t => t.message === '1 件の未参照用語を用語集から削除しました' && t.type === 'info')
        && h.getRefreshCacheCountCalls() === 1,
        { pruneMsg, toasts: h.toasts, cacheCountCalls: h.getRefreshCacheCountCalls() });

    insightsResponse = { ok: true, domainProfiles: [], staleTerms: [] };
    await h.ctx.refreshGlossaryInsights();
    check('empty insights render empty-state messages and reset the badge/button',
        h.elements.glossaryDomainProfiles.children[0].textContent === 'glossary.domainProfilesEmpty'
        && h.elements.glossaryStaleList.children[0].textContent === 'glossary.staleEmpty'
        && h.elements.glossaryStaleBadge.textContent === '0'
        && h.elements.glossaryStaleBadge.className === 'glossary-badge'
        && h.elements.pruneStaleGlossary.disabled === true,
        { badge: h.elements.glossaryStaleBadge, disabled: h.elements.pruneStaleGlossary.disabled });
}
{
    const tImpl = (key) => key;
    let pruneAttempts = 0;
    const h = createHarness(async (message) => {
        if (!message || typeof message !== 'object') return {};
        if (message.type === 'GLOSSARY_INSIGHTS') {
            return {
                ok: true,
                domainProfiles: [{ domain: 'x.test', termCount: 1, totalHits: 1, topTerms: ['Stale'] }],
                staleTerms: [{ source: 'Stale', target: '古', hits: 0, lastUsedAt: 0, unusedDays: 70 }]
            };
        }
        if (message.type === 'GET_GLOSSARY_ENTRIES') return { entries: [['Stale', '古']], target: 'ja' };
        if (message.type === 'GLOSSARY_CANDIDATES_LIST') return { items: [], total: 0 };
        if (message.type === 'GLOSSARY_PRUNE_STALE') {
            pruneAttempts++;
            return { ok: false, error: 'boom' };
        }
        return {};
    }, { withInsights: true, tImpl });

    await h.ctx.refreshGlossaryStatus();
    await new Promise(resolve => setTimeout(resolve, 0));
    const row = h.elements.glossaryStaleList.children[0];
    row.children[0].checked = true;
    row.children[0].trigger('change');
    await h.ctx.pruneSelectedStaleGlossary();
    check('failed stale prune shows an error toast and re-enables the prune button',
        pruneAttempts === 1
        && h.toasts.some(t => t.message === 'glossary.stalePruneFailed' && t.type === 'error')
        && h.elements.pruneStaleGlossary.disabled === false,
        { attempts: pruneAttempts, toasts: h.toasts, disabled: h.elements.pruneStaleGlossary.disabled });

    const hErr = createHarness(async () => { throw new Error('worker unavailable'); }, { withInsights: true, tImpl });
    await hErr.ctx.refreshGlossaryInsights();
    check('refreshGlossaryInsights falls back to empty states when messaging fails',
        hErr.elements.glossaryDomainProfiles.children[0].textContent === 'glossary.domainProfilesEmpty'
        && hErr.elements.glossaryStaleList.children[0].textContent === 'glossary.staleEmpty'
        && hErr.elements.pruneStaleGlossary.disabled === true);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
