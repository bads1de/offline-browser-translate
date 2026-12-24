// Unit tests for shared page UI components: components/toast.js and components/picker.js.
// Browser-free: runs against a lightweight DOM stub inside Node vm.
// Run: node tests/components-ui-test.mjs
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

function makeClassList(initial = '') {
    const set = new Set(initial.split(/\s+/).filter(Boolean));
    return {
        add(...cls) { cls.forEach(c => set.add(c)); },
        remove(...cls) { cls.forEach(c => set.delete(c)); },
        contains(c) { return set.has(c); },
        toggle(c, force) {
            if (force === undefined) {
                if (set.has(c)) { set.delete(c); return false; }
                set.add(c); return true;
            }
            if (force) set.add(c); else set.delete(c);
            return !!force;
        },
        toString() { return [...set].join(' '); }
    };
}

function makeElement(tag = 'div', className = '') {
    const listeners = new Map();
    const attrs = {};
    const children = [];
    let _classList = makeClassList(className);
    let _innerHTML = '';

    const el = {
        tagName: tag.toUpperCase(),
        style: {},
        dataset: {},
        textContent: '',
        value: '',
        hidden: false,
        type: '',
        title: '',
        focused: false,
        scrolled: false,
        children,
        get className() { return _classList.toString(); },
        set className(val) { _classList = makeClassList(String(val || '')); },
        get classList() { return _classList; },
        get innerHTML() { return _innerHTML; },
        set innerHTML(val) {
            _innerHTML = String(val);
            if (_innerHTML === '') children.length = 0;
        },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return attrs[k]; },
        appendChild(child) { children.push(child); return child; },
        contains(target) {
            if (target === el) return true;
            return children.some(c => c && typeof c.contains === 'function' && c.contains(target));
        },
        focus() { el.focused = true; },
        scrollIntoView() { el.scrolled = true; },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        dispatch(type, event = {}) {
            const ev = {
                type,
                target: el,
                defaultPrevented: false,
                propagationStopped: false,
                preventDefault() { this.defaultPrevented = true; },
                stopPropagation() { this.propagationStopped = true; },
                ...event
            };
            for (const fn of listeners.get(type) || []) fn(ev);
            return ev;
        },
        querySelector(sel) {
            return el.querySelectorAll(sel)[0] || null;
        },
        querySelectorAll(sel) {
            const out = [];
            const match = (node) => {
                if (sel === '.lang-option') return node.classList.contains('lang-option');
                if (sel === '.lang-option.selected') return node.classList.contains('lang-option') && node.classList.contains('selected');
                if (sel === '.lang-option:not(.disabled)') return node.classList.contains('lang-option') && !node.classList.contains('disabled');
                if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
                return false;
            };
            const walk = (node) => {
                for (const c of node.children) {
                    if (match(c)) out.push(c);
                    walk(c);
                }
            };
            walk(el);
            return out;
        }
    };
    return el;
}

// ============================================================================
// 1. components/toast.js (createToast)
// ============================================================================
console.log('1. components/toast.js (createToast):');
{
    const timers = [];
    const ctx = {
        setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('components/toast.js'), ctx);

    // Null toast is a safe no-op
    const noopToast = ctx.createToast(null);
    noopToast('ignored');
    check('createToast(null) is a safe no-op', timers.length === 0);

    const toastEl = makeElement('div', 'toast');
    const iconEl = makeElement('span', 'toast-icon');
    const msgEl = makeElement('span', 'toast-message');
    toastEl.appendChild(iconEl);
    toastEl.appendChild(msgEl);

    const showToast = ctx.createToast(toastEl, { duration: 2500 });

    showToast('Saved!');
    check('success toast sets checkmark, accent colors, message, and show class',
        iconEl.textContent === '✅'
        && msgEl.textContent === 'Saved!'
        && toastEl.style.borderColor === 'var(--accent)'
        && toastEl.style.color === 'var(--accent)'
        && toastEl.classList.contains('show')
        && timers[0].ms === 2500);

    timers[0].fn();
    check('toast removes show class after configured duration',
        !toastEl.classList.contains('show'));

    showToast('Failed!', 'error', 5000);
    check('error toast sets cross icon, red colors, and custom duration',
        iconEl.textContent === '❌'
        && msgEl.textContent === 'Failed!'
        && toastEl.style.borderColor === 'var(--red)'
        && toastEl.style.color === 'var(--red)'
        && timers[1].ms === 5000);

    showToast('Heads up', 'warning');
    check('warning toast sets warning icon and accent styling',
        iconEl.textContent === '⚠️' && toastEl.style.borderColor === 'var(--accent)');
}

