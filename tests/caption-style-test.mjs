// Unit tests for YouTube caption customization:
// font scale, background opacity, drag-to-move, double-click & button reset.
// Run: node tests/caption-style-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const read = rel => fs.readFileSync(path.join(repo, rel), 'utf8');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
    if (cond) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + JSON.stringify(detail));
    }
}

function createHarness() {
    const winListeners = new Map();
    const sentMessages = [];
    const toasts = [];

    const makeStyle = () => {
        const props = new Map();
        return {
            cssText: '',
            position: 'static',
            display: '',
            bottom: '',
            transform: '',
            setProperty(k, v) { props.set(k, String(v)); },
            getPropertyValue(k) { return props.get(k) || ''; }
        };
    };

    const makeEl = (tag = 'div') => {
        const classes = new Set();
        const el = {
            tagName: tag,
            id: '',
            className: '',
            attrs: {},
            handlers: {},
            children: [],
            parent: null,
            isConnected: false,
            style: makeStyle(),
            classList: {
                add: c => classes.add(c),
                remove: c => classes.delete(c),
                contains: c => classes.has(c)
            },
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
            remove() {
                el.isConnected = false;
                if (el.parent) {
                    const at = el.parent.children.indexOf(el);
                    if (at >= 0) el.parent.children.splice(at, 1);
                    el.parent = null;
                }
            },
            addEventListener(type, fn) {
                (el.handlers[type] = el.handlers[type] || []).push(fn);
            },
            removeEventListener(type, fn) {
                const list = el.handlers[type];
                if (!list) return;
                const at = list.indexOf(fn);
                if (at >= 0) list.splice(at, 1);
            },
            dispatch(type, ev = {}) {
                for (const fn of (el.handlers[type] || [])) fn(ev);
            },
            getBoundingClientRect() { return { width: 1000, height: 500 }; },
            attachShadow() { const root = makeEl('shadow'); el.shadow = root; return root; }
        };
        return el;
    };

    const moviePlayer = makeEl('div');
    const movieVideo = makeEl('video');
    movieVideo.currentTime = 1;
    movieVideo.playbackRate = 1;
    const head = makeEl('head');

    const document = {
        createElement: makeEl,
        getElementById(id) {
            if (id === 'movie_player') return moviePlayer;
            return null;
        },
        querySelector(sel) {
            if (sel.includes('video')) return movieVideo;
            return moviePlayer;
        },
        head,
        addEventListener() {}
    };

    const window = {
        location: { hostname: 'www.youtube.com', pathname: '/watch', href: 'https://www.youtube.com/watch?v=test1' },
        navigator: { language: 'ja' },
        localStorage: { getItem: () => null },
        getComputedStyle: el => el.style,
        document,
        URL,
        setInterval: () => 1,
        clearInterval: () => {},
        addEventListener(type, fn) {
            if (!winListeners.has(type)) winListeners.set(type, []);
            winListeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
            const list = winListeners.get(type);
            if (!list) return;
            const at = list.indexOf(fn);
            if (at >= 0) list.splice(at, 1);
        },
        dispatchWin(type, ev = {}) {
            for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
        },
        LctCaptionParser: {
            normalizeLangCode: code => (code ? String(code).split('-')[0].toLowerCase() : ''),
            pickTrack: tracks => tracks[0] || null,
            findCue: cues => cues[0] || null
        },
        LctCaptionFetcher: {
            loadCues: async () => [{ startMs: 0, endMs: 5000, text: 'Hello world' }]
        },
        LctBridge: {
            send: async (msg) => {
                sentMessages.push(msg);
                if (msg.type === 'GET_PLAYER_CAPTIONS') {
                    return { tracks: [{ languageCode: 'en', baseUrl: 'https://example.test/t' }], defaultAudioLanguage: 'en', videoId: 'test1' };
                }
                if (msg.type === 'TRANSLATE') {
                    return { translations: [{ id: 1, text: 'こんにちは世界' }] };
                }
                return { ok: true };
            },
            toast: text => toasts.push(text)
        },
        console: { log() {}, warn() {}, error() {} }
    };
    window.window = window;

    const ctx = vm.createContext(window);
    vm.runInContext(read('translate-client.js'), ctx, { filename: 'translate-client.js' });
    vm.runInContext(read('captions/session.js'), ctx, { filename: 'captions/session.js' });

    return {
        api: ctx.LctCaptionSession,
        moviePlayer,
        sentMessages,
        toasts,
        dispatchWin: window.dispatchWin,
        winListeners
    };
}

