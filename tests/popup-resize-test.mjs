// Unit tests for popup/resize.js: saved size restore with clamping,
// rAF-throttled pointer drag resizing, and localStorage persistence.
// Run: node tests/popup-resize-test.mjs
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

function createHarness({ hasHandle = true, initialStorage = {}, offsetWidth = 380, offsetHeight = 420 } = {}) {
    const store = new Map(Object.entries(initialStorage));
    const docListeners = new Map();
    const handleListeners = new Map();
    const rafQueue = [];
    const classes = new Set();
    let capturedPointerId = null;

    const handle = {
        classList: {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c)
        },
        setPointerCapture(id) { capturedPointerId = id; },
        addEventListener(type, fn) {
            if (!handleListeners.has(type)) handleListeners.set(type, []);
            handleListeners.get(type).push(fn);
        },
        dispatch(type, ev = {}) {
            const e = { preventDefault() {}, ...ev };
            for (const fn of handleListeners.get(type) || []) fn(e);
        }
    };

    const body = {
        style: { width: '', height: '' },
        get offsetWidth() { return parseInt(this.style.width, 10) || offsetWidth; },
        get offsetHeight() { return parseInt(this.style.height, 10) || offsetHeight; }
    };

    const ctx = {
        Math,
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v))
        },
        requestAnimationFrame(fn) {
            rafQueue.push(fn);
            return rafQueue.length;
        },
        document: {
            body,
            querySelector(sel) { return sel === '.resize-handle' && hasHandle ? handle : null; },
            addEventListener(type, fn) {
                if (!docListeners.has(type)) docListeners.set(type, []);
                docListeners.get(type).push(fn);
            }
        }
    };
    vm.createContext(ctx);
    vm.runInContext(read('popup/resize.js'), ctx);

    for (const fn of docListeners.get('DOMContentLoaded') || []) fn();

    return {
        handle,
        body,
        store,
        rafQueue,
        getCapturedPointerId: () => capturedPointerId,
        flushRaf() {
            while (rafQueue.length) rafQueue.shift()();
        }
    };
}

console.log('1. Restore saved size with MIN/MAX clamping & missing handle safety:');
{
    const hNoHandle = createHarness({ hasHandle: false, initialStorage: { popupWidth: '500' } });
    check('safely no-ops when .resize-handle is absent', hNoHandle.body.style.width === '');

    const hClampLow = createHarness({ initialStorage: { popupWidth: '100', popupHeight: '50' } });
    check('clamps restored size up to MIN_W=260 and MIN_H=280',
        hClampLow.body.style.width === '260px' && hClampLow.body.style.height === '280px',
        hClampLow.body.style);

    const hClampHigh = createHarness({ initialStorage: { popupWidth: '9999', popupHeight: '600' } });
    check('clamps restored width down to MAX_W=720 while preserving valid height',
        hClampHigh.body.style.width === '720px' && hClampHigh.body.style.height === '600px',
        hClampHigh.body.style);
}

console.log('2. Pointer drag, rAF throttling, clamping, and persistence:');
{
    const h = createHarness({ offsetWidth: 400, offsetHeight: 400 });

    // pointermove before pointerdown is ignored
    h.handle.dispatch('pointermove', { clientX: 50, clientY: 500 });
    check('ignores pointermove when not dragging', h.rafQueue.length === 0);

    // Start dragging from (100, 100)
    h.handle.dispatch('pointerdown', { clientX: 100, clientY: 100, pointerId: 7 });
    check('pointerdown captures pointer and adds dragging class',
        h.getCapturedPointerId() === 7 && h.handle.classList.contains('dragging'));

    // Two rapid pointermoves coalesce into a single rAF callback using the latest coordinates
    h.handle.dispatch('pointermove', { clientX: 80, clientY: 120 }); // w=420, h=420
    h.handle.dispatch('pointermove', { clientX: 0, clientY: 200 });  // w=500, h=500
    check('multiple pointermoves before rAF coalesce into one scheduled frame',
        h.rafQueue.length === 1);

    h.flushRaf();
    check('rAF commits latest computed dimensions to body.style',
        h.body.style.width === '500px' && h.body.style.height === '500px', h.body.style);

    // Extreme drag clamps to MAX_W=720 and MIN_H=280
    h.handle.dispatch('pointermove', { clientX: -1000, clientY: -500 });
    h.flushRaf();
    check('drag clamps width to MAX_W=720 and height to MIN_H=280',
        h.body.style.width === '720px' && h.body.style.height === '280px', h.body.style);

    // pointerup stops drag and persists final size to localStorage
    h.handle.dispatch('pointerup');
    check('pointerup removes dragging class and saves width/height to localStorage',
        !h.handle.classList.contains('dragging')
        && h.store.get('popupWidth') === '720'
        && h.store.get('popupHeight') === '280',
        { w: h.store.get('popupWidth'), h: h.store.get('popupHeight') });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
