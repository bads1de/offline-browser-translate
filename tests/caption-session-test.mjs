// Regression test for captions/session.js session ownership:
//   - overlapping enable() calls install exactly one session (newest wins)
//   - disable() while captions are loading cancels the pending enable
//   - a translation loop that outlives its session stops instead of draining
//     the replacement session's queue
// Loads the real module with a small DOM/bridge shim, no browser needed.
// Run: node tests/caption-session-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'captions', 'session.js'), 'utf8');
const clientSource = fs.readFileSync(path.join(here, '..', 'translate-client.js'), 'utf8');

const results = [];
const check = (name, cond, extra) => {
    results.push([name, cond, extra]);
};
const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
};

// One isolated module instance per scenario: session state lives in the IIFE.
function createHarness(options = {}) {
    const counters = { timeupdate: 0, seeked: 0, ratechange: 0 };
    const created = [];
    const docListeners = {};
    const winListeners = {};
    const locationState = {
        hostname: 'www.youtube.com',
        pathname: '/watch',
        href: 'https://www.youtube.com/watch?v=vid1',
        ...(options.location || {})
    };
    const state = {
        cueTexts: [],
        cueSpans: null,
        loads: 0,
        sentTexts: [],
        translateMessages: [],
        cancelMessages: [],
        inFlight: 0,
        maxInFlight: 0,
        captionWaiters: [],
        translateWaiters: [],
        toasts: [],
        timers: new Set(),
        videoId: 'vid1'
    };
    const hold = { captions: false, translate: false };

    const makeEl = (tag = 'div') => {
        const el = {
            tagName: tag,
            id: '',
            attrs: {},
            listeners: {},
            handlers: {},
            children: [],
            parent: null,
            isConnected: false,
            style: { cssText: '', position: 'static', display: '' },
            textContent: '',
            setAttribute(name, value) { el.attrs[name] = String(value); },
            getAttribute(name) { return el.attrs[name] === undefined ? null : el.attrs[name]; },
            append(...kids) { kids.forEach(k => el.appendChild(k)); },
            appendChild(kid) {
                if (kid.parent) kid.remove();
                el.children.push(kid);
                kid.parent = el;
                kid.isConnected = true;
                return kid;
            },
            insertBefore(kid) { return el.appendChild(kid); },
            remove() {
                el.isConnected = false;
                if (el.parent) {
                    const at = el.parent.children.indexOf(el);
                    if (at >= 0) el.parent.children.splice(at, 1);
                    el.parent = null;
                }
            },
            addEventListener(type, fn) {
                if (counters[type] !== undefined) counters[type]++;
                el.listeners[type] = (el.listeners[type] || 0) + 1;
                (el.handlers[type] = el.handlers[type] || []).push(fn);
            },
            removeEventListener(type, fn) {
                if (counters[type] !== undefined) counters[type]--;
                el.listeners[type] = Math.max(0, (el.listeners[type] || 0) - 1);
                const handlers = el.handlers[type];
                if (handlers) {
                    const at = handlers.indexOf(fn);
                    if (at >= 0) handlers.splice(at, 1);
                }
            },
            attachShadow() { const root = makeEl('shadow'); el.shadow = root; return root; }
        };
        created.push(el);
        return el;
    };

    const moviePlayer = makeEl('div');
    const movieVideo = makeEl('video');
    movieVideo.currentTime = 0;
    movieVideo.playbackRate = 1;
    const shortsPlayer = options.shorts ? makeEl('div') : null;
    const shortsVideo = options.shorts ? makeEl('video') : null;
    if (shortsVideo) {
        shortsVideo.currentTime = 0;
        shortsVideo.playbackRate = 1;
    }
    const head = makeEl('head');

    const document = {
        createElement: makeEl,
        getElementById(id) {
            if (id === 'movie_player') return moviePlayer;
            if (id === 'shorts-player') return shortsPlayer;
            return head.children.find(c => c.id === id && c.isConnected) || null;
        },
        querySelector(sel) {
            if (sel === '#shorts-player video.html5-main-video' || sel === '#shorts-player video') return shortsVideo;
            if (sel === '#movie_player video.html5-main-video' || sel === '#movie_player video') return movieVideo;
            if (sel === '.html5-main-video' || sel === 'video') return movieVideo;
            if (sel === '.html5-video-player' || sel === '#player') return shortsPlayer || moviePlayer;
            return null;
        },
        addEventListener(type, fn) {
            (docListeners[type] = docListeners[type] || []).push(fn);
        },
        head
    };

    const bridge = {
        async send(message) {
            if (message.type === 'GET_PLAYER_CAPTIONS') {
                if (hold.captions) await new Promise(res => state.captionWaiters.push(res));
                return {
                    videoId: state.videoId,
                    defaultAudioLanguage: 'en',
                    tracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=vid1&lang=en', languageCode: 'en', kind: '' }]
                };
            }
            if (message.type === 'CANCEL_TRANSLATE') {
                state.cancelMessages.push(message);
                const at = state.translateWaiters.findIndex(w => w.requestId === message.requestId);
                if (at < 0) return { ok: false };
                const [waiter] = state.translateWaiters.splice(at, 1);
                const error = new Error('aborted');
                error.name = 'AbortError';
                waiter.fail(error);
                return { ok: true };
            }
            if (message.type === 'TRANSLATE') {
                const text = message.texts[0].text;
                state.sentTexts.push(text);
                state.translateMessages.push(message);
                state.inFlight++;
                state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
                try {
                    if (hold.translate) {
                        await new Promise((resolve, reject) => {
                            state.translateWaiters.push({
                                text,
                                requestId: message.requestId || '',
                                release: () => resolve(),
                                fail: (error) => reject(error)
                            });
                        });
                    }
                    if (state.failTranslate) throw new Error('LLM offline');
                    return { translations: [{ id: 1, text: `T:${text}` }] };
                } finally {
                    state.inFlight--;
                }
            }
            return {};
        },
        toast(message) { state.toasts.push(message); }
    };

    const intervalFns = new Map();
    let nextTimerId = 1;
    let fakeNow = Date.now();
    class FakeDate extends Date {
        static now() { return fakeNow; }
    }
    const context = vm.createContext({
        console,
        setTimeout,
        clearTimeout,
        setInterval: (fn, ms) => {
            const id = nextTimerId++;
            state.timers.add(id);
            intervalFns.set(id, fn);
            return id;
        },
        clearInterval: (id) => {
            state.timers.delete(id);
            intervalFns.delete(id);
        },
        Date: FakeDate,
        Map,
        URL,
        location: locationState,
        navigator: { language: 'en-US' },
        localStorage: { getItem: () => null },
        document,
        getComputedStyle: () => ({ position: 'static' }),
        window: {
            LctBridge: bridge,
            LctCaptionParser: {
                normalizeLangCode: (code) => String(code || '').toLowerCase().replace(/^[a-z]\./, '').split('-')[0],
                pickTrack: (tracks) => tracks[0] || null,
                findCue: (cues, ms) => cues.find(c => ms >= c.startMs && ms < c.endMs) || null
            },
            LctCaptionFetcher: {
                async loadCues() {
                    state.loads++;
                    return state.cueTexts.map((text, i) => {
                        const span = state.cueSpans && state.cueSpans[i];
                        const startMs = span ? span.startMs : i * 1000;
                        return {
                            index: i,
                            startMs,
                            endMs: span ? span.endMs : startMs + 900,
                            text,
                            status: 'pending',
                            translation: ''
                        };
                    });
                }
            },
            addEventListener(type, fn) {
                (winListeners[type] = winListeners[type] || []).push(fn);
            },
            removeEventListener() {}
        }
    });
    vm.runInContext(clientSource, context);
    vm.runInContext(source, context);

    return {
        state,
        hold,
        S: context.window.LctCaptionSession,
        location: locationState,
        player: moviePlayer,
        video: movieVideo,
        shortsPlayer,
        shortsVideo,
        overlayCount: () => created.filter(el => el.id === 'lct-caption-overlay' && el.isConnected).length,
        overlayHost: () => created.find(el => el.id === 'lct-caption-overlay' && el.isConnected) || null,
        activeTimers: () => state.timers.size,
        listeners: () => ({ ...counters }),
        async fireDocumentEvent(type) {
            for (const fn of docListeners[type] || []) await fn();
        },
        async fireWindowEvent(type) {
            for (const fn of winListeners[type] || []) await fn();
        },
        async fireVideoEvent(type, target = movieVideo) {
            for (const fn of [...((target.handlers || {})[type] || [])]) await fn();
        },
        advanceTime(ms) { fakeNow += ms; },
        tick() { for (const fn of [...intervalFns.values()]) fn(); },
        async runTimer() {
            for (const fn of [...intervalFns.values()]) {
                const result = fn();
                if (result && typeof result.then === 'function') await result;
            }
        },
        releaseCaptions() {
            const waiters = state.captionWaiters.splice(0);
            waiters.forEach(res => res());
        },
        releaseTranslation(text) {
            const ready = text === undefined
                ? state.translateWaiters.splice(0)
                : state.translateWaiters.filter(w => w.text === text);
            for (const waiter of ready) {
                const at = state.translateWaiters.indexOf(waiter);
                if (at >= 0) state.translateWaiters.splice(at, 1);
                waiter.release();
            }
        }
    };
}

