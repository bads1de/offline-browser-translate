// Unit tests for translator/file-formats.js (LctFileFormats).
// Browser-free: loads compose/split.js and translator/file-formats.js in node:vm.
// Run: node tests/file-formats-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0;
let fail = 0;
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

const ctx = {
    window: null,
    console,
    Math,
    Number,
    String,
    Array,
    Set,
    Map,
    Object,
    RegExp
};
ctx.window = ctx;
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(read('compose/split.js'), ctx, { filename: 'compose/split.js' });
vm.runInContext(read('translator/file-formats.js'), ctx, { filename: 'translator/file-formats.js' });
const F = ctx.LctFileFormats;

console.log('1. API & detectFormat:');
check('LctFileFormats exposes expected functions',
    !!F
    && typeof F.detectFormat === 'function'
    && typeof F.parseRange === 'function'
    && typeof F.parseSrt === 'function'
    && typeof F.buildSrt === 'function'
    && typeof F.parseVtt === 'function'
    && typeof F.buildVtt === 'function'
    && typeof F.parseMarkdown === 'function'
    && typeof F.buildMarkdown === 'function'
    && typeof F.parseTxt === 'function'
    && typeof F.buildTxt === 'function'
    && typeof F.buildBilingualHtml === 'function'
    && typeof F.buildOutputFilename === 'function');

check('detectFormat recognizes srt/vtt/md/markdown/txt/pdf case-insensitively',
    F.detectFormat('movie.SRT') === 'srt'
    && F.detectFormat('captions.vtt') === 'vtt'
    && F.detectFormat('README.md') === 'md'
    && F.detectFormat('notes.MARKDOWN') === 'md'
    && F.detectFormat('book.txt') === 'txt'
    && F.detectFormat('paper.PDF') === 'pdf');

check('detectFormat falls back to mimeType and returns null for unsupported',
    F.detectFormat('file', 'application/pdf') === 'pdf'
    && F.detectFormat('file', 'text/vtt') === 'vtt'
    && F.detectFormat('file', 'text/markdown') === 'md'
    && F.detectFormat('file', 'text/plain') === 'txt'
    && F.detectFormat('image.png', 'image/png') === null
    && F.detectFormat('archive.zip', 'application/zip') === null);

console.log('2. parseRange:');
{
    const empty = F.parseRange('', 10);
    check('empty range returns ok with null set', empty.ok === true && empty.set === null, empty);
    check('null/whitespace range returns ok with null set',
        F.parseRange(null, 10).set === null && F.parseRange('   ', 10).set === null);

    const single = F.parseRange('1-3', 10);
    check('parses simple range 1-3',
        single.ok && [...single.set].sort((a, b) => a - b).join(',') === '1,2,3', single);

    const multi = F.parseRange('1-2, 5, 7-8', 10);
    check('parses comma-separated multi range',
        multi.ok && [...multi.set].sort((a, b) => a - b).join(',') === '1,2,5,7,8', multi);

    const fullwidth = F.parseRange('１−３、５', 10);
    check('parses full-width digits, dash, and comma',
        fullwidth.ok && [...fullwidth.set].sort((a, b) => a - b).join(',') === '1,2,3,5', fullwidth);

    const clamped = F.parseRange('8-999', 10);
    check('clamps upper bound to maxCount when valid start',
        clamped.ok && [...clamped.set].sort((a, b) => a - b).join(',') === '8,9,10', clamped);

    check('rejects reversed range 5-3', F.parseRange('5-3', 10).ok === false);
    check('rejects non-numeric range abc', F.parseRange('abc', 10).ok === false);
    check('rejects zero and negative values',
        F.parseRange('0', 10).ok === false && F.parseRange('-5', 10).ok === false);
}

console.log('3. SRT parse & build:');
{
    const srtInput = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,000 X1:0\r\n{\\an8}Hello\r\nWorld\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nSecond cue\r\n';
    const doc = F.parseSrt(srtInput);
    check('parseSrt extracts 2 segments with 1-indexed unitIndex',
        doc.segments.length === 2
        && doc.segments[0].unitIndex === 1
        && doc.segments[1].unitIndex === 2, doc.segments);
    check('parseSrt preserves ASS tag outside translatable text',
        doc.segments[0].text === 'Hello\nWorld', doc.segments[0]);

    const out = F.buildSrt(doc, {
        [doc.segments[0].id]: 'こんにちは\n世界',
        [doc.segments[1].id]: '2番目'
    }, { bilingual: false });
    check('buildSrt preserves BOM, CRLF, number, timecode suffix, and ASS tag',
        out.startsWith('\uFEFF1\r\n00:00:01,000 --> 00:00:03,000 X1:0\r\n{\\an8}こんにちは\r\n世界\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\n2番目'),
        JSON.stringify(out));

    const partial = F.buildSrt(doc, { [doc.segments[0].id]: 'こんにちは\n世界' }, { bilingual: false });
    check('buildSrt falls back to original text for untranslated cues',
        partial.includes('Second cue'), partial);

    const bi = F.buildSrt(doc, {
        [doc.segments[0].id]: 'こんにちは\n世界',
        [doc.segments[1].id]: 'Second cue'
    }, { bilingual: true });
    check('buildSrt bilingual outputs orig then trans and skips duplicate when identical',
        bi.includes('{\\an8}Hello\r\nWorld\r\nこんにちは\r\n世界')
        && !bi.includes('Second cue\r\nSecond cue'),
        JSON.stringify(bi));
}

