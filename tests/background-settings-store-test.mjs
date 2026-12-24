// Unit tests for background/settings-store.js (LctBgSettings).
// Covers loading, caching, legacy provider migration, patch merging on save,
// model cache invalidation, debug propagation, and storage error fallback.
// Run: node tests/background-settings-store-test.mjs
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

function createHarness({ stored = {}, failGet = false } = {}) {
    let storageState = { settings: stored };
    let getCalls = 0;
    let setCalls = 0;
    let invalidateCalls = 0;
    const debugHistory = [];

    const ctx = {
        console: { ...console, error() {} },
        LctBgCore: {
            browserAPI: {
                storage: {
                    local: {
                        async get() {
                            getCalls++;
                            if (failGet) throw new Error('storage read failed');
                            return { ...storageState };
                        },
                        async set(obj) {
                            setCalls++;
                            storageState = { ...storageState, ...obj };
                        }
                    }
                }
            },
            setDebug(val) {
                debugHistory.push(val);
            }
        },
        LctBgProviders: {
            invalidateModelCache() {
                invalidateCalls++;
            }
        }
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('settings/defaults.js'), ctx);
    vm.runInContext(read('background/settings-store.js'), ctx);

    return {
        api: ctx.LctBgSettings,
        defaults: vm.runInContext('DEFAULT_SETTINGS', ctx),
        getStats: () => ({ getCalls, setCalls, invalidateCalls, debugHistory, storageState })
    };
}

console.log('1. loadSettings & getSettings caching:');
{
    const h = createHarness({ stored: { targetLanguage: 'fr', debug: true } });
    const s1 = await h.api.getSettings();
    const s2 = await h.api.getSettings();
    const stats = h.getStats();

    check('getSettings merges stored values over DEFAULT_SETTINGS',
        s1.targetLanguage === 'fr' && s1.debug === true && s1.ollamaUrl === h.defaults.ollamaUrl);
    check('getSettings caches after first load without extra storage.get calls',
        stats.getCalls === 1 && s1 === s2, stats);
    check('loadSettings propagates debug flag via setDebug',
        stats.debugHistory.length === 1 && stats.debugHistory[0] === true, stats.debugHistory);
}

console.log('2. legacy provider migration:');
{
    const h = createHarness({ stored: { provider: 'webgpu' } });
    const loaded = await h.api.loadSettings();
    check('loadSettings migrates removed webgpu provider to auto',
        loaded.provider === 'auto', loaded.provider);

    const saved = await h.api.saveSettings({ provider: 'unknown-backend' });
    check('saveSettings sanitizes invalid provider to auto',
        saved.provider === 'auto' && h.getStats().storageState.settings.provider === 'auto');
}

console.log('3. saveSettings merge, persistence, and cache invalidation:');
{
    const h = createHarness({ stored: { targetLanguage: 'de', ollamaUrl: 'http://localhost:11434' } });
    await h.api.loadSettings();
    const saved = await h.api.saveSettings({ debug: true, provider: 'ollama' });
    const stats = h.getStats();

    check('saveSettings preserves previously cached fields not in patch',
        saved.targetLanguage === 'de' && saved.debug === true && saved.provider === 'ollama');
    check('saveSettings invalidates provider model cache and persists to storage',
        stats.invalidateCalls === 1 && stats.setCalls === 1
        && stats.storageState.settings.targetLanguage === 'de'
        && stats.storageState.settings.provider === 'ollama', stats);
    check('saveSettings updates debug flag via setDebug',
        stats.debugHistory[stats.debugHistory.length - 1] === true, stats.debugHistory);
}

console.log('4. storage error fallback:');
{
    const h = createHarness({ failGet: true });
    const loaded = await h.api.loadSettings();
    check('loadSettings falls back to DEFAULT_SETTINGS when storage throws',
        loaded.provider === h.defaults.provider && loaded.targetLanguage === h.defaults.targetLanguage);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
