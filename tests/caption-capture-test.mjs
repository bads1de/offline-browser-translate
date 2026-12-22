// Exercises the MAIN-world capture hook that runs inside the background worker's
// executeScript func. Extracts that function body and drives it with fake
// fetch/XHR/player objects, so the hook, wait/resolve and release paths are
// covered without a browser.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBackgroundSources } from './background-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readBackgroundSources();

const start = src.indexOf('const CAPTURE_TIMEOUT_MS');
const end = src.indexOf('async function releaseCaptionCapture');
if (start < 0 || end < 0) {
    console.error('could not locate capture section');
    process.exit(1);
}
const section = src.slice(start, end);

// Pull a MAIN-world func body out of a source section as a standalone source.
function extractBody(text, marker) {
    const at = text.indexOf(marker);
    if (at < 0) throw new Error(marker + ' not found');
    const bodyStart = at + marker.length;
    let depth = 1;
    let i = bodyStart;
    while (i < text.length && depth > 0) {
        const ch = text[i];
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        i++;
    }
    return text.slice(bodyStart, i - 1);
}

function makeEnv(options = {}) {
    const calls = { fetch: 0, setTrack: [], restored: [] };
    let captionTrack = { languageCode: 'en', kind: '', baseUrl: 'https://y/api/timedtext?lang=en', vssId: '.en' };

    const responses = new Map();
    const fakeWindow = {
        fetch: function (input) {
            calls.fetch++;
            const url = typeof input === 'string' ? input : input.url;
            const body = responses.get(url) || '';
            return Promise.resolve({ ok: true, clone: () => ({ text: () => Promise.resolve(body) }) });
        },
        XMLHttpRequest: function () { },
        location: { pathname: options.pathname || '/watch' }
    };
    fakeWindow.XMLHttpRequest.prototype = { open: function () { } };

    const player = {
        setOption(group, name, value) {
            if (group === 'captions' && name === 'track') {
                calls.setTrack.push(value);
                if (value && value.languageCode) captionTrack = value;
            }
        },
        getOption() { return captionTrack; },
        loadModule: async () => { }
    };

    return { fakeWindow, player, calls, responses };
}

const armBody = extractBody(section, 'func: async (wanted) => {')
    .replace(/const W = window;/g, '')
    .replace(/\bW\./g, 'window.');
const makeArm = (body) => new Function('window', 'document', 'setTimeout', 'clearTimeout', 'wanted',
    `return (async () => { ${body} })();`);
// Calls the MAIN-world arm body with a fake page.
const run = (win, doc, wanted) => makeArm(armBody)(win, doc, setTimeout, clearTimeout, wanted);

const prStart = src.indexOf('async function getPlayerCaptionsFromPage');
const prEnd = src.indexOf('const CAPTURE_TIMEOUT_MS');
const responseBody = prStart >= 0 && prEnd > prStart
    ? extractBody(src.slice(prStart, prEnd), 'func: () => {')
    : '';
if (!responseBody) {
    console.error('could not locate player response func');
    process.exit(1);
}
const runPlayerResponse = (win, doc) => new Function('window', 'document', responseBody)(win, doc);

const results = [];
const check = (name, cond, extra) => {
    results.push([name, cond, extra]);
};

// 1. Hook records a body and wait() resolves promptly.
{
    const env = makeEnv();
    const document = { getElementById: () => env.player };
    const armed = await run(env.fakeWindow, document, setTimeout, clearTimeout, { languageCode: 'en' });
    check('arm: reports ok', armed.ok === true, armed);
    check('arm: previous track captured', armed.previous && armed.previous.baseUrl === 'https://y/api/timedtext?lang=en');
    check('arm: fetch patched', env.fakeWindow.fetch !== env.fakeWindow.__orig);

    // Player fetch happens after arming.
    env.responses.set('https://y/api/timedtext?lang=en&fmt=json3', '{"events":[]}');
    await env.fakeWindow.fetch('https://y/api/timedtext?lang=en&fmt=json3');

    const got = await env.fakeWindow.__lctCaptionCapture.wait(500, 0);
    check('wait: resolves with recorded body', got.length === 1 && got[0].text === '{"events":[]}', got);

    const orig = env.fakeWindow.fetch;
    env.fakeWindow.__lctCaptionCapture.release();
    check('release: fetch restored', env.fakeWindow.fetch !== orig);
    check('release: hook removed', !env.fakeWindow.__lctCaptionCapture);
}

// 2. Empty bodies are ignored.
{
    const env = makeEnv();
    const document = { getElementById: () => env.player };
    await run(env.fakeWindow, document, setTimeout, clearTimeout, { languageCode: 'en' });
    env.responses.set('https://y/api/timedtext?lang=en', '   ');
    await env.fakeWindow.fetch('https://y/api/timedtext?lang=en');
    const got = await env.fakeWindow.__lctCaptionCapture.wait(50, 0);
    check('record: empty body dropped', got.length === 0, got);
    env.fakeWindow.__lctCaptionCapture.release();
}

// 3. Non-timedtext traffic is passed through untouched.
{
    const env = makeEnv();
    const document = { getElementById: () => env.player };
    await run(env.fakeWindow, document, setTimeout, clearTimeout, { languageCode: 'en' });
    const res = await env.fakeWindow.fetch('https://y/api/stats?x=1');
    check('hook: non-timedtext untouched', res.ok === true);
    const got = await env.fakeWindow.__lctCaptionCapture.wait(30, 0);
    check('hook: non-timedtext not recorded', got.length === 0, got);
    env.fakeWindow.__lctCaptionCapture.release();
}