// 1. Two enable() calls while the track list is loading: newest wins, one session.
{
    const h = createHarness();
    h.state.cueTexts = ['a1', 'a2', 'a3'];
    h.hold.captions = true;

    const first = h.S.enable('ja');
    const second = h.S.enable('ja');
    check('double enable: status reports loading, not enabled',
        h.S.status().enabling === true && h.S.status().enabled === false, h.S.status());

    h.releaseCaptions();
    const [older, newer] = await Promise.all([first, second]);
    check('double enable: newest request installs the session',
        newer.ok === true && newer.enabled === true, newer);
    check('double enable: older request reports cancelled',
        older.ok === true && older.cancelled === true, older);
    check('double enable: exactly one overlay',
        h.overlayCount() === 1, h.overlayCount());
    check('double enable: exactly one timer',
        h.activeTimers() === 1, h.activeTimers());
    check('double enable: one set of video listeners',
        h.listeners().timeupdate === 1 && h.listeners().seeked === 1, h.listeners());
    check('double enable: status settles',
        h.S.status().enabled === true && h.S.status().enabling === false, h.S.status());

    await flush();
    check('double enable: cues are translated one at a time',
        h.state.maxInFlight === 1 && h.state.sentTexts.join(',') === 'a1,a2,a3',
        { maxInFlight: h.state.maxInFlight, sent: h.state.sentTexts });

    h.S.disable({ notify: false });
    check('disable: removes overlay, timer and listeners',
        h.overlayCount() === 0 && h.activeTimers() === 0
        && h.listeners().timeupdate === 0 && h.listeners().seeked === 0,
        { overlays: h.overlayCount(), timers: h.activeTimers(), listeners: h.listeners() });
}

