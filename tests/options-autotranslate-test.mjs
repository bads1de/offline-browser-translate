// Unit tests for options/autotranslate.js: hostname normalization, <all_urls>
// permission grant/revoke lifecycle, XSS-safe chip rendering, and storage sync.
// Run: node tests/options-autotranslate-test.mjs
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

function makeEl(tag = 'div') {
    const listeners = new Map();
    const children = [];
    return {
        tagName: tag.toUpperCase(),
        className: '',
        type: '',
        textContent: '',
        title: '',
        hidden: false,
        checked: false,
        children,
        append(...nodes) { children.push(...nodes); },
        appendChild(node) { children.push(node); return node; },
        replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        click() {
            for (const fn of listeners.get('click') || []) fn();
        }
    };
}

function createHarness({ grantPermission = true, initialSettings = {} } = {}) {
    let storageChangedListener = null;
    const permRequests = [];
    const permRemovals = [];
    const sentMessages = [];
    const persisted = [];
    const adoptedList = [];

    const elements = {
        neverLanguageList: makeEl('div'),
        neverSiteList: makeEl('div'),
        autoTranslateOptions: makeEl('div'),
        pdfAutoRedirect: makeEl('input'),
        youtubeCaptionAutoEnable: makeEl('input')
    };

    const ctx = {
        URL,
        Array,
        Object,
        String,
        Promise,
        elements,
        LANGUAGES: { en: 'English', ja: 'Japanese' },
        currentSettings: {
            floatingButton: false,
            hoverTranslateEnabled: false,
            autoTranslatePages: false,
            youtubeCaptionAutoEnable: false,
            composeTranslationEnabled: false,
            pdfAutoRedirect: false,
            imageTranslationEnabled: false,
            autoTranslateNeverLanguages: [],
            autoTranslateNeverSites: [],
            ...initialSettings
        },
        document: {
            createElement: (tag) => makeEl(tag),
            addEventListener() {}
        },
        browserAPI: {
            permissions: {
                async request(req) { permRequests.push(req); return grantPermission; },
                async remove(req) { permRemovals.push(req); return true; }
            },
            runtime: {
                async sendMessage(msg) { sentMessages.push(msg); return { ok: true }; }
            },
            storage: {
                onChanged: {
                    addListener(fn) { storageChangedListener = fn; }
                }
            }
        },
        async persistSettings(s) {
            persisted.push({ ...s });
            return { ...s };
        },
        adoptPersistedValues(obj) {
            adoptedList.push(obj);
        },
        t(key) { return key; }
    };
    vm.createContext(ctx);
    vm.runInContext(read('options/autotranslate.js'), ctx);

    return {
        ctx,
        elements,
        permRequests,
        permRemovals,
        sentMessages,
        persisted,
        adoptedList,
        fireStorageChange(changes, area = 'local') {
            if (storageChangedListener) storageChangedListener(changes, area);
        }
    };
}

console.log('1. normalizeSiteEntry:');
{
    const { ctx } = createHarness();
    check('normalizes bare domains with whitespace/uppercase',
        ctx.normalizeSiteEntry('  Docs.Example.TEST ') === 'docs.example.test');
    check('extracts hostname from full URLs and host:port/path inputs',
        ctx.normalizeSiteEntry('https://' + 'Sub.Example.TEST/foo/bar?q=1') === 'sub.example.test'
        && ctx.normalizeSiteEntry('api.example.test:8080/v1') === 'api.example.test');
    check('accepts localhost',
        ctx.normalizeSiteEntry('LOCALHOST') === 'localhost');
    check('rejects empty, single-label, and invalid entries',
        ctx.normalizeSiteEntry('') === ''
        && ctx.normalizeSiteEntry('intranet') === ''
        && ctx.normalizeSiteEntry('not a host') === ''
        && ctx.normalizeSiteEntry('http://' + '[bad') === '');
}

