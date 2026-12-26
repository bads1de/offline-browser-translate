/**
 * Options page: inline glossary editor.
 *
 * TSV parsing, the in-memory row list, rendering/filtering, and reading or
 * saving the dictionary through the background worker. A classic script
 * loaded after options.js and sharing its globals.
 */

// Parse a TSV glossary into { entries: Array<[source, target]>, target: string }.
// One entry per line: `source<TAB>translation`. A missing/empty second column
// means "keep as-is". Lines starting with '#' and blank lines are skipped,
// except a `#target: xx` directive, which declares the language the glossary
// translates INTO — it is then only applied when translating to that language.
// Duplicate sources keep the last occurrence.
function parseGlossaryTSV(text) {
    const bySource = new Map();
    let target = '';
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
        if (!line) continue;
        if (line[0] === '#') {
            const directive = line.match(/^#\s*target\s*:\s*([A-Za-z-]+)/i);
            if (directive) target = directive[1].split('-')[0].toLowerCase();
            continue;
        }
        const tab = line.indexOf('\t');
        const source = (tab === -1 ? line : line.slice(0, tab)).trim();
        if (!source) continue;
        bySource.set(source, tab === -1 ? '' : line.slice(tab + 1).trim());
    }
    return { entries: [...bySource.entries()], target };
}

// ============================================================================
// Inline glossary editor state
// ============================================================================

// Working copy of the *entire* glossary. Saving writes this array back verbatim,
// so it must always hold every stored term — never a truncated preview.
// Each item: { source: string, target: string }
let glossaryEditorRows = [];
let glossaryEditorDirty = false;
let glossaryEditorTargetLang = ''; // from loaded TSV / storage meta
// False until the full dictionary has been read back from the background. Saving
// while false would overwrite the stored glossary with an incomplete list.
let glossaryEditorLoaded = false;

// Rows are edited in memory but only this many are put in the DOM at once —
// a 20k-term dictionary would otherwise mean 60k input elements. The filter box
// is how users reach terms past the cap.
const GLOSSARY_RENDER_MAX = 300;

function markGlossaryDirty() {
    glossaryEditorDirty = true;
    if (elements.glossaryUnsavedHint) elements.glossaryUnsavedHint.hidden = false;
}

function markGlossaryClean() {
    glossaryEditorDirty = false;
    if (elements.glossaryUnsavedHint) elements.glossaryUnsavedHint.hidden = true;
}

// Render glossaryEditorRows into the DOM table, honouring the filter box and
// the render cap. Handlers close over the row's index in the *full* array, so
// editing a filtered view still writes to the right entry.
function renderGlossaryRows() {
    const container = elements.glossaryRows;
    if (!container) return;

    const query = (elements.glossaryFilter ? elements.glossaryFilter.value : '').trim().toLowerCase();
    const matches = [];
    for (let idx = 0; idx < glossaryEditorRows.length; idx++) {
        const entry = glossaryEditorRows[idx];
        if (!query
            || entry.source.toLowerCase().includes(query)
            || entry.target.toLowerCase().includes(query)) {
            matches.push(idx);
        }
    }

    const shown = matches.slice(0, GLOSSARY_RENDER_MAX);
    container.replaceChildren();
    for (const idx of shown) {
        const entry = glossaryEditorRows[idx];
        const row = document.createElement('div');
        row.className = 'glossary-row';

        const srcInput = document.createElement('input');
        srcInput.type = 'text';
        srcInput.value = entry.source;
        srcInput.placeholder = t('glossary.placeholderSource');
        srcInput.addEventListener('input', () => {
            glossaryEditorRows[idx].source = srcInput.value;
            markGlossaryDirty();
        });

        const tgtInput = document.createElement('input');
        tgtInput.type = 'text';
        tgtInput.value = entry.target;
        tgtInput.placeholder = t('glossary.placeholderKeep');
        tgtInput.addEventListener('input', () => {
            glossaryEditorRows[idx].target = tgtInput.value;
            markGlossaryDirty();
        });

        const delBtn = document.createElement('button');
        delBtn.className = 'glossary-row-delete';
        delBtn.textContent = '×';
        delBtn.title = t('glossary.removeTerm');
        delBtn.addEventListener('click', () => {
            glossaryEditorRows.splice(idx, 1);
            markGlossaryDirty();
            renderGlossaryRows();
        });

        row.append(srcInput, tgtInput, delBtn);
        container.appendChild(row);
    }

    updateGlossaryRowsNote(matches.length, shown.length, !!query);
}

