/**
 * Translator Page Script for Local LLM Translator
 * Google Translate-like interface using local LLM backend
 */

// Use browser API with chrome fallback for Firefox compatibility
const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
const settingsClient = SettingsClient.createSettingsClient(browserAPI);

// ============================================================================
// Configuration
// ============================================================================

const DEFAULT_PINNED_LANGUAGES = ['en', 'es', 'fr', 'de', 'zh', 'ja'];
const TRANSLATOR_CHUNK_MAX_CHARS = 3000;

// DEFAULT_SETTINGS lives in ../settings/defaults.js, shared with the other pages.

// ============================================================================
// State
// ============================================================================

let currentSettings = { ...DEFAULT_SETTINGS };
let sourceLanguage = 'auto';
let targetLanguage = 'es';
let isTranslating = false;
let translateGeneration = 0;
let selectedModel = null;
let selectedModelProvider = null;

// ============================================================================
// DOM Elements
// ============================================================================

const els = {
    // Theme
    themeToggle: document.getElementById('themeToggle'),
    themeIcon: document.getElementById('themeIcon'),

    // Status & Model
    statusIndicator: document.getElementById('statusIndicator'),
    statusText: document.getElementById('statusText'),
    modelName: document.getElementById('modelName'),
    modelBadge: document.getElementById('modelBadge'),

    // Source
    sourceLangBtn: document.getElementById('sourceLangBtn'),
    sourceLangName: document.getElementById('sourceLangName'),
    sourceLangDropdown: document.getElementById('sourceLangDropdown'),
    sourceLangSearch: document.getElementById('sourceLangSearch'),
    sourceLangPinned: document.getElementById('sourceLangPinned'),
    sourceLangList: document.getElementById('sourceLangList'),
    sourceLangSelector: document.getElementById('sourceLangSelector'),
    sourceText: document.getElementById('sourceText'),
    charCount: document.getElementById('charCount'),
    clearBtn: document.getElementById('clearBtn'),

    // Target
    targetLangBtn: document.getElementById('targetLangBtn'),
    targetLangName: document.getElementById('targetLangName'),
    targetLangDropdown: document.getElementById('targetLangDropdown'),
    targetLangSearch: document.getElementById('targetLangSearch'),
    targetLangPinned: document.getElementById('targetLangPinned'),
    targetLangList: document.getElementById('targetLangList'),
    targetLangSelector: document.getElementById('targetLangSelector'),
    targetOutput: document.getElementById('targetOutput'),
    translationInfo: document.getElementById('translationInfo'),
    copyBtn: document.getElementById('copyBtn'),

    // Actions
    swapBtn: document.getElementById('swapBtn'),
    translateBtn: document.getElementById('translateBtn'),
    translateLoadingText: document.getElementById('translateLoadingText'),
    cancelBtn: document.getElementById('cancelBtn'),

    // Toast
    toast: document.getElementById('toast')
};

// ============================================================================
// Theme Management
// ============================================================================

function getCurrentTheme() {
    const stored = localStorage.getItem('translator-theme');
    if (stored) return stored;
    return 'dark'; // rich black is the default look
}

function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    els.themeIcon.textContent = theme === 'dark' ? '🌙' : '☀️';
    els.themeToggle.title = theme === 'dark' ? t('theme.toDark') : t('theme.toLight');
}

function toggleTheme() {
    const current = getCurrentTheme();
    const next = current === 'dark' ? 'light' : 'dark';
    localStorage.setItem('translator-theme', next);
    applyTheme(next);
}

// ============================================================================
// Language Selector
// ============================================================================

// 'auto' is a source-only pseudo-language: most prompt formats never read
// {{sourceLang}}, so forcing a real pick there is meaningless. The background
// worker already treats sourceLanguage:'auto' as "unspecified, default to
// English if the active format needs it" (see translate() in background/translate.js).
const AUTO_SOURCE_CODE = 'auto';

function langDisplayName(code) {
    return code === AUTO_SOURCE_CODE ? t('lang.autoDetect') : (LANGUAGES[code] || code);
}

