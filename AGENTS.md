# AGENTS.md

Locallate (Local LLM Translator) is a Manifest V3 browser extension (Firefox 109+ / Chrome) that translates web pages, selections, compose fields, PDFs, images, Gmail/Outlook messages, and YouTube captions with local LLM servers only. The repo root is `offline-browser-translate/` (branch `main`); run every command below from this directory.

## Repository map

- `background/` — service worker / event page. `entry.js` imports everything in order; `messages.js` is the `runtime.onMessage` router; `provider-calls.js` holds the low-level Ollama/OpenAI-compatible HTTP calls, OCR request builder, and localhost guard (`LctBgProviderCalls`); `translate.js` runs the translation pipeline (batching, partials, cache, glossary); `providers.js`, `settings-store.js`, `glossary.js`, `glossary-candidates.js`, `prompt.js`, `content-injection.js`, `captions-bridge.js`, `pdf-bridge.js`, `pdf-redirect.js`, `image-bridge.js`, `lifecycle.js`, `core.js`.
- `cache/` — translation cache. `store.js` owns the IndexedDB schema/connection (`LctCacheStore`, v1→v2 upgrade and `lastHitAt` backfill, loaded first); `cache.js` owns the memory tier, adaptive admission, LRU/decay trimming, session stats, and the public `cache*` API.
- `content/` — page-side injected scripts. `core.js`, `text-extract.js` (shared normalized block text extraction), `dom.js`, `selection-dom.js` (selection range/partial-node helpers), `widget.js`, `page.js`, `messages.js`, `selection.js`, `hover.js`, `image-overlay.js` (overlay UI/rendering), `image.js` (image OCR + translation flow), `captions.js`, `startup.js`.
- `compose/` — focused-field translation (policy, session, split, textarea, contenteditable, UI, controller). `captions/` — YouTube caption fetch/parse/session. `mail/` — `body-finder.js` shared finder scaffold + Gmail/Outlook finders and shared mail-banner session (manifest `content_scripts`, mail hosts only; loaded as translate-client → lang-detect → body-finder → gmail → outlook → session).
- Extension pages: `popup/`, `options/` (picker/model-loader script `pickers.js` loaded right after `options.js`, then feature modules `prompts.js`, `glossary.js`, `cache.js`, `autotranslate.js`, `events.js`), `translator/` (with whole-file translation modules `file-formats.js`, `file-store.js`, `file-runner.js`, `file-ui.js`), `pdf/viewer.*` (classic helpers `navigation.js`, `sidebar.js`, `search.js`, `ocr-viewer.js`, `renderer.js`, `translate-runner.js`, `export.js` configured by the ES-module `viewer.js`).
- Shared page UI lives only in `components/` (`picker.js`, `toast.js`, `provider-status.js`) because multiple extension pages load it; keep feature-specific UI in that feature's folder. Popup-only tab/content-ready helpers live in `popup/tab-helpers.js`.
- Root shared scripts: `languages.js`, `hash.js`, `i18n.js`, `provider-transport.js`, `translate-client.js`, `prompt-templates.js` (built-in prompt templates shared by the background worker and Options); `settings/defaults.js` + `settings/client.js`. `pdf/paragraphs.js`, `pdf/ocr.js`, and `pdf/pdf-store.js` are dual-context (PDF viewer and background worker).
- `tests/`, `docs/` (feature requirement specs), `tools/`, `vendor/pdfjs/` (prebuilt Mozilla pdf.js), `icons/`, `assets/`.

## No build, classic scripts

- There is no `package.json`, bundler, linter, typecheck, or CI. Shipped code is plain JavaScript loaded unpacked; Node/Python are only for tests and tools.
- Shipped files are **not ES modules** — no `import`/`export`. Each execution context (background worker, content script, extension page) shares one global scope loaded in explicit order.
- Newer modules are IIFEs exposing a namespace (`LctBgCore`, `LctCacheStore`, `LctPdfOcr`, `LctTranslateClient`, ...). Extension pages use bare globals shared by sibling scripts (`elements`, `currentSettings`, `t`, `browserAPI`, `showToast`, ...).
- Top-level `let`/`const` in one classic script are visible to later scripts in the same context, but are not properties of `window`/`self`; keep shared state declared once and document new cross-file globals.
- Extension-page CSP is `script-src 'self'`: never add inline scripts or `eval` to HTML pages.