// Line under the table explaining what the visible rows represent, so a capped
// or filtered view is never mistaken for the whole dictionary.
function updateGlossaryRowsNote(matchCount, shownCount, filtered) {
    const note = elements.glossaryRowsNote;
    if (!note) return;
    const total = glossaryEditorRows.length;

    if (!total) {
        note.textContent = t('glossary.noteEmpty');
    } else if (filtered && shownCount < matchCount) {
        note.textContent = t('glossary.noteFilteredCapped', {
            shown: shownCount.toLocaleString(),
            matched: matchCount.toLocaleString(),
            total: total.toLocaleString()
        });
    } else if (filtered) {
        note.textContent = t('glossary.noteFiltered', {
            matched: matchCount.toLocaleString(),
            total: total.toLocaleString()
        });
    } else if (shownCount < total) {
        note.textContent = t('glossary.noteCapped', {
            shown: shownCount.toLocaleString(),
            total: total.toLocaleString()
        });
    } else if (total === 1) {
        note.textContent = t('glossary.noteTotalOne');
    } else {
        note.textContent = t('glossary.noteTotal', { total: total.toLocaleString() });
    }
    note.hidden = false;
}

// Show/hide the glossary editor and its controls — kept collapsed to just the
// toggle when the feature is off so it doesn't clutter the page for users who
// don't use it.
function updateGlossaryVisibility() {
    if (elements.glossarySettings) {
        elements.glossarySettings.hidden = !(elements.useGlossary && elements.useGlossary.checked);
    }
}

// Update the badge showing term count above the table.
function updateGlossaryBadge(count) {
    if (!elements.glossaryStatusBadge) return;
    if (!count) {
        elements.glossaryStatusBadge.textContent = t('glossary.badgeZero');
        elements.glossaryStatusBadge.className = 'glossary-badge';
    } else {
        elements.glossaryStatusBadge.textContent = t('glossary.badgeCount', { count: count.toLocaleString() });
        elements.glossaryStatusBadge.className = 'glossary-badge loaded';
    }
}

// Load the full glossary from the background service and populate the editor.
async function refreshGlossaryStatus() {
    let res = null;
    try {
        res = await browserAPI.runtime.sendMessage({ type: 'GET_GLOSSARY_ENTRIES' });
    } catch (e) { /* background not ready */ }

    if (!res || !Array.isArray(res.entries)) {
        // Couldn't read the dictionary. Leave the editor empty but locked, so a
        // stray Save can't wipe terms we simply failed to load.
        glossaryEditorLoaded = false;
        glossaryEditorRows = [];
        renderGlossaryRows();
        updateGlossaryBadge(0);
        if (elements.glossaryRowsNote) {
            elements.glossaryRowsNote.textContent = t('glossary.loadFailed');
        }
        markGlossaryClean();
        return;
    }

    glossaryEditorLoaded = true;
    glossaryEditorTargetLang = res.target || '';
    glossaryEditorRows = res.entries.map(([source, target]) => ({ source, target: target || '' }));
    renderGlossaryRows();
    updateGlossaryBadge(glossaryEditorRows.length);
    // Sync the target language dropdown
    glossaryTargetLangPicker.setValue(glossaryEditorTargetLang || '');
    markGlossaryClean();
    refreshGlossaryCandidates();
    refreshGlossaryInsights();
}