console.log('1. Style clamping & CSS application:');
{
    const h = createHarness();
    await h.api.enable('ja');
    const host = h.moviePlayer.children[0];
    const wrap = host.shadow.children[1];

    const s1 = h.api.setStyle({ fontScale: 140, bgOpacity: 50, offsetX: 12.5, offsetY: 20 });
    check('setStyle stores valid values',
        s1.fontScale === 140 && s1.bgOpacity === 50 && s1.offsetX === 12.5 && s1.offsetY === 20, s1);
    check('overlay host applies bottom offset and translateX',
        host.style.bottom === 'calc(8% + 20%)' && host.style.transform === 'translateX(12.5%)',
        { bottom: host.style.bottom, transform: host.style.transform });
    check('overlay wrap applies CSS custom properties for scale and opacity',
        wrap.style.getPropertyValue('--lct-caption-scale') === '1.40' &&
        wrap.style.getPropertyValue('--lct-caption-bg') === 'rgba(0,0,0,0.50)',
        { scale: wrap.style.getPropertyValue('--lct-caption-scale'), bg: wrap.style.getPropertyValue('--lct-caption-bg') });

    const s2 = h.api.setStyle({ fontScale: 999, bgOpacity: -20, offsetX: 90, offsetY: -50 });
    check('setStyle clamps out-of-range values safely',
        s2.fontScale === 180 && s2.bgOpacity === 0 && s2.offsetX === 45 && s2.offsetY === -6, s2);
}

console.log('2. Drag-to-move & persistence:');
{
    const h = createHarness();
    await h.api.enable('ja');
    const host = h.moviePlayer.children[0];
    const wrap = host.shadow.children[1];

    // Tiny jitter (< 3px) does not persist
    const beforeCount = h.sentMessages.length;
    wrap.dispatch('mousedown', { button: 0, clientX: 500, clientY: 400, preventDefault() {}, stopPropagation() {} });
    h.dispatchWin('mousemove', { clientX: 501, clientY: 401 });
    h.dispatchWin('mouseup', {});
    check('sub-3px click jitter does not move or save position',
        h.api.getStyle().offsetX === 0 && h.api.getStyle().offsetY === 0 && h.sentMessages.length === beforeCount);

    // Real drag: +100px right (10% of 1000px), -50px up (+10% of 500px)
    wrap.dispatch('mousedown', { button: 0, clientX: 500, clientY: 400, preventDefault() {}, stopPropagation() {} });
    h.dispatchWin('mousemove', { clientX: 600, clientY: 350 });
    check('dragging adds .dragging class and updates offset proportionally',
        wrap.classList.contains('dragging') && h.api.getStyle().offsetX === 10 && h.api.getStyle().offsetY === 10,
        h.api.getStyle());
    h.dispatchWin('mouseup', {});
    const saveMsg = h.sentMessages.find(m => m.type === 'SAVE_SETTINGS');
    check('mouseup clears .dragging and persists offset via SAVE_SETTINGS',
        !wrap.classList.contains('dragging') &&
        saveMsg && saveMsg.settings.youtubeCaptionOffsetX === 10 && saveMsg.settings.youtubeCaptionOffsetY === 10,
        saveMsg);
    check('window drag listeners are cleaned up after mouseup',
        (h.winListeners.get('mousemove') || []).length === 0 && (h.winListeners.get('mouseup') || []).length === 0);
}

console.log('3. Double-click & programmatic position reset:');
{
    const h = createHarness();
    await h.api.enable('ja');
    const host = h.moviePlayer.children[0];
    const wrap = host.shadow.children[1];
    h.api.setStyle({ offsetX: 15, offsetY: 25 });

    wrap.dispatch('dblclick', { preventDefault() {}, stopPropagation() {} });
    const after = h.api.getStyle();
    check('double-click resets offsetX and offsetY to 0 and resets host style',
        after.offsetX === 0 && after.offsetY === 0 && host.style.bottom === '8%' && host.style.transform === '',
        { after, bottom: host.style.bottom, transform: host.style.transform });
    check('double-click persists reset and shows toast',
        h.sentMessages.some(m => m.type === 'SAVE_SETTINGS' && m.settings.youtubeCaptionOffsetX === 0 && m.settings.youtubeCaptionOffsetY === 0) &&
        h.toasts.length >= 2);

    h.api.setStyle({ offsetX: -10, offsetY: 12 });
    const savesBefore = h.sentMessages.filter(m => m.type === 'SAVE_SETTINGS').length;
    h.api.resetPosition({ persist: false, notify: false });
    const savesAfter = h.sentMessages.filter(m => m.type === 'SAVE_SETTINGS').length;
    check('resetPosition({ persist: false }) resets without extra SAVE_SETTINGS',
        h.api.getStyle().offsetX === 0 && h.api.getStyle().offsetY === 0 && savesAfter === savesBefore);
}

console.log('4. Popup HTML & i18n wiring:');
{
    const html = read('popup/popup.html');
    const i18n = read('popup/popup-i18n.js');
    for (const id of [
        'youtubeCaptionStyleControls',
        'youtubeCaptionFontScale',
        'youtubeCaptionFontScaleVal',
        'youtubeCaptionBgOpacity',
        'youtubeCaptionBgOpacityVal',
        'youtubeCaptionResetPos'
    ]) {
        check(`popup.html contains #${id}`, html.includes(`id="${id}"`));
    }
    for (const key of ['youtube.fontSize', 'youtube.bgOpacity', 'youtube.dragHint', 'youtube.resetPos', 'toast.youtubePosReset']) {
        const occurrences = i18n.split(`'${key}':`).length - 1;
        check(`popup-i18n.js defines ${key} in both en and ja`, occurrences === 2, occurrences);
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
