// Mail banner wiring: manifest content_scripts, settings key, options UI.
//
// The mail scripts are registered statically for Gmail/Outlook hosts only, so
// these checks pin the contract between manifest.json (where the scripts are
// declared), settings/defaults.js (where the default lives), and the options
// page (where the toggle is read and written).
//
// Run: node tests/mail-wiring-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { read } from './background-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');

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

// --- Manifest ---------------------------------------------------------------
const manifest = JSON.parse(read('manifest.json'));
const mailEntry = (manifest.content_scripts || []).find((entry) =>
    (entry.matches || []).some((m) => m.includes('mail.google.com')));
check('manifest declares a mail content_scripts entry', !!mailEntry);

const expectedMatches = [
    '*://mail.google.com/*',
    '*://outlook.live.com/*',
    '*://outlook.office.com/*',
    '*://outlook.office365.com/*',
    '*://outlook.cloud.microsoft/*'
];
check('manifest mail matches cover Gmail and all Outlook hosts',
    !!mailEntry && expectedMatches.every((m) => mailEntry.matches.includes(m)),
    mailEntry && mailEntry.matches);

const expectedScripts = [
    'translate-client.js',
    'mail/lang-detect.js',
    'mail/body-finder.js',
    'mail/gmail.js',
    'mail/outlook.js',
    'mail/session.js'
];
check('manifest mail scripts load in dependency order',
    !!mailEntry && JSON.stringify(mailEntry.js) === JSON.stringify(expectedScripts),
    mailEntry && mailEntry.js);

for (const file of expectedScripts) {
    check(`manifest mail script exists: ${file}`, fs.existsSync(path.join(repo, file)));
}

const allManifestMatches = (manifest.content_scripts || [])
    .flatMap((entry) => entry.matches || []);
check('no mail scripts leak to other hosts',
    allManifestMatches.every((m) => m.includes('mail.google.com') || m.includes('outlook.')),
    allManifestMatches);

// --- Settings ----------------------------------------------------------------
const defaultsSource = read('settings/defaults.js');
check('defaults defines mailBannerEnabled=false',
    /mailBannerEnabled:\s*false/.test(defaultsSource));

// --- Options page -------------------------------------------------------------
const optionsHtml = read('options/options.html');
check('options HTML contains #mailBannerEnabled', optionsHtml.includes('id="mailBannerEnabled"'));

const optionsJoined = ['options/options.js', 'options/autotranslate.js']
    .map((file) => read(file)).join('\n');
check('options reads currentSettings.mailBannerEnabled',
    optionsJoined.includes('currentSettings.mailBannerEnabled'));
check('options does not request all-sites permission for the mail toggle',
    !/applyAllSitesFeature\('mailBannerEnabled'/.test(optionsJoined));

// --- i18n ---------------------------------------------------------------------
const translations = vm.runInContext(
    read('options/i18n.js') + '\nOPTIONS_I18N;',
    vm.createContext({ i18nRegister() {}, i18nUse() {}, applyI18nStatic() {} })
);
for (const lang of ['en', 'ja']) {
    const missing = ['autoTranslate.mailTitle', 'autoTranslate.mailDesc',
        'toast.mailEnabled', 'toast.mailDisabled']
        .filter((key) => !translations[lang][key]);
    check(`${lang} options translations cover the mail banner UI`, missing.length === 0, missing.join(', '));
}

// --- Session defaults to inert while disabled ---------------------------------
const sessionSource = read('mail/session.js');
check('session stays inert without the setting',
    sessionSource.includes('settings.mailBannerEnabled')
    && sessionSource.includes('isEnabled'));
check('session loads settings via GET_SETTINGS',
    sessionSource.includes("type: 'GET_SETTINGS'"));
check('session translates through LctTranslateClient',
    sessionSource.includes('LctTranslateClient.translate'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
