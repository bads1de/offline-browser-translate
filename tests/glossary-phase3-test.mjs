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
// 2. Usage stats baseline, hit recording, host normalization & invalidation
// ============================================================================
console.log('2. Usage stats baseline, hit recording, host normalization & invalidation:');
{
    const { mod, store } = loadCandidatesModule();
    const now = 1000;
    await mod.syncGlossaryUsageBaseline([['Alpha', 'アルファ'], ['Beta', 'ベータ']], { now });
    const seeded = store[mod.USAGE_STORAGE_KEY];
    check('syncGlossaryUsageBaseline seeds zero-hit entries for untracked terms',
        !!seeded && seeded.Alpha && seeded.Alpha.hits === 0 && seeded.Alpha.lastUsedAt === 0
        && seeded.Alpha.createdAt === now && Array.isArray(seeded.Alpha.domains)
        && seeded.Beta.hits === 0 && seeded.Beta.createdAt === now,
        JSON.stringify(seeded));
}
{
    const { mod, store } = loadCandidatesModule();
    store[mod.USAGE_STORAGE_KEY] = {
        Alpha: { hits: 4, lastUsedAt: 500, createdAt: 10, domains: ['github.com'] }
    };
    await mod.syncGlossaryUsageBaseline([['Alpha', 'アルファ'], ['Gamma', 'ガンマ']], { now: 2000 });
    const preserved = store[mod.USAGE_STORAGE_KEY];
    check('syncGlossaryUsageBaseline preserves existing stats and seeds only untracked terms',
        preserved.Alpha.hits === 4 && preserved.Alpha.createdAt === 10
        && preserved.Alpha.lastUsedAt === 500 && preserved.Alpha.domains[0] === 'github.com'
        && preserved.Gamma.hits === 0 && preserved.Gamma.createdAt === 2000,
        JSON.stringify(preserved));
}
{
    const { mod, store } = loadCandidatesModule();
    const now = 5000;
    const recorded = await mod.recordGlossaryHits([' API ', '', '   ', null, 'API', 'Cache'], { host: ' GitHub.COM ', now });
    await mod.flushGlossaryUsage();
    const stats = store[mod.USAGE_STORAGE_KEY];
    check('recordGlossaryHits ignores blank/non-string sources, trims, counts repeats, and normalizes hosts',
        recorded === 3 && stats.API.hits === 2 && stats.API.lastUsedAt === now
        && stats.API.createdAt === now && stats.API.domains.length === 1 && stats.API.domains[0] === 'github.com'
        && stats.Cache.hits === 1 && stats.Cache.domains[0] === 'github.com',
        JSON.stringify(stats));

    for (let i = 1; i <= 6; i++) {
        await mod.recordGlossaryHits(['API'], { host: `site${i}.test`, now: now + i });
    }
    await mod.flushGlossaryUsage();
    check('domain history is deduplicated, normalized, and capped at 5 hosts',
        store[mod.USAGE_STORAGE_KEY].API.domains.length === 5
        && store[mod.USAGE_STORAGE_KEY].API.domains.includes('github.com')
        && store[mod.USAGE_STORAGE_KEY].API.domains.includes('site4.test')
        && !store[mod.USAGE_STORAGE_KEY].API.domains.includes('site5.test'),
        JSON.stringify(store[mod.USAGE_STORAGE_KEY].API.domains));

    const preferred = await mod.getDomainPreferredTerms('GITHUB.com');
    check('getDomainPreferredTerms normalizes host and returns source -> hits map',
        preferred instanceof Map && preferred.get('API') === 8 && preferred.get('Cache') === 1,
        preferred && JSON.stringify(Array.from(preferred.entries())));
    check('getDomainPreferredTerms returns null for blank or unknown hosts',
        (await mod.getDomainPreferredTerms('')) === null
        && (await mod.getDomainPreferredTerms('unknown.test')) === null);
}
{
    const { mod, store } = loadCandidatesModule();
    store[mod.USAGE_STORAGE_KEY] = {
        A: { hits: 1, lastUsedAt: 10, createdAt: 10, domains: ['a.test'] }
    };
    let preferred = await mod.getDomainPreferredTerms('a.test');
    const before = !!preferred && preferred.has('A');
    store[mod.USAGE_STORAGE_KEY] = {
        B: { hits: 9, lastUsedAt: 20, createdAt: 20, domains: ['a.test'] }
    };
    mod.invalidateUsageStats();
    preferred = await mod.getDomainPreferredTerms('a.test');
    check('invalidateUsageStats forces reloading updated stats from storage',
        before === true && preferred && !preferred.has('A') && preferred.get('B') === 9,
        preferred && JSON.stringify(Array.from(preferred.entries())));
    check('flushGlossaryUsage returns false when nothing is dirty',
        await mod.flushGlossaryUsage() === false);
}

