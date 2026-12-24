/**
 * YouTube caption session: playback sync, translation queue and overlay.
 *
 * Translations go through the existing background TRANSLATE path one cue at a
 * time (silentPartials keeps them off the page-DOM replacement pipeline).
 */
(() => {
    'use strict';
    if (window.LctCaptionSession) return;

    const DEFAULT_PREFETCH_SECONDS = 20;
    const MIN_PREFETCH_SECONDS = 5;
    const MAX_PREFETCH_SECONDS = 60;
    const FAILURE_BACKOFF_MS = 30000;
    const FAILURE_THRESHOLD = 3;
    const TICK_MS = 250;
    const MEMORY_LIMIT = 1000;

    const Parser = window.LctCaptionParser;
    const Fetcher = window.LctCaptionFetcher;

    // Resolved on use, not at load: content.js may be injected after these
    // modules (a re-injection of content.js aborts further files).
    function Bridge() {
        const bridge = window.LctBridge;
        if (!bridge) throw new Error('caption bridge unavailable');
        return bridge;
    }

    let session = null;   // null while disabled
    let mode = 'replace'; // 'replace' | 'bilingual'
    let styleState = { fontScale: 100, bgOpacity: 72, offsetX: 0, offsetY: 0 };
    let activeDragCleanup = null;
    let memory = new Map();
    // Bumped by every enable()/disable(). An enable() that is no longer the
    // newest request must not install a session: the user may have toggled
    // again or turned captions off while the track list / cues were loading.
    let enableSeq = 0;
    // enable() calls that are still loading captions. status().enabling lets
    // the popup show progress and lets a second toggle cancel the first one.
    let loading = 0;
    let requestSeq = 0;
    // Holds targetLanguage when SPA navigation tears down a session before the
    // next player's metadata is ready, so yt-navigate-finish can retry enable().
    let pendingNavLang = null;
    let prefetchAheadMs = DEFAULT_PREFETCH_SECONDS * 1000;
    let autoEnable = false;
    let autoEnableTargetLanguage = 'en';
    let userDisabledVideoId = null;

    const ja = () => (navigator.language || '').toLowerCase().startsWith('ja');
    const t = (en, jp) => (ja() ? jp : en);
    const debug = (...args) => {
        if (window.LctCaptionDebugEnabled || localStorage.getItem('lctCaptionDebug') === '1') {
            console.log('[Captions]', ...args);
        }
    };

    function abortError() {
        const error = new Error('Translation aborted');
        error.name = 'AbortError';
        return error;
    }

    function nextRequestId() {
        requestSeq++;
        return `caption-${Date.now().toString(36)}-${requestSeq}-${Math.random().toString(36).slice(2, 8)}`;
    }

    const isYouTubeHost = () => {
        const h = location.hostname;
        return h === 'www.youtube.com' || h === 'm.youtube.com' || h === 'youtube.com';
    };

    const shortsVideoId = () => {
        const match = /^\/shorts\/([^/?#]+)/.exec(location.pathname || '');
        return match ? match[1] : '';
    };

    const isWatchPage = () => isYouTubeHost()
        && (location.pathname === '/watch' || !!shortsVideoId());

    const videoId = () => {
        const shortId = shortsVideoId();
        if (shortId) return shortId;
        try { return new URL(location.href).searchParams.get('v') || ''; } catch (e) { return ''; }
    };

    const playerEl = () => {
        if (shortsVideoId()) {
            return document.getElementById('shorts-player')
                || document.getElementById('movie_player')
                || document.querySelector('.html5-video-player')
                || document.querySelector('#player');
        }
        return document.getElementById('movie_player')
            || document.getElementById('shorts-player')
            || document.querySelector('.html5-video-player')
            || document.querySelector('#player');
    };

    const pickVideo = () => {
        const selectors = shortsVideoId()
            ? ['#shorts-player video.html5-main-video', '#shorts-player video', '#movie_player video.html5-main-video', '#movie_player video', '.html5-main-video']
            : ['#movie_player video.html5-main-video', '#movie_player video', '#shorts-player video.html5-main-video', '#shorts-player video', '.html5-main-video'];
        for (const selector of selectors) {
            const match = document.querySelector(selector);
            if (match) return match;
        }
        return document.querySelector('video');
    };

    // ---------------------------------------------------------------- overlay

    function clampNumber(val, min, max, fallback, decimals = 0) {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        const clamped = Math.min(max, Math.max(min, n));
        if (decimals <= 0) return Math.round(clamped);
        const factor = Math.pow(10, decimals);
        return Math.round(clamped * factor) / factor;
    }

    function normalizeStyle(next) {
        if (!next || typeof next !== 'object') return styleState;
        if (next.fontScale !== undefined) {
            styleState.fontScale = clampNumber(next.fontScale, 60, 180, styleState.fontScale, 0);
        }
        if (next.bgOpacity !== undefined) {
            styleState.bgOpacity = clampNumber(next.bgOpacity, 0, 100, styleState.bgOpacity, 0);
        }
        if (next.offsetX !== undefined) {
            styleState.offsetX = clampNumber(next.offsetX, -45, 45, styleState.offsetX, 1);
        }
        if (next.offsetY !== undefined) {
            styleState.offsetY = clampNumber(next.offsetY, -6, 80, styleState.offsetY, 1);
        }
        return styleState;
    }

    function applyOverlayStyle() {
        if (!session || !session.overlay || !session.overlay.host) return;
        const { host, wrap } = session.overlay;
        host.style.bottom = styleState.offsetY === 0 ? '8%' : `calc(8% + ${styleState.offsetY}%)`;
        host.style.transform = styleState.offsetX === 0 ? '' : `translateX(${styleState.offsetX}%)`;
        const scale = (styleState.fontScale / 100).toFixed(2);
        const alpha = (styleState.bgOpacity / 100).toFixed(2);
        const origAlpha = ((styleState.bgOpacity / 100) * 0.83).toFixed(2);
        const target = wrap || host;
        if (target.style && typeof target.style.setProperty === 'function') {
            target.style.setProperty('--lct-caption-scale', scale);
            target.style.setProperty('--lct-caption-bg', `rgba(0,0,0,${alpha})`);
            target.style.setProperty('--lct-caption-orig-bg', `rgba(0,0,0,${origAlpha})`);
        }
    }

    function persistPosition() {
        try {
            const maybe = Bridge().send({
                type: 'SAVE_SETTINGS',
                settings: {
                    youtubeCaptionOffsetX: styleState.offsetX,
                    youtubeCaptionOffsetY: styleState.offsetY
                }
            });
            if (maybe && typeof maybe.catch === 'function') maybe.catch(() => {});
        } catch (e) { /* bridge unavailable */ }
    }

    function bindOverlayDrag(wrap) {
        if (!wrap || typeof wrap.addEventListener !== 'function') return;
        wrap.addEventListener('click', (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        });
        wrap.addEventListener('dblclick', (e) => {
            if (e && typeof e.preventDefault === 'function') e.preventDefault();
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            resetPosition({ persist: true, notify: true });
        });
        wrap.addEventListener('mousedown', (e) => {
            if (!e || (e.button !== undefined && e.button !== 0)) return;
            if (typeof e.preventDefault === 'function') e.preventDefault();
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
            if (activeDragCleanup) activeDragCleanup();

            const player = playerEl();
            const rect = (player && typeof player.getBoundingClientRect === 'function')
                ? player.getBoundingClientRect()
                : { width: 800, height: 450 };
            const width = rect.width > 0 ? rect.width : 800;
            const height = rect.height > 0 ? rect.height : 450;
            const startX = e.clientX || 0;
            const startY = e.clientY || 0;
            const startOffsetX = styleState.offsetX;
            const startOffsetY = styleState.offsetY;
            let moved = false;

            const onMove = (me) => {
                const dx = (me.clientX || 0) - startX;
                const dy = (me.clientY || 0) - startY;
                if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
                moved = true;
                if (wrap.classList) wrap.classList.add('dragging');
                normalizeStyle({
                    offsetX: startOffsetX + (dx / width) * 100,
                    offsetY: startOffsetY - (dy / height) * 100
                });
                applyOverlayStyle();
            };
            const cleanup = () => {
                if (typeof window.removeEventListener === 'function') {
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                    window.removeEventListener('blur', onUp);
                }
                if (wrap.classList) wrap.classList.remove('dragging');
                if (activeDragCleanup === cleanup) activeDragCleanup = null;
            };
            const onUp = () => {
                cleanup();
                if (moved) persistPosition();
            };
            activeDragCleanup = cleanup;
            if (typeof window.addEventListener === 'function') {
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
                window.addEventListener('blur', onUp);
            }
        });
    }

    function ensureOverlay() {
        if (!session) return;
        if (session.overlay.host) {
            // The SPA can replace the player element underneath us.
            if (!session.overlay.host.isConnected) attachOverlay();
            return;
        }
        const host = document.createElement('div');
        host.id = 'lct-caption-overlay';
        host.setAttribute('translate', 'no');
        host.style.cssText = 'position:absolute;left:0;right:0;bottom:8%;display:flex;justify-content:center;pointer-events:none;z-index:60;';
        const root = host.attachShadow({ mode: 'closed' });
        const style = document.createElement('style');
        style.textContent = `
.status{display:none;font:12px/1.4 'YouTube Noto',Roboto,Arial,sans-serif;color:#fff;background:rgba(142,36,56,.9);padding:2px 10px;border-radius:4px;margin-bottom:6px;text-align:center;max-width:80%;}
.cue-orig{font-weight:400;font-size:calc(clamp(11px,1.8vmin,22px) * var(--lct-caption-scale,1));line-height:1.3;font-family:'YouTube Noto',Roboto,Arial,sans-serif;color:#fff;background:var(--lct-caption-orig-bg,rgba(0,0,0,.6));padding:3px 10px 1px;border-radius:6px 6px 0 0;max-width:88%;text-align:center;white-space:pre-wrap;text-shadow:0 1px 2px rgba(0,0,0,.6);}
.cue{font-weight:600;font-size:calc(clamp(14px,2.4vmin,30px) * var(--lct-caption-scale,1));line-height:1.35;font-family:'YouTube Noto',Roboto,'Hiragino Kaku Gothic ProN',Meiryo,sans-serif;color:#fff;background:var(--lct-caption-bg,rgba(0,0,0,.72));padding:4px 14px;border-radius:6px;max-width:88%;text-align:center;white-space:pre-wrap;text-shadow:0 1px 2px rgba(0,0,0,.6);}
.cue[data-pending="1"]{opacity:.85;}
.cue:empty{display:none;}
.cue-orig:empty{display:none;}
.wrap{display:flex;flex-direction:column;align-items:center;gap:0;pointer-events:auto;cursor:grab;user-select:none;touch-action:none;}
.wrap.dragging{cursor:grabbing;}
`;
        const wrap = document.createElement('div');
        wrap.className = 'wrap';
        const status = document.createElement('div');
        status.className = 'status';
        const orig = document.createElement('div');
        orig.className = 'cue-orig';
        const cue = document.createElement('div');
        cue.className = 'cue';
        cue.setAttribute('data-pending', '1');
        wrap.append(status, orig, cue);
        root.append(style, wrap);
        bindOverlayDrag(wrap);

        session.overlay = { host, wrap, status, orig, cue };
        applyOverlayStyle();
        attachOverlay();
    }

    function attachOverlay() {
        const player = playerEl();
        if (!player || !session || !session.overlay.host) return;
        if (getComputedStyle(player).position === 'static') player.style.position = 'relative';
        player.appendChild(session.overlay.host);
    }

    function setStatus(text) {
        if (!session) return;
        session.overlay.status.textContent = text || '';
        session.overlay.status.style.display = text ? 'inline-block' : 'none';
    }

    function paint() {
        if (!session || !session.video) return;
        ensureOverlay();
        const { cue, orig } = session.overlay;

        // Re-attach the mode in case it changed while a cue is on screen.
        const bilingual = mode === 'bilingual' && !session.passthrough;
        const current = Parser.findCue(session.cues, session.video.currentTime * 1000);

        if (!current) {
            cue.textContent = '';
            orig.textContent = '';
            return;
        }
        orig.textContent = bilingual ? current.text : '';
        cue.textContent = current.status === 'done'
            ? (current.translation || (bilingual ? '' : current.text))
            : (bilingual ? '' : current.text);
        cue.setAttribute('data-pending', current.status === 'done' || current.status === 'failed' ? '0' : '1');
        if (current.status === 'done') setStatus('');
    }

    function hideNativeCaptions(hide) {
        const id = 'lct-caption-native-hide';
        const existing = document.getElementById(id);
        if (hide) {
            if (existing) return;
            const style = document.createElement('style');
            style.id = id;
            style.textContent = '.ytp-caption-window-container{display:none !important;}';
            document.head.appendChild(style);
        } else if (existing) {
            existing.remove();
        }
    }

    // ------------------------------------------------------------- translation

    function clean(text) {
        let out = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
        out = out.replace(/\s+/g, ' ');
        if (out.length >= 2 && ((out[0] === '"' && out.endsWith('"')) || (out[0] === '“' && out.endsWith('”')))) {
            out = out.slice(1, -1).trim();
        }
        return out;
    }

    async function translate(s, text, requestId) {
        const key = `${s.sourceLanguage}|${s.targetLanguage}|${text}`;
        if (memory.has(key)) return memory.get(key);

        const res = await window.LctTranslateClient.translate(
            message => Bridge().send(message),
            [{ id: 1, text, priority: 10 }],
            { targetLanguage: s.targetLanguage, sourceLanguage: s.sourceLanguage, requestId }
        );

        const ok = window.LctTranslateClient.firstTranslation(res, 1, 'translation missing in response');
        const out = clean(ok.text);
        if (!out) throw new Error('empty translation');

        memory.set(key, out);
        if (memory.size > MEMORY_LIMIT) memory.delete(memory.keys().next().value);
        return out;
    }

    function enqueue(cue) {
        if (!session || !cue || cue.status !== 'pending') return;
        cue.status = 'queued';
        session.queue.push(cue);
        drain(session);
    }

    function cueInPrefetchWindow(s, cue) {
        const nowMs = s.video.currentTime * 1000;
        const rate = s.video.playbackRate > 0 ? s.video.playbackRate : 1;
        const horizon = nowMs + prefetchAheadMs * rate;
        return cue.endMs > nowMs - 1000 && cue.startMs <= horizon;
    }

    function cancelInflight(s) {
        const active = s && s.inflight;
        if (!active) return;
        s.inflight = null;
        active.cancelled = true;
        if (active.rejectLocal) {
            const reject = active.rejectLocal;
            active.rejectLocal = null;
            reject(abortError());
        }
        try {
            window.LctTranslateClient.cancel(
                message => Bridge().send(message),
                active.requestId
            );
        } catch (e) { /* bridge unavailable */ }
    }

    // The queue and the draining flag belong to one session object. A loop that
    // outlives its session sees `s !== session` and stops instead of picking up
    // cues queued by the replacement session.
    async function drain(s) {
        if (!s || s.draining) return;
        s.draining = true;
        try {
            while (s === session && s.queue.length > 0) {
                const cue = s.queue.shift();
                if (cue.status !== 'queued') continue;

                if (s.backoffUntil > Date.now()) {
                    cue.status = 'pending';
                    continue;
                }

                const active = { cue, requestId: nextRequestId(), cancelled: false, rejectLocal: null };
                s.inflight = active;
                cue.status = 'inflight';
                paint();
                const pending = translate(s, cue.text, active.requestId);
                const localAbort = new Promise((resolve, reject) => {
                    active.rejectLocal = reject;
                });
                try {
                    cue.translation = await Promise.race([pending, localAbort]);
                    if (s !== session) continue;
                    cue.status = 'done';
                    s.failures = 0;
                } catch (e) {
                    if (s !== session) continue;
                    if (active.cancelled) {
                        debug('translation aborted:', cue.text);
                        cue.status = 'pending';
                        cue.translation = '';
                        prefetch();
                        continue;
                    }
                    debug('translation failed:', e.message);
                    cue.status = 'failed';
                    cue.translation = '';
                    s.failures++;
                    if (s.failures >= FAILURE_THRESHOLD) {
                        s.backoffUntil = Date.now() + FAILURE_BACKOFF_MS;
                        setStatus(t('Caption translation failed. Check your local LLM.',
                            '字幕の翻訳に失敗しました。ローカル LLM を確認してください。'));
                    }
                } finally {
                    active.rejectLocal = null;
                    if (s.inflight === active) s.inflight = null;
                    pending.catch(() => {});
                }
                if (s !== session) continue;
                paint();
            }
        } finally {
            s.draining = false;
        }
    }

    function prefetch() {
        if (!session || !session.video) return;
        const now = Date.now();
        if (session.backoffUntil > now) return;
        const nowMs = session.video.currentTime * 1000;
        if (session.backoffUntil > 0) {
            session.backoffUntil = 0;
            session.failures = 0;
            for (const cue of session.cues) {
                if (cue.status === 'failed' && cue.endMs > nowMs - 1000) {
                    cue.status = 'pending';
                }
            }
        }
        const rate = session.video.playbackRate > 0 ? session.video.playbackRate : 1;
        const horizon = nowMs + prefetchAheadMs * rate;
        for (const cue of session.cues) {
            if (cue.startMs > horizon) break;
            if (cue.status === 'pending' && cue.endMs > nowMs - 1000) enqueue(cue);
        }
    }

    // ------------------------------------------------------------------ session

    function teardown() {
        if (activeDragCleanup) activeDragCleanup();
        if (!session) return;
        const old = session;
        // Detach first: an in-flight drain() checks identity and must not touch
        // anything this session owned (including its overlay and timer).
        session = null;
        cancelInflight(old);
        old.queue.length = 0;
        clearInterval(old.timer);
        if (old.handlers && old.video) {
            old.video.removeEventListener('timeupdate', old.handlers.tick);
            old.video.removeEventListener('seeked', old.handlers.seek);
            old.video.removeEventListener('ratechange', old.handlers.ratechange);
        }
        if (old.overlay.host) old.overlay.host.remove();
        hideNativeCaptions(false);
    }

    function disable({ notify = true, userInitiated = true } = {}) {
        const wasEnabled = !!session;
        // Also cancels an enable() that is still fetching captions.
        enableSeq++;
        pendingNavLang = null;
        if (userInitiated && isWatchPage()) {
            userDisabledVideoId = videoId() || null;
        }
        teardown();
        memory.clear();
        if (notify && wasEnabled) {
            Bridge().toast(t('Caption translation disabled', '字幕翻訳をオフにしました'));
        }
        return { ok: true, enabled: false };
    }

    async function enable(targetLanguage, options = {}) {
        if (!options.auto) userDisabledVideoId = null;
        loading++;
        try {
            return await startSession(targetLanguage, options);
        } finally {
            loading--;
        }
    }

    async function startSession(targetLanguage, options = {}) {
        const token = ++enableSeq;
        const cancelled = () => ({ ok: true, cancelled: true, enabled: !!session });
        if (!isWatchPage()) {
            return { ok: false, error: t('Open a YouTube video or Shorts page first', 'YouTube の動画またはショートのページで使えます') };
        }
        const video = pickVideo();
        if (!video) {
            return { ok: false, transient: true, error: t('Video player not found', '動画プレイヤーが見つかりません') };
        }
        // Replace an existing session without going through disable(): that
        // would bump enableSeq and cancel this very request.
        if (session) teardown();

        let info;
        try {
            info = await Bridge().send({ type: 'GET_PLAYER_CAPTIONS' });
        } catch (e) {
            if (token !== enableSeq) return cancelled();
            return { ok: false, error: e.message };
        }
        if (token !== enableSeq) return cancelled();
        if (!info || info.error || !(info.tracks || []).length) {
            const transient = !!(info && (info.error === 'NO_PLAYER_RESPONSE' || info.error === 'VIDEO_ID_MISMATCH'));
            return {
                ok: false,
                transient,
                error: t('No caption tracks found (does this video have captions?)',
                    '字幕トラックが見つかりません（この動画に字幕があるか確認してください）')
            };
        }

        const target = Parser.normalizeLangCode(targetLanguage) || 'en';
        const track = Parser.pickTrack(info.tracks, info.defaultAudioLanguage, target);
        if (!track) {
            return { ok: false, error: t('No usable caption track', '使える字幕トラックがありません') };
        }

        let cues;
        try {
            cues = await Fetcher.loadCues(track, { onDebug: debug });
        } catch (e) {
            if (token !== enableSeq) return cancelled();
            return { ok: false, error: `${t('Could not fetch captions', '字幕を取得できませんでした')} (${e.message})` };
        }
        if (token !== enableSeq) return cancelled();

        const sourceLanguage = Parser.normalizeLangCode(track.languageCode) || 'en';
        pendingNavLang = null;
        session = {
            video,
            track,
            videoId: videoId() || info.videoId || '',
            sourceLanguage,
            targetLanguage: target,
            passthrough: sourceLanguage === target,
            cues,
            queue: [],
            draining: false,
            inflight: null,
            failures: 0,
            backoffUntil: 0,
            overlay: { host: null, status: null, orig: null, cue: null },
            handlers: null,
            timer: null
        };
        for (const cue of cues) {
            cue.status = session.passthrough ? 'done' : 'pending';
            cue.translation = session.passthrough ? cue.text : '';
        }

        ensureOverlay();
        hideNativeCaptions(true);

        session.handlers = {
            tick: () => {
                if (!session) return;
                if (!isWatchPage()) { disable({ notify: false, userInitiated: false }); return; }
                const id = videoId();
                if (id && session.videoId && id !== session.videoId) return handleNavigation();
                if (session.video && session.video.isConnected === false) {
                    const nextVideo = pickVideo();
                    if (nextVideo && nextVideo !== session.video) {
                        session.video.removeEventListener('timeupdate', session.handlers.tick);
                        session.video.removeEventListener('seeked', session.handlers.seek);
                        session.video.removeEventListener('ratechange', session.handlers.ratechange);
                        session.video = nextVideo;
                        nextVideo.addEventListener('timeupdate', session.handlers.tick, { passive: true });
                        nextVideo.addEventListener('seeked', session.handlers.seek, { passive: true });
                        nextVideo.addEventListener('ratechange', session.handlers.ratechange, { passive: true });
                    }
                }
                paint();
                prefetch();
            },
            seek: () => {
                if (!session) return;
                for (const cue of session.cues) if (cue.status === 'queued') cue.status = 'pending';
                session.queue.length = 0;
                if (session.inflight && !cueInPrefetchWindow(session, session.inflight.cue)) {
                    cancelInflight(session);
                }
                paint();
                prefetch();
            },
            ratechange: () => {
                if (!session) return;
                prefetch();
            }
        };
        video.addEventListener('timeupdate', session.handlers.tick, { passive: true });
        video.addEventListener('seeked', session.handlers.seek, { passive: true });
        video.addEventListener('ratechange', session.handlers.ratechange, { passive: true });
        session.timer = setInterval(session.handlers.tick, TICK_MS);

        session.handlers.tick();
        if (!options.silent) {
            Bridge().toast(t('Caption translation enabled', '字幕翻訳をオンにしました'));
        }
        return { ok: true, enabled: true, passthrough: session.passthrough, track: sourceLanguage };
    }

    async function rebuildForLanguage(language) {
        if (!session || Parser.normalizeLangCode(language) === session.targetLanguage) return;
        teardown();
        await enable(language);
    }

    // ------------------------------------------------------------------- wiring

    function status() {
        return {
            enabled: !!session,
            enabling: loading > 0,
            watchPage: isWatchPage(),
            sourceLanguage: session ? session.sourceLanguage : null,
            passthrough: session ? session.passthrough : false
        };
    }

    function setMode(next) {
        mode = next === 'bilingual' ? 'bilingual' : 'replace';
        paint();
        return mode;
    }

    function setStyle(next) {
        normalizeStyle(next);
        applyOverlayStyle();
        return { ...styleState };
    }

    function getStyle() {
        return { ...styleState };
    }

    function resetPosition({ persist = true, notify = false } = {}) {
        styleState.offsetX = 0;
        styleState.offsetY = 0;
        applyOverlayStyle();
        if (persist) persistPosition();
        if (notify) {
            try { Bridge().toast(t('Caption position reset', '字幕の位置をリセットしました')); } catch (e) {}
        }
        return { ...styleState };
    }

    function setPrefetchSeconds(seconds) {
        const clamped = clampNumber(seconds, MIN_PREFETCH_SECONDS, MAX_PREFETCH_SECONDS, DEFAULT_PREFETCH_SECONDS, 0);
        prefetchAheadMs = clamped * 1000;
        if (session) prefetch();
        return clamped;
    }

    function getPrefetchSeconds() {
        return Math.round(prefetchAheadMs / 1000);
    }

    async function tryAutoEnable() {
        if (!autoEnable || !isWatchPage() || session || loading > 0) return null;
        const id = videoId();
        if (userDisabledVideoId && id && id === userDisabledVideoId) return null;
        const lang = autoEnableTargetLanguage || 'en';
        const res = await enable(lang, { auto: true, silent: true });
        if (res && !res.cancelled && !res.ok && res.transient) {
            pendingNavLang = lang;
        }
        return res;
    }

    function setAutoEnable(enabled, targetLanguage) {
        autoEnable = !!enabled;
        if (targetLanguage) autoEnableTargetLanguage = targetLanguage;
        if (autoEnable && isWatchPage() && !session && loading === 0) {
            tryAutoEnable().catch(() => {});
        }
        return autoEnable;
    }

    async function handleNavigation() {
        if (!isWatchPage()) {
            pendingNavLang = null;
            userDisabledVideoId = null;
            if (session) return disable({ notify: false, userInitiated: false });
            return;
        }
        const id = videoId();
        if (userDisabledVideoId && id && id !== userDisabledVideoId) {
            userDisabledVideoId = null;
        }
        if (!session) {
            if (pendingNavLang) {
                const retryLang = pendingNavLang;
                const res = await enable(retryLang);
                if (res && !res.cancelled && ((res.ok && res.enabled) || !res.transient)) {
                    pendingNavLang = null;
                }
                return;
            }
            if (autoEnable) {
                await tryAutoEnable();
            }
            return;
        }
        if (id && session.videoId && id === session.videoId) return;
        memory.clear();
        const language = session.targetLanguage;
        // Set before teardown/enable so yt-navigate-finish arriving while the
        // first enable() is still in flight can retry instead of bailing out.
        pendingNavLang = language;
        teardown();
        const res = await enable(language);
        if (res && !res.cancelled && ((res.ok && res.enabled) || !res.transient)) {
            pendingNavLang = null;
        }
    }

    document.addEventListener('yt-navigate-finish', handleNavigation, { passive: true });
    window.addEventListener('popstate', handleNavigation, { passive: true });

    window.LctCaptionSession = {
        enable, disable, status, setMode, setStyle, getStyle, resetPosition, setPrefetchSeconds, getPrefetchSeconds, setAutoEnable, rebuildForLanguage, isWatchPage, debugEnabled: false
    };
})();
