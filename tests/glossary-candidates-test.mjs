// Regression tests for Adaptive Cache Phase 2: Auto Glossary Candidates.
// Run: node tests/glossary-candidates-test.mjs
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
// 1. Source eligibility filtering (noise rejection)
// ============================================================================
console.log('1. Source eligibility filtering:');
{
    const { mod } = loadCandidatesModule();
    check('accepts short proper nouns and technical terms',
        mod.isEligibleCandidateSource('Pull Request')
        && mod.isEligibleCandidateSource('Local LLM')
        && mod.isEligibleCandidateSource('KV Cache'));
    check('rejects stopwords, numbers, URLs, sentences, and overly long strings',
        !mod.isEligibleCandidateSource('the')
        && !mod.isEligibleCandidateSource('Save')
        && !mod.isEligibleCandidateSource('2026-12-25')
        && !mod.isEligibleCandidateSource('https://example.com')
        && !mod.isEligibleCandidateSource('Hello world!')
        && !mod.isEligibleCandidateSource('A'.repeat(45)));
}

// ============================================================================
// 2. Drift detection & frequency / multi-domain promotion
// ============================================================================
console.log('2. Drift detection and frequency / multi-domain promotion:');
{
    const { mod } = loadCandidatesModule();

    // 1st observation -> stays observing (not pending yet)
    await mod.observeTranslations([
        { source: 'Speculative Decoding', translated: '投機的デコーディング' },
        { source: 'Quantization', translated: '量子化' },
        { source: 'ExistingTerm', translated: '既存用語' }
    ], { targetLang: 'ja', host: 'github.com', existingGlossary: new Set(['ExistingTerm']) });

    let listed = await mod.listPendingCandidates();
    check('first single-domain observation does not flood pending queue',
        listed.total === 0);

    // Drift: same term gets a different translation -> immediately promoted with reason=drift
    await mod.observeTranslations([
        { source: 'Speculative Decoding', translated: '推測デコード' }
    ], { targetLang: 'ja', host: 'github.com' });

    listed = await mod.listPendingCandidates();
    check('translation drift immediately promotes term with variants recorded',
        listed.total === 1
        && listed.items[0].source === 'Speculative Decoding'
        && listed.items[0].reason === 'drift'
        && listed.items[0].variants.length === 2,
        JSON.stringify(listed));

    // Cross-domain 2nd appearance promotes with reason=freq
    await mod.observeTranslations([
        { source: 'Quantization', translated: '量子化' }
    ], { targetLang: 'ja', host: 'huggingface.co' });

    listed = await mod.listPendingCandidates();
    const quant = listed.items.find(i => i.source === 'Quantization');
    check('cross-domain appearance promotes term with reason=freq and domains',
        listed.total === 2 && quant && quant.reason === 'freq'
        && quant.domains.includes('github.com') && quant.domains.includes('huggingface.co'));

    // Already-in-glossary term is never collected
    check('existing glossary term is skipped',
        !listed.items.some(i => i.source === 'ExistingTerm'));

    // Dismissed term is ignored and never re-promoted
    const dis = await mod.dismissCandidates(['Quantization']);
    await mod.observeTranslations([
        { source: 'Quantization', translated: '別の訳' }
    ], { targetLang: 'ja', host: 'arxiv.org' });
    listed = await mod.listPendingCandidates();
    check('dismissed term stays ignored even after new observations',
        dis.dismissed === 1 && !listed.items.some(i => i.source === 'Quantization'));

    // Removing applied candidates clears them from pending list
    const rem = await mod.removeCandidates(['Speculative Decoding']);
    listed = await mod.listPendingCandidates();
    check('removeCandidates clears applied entries',
        rem.removed === 1 && listed.total === 0);
}

// ============================================================================
// 3. Background & Options wiring
// ============================================================================
console.log('3. Background & Options wiring:');
{
    const bgMsg = read('background/messages.js');
    const bgTranslate = read('background/translate.js');
    const optsHtml = read('options/options.html');
    const optsGlossary = read('options/glossary.js');
    const optsI18n = read('options/i18n.js');

    check('background/messages.js handles GLOSSARY_CANDIDATES_LIST, APPLY, and DISMISS',
        bgMsg.includes("case 'GLOSSARY_CANDIDATES_LIST':")
        && bgMsg.includes("case 'GLOSSARY_CANDIDATES_APPLY':")
        && bgMsg.includes("case 'GLOSSARY_CANDIDATES_DISMISS':"));
    check('background/translate.js observes translations when cacheAutoCandidates is enabled',
        bgTranslate.includes('settings.cacheAutoCandidates')
        && bgTranslate.includes('observeTranslations'));
    check('options.html and options/glossary.js wire candidates UI',
        optsHtml.includes('id="cacheAutoCandidates"')
        && optsHtml.includes('id="glossaryCandidatesList"')
        && optsHtml.includes('id="applyGlossaryCandidates"')
        && optsGlossary.includes('function refreshGlossaryCandidates')
        && optsGlossary.includes('function applySelectedGlossaryCandidates'));
    check('options/i18n.js defines candidate strings in both en and ja',
        optsI18n.includes("'glossary.candidatesTitle': '✨ Suggested terms'")
        && optsI18n.includes("'glossary.candidatesTitle': '✨ 自動抽出された用語候補'"));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
