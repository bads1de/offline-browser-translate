/**
 * Options page: translation cache controls.
 *
 * Persistence availability, admission visibility, the usage summary bar, and
 * the cache browser (list, search, pagination, deletion, glossary quick-fix).
 * A classic script loaded after options.js and sharing its globals.
 */

// Grey out "Keep across sessions" when the browser blocks IndexedDB (e.g. hardened
// Firefox forks like Mullvad/Tor), since persistence can't work there.
async function refreshCacheBackend() {
    let persistent = true;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'CACHE_BACKEND' });
        persistent = !(res && res.persistent === false);
    } catch (e) { /* assume available on error */ }

    cachePersistentAvailable = persistent;
    if (elements.cacheBackendWarning) elements.cacheBackendWarning.hidden = persistent;
    // If persistence isn't available but it was the saved choice, fall back to session.
    if (!persistent && cacheModePicker.getValue() === 'persistent') {
        cacheModePicker.setValue('session');
        currentSettings.cacheMode = 'session';
    }
    updateCacheAdmissionVisibility();
}

function updateCacheAdmissionVisibility() {
    if (!elements.cacheAdmissionGroup) return;
    const mode = cacheModePicker.getValue() || 'off';
    elements.cacheAdmissionGroup.hidden = mode !== 'persistent';
}

// Render the compact cache growth summary bar in the Cache tab.
function renderCacheStats(stats) {
    if (!elements.cacheStatsBar) return;
    const s = stats || {};
    const stored = typeof s.storedCount === 'number' ? s.storedCount : 0;
    const hits = typeof s.sessionHits === 'number' ? s.sessionHits : 0;
    const promoted = typeof s.sessionPromotions === 'number' ? s.sessionPromotions : 0;
    const hitRate = typeof s.hitRate === 'number' ? s.hitRate : null;
    const mode = s.mode || (cacheModePicker ? cacheModePicker.getValue() : 'off');

    if (elements.cacheStatStoredLabel) {
        elements.cacheStatStoredLabel.textContent = mode === 'session'
            ? t('cache.stats.storedMemory')
            : t('cache.stats.stored');
    }
    if (elements.cacheStatStored) {
        elements.cacheStatStored.textContent = stored.toLocaleString();
    }
    if (elements.cacheStatHits) {
        elements.cacheStatHits.textContent = hitRate !== null
            ? `${hits.toLocaleString()} (${hitRate}%)`
            : hits.toLocaleString();
    }
    if (elements.cacheStatPromoted) {
        elements.cacheStatPromoted.textContent = promoted.toLocaleString();
    }
}

// Show how many translations are currently cached and refresh the stats bar.
async function refreshCacheCount() {
    if (!elements.cacheCount && !elements.cacheStatsBar) return;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'CACHE_STATS' });
        if (res && typeof res.storedCount === 'number') {
            if (elements.cacheCount) elements.cacheCount.textContent = res.storedCount.toLocaleString();
            renderCacheStats(res);
            return;
        }
    } catch (e) { /* fall back to CACHE_COUNT */ }
    if (!elements.cacheCount) return;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'CACHE_COUNT' });
        const count = (res && typeof res.count === 'number') ? res.count : 0;
        elements.cacheCount.textContent = count.toLocaleString();
        renderCacheStats({ storedCount: count });
    } catch (e) {
        elements.cacheCount.textContent = '0';
        renderCacheStats({ storedCount: 0 });
    }
}

const CACHE_BROWSER_PAGE_SIZE = 50;
let cacheBrowserState = { query: '', offset: 0, total: 0, items: [], truncated: false };
let cacheBrowserSeq = 0;

function formatCacheTimestamp(ts) {
    if (!ts) return '';
    try {
        return new Date(ts).toLocaleString(undefined, {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
        });
    } catch (e) {
        return '';
    }
}