function resolvePinnedLanguages(pinned) {
    if (!Array.isArray(pinned) || pinned.length === 0) return DEFAULT_PINNED_LANGUAGES;
    const valid = [];
    const seen = new Set();
    for (const code of pinned) {
        if (typeof code !== 'string' || !LANGUAGES[code] || seen.has(code)) continue;
        seen.add(code);
        valid.push(code);
    }
    return valid.length > 0 ? valid : DEFAULT_PINNED_LANGUAGES;
}

function buildLanguageSelector(type) {
    const pinnedContainer = type === 'source' ? els.sourceLangPinned : els.targetLangPinned;
    const listContainer = type === 'source' ? els.sourceLangList : els.targetLangList;
    const currentLang = type === 'source' ? sourceLanguage : targetLanguage;

    // Clear existing
    pinnedContainer.textContent = '';
    listContainer.textContent = '';

    // Source can be left unspecified — only some prompt formats use it.
    if (type === 'source') {
        const autoChip = document.createElement('button');
        autoChip.className = 'lang-chip' + (currentLang === AUTO_SOURCE_CODE ? ' active' : '');
        autoChip.textContent = t('lang.autoDetect');
        autoChip.dataset.code = AUTO_SOURCE_CODE;
        autoChip.type = 'button';
        autoChip.addEventListener('click', () => selectLanguage(type, AUTO_SOURCE_CODE));
        pinnedContainer.appendChild(autoChip);

        const autoItem = document.createElement('div');
        autoItem.className = 'lang-item' + (currentLang === AUTO_SOURCE_CODE ? ' active' : '');
        autoItem.dataset.code = AUTO_SOURCE_CODE;
        autoItem.dataset.name = 'auto-detect';
        const autoCodeSpan = document.createElement('span');
        autoCodeSpan.className = 'lang-code';
        autoCodeSpan.textContent = '—';
        const autoNameSpan = document.createElement('span');
        autoNameSpan.textContent = t('lang.autoDetect');
        autoItem.appendChild(autoCodeSpan);
        autoItem.appendChild(autoNameSpan);
        autoItem.addEventListener('click', () => selectLanguage(type, AUTO_SOURCE_CODE));
        listContainer.appendChild(autoItem);
    }

    // Pinned chips
    for (const code of resolvePinnedLanguages(currentSettings.pinnedLanguages)) {
        const name = LANGUAGES[code];
        if (!name) continue;

        const chip = document.createElement('button');
        chip.className = 'lang-chip' + (code === currentLang ? ' active' : '');
        chip.textContent = name;
        chip.dataset.code = code;
        chip.type = 'button';
        chip.addEventListener('click', () => selectLanguage(type, code));
        pinnedContainer.appendChild(chip);
    }

    // Full list (sorted alphabetically)
    const sorted = Object.entries(LANGUAGES).sort((a, b) => a[1].localeCompare(b[1]));

    for (const [code, name] of sorted) {
        const item = document.createElement('div');
        item.className = 'lang-item' + (code === currentLang ? ' active' : '');
        item.dataset.code = code;
        item.dataset.name = name.toLowerCase();

        const codeSpan = document.createElement('span');
        codeSpan.className = 'lang-code';
        codeSpan.textContent = code;

        const nameSpan = document.createElement('span');
        nameSpan.textContent = name;

        item.appendChild(codeSpan);
        item.appendChild(nameSpan);
        item.addEventListener('click', () => selectLanguage(type, code));
        listContainer.appendChild(item);
    }
}

function selectLanguage(type, code) {
    const name = langDisplayName(code);

    if (type === 'source') {
        sourceLanguage = code;
        els.sourceLangName.textContent = name;
        closeDropdown('source');
        buildLanguageSelector('source'); // Rebuild to update active states
    } else {
        targetLanguage = code;
        els.targetLangName.textContent = name;
        closeDropdown('target');
        buildLanguageSelector('target');
    }
}