## Script lists that must stay in sync (biggest footgun)

- The background worker's ordered file list exists twice: `manifest.json` → `background.scripts` (Firefox) and `background/entry.js` → `importScripts(...)` (Chrome service worker, root-absolute `/...` paths). Add/remove/move files in both, in the same position. Shared scripts come first (`settings/defaults.js`, `languages.js`, `cache/store.js`, `cache/cache.js`, `hash.js`, `provider-transport.js`, `prompt-templates.js`, `pdf/*`), then `background/*` modules.
- Injected content scripts are duplicated too: `CONTENT_SCRIPTS` in `background/content-injection.js` and its copy in `popup/popup.js`. Order is load-bearing: `translate-client.js` → `hash.js` → `pdf/ocr.js` → `compose/*` → `content/*` (`core` → `text-extract` → `dom` → `selection-dom` → `widget` → `page` → `messages` → `selection` → `hover` → `image-overlay` → `image` → `captions` → `startup`) → `captions/*`. `content/image-overlay.js` must load before `content/image.js`. The manifest `content_scripts` list for Gmail/Outlook mail hosts is separate and static.
- Each extension page lists its scripts via `<script src>` in its HTML in dependency order (`settings/defaults.js`, `settings/client.js`, `shared i18n/components`, page dictionary, page scripts, feature modules, `events.js`). Verify every `src` resolves to a real file when adding, renaming, or moving a file.
- Tests guard these lists (`tests/scriptlists-test.mjs`, `tests/compose-wiring-test.mjs`, `tests/no-undef-test.mjs`) — run them after any move/rename or new global.

## Settings, cache, and i18n

- A new setting key defaults **only** in `settings/defaults.js` (`DEFAULT_SETTINGS`). The background answers `GET_SETTINGS`; pages go through `settings/client.js`, which sends only the changed patch — never send a full `SAVE_SETTINGS` from a page. `tests/settings-keys-test.mjs` fails on read-but-undefined or defined-but-unread keys (its `SCRIPTS` list may need a new reader file).
- Cache modes (`settings.cacheMode`): `off`, `session` (strictly in-memory; never opens or writes IndexedDB), `persistent`. `settings.cacheAdmissionMode` defaults to `adaptive`: first-hit translations stay in memory (`cold`) and are promoted to IndexedDB (`hot`) on the 2nd hit or 2+ domains; segments longer than 600 chars stay memory-only. `all` persists short texts on first hit. Background messages are `CACHE_STATS`, `CACHE_COUNT`, `CACHE_LIST`, `CACHE_DELETE`, `CLEAR_CACHE`, `CACHE_BACKEND`; Options cache UI lives in `options/cache.js`.
- i18n: root `i18n.js` is the shared core; each page owns an en+ja dictionary (`options/i18n.js`, `popup/popup-i18n.js`, `translator/i18n.js`). Static HTML uses `data-i18n*` attributes; runtime strings use `t('ns.key')`. A shared component calling `t()` needs its keys in **every** consumer page's dictionary, in both languages (e.g. `picker.*` in options and popup).

## Tests and tooling

- No test runner: run one Node suite with `node tests/<name>.mjs`. Unit suites are browser-free/offline (`node:vm` + shims; loaders in `tests/background-source.mjs`, PDF fixtures in `tests/pdf-fixture.mjs` / `tests/fixtures/`), print pass/fail counts, and exit nonzero on failure. Wiring tests often grep joined sources from the manifest script lists, so moves can break them indirectly.
- Run all Node unit suites on Windows (PowerShell; the README bash loop will not run in pwsh):

  ```powershell
  $failed = @()
  Get-ChildItem tests -Filter *.mjs | Where-Object { $_.Name -notmatch 'source|fixture' } | ForEach-Object {
    node $_.FullName | Out-Null
    if ($LASTEXITCODE -ne 0) { $failed += $_.Name }
  }
  if ($failed.Count -gt 0) { Write-Output ("FAILED: " + ($failed -join ', ')); exit 1 }
  Write-Output "ALL UNIT SUITES PASSED"
  ```