function renderCacheBrowser() {
    if (!elements.cacheBrowserList) return;
    const { items, total, offset, query, truncated } = cacheBrowserState;
    elements.cacheBrowserList.replaceChildren();

    if (elements.deleteShownCache) {
        elements.deleteShownCache.disabled = items.length === 0;
    }

    if (elements.cacheBrowserMeta) {
        if (total === 0) {
            elements.cacheBrowserMeta.textContent = truncated ? t('cache.scanTruncatedHint') : '';
        } else {
            const start = offset + 1;
            const end = Math.min(total, offset + items.length);
            const base = t('cache.showingRange')
                .replace('{start}', start.toLocaleString())
                .replace('{end}', end.toLocaleString())
                .replace('{total}', total.toLocaleString());
            elements.cacheBrowserMeta.textContent = truncated
                ? `${base} ${t('cache.scanTruncatedHint')}`
                : base;
        }
    }

    if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'cache-browser-empty';
        empty.textContent = query ? t('cache.noMatches') : t('cache.empty');
        elements.cacheBrowserList.appendChild(empty);
    } else {
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'cache-entry';
            row.setAttribute('role', 'listitem');

            const main = document.createElement('div');
            main.className = 'cache-entry-main';

            const meta = document.createElement('div');
            meta.className = 'cache-entry-meta';
            const langBadge = document.createElement('span');
            langBadge.className = 'cache-badge';
            langBadge.textContent = `${item.source || 'auto'} → ${item.target || '?'}`;
            meta.appendChild(langBadge);
            if (item.model) {
                const modelBadge = document.createElement('span');
                modelBadge.className = 'cache-badge';
                modelBadge.textContent = item.model;
                meta.appendChild(modelBadge);
            }
            if (typeof item.hits === 'number' && item.hits > 1) {
                const hitsBadge = document.createElement('span');
                hitsBadge.className = 'cache-badge cache-badge-hits';
                hitsBadge.textContent = `×${item.hits}`;
                meta.appendChild(hitsBadge);
            }
            if (Array.isArray(item.domains) && item.domains.length > 0) {
                const domainBadge = document.createElement('span');
                domainBadge.className = 'cache-badge';
                domainBadge.textContent = item.domains[0];
                meta.appendChild(domainBadge);
            }
            const tsText = formatCacheTimestamp(item.lastHitAt || item.ts);
            if (tsText) {
                const tsEl = document.createElement('span');
                tsEl.textContent = tsText;
                meta.appendChild(tsEl);
            }

            const orig = document.createElement('div');
            orig.className = 'cache-entry-orig';
            orig.textContent = item.sourceText;
            orig.title = item.sourceText;

            const trans = document.createElement('div');
            trans.className = 'cache-entry-trans';
            trans.textContent = item.translatedText;
            trans.title = item.translatedText;

            main.append(meta, orig, trans);

            const actions = document.createElement('div');
            actions.className = 'cache-entry-actions';

            const glossaryBtn = document.createElement('button');
            glossaryBtn.type = 'button';
            glossaryBtn.className = 'cache-entry-glossary';
            glossaryBtn.textContent = t('cache.addToGlossary');
            glossaryBtn.setAttribute('aria-expanded', 'false');

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'cache-entry-delete';
            delBtn.textContent = t('cache.entryDelete');
            delBtn.addEventListener('click', () => deleteCacheKeys([item.key], true));

            actions.append(glossaryBtn, delBtn);

            const top = document.createElement('div');
            top.className = 'cache-entry-top';
            top.append(main, actions);

            let inlineForm = null;
            const closeInlineForm = () => {
                if (inlineForm) {
                    inlineForm.remove();
                    inlineForm = null;
                }
                glossaryBtn.setAttribute('aria-expanded', 'false');
            };

            glossaryBtn.addEventListener('click', () => {
                if (inlineForm) {
                    closeInlineForm();
                    return;
                }
                const form = document.createElement('div');
                form.className = 'cache-glossary-form';

                const fields = document.createElement('div');
                fields.className = 'cache-glossary-fields';

                const srcInput = document.createElement('input');
                srcInput.type = 'text';
                srcInput.className = 'cache-glossary-input';
                srcInput.value = item.sourceText || '';
                srcInput.placeholder = t('cache.glossarySourceLabel');
                srcInput.setAttribute('aria-label', t('cache.glossarySourceLabel'));

                const tgtInput = document.createElement('input');
                tgtInput.type = 'text';
                tgtInput.className = 'cache-glossary-input';
                tgtInput.value = item.translatedText || '';
                tgtInput.placeholder = t('cache.glossaryTargetLabel');
                tgtInput.setAttribute('aria-label', t('cache.glossaryTargetLabel'));

                fields.append(srcInput, tgtInput);

                const formActions = document.createElement('div');
                formActions.className = 'cache-glossary-actions';

                const saveBtn = document.createElement('button');
                saveBtn.type = 'button';
                saveBtn.className = 'primary-btn btn-sm';
                saveBtn.textContent = t('cache.glossarySaveAndDrop');

                const cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.className = 'secondary-btn btn-sm';
                cancelBtn.textContent = t('cache.glossaryCancel');
                cancelBtn.addEventListener('click', closeInlineForm);

                const submitQuickFix = async () => {
                    const source = srcInput.value.trim();
                    const target = tgtInput.value.trim();
                    if (!source) {
                        showToast(t('cache.glossarySourceRequired'), 'error');
                        srcInput.focus();
                        return;
                    }
                    saveBtn.disabled = true;
                    const ok = await registerCacheEntryToGlossary(item, source, target);
                    if (!ok) saveBtn.disabled = false;
                };

                saveBtn.addEventListener('click', submitQuickFix);
                [srcInput, tgtInput].forEach((input) => {
                    input.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            submitQuickFix();
                        } else if (e.key === 'Escape') {
                            e.preventDefault();
                            closeInlineForm();
                            glossaryBtn.focus();
                        }
                    });
                });

                formActions.append(saveBtn, cancelBtn);
                form.append(fields, formActions);
                row.appendChild(form);
                inlineForm = form;
                glossaryBtn.setAttribute('aria-expanded', 'true');
                tgtInput.focus();
                tgtInput.select();
            });

            row.appendChild(top);
            elements.cacheBrowserList.appendChild(row);
        }
    }

    if (elements.cacheBrowserPager) {
        const totalPages = Math.max(1, Math.ceil(total / CACHE_BROWSER_PAGE_SIZE));
        const currentPage = Math.floor(offset / CACHE_BROWSER_PAGE_SIZE) + 1;
        elements.cacheBrowserPager.hidden = total <= CACHE_BROWSER_PAGE_SIZE;
        if (elements.cachePrevPage) elements.cachePrevPage.disabled = offset <= 0;
        if (elements.cacheNextPage) elements.cacheNextPage.disabled = offset + items.length >= total;
        if (elements.cachePageInfo) elements.cachePageInfo.textContent = `${currentPage} / ${totalPages}`;
    }
}