// ============================================================================
// 2. components/picker.js (createPicker, createLanguagePicker, createModelPicker, createSimpleSelect)
// ============================================================================
console.log('2. components/picker.js:');
{
    const docListeners = new Map();
    const doc = {
        createElement(tag) { return makeElement(tag); },
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
        },
        dispatch(type, ev) {
            for (const fn of docListeners.get(type) || []) fn(ev);
        }
    };

    const ctx = {
        document: doc,
        Set,
        Object,
        Array,
        Math,
        String,
        LANGUAGES: { en: 'English', ja: 'Japanese', fr: 'French', de: 'German' },
        t(key, vars) {
            if (!vars) return key;
            return key + ':' + JSON.stringify(vars);
        }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('components/picker.js'), ctx);

    function makePickerEls() {
        const picker = makeElement('div', 'picker');
        const trigger = makeElement('button', 'trigger');
        const label = makeElement('span', 'label');
        const menu = makeElement('div', 'menu');
        menu.hidden = true;
        const search = makeElement('input', 'search');
        const list = makeElement('ul', 'list');
        picker.appendChild(trigger);
        picker.appendChild(menu);
        menu.appendChild(search);
        menu.appendChild(list);
        return { picker, trigger, label, menu, search, list };
    }

    // --- createLanguagePicker: open, filter, pin, keyboard nav, outside click ---
    const langEls = makePickerEls();
    const langPicker = ctx.createLanguagePicker({ els: langEls, initialValue: 'en' });
    const changes = [];
    const pinChanges = [];
    langPicker.onChange = (v) => changes.push(v);
    langPicker.onPinnedChange = (arr) => pinChanges.push(arr);
    langPicker.init();

    // setPinned filters out invalid language codes
    langPicker.setPinned(['ja', 'xx-invalid']);
    check('createLanguagePicker.setPinned drops invalid language codes',
        langPicker.pinned.length === 1 && langPicker.pinned[0] === 'ja', langPicker.pinned);

    langPicker.openMenu();
    check('openMenu opens menu, sets aria-expanded, focuses search, and puts pinned group first',
        langPicker.open === true
        && langEls.menu.hidden === false
        && langEls.trigger.getAttribute('aria-expanded') === 'true'
        && langEls.search.focused === true
        && langPicker.visibleIds[0] === 'ja'
        && langPicker.visibleIds.length === 4, langPicker.visibleIds);

    // Filter by code ('fr')
    langEls.search.value = 'fr';
    langEls.search.dispatch('input');
    check('search input filters options by code or name',
        langPicker.visibleIds.length === 1 && langPicker.visibleIds[0] === 'fr', langPicker.visibleIds);

    // Filter with no match renders empty item
    langEls.search.value = 'zzzz';
    langEls.search.dispatch('input');
    check('unmatched filter renders empty placeholder',
        langPicker.visibleIds.length === 0
        && langEls.list.children.length === 1
        && langEls.list.children[0].classList.contains('lang-empty')
        && langEls.list.children[0].textContent === 'picker.noLangMatch');

    // Clear filter and use keyboard navigation (ArrowDown x2 -> Enter)
    langEls.search.value = '';
    langEls.search.dispatch('input');
    langEls.search.dispatch('keydown', { key: 'ArrowDown' }); // index 0 ('ja')
    langEls.search.dispatch('keydown', { key: 'ArrowDown' }); // index 1 ('en' - sorted alphabetically: de, en, fr -> actually 'de'!)
    const expectedSecond = langPicker.visibleIds[1];
    langEls.trigger.focused = false;
    langEls.search.dispatch('keydown', { key: 'Enter' });
    check('ArrowDown + Enter selects highlighted option, closes menu, focuses trigger, and fires onChange',
        langPicker.getValue() === expectedSecond
        && langPicker.open === false
        && langEls.menu.hidden === true
        && langEls.trigger.focused === true
        && changes[changes.length - 1] === expectedSecond,
        { val: langPicker.getValue(), expectedSecond, changes });

    // Toggle pin updates pinned list and fires onPinnedChange
    langPicker.togglePin('fr');
    check('togglePin adds unpinned id and notifies onPinnedChange',
        langPicker.isPinned('fr') && pinChanges[pinChanges.length - 1].includes('fr'));
    langPicker.togglePin('fr');
    check('togglePin removes already pinned id', !langPicker.isPinned('fr'));

    // Escape closes menu and returns focus to trigger
    langPicker.openMenu();
    langEls.trigger.focused = false;
    langEls.search.dispatch('keydown', { key: 'Escape' });
    check('Escape closes picker and focuses trigger',
        langPicker.open === false && langEls.trigger.focused === true);

    // Clicking outside closes open picker
    langPicker.openMenu();
    doc.dispatch('click', { target: makeElement('div') });
    check('clicking outside closes open picker', langPicker.open === false);

    // --- createModelPicker: setModels prunes stale pins & getSelectedProvider ---
    const modelEls = makePickerEls();
    const modelPicker = ctx.createModelPicker({ els: modelEls });
    modelPicker.setPinned(['m1', 'stale']);
    modelPicker.setModels([
        { id: 'm1', name: 'PLaMo 3', provider: 'ollama' },
        { id: 'm2', name: 'Qwen 3', provider: 'lmstudio' }
    ]);
    modelPicker.setValue('m2');
    check('createModelPicker.setModels prunes missing pinned ids and resolves provider',
        modelPicker.pinned.length === 1 && modelPicker.pinned[0] === 'm1'
        && modelPicker.getSelectedProvider() === 'lmstudio'
        && modelEls.label.textContent === 'Qwen 3',
        { pinned: modelPicker.pinned, provider: modelPicker.getSelectedProvider(), label: modelEls.label.textContent });

    modelPicker.openMenu();
    const badges = modelEls.list.querySelectorAll('.model-provider-badge');
    check('createModelPicker decorates options with provider badges',
        badges.length === 2 && badges.some(b => b.textContent === 'ollama') && badges.some(b => b.textContent === 'lmstudio'));

    // --- createSimpleSelect: skips disabled options & keyboard opens/selects ---
    const selEls = makePickerEls();
    const simpleSelect = ctx.createSimpleSelect({
        els: selEls,
        initialValue: 'a',
        placeholder: 'Choose...',
        getOptions: () => [
            { value: 'a', label: 'Option A' },
            { value: 'b', label: 'Option B (disabled)', disabled: true },
            { value: 'c', label: 'Option C' }
        ]
    });
    const selChanges = [];
    simpleSelect.onChange = (v) => selChanges.push(v);
    simpleSelect.init();

    simpleSelect.setValue('unknown');
    check('createSimpleSelect falls back to placeholder for unknown value',
        selEls.label.textContent === 'Choose...');

    // ArrowDown while closed opens menu; next ArrowDown highlights 'a', next highlights 'c' (skipping disabled 'b')
    selEls.trigger.dispatch('keydown', { key: 'ArrowDown' });
    check('createSimpleSelect ArrowDown opens menu and excludes disabled options from visibleValues',
        simpleSelect.open === true
        && simpleSelect.visibleValues.length === 2
        && simpleSelect.visibleValues[0] === 'a'
        && simpleSelect.visibleValues[1] === 'c', simpleSelect.visibleValues);

    selEls.trigger.dispatch('keydown', { key: 'ArrowDown' }); // index 0 -> 'a'
    selEls.trigger.dispatch('keydown', { key: 'ArrowDown' }); // index 1 -> 'c'
    selEls.trigger.dispatch('keydown', { key: 'Enter' });
    check('createSimpleSelect skips disabled option during keyboard navigation and selects c',
        simpleSelect.getValue() === 'c'
        && selEls.label.textContent === 'Option C'
        && selChanges[0] === 'c'
        && simpleSelect.open === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