function openDropdown(type) {
    const selector = type === 'source' ? els.sourceLangSelector : els.targetLangSelector;
    const search = type === 'source' ? els.sourceLangSearch : els.targetLangSearch;

    // Close the other dropdown
    closeDropdown(type === 'source' ? 'target' : 'source');

    selector.classList.add('open');
    search.value = '';
    filterLanguages(type, '');

    // Focus search after a tick (for animation)
    requestAnimationFrame(() => search.focus());
}

function closeDropdown(type) {
    const selector = type === 'source' ? els.sourceLangSelector : els.targetLangSelector;
    selector.classList.remove('open');
}

function toggleDropdown(type) {
    const selector = type === 'source' ? els.sourceLangSelector : els.targetLangSelector;
    if (selector.classList.contains('open')) {
        closeDropdown(type);
    } else {
        openDropdown(type);
    }
}

function filterLanguages(type, query) {
    const listContainer = type === 'source' ? els.sourceLangList : els.targetLangList;
    const items = listContainer.querySelectorAll('.lang-item');
    const q = query.toLowerCase().trim();

    for (const item of items) {
        const name = item.dataset.name;
        const code = item.dataset.code;
        const matches = !q || name.includes(q) || code.includes(q);
        item.classList.toggle('hidden', !matches);
    }
}

// ============================================================================
// Swap Languages
// ============================================================================

function swapLanguages() {
    // Target must stay a concrete language — nothing sensible to swap into it
    // when source is unspecified.
    if (sourceLanguage === AUTO_SOURCE_CODE) {
        showToast(t('toast.pickSourceLang'), 'error');
        return;
    }

    if (isTranslating) cancelTranslation({ silent: true });

    const tmpLang = sourceLanguage;
    sourceLanguage = targetLanguage;
    targetLanguage = tmpLang;

    els.sourceLangName.textContent = langDisplayName(sourceLanguage);
    els.targetLangName.textContent = langDisplayName(targetLanguage);

    // Move translation output to source input
    const outputEl = els.targetOutput.querySelector('.translated-text');
    if (outputEl) {
        els.sourceText.value = outputEl.textContent;
        els.targetOutput.textContent = '';
        const placeholder = document.createElement('span');
        placeholder.className = 'placeholder-text';
        placeholder.textContent = t('output.placeholder');
        els.targetOutput.appendChild(placeholder);
        els.copyBtn.hidden = true;
        els.translationInfo.textContent = '';
        updateCharCount();
    }

    buildLanguageSelector('source');
    buildLanguageSelector('target');
}

// ============================================================================
// Translation
// ============================================================================

function splitForTranslator(text, maxChars = TRANSLATOR_CHUNK_MAX_CHARS) {
    if (!text) return [];
    if (typeof LctComposeSplit !== 'undefined' && typeof LctComposeSplit.split === 'function') {
        return LctComposeSplit.split(text, maxChars);
    }
    return [{ text, trailing: '' }];
}

function cancelTranslation({ silent = false } = {}) {
    if (!isTranslating) return;
    translateGeneration++;
    isTranslating = false;
    setTranslatingUI(false);
    if (!silent) showToast(t('toast.cancelled'));
}