// 2. disable() while captions are loading cancels the in-flight enable.
{
    const h = createHarness();
    h.state.cueTexts = ['b1'];
    h.hold.captions = true;

    const pending = h.S.enable('ja');
    check('cancel: status reports loading before disable',
        h.S.status().enabling === true && h.S.status().enabled === false, h.S.status());

    const off = h.S.disable({ notify: false });
    h.releaseCaptions();
    const late = await pending;

    check('cancel: disable() returns off', off.ok === true && off.enabled === false, off);
    check('cancel: late enable resolves cancelled',
        late.ok === true && late.cancelled === true && late.enabled === false, late);
    check('cancel: nothing is installed',
        h.S.status().enabled === false && h.S.status().enabling === false, h.S.status());
    check('cancel: cues are never fetched', h.state.loads === 0, h.state.loads);
    check('cancel: no overlay, timer or listener leaks',
        h.overlayCount() === 0 && h.activeTimers() === 0
        && h.listeners().timeupdate === 0 && h.listeners().seeked === 0,
        { overlays: h.overlayCount(), timers: h.activeTimers(), listeners: h.listeners() });
}

// 3. A drain() that outlives its session must not touch the replacement.
{
    const h = createHarness();
    h.state.cueTexts = ['a1', 'a2', 'a3'];
    h.hold.translate = true;
    await h.S.enable('ja');
    check('stale drain: first cue is in flight when replacing',
        h.state.sentTexts.join(',') === 'a1' && h.state.inFlight === 1,
        { sent: h.state.sentTexts, inFlight: h.state.inFlight });

    // Replace the session while a1 is still waiting for the model.
    h.state.cueTexts = ['b1', 'b2', 'b3'];
    await h.S.enable('ja');
    check('stale drain: replacement owns the overlay and timer',
        h.overlayCount() === 1 && h.activeTimers() === 1,
        { overlays: h.overlayCount(), timers: h.activeTimers() });

    // Let the old translation finish: its loop must stop, not drain the new queue.
    h.releaseTranslation('a1');
    await flush();
    check('stale drain: old session stops after its in-flight cue',
        h.state.sentTexts.join(',') === 'a1,b1', h.state.sentTexts);
    check('stale drain: old cues are dropped, new cues are not taken',
        !h.state.sentTexts.includes('a2') && !h.state.sentTexts.includes('a3'),
        h.state.sentTexts);

    h.hold.translate = false;
    h.releaseTranslation();
    await flush();
    check('stale drain: replacement completes its own cues in order',
        h.state.sentTexts.join(',') === 'a1,b1,b2,b3', h.state.sentTexts);
    check('stale drain: every new cue is sent exactly once',
        ['b1', 'b2', 'b3'].every(text => h.state.sentTexts.filter(x => x === text).length === 1),
        h.state.sentTexts);

    h.S.disable({ notify: false });
    check('stale drain: disable still cleans up',
        h.overlayCount() === 0 && h.activeTimers() === 0 && h.listeners().timeupdate === 0,
        { overlays: h.overlayCount(), timers: h.activeTimers(), listeners: h.listeners() });
}

