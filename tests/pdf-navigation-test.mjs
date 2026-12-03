// Tests for pdf/navigation.js: page jump parsing, outline resolution, active node
// lookup, thumbnail sizing, and redirectUrl query extraction.
// Run: node tests/pdf-navigation-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const navPath = path.join(repo, 'pdf', 'navigation.js');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('PASS', name); }
    else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

const ctx = vm.createContext({ window: {}, console, URL, URLSearchParams });
vm.runInContext(fs.readFileSync(navPath, 'utf8'), ctx);
const N = ctx.window.LctPdfNavigation;

check('module exposed',
    !!N
    && typeof N.parsePageJump === 'function'
    && typeof N.resolveOutline === 'function'
    && typeof N.flattenOutline === 'function'
    && typeof N.findActiveOutlineIndex === 'function'
    && typeof N.computeThumbnailSize === 'function'
    && typeof N.extractRedirectUrl === 'function');

// --- parsePageJump ----------------------------------------------------------
check('parsePageJump string "3"', N.parsePageJump('3', 10) === 3);
check('parsePageJump number 3', N.parsePageJump(3, 10) === 3);
check('parsePageJump padded "  3  "', N.parsePageJump('  3  ', 10) === 3);
check('parsePageJump full-width digits "１２"', N.parsePageJump('１２', 20) === 12);
check('parsePageJump clamps 0 to 1', N.parsePageJump(0, 10) === 1);
check('parsePageJump clamps "-5" to 1', N.parsePageJump('-5', 10) === 1);
check('parsePageJump clamps 999 to totalPages', N.parsePageJump('999', 10) === 10);
check('parsePageJump rejects empty string', N.parsePageJump('', 10) === null);
check('parsePageJump rejects "abc"', N.parsePageJump('abc', 10) === null);
check('parsePageJump rejects "1.5"', N.parsePageJump('1.5', 10) === null);
check('parsePageJump rejects null', N.parsePageJump(null, 10) === null);
check('parsePageJump rejects totalPages <= 0', N.parsePageJump('1', 0) === null);

// --- resolveOutline ---------------------------------------------------------
{
    check('resolveOutline null returns []',
        Array.isArray(await N.resolveOutline(null, {}, 10)) && (await N.resolveOutline(null, {}, 10)).length === 0);
    check('resolveOutline empty array returns []',
        (await N.resolveOutline([], {}, 10)).length === 0);

    const refA = { num: 10, gen: 0 };
    const refB = { num: 20, gen: 0 };
    const resolver = {
        getDestination: async (name) => {
            if (name === 'chap1') return [refA, { name: 'XYZ' }, 0, 700, null];
            if (name === 'broken') throw new Error('dest failed');
            if (name === 'oob') return [99, { name: 'Fit' }];
            return null;
        },
        getPageIndex: async (ref) => {
            if (ref === refA) return 0; // page 1
            if (ref === refB) return 4; // page 5
            throw new Error('bad ref');
        }
    };

    const raw = [
        {
            title: 'Chapter 1',
            dest: 'chap1',
            items: [
                { title: 'Section 1.1', dest: [2, { name: 'Fit' }], items: [] },
                { title: 'Section 1.2', dest: [refB], items: [] }
            ]
        },
        { title: 'Broken Dest', dest: 'broken', items: [] },
        { title: 'Out of Range', dest: 'oob', items: [] },
        { title: 'Null Dest', dest: null, url: 'https://example.com/ref', items: [] },
        { title: 'Unsafe Link', dest: null, url: 'javascript:alert(1)', items: [] }
    ];

    const resolved = await N.resolveOutline(raw, resolver, 10);
    check('resolveOutline resolves string dest via getDestination + getPageIndex',
        resolved[0].title === 'Chapter 1' && resolved[0].pageNumber === 1 && resolved[0].depth === 0,
        resolved[0]);
    check('resolveOutline resolves integer explicit dest',
        resolved[0].items[0].pageNumber === 3 && resolved[0].items[0].depth === 1,
        resolved[0].items[0]);
    check('resolveOutline resolves ref explicit dest',
        resolved[0].items[1].pageNumber === 5 && resolved[0].items[1].depth === 1,
        resolved[0].items[1]);
    check('resolveOutline handles resolver error gracefully',
        resolved[1].pageNumber === null,
        resolved[1]);
    check('resolveOutline marks out-of-range pageNumber as null',
        resolved[2].pageNumber === null,
        resolved[2]);
    check('resolveOutline keeps https url',
        resolved[3].pageNumber === null && resolved[3].url === 'https://example.com/ref',
        resolved[3]);
    check('resolveOutline strips non-http(s) url',
        resolved[4].url === null,
        resolved[4]);

    // maxDepth and maxItems caps
    let deep = { title: 'leaf', dest: [0], items: [] };
    for (let i = 0; i < 15; i++) deep = { title: `d${i}`, dest: [0], items: [deep] };
    const cappedDepth = await N.resolveOutline([deep], resolver, 10, { maxDepth: 3 });
    const flatDepth = N.flattenOutline(cappedDepth);
    check('resolveOutline respects maxDepth cap',
        flatDepth.every(n => n.depth <= 3) && flatDepth.length === 4,
        flatDepth.map(n => n.depth));

    const many = Array.from({ length: 20 }, (_, i) => ({ title: `Item ${i}`, dest: [0], items: [] }));
    const cappedItems = await N.resolveOutline(many, resolver, 10, { maxItems: 5 });
    check('resolveOutline respects maxItems cap',
        N.flattenOutline(cappedItems).length === 5,
        N.flattenOutline(cappedItems).length);

    // flattenOutline & findActiveOutlineIndex
    const flat = N.flattenOutline(resolved);
    check('flattenOutline returns depth-first order',
        flat.map(n => n.title).join('|') === 'Chapter 1|Section 1.1|Section 1.2|Broken Dest|Out of Range|Null Dest|Unsafe Link',
        flat.map(n => n.title));
    check('findActiveOutlineIndex page 1 matches Chapter 1 (index 0)',
        N.findActiveOutlineIndex(flat, 1) === 0,
        N.findActiveOutlineIndex(flat, 1));
    check('findActiveOutlineIndex page 3 matches Section 1.1 (index 1)',
        N.findActiveOutlineIndex(flat, 3) === 1,
        N.findActiveOutlineIndex(flat, 3));
    check('findActiveOutlineIndex page 6 matches Section 1.2 (index 2)',
        N.findActiveOutlineIndex(flat, 6) === 2,
        N.findActiveOutlineIndex(flat, 6));
    check('findActiveOutlineIndex returns -1 when no node <= currentPage',
        N.findActiveOutlineIndex([{ pageNumber: 4 }, { pageNumber: null }], 2) === -1);
}

