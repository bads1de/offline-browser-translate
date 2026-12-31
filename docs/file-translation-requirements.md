# ファイル丸ごと翻訳・大容量 PDF 書籍対応 要件仕様書

- 対象: 本リポジトリ (Local LLM Translator / `offline-browser-translate`)
- 作成日: 2027-01-01
- ステータス: **実装済み**
- 関連ファイル:
  - `translator/file-formats.js`（`LctFileFormats`）
  - `translator/file-store.js`（`LctFileJobStore`）
  - `translator/file-runner.js`（`LctFileTranslateRunner`）
  - `translator/file-ui.js`（`LctTranslatorFileUI`）
  - `translator/translator.html`, `translator/translator.css`, `translator/translator.js`, `translator/i18n.js`
  - `pdf/pdf-store.js`, `pdf/viewer-helpers.js`, `pdf/translate-runner.js`, `pdf/ocr-viewer.js`, `pdf/export.js`, `pdf/viewer.html`, `pdf/viewer.css`, `pdf/viewer.js`

## 1. 概要

専用 Translator ページに **「ファイル翻訳」タブ** を追加し、字幕（`.srt` / `.vtt`）・ドキュメント（`.md` / `.txt`）・PDF（`.pdf`）をローカル LLM のみで丸ごと翻訳・対訳出力・途中保存＆再開できるようにする。同時に `pdf/viewer.html` 側も大容量 PDF 書籍向けに強化した。

## 2. 対応形式と構造保持

| 形式 | 保持する構造 | 出力オプション |
| --- | --- | --- |
| `.srt` | BOM、改行コード（CRLF/LF）、連番、タイムコード（座標 suffix 含む）、先頭 ASS タグ（`{\an8}` 等） | `.srt`（通常/対訳）、`.md`、`.txt`、`.html` |
| `.vtt` | `WEBVTT` ヘッダ、`NOTE` / `STYLE` / `REGION` ブロック、キュー ID、タイムコード設定 | `.vtt`（通常/対訳）、`.md`、`.txt`、`.html` |
| `.md` / `.markdown` | YAML frontmatter、フェンスコードブロック、HTML コメント、水平線、リンク参照定義、URL/インラインコードのみの行、行頭プレフィックス（`#`, `>`, リスト, タスク） | `.md`（通常/対訳）、`.txt`、`.html` |
| `.txt` | 空行数、改行コード（CRLF/LF）、長文段落の分割境界（`LctComposeSplit`） | `.txt`（通常/対訳）、`.md`、`.html` |
| `.pdf` | テキスト層抽出（`pdf.js` + `LctPdfParagraphs`） | 同タブで `.md` / `.txt` / 対訳 `.html` 保存、または「PDF ビューアで開く」 |

## 3. 主要機能

- **範囲指定**: `1-20, 25`（全角数字・記号対応）。SRT/VTT はキュー番号、MD/TXT は段落・ブロック番号、PDF はページ番号を対象とする。
- **対訳出力**: チェックボックスで原文＋訳文の併置出力を切替可能。HTML 出力はすべて HTML エスケープ済み（XSS 防止）で印刷用 CSS 付き。
- **途中保存と再開**:
  - Translator ファイル翻訳: IndexedDB `lct-file-jobs`（最大 12 ジョブ / 50MB、古い順に剪定）にバッチ確定ごとに保存。同じファイルを再読み込みすると自動復元。
  - PDF ビューア: IndexedDB `lct-pdf-translate` v3 の `translations` ストア（最大 30 件 / 50MB）にチャンク確定ごとに保存。同じ PDF＋言語ペアで再オープンすると即復元し、「最初からやり直す」で破棄可能。
- **実行制御**: バッチ梱包（最大 8 件かつ 2,400 文字）、`requestId` によるバックグラウンド中断（一時停止・キャンセル）、失敗項目の再試行、3 連続全失敗バッチでの自動一時停止。
- **大容量 PDF 書籍対応**:
  - 読み込み上限を 250MB へ拡大（ブラウザへの PDF 本体保存が失敗してもメモリ上で開いて途中訳の自動保存は継続）。
  - 50 ページ超の PDF は自動翻訳せず待機バナーを表示し、ページ範囲指定後に手動開始できる。
  - `buildPages` は 10 ページごとに進捗表示を更新しつつイベントループへ譲る。
  - `exportPdf` は 50 ページ超で軽量スケール（1.5x / JPEG 0.85）、50 ページ以下で従来品質（2x / JPEG 0.92）を使用。ページ範囲指定による部分書き出しに対応。
  - ツールバーに「MD 保存」「HTML 保存」ボタンを追加。

## 4. テスト

```powershell
node tests/file-formats-test.mjs
node tests/file-store-and-runner-test.mjs
node tests/translator-file-ui-test.mjs
node tests/translator-test.mjs
node tests/pdf-store-test.mjs
node tests/pdf-viewer-helpers-test.mjs
node tests/pdf-viewer-modules-test.mjs
node tests/pdf-viewer-wiring-test.mjs
node tests/i18n-consistency-test.mjs
node tests/no-undef-test.mjs
python tests/e2e/run-e2e.py
```