// 4. Replacing an already-running session keeps a single overlay/timer, and the
// translation memory avoids re-sending cues that did not change.
{
    const h = createHarness();
    h.state.cueTexts = ['c1'];
    await h.S.enable('ja');
    await h.S.enable('ja');
    check('replace: still exactly one overlay and timer',
        h.overlayCount() === 1 && h.activeTimers() === 1 && h.listeners().timeupdate === 1,
        { overlays: h.overlayCount(), timers: h.activeTimers(), listeners: h.listeners() });
    check('replace: unchanged cue is not translated twice',
        h.state.sentTexts.join(',') === 'c1', h.state.sentTexts);
    h.S.disable({ notify: false });
}

// 5. Shorts page: the Shorts player and its video are used over a hidden movie player.
{
    const h = createHarness({
        shorts: true,
        location: {
            hostname: 'www.youtube.com',
            pathname: '/shorts/short1',
            href: 'https://www.youtube.com/shorts/short1'
        }
    });
    h.state.cueTexts = ['sh1'];
    check('shorts: status treats the page as caption-capable',
        h.S.status().watchPage === true, h.S.status());
    const res = await h.S.enable('ja');
    check('shorts: enable succeeds', res.ok === true && res.enabled === true, res);
    check('shorts: overlay attaches to the shorts player',
        h.overlayCount() === 1 && h.overlayHost().parent === h.shortsPlayer,
        { overlays: h.overlayCount(), parentIsShorts: h.overlayHost() && h.overlayHost().parent === h.shortsPlayer });
    check('shorts: listeners attach to the shorts video, not the hidden movie video',
        h.shortsVideo.listeners.timeupdate === 1 && h.shortsVideo.listeners.seeked === 1
        && !h.video.listeners.timeupdate && !h.video.listeners.seeked,
        { shorts: h.shortsVideo.listeners, movie: h.video.listeners });
    await flush();
    check('shorts: cue is translated', h.state.sentTexts.join(',') === 'sh1', h.state.sentTexts);
    h.S.disable({ notify: false });
    check('shorts: disable cleans up', h.overlayCount() === 0 && h.activeTimers() === 0);
}

// 6. Switching Shorts via yt-navigate-finish rebuilds the session for the new video.
{
    const h = createHarness({
        shorts: true,
        location: {
            hostname: 'www.youtube.com',
            pathname: '/shorts/first111',
            href: 'https://www.youtube.com/shorts/first111'
        }
    });
    h.state.cueTexts = ['n1'];
    await h.S.enable('ja');
    await flush();
    check('shorts nav: first short is translated', h.state.sentTexts.join(',') === 'n1', h.state.sentTexts);

    h.state.cueTexts = ['n2'];
    h.state.videoId = 'second222';
    h.location.pathname = '/shorts/second222';
    h.location.href = 'https://www.youtube.com/shorts/second222';
    await h.fireDocumentEvent('yt-navigate-finish');
    await flush();

    check('shorts nav: new short reloads captions and translates them',
        h.state.loads === 2 && h.state.sentTexts.join(',') === 'n1,n2',
        { loads: h.state.loads, sent: h.state.sentTexts });
    check('shorts nav: overlay stays on the shorts player',
        h.overlayCount() === 1 && h.overlayHost().parent === h.shortsPlayer);
    check('shorts nav: video listeners move with the rebuilt session',
        h.shortsVideo.listeners.timeupdate === 1 && h.activeTimers() === 1,
        { listeners: h.shortsVideo.listeners, timers: h.activeTimers() });
    h.S.disable({ notify: false });
}

