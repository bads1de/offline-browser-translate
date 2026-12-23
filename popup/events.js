/**
 * Popup: event-listener wiring for the page controls.
 *
 * A classic script loaded after popup.js; setupEventListeners() is called from
 * the page's init() once settings and pickers are ready.
 */

// Setup event listeners
function setupEventListeners() {
    // Reset the button when the content script signals it's done (e.g. a
    // cache-only run that finishes near-instantly with no progress updates).
    browserAPI.runtime.onMessage.addListener((message) => {
        if (message && message.type === 'TRANSLATION_COMPLETE') {
            resetTranslateButton();
        }
    });

    // Translate button
    elements.translateBtn.addEventListener('click', startTranslation);

    // Cancel button
    elements.cancelBtn.addEventListener('click', cancelTranslation);

    // Restore/Toggle button
    elements.restoreBtn.addEventListener('click', toggleTranslation);

    // Page bilingual display mode toggle
    if (elements.pageBilingualToggle) {
        elements.pageBilingualToggle.addEventListener('change', async () => {
            const mode = elements.pageBilingualToggle.checked ? 'bilingual' : 'replace';
            currentSettings = { ...currentSettings, pageTranslationMode: mode };
            currentSettings = await settingsClient.save(currentSettings);
        });
    }

    // YouTube caption translation (only visible on watch pages)
    if (elements.youtubeCaptionBtn) {
        elements.youtubeCaptionBtn.addEventListener('click', toggleYoutubeCaptions);
    }

    // PDF translation (only visible on PDF tabs)
    if (elements.pdfTranslateBtn) {
        elements.pdfTranslateBtn.addEventListener('click', translateThisPdf);
    }
    if (elements.pdfOpenLocalBtn) {
        elements.pdfOpenLocalBtn.addEventListener('click', () => openPdfViewer(null));
    }

    // Bilingual (original + translation) display toggle
    if (elements.youtubeCaptionBilingual) {
        elements.youtubeCaptionBilingual.addEventListener('change', async () => {
            const mode = elements.youtubeCaptionBilingual.checked ? 'bilingual' : 'replace';
            currentSettings = { ...currentSettings, youtubeCaptionMode: mode };
            currentSettings = await settingsClient.save(currentSettings);
            try {
                const [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true });
                if (tab && tab.id && isYoutubeWatchUrl(tab.url)) {
                    await browserAPI.tabs.sendMessage(tab.id, { type: 'SET_YOUTUBE_CAPTION_MODE', mode });
                }
            } catch (e) {
                debugLog('[Popup] Could not push caption mode to tab:', e && e.message);
            }
        });
    }

    async function pushYoutubeCaptionMessage(payload) {
        try {
            const [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true });
            if (tab && tab.id && isYoutubeWatchUrl(tab.url)) {
                await browserAPI.tabs.sendMessage(tab.id, payload);
            }
        } catch (e) {
            debugLog('[Popup] Could not push caption style to tab:', e && e.message);
        }
    }

    // YouTube caption font size slider (live preview on input, persist on change)
    if (elements.youtubeCaptionFontScale) {
        elements.youtubeCaptionFontScale.addEventListener('input', () => {
            const val = Number(elements.youtubeCaptionFontScale.value) || 100;
            if (elements.youtubeCaptionFontScaleVal) {
                elements.youtubeCaptionFontScaleVal.textContent = `${val}%`;
            }
            pushYoutubeCaptionMessage({
                type: 'SET_YOUTUBE_CAPTION_STYLE',
                style: { fontScale: val }
            });
        });
        elements.youtubeCaptionFontScale.addEventListener('change', async () => {
            const val = Number(elements.youtubeCaptionFontScale.value) || 100;
            currentSettings = { ...currentSettings, youtubeCaptionFontScale: val };
            currentSettings = await settingsClient.save(currentSettings);
        });
    }

    // YouTube caption background opacity slider (live preview on input, persist on change)
    if (elements.youtubeCaptionBgOpacity) {
        elements.youtubeCaptionBgOpacity.addEventListener('input', () => {
            const val = Number(elements.youtubeCaptionBgOpacity.value);
            const safe = Number.isFinite(val) ? val : 72;
            if (elements.youtubeCaptionBgOpacityVal) {
                elements.youtubeCaptionBgOpacityVal.textContent = `${safe}%`;
            }
            pushYoutubeCaptionMessage({
                type: 'SET_YOUTUBE_CAPTION_STYLE',
                style: { bgOpacity: safe }
            });
        });
        elements.youtubeCaptionBgOpacity.addEventListener('change', async () => {
            const val = Number(elements.youtubeCaptionBgOpacity.value);
            const safe = Number.isFinite(val) ? val : 72;
            currentSettings = { ...currentSettings, youtubeCaptionBgOpacity: safe };
            currentSettings = await settingsClient.save(currentSettings);
        });
    }

    // YouTube caption position reset button
    if (elements.youtubeCaptionResetPos) {
        elements.youtubeCaptionResetPos.addEventListener('click', async () => {
            currentSettings = {
                ...currentSettings,
                youtubeCaptionOffsetX: 0,
                youtubeCaptionOffsetY: 0
            };
            currentSettings = await settingsClient.save(currentSettings);
            await pushYoutubeCaptionMessage({ type: 'RESET_YOUTUBE_CAPTION_POSITION' });
            showToast(t('toast.youtubePosReset'));
        });
    }

    // Refresh models
    elements.refreshModels.addEventListener('click', async () => {
        await checkProviders();
        await loadModels(true); // Force refresh, bypass cache
    });

    // (Target-language changes are handled by langPicker.onChange.)
    // (Model changes are handled by modelPicker.onChange.)

    // Open options page
    if (elements.openOptionsHeader) {
        elements.openOptionsHeader.addEventListener('click', () => {
            browserAPI.runtime.openOptionsPage();
        });
    }

    // Open translator page
    const openTranslatorBtn = document.getElementById('openTranslator');
    if (openTranslatorBtn) {
        openTranslatorBtn.addEventListener('click', () => {
            browserAPI.tabs.create({ url: browserAPI.runtime.getURL('translator/translator.html') });
        });
    }

}