// 4. Missing player releases the hook instead of leaving it armed.
{
    const env = makeEnv();
    const document = { getElementById: () => null };
    const before = env.fakeWindow.fetch;
    const armed = await run(env.fakeWindow, document, setTimeout, clearTimeout, { languageCode: 'en' });
    check('arm: no player reports error', armed.error === 'NO_PLAYER', armed);
    check('arm: no player restores fetch', env.fakeWindow.fetch === before);
    check('arm: no player removes hook', !env.fakeWindow.__lctCaptionCapture);
}

// 5. Full track object is kept for restore (baseUrl/name/vssId survive).
{
    const env = makeEnv();
    const document = { getElementById: () => env.player };
    const armed = await run(env.fakeWindow, document, setTimeout, clearTimeout, { languageCode: 'ja' });
    check('restore: full track object retained',
        armed.previous && armed.previous.vssId === '.en' && armed.previous.kind === '' && !!armed.previous.baseUrl,
        armed.previous);
    env.fakeWindow.__lctCaptionCapture.release();
}

// 6. Shorts page: capture drives #shorts-player instead of a hidden #movie_player.
{
    const env = makeEnv({ pathname: '/shorts/abc123' });
    let hiddenCalls = 0;
    const hiddenMoviePlayer = {
        setOption() { hiddenCalls++; },
        getOption() { return null; },
        loadModule: async () => { }
    };
    const document = {
        getElementById: id => {
            if (id === 'shorts-player') return env.player;
            if (id === 'movie_player') return hiddenMoviePlayer;
            return null;
        }
    };
    const armed = await run(env.fakeWindow, document, setTimeout, clearTimeout, { languageCode: 'en' });
    check('shorts capture: reports ok', armed.ok === true, armed);
    check('shorts capture: drives #shorts-player, not #movie_player',
        env.calls.setTrack.length >= 1 && hiddenCalls === 0,
        { setTrack: env.calls.setTrack, hiddenCalls });
    if (env.fakeWindow.__lctCaptionCapture) env.fakeWindow.__lctCaptionCapture.release();
}

// 7. Watch page: #movie_player still wins over #shorts-player when both exist.
{
    const env = makeEnv({ pathname: '/watch' });
    let shortsCalls = 0;
    const shortsPlayer = {
        setOption() { shortsCalls++; },
        getOption() { return null; },
        loadModule: async () => { }
    };
    const document = {
        getElementById: id => {
            if (id === 'movie_player') return env.player;
            if (id === 'shorts-player') return shortsPlayer;
            return null;
        }
    };
    const armed = await run(env.fakeWindow, document, setTimeout, clearTimeout, { languageCode: 'en' });
    check('watch capture: drives #movie_player, not #shorts-player',
        armed.ok === true && env.calls.setTrack.length >= 1 && shortsCalls === 0,
        { armed, setTrack: env.calls.setTrack, shortsCalls });
    if (env.fakeWindow.__lctCaptionCapture) env.fakeWindow.__lctCaptionCapture.release();
}

const makePlayerResponse = (videoId, lang) => ({
    videoDetails: { videoId, title: 'Video', defaultAudioLanguage: lang },
    captions: {
        playerCaptionsTracklistRenderer: {
            captionTracks: [{
                baseUrl: `https://www.youtube.com/api/timedtext?v=${videoId}&lang=${lang}`,
                languageCode: lang,
                kind: '',
                name: { simpleText: lang },
                vssId: `.${lang}`
            }]
        }
    }
});

// 8. Player response lookup follows the Shorts page; watch pages keep #movie_player first.
{
    const shortsWindow = { location: { pathname: '/shorts/short123' } };
    const shortsDoc = {
        getElementById: id => {
            if (id === 'shorts-player') return { getPlayerResponse: () => makePlayerResponse('short123', 'en') };
            if (id === 'movie_player') return { getPlayerResponse: () => makePlayerResponse('hidden999', 'fr') };
            return null;
        }
    };
    const info = runPlayerResponse(shortsWindow, shortsDoc);
    check('player response: shorts page prefers #shorts-player',
        info && info.videoId === 'short123' && info.tracks.length === 1 && info.tracks[0].languageCode === 'en',
        info);

    const watchWindow = { location: { pathname: '/watch' } };
    const watchDoc = {
        getElementById: id => {
            if (id === 'shorts-player') return { getPlayerResponse: () => makePlayerResponse('short123', 'en') };
            if (id === 'movie_player') return { getPlayerResponse: () => makePlayerResponse('watch456', 'ja') };
            return null;
        }
    };
    const watchInfo = runPlayerResponse(watchWindow, watchDoc);
    check('player response: watch page prefers #movie_player',
        watchInfo && watchInfo.videoId === 'watch456' && watchInfo.tracks[0].languageCode === 'ja',
        watchInfo);

    const fallbackWindow = {
        location: { pathname: '/shorts/fallback1' },
        ytInitialPlayerResponse: makePlayerResponse('fallback1', 'en')
    };
    const fallbackDoc = { getElementById: () => null };
    const fallbackInfo = runPlayerResponse(fallbackWindow, fallbackDoc);
    check('player response: falls back to ytInitialPlayerResponse',
        fallbackInfo && fallbackInfo.videoId === 'fallback1', fallbackInfo);

    const staleWindow = {
        location: { pathname: '/shorts/newshort' },
        ytInitialPlayerResponse: makePlayerResponse('oldshort', 'en')
    };
    const staleDoc = { getElementById: () => null };
    const staleInfo = runPlayerResponse(staleWindow, staleDoc);
    check('player response: rejects stale mismatched ytInitialPlayerResponse',
        staleInfo && staleInfo.error === 'VIDEO_ID_MISMATCH', staleInfo);
}

let failed = 0;
for (const [name, pass, extra] of results) {
    console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : JSON.stringify(extra));
    if (!pass) failed++;
}
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
