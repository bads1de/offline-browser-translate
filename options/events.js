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
                && !currentSettings.autoTranslatePages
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
                showToast(t('cache.cleared'));
            } catch (e) {
                showToast(t('cache.clearFailed'), 'error');
            }
        });
    }

    // Glossary: collapse/expand the editor immediately when toggled
    if (elements.useGlossary) {
        elements.useGlossary.addEventListener('change', updateGlossaryVisibility);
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
// Sidebar scrollspy — highlight the nav link matching the current scroll position
// ============================================================================
function initSidebarScrollspy() {
    const content = document.querySelector('.content');
    const navLinks = Array.from(document.querySelectorAll('.nav-link[data-section]'));
    if (!navLinks.length) return;

    const sections = navLinks
        .map(link => document.getElementById(link.dataset.section))
        .filter(Boolean);
    if (!sections.length) return;

    const firstSection = sections[0];
    const lastSection = sections[sections.length - 1];
    const editableTags = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
    const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
    let frame = null;
    let pinnedSection = null;
    let userScrollIntent = false;

    function getScrollMetrics() {
        // Desktop scrolls inside .content; narrow layouts fall back to the window.
        if (content && content.scrollHeight > content.clientHeight + 1) {
            return {
                scrollTop: content.scrollTop,
                viewport: content.clientHeight,
                maxScroll: content.scrollHeight - content.clientHeight
            };
        }
        const doc = document.scrollingElement || document.documentElement;
        const viewport = window.innerHeight;
        return {
            scrollTop: window.scrollY,
            viewport,
            maxScroll: Math.max(0, doc.scrollHeight - viewport)
        };
    }

    function setActive(section) {
        navLinks.forEach(link => {
            const isActive = link.dataset.section === section.id;
            link.classList.toggle('active', isActive);
            if (isActive) link.setAttribute('aria-current', 'true');
            else link.removeAttribute('aria-current');
        });
    }

    function updateActiveSection() {
        frame = null;
        if (pinnedSection) {
            setActive(pinnedSection);
            return;
        }
        const { scrollTop, viewport, maxScroll } = getScrollMetrics();
        let triggerY = 48;
        if (maxScroll > 0) {
            // Near the bottom the last sections can never reach the top of the
            // viewport before scrolling maxes out. Slide the trigger down over
            // the final viewport of scroll so every trailing section still gets
            // its own active range.
            const rampStart = Math.max(0, maxScroll - viewport);
            const rampRange = Math.max(1, maxScroll - rampStart);
            const progress = Math.min(1, Math.max(0, (scrollTop - rampStart) / rampRange));
            const bottomTrigger = Math.min(viewport * 0.85, viewport - 60);
            triggerY += progress * Math.max(0, bottomTrigger - triggerY);
        }
        let active = firstSection;
        for (const section of sections) {
            if (section.getBoundingClientRect().top <= triggerY) active = section;
            else break;
        }
        if (maxScroll > 0 && scrollTop >= maxScroll - 2) active = lastSection;
        setActive(active);
    }

    function scheduleUpdate() {
        if (pinnedSection && userScrollIntent) {
            pinnedSection = null;
            userScrollIntent = false;
        }
        if (frame !== null) return;
        frame = requestAnimationFrame(updateActiveSection);
    }

    function markUserScrollIntent() {
        if (pinnedSection) userScrollIntent = true;
    }

    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    if (content) content.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);
    window.addEventListener('wheel', markUserScrollIntent, { passive: true });
    window.addEventListener('touchmove', markUserScrollIntent, { passive: true });
    window.addEventListener('keydown', (e) => {
        if (!scrollKeys.has(e.key)) return;
        const target = e.target;
        if (target && (editableTags.has(target.tagName) || target.isContentEditable)) return;
        markUserScrollIntent();
    });
    document.addEventListener('pointerdown', (e) => {
        const doc = document.scrollingElement || document.documentElement;
        if (e.target === content || e.target === doc) markUserScrollIntent();
    });
    updateActiveSection();

    // Clicking a nav link pins it so the highlight follows the user's choice
    // even when scrolling maxes out before the section reaches the top.
    navLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            const target = document.getElementById(link.dataset.section);
            if (!target) return;
            pinnedSection = target;
            userScrollIntent = false;
            setActive(target);
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    });
}