// ============================================================================
// 3. Domain profiles limits & active-term filtering
// ============================================================================
console.log('3. Domain profiles limits & active-term filtering:');
{
    const { mod, store } = loadCandidatesModule();
    store[mod.USAGE_STORAGE_KEY] = {
        TermA: { hits: 10, lastUsedAt: 100, createdAt: 100, domains: ['one.test'] },
        TermB: { hits: 1, lastUsedAt: 50, createdAt: 50, domains: ['one.test'] },
        TermC: { hits: 3, lastUsedAt: 70, createdAt: 70, domains: ['two.test'] },
        Orphan: { hits: 99, lastUsedAt: 200, createdAt: 200, domains: ['three.test'] }
    };
    const entries = [['TermA', ''], ['TermB', ''], ['TermC', '']];
    const profiles = await mod.getDomainProfiles(entries, { maxDomains: 1, maxTermsPerDomain: 1 });
    check('getDomainProfiles excludes terms missing from the active glossary and honors limits',
        profiles.length === 1 && profiles[0].domain === 'one.test'
        && profiles[0].termCount === 2 && profiles[0].totalHits === 11
        && profiles[0].topTerms.length === 1 && profiles[0].topTerms[0] === 'TermA',
        JSON.stringify(profiles));
    const all = await mod.getDomainProfiles(entries);
    check('getDomainProfiles drops domains whose only terms are no longer in the glossary',
        all.length === 2 && !all.some(p => p.domain === 'three.test'),
        JSON.stringify(all.map(p => p.domain)));
}

// ============================================================================
// 4. Stale glossary term detection & pruning
// ============================================================================
console.log('4. Stale glossary term detection & pruning:');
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
{
    const { mod, store } = loadCandidatesModule();
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    store[mod.USAGE_STORAGE_KEY] = {
        Used10: { hits: 1, lastUsedAt: now - 10 * dayMs, createdAt: now - 100 * dayMs, domains: [] },
        Used40: { hits: 1, lastUsedAt: now - 40 * dayMs, createdAt: now - 100 * dayMs, domains: [] },
        Used80: { hits: 3, lastUsedAt: now - 80 * dayMs, createdAt: now - 100 * dayMs, domains: [] }
    };
    const untracked = await mod.listStaleGlossaryTerms([['Untracked', '未登録']], { staleDays: 60, now });
    check('listStaleGlossaryTerms gives untracked terms a grace period', untracked.length === 0);
    const entries = [['Used10', '10'], ['Used40', '40'], ['Used80', '80']];
    const defaultStale = await mod.listStaleGlossaryTerms(entries, { now });
    check('default threshold (60 days) flags only terms unused for 60+ days',
        defaultStale.length === 1 && defaultStale[0].source === 'Used80', JSON.stringify(defaultStale));
    const stale30 = await mod.listStaleGlossaryTerms(entries, { staleDays: 30, now });
    check('custom staleDays threshold flags 30+ day unused terms sorted by age',
        stale30.length === 2 && stale30[0].source === 'Used80' && stale30[1].source === 'Used40'
        && stale30[0].unusedDays >= 79 && stale30[1].unusedDays >= 39,
        JSON.stringify(stale30));
    const limited = await mod.listStaleGlossaryTerms(entries, { staleDays: 30, now, limit: 1 });
    check('listStaleGlossaryTerms honors the limit',
        limited.length === 1 && limited[0].source === 'Used80', JSON.stringify(limited));
}

