// Unit tests for the background glossary layer (background/glossary.js): lazy
// loading, target-language gating, Aho-Corasick matching with word boundaries,
// the prompt block, the exact-match index, and the cache signature.
// Run: node tests/background-glossary-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'background', 'glossary.js'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + JSON.stringify(detail));
    }
}

const storage = {};
const hashCalls = [];
const context = vm.createContext({
    console,
    LctBgCore: {
        browserAPI: {
            storage: {
                local: {
                    async get(keys) {
                        const out = {};
                        for (const key of Array.isArray(keys) ? keys : [keys]) {
                            if (key in storage) out[key] = storage[key];
                        }
                        return out;
                    },
                    async set(obj) {
                        for (const [k, v] of Object.entries(obj)) storage[k] = v;
                    },
                    async remove(keys) {
                        for (const k of Array.isArray(keys) ? keys : [keys]) delete storage[k];
                    }
                }
            }
        },
        hashString: value => {
            hashCalls.push(value);
            return 'h' + String(value).length;
        }
    }
});
vm.runInContext(source, context);
const glossary = context.LctBgGlossary;

check('glossary module is exported', !!glossary && typeof glossary.buildGlossaryBlock === 'function');
check('storage key is exposed for the options page', glossary.GLOSSARY_KEY === 'glossary');

function reset(entries, meta) {
    if (entries === undefined) delete storage.glossary;
    else storage.glossary = entries;
    if (meta === undefined) delete storage.glossaryMeta;
    else storage.glossaryMeta = meta;
    glossary.invalidateGlossary();
}

const HEADER = '[Glossary] Use these exact translations for the listed terms. '
    + 'Keep them consistent and do not alter them:';

// ---------------------------------------------------------------------------
// buildGlossaryBlock
// ---------------------------------------------------------------------------

{
    reset([]);
    check('an empty glossary produces no block', await glossary.buildGlossaryBlock({}, 'API', 'ja') === '');
}

{
    reset([['API', '']]);
    const block = await glossary.buildGlossaryBlock({}, 'API', 'ja');
    check('a match produces the glossary header and line',
        block === `${HEADER}\n- "API" => "API"`, block);
}

{
    reset([['API', 'API（エーピーアイ）']]);
    const block = await glossary.buildGlossaryBlock({}, 'Use the API.', 'ja');
    check('the target term is used when present',
        block.includes('- "API" => "API（エーピーアイ）"'), block);
}

{
    reset([['API', '']]);
    check('no hit produces no block', await glossary.buildGlossaryBlock({}, 'no terms here', 'ja') === '');
    check('useGlossary=false disables the block',
        await glossary.buildGlossaryBlock({ useGlossary: false }, 'API', 'ja') === '');
}

{
    reset([['Container', 'コンテナ']]);
    check('a match inside a larger word is rejected',
        await glossary.buildGlossaryBlock({}, 'Containers', 'ja') === '');
    check('a standalone word matches',
        (await glossary.buildGlossaryBlock({}, 'Container', 'ja')).includes('"Container"'));
    check('a word followed by punctuation matches',
        (await glossary.buildGlossaryBlock({}, 'A Container.', 'ja')).includes('"Container"'));
}

{
    reset([['API', '']]);
    check('matching is case-sensitive',
        await glossary.buildGlossaryBlock({}, 'api', 'ja') === '');
}

{
    reset([['東京', 'Tokyo']]);
    const block = await glossary.buildGlossaryBlock({}, '東京', 'en');
    check('a CJK term matches when it stands alone', block.includes('"東京" => "Tokyo"'), block);
}

{
    reset([['API', '']]);
    const block = await glossary.buildGlossaryBlock({}, 'API and API again', 'ja');
    check('a repeated term is listed once', block.split('\n').length === 2, block);
}

{
    reset([['API', ''], ['HTTP', '']]);
    const block = await glossary.buildGlossaryBlock({}, 'HTTP over API', 'ja');
    check('terms are listed in first-seen order',
        block.indexOf('"HTTP"') < block.indexOf('"API"'), block);
}

{
    reset([['API', '']], { name: 'terms.tsv', target: 'ja' });
    check('a target-language glossary is skipped for other targets',
        await glossary.buildGlossaryBlock({}, 'API', 'es') === '');
    check('a target-language glossary applies to regional variants',
        (await glossary.buildGlossaryBlock({}, 'API', 'ja-JP')).includes('"API"'));
}

{
    const entries = Array.from({ length: 45 }, (_, i) => ['term' + i, '']);
    reset(entries);
    const text = entries.map(entry => entry[0]).join(' ');
    const block = await glossary.buildGlossaryBlock({}, text, 'ja');
    check('the block is capped at 40 terms', block.split('\n').length === HEADER.split('\n').length + 40,
        block.split('\n').length);
}

// ---------------------------------------------------------------------------
// getGlossaryExactIndex
// ---------------------------------------------------------------------------

{
    reset([['API', ''], ['HTTP', 'エイチティーティー']]);
    const index = await glossary.getGlossaryExactIndex({ useGlossary: true }, 'ja');
    check('an empty target maps the term to itself', index.get('API') === 'API', index.get('API'));
    check('an explicit target is kept', index.get('HTTP') === 'エイチティーティー', index.get('HTTP'));
    check('useGlossary=false disables the index',
        await glossary.getGlossaryExactIndex({ useGlossary: false }, 'ja') === null);
}

