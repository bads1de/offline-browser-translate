<h1 align="center">
  <img src="assets/logo.png" width="48" valign="middle"> Locallate
</h1>

**🌐 [日本語版 README はこちら](README.ja.md)**

A privacy-focused browser extension that translates web pages using local LLMs — via Ollama, LMStudio, or any OpenAI-compatible server such as llama.cpp's `llama-server`. **Your data never leaves your machine.**

[![Get the Add-on](https://extensionworkshop.com/assets/img/documentation/publish/get-the-addon-178x60px.dad84b42.png)](https://addons.mozilla.org/en-GB/firefox/addon/local-llm-translator/)

## Features

- 🔒 **100% Private** - All translations happen on your local machine, via Ollama / LMStudio / llama.cpp
- 🦙 **You run the model** - Install a local LLM server once, load a translation-capable model, and translate — llama.cpp's `llama-server`, Ollama, or LMStudio all work
- 🎯 **Smart Prioritization** - Visible content and headings are translated first
- 🌍 **Many Languages** - Supports many many languages :3
- ⚡ **Translation Cache** - Optional: translate identical text once and reuse it (great for forums). Off by default; stored locally with session-only or adaptive persistent mode (promoting repeated phrases to IndexedDB), plus an in-Options cache browser with hit-count sorting, domain search, partial deletion, and one-click glossary quick-fixes
- 📖 **Glossary** - Force consistent translations for proper nouns and UI labels via a user-supplied dictionary, with opt-in automatic term suggestions, per-domain prioritization, and unused-term pruning
- 🚀 **Auto-Translate** - Optional: translate foreign-language pages the moment they load, with per-language and per-site exclusions
- 🖼️ **Image Translation (right-click)** - Right-click an image to OCR it and overlay the translation on the page (with original toggle, bilingual panel switch, copy, `object-fit` alignment, and session OCR cache)
- 🖱️ **Hover Paragraph Translation** - Optional: hover over any paragraph and tap `Ctrl` (configurable to `Alt` / `Shift`) to toggle a bilingual translation below it, re-tap while loading to cancel, or press `Esc` / Restore Original to clear all
- 📄 **Bilingual Page Translation** - Optional: enable **Bilingual page translation** in Settings → Web Translation to display translations beneath each original paragraph, heading, or list item instead of replacing text in place, with selectable display styles (Default / Subtle / High contrast)
- 📚 **Whole-File & Large PDF Book Translation** - Upload `.srt`, `.vtt`, `.md`, `.txt`, or `.pdf` files in the Translator page's **File translation** tab with structure preservation, page/cue/paragraph range selection, bilingual export (`.srt`/`.vtt`/`.md`/`.txt`/`.html`), and IndexedDB pause/resume. The PDF viewer also supports up to 250MB PDFs, page ranges, automatic progress saving/resume, and Markdown/HTML export

## Requirements

Run one of these locally:

- **[Ollama](https://ollama.ai/)** (default: `http://localhost:11434`)
- **[LMStudio](https://lmstudio.ai/)** (default: `http://localhost:1234`)
- **Any OpenAI-compatible server** — [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server`, [vLLM](https://github.com/vllm-project/vllm), etc. Put the server's base URL (e.g. `http://localhost:8080`) in the **LMStudio / OpenAI-compatible URL** field; a trailing `/v1` is tolerated and stripped automatically. The easiest local option: [Llama Windows (llama.app)](https://llama.app/) serves the same OpenAI-compatible API; enter `http://127.0.0.1:9931` (its default port) in the **LMStudio / OpenAI-compatible URL** field

With a translation-capable model loaded (e.g. `pfnet/plamo-3-translate-0.8b-GGUF` via llama.cpp, `TranslateGemma`, `tencent.hunyuan-mt`, `qwen3`, etc.), pick **Auto-detect** as the Provider — it finds whichever of the two endpoints above is running.

## Installation

### Firefox / Mullvad Browser

1. Go to `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on**
3. Select the `manifest.json` file

For AMO (Firefox Add-ons) submission, zip the extension folder and use its existing `manifest.json` — it ships with the gecko settings Firefox expects. The extension uses no Chrome-only APIs, so the same package loads in Chrome/Edge and Firefox.

### Chrome / Chromium
1. Go to `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select the extension folder

> **No build needed.** The extension ships as plain vanilla JavaScript — no Node.js, npm, bundler, or Docker required.

**Coming Soon:** Extension in Chrome Web Store

## Preview

<p align="center">
  <img src="assets/translating.png" width="600" alt="Extension Screenshot">
</p>

## Usage

1. Click the extension icon
2. Select a model from the dropdown
3. Choose your target language (enable **Bilingual page translation** in Settings → Web Translation if you want to keep the original text alongside each translation)
4. Click **Translate Page**

The extension will:
- Extract all visible text from the page
- Prioritize headings and visible content
- Translate in batches with progress percentage (in-place replacement or side-by-side bilingual blocks)
- Auto-translate new content (infinite scroll)

## Keyboard Shortcuts

| Action | Shortcut |
|--------|----------|
| Translate the page, or put the original back | `Alt+A` |
| Switch between translated and original text | `Alt+B` |
| Translate the selection | `Alt+S` |
| Translate the text in the focused field (Compose Translation) | `Alt+T` |

- **Alt+B needs something to switch to.** Until the page has been translated there is no cached translation to restore, so the shortcut starts a translation run instead of doing nothing.
- **Alt+T needs Compose Translation enabled** (Options → Compose Translation) and the caret already in a field. Empty, over-long, sensitive, and unsupported drafts report the reason in a toast.
- **Changing them.** Chrome/Edge: `chrome://extensions/shortcuts`. Firefox: `about:addons` → the extension → **Manage Extension Shortcuts**. Firefox may leave a default unassigned when it clashes with a browser shortcut; assign it there.
- The same actions are still in the popup and the right-click menu.

## Privacy

This extension is designed to be privacy-focused:

- ✅ Only connects to `localhost` - no external network requests, ever
- ✅ No analytics or tracking
- ✅ No data collection
- ✅ Minimal permissions: `localhost` access by default, with all-site access requested only for page-wide features such as auto-translate or compose translation
- ✅ The translation cache is **off by default**. When enabled it is stored **locally** (in memory, or IndexedDB for the persistent mode) and never leaves your machine; it can be set to clear on browser close, turned off, or cleared at any time

## Settings

Open the full **Settings** page (the gear icon in the popup header) to configure:

| Setting | Description |
|---------|-------------|
| Provider | Auto-detect, Ollama only, or LMStudio / OpenAI-compatible only |
| URLs | Custom endpoints for Ollama/LMStudio |
| Max tokens/items per batch | Control batch sizes |
| Temperature | Model creativity (lower = more consistent) |
| Request Format (*work in progress*) | Default JSON, Hunyuan-MT, Simple, or Custom |
| Show Glow | Toggle visual indicator on translated text |
| Cache translations | Reuse stored translations for identical text — *off* (default), *until browser close*, or *across sessions*; includes **Browse cache** (search, paginate, delete individual/shown entries, register to Glossary) and **Clear cache** |
| Automatically translate pages | Translate foreign-language pages on load, with never-lists for languages and sites — *off* by default |
| Compose translation | Preview and replace translations directly in input fields — *off* by default |

## Auto-Translate

By default nothing is translated until you ask for it. Turn on **Options → Auto-Translate → Automatically translate pages** and a page is instead translated as soon as it loads, whenever it declares a language other than your target language.

- **Undeclared pages are left alone.** The language is read from the page's `lang` attribute (or a `content-language` meta tag). Pages that declare nothing are skipped rather than guessed at — a wrong guess would spend real inference time making a page you can already read worse.
- **Only top-level pages.** Iframes are skipped, so ads and embedded widgets don't multiply the request count.
- **Escape hatches while it runs.** A small bar appears in the corner with **Stop** (halt and put the original text back) and **Never on this site** (same, plus adds the site to the exclusion list).
- **Exclusions.** Keep a list of languages you already read, and a list of sites to leave alone. Site entries cover subdomains, so `example.com` also excludes `news.example.com`.

This needs permission to run on all websites, since the extension has to be present on a page before you have asked for anything. Bear in mind that every page you open now costs a full translation run on your own hardware.

## Compose Translation

Turn on **Options → Compose Translation**, choose source and target languages, then focus an input field. A small translate icon appears at the field's upper-right edge.

1. Write your draft and click the translate icon.
2. Review the translation in the preview, then choose **Replace** to update the draft in place.
3. Keep editing, or click the undo button to restore the previous draft.

- **Manual only.** Draft text is sent to your local LLM only when you click the translate button; typing never sends it automatically.
- **Scope.** Textareas and plain-text `contenteditable` fields are supported. Rich-text editors are left untouched and offer a copy-only fallback.
- **Long drafts.** Drafts longer than 3,000 Unicode code points are split on paragraph, line, sentence, and word boundaries, then translated chunk by chunk (up to 12,000 code points total). The panel shows progress such as `Translating… 2/3`, and editing mid-way stops the remaining chunks. Undo is one level and is disabled after you edit the replacement again.
- **Safety.** Password, OTP, payment, and other sensitive-looking fields, plus hidden, disabled, and read-only fields, are excluded.
- **Cache.** Existing translation-cache settings apply; with persistent caching enabled, translated drafts may be stored locally in IndexedDB.

See [docs/compose-translation-requirements.md](docs/compose-translation-requirements.md) for the full specification.

## Translation Cache

To avoid re-translating the same text over and over (forum boilerplate, menus, usernames, repeated phrases), translations can be cached locally and reused — both later on the same page and across other pages. It is **off by default**; enable it in Options.

- **Modes (Options → Translation Cache):**
  - **Don't cache** (default) — every segment is translated fresh.
  - **Until I close the browser** — cache speeds things up while you browse, then is wiped on the next browser start. Kept in memory, so nothing translation-related lingers on disk between sessions. Works in every browser.
  - **Keep across sessions** — cache persists on disk (IndexedDB) until you clear it. Best for repeatedly visiting the same sites. Hardened browsers that block IndexedDB (e.g. Mullvad/Tor-based Firefox) disable this option automatically and fall back to the in-memory session cache.
- **What's cached:** the translated output for each source text segment, stored locally (in memory, or IndexedDB for the persistent mode) — nothing is uploaded.
- **How it's keyed:** by the source text plus everything that determines the model's output — model, source & target language, request format, prompt template, structured-output mode, and temperature. Changing any of these yields fresh translations instead of stale cached ones, so the cache never serves output that wouldn't match your current settings.
- **De-duplication:** within a single page, identical strings are translated only once and the result is reused for every occurrence (this happens regardless of cache mode).
- **Adaptive persistence (Options → Translation Cache):** in persistent mode, **Adaptive (recommended)** keeps first-seen text in memory and promotes phrases that repeat across visits or sites (up to 600 chars) to IndexedDB, while **Save all** writes every entry immediately. Only hostnames are stored (never URL paths or query strings). When the cache reaches its cap, entries untouched for 60+ days and low-hit entries are evicted first.
- **Browse, search, partial delete & glossary quick-fix:** click **Browse cache** in Options to inspect stored entries sorted by newest or hit count (`×N`), filter by source text, translation, model, language code, or domain (with a scan-limit hint when searching over 20,000 entries), delete single or shown entries, or click **+ Glossary** to pin a corrected translation while dropping only that stale cache entry.
- **Clearing:** use **Clear cache** to wipe it at any time (the button shows the current entry count).

See [docs/adaptive-cache-requirements.md](docs/adaptive-cache-requirements.md) for the adaptive cache and glossary learning design.

## Glossary

Load a TSV dictionary (Options → Glossary) to pin translations for specific terms. Each line is `source<TAB>translation`; leave the second column empty to keep the term untranslated. Matching is case-sensitive. A `#target: ja` line declares the language the glossary translates into — the glossary is then only applied when that target language is selected (recommended, since a glossary maps terms into one specific language).

It works at two levels:

- **Inside sentences** — glossary terms found in the text being translated are injected into the prompt as hard hints, so the model keeps proper nouns consistent (e.g. *The Companions* → *同胞団* everywhere). Only matching terms are sent, so a large dictionary is fine.
- **Whole segments** — when a segment consists *entirely* of a glossary term, the mapping is applied directly and the model is skipped. This is the reliable way to fix short context-free labels that small models mangle — e.g. add `About<TAB>概要` and the nav heading "About" always becomes "概要" instead of the broken "について".

Whole-segment matches take priority over the translation cache, and loading or clearing a glossary wipes the cache (the same source text now translates differently). Models with a fixed prompt format (TranslateGemma, Hunyuan-MT) only get the whole-segment treatment — injecting instruction blocks into their prompts corrupts their output.

- **Suggested terms (opt-in):** enable **Collect glossary candidates automatically** in Options → Glossary to detect frequently repeated short terms (3+ hits or 2+ sites) and inconsistent translations (translation drift). Candidates appear in a review queue where you can pick or edit a variant and batch-register or dismiss them — nothing is added to your Glossary without your approval.
- **Domain profiles & stale-term pruning:** local per-hostname usage stats (hostnames only) power two features in Options → Glossary: frequently matched terms for the current site are prioritized when a page hits more than 40 glossary entries, and terms unused for 60+ days are listed so you can review and prune them in bulk.

## File Structure

```
├── manifest.json          # Extension manifest (MV3)
├── translate-client.js    # Shared TRANSLATE protocol client (content, pages, PDF viewer)
├── languages.js           # Language list, request-format detection, permission patterns
├── provider-transport.js  # Shared provider HTTP transport
├── prompt-templates.js    # Built-in prompt templates shared by background + Options
├── hash.js                # Shared cyrb53 hash
├── i18n.js                # Shared i18n core (page dictionaries live with each page)
├── settings/
│   ├── defaults.js        # DEFAULT_SETTINGS, the single source of truth
│   └── client.js          # Settings load/diff/save helper shared by the pages
├── cache/                 # Translation cache (background worker)
│   ├── store.js           # IndexedDB schema/connection + v1→v2 migration (LctCacheStore)
│   └── cache.js           # Memory tier, adaptive admission, eviction, stats, cache* API
├── background/            # Background worker
│   ├── entry.js           # Entry point (imports the worker's files in order)
│   ├── core.js            # Browser API handle, debug/perf helpers
│   ├── providers.js       # Provider detection, model listing
│   ├── settings-store.js  # Cached settings
│   ├── glossary.js        # Glossary matching and prompt hints
│   ├── glossary-candidates.js # Opt-in term candidates, domain profiles, stale-term stats
│   ├── prompt.js          # Prompt templates, response parsing
│   ├── provider-calls.js  # Low-level Ollama/OpenAI HTTP calls, OCR request, localhost guard
│   ├── translate.js       # Translation pipeline, batching, cache, glossary
│   ├── content-injection.js # Content script registration, entry points
│   ├── captions-bridge.js # YouTube caption bridge
│   ├── pdf-bridge.js      # PDF probe/fetch
│   ├── pdf-redirect.js    # Optional PDF auto-redirect (opt-in, DNR)
│   ├── image-bridge.js    # Image fetch/data-URL helper for image translation
│   ├── messages.js        # Runtime message router
│   └── lifecycle.js       # Install, context menu, shortcuts
├── content/               # Injected page-script fragments (loaded in order)
│   ├── core.js            # Bootstrap, compose wiring, settings listener
│   ├── text-extract.js    # Shared normalized block text extraction
│   ├── dom.js             # Text extraction, sentence splitting, replacement
│   ├── selection-dom.js   # Selection ranges, Shadow DOM, partial text-node helpers
│   ├── widget.js          # Progress pill, toasts, page language
│   ├── page.js            # Page translation, auto-translate
│   ├── messages.js        # Runtime message router
│   ├── selection.js       # Selection translation, floating translate button
│   ├── hover.js           # Hover paragraph translation
│   ├── image-overlay.js   # Image translation overlay UI
│   ├── image.js           # Image OCR + translation flow
│   ├── captions.js        # YouTube caption bridge
│   └── startup.js         # First settings fetch and storage listener
├── compose/               # In-place draft translation (fields)
│   ├── policy.js          # Field eligibility and draft limits
│   ├── session.js         # Preview, replacement, undo, stale-result state
│   ├── split.js           # Long-draft chunk splitting
│   ├── textarea.js        # Textarea reads, writes, restoration
│   ├── contenteditable.js # Plain-text contenteditable adapter
│   ├── ui.js              # Trigger, preview, action UI
│   └── controller.js      # Focus, IME, translation, lifecycle orchestration
├── captions/              # YouTube caption translation
│   ├── parser.js          # Caption parsing and sentence assembly
│   ├── fetcher.js         # Caption fetching (player capture, then direct)
│   └── session.js         # Playback sync, translation queue, overlay
├── mail/                  # Gmail / Outlook mail-banner translation (mail hosts only)
│   ├── lang-detect.js     # Lightweight language detection
│   ├── body-finder.js     # Shared readable-body scanning/visibility/dedupe scaffold
│   ├── gmail.js           # Gmail body finder
│   ├── outlook.js         # Outlook reading-pane body finder
│   └── session.js         # Shared banner + in-place translate/restore session
├── pdf/                   # PDF translation viewer
│   ├── viewer.html        # Viewer page (drop zone, toolbar, progress)
│   ├── viewer.css         # Viewer styles
│   ├── viewer.js          # pdf.js wiring, translation queue, modes
│   ├── navigation.js      # Page jump parsing, outline, redirect URL helpers
│   ├── sidebar.js         # Outline tree and lazy thumbnail sidebar
│   ├── search.js          # In-document search bar, highlighting, and navigation
│   ├── ocr-viewer.js      # Scanned-page OCR pipeline for the viewer
│   ├── renderer.js        # Canvas rendering, thumbnails, overlay layout
│   ├── translate-runner.js # Viewport-priority translation queue and cancellation
│   ├── export.js          # Plain-text and rasterized PDF export
│   ├── viewer-helpers.js  # Pure viewer helpers (priority chunks, search, export)
│   ├── paragraphs.js      # Text items -> reading-order paragraphs
│   ├── layout.js          # CJK wrapping + fit-to-box font sizing
│   ├── pdf-write.js       # Dependency-free JPEG-per-page PDF writer
│   ├── pdf-store.js       # IndexedDB handoff for PDF bytes
│   └── ocr.js             # Scanned-PDF OCR helpers (parsing, profiles, cache keys)
├── popup/
│   ├── popup.html         # Popup UI
│   ├── popup.css          # Popup styles
│   ├── popup-i18n.js      # Popup en/ja strings
│   ├── popup.js           # Popup core
│   ├── providers.js       # Provider status banner/models
│   ├── translation.js     # Translate/cancel/restore controls
│   ├── youtube.js         # YouTube caption controls
│   ├── pdf.js             # PDF buttons/probe
│   ├── events.js          # Popup event wiring
│   └── resize.js          # Popup resize persistence
├── options/
│   ├── options.html       # Options page
│   ├── options.css        # Options styles
│   ├── i18n.js            # Options en/ja strings
│   ├── options.js         # Options core (settings load/apply/save, dirty state, dialog)
│   ├── pickers.js         # Language/model/simple-select pickers and model loader
│   ├── prompts.js         # Prompt template editor
│   ├── glossary.js        # Glossary editor, candidates, insights
│   ├── cache.js           # Cache controls, stats bar, cache browser
│   ├── autotranslate.js   # All-sites permission toggles, never-lists
│   └── events.js          # Options event wiring and sidebar navigation
├── translator/
│   ├── translator.html    # Standalone translator page
│   ├── translator.css     # Translator styles
│   ├── i18n.js            # Translator en/ja strings
│   └── translator.js      # Translator page logic
├── components/            # Shared page UI (used by more than one extension page)
│   ├── picker.js          # Language/model pickers + simple select
│   └── toast.js           # Toast notifications
├── vendor/pdfjs/          # Mozilla pdf.js prebuilt (Apache-2.0, see NOTICE)
├── docs/                  # Feature requirement specs
├── tests/                 # Node unit suites + e2e/run-e2e.py (Playwright)
├── tools/                 # mock-llm-server.mjs, bench-server-concurrency.mjs
├── assets/                # README images
├── icons/                 # Extension icons
├── AGENTS.md              # Repo notes for coding agents
├── LICENSE
├── README.md
└── README.ja.md
```

## Tests

All Node unit suites are browser-free and offline (Node `vm` + shims), print pass/fail counts, and exit non-zero on failure. Run one suite from the repo root with:

```
node tests/<name>.mjs
```

Run every unit suite on Windows (PowerShell; the bash loops in older docs will not run in pwsh):

```powershell
$failed = @()
Get-ChildItem tests -Filter *.mjs | Where-Object { $_.Name -notmatch 'source|fixture' } | ForEach-Object {
  node $_.FullName | Out-Null
  if ($LASTEXITCODE -ne 0) { $failed += $_.Name }
}
if ($failed.Count -gt 0) { Write-Output ("FAILED: " + ($failed -join ', ')); exit 1 }
Write-Output "ALL UNIT SUITES PASSED"
```

Notable suites:

- **Wiring and invariants:** `scriptlists-test.mjs` (manifest/entry/content script/HTML lists), `no-undef-test.mjs` (free identifiers), `settings-keys-test.mjs`, `i18n-consistency-test.mjs`.
- **Background and cache:** `background-*`, `cache-adaptive-test.mjs`, `cache-browser-test.mjs`, `cache-store-test.mjs` (IndexedDB upgrade/backfill/fallbacks).
- **Content and features:** `image-translation-test.mjs`, `image-translation-flow-test.mjs` (OCR→translation→overlay, cache, errors, cancellation), `hover-translation-test.mjs`, `selection-translation-test.mjs`, `compose-*-test.mjs`, `caption-*-test.mjs` / `caption-selftest.mjs`, `mail-*-test.mjs` (Gmail + Outlook), `pdf-*-test.mjs`, `popup-*-test.mjs`, `options-*-test.mjs`, `translator-test.mjs`.
- **Shared UI and helpers:** `components-ui-test.mjs`, `languages-test.mjs`, `core-utils-test.mjs`, `provider-*-test.mjs`, `commands-*-test.mjs`.

### End-to-end (Playwright)

`tests/e2e/run-e2e.py` runs the unpacked extension in headless Chromium against an embedded mock LLM server and fixture HTTP server — no network or real model required. It covers extension load, Options/translator/popup pages, page/bilingual/auto translation, image translation (OCR, overlay, Escape, cache reuse), PDF viewer (text + scanned OCR, cache/failure retry, navigation/search/sidebar/exports, auto-redirect), compose translation, cache/glossary, hover/selection, Gmail/Outlook mail banners, and YouTube captions.

```
python tests/e2e/run-e2e.py
```

Requires Python 3 with `playwright`. Use `E2E_HEADED=1` for a visible browser and `E2E_BROWSER=/path/to/chromium` to override the bundled Chromium. The YouTube and PDF auto-redirect checks launch temporary extension copies whose manifests grant the required host permissions. Each check reports `ok`/`FAIL` and the process exits non-zero on failure.

## YouTube caption translation

Watch YouTube videos in your language. Caption text is sent only to your local LLM — nowhere else.

- **Scope**: `watch` pages and Shorts (`/shorts/<id>`). Live streams and other sites are not supported
- **Usage**: Open the popup on the video page and toggle "Translate YouTube captions" (or turn on **Auto-enable YouTube captions** in Settings → Web Translation)
- **Display & Customization**: Switch between translated-only and bilingual in the popup, adjust font size and background opacity, and drag captions directly on the player (double-click or use Reset position to restore)
- **Prefetch window**: Tune **Caption prefetch window** (5–60 seconds, default 20s) in Settings → Web Translation if slower local models fall behind
- **How it works**: The caption track the player already uses (`/api/timedtext`) is fetched as `json3`, merged into sentence-length cues, translated through the existing pipeline, and painted on a shadow-root overlay on the player. Native captions are visually hidden but kept in the DOM
- **Note**: The first cues take a few seconds (caption fetch + translation). Only videos that have captions are supported
- **Follow-ups**: playback-rate changes widen the prefetch window immediately, seeks/back-forward rebuild the session, and an in-flight translation is cancelled when its cue is no longer near the playhead

See [docs/youtube-captions-requirements.md](docs/youtube-captions-requirements.md) for the spec and limitations, and [docs/youtube-captions-phase4.md](docs/youtube-captions-phase4.md) for the follow-up changes.

## PDF translation

Read papers and technical PDFs in your language, on-device. PDF text is sent only to your local LLM — nowhere else.

- **Scope**: local PDFs (file picker / drag & drop in the viewer) and PDF tab URLs ending in `.pdf` (arXiv `/pdf/<id>` links included). Extensionless URLs that serve `application/pdf` are detected with a HEAD probe (FR-12). Scanned PDFs are supported via local vision-model OCR (configured in Options → PDF)
- **Usage**: open a PDF tab and click **Translate this PDF** in the popup — the viewer opens in a new tab and starts translating. Without file-URL access, open the file from the viewer's drop zone instead
- **Display**: each page renders as a white sheet. **Overlay** (default) paints the translation at every paragraph's original position so the page looks like the original, in Japanese; **Original** shows the source PDF; **Bilingual** adds a parallel text block. Zoom and dark mode included
- **Auto-redirect (opt-in, off by default)**: enable **Open online PDFs in translator viewer automatically** in Options → PDF to send PDF tabs straight to the translation viewer; the toolbar link reopens the built-in viewer at any time
- **How it works**: Mozilla pdf.js (Apache-2.0, vendored under `vendor/pdfjs/`) renders pages and extracts text; paragraphs are rebuilt (line joins, hyphen healing, two-column detection) and translated through the existing TRANSLATE pipeline, so the cache and glossary apply as usual
- **Export**: **Save translated PDF** paints the translation onto each page and downloads a PDF. It is image-based (JPEG per page), so exported text is not selectable; long translations are auto-shrunk to fit the original text box
- **Note**: selectable-text export with embedded CJK fonts is a possible future enhancement

See [docs/pdf-translation-requirements.md](docs/pdf-translation-requirements.md) for the full spec and the phase plan.

## Image translation (right-click)

Right-click an image on a page (diagrams, screenshots, slides, etc.) and translate it in place. The image is sent only to your local LLM server — nowhere else.

- **Usage**: enable **Translate images from the right-click menu** in Options → PDF and pick an OCR model. Right-click an image and choose **Translate this image**. Enabling the feature asks for permission on all websites
- **Display**: with a positioned OCR profile (`paddle-spotting`, `dots-json`, etc.) the translation is overlaid on the image with `object-fit` / `object-position` alignment and a top-right toolbar (**Orig** toggle, **List** bilingual panel switch, **Copy**, and close). Without positions, or when the image element cannot be located, a bilingual panel with copy support appears next to the image
- **How it works**: the image is downscaled to the max-edge limit, OCR'd by the vision model on your local server, and translated through the existing TRANSLATE pipeline. It shares the scanned-PDF OCR settings (model, profile, max edge)
- **Note**: OCR results are kept in an in-memory per-page LRU cache (up to 24 images, never written to disk) so re-opening the same image skips OCR; translated text follows the existing translation-cache setting. CSS background images fall back to the bilingual panel

See [docs/image-translation-requirements.md](docs/image-translation-requirements.md) for the full spec.

## Development

Pure vanilla JavaScript — the extension loads unpacked with no build step:

- No Node.js, npm, bundler, or Docker required
- Works directly in the browser

### Debug Logging

Enable **"Enable debug logging"** in Options → Output Settings, then Save.

To view logs, go to `about:debugging#/runtime/this-firefox`, find **Locallate**, and click **Inspect** — messages with `[Background]` prefix appear in the Console tab.

## License

MIT — see [LICENSE](LICENSE).

This project is based on [Eldoprano/offline-browser-translate](https://github.com/Eldoprano/offline-browser-translate).