async function loadCacheBrowserPage(offset = 0) {
    if (!elements.cacheBrowser || elements.cacheBrowser.hidden) return;
    const seq = ++cacheBrowserSeq;
    const query = elements.cacheSearchInput ? elements.cacheSearchInput.value.trim() : '';
    const sort = elements.cacheSortSelect ? elements.cacheSortSelect.value : 'recent';
    if (elements.cacheBrowserMeta) elements.cacheBrowserMeta.textContent = t('cache.loading');
    try {
        const res = await browserAPI.runtime.sendMessage({
            type: 'CACHE_LIST',
            query,
            sort,
            limit: CACHE_BROWSER_PAGE_SIZE,
            offset: Math.max(0, offset)
        });
        if (seq !== cacheBrowserSeq) return;
        const items = Array.isArray(res && res.items) ? res.items : [];
        const total = (res && typeof res.total === 'number') ? res.total : items.length;
        const truncated = !!(res && res.truncated);
        if (items.length === 0 && offset > 0 && total > 0) {
            const lastOffset = Math.floor((total - 1) / CACHE_BROWSER_PAGE_SIZE) * CACHE_BROWSER_PAGE_SIZE;
            return loadCacheBrowserPage(Math.max(0, lastOffset));
        }
        cacheBrowserState = { query, offset: Math.max(0, offset), total, items, truncated };
        renderCacheBrowser();
    } catch (e) {
        if (seq !== cacheBrowserSeq) return;
        cacheBrowserState = { query, offset: 0, total: 0, items: [], truncated: false };
        renderCacheBrowser();
    }
}

async function registerCacheEntryToGlossary(item, source, target) {
    try {
        const res = await browserAPI.runtime.sendMessage({
            type: 'ADD_GLOSSARY_TERM',
            source,
            target,
            cacheKey: item && item.key ? item.key : ''
        });
        if (!res || !res.ok) throw new Error((res && res.error) || 'Failed to save glossary term');
        if (elements.cacheCount && typeof res.cacheCount === 'number') {
            elements.cacheCount.textContent = res.cacheCount.toLocaleString();
        } else {
            await refreshCacheCount();
        }
        if (typeof syncGlossaryEditorTerm === 'function') {
            syncGlossaryEditorTerm(source, target);
        }
        const glossaryEnabled = !!(elements.useGlossary && elements.useGlossary.checked);
        const toastMsg = !glossaryEnabled
            ? t('cache.glossaryAddedEnableHint')
            : (res.updated ? t('cache.glossaryUpdated') : t('cache.glossaryAdded'));
        showToast(toastMsg);
        await loadCacheBrowserPage(cacheBrowserState.offset);
        return true;
    } catch (e) {
        showToast(t('cache.glossaryAddFailed'), 'error');
        return false;
    }
}

async function deleteCacheKeys(keys, single = false) {
    if (!Array.isArray(keys) || keys.length === 0) return;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'CACHE_DELETE', keys });
        if (!res || !res.ok) throw new Error((res && res.error) || 'Delete failed');
        if (elements.cacheCount && typeof res.count === 'number') {
            elements.cacheCount.textContent = res.count.toLocaleString();
        } else {
            await refreshCacheCount();
        }
        showToast(single
            ? t('cache.deletedOne')
            : t('cache.deletedMany').replace('{count}', String(res.deleted || keys.length)));
        await loadCacheBrowserPage(cacheBrowserState.offset);
    } catch (e) {
        showToast(t('cache.deleteFailed'), 'error');
    }
}
