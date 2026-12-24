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
        children,
        append(...nodes) { children.push(...nodes); },
        appendChild(node) { children.push(node); return node; },
        replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        trigger(type) {
            for (const fn of listeners.get(type) || []) fn();
        }
    };
}

function createHarness(sendMessageImpl) {
    const elements = {
        glossaryRows: makeEl('div'),
        glossaryFilter: makeEl('input'),
        glossaryRowsNote: makeEl('div'),
        glossaryUnsavedHint: makeEl('span'),
        glossarySettings: makeEl('div'),
        useGlossary: makeEl('input'),
        glossaryStatusBadge: makeEl('span')
    };
    let pickerVal = '';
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
        t(key, vars) {
            return vars ? `${key}:${JSON.stringify(vars)}` : key;
        },
        Map,
        Array,
        Promise
    };
    vm.createContext(ctx);
    vm.runInContext(read('options/glossary.js'), ctx);
    return {
        ctx,
        elements,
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

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