// ============================================================================
// 5. Background & Options wiring
// ============================================================================
console.log('5. Background & Options wiring:');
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
// 6. Domain-preferred term prioritization when hitting 40-term glossary cap
// ============================================================================
console.log('6. Domain-preferred term prioritization over 40-term cap:');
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
    const lines = block.split('\n').filter(l => l.startsWith('- '));
    check('domain-preferred terms past position 40 are prioritized into the 40-term prompt block',
        block.includes('"Term44" => "用語44"')
        && block.includes('"Term45" => "用語45"')
        && lines.length === 40);
    check('domain-preferred terms are ordered by hits, remaining terms by first-seen order',
        lines[0].startsWith('- "Term44"') && lines[1].startsWith('- "Term45"')
        && lines[2].startsWith('- "Term1"') && lines[39].startsWith('- "Term38"')
        && !block.includes('"Term39"'),
        lines.slice(0, 3).join(' | ') + ' ... ' + lines[lines.length - 1]);

    await new Promise(resolve => setTimeout(resolve, 0));
    await ctx.LctBgCandidates.flushGlossaryUsage();
    const recordedStats = store.glossaryUsageStats;
    check('buildGlossaryBlock records matched term hits with the page host',
        recordedStats && recordedStats.Term44 && recordedStats.Term44.hits === 11
        && recordedStats.Term44.domains.includes('github.com')
        && recordedStats.Term45 && recordedStats.Term45.hits === 8
        && recordedStats.Term1 && recordedStats.Term1.hits === 1
        && recordedStats.Term1.domains.includes('github.com'),
        recordedStats && JSON.stringify({
            Term44: recordedStats.Term44,
            Term45: recordedStats.Term45,
            Term1: recordedStats.Term1
        }));
}
{
    const store = {};
    const entries = [['Term1', '用語1'], ['Term2', '用語2'], ['Term3', '用語3']];
    store.glossary = entries;
    store.glossaryMeta = { name: 'test', target: 'ja', loadedAt: Date.now() };
    store.glossaryUsageStats = {
        Term3: { hits: 5, lastUsedAt: Date.now(), createdAt: Date.now(), domains: ['github.com'] }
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

    const block = await ctx.LctBgGlossary.buildGlossaryBlock({ useGlossary: true }, 'Term1 Term2 Term3', 'ja', { host: 'github.com' });
    const lines = block.split('\n').filter(l => l.startsWith('- '));
    check('terms keep first-seen order when the match count is within the 40-term cap',
        lines.length === 3
        && lines[0].startsWith('- "Term1"') && lines[1].startsWith('- "Term2"') && lines[2].startsWith('- "Term3"'),
        lines.join(' | '));
}

// ============================================================================
// 7. Glossary block records usage stats without a host
// ============================================================================
console.log('7. Glossary block records usage stats without a host:');
{
    const store = {
        glossary: [['API', 'API（エーピーアイ）']],
        glossaryMeta: { name: 'test.tsv', target: 'ja' }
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

    const block = await ctx.LctBgGlossary.buildGlossaryBlock({ useGlossary: true }, 'Use the API.', 'ja');
    await new Promise(resolve => setTimeout(resolve, 0));
    await ctx.LctBgCandidates.flushGlossaryUsage();
    const stats = store.glossaryUsageStats;
    check('buildGlossaryBlock without a host records the hit with no domain info',
        block.includes('"API"') && stats && stats.API && stats.API.hits === 1
        && Array.isArray(stats.API.domains) && stats.API.domains.length === 0,
        JSON.stringify(stats));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
