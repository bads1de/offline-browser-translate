/**
 * PDF viewer in-document search UI.
 *
 * Classic script loaded before viewer.js; exposes `LctPdfSearch` and receives
 * the viewer's shared state/helpers through configure(). Keeps the search bar
 * wiring, highlighting, and match navigation out of the main viewer module.
 */
(function (root) {
    'use strict';
    if (root.LctPdfSearch) return;

    let ctx = null;
    function configure(context) { ctx = context; }

    function setupSearch() {
        ctx.$('pdfSearchToggle').addEventListener('click', () => {
            if (!ctx.state.doc) return;
            const bar = ctx.$('pdfSearchBar');
            if (bar.hidden) openSearch();
            else closeSearch();
        });
        ctx.$('pdfSearchClose').addEventListener('click', closeSearch);
        ctx.$('pdfSearchInput').addEventListener('input', e => runSearch(e.target.value, { scroll: true }));
        ctx.$('pdfSearchInput').addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                jumpToMatch(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                closeSearch();
            }
        });
        ctx.$('pdfSearchPrev').addEventListener('click', () => jumpToMatch(-1));
        ctx.$('pdfSearchNext').addEventListener('click', () => jumpToMatch(1));
        window.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && ctx.state.doc) {
                e.preventDefault();
                openSearch();
            }
        });
    }

    function syncSearchBarOffset() {
        const toolbar = document.querySelector('.pdf-toolbar');
        const bar = ctx.$('pdfSearchBar');
        if (toolbar && bar) bar.style.top = toolbar.offsetHeight + 'px';
    }

    function openSearch() {
        const bar = ctx.$('pdfSearchBar');
        bar.hidden = false;
        ctx.syncLayoutOffsets();
        const input = ctx.$('pdfSearchInput');
        input.focus();
        input.select();
        if (input.value) runSearch(input.value, { scroll: false });
    }

    function closeSearch() {
        const bar = ctx.$('pdfSearchBar');
        if (bar) bar.hidden = true;
        ctx.syncLayoutOffsets();
        const input = ctx.$('pdfSearchInput');
        if (input) input.value = '';
        const count = ctx.$('pdfSearchCount');
        if (count) count.textContent = '';
        ctx.state.searchQuery = '';
        ctx.state.searchMatches = [];
        ctx.state.searchIndex = -1;
        clearSearchHighlights();
    }

    function clearSearchHighlights() {
        for (const el of document.querySelectorAll('.pdf-search-match, .pdf-search-active')) {
            el.classList.remove('pdf-search-match', 'pdf-search-active');
        }
    }

    function runSearch(query, { keepActiveKey = false, scroll = true } = {}) {
        const state = ctx.state;
        const prevKey = (keepActiveKey && state.searchIndex >= 0 && state.searchMatches[state.searchIndex])
            ? state.searchMatches[state.searchIndex].key
            : null;
        state.searchQuery = query;
        clearSearchHighlights();
        const matches = ctx.helpers.findParagraphMatches(ctx.toHelperPages(), query);
        state.searchMatches = matches;

        for (const m of matches) {
            const ref = state.paraMap.get(m.key);
            if (!ref) continue;
            if (ref.box) ref.box.classList.add('pdf-search-match');
            if (ref.paraEl) ref.paraEl.classList.add('pdf-search-match');
        }

        const countEl = ctx.$('pdfSearchCount');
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
        if (!ctx.state.searchMatches.length) return;
        const next = ctx.state.searchIndex < 0 ? 0 : ctx.state.searchIndex + delta;
        activateMatch(next, { scroll: true });
    }

    function activateMatch(idx, { scroll = true } = {}) {
        const state = ctx.state;
        const len = state.searchMatches.length;
        if (!len) return;
        const normalized = ((idx % len) + len) % len;
        state.searchIndex = normalized;

        for (const el of document.querySelectorAll('.pdf-search-active')) {
            el.classList.remove('pdf-search-active');
        }

        const match = state.searchMatches[normalized];
        const ref = state.paraMap.get(match.key);
        const countEl = ctx.$('pdfSearchCount');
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
            ctx.renderPage(ref.page);
            let target = ref.page.el;
            if (state.mode === 'bilingual' && ref.paraEl) target = ref.paraEl;
            else if (boxVisible) target = ref.box;
            if (target && typeof target.scrollIntoView === 'function') {
                target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }
    }

    root.LctPdfSearch = {
        configure,
        setupSearch,
        syncSearchBarOffset,
        openSearch,
        closeSearch,
        clearSearchHighlights,
        runSearch,
        jumpToMatch,
        activateMatch
    };
})(typeof window !== 'undefined' ? window : globalThis);
