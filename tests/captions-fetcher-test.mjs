// Unit tests for captions/fetcher.js (LctCaptionFetcher.loadCues).
// Tests player-capture scoring (language + ASR kind preference), fallback to
// direct timedtext formats (json3 -> vtt -> srv3), and error propagation.
// Run: node tests/captions-fetcher-test.mjs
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

function makeJson3(lines) {
    return JSON.stringify({
        events: lines.map((text, i) => ({
            tStartMs: i * 2000,
            dDurationMs: 1800,
            segs: [{ utf8: text }]
        }))
    });
}

function createHarness(sendImpl) {
    const ctx = {
        URL,
        String,
        Array,
        JSON,
        Promise,
        Error,
        decodeURIComponent,
        LctBridge: sendImpl ? { send: sendImpl } : undefined
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('captions/parser.js'), ctx);
    vm.runInContext(read('captions/fetcher.js'), ctx);
    return ctx.LctCaptionFetcher;
}

const TIMEDTEXT_BASE = 'https://captions.example.test/api/timedtext';

console.log('1. Player capture scoring (language & ASR kind matching):');
{
    const fetcher = createHarness(async (msg) => {
        if (msg.type === 'CAPTURE_PLAYER_CAPTIONS') {
            return {
                ok: true,
                responses: [
                    // Unrelated language with more cues
                    { url: `${TIMEDTEXT_BASE}?lang=es&fmt=json3`, text: makeJson3(['Uno', 'Dos', 'Tres', 'Cuatro']) },
                    // Matching language, manual track (non-ASR)
                    { url: `${TIMEDTEXT_BASE}?lang=en&fmt=json3`, text: makeJson3(['Manual EN']) },
                    // Matching language + ASR kind
                    { url: `${TIMEDTEXT_BASE}?lang=en-US&kind=asr&fmt=json3`, text: makeJson3(['Auto EN']) }
                ]
            };
        }
        return { ok: false };
    });

    const asrCues = await fetcher.loadCues({
        languageCode: 'en',
        kind: 'asr',
        vssId: 'a.en',
        baseUrl: `${TIMEDTEXT_BASE}?v=abc&lang=en`
    });
    check('prefers response matching both normalized language and ASR kind',
        asrCues.length === 1 && asrCues[0].text === 'Auto EN', asrCues);

    const manualCues = await fetcher.loadCues({
        languageCode: 'en',
        kind: '',
        vssId: '.en',
        baseUrl: `${TIMEDTEXT_BASE}?v=abc&lang=en`
    });
    check('prefers non-ASR response when track.kind is manual',
        manualCues.length === 1 && manualCues[0].text === 'Manual EN', manualCues);
}

console.log('2. Fallback from player capture to direct fetch (json3 -> vtt -> srv3):');
{
    const requestedUrls = [];
    const vttBody = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello from VTT\n';
    const fetcher = createHarness(async (msg) => {
        if (msg.type === 'CAPTURE_PLAYER_CAPTIONS') {
            return { ok: false, error: 'player capture timed out' };
        }
        if (msg.type === 'FETCH_TIMEDTEXT') {
            requestedUrls.push(msg.url);
            if (msg.url.includes('fmt=json3')) return { ok: true, text: '' };
            if (msg.url.includes('fmt=vtt')) return { ok: true, text: vttBody };
        }
        return { ok: false };
    });

    const debugLogs = [];
    const cues = await fetcher.loadCues(
        { languageCode: 'en', kind: '', vssId: '.en', baseUrl: `${TIMEDTEXT_BASE}?v=xyz&lang=en` },
        { onDebug: (...args) => debugLogs.push(args.join(' ')) }
    );
    check('falls back to direct fetch and advances from empty json3 to vtt',
        cues.length === 1 && cues[0].text === 'Hello from VTT'
        && requestedUrls.length === 2
        && requestedUrls[0].includes('fmt=json3')
        && requestedUrls[1].includes('fmt=vtt'),
        { cues, requestedUrls });
    check('invokes onDebug callback during fallback',
        debugLogs.some(l => l.includes('player capture failed')) && debugLogs.some(l => l.includes('direct fetch:')),
        debugLogs);
}

console.log('3. Failure modes (all formats empty / bridge unavailable):');
{
    const fetcherAllFail = createHarness(async (msg) => {
        if (msg.type === 'CAPTURE_PLAYER_CAPTIONS') return { ok: true, responses: [{ url: 'u', text: '' }] };
        if (msg.type === 'FETCH_TIMEDTEXT') return { ok: true, text: '' };
        return { ok: false };
    });
    let errMsg = null;
    try {
        await fetcherAllFail.loadCues({ languageCode: 'en', baseUrl: `${TIMEDTEXT_BASE}?v=1&lang=en` });
    } catch (e) {
        errMsg = e.message;
    }
    check('throws informative error when both capture and all direct formats yield empty bodies',
        errMsg === 'empty response body', errMsg);

    const fetcherNoBridge = createHarness(null);
    let noBridgeErr = null;
    try {
        await fetcherNoBridge.loadCues({ languageCode: 'en', baseUrl: `${TIMEDTEXT_BASE}?v=1&lang=en` });
    } catch (e) {
        noBridgeErr = e.message;
    }
    check('throws caption bridge unavailable when window.LctBridge is missing',
        noBridgeErr === 'caption bridge unavailable', noBridgeErr);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