// Keep the inline glossary editor in sync after a quick-fix registration from
// the cache browser without discarding any unrelated unsaved glossary edits.
function syncGlossaryEditorTerm(source, target) {
    if (!glossaryEditorLoaded) {
        refreshGlossaryStatus();
        return;
    }
    const idx = glossaryEditorRows.findIndex(r => r.source === source);
    if (idx !== -1) glossaryEditorRows[idx].target = target;
    else glossaryEditorRows.push({ source, target });
    renderGlossaryRows();
    updateGlossaryBadge(glossaryEditorRows.length);
}

// ============================================================================
// Auto-collected glossary candidates (Phase 2)
// ============================================================================

let glossaryCandidateRows = []; // Array<{ source, target, selected, reason, hits, domains, variants }>

function updateGlossaryCandidatesApplyButton() {
    if (!elements.applyGlossaryCandidates) return;
    const anySelected = glossaryCandidateRows.some(r => r.selected && r.source.trim());
    elements.applyGlossaryCandidates.disabled = !anySelected;
}

function renderGlossaryCandidates() {
    const listEl = elements.glossaryCandidatesList;
    if (!listEl) return;
    listEl.replaceChildren();

    if (elements.glossaryCandidatesBadge) {
        elements.glossaryCandidatesBadge.textContent = glossaryCandidateRows.length.toLocaleString();
        elements.glossaryCandidatesBadge.className = glossaryCandidateRows.length > 0
            ? 'glossary-badge loaded' : 'glossary-badge';
    }

    if (glossaryCandidateRows.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'cache-browser-empty';
        empty.textContent = t('glossary.candidatesEmpty');
        listEl.appendChild(empty);
        updateGlossaryCandidatesApplyButton();
        return;
    }

    for (let idx = 0; idx < glossaryCandidateRows.length; idx++) {
        const item = glossaryCandidateRows[idx];
        const row = document.createElement('div');
        row.className = 'glossary-candidate-row';
        row.setAttribute('role', 'listitem');

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = !!item.selected;
        checkbox.setAttribute('aria-label', item.source);
        checkbox.addEventListener('change', () => {
            glossaryCandidateRows[idx].selected = checkbox.checked;
            updateGlossaryCandidatesApplyButton();
        });

        const body = document.createElement('div');
        body.className = 'glossary-candidate-body';

        const meta = document.createElement('div');
        meta.className = 'cache-entry-meta';
        const reasonBadge = document.createElement('span');
        reasonBadge.className = item.reason === 'drift' ? 'cache-badge cache-badge-hits' : 'cache-badge';
        reasonBadge.textContent = item.reason === 'drift'
            ? t('glossary.candidatesReasonDrift')
            : (item.reason === 'manual' ? t('glossary.candidatesReasonManual') : t('glossary.candidatesReasonFreq'));
        meta.appendChild(reasonBadge);

        const hitsBadge = document.createElement('span');
        hitsBadge.className = 'cache-badge';
        hitsBadge.textContent = `×${item.hits || 1}`;
        meta.appendChild(hitsBadge);

        if (Array.isArray(item.domains) && item.domains.length > 0) {
            const domainBadge = document.createElement('span');
            domainBadge.className = 'cache-badge';
            domainBadge.textContent = item.domains[0];
            meta.appendChild(domainBadge);
        }

        const inputs = document.createElement('div');
        inputs.className = 'glossary-candidate-inputs';

        const srcInput = document.createElement('input');
        srcInput.type = 'text';
        srcInput.className = 'glossary-input';
        srcInput.value = item.source;
        srcInput.setAttribute('aria-label', t('glossary.colSource'));
        srcInput.addEventListener('input', () => {
            glossaryCandidateRows[idx].source = srcInput.value;
            updateGlossaryCandidatesApplyButton();
        });

        const tgtInput = document.createElement('input');
        tgtInput.type = 'text';
        tgtInput.className = 'glossary-input';
        tgtInput.value = item.target;
        tgtInput.placeholder = t('glossary.placeholderKeep');
        tgtInput.setAttribute('aria-label', t('glossary.colTranslation'));
        tgtInput.addEventListener('input', () => {
            glossaryCandidateRows[idx].target = tgtInput.value;
        });

        inputs.append(srcInput, tgtInput);
        body.append(meta, inputs);

        if (Array.isArray(item.variants) && item.variants.length > 1) {
            const variantsEl = document.createElement('div');
            variantsEl.className = 'glossary-candidate-variants';
            for (const v of item.variants) {
                const vBtn = document.createElement('button');
                vBtn.type = 'button';
                vBtn.className = 'glossary-candidate-variant-btn';
                vBtn.textContent = `${v.text} (${v.count})`;
                vBtn.addEventListener('click', () => {
                    tgtInput.value = v.text;
                    glossaryCandidateRows[idx].target = v.text;
                });
                variantsEl.appendChild(vBtn);
            }
            body.appendChild(variantsEl);
        }

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'secondary-btn btn-sm';
        dismissBtn.textContent = t('glossary.candidatesDismiss');
        dismissBtn.addEventListener('click', () => dismissGlossaryCandidate(item.source));

        row.append(checkbox, body, dismissBtn);
        listEl.appendChild(row);
    }
    updateGlossaryCandidatesApplyButton();
}

