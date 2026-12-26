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
├── manifest.json      # Extension manifest (MV3)
├── settings/
│   ├── defaults.js    # DEFAULT_SETTINGS, the single source of truth
│   └── client.js      # Settings load/diff/save helper shared by the pages
├── background/        # Background worker (everything below is its code)
│   ├── entry.js       # Entry point (loads the files below)
│   ├── core.js        # Browser API handle, debug/perf helpers
│   ├── providers.js   # Provider detection, model listing
│   ├── settings-store.js # Cached settings
│   ├── glossary.js    # Glossary matching and prompt hints
│   ├── glossary-candidates.js # Opt-in term candidates, domain profiles, stale-term stats
│   ├── prompt.js      # Prompt templates, response parsing
│   ├── translate.js   # Translation pipeline, batching, cache
│   ├── content-injection.js # Content script registration, entry points
│   ├── captions-bridge.js # YouTube caption bridge
│   ├── pdf-bridge.js  # PDF probe/fetch
│   ├── pdf-redirect.js # Optional PDF auto-redirect (opt-in)
│   ├── messages.js    # Runtime message router
│   └── lifecycle.js   # Install, context menu, shortcuts
├── content/           # Content script fragments (loaded in order)
│   ├── core.js        # Bootstrap, compose wiring, settings listener
│   ├── dom.js         # Text extraction, sentence splitting, replacement
│   ├── widget.js      # Progress pill, toasts, page language
│   ├── page.js        # Page/selection translation, auto-translate
│   ├── messages.js    # Runtime message router
│   ├── selection.js   # Floating translate button
│   ├── captions.js    # YouTube caption bridge
│   └── startup.js     # First settings fetch and storage listener
├── compose/           # In-place draft translation
│   ├── policy.js      # Field eligibility and draft limits
│   ├── session.js     # Preview, replacement, undo, stale-result state
│   ├── textarea.js    # Textarea reads, writes, and restoration
│   ├── contenteditable.js # Plain-text contenteditable adapter
│   ├── ui.js          # Trigger, preview, and action UI
│   └── controller.js  # Focus, IME, translation, and lifecycle orchestration
├── captions/          # YouTube caption translation
│   ├── parser.js      # Caption parsing and sentence assembly
│   ├── fetcher.js     # Caption fetching (via the player, then direct)
│   └── session.js     # Playback sync, translation queue, overlay
├── pdf/               # PDF translation viewer
│   ├── viewer.html    # Viewer page (drop zone, toolbar, progress)
│   ├── viewer.js      # pdf.js wiring, translation queue, modes
│   ├── navigation.js  # Page jump parsing, outline resolution, redirect URL helper
│   ├── sidebar.js     # Outline tree and lazy thumbnail sidebar
│   ├── viewer-helpers.js # Pure viewer helpers (queue priority, search, export)
│   ├── viewer.css     # Viewer styles
│   ├── layout.js      # CJK wrapping + fit-to-box font sizing
│   ├── pdf-write.js   # Dependency-free JPEG-per-page PDF writer
│   ├── paragraphs.js  # text items -> reading-order paragraphs
│   └── pdf-store.js   # IndexedDB handoff for PDF bytes
├── vendor/pdfjs/      # Mozilla pdf.js prebuilt (Apache-2.0, see NOTICE)
├── popup/
│   ├── popup.html     # Popup UI
│   ├── popup.css      # Styles (Everforest Dark theme)
│   └── popup.js       # Popup logic
└── icons/             # Extension icons
```

Caption code has four browser-free self-tests:

```
node tests/caption-selftest.mjs    # parsing, cue assembly, cue lookup
node tests/caption-wiring-test.mjs # fetch paths and fallbacks
node tests/caption-capture-test.mjs # page-side hook arming and release
node tests/caption-session-test.mjs # enable() ownership, loading cancel, stale drain, ratechange/popstate, seek abort, memo clear
```

PDF paragraph recovery has eight:

```
node tests/pdf-paragraphs-test.mjs # line rebuild, hyphen healing, 2-column, quality
node tests/pdf-extract-test.mjs    # real vendored pdf.js -> paragraphs (fixture PDF)
node tests/pdf-wiring-test.mjs     # FETCH_PDF wiring (qualified isPdfUrl, %PDF guard)
node tests/pdf-bbox-test.mjs       # per-paragraph bounding boxes
node tests/pdf-layout-test.mjs     # wrapping + fit-to-box sizing
node tests/pdf-write-test.mjs      # PDF writer structure
node tests/pdf-head-test.mjs       # FR-12 content-type + wiring
node tests/pdf-head-functional-test.mjs # FR-12 HEAD probe vs a local server
```

Settings defaults and options page UX have two guards:

```
node tests/settings-keys-test.mjs  # settings/defaults.js keys vs. keys the scripts read
node tests/options-ux-test.mjs     # unsaved state, confirm dialog, OCR disclosure, a11y, i18n
```

Background prompt handling, adaptive cache, glossary matching/learning, and translation cancellation have six suites:

```
node tests/background-prompt-test.mjs   # response parsing, ID remap, truncation, cleanup
node tests/background-glossary-test.mjs # term boundaries, target gating, cache signature
node tests/background-cancel-test.mjs   # requestId TRANSLATE + CANCEL_TRANSLATE abort path
node tests/cache-adaptive-test.mjs      # 2-tier adaptive admission, hit/LRU eviction, v1->v2 migration
node tests/glossary-candidates-test.mjs # candidate noise filtering, drift detection, batch apply/dismiss
node tests/glossary-phase3-test.mjs     # domain profiles, >40-term prioritization, 60-day stale pruning
```

Shared language/model helpers have one suite:

```
node tests/languages-test.mjs # request-format detection and host permission patterns
```

Keyboard shortcuts have one guard:

```
node tests/commands-wiring-test.mjs    # manifest commands vs. background/content wiring
node tests/commands-background-test.mjs # command listener behaviour against a fake browser API
```

Compose translation has browser-free suites for policy, sessions, long-draft splitting, adapters, UI, controller integration, and script wiring:

```
for test in tests/compose-*.mjs; do node "$test" || exit 1; done
```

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