console.log('2. applyAllSitesFeature (<all_urls> grant & revoke lifecycle):');
{
    const hKeys = createHarness();
    const allSitesKeys = [
        'floatingButton', 'hoverTranslateEnabled', 'autoTranslatePages',
        'youtubeCaptionAutoEnable', 'composeTranslationEnabled',
        'pdfAutoRedirect', 'imageTranslationEnabled'
    ];
    check('hasAnyAllSitesFeature recognises every all-sites setting',
        allSitesKeys.every(key => hKeys.ctx.hasAnyAllSitesFeature({ [key]: true }))
        && hKeys.ctx.hasAnyAllSitesFeature({}) === false);

    const hDeny = createHarness({ grantPermission: false });
    const deniedOk = await hDeny.ctx.applyAllSitesFeature('floatingButton', true);
    check('applyAllSitesFeature returns false without persisting when permission is denied',
        deniedOk === false && hDeny.persisted.length === 0 && hDeny.sentMessages.length === 0);

    const h = createHarness({ grantPermission: true });
    const ok1 = await h.ctx.applyAllSitesFeature('floatingButton', true);
    const ok2 = await h.ctx.applyAllSitesFeature('hoverTranslateEnabled', true);
    check('enabling all-sites features requests <all_urls>, saves settings, and sends SYNC_CONTENT_SCRIPT',
        ok1 === true && ok2 === true
        && h.permRequests.length === 2
        && h.sentMessages.filter(m => m.type === 'SYNC_CONTENT_SCRIPT').length === 2);

    await h.ctx.applyAllSitesFeature('floatingButton', false);
    check('disabling one feature while another is still active keeps <all_urls> permission',
        h.permRemovals.length === 0 && h.ctx.currentSettings.floatingButton === false);

    await h.ctx.applyAllSitesFeature('hoverTranslateEnabled', false);
    check('disabling the last all-sites feature revokes <all_urls> permission',
        h.permRemovals.length === 1 && h.permRemovals[0].origins[0] === '<all_urls>');
}

console.log('3. renderChipList & renderAutoTranslateLists:');
{
    const h = createHarness({
        initialSettings: {
            autoTranslatePages: true,
            autoTranslateNeverLanguages: ['ja'],
            autoTranslateNeverSites: ['<b>evil.test</b>']
        }
    });
    h.ctx.renderAutoTranslateLists();

    const langChip = h.elements.neverLanguageList.children[0];
    const siteChip = h.elements.neverSiteList.children[0];
    check('renderChipList maps language labels and writes site values safely as textContent',
        langChip.children[0].textContent === 'Japanese'
        && siteChip.children[0].textContent === '<b>evil.test</b>'
        && h.elements.autoTranslateOptions.hidden === false);

    siteChip.children[1].click();
    await new Promise(r => setTimeout(r, 0));
    check('clicking remove button updates settings and renders empty placeholder',
        h.ctx.currentSettings.autoTranslateNeverSites.length === 0
        && h.elements.neverSiteList.children.length === 1
        && h.elements.neverSiteList.children[0].className === 'chip-empty');
}

console.log('4. storage.onChanged cross-tab synchronization:');
{
    const h = createHarness({ initialSettings: { autoTranslateNeverSites: ['a.test'] } });
    h.fireStorageChange({ settings: { newValue: { pdfAutoRedirect: true } } }, 'sync');
    check('storage.onChanged ignores non-local areas', h.adoptedList.length === 0);

    h.fireStorageChange({
        settings: {
            newValue: {
                pdfAutoRedirect: true,
                youtubeCaptionAutoEnable: true,
                autoTranslateNeverSites: ['a.test', 'b.test']
            }
        }
    }, 'local');
    check('storage.onChanged adopts external updates to pdfAutoRedirect, youtubeCaptionAutoEnable, and neverSites',
        h.ctx.currentSettings.pdfAutoRedirect === true
        && h.elements.pdfAutoRedirect.checked === true
        && h.ctx.currentSettings.youtubeCaptionAutoEnable === true
        && h.elements.youtubeCaptionAutoEnable.checked === true
        && h.ctx.currentSettings.autoTranslateNeverSites.length === 2
        && h.adoptedList.length === 1,
        { adopted: h.adoptedList, sites: h.ctx.currentSettings.autoTranslateNeverSites });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
