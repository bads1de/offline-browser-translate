// Script list consistency tests.
//
// The same ordered lists are spelled out in several places, each of which
// must load the files in exactly the same order:
//
//   * manifest.json `background.scripts` (Firefox) vs the importScripts()
//     call in background/entry.js (Chrome service worker)
//   * `CONTENT_SCRIPTS` in background/content-injection.js (registered
//     content scripts) vs the copy in popup/popup.js (manual injection)
//
// The order matters: the worker modules and the content-script fragments
// build on globals installed by the files loaded before them. These copies
// used to be kept in sync by comments alone ("keep the two lists in sync");
// this test makes a drift a test failure instead of a runtime mystery.
//
// Run: node tests/scriptlists-test.mjs
import vm from 'node:vm';
import { backgroundFiles, contentFiles, read } from './background-source.mjs';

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

// ---------------------------------------------------------------------------
// Background: manifest `background.scripts` vs entry.js importScripts().
// entry.js itself is the service worker entry point, so it is the one file
// in the manifest list that importScripts does not load.
// ---------------------------------------------------------------------------

const manifestScripts = backgroundFiles();
const entrySource = read('background/entry.js');
const importLines = entrySource.match(/importScripts\(([\s\S]*?)\n\s*\);/);
check('entry.js has an importScripts call', !!importLines);

const importedScripts = importLines
    ? [...importLines[1].matchAll(/'(\/[^']+)'/g)].map(m => m[1].replace(/^\//, ''))
    : [];

const manifestWithoutEntry = manifestScripts.filter(file => file !== 'background/entry.js');
check('entry.js importScripts matches manifest background.scripts (same order)',
    JSON.stringify(importedScripts) === JSON.stringify(manifestWithoutEntry),
    { importedScripts, manifestWithoutEntry });

check('every manifest background script exists through the wiring lists',
    manifestWithoutEntry.every(file => importedScripts.includes(file)));

// ---------------------------------------------------------------------------
// Content scripts: background registration list vs popup injection list.
// The popup copy is root-absolute ('/compose/...') because it is passed to
// scripting.executeScript; normalize the leading slash away before comparing.
// ---------------------------------------------------------------------------

function popupContentScripts() {
    const source = read('popup/popup.js');
    const match = source.match(/const CONTENT_SCRIPTS = \[[\s\S]*?\n\];/);
    if (!match) throw new Error('CONTENT_SCRIPTS not found in popup/popup.js');
    return vm.runInContext(match[0] + '\nCONTENT_SCRIPTS;', vm.createContext({}));
}

const bgContentScripts = contentFiles();
const popupScripts = popupContentScripts().map(file => file.replace(/^\//, ''));

check('popup CONTENT_SCRIPTS matches background CONTENT_SCRIPTS (same order)',
    JSON.stringify(popupScripts) === JSON.stringify(bgContentScripts),
    { popupScripts, bgContentScripts });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