// 7. If no navigation event arrives while scrolling Shorts, the tick catches the URL change.
{
    const h = createHarness({
        shorts: true,
        location: {
            hostname: 'www.youtube.com',
            pathname: '/shorts/aaa111',
            href: 'https://www.youtube.com/shorts/aaa111'
        }
    });
    h.state.cueTexts = ['p1'];
    await h.S.enable('ja');
    await flush();

    h.state.cueTexts = ['p2'];
    h.state.videoId = 'bbb222';
    h.location.pathname = '/shorts/bbb222';
    h.location.href = 'https://www.youtube.com/shorts/bbb222';
    await h.runTimer();
    await flush();

    check('shorts fallback: URL change detected without an event',
        h.state.loads === 2 && h.state.sentTexts.join(',') === 'p1,p2',
        { loads: h.state.loads, sent: h.state.sentTexts });
    h.S.disable({ notify: false });
}

// 8. Non-video YouTube pages are still unsupported; watch pages still prefer #movie_player.
{
    const h = createHarness({
        location: {
            hostname: 'www.youtube.com',
            pathname: '/feed/subscriptions',
            href: 'https://www.youtube.com/feed/subscriptions'
        }
    });
    check('feed page: not caption-capable', h.S.status().watchPage === false, h.S.status());
    const res = await h.S.enable('ja');
    check('feed page: enable is refused', res.ok === false && !!res.error, res);
}
{
    const h = createHarness({
        shorts: true,
        location: {
            hostname: 'www.youtube.com',
            pathname: '/watch',
            href: 'https://www.youtube.com/watch?v=vid1'
        }
    });
    h.state.cueTexts = ['w1'];
    const res = await h.S.enable('ja');
    check('watch page with both players: #movie_player and its video win',
        res.ok === true && h.overlayCount() === 1 && h.overlayHost().parent === h.player
        && h.video.listeners.timeupdate === 1 && !h.shortsVideo.listeners.timeupdate,
        {
            overlays: h.overlayCount(),
            parentIsMovie: h.overlayHost() && h.overlayHost().parent === h.player,
            movie: h.video.listeners,
            shorts: h.shortsVideo.listeners
        });
    h.S.disable({ notify: false });
}

// 9. ratechange immediately widens the prefetch window without waiting for a tick.
{
    const h = createHarness();
    h.state.cueTexts = ['r1', 'r2'];
    h.state.cueSpans = [{ startMs: 0, endMs: 900 }, { startMs: 30000, endMs: 30900 }];
    await h.S.enable('ja');
    await flush();
    check('ratechange: far cue is not prefetched at 1x',
        h.state.sentTexts.join(',') === 'r1', h.state.sentTexts);
    check('ratechange: listener is attached to the video',
        h.video.listeners.ratechange === 1 && h.listeners().ratechange === 1,
        { video: h.video.listeners, all: h.listeners() });

    h.video.playbackRate = 4;
    await h.fireVideoEvent('ratechange');
    await flush();
    check('ratechange: speeding up prefetches the farther cue immediately',
        h.state.sentTexts.join(',') === 'r1,r2', h.state.sentTexts);

    h.S.disable({ notify: false });
    check('ratechange: disable removes the listener',
        h.video.listeners.ratechange === 0 && h.listeners().ratechange === 0,
        { video: h.video.listeners, all: h.listeners() });
}

// 10. popstate rebuilds the session for the new video and drops the old memo.
{
    const h = createHarness();
    h.state.cueTexts = ['same'];
    await h.S.enable('ja');
    await flush();
    check('popstate setup: first video is translated',
        h.state.sentTexts.join(',') === 'same' && h.state.loads === 1, h.state.sentTexts);

    h.state.videoId = 'vid2';
    h.location.href = 'https://www.youtube.com/watch?v=vid2';
    h.state.cueTexts = ['same'];
    await h.fireWindowEvent('popstate');
    await flush();

    check('popstate: new video reloads captions and translates the cue again',
        h.state.loads === 2 && h.state.sentTexts.join(',') === 'same,same',
        { loads: h.state.loads, sent: h.state.sentTexts });
    check('popstate: replacement keeps exactly one overlay and timer',
        h.overlayCount() === 1 && h.activeTimers() === 1,
        { overlays: h.overlayCount(), timers: h.activeTimers() });
    check('popstate: video listeners move to the rebuilt session',
        h.video.listeners.timeupdate === 1 && h.video.listeners.seeked === 1
        && h.video.listeners.ratechange === 1,
        h.video.listeners);
    h.S.disable({ notify: false });
}