async function refreshGlossaryCandidates() {
    if (!elements.glossaryCandidatesList) return;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'GLOSSARY_CANDIDATES_LIST', limit: 50 });
        const items = (res && Array.isArray(res.items)) ? res.items : [];
        glossaryCandidateRows = items.map(item => ({
            source: item.source || '',
            target: item.suggestedTarget || '',
            selected: true,
            reason: item.reason || 'freq',
            hits: item.hits || 1,
            domains: Array.isArray(item.domains) ? item.domains : [],
            variants: Array.isArray(item.variants) ? item.variants : []
        }));
    } catch (e) {
        glossaryCandidateRows = [];
    }
    renderGlossaryCandidates();
}

async function applySelectedGlossaryCandidates() {
    const selected = glossaryCandidateRows
        .filter(r => r.selected && r.source.trim())
        .map(r => ({ source: r.source.trim(), target: r.target.trim() }));
    if (selected.length === 0) return;
    if (elements.applyGlossaryCandidates) elements.applyGlossaryCandidates.disabled = true;
    try {
        const res = await browserAPI.runtime.sendMessage({
            type: 'GLOSSARY_CANDIDATES_APPLY',
            entries: selected
        });
        if (!res || !res.ok) throw new Error((res && res.error) || 'Failed');
        const appliedCount = (res.added || 0) + (res.updated || 0);
        showToast(t('glossary.candidatesApplied').replace('{count}', String(appliedCount)));
        await refreshGlossaryStatus();
        await refreshCacheCount();
    } catch (e) {
        showToast(t('glossary.candidatesApplyFailed'), 'error');
        updateGlossaryCandidatesApplyButton();
    }
}

async function dismissGlossaryCandidate(source) {
    if (!source) return;
    try {
        await browserAPI.runtime.sendMessage({
            type: 'GLOSSARY_CANDIDATES_DISMISS',
            sources: [source]
        });
        showToast(t('glossary.candidatesDismissed'));
        await refreshGlossaryCandidates();
    } catch (e) { /* ignore */ }
}

// ============================================================================
// Phase 3: Domain profiles & stale glossary term pruning
// ============================================================================

let glossaryDomainProfileRows = [];
let glossaryStaleRows = [];

function updateGlossaryStalePruneButton() {
    if (!elements.pruneStaleGlossary) return;
    elements.pruneStaleGlossary.disabled = !glossaryStaleRows.some(r => r.selected);
}