console.log('4. VTT parse & build:');
{
    const vttInput = [
        'WEBVTT',
        '',
        'NOTE This is a comment',
        'that spans two lines',
        '',
        'STYLE',
        '::cue { color: white; }',
        '',
        'intro-1',
        '00:00:01.000 --> 00:00:03.000 align:middle position:50%',
        'Welcome everyone.',
        '',
        '00:00:04.000 --> 00:00:06.000',
        'Let us begin.'
    ].join('\n');
    const doc = F.parseVtt(vttInput);
    check('parseVtt ignores WEBVTT header, NOTE, and STYLE blocks',
        doc.segments.length === 2
        && doc.segments[0].text === 'Welcome everyone.'
        && doc.segments[1].text === 'Let us begin.',
        doc.segments);

    const out = F.buildVtt(doc, {
        [doc.segments[0].id]: 'みなさんようこそ。',
        [doc.segments[1].id]: '始めましょう。'
    }, { bilingual: true });
    check('buildVtt preserves header, NOTE, STYLE, cue id, and settings in bilingual mode',
        out.startsWith('WEBVTT\n\nNOTE This is a comment\nthat spans two lines\n\nSTYLE\n::cue { color: white; }\n\nintro-1\n00:00:01.000 --> 00:00:03.000 align:middle position:50%\nWelcome everyone.\nみなさんようこそ。')
        && out.includes('00:00:04.000 --> 00:00:06.000\nLet us begin.\n始めましょう。'),
        JSON.stringify(out));
}

console.log('5. Markdown parse & build:');
{
    const mdInput = [
        '---',
        'title: Sample',
        '---',
        '',
        '# Heading One',
        '',
        '<!-- hidden comment -->',
        '',
        '> Quoted line',
        '',
        '- [ ] Task item',
        '1. Ordered item',
        '',
        '```js',
        'const code = "do not translate";',
        '```',
        '',
        'https://example.com/path',
        '`inlineOnly()`',
        '[ref]: https://example.com',
        '---',
        '',
        'Regular paragraph text.'
    ].join('\n');
    const doc = F.parseMarkdown(mdInput, 500);
    const texts = doc.segments.map(s => s.text);
    check('parseMarkdown extracts headings, quotes, list items, and paragraphs while skipping non-translatables',
        texts.includes('Heading One')
        && texts.includes('Quoted line')
        && texts.includes('Task item')
        && texts.includes('Ordered item')
        && texts.includes('Regular paragraph text.')
        && !texts.some(t => t.includes('title: Sample'))
        && !texts.some(t => t.includes('hidden comment'))
        && !texts.some(t => t.includes('const code'))
        && !texts.some(t => t.includes('https://example.com'))
        && !texts.some(t => t.includes('inlineOnly')),
        texts);

    const transMap = {};
    for (const seg of doc.segments) transMap[seg.id] = '訳:' + seg.text;
    const out = F.buildMarkdown(doc, transMap, { bilingual: false });
    check('buildMarkdown restores frontmatter, code fence, comments, and line prefixes',
        out.startsWith('---\ntitle: Sample\n---')
        && out.includes('# 訳:Heading One')
        && out.includes('<!-- hidden comment -->')
        && out.includes('> 訳:Quoted line')
        && out.includes('- [ ] 訳:Task item')
        && out.includes('1. 訳:Ordered item')
        && out.includes('```js\nconst code = "do not translate";\n```')
        && out.includes('https://example.com/path')
        && out.includes('`inlineOnly()`')
        && out.includes('[ref]: https://example.com')
        && out.includes('訳:Regular paragraph text.'),
        out);

    const bi = F.buildMarkdown(doc, transMap, { bilingual: true });
    check('buildMarkdown bilingual keeps original and translated lines with prefix',
        bi.includes('# Heading One\n# 訳:Heading One')
        && bi.includes('> Quoted line\n> 訳:Quoted line')
        && bi.includes('Regular paragraph text.\n訳:Regular paragraph text.'),
        bi);

    // Markdown table separator line must remain untranslated
    const tableMd = [
        '| Col A | Col B |',
        '| --- | :---: |',
        '| Val 1 | Val 2 |'
    ].join('\n');
    const tableDoc = F.parseMarkdown(tableMd, 500);
    const tableTexts = tableDoc.segments.map(s => s.text);
    check('parseMarkdown excludes table separator row from translation',
        !tableTexts.some(t => t.includes('---')), tableTexts);
    const tableTrans = {};
    for (const s of tableDoc.segments) tableTrans[s.id] = 'T:' + s.text;
    const tableOut = F.buildMarkdown(tableDoc, tableTrans, { bilingual: false });
    check('buildMarkdown preserves table separator row verbatim',
        tableOut.includes('| --- | :---: |'), tableOut);

    // Long paragraph splitting via LctComposeSplit
    const longMd = 'Word '.repeat(30) + '\n\nNext short paragraph.';
    const longDoc = F.parseMarkdown(longMd, 50);
    const firstUnitSegs = longDoc.segments.filter(s => s.unitIndex === 1);
    check('parseMarkdown splits long paragraphs using maxChars',
        firstUnitSegs.length >= 3, firstUnitSegs.map(s => s.text.length));
    const longTrans = {};
    for (const s of longDoc.segments) longTrans[s.id] = s.text;
    check('buildMarkdown round-trips split paragraph intact',
        F.buildMarkdown(longDoc, longTrans, { bilingual: false }).replace(/\s+$/u, '') === longMd.replace(/\s+$/u, ''));
}