- Playwright end-to-end suite (headless Chromium, fully offline with embedded mock LLM/fixture servers):

  ```powershell
  python tests/e2e/run-e2e.py
  ```

  Requires Python 3 + `playwright`. Covers extension load, options/translator pages, page + bilingual translation, image translation (OCR, overlay, Escape, OCR cache reuse), PDF viewer (text PDF, scanned-PDF OCR, OCR cache/failure retry, navigation/search/sidebar/exports), popup, auto-translate, compose, cache/glossary (adaptive cache, browser UI, stats bar, clear confirmation), hover/selection, providers/errors, Gmail + Outlook mail banners, and YouTube captions. Env: `E2E_HEADED=1` for a visible browser, `E2E_BROWSER=<path>` to override Chromium. Keep new e2e checks in the same mock-server style; do not require external services.
- Mock LLM for manual use: `node tools/mock-llm-server.mjs` (default `http://127.0.0.1:9101`, env `MOCK_LLM_PORT` / `MOCK_LLM_DELAY_MS`), then point the LMStudio/OpenAI-compatible URL at it. `tools/bench-server-concurrency.mjs` is a concurrency benchmark helper.
- After file moves/renames, new shared globals, or UI/script-order changes, run at least `tests/scriptlists-test.mjs`, `tests/no-undef-test.mjs`, the touched area's wiring/unit tests, then the full unit loop; run the Playwright e2e as well when browser behavior or UI changed.
- Keep new tests browser-free and offline for the Node suites; stub browser APIs/DOM in the vm context. For cross-file globals, either declare properly or add the name to the allowlist in `tests/no-undef-test.mjs` with a comment naming the providing script.

## Manual loading and debugging

- Firefox / Mullvad Browser: `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → select `manifest.json`.
- Chrome / Chromium: `chrome://extensions` → Developer mode → Load unpacked → select this folder.
- Debug logging: Options → "Enable debug logging", then inspect the extension's service worker/background page or content script from the browser devtools.

## Gotchas and conventions

- Trust `manifest.json`, `background/entry.js`, `CONTENT_SCRIPTS`, and HTML `<script>` tags over `README.md`'s File Structure tree (it predates `mail/`, `translator/`, PDF OCR, and the `components/` move). Feature specs live in `docs/*-requirements.md` and `docs/ollama-cors-setup.md`; they may reference historical paths (e.g. `cache.js` before the `cache/` split).
- Style tokens are per-page CSS (`popup/popup.css`, `options/options.css`, `translator/translator.css`, `pdf/viewer.css`); the accent is crimson (`--accent: #D64560`; `pdf/viewer.css` also uses `#A62B42`). Ignore any older gold-palette design note.
- `vendor/pdfjs/` is prebuilt Mozilla pdf.js (Apache-2.0): replace wholesale, never hand-edit. `tests/pdf-extract-test.mjs` runs the real vendored build.
- Privacy invariant: endpoints are localhost LLM servers only (Ollama `:11434`, LMStudio/OpenAI-compatible `:1234` or custom). `host_permissions` is localhost-only; `<all_urls>` is optional and runtime-granted for page-wide features. Do not add remote endpoints or analytics.
- Git: commit or push only when explicitly asked. Commit subjects follow `<emoji> <type>(<scope>): <Japanese summary>` (e.g. `✨ feat(pdf): ...`, `🐛 fix: ...`, `♻️ refactor: ...`, `✅ test: ...`, `📝 docs: ...`) with a bullet body explaining why; do not add author/co-author trailers.