function renderGlossaryInsights() {
    if (elements.glossaryDomainProfiles) {
        elements.glossaryDomainProfiles.replaceChildren();
        if (glossaryDomainProfileRows.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'cache-browser-empty';
            empty.textContent = t('glossary.domainProfilesEmpty');
            elements.glossaryDomainProfiles.appendChild(empty);
        } else {
            for (const prof of glossaryDomainProfileRows) {
                const card = document.createElement('div');
                card.className = 'glossary-domain-card';
                card.setAttribute('role', 'listitem');

                const head = document.createElement('div');
                head.className = 'glossary-domain-head';
                const hostEl = document.createElement('strong');
                hostEl.textContent = prof.domain;
                const statEl = document.createElement('span');
                statEl.className = 'cache-badge';
                statEl.textContent = t('glossary.domainTermsSummary')
                    .replace('{terms}', String(prof.termCount))
                    .replace('{hits}', String(prof.totalHits));
                head.append(hostEl, statEl);

                const termsEl = document.createElement('div');
                termsEl.className = 'glossary-domain-terms';
                for (const term of (prof.topTerms || [])) {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'glossary-candidate-variant-btn';
                    btn.textContent = term;
                    btn.addEventListener('click', () => {
                        if (elements.glossaryFilter) {
                            elements.glossaryFilter.value = term;
                            renderGlossaryRows();
                        }
                    });
                    termsEl.appendChild(btn);
                }
                card.append(head, termsEl);
                elements.glossaryDomainProfiles.appendChild(card);
            }
        }
    }

    if (elements.glossaryStaleBadge) {
        elements.glossaryStaleBadge.textContent = glossaryStaleRows.length.toLocaleString();
        elements.glossaryStaleBadge.className = glossaryStaleRows.length > 0
            ? 'glossary-badge loaded' : 'glossary-badge';
    }

    if (elements.glossaryStaleList) {
        elements.glossaryStaleList.replaceChildren();
        if (glossaryStaleRows.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'cache-browser-empty';
            empty.textContent = t('glossary.staleEmpty');
            elements.glossaryStaleList.appendChild(empty);
        } else {
            for (let idx = 0; idx < glossaryStaleRows.length; idx++) {
                const item = glossaryStaleRows[idx];
                const row = document.createElement('div');
                row.className = 'glossary-candidate-row';
                row.setAttribute('role', 'listitem');

                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.checked = !!item.selected;
                checkbox.setAttribute('aria-label', item.source);
                checkbox.addEventListener('change', () => {
                    glossaryStaleRows[idx].selected = checkbox.checked;
                    updateGlossaryStalePruneButton();
                });

                const body = document.createElement('div');
                body.className = 'glossary-candidate-body';
                const textEl = document.createElement('div');
                textEl.textContent = item.target ? `${item.source} → ${item.target}` : item.source;
                const meta = document.createElement('div');
                meta.className = 'cache-entry-meta';
                const daysBadge = document.createElement('span');
                daysBadge.className = 'cache-badge';
                daysBadge.textContent = t('glossary.staleUnusedDays').replace('{days}', String(item.unusedDays || 60));
                meta.appendChild(daysBadge);
                body.append(textEl, meta);

                row.append(checkbox, body);
                elements.glossaryStaleList.appendChild(row);
            }
        }
    }
    updateGlossaryStalePruneButton();
}

async function refreshGlossaryInsights() {
    if (!elements.glossaryInsightsBox) return;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'GLOSSARY_INSIGHTS', staleDays: 60 });
        glossaryDomainProfileRows = (res && Array.isArray(res.domainProfiles)) ? res.domainProfiles : [];
        glossaryStaleRows = (res && Array.isArray(res.staleTerms) ? res.staleTerms : []).map(item => ({
            ...item,
            selected: false
        }));
    } catch (e) {
        glossaryDomainProfileRows = [];
        glossaryStaleRows = [];
    }
    renderGlossaryInsights();
}

async function pruneSelectedStaleGlossary() {
    const sources = glossaryStaleRows.filter(r => r.selected).map(r => r.source);
    if (sources.length === 0) return;
    if (elements.pruneStaleGlossary) elements.pruneStaleGlossary.disabled = true;
    try {
        const res = await browserAPI.runtime.sendMessage({ type: 'GLOSSARY_PRUNE_STALE', sources });
        if (!res || !res.ok) throw new Error((res && res.error) || 'Failed');
        showToast(t('glossary.stalePruned').replace('{count}', String(res.removed || sources.length)));
        await refreshGlossaryStatus();
        await refreshCacheCount();
    } catch (e) {
        showToast(t('glossary.stalePruneFailed'), 'error');
        updateGlossaryStalePruneButton();
    }
}