async function translateText() {
    const rawText = els.sourceText.value;
    const text = rawText.trim();
    if (!text || isTranslating) return;

    if (!selectedModel) {
        showTranslationError(t('error.noModel'));
        return;
    }

    const pieces = splitForTranslator(text, TRANSLATOR_CHUNK_MAX_CHARS);
    const totalChunks = pieces.filter(p => p.text).length;
    if (totalChunks === 0) return;

    const gen = ++translateGeneration;
    isTranslating = true;
    setTranslatingUI(true, totalChunks > 1 ? t('translate.progress', { done: 0, total: totalChunks }) : null);

    try {
        const leadingSpace = rawText.match(/^\s*/)[0];
        const trailingSpace = rawText.match(/\s*$/)[0];
        const translatedParts = [];
        let done = 0;

        for (const piece of pieces) {
            if (!piece.text) {
                translatedParts.push(piece.trailing);
                continue;
            }
            if (gen !== translateGeneration) return;

            const response = await browserAPI.runtime.sendMessage({
                type: 'TRANSLATE',
                texts: [{ id: 0, text: piece.text }],
                targetLanguage: targetLanguage,
                sourceLanguage: sourceLanguage,
                silentPartials: true
            });

            if (gen !== translateGeneration) return;
            if (!response) {
                throw new Error('No response from background');
            }
            if (response.error) {
                throw new Error(response.error);
            }

            const translations = response.translations || [];
            const item = translations[0];
            if (!item || item.error) {
                throw new Error((item && item.error) || t('error.noTranslation'));
            }
            const trimmedChunk = (item.text || '').trim();
            if (!trimmedChunk) {
                throw new Error(t('error.noTranslation'));
            }

            if (totalChunks > 1) {
                translatedParts.push(trimmedChunk.replace(/\s+$/u, '') + piece.trailing);
                done++;
                setTranslatingUI(true, t('translate.progress', { done, total: totalChunks }));
                showTranslation(leadingSpace + translatedParts.join(''));
            } else {
                translatedParts.push(trimmedChunk);
            }
        }

        if (gen !== translateGeneration) return;
        const combined = translatedParts.join('');

        // For spaceless languages (Japanese, Chinese, etc.), add spacing when translating
        // to spaced languages if there was no original spacing
        let effectiveTrailingSpace = trailingSpace;
        if (!effectiveTrailingSpace && combined) {
            const hasCJK = /[\u3000-\u9fff\uff00-\uffef]/.test(rawText);
            if (hasCJK) {
                effectiveTrailingSpace = ' ';
            }
        }

        showTranslation(leadingSpace + combined + effectiveTrailingSpace);
    } catch (e) {
        if (gen !== translateGeneration) return;
        console.error('Translation error:', e);
        showTranslationError(e.message);
    } finally {
        if (gen === translateGeneration) {
            isTranslating = false;
            setTranslatingUI(false);
        }
    }
}

function setTranslatingUI(translating, progressText = null) {
    els.translateBtn.disabled = translating;
    els.translateBtn.querySelector('.btn-text').hidden = translating;
    els.translateBtn.querySelector('.btn-loading').hidden = !translating;
    if (els.translateLoadingText) {
        els.translateLoadingText.textContent = progressText || t('translate.loading');
    }
    if (els.cancelBtn) {
        els.cancelBtn.hidden = !translating;
    }
}

function showTranslation(text) {
    els.targetOutput.textContent = '';
    const span = document.createElement('span');
    span.className = 'translated-text';
    span.textContent = text;
    els.targetOutput.appendChild(span);
    els.copyBtn.hidden = false;
    els.translationInfo.textContent = `${langDisplayName(sourceLanguage)} → ${langDisplayName(targetLanguage)}`;
}

function showTranslationError(message) {
    els.targetOutput.textContent = '';
    const span = document.createElement('span');
    span.className = 'placeholder-text';
    span.style.color = 'var(--red)';
    span.textContent = t('error.prefix', { message });
    els.targetOutput.appendChild(span);
    els.copyBtn.hidden = true;
    els.translationInfo.textContent = '';
}

// ============================================================================
// Copy to Clipboard
// ============================================================================

function copyTranslation() {
    const outputEl = els.targetOutput.querySelector('.translated-text');
    if (!outputEl) return;

    navigator.clipboard.writeText(outputEl.textContent).then(() => {
        showToast(t('toast.copiedClipboard'));
    }).catch(() => {
        showToast(t('toast.copyFailed'), 'error');
    });
}

// ============================================================================
// Character Count
// ============================================================================

function updateCharCount() {
    const len = els.sourceText.value.length;
    els.charCount.textContent = len === 1 ? t('charCount.one') : t('charCount.other', { len });
    els.clearBtn.hidden = len === 0;
}

function clearSource() {
    if (isTranslating) cancelTranslation({ silent: true });
    els.sourceText.value = '';
    updateCharCount();
    els.sourceText.focus();
}

// ============================================================================
// Provider Status
// ============================================================================