{
    reset([['API', '']], { target: 'ja' });
    check('the index is null for a non-matching target',
        await glossary.getGlossaryExactIndex({}, 'es') === null);
}

{
    reset([]);
    check('the index is null for an empty glossary',
        await glossary.getGlossaryExactIndex({}, 'ja') === null);
}

// ---------------------------------------------------------------------------
// getGlossarySignature
// ---------------------------------------------------------------------------

{
    const entries = [['API', '']];
    reset(entries);
    const expected = 'h' + JSON.stringify(entries).length;
    const first = await glossary.getGlossarySignature({}, 'ja');
    check('the signature hashes the entries', first === expected, first);
    check('the signature is cached', await glossary.getGlossarySignature({}, 'ja') === first);
    check('hashString is only called once per glossary', hashCalls.length === 1, hashCalls);
}

{
    reset([['API', '']]);
    check('useGlossary=false produces an empty signature',
        await glossary.getGlossarySignature({ useGlossary: false }, 'ja') === '');
}

{
    reset([['API', '']], { target: 'ja' });
    check('an inapplicable target produces an empty signature',
        await glossary.getGlossarySignature({}, 'es') === '');
    check('a target-language glossary signs only for that target',
        (await glossary.getGlossarySignature({}, 'ja')) !== '');
}

{
    reset([]);
    check('an empty glossary produces an empty signature',
        await glossary.getGlossarySignature({}, 'ja') === '');
}

{
    reset([['API', '']]);
    const before = await glossary.getGlossarySignature({}, 'ja');
    reset([['API', ''], ['HTTP', '']]);
    const after = await glossary.getGlossarySignature({}, 'ja');
    check('replacing the glossary changes the signature', before !== after, { before, after });
}

// ---------------------------------------------------------------------------
// Shared mutation helpers (loadGlossaryMeta / buildGlossaryMeta /
// saveGlossary / cloneGlossaryEntries / upsertGlossaryTerms), used by every
// glossary mutation message handler in background/messages.js.
// ---------------------------------------------------------------------------

{
    reset([['API', 'API']], { name: 'my.tsv', target: 'ja', loadedAt: 111 });
    const meta = await glossary.loadGlossaryMeta();
    check('loadGlossaryMeta returns the stored meta', meta && meta.name === 'my.tsv' && meta.target === 'ja', meta);

    reset([['API', 'API']]);
    check('loadGlossaryMeta is null when nothing is stored', await glossary.loadGlossaryMeta() === null);

    const kept = glossary.buildGlossaryMeta({ name: 'my.tsv', target: 'ja', loadedAt: 111 }, 'quick-fix');
    check('buildGlossaryMeta preserves name/target and refreshes loadedAt',
        kept.name === 'my.tsv' && kept.target === 'ja' && kept.loadedAt > 111, kept);
    const fallback = glossary.buildGlossaryMeta({ name: '', target: 42 }, 'quick-fix');
    check('buildGlossaryMeta falls back for empty name and non-string target',
        fallback.name === 'quick-fix' && fallback.target === '' && typeof fallback.loadedAt === 'number', fallback);
    const noExisting = glossary.buildGlossaryMeta(null);
    check('buildGlossaryMeta defaults name to empty without existing meta',
        noExisting.name === '' && noExisting.target === '', noExisting);
}

{
    reset([['API', 'API']]);
    await glossary.getGlossarySignature({}, 'ja'); // populate the in-memory cache
    await glossary.saveGlossary([['GPU', 'GPU']], { name: 'new.tsv', target: 'ja', loadedAt: 222 });
    check('saveGlossary writes entries and meta to storage',
        storage.glossary && storage.glossary[0][0] === 'GPU'
        && storage.glossaryMeta && storage.glossaryMeta.name === 'new.tsv', storage);
    const reloaded = await glossary.loadGlossary();
    check('saveGlossary invalidates so the next load sees the new entries',
        reloaded.length === 1 && reloaded[0][0] === 'GPU', reloaded);
}

{
    const original = [['API', 'API'], ['GPU', 'GPU']];
    const copy = glossary.cloneGlossaryEntries(original);
    copy[0][0] = 'mutated';
    check('cloneGlossaryEntries deep-copies the pairs',
        original[0][0] === 'API' && copy[0][0] === 'mutated' && copy !== original, { original, copy });
    check('cloneGlossaryEntries yields [] for non-array input',
        JSON.stringify(glossary.cloneGlossaryEntries(null)) === '[]'
        && JSON.stringify(glossary.cloneGlossaryEntries('x')) === '[]');
}

{
    const entries = [['API', 'API'], ['GPU', 'GPU']];
    const counts = glossary.upsertGlossaryTerms(entries, [['GPU', 'ジーピーユー'], ['CPU', 'CPU'], ['CPU', '改']]);
    check('upsertGlossaryTerms adds, updates, and counts repeats as updates',
        counts.added === 1 && counts.updated === 2
        && entries.length === 3 && entries[0][0] === 'API'
        && entries[1][0] === 'GPU' && entries[1][1] === 'ジーピーユー'
        && entries[2][0] === 'CPU' && entries[2][1] === '改',
        { counts, entries });
    const empty = glossary.upsertGlossaryTerms(entries, null);
    check('upsertGlossaryTerms tolerates a missing term list', empty.added === 0 && empty.updated === 0, empty);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