console.log('6. TXT parse & build:');
{
    const txtInput = 'First paragraph.\r\n\r\n\r\nSecond paragraph that is a little bit longer for splitting tests.';
    const doc = F.parseTxt(txtInput, 40);
    check('parseTxt splits paragraphs and long blocks cleanly',
        doc.segments.length >= 3
        && doc.segments[0].unitIndex === 1
        && doc.segments[1].unitIndex === 2, doc.segments);
    const trans = {};
    for (const s of doc.segments) trans[s.id] = 'T:' + s.text;
    const out = F.buildTxt(doc, trans, { bilingual: false });
    check('buildTxt preserves CRLF and multiple blank lines',
        out.includes('\r\n\r\n\r\n') && out.startsWith('T:First paragraph.'), JSON.stringify(out));
    const bi = F.buildTxt(doc, trans, { bilingual: true });
    check('buildTxt bilingual places original above translation',
        bi.includes('First paragraph.\r\nT:First paragraph.'), JSON.stringify(bi));
}

console.log('7. buildBilingualHtml & buildOutputFilename:');
{
    const html = F.buildBilingualHtml({
        title: 'Test <Title> & "Quote"',
        segments: [
            { id: '1', unitIndex: 1, label: 'p1', text: '<script>alert("xss")</script>' },
            { id: '2', unitIndex: 2, label: 'p2', text: 'Safe text' }
        ],
        translations: {
            '1': '<b>escaped</b> & safe',
            '2': '安全なテキスト'
        },
        sourceLang: 'en',
        targetLang: 'ja',
        bilingual: true
    });
    check('buildBilingualHtml escapes HTML in title, original, and translation',
        !html.includes('<script>')
        && html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
        && html.includes('&lt;b&gt;escaped&lt;/b&gt; &amp; safe')
        && html.includes('Test &lt;Title&gt; &amp; &quot;Quote&quot;')
        && html.includes('安全なテキスト'),
        html);

    const monoHtml = F.buildBilingualHtml({
        title: 'Mono',
        segments: [{ id: '1', unitIndex: 1, label: 'p1', text: 'ORIGINAL_ONLY' }],
        translations: { '1': '訳文のみ' },
        bilingual: false
    });
    check('buildBilingualHtml bilingual=false omits original text block',
        monoHtml.includes('訳文のみ') && !monoHtml.includes('ORIGINAL_ONLY'), monoHtml);

    check('buildOutputFilename formats standard and bilingual names',
        F.buildOutputFilename('movie.srt', 'ja', 'srt', { bilingual: false }) === 'movie-ja.srt'
        && F.buildOutputFilename('movie.srt', 'ja', 'srt', { bilingual: true }) === 'movie-ja-bilingual.srt'
        && F.buildOutputFilename('book.pdf', 'en', 'html', { bilingual: true }) === 'book-en-bilingual.html'
        && F.buildOutputFilename('', 'auto', '.md', { bilingual: false }) === 'document-translated.md'
        && F.buildOutputFilename('my:bad*name?.txt', 'zh-CN', 'txt', { bilingual: false }) === 'my-bad-name--zh-cn.txt');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
