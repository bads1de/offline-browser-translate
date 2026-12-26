// Regression tests for Adaptive Cache Phase 3: Domain Profiles & Stale Glossary Pruning.
// Run: node tests/glossary-phase3-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  ok  ' + name); }
    else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail) console.log('      ' + String(detail));
    }
}

function loadCandidatesModule() {
    const store = {};
    const ctx = {
        console,
        Date,
        Math,
        Map,
        Set,
        Array,
        Object,
        Promise,
        LctBgCore: {
            browserAPI: {
                storage: {
                    local: {
                        async get(key) {
                            return { [key]: store[key] };
                        },
                        async set(obj) {
                            Object.assign(store, obj);
                        }
                    }
                }
            }
        }
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('background/glossary-candidates.js'), ctx);
    return { mod: ctx.LctBgCandidates, store };
}

// ============================================================================
// 1. Domain profiles aggregation from glossary usage hits
// ============================================================================
console.log('1. Domain profiles aggregation:');
{
    const { mod } = loadCandidatesModule();
    const now = Date.now();
    const entries = [
        ['Pull Request', 'プルリクエスト'],
        ['Commit', 'コミット'],
        ['Subreddit', 'サブレディット'],
        ['UnusedOld', '古い用語']
    ];

    await mod.recordGlossaryHits(['Pull Request', 'Commit'], { host: 'github.com', now });
    await mod.recordGlossaryHits(['Pull Request'], { host: 'github.com', now });
    await mod.recordGlossaryHits(['Subreddit'], { host: 'reddit.com', now });
    await mod.flushGlossaryUsage();

    const profiles = await mod.getDomainProfiles(entries);
    check('domain profiles group terms by hostname and sort by total hits',
        profiles.length === 2
        && profiles[0].domain === 'github.com'
        && profiles[0].termCount === 2
        && profiles[0].totalHits === 3
        && profiles[0].topTerms[0] === 'Pull Request'
        && profiles[1].domain === 'reddit.com'
        && profiles[1].termCount === 1,
        JSON.stringify(profiles));
}

// ============================================================================
// 2. Stale glossary term detection & pruning
// ============================================================================
console.log('2. Stale glossary term detection & pruning:');
{
    const { mod, store } = loadCandidatesModule();
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const entries = [
        ['ActiveTerm', '現役用語'],
        ['OldUsedTerm', '昔使った用語'],
        ['NeverUsedOldTerm', '一度も使ってない古い用語'],
        ['BrandNewTerm', '今日登録した用語']
    ];

    // Seed usage stats: active (1 day ago), old used (90 days ago), never-used old (75 days ago), brand new (today)
    store[mod.USAGE_STORAGE_KEY] = {
        ActiveTerm: { hits: 5, lastUsedAt: now - 1 * dayMs, createdAt: now - 100 * dayMs, domains: ['github.com'] },
        OldUsedTerm: { hits: 2, lastUsedAt: now - 90 * dayMs, createdAt: now - 120 * dayMs, domains: ['example.com'] },
        NeverUsedOldTerm: { hits: 0, lastUsedAt: 0, createdAt: now - 75 * dayMs, domains: [] },
        BrandNewTerm: { hits: 0, lastUsedAt: 0, createdAt: now, domains: [] }
    };

    const stale = await mod.listStaleGlossaryTerms(entries, { staleDays: 60, now });
    check('listStaleGlossaryTerms flags only 60+ day unused terms and spares active/new ones',
        stale.length === 2
        && stale[0].source === 'OldUsedTerm' && stale[0].unusedDays >= 89
        && stale[1].source === 'NeverUsedOldTerm' && stale[1].unusedDays >= 74,
        JSON.stringify(stale));

    const pruned = await mod.pruneGlossaryUsageStats(['OldUsedTerm']);
    check('pruneGlossaryUsageStats removes pruned term stats cleanly',
        pruned === 1 && !store[mod.USAGE_STORAGE_KEY].OldUsedTerm);
}

// ============================================================================
// 3. Background & Options wiring
// ============================================================================
console.log('3. Background & Options wiring:');
{
    const bgMsg = read('background/messages.js');
    const bgGlossary = read('background/glossary.js');
    const optsHtml = read('options/options.html');
    const optsGlossary = read('options/glossary.js');
    const optsI18n = read('options/i18n.js');

    check('background/messages.js handles GLOSSARY_INSIGHTS and GLOSSARY_PRUNE_STALE',
        bgMsg.includes("case 'GLOSSARY_INSIGHTS':")
        && bgMsg.includes("case 'GLOSSARY_PRUNE_STALE':"));
    check('background/glossary.js records matched term hits with host',
        bgGlossary.includes('recordGlossaryHits'));
    check('options.html and options/glossary.js wire domain profiles & stale pruning UI',
        optsHtml.includes('id="glossaryDomainProfiles"')
        && optsHtml.includes('id="glossaryStaleList"')
        && optsHtml.includes('id="pruneStaleGlossary"')
        && optsGlossary.includes('function refreshGlossaryInsights')
        && optsGlossary.includes('function pruneSelectedStaleGlossary'));
    check('options/i18n.js defines Phase 3 strings in both en and ja',
        optsI18n.includes("'glossary.insightsTitle': '🌐 Domain profiles & stale terms'")
        && optsI18n.includes("'glossary.insightsTitle': '🌐 ドメイン別プロファイル・用語の棚卸し'")
        && optsI18n.includes("'cache.scanTruncatedHint':"));
}

// ============================================================================
// 4. Domain-preferred term prioritization when hitting 40-term glossary cap
// ============================================================================
console.log('4. Domain-preferred term prioritization over 40-term cap:');
{
    const store = {};
    const entries = [];
    for (let i = 1; i <= 45; i++) {
        entries.push([`Term${i}`, `用語${i}`]);
    }
    store.glossary = entries;
    store.glossaryMeta = { name: 'test', target: 'ja', loadedAt: Date.now() };
    // Make Term44 and Term45 (past the 40-term cap) frequently used on github.com
    store.glossaryUsageStats = {
        Term44: { hits: 10, lastUsedAt: Date.now(), createdAt: Date.now(), domains: ['github.com'] },
        Term45: { hits: 7, lastUsedAt: Date.now(), createdAt: Date.now(), domains: ['github.com'] }
    };

    const ctx = {
        console,
        Date,
        Math,
        Map,
        Set,
        Array,
        Object,
        Promise,
        LctBgCore: {
            hashString: (s) => String(s.length),
            browserAPI: {
                storage: {
                    local: {
                        async get(keys) {
                            if (Array.isArray(keys)) {
                                const out = {};
                                for (const k of keys) out[k] = store[k];
                                return out;
                            }
                            return { [keys]: store[keys] };
                        },
                        async set(obj) { Object.assign(store, obj); }
                    }
                }
            }
        }
    };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('background/glossary-candidates.js'), ctx);
    vm.runInContext(read('background/glossary.js'), ctx);

    const text = entries.map(e => e[0]).join(' ');
    const block = await ctx.LctBgGlossary.buildGlossaryBlock({ useGlossary: true }, text, 'ja', { host: 'github.com' });
    check('domain-preferred terms past position 40 are prioritized into the 40-term prompt block',
        block.includes('"Term44" => "用語44"')
        && block.includes('"Term45" => "用語45"')
        && block.split('\n').filter(l => l.startsWith('- ')).length === 40);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