// 11. A far seek aborts the in-flight request and starts the new position's cue.
{
    const h = createHarness();
    h.state.cueTexts = ['s1', 's2'];
    h.state.cueSpans = [{ startMs: 0, endMs: 900 }, { startMs: 60000, endMs: 60900 }];
    h.hold.translate = true;
    await h.S.enable('ja');
    await flush();
    const firstRequestId = h.state.translateMessages[0].requestId;
    check('seek abort setup: first cue is in flight with a request id',
        h.state.sentTexts.join(',') === 's1' && !!firstRequestId && h.state.translateWaiters.length === 1,
        { sent: h.state.sentTexts, requestId: firstRequestId });

    h.video.currentTime = 60;
    await h.fireVideoEvent('seeked');
    await flush();

    check('seek abort: old request is cancelled by id',
        h.state.cancelMessages.length === 1
        && h.state.cancelMessages[0].requestId === firstRequestId,
        { cancels: h.state.cancelMessages, firstRequestId });
    check('seek abort: new cue starts without waiting for the old request',
        h.state.sentTexts.join(',') === 's1,s2',
        h.state.sentTexts);
    h.hold.translate = false;
    h.releaseTranslation('s2');
    await flush();
    h.S.disable({ notify: false });
}

// 12. A seek that keeps the in-flight cue in the prefetch window does not abort it.
{
    const h = createHarness();
    h.state.cueTexts = ['k1'];
    h.hold.translate = true;
    await h.S.enable('ja');
    await flush();

    h.video.currentTime = 0.5;
    await h.fireVideoEvent('seeked');
    await flush();

    check('seek keep: nearby seek leaves the in-flight request running',
        h.state.cancelMessages.length === 0
        && h.state.translateWaiters.length === 1
        && h.state.sentTexts.join(',') === 'k1',
        { cancels: h.state.cancelMessages, waiters: h.state.translateWaiters.length, sent: h.state.sentTexts });
    h.hold.translate = false;
    h.releaseTranslation('k1');
    await flush();
    h.S.disable({ notify: false });
}

// 13. disable() aborts in-flight work and clears the memo for the next run.
{
    const h = createHarness();
    h.state.cueTexts = ['d1'];
    h.hold.translate = true;
    await h.S.enable('ja');
    await flush();
    const requestId = h.state.translateMessages[0].requestId;

    h.S.disable({ notify: false });
    await flush();
    check('disable: in-flight request is cancelled by id',
        h.state.cancelMessages.length === 1 && h.state.cancelMessages[0].requestId === requestId,
        { cancels: h.state.cancelMessages, requestId });

    h.hold.translate = false;
    h.state.cueTexts = ['d1'];
    await h.S.enable('ja');
    await flush();
    check('disable: memo is cleared so the same text is translated again',
        h.state.loads === 2 && h.state.sentTexts.join(',') === 'd1,d1',
        { loads: h.state.loads, sent: h.state.sentTexts });
    h.S.disable({ notify: false });
}

// 14. After failure backoff expires, failed and deferred cues retry automatically.
{
    const h = createHarness();
    h.state.cueTexts = ['b1', 'b2', 'b3', 'b4'];
    h.state.failTranslate = true;
    await h.S.enable('ja');
    await flush();

    check('backoff: stops after 3 failures without dropping 4th cue into failed',
        h.state.sentTexts.join(',') === 'b1,b2,b3',
        h.state.sentTexts);

    h.advanceTime(10000);
    h.tick();
    await flush();
    check('backoff: does not send requests while backoff is active',
        h.state.sentTexts.join(',') === 'b1,b2,b3',
        h.state.sentTexts);

    h.state.failTranslate = false;
    h.advanceTime(25000);
    h.tick();
    await flush();
    check('backoff recovery: retries failed and deferred cues automatically',
        h.state.sentTexts.join(',') === 'b1,b2,b3,b1,b2,b3,b4',
        h.state.sentTexts);
    h.S.disable({ notify: false });
}

let failed = 0;
for (const [name, pass, extra] of results) {
    console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : JSON.stringify(extra));
    if (!pass) failed++;
}
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