async function checkStatus() {
    const dot = els.statusIndicator.querySelector('.status-dot');

    try {
        await loadSettings();
        const response = await browserAPI.runtime.sendMessage({ type: 'DETECT_PROVIDERS' });
        const providerSetting = currentSettings.provider; // 'auto', 'ollama', 'lmstudio'

        let activeProvider = providerSetting;
        if (activeProvider === 'auto' && selectedModelProvider) {
            activeProvider = selectedModelProvider;
        }

        let connected = false;
        let blocked = false;
        let blockedType = ''; // 'ollama' or 'lmstudio'
        const connectedProviders = [];

        if (response.ollama) connectedProviders.push('Ollama');
        if (response.lmstudio) connectedProviders.push('LMStudio');

        if (activeProvider === 'ollama') {
            connected = response.ollama;
            blocked = response.ollama_blocked;
            blockedType = 'ollama';
        } else if (activeProvider === 'lmstudio') {
            connected = response.lmstudio;
            blocked = response.lmstudio_blocked;
            blockedType = 'lmstudio';
        } else {
            // 'auto' mode with no specific model selected yet
            connected = connectedProviders.length > 0;
            if (!connected) {
                blocked = response.ollama_blocked || response.lmstudio_blocked;
                blockedType = response.ollama_blocked ? 'ollama' : 'lmstudio';
            }
        }

        if (connected) {
            dot.className = 'status-dot connected';
            els.statusText.textContent = connectedProviders.join(' + ');
            els.statusIndicator.title = t('status.title.connected', { providers: connectedProviders.join(', ') });
        } else if (blocked) {
            dot.className = 'status-dot error';
            els.statusText.textContent = t('status.corsBlocked');
            els.statusIndicator.title = blockedType === 'ollama'
                ? t('status.title.corsOllama')
                : t('status.title.corsLmstudio');
        } else {
            dot.className = 'status-dot error';
            els.statusText.textContent = t('status.noProvider');
            els.statusIndicator.title = t('status.title.noProviders');
        }
    } catch (e) {
        dot.className = 'status-dot error';
        els.statusText.textContent = t('status.error');
        els.statusIndicator.title = t('status.title.error');
    }
}

// ============================================================================
// Model Loading & Auto-Selection
// ============================================================================

/**
 * Smart model auto-selection priority (aligned with background/providers.js):
 * 1. Any model with a specialized request format (PLaMo, Hunyuan-MT, TranslateGemma, ...)
 * 2. Any model with "translat" in the name
 * 3. First available model
 */
function autoSelectModel(models) {
    if (!models || models.length === 0) return null;

    if (typeof detectRequestFormat === 'function') {
        const specialized = models.find(m => detectRequestFormat(m.id) !== 'default');
        if (specialized) return specialized;
    }

    const containsTranslat = models.find(m => m.id.toLowerCase().includes('translat'));
    if (containsTranslat) return containsTranslat;

    return models[0];
}

async function loadModels() {
    els.modelName.textContent = t('model.loadingShort');

    try {
        const response = await browserAPI.runtime.sendMessage({ type: 'LIST_MODELS' });
        const models = response.models || [];

        if (models.length === 0) {
            els.modelName.textContent = t('model.none');
            els.modelBadge.title = t('model.noneTitle');
            selectedModel = null;
            return;
        }

        // Use settings model if it exists in the list, otherwise auto-select
        let chosen = null;
        if (currentSettings.selectedModel) {
            chosen = models.find(m => m.id === currentSettings.selectedModel);
        }
        if (!chosen) {
            chosen = autoSelectModel(models);
        }

        if (chosen) {
            selectedModel = chosen.id;
            selectedModelProvider = chosen.provider;
            els.modelName.textContent = chosen.name || chosen.id;
            els.modelBadge.title = t('model.badge', { id: chosen.id, provider: chosen.provider });

            // Request format is derived from the model automatically (requestFormat: 'auto')
            // by the background script — no need to set it here.

            // Save the selected model to settings when changed so the background worker uses it
            if (currentSettings.selectedModel !== chosen.id) {
                currentSettings.selectedModel = chosen.id;
                currentSettings = await settingsClient.save(currentSettings);
            }
        }
    } catch (e) {
        console.error('Failed to load models:', e);
        els.modelName.textContent = t('model.error');
        els.modelBadge.title = t('model.errorTitle');
    }
}

