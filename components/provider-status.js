/**
 * Shared provider-status resolution for the extension pages (popup,
 * translator).
 *
 * Loaded as a classic script before the page script, so
 * `resolveProviderStatus()` is available as a global. Both pages render the
 * same DETECT_PROVIDERS answer differently (status dot + banner vs. status
 * line), but which provider is connected/blocked is one decision, made here.
 *
 * @param {object} detectResponse  DETECT_PROVIDERS answer ({ ollama,
 *   lmstudio, ollama_blocked, lmstudio_blocked })
 * @param {string} providerSetting  settings.provider ('auto'|'ollama'|'lmstudio')
 * @param {string|null} selectedModelProvider  provider of the picked model
 * @returns {{connected: boolean, blocked: boolean, blockedType: string,
 *   connectedProviders: string[]}}
 */
function resolveProviderStatus(detectResponse, providerSetting, selectedModelProvider) {
    const response = detectResponse || {};

    let activeProvider = providerSetting;
    if (activeProvider === 'auto' && selectedModelProvider) {
        activeProvider = selectedModelProvider;
    }

    const connectedProviders = [];
    if (response.ollama) connectedProviders.push('Ollama');
    if (response.lmstudio) connectedProviders.push('LMStudio');

    let connected = false;
    let blocked = false;
    let blockedType = ''; // 'ollama' or 'lmstudio'
    if (activeProvider === 'ollama') {
        connected = !!response.ollama;
        blocked = !!response.ollama_blocked;
        blockedType = 'ollama';
    } else if (activeProvider === 'lmstudio') {
        connected = !!response.lmstudio;
        blocked = !!response.lmstudio_blocked;
        blockedType = 'lmstudio';
    } else {
        // 'auto' mode with no specific model selected yet
        connected = connectedProviders.length > 0;
        if (!connected) {
            blocked = !!(response.ollama_blocked || response.lmstudio_blocked);
            blockedType = response.ollama_blocked ? 'ollama' : 'lmstudio';
        }
    }

    return { connected, blocked, blockedType, connectedProviders };
}