// --- computeThumbnailSize ---------------------------------------------------
{
    const a4 = N.computeThumbnailSize(595, 842, 140);
    check('computeThumbnailSize preserves aspect ratio',
        a4.width === 140 && Math.abs(a4.height - Math.round(140 * (842 / 595))) <= 1,
        a4);
    const wide = N.computeThumbnailSize(1000, 500, 140);
    check('computeThumbnailSize caps width <= maxWidth',
        wide.width === 140 && wide.height === 70,
        wide);
    const tiny = N.computeThumbnailSize(1000, 1, 140);
    check('computeThumbnailSize enforces min 1px height',
        tiny.width === 140 && tiny.height >= 1,
        tiny);
    const fallback = N.computeThumbnailSize(0, -10, 140);
    check('computeThumbnailSize falls back on invalid dimensions',
        fallback.width === 140 && fallback.height === Math.round(140 * 1.414),
        fallback);
}

// --- extractRedirectUrl -----------------------------------------------------
check('extractRedirectUrl keeps query params after & in raw redirectUrl',
    N.extractRedirectUrl('?redirectUrl=https://example.com/a.pdf?x=1&y=2') === 'https://example.com/a.pdf?x=1&y=2');
check('extractRedirectUrl works when preceded by another param',
    N.extractRedirectUrl('?foo=1&redirectUrl=https://example.com/a.pdf?x=1&y=2') === 'https://example.com/a.pdf?x=1&y=2');
check('extractRedirectUrl decodes percent-encoded URL',
    N.extractRedirectUrl('?redirectUrl=https%3A%2F%2Fexample.com%2Fa.pdf%3Fx%3D1%26y%3D2') === 'https://example.com/a.pdf?x=1&y=2');
check('extractRedirectUrl rejects javascript:',
    N.extractRedirectUrl('?redirectUrl=javascript:alert(1)') === null);
check('extractRedirectUrl rejects file://',
    N.extractRedirectUrl('?redirectUrl=file:///etc/passwd') === null);
check('extractRedirectUrl rejects chrome-extension://',
    N.extractRedirectUrl('?redirectUrl=chrome-extension://abc/pdf/viewer.html') === null);
check('extractRedirectUrl returns null on empty search',
    N.extractRedirectUrl('') === null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