// ============================================================================
// Settings
// ============================================================================

async function loadSettings() {
    try {
        currentSettings = await settingsClient.load(DEFAULT_SETTINGS);
    } catch (e) {
        console.error('Failed to load settings:', e);
    }
    return currentSettings;
}

// The translator page follows the UI language chosen on the settings page
// (settings.uiLanguage: 'auto' resolves from the browser locale). The i18n
// dictionary file paints with the detected locale first; this re-applies
// once the saved preference is known, and repaints the runtime-built text.
function resolveTranslatorUiLanguage() {
    return uiLanguageFromSettings(currentSettings);
}

function applyUiLanguage() {
    setUiLanguage(resolveTranslatorUiLanguage());
    applyI18nStatic();

    // Repaint runtime-built strings that data-i18n doesn't cover
    applyTheme(getCurrentTheme());
    els.sourceLangName.textContent = langDisplayName(sourceLanguage);
    els.targetLangName.textContent = langDisplayName(targetLanguage);
    buildLanguageSelector('source');
    buildLanguageSelector('target');
    updateCharCount();
}

// ============================================================================
// Toast
// ============================================================================

// Shared with the options and popup pages; this page keeps its shorter
// 2.5s display time.
const showToast = createToast(els.toast, { duration: 2500 });

// ============================================================================
// Event Listeners
// ============================================================================

function setupEventListeners() {
    // Theme toggle
    els.themeToggle.addEventListener('click', toggleTheme);

    // Language selector buttons
    els.sourceLangBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleDropdown('source');
    });
    els.targetLangBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleDropdown('target');
    });

    // Language search
    els.sourceLangSearch.addEventListener('input', (e) => {
        filterLanguages('source', e.target.value);
    });
    els.targetLangSearch.addEventListener('input', (e) => {
        filterLanguages('target', e.target.value);
    });

    // Prevent dropdown close when clicking inside
    els.sourceLangDropdown.addEventListener('click', (e) => e.stopPropagation());
    els.targetLangDropdown.addEventListener('click', (e) => e.stopPropagation());

    // Close dropdowns on outside click
    document.addEventListener('click', () => {
        closeDropdown('source');
        closeDropdown('target');
    });

    // Swap
    els.swapBtn.addEventListener('click', swapLanguages);

    // Translate & Cancel
    els.translateBtn.addEventListener('click', translateText);
    if (els.cancelBtn) {
        els.cancelBtn.addEventListener('click', () => cancelTranslation());
    }

    // Ctrl+Enter to translate
    els.sourceText.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            translateText();
        }
    });

    // Character count
    els.sourceText.addEventListener('input', updateCharCount);

    // Clear
    els.clearBtn.addEventListener('click', clearSource);

    // Copy
    els.copyBtn.addEventListener('click', copyTranslation);
}

// ============================================================================
// Initialization
// ============================================================================

async function init() {
    // Apply theme
    const theme = getCurrentTheme();
    applyTheme(theme);

    // Load settings to get user preferences
    await loadSettings();

    // Set initial languages from settings, fallback to defaults
    if (currentSettings.sourceLanguage && currentSettings.sourceLanguage !== 'auto' && LANGUAGES[currentSettings.sourceLanguage]) {
        sourceLanguage = currentSettings.sourceLanguage;
    }
    if (currentSettings.targetLanguage && LANGUAGES[currentSettings.targetLanguage]) {
        targetLanguage = currentSettings.targetLanguage;
    }

    // Make sure source and target are different
    if (sourceLanguage === targetLanguage) {
        targetLanguage = sourceLanguage === 'en' ? 'es' : 'en';
    }

    // Apply the UI language from settings and repaint static + runtime text
    applyUiLanguage();

    // Setup events
    setupEventListeners();

    // Check provider status & load models
    await checkStatus();
    await loadModels();

    // Update char count
    updateCharCount();
}

document.addEventListener('DOMContentLoaded', init);
