/**
 * Options page: the main event-listener wiring and the sidebar scrollspy.
 *
 * A classic script loaded after options.js; setupEventListeners() is called
 * from the page's init() once settings and pickers are ready.
 */

// Setup event listeners
function setupEventListeners() {
    // Temperature slider
    elements.temperature.addEventListener('input', (e) => {
        elements.temperatureValue.textContent = e.target.value;
    });

    // Parallel requests slider
    if (elements.maxConcurrent) {
        elements.maxConcurrent.addEventListener('input', (e) => {
            if (elements.maxConcurrentValue) {
                elements.maxConcurrentValue.textContent = e.target.value;
            }
        });
    }

    // YouTube caption prefetch window slider
    if (elements.youtubeCaptionPrefetchSeconds) {
        elements.youtubeCaptionPrefetchSeconds.addEventListener('input', (e) => {
            if (elements.youtubeCaptionPrefetchValue) {
                elements.youtubeCaptionPrefetchValue.textContent = e.target.value + 's';
            }
        });
    }

    // Unsaved-changes indicator: every form edit refreshes it; picker callbacks
    // also call updateDirtyState() directly since they emit no DOM event.
    document.addEventListener('input', updateDirtyState);
    document.addEventListener('change', updateDirtyState);

    // Ctrl/Cmd+S saves from anywhere on the page.
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
            e.preventDefault();
            if (!elements.saveSettings.disabled) elements.saveSettings.click();
        }
    });

    // Warn before closing the tab with unsaved edits.
    window.addEventListener('beforeunload', (e) => {
        if (!hasUnsavedChanges()) return;
        e.preventDefault();
        e.returnValue = '';
    });

    // (Request format selection is handled by requestFormatPicker.onChange.)
    // (Model selection is handled by modelPicker.onChange.)

    // Refresh models
    if (elements.refreshModels) {
        elements.refreshModels.addEventListener('click', async () => {
            await loadModels(true);
            showToast(t('toast.modelsRefreshed'));
        });
    }

    // Provider selection applies immediately (same behavior as the popup):
    // save, then re-list models from the newly selected backend and persist
    // whatever model gets auto-selected so storage never holds a model id
    // that belongs to a different backend.
    providerPicker.onChange = async () => {
        await saveCurrentSettings();
        await loadModels(true);
        await saveCurrentSettings();
    };

    // Save settings
    elements.saveSettings.addEventListener('click', async () => {
        if (elements.saveSettings.disabled) return;
        elements.saveSettings.disabled = true;
        try {
            // Request host permission for any non-localhost server URL (opt-in).
            // Must run inside this click gesture, before any other awaits.
            const granted = await ensureHostPermissions([
                elements.ollamaUrl.value,
                elements.lmstudioUrl.value
            ]);
            await saveCurrentSettings();
            if (!granted) {
                showToast(t('toast.customServerDenied'), 'error', 5000);
            } else {
                showToast(t('toast.saved'));
            }
        } catch (e) {
            console.error('Failed to save settings:', e);
            showToast(t('toast.saveFailed'), 'error', 5000);
        } finally {
            elements.saveSettings.disabled = false;
            updateDirtyState();
        }
    });

    // Reset settings
    elements.resetSettings.addEventListener('click', async () => {
        const confirmed = await confirmAction({
            title: t('confirm.resetTitle'),
            message: t('confirm.resetMessage'),
            confirmLabel: t('confirm.resetConfirm'),
        });
        if (!confirmed) return;
        elements.resetSettings.disabled = true;
        try {
            currentSettings = structuredClone(DEFAULT_SETTINGS);
            promptDrafts = {};
            activePromptFormat = null;
            currentSettings = await persistSettings(currentSettings);
            await browserAPI.runtime.sendMessage({ type: 'SYNC_CONTENT_SCRIPT' });
            await browserAPI.runtime.sendMessage({ type: 'SYNC_PDF_REDIRECT' });
            if (!currentSettings.floatingButton && !currentSettings.hoverTranslateEnabled
                && !currentSettings.autoTranslatePages && !currentSettings.youtubeCaptionAutoEnable
                && !currentSettings.composeTranslationEnabled && !currentSettings.pdfAutoRedirect
                && !currentSettings.imageTranslationEnabled) {
                try {
                    await browserAPI.permissions.remove({ origins: ['<all_urls>'] });
                } catch (e) {
                    // Permission may already be absent
                }
            }
            // The reset also restores uiLanguage ('auto'), so re-resolve the UI
            // language before repainting.
            setUiLanguage(resolveUiLanguage());
            applyI18nStatic();
            applySettingsToUI();
            refreshI18nDynamic();
            await loadModels();
            resetDirtyBaseline();
            showToast(t('toast.resetToDefaults'));
        } catch (e) {
            console.error('Failed to reset settings:', e);
            showToast(t('toast.resetFailed'), 'error', 5000);
        } finally {
            elements.resetSettings.disabled = false;
        }
    });

    // Clear translation cache
    if (elements.clearCache) {
        elements.clearCache.addEventListener('click', async () => {
            const confirmed = await confirmAction({
                title: t('confirm.clearCacheTitle'),
                message: t('confirm.clearCacheMessage'),
                confirmLabel: t('confirm.clearCacheConfirm'),
            });
            if (!confirmed) return;
            try {
                await browserAPI.runtime.sendMessage({ type: 'CLEAR_CACHE' });
                await refreshCacheCount();
                if (elements.cacheBrowser && !elements.cacheBrowser.hidden) {
                    await loadCacheBrowserPage(0);
                }
                showToast(t('cache.cleared'));
            } catch (e) {
                showToast(t('cache.clearFailed'), 'error');
            }
        });
    }

    // Browse, search, and partially delete cached translations
    if (elements.toggleCacheBrowser && elements.cacheBrowser) {
        elements.toggleCacheBrowser.addEventListener('click', () => {
            const opening = elements.cacheBrowser.hidden;
            elements.cacheBrowser.hidden = !opening;
            elements.toggleCacheBrowser.setAttribute('aria-expanded', opening ? 'true' : 'false');
            elements.toggleCacheBrowser.textContent = opening ? t('cache.browseClose') : t('cache.browseOpen');
            if (opening) loadCacheBrowserPage(0);
        });
    }
    if (elements.cacheSearchInput) {
        let cacheSearchTimer = null;
        elements.cacheSearchInput.addEventListener('input', () => {
            if (cacheSearchTimer) clearTimeout(cacheSearchTimer);
            cacheSearchTimer = setTimeout(() => loadCacheBrowserPage(0), 180);
        });
    }
    if (elements.cacheSortSelect) {
        elements.cacheSortSelect.addEventListener('change', () => {
            loadCacheBrowserPage(0);
        });
    }
    if (elements.refreshCacheList) {
        elements.refreshCacheList.addEventListener('click', () => {
            refreshCacheCount();
            loadCacheBrowserPage(cacheBrowserState.offset);
        });
    }
    if (elements.deleteShownCache) {
        elements.deleteShownCache.addEventListener('click', async () => {
            const keys = (cacheBrowserState.items || []).map(item => item.key).filter(Boolean);
            if (keys.length === 0) return;
            const confirmed = await confirmAction({
                title: t('confirm.deleteShownCacheTitle'),
                message: t('confirm.deleteShownCacheMessage').replace('{count}', String(keys.length)),
                confirmLabel: t('confirm.deleteShownCacheConfirm'),
            });
            if (!confirmed) return;
            await deleteCacheKeys(keys, false);
        });
    }
    if (elements.cachePrevPage) {
        elements.cachePrevPage.addEventListener('click', () => {
            loadCacheBrowserPage(Math.max(0, cacheBrowserState.offset - CACHE_BROWSER_PAGE_SIZE));
        });
    }
    if (elements.cacheNextPage) {
        elements.cacheNextPage.addEventListener('click', () => {
            loadCacheBrowserPage(cacheBrowserState.offset + CACHE_BROWSER_PAGE_SIZE);
        });
    }

    // Glossary: collapse/expand the editor immediately when toggled
    if (elements.useGlossary) {
        elements.useGlossary.addEventListener('change', updateGlossaryVisibility);
    }
    if (elements.refreshGlossaryCandidates) {
        elements.refreshGlossaryCandidates.addEventListener('click', () => {
            refreshGlossaryCandidates();
        });
    }
    if (elements.applyGlossaryCandidates) {
        elements.applyGlossaryCandidates.addEventListener('click', () => {
            applySelectedGlossaryCandidates();
        });
    }
    if (elements.refreshGlossaryInsights) {
        elements.refreshGlossaryInsights.addEventListener('click', () => {
            refreshGlossaryInsights();
        });
    }
    if (elements.pruneStaleGlossary) {
        elements.pruneStaleGlossary.addEventListener('click', () => {
            pruneSelectedStaleGlossary();
        });
    }

    // PDF OCR: show/hide the model and profile fields immediately (saved on Save)
    if (elements.pdfOcrEnabled) {
        elements.pdfOcrEnabled.addEventListener('change', updatePdfOcrVisibility);
    }

    // Glossary: filter the visible rows
    if (elements.glossaryFilter) {
        elements.glossaryFilter.addEventListener('input', renderGlossaryRows);
    }

    // Glossary: add a new row via the bottom input bar
    if (elements.addGlossaryTerm) {
        const doAdd = () => {
            const src = elements.newTermSource.value.trim();
            if (!src) return;
            const tgt = elements.newTermTarget.value.trim();
            // Prevent duplicate sources
            const existing = glossaryEditorRows.findIndex(r => r.source === src);
            if (existing !== -1) {
                glossaryEditorRows[existing].target = tgt;
            } else {
                glossaryEditorRows.push({ source: src, target: tgt });
            }
            elements.newTermSource.value = '';
            elements.newTermTarget.value = '';
            elements.newTermSource.focus();
            markGlossaryDirty();

            // A filtered or capped view may not include the row we just added.
            // Filter down to it so the user can see what happened.
            const filterActive = elements.glossaryFilter && elements.glossaryFilter.value.trim();
            if (filterActive || glossaryEditorRows.length > GLOSSARY_RENDER_MAX) {
                if (elements.glossaryFilter) elements.glossaryFilter.value = src;
            }
            renderGlossaryRows();
            // Scroll to bottom of the rows container
            if (elements.glossaryRows) elements.glossaryRows.scrollTop = elements.glossaryRows.scrollHeight;
        };
        elements.addGlossaryTerm.addEventListener('click', doAdd);
        // Allow pressing Enter in either input to add
        [elements.newTermSource, elements.newTermTarget].forEach(input => {
            if (input) input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doAdd(); } });
        });
    }

    // Glossary: save the inline editor contents to storage
    if (elements.saveGlossary) {
        elements.saveGlossary.addEventListener('click', async () => {
            if (!glossaryEditorLoaded) {
                showToast(t('toast.glossaryNotLoadedSave'), 'error');
                return;
            }
            const entries = glossaryEditorRows
                .filter(r => r.source.trim())
                .map(r => [r.source.trim(), r.target.trim()]);
            // Dedupe: last occurrence of a source wins
            const bySource = new Map(entries);
            const deduped = [...bySource.entries()];
            // Read target language from the dropdown
            const targetLang = glossaryTargetLangPicker.getValue();
            const res = await browserAPI.runtime.sendMessage({
                type: 'SAVE_GLOSSARY',
                entries: deduped,
                target: targetLang,
                name: 'inline editor'
            });
            if (res && res.ok) {
                glossaryEditorTargetLang = targetLang;
                await refreshGlossaryStatus();
                showToast(t('toast.glossarySaved', { count: res.count.toLocaleString() }));
            } else {
                showToast(t('toast.glossarySaveFailed'), 'error');
            }
        });
    }

    // Glossary: clear all
    if (elements.clearGlossary) {
        elements.clearGlossary.addEventListener('click', async () => {
            const confirmed = await confirmAction({
                title: t('confirm.clearGlossaryTitle'),
                message: t('confirm.clearGlossary'),
                confirmLabel: t('confirm.clearGlossaryConfirm'),
            });
            if (!confirmed) return;
            const res = await browserAPI.runtime.sendMessage({ type: 'CLEAR_GLOSSARY' });
            if (res && res.ok) {
                glossaryEditorTargetLang = '';
                await refreshGlossaryStatus();
                showToast(t('toast.glossaryCleared'));
            } else {
                showToast(t('toast.glossaryClearFailed'), 'error');
            }
        });
    }

    // Glossary: import from TSV file
    if (elements.glossaryImportFile) {
        elements.glossaryImportFile.addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            if (!glossaryEditorLoaded) {
                showToast(t('toast.glossaryNotLoadedImport'), 'error');
                e.target.value = '';
                return;
            }
            try {
                const text = await file.text();
                const { entries, target } = parseGlossaryTSV(text);
                if (!entries.length) {
                    showToast(t('toast.noValidEntries'), 'error');
                    return;
                }
                // Merge into editor: imported entries override existing ones with same source
                const merged = new Map(glossaryEditorRows.map(r => [r.source, r.target]));
                for (const [src, tgt] of entries) merged.set(src, tgt);
                glossaryEditorRows = [...merged.entries()].map(([source, target]) => ({ source, target }));
                if (target) glossaryEditorTargetLang = target;
                renderGlossaryRows();
                updateGlossaryBadge(glossaryEditorRows.length);
                markGlossaryDirty();
                showToast(t('toast.imported', { count: entries.length.toLocaleString() }));
            } catch (err) {
                showToast(t('toast.fileReadFailed'), 'error');
            } finally {
                e.target.value = '';
            }
        });
    }

    // Glossary: export as TSV
    if (elements.glossaryExportBtn) {
        elements.glossaryExportBtn.addEventListener('click', () => {
            const lines = [];
            if (glossaryEditorTargetLang) lines.push(`#target: ${glossaryEditorTargetLang}`);
            for (const { source, target } of glossaryEditorRows) {
                if (source.trim()) lines.push(`${source}\t${target}`);
            }
            const blob = new Blob([lines.join('\n')], { type: 'text/tab-separated-values' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'glossary.tsv';
            a.click();
            URL.revokeObjectURL(url);
        });
    }

    // Copy LM Studio template
    elements.copyTemplate.addEventListener('click', () => {
        const template = `{{ bos_token }}
{%- for message in messages -%}
    {%- if message['role'] == 'user' or message['role'] == 'system' -%}
        {{ '<start_of_turn>user\\n' + message['content'] | trim + '<end_of_turn>\\n' }}
    {%- elif message['role'] == 'assistant' -%}
        {{ '<start_of_turn>model\\n' + message['content'] | trim + '<end_of_turn>\\n' }}
    {%- endif -%}
{%- endfor -%}
{%- if add_generation_prompt -%}
    {{ '<start_of_turn>model\\n' }}
{%- endif -%}`;

        navigator.clipboard.writeText(template).then(() => {
            showToast(t('toast.templateCopied'));
        }).catch(() => {
            showToast(t('toast.templateCopyFailed'), 'error');
        });
    });
}

// ============================================================================
// Sidebar tab navigation & cross-category search
// ============================================================================
function initSidebarNavigation() {
    const content = document.querySelector('.content');
    const navLinks = Array.from(document.querySelectorAll('.nav-link[data-section]'));
    const searchInput = document.getElementById('settingsSearch');
    const emptyState = document.getElementById('settingsSearchEmpty');
    if (!navLinks.length) return;

    const sections = navLinks
        .map(link => document.getElementById(link.dataset.section))
        .filter(Boolean);
    if (!sections.length) return;

    // Map old anchor hashes to the reorganized 6-tab sections so bookmarks keep working.
    const LEGACY_HASH_MAP = {
        'section-provider': 'section-general',
        'section-translation': 'section-general',
        'section-autotranslate': 'section-browsing',
        'section-performance': 'section-advanced',
        'section-output': 'section-advanced',
        'section-cache': 'section-advanced'
    };

    const sectionIds = new Set(sections.map(s => s.id));
    let activeSectionId = sections[0].id;

    function resolveHashSection() {
        const raw = (window.location.hash || '').replace(/^#/, '');
        const mapped = LEGACY_HASH_MAP[raw] || raw;
        return sectionIds.has(mapped) ? mapped : null;
    }

    function clearSearchClasses() {
        sections.forEach(section => {
            section.classList.remove('is-search-match');
            section.querySelectorAll('.search-hidden').forEach(el => {
                el.classList.remove('search-hidden');
            });
        });
        if (emptyState) emptyState.hidden = true;
    }

    function activateTab(sectionId, { updateHash = false, scrollTop = false } = {}) {
        const targetId = sectionIds.has(sectionId) ? sectionId : sections[0].id;
        activeSectionId = targetId;
        clearSearchClasses();

        sections.forEach(section => {
            section.hidden = section.id !== targetId;
        });

        navLinks.forEach(link => {
            const isActive = link.dataset.section === targetId;
            link.classList.toggle('active', isActive);
            if (isActive) link.setAttribute('aria-current', 'true');
            else link.removeAttribute('aria-current');
        });

        if (updateHash && window.history && typeof window.history.replaceState === 'function') {
            window.history.replaceState(null, '', '#' + targetId);
        }

        if (scrollTop) {
            if (content) content.scrollTop = 0;
            if (window.scrollY > 0) window.scrollTo(0, 0);
        }
    }

    function extractSearchableText(container) {
        const selector = 'h2, h3, label, .section-description, .toggle-card-title, .toggle-card-desc, .toggle-label, .hint, summary';
        const parts = [];
        container.querySelectorAll(selector).forEach(el => {
            if (el.closest('.lang-picker-menu')) return;
            // Skip elements inside conditionally hidden wrappers (e.g. #pdfOcrOptions,
            // #translateGemmaHelp), while allowing the top-level tab .settings-section itself.
            let cur = el;
            while (cur && cur !== container) {
                if (cur.hidden && !cur.classList.contains('settings-section')) return;
                cur = cur.parentElement;
            }
            const text = (el.textContent || '').trim();
            if (text) parts.push(text);
        });
        return parts.join(' ');
    }

    function applySearchFilter(rawQuery) {
        const query = (rawQuery || '').trim().toLowerCase();
        if (!query) {
            activateTab(activeSectionId);
            return;
        }

        const tokens = query.split(/\s+/).filter(Boolean);
        const matchesText = (text) => {
            const hay = (text || '').toLowerCase();
            return tokens.every(tok => hay.includes(tok));
        };

        let matchedSections = 0;

        sections.forEach(section => {
            section.querySelectorAll('.search-hidden').forEach(el => el.classList.remove('search-hidden'));

            const header = section.querySelector(':scope > .section-header');
            const headerMatches = header && matchesText(header.textContent);

            // Check subsections if the section has them; otherwise check direct visible labels/descriptions.
            const subsections = Array.from(section.querySelectorAll(':scope > .subsection'));
            let sectionHasMatch = false;

            if (subsections.length) {
                subsections.forEach(sub => {
                    const subMatches = headerMatches || matchesText(extractSearchableText(sub));
                    sub.classList.toggle('search-hidden', !subMatches);
                    if (subMatches) sectionHasMatch = true;
                });
            } else {
                sectionHasMatch = headerMatches || matchesText(extractSearchableText(section));
            }

            section.hidden = !sectionHasMatch;
            section.classList.toggle('is-search-match', sectionHasMatch);
            if (sectionHasMatch) matchedSections++;
        });

        // During cross-category search, no single tab is exclusively active.
        navLinks.forEach(link => {
            link.classList.remove('active');
            link.removeAttribute('aria-current');
        });

        if (emptyState) emptyState.hidden = matchedSections > 0;
    }

    navLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            if (searchInput && searchInput.value) {
                searchInput.value = '';
            }
            activateTab(link.dataset.section, { updateHash: true, scrollTop: true });
        });
    });

    if (searchInput) {
        searchInput.addEventListener('input', () => {
            applySearchFilter(searchInput.value);
        });
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && searchInput.value) {
                e.preventDefault();
                searchInput.value = '';
                activateTab(activeSectionId);
            }
        });
    }

    window.addEventListener('hashchange', () => {
        const fromHash = resolveHashSection();
        if (fromHash) {
            if (searchInput && searchInput.value) searchInput.value = '';
            activateTab(fromHash, { scrollTop: true });
        }
    });

    activateTab(resolveHashSection() || sections[0].id);
}
