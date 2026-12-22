# 画像翻訳（右クリック画像 OCR + オーバーレイ）要件定義書

- 対象: 本リポジトリ (Local LLM Translator / offline-browser-translate) の画像翻訳機能
- 作成日: 2026-12-22
- ステータス: **実装済み（Phase 1）**
- 関連: [pdf-ocr-requirements.md](pdf-ocr-requirements.md)（OCR モデルとプロファイルを共用）、[pdf-translation-requirements.md](pdf-translation-requirements.md)

## 1. 目的

ページ上の画像（図表・スクリーンショット・スライド・インフォグラフィック等）を右クリックメニューから翻訳する。既存のローカル vision モデル（`pdfOcrModel`）で OCR し、既存の `TRANSLATE` パイプラインで翻訳してページ上にオーバーレイ表示する。新しい OCR エンジン・LLM クライアント・外部送信先は追加しない。

## 2. スコープ

### 含む

- 画像の右クリックメニュー「Translate this image」からの起動（`contexts: ['image']`）
- 既存の `pdfOcrModel` / `pdfOcrProfile` / `pdfOcrMaxEdge` / `pdfOcrMaxTokens` をスキャン PDF と共用
- 画像の取得（`<all_urls>` 権限での background fetch、失敗時は content script fetch、data URL はそのまま）
- OCR 結果のパース（`LctPdfOcr.parseOcrOutput`）、空結果時の generic 再試行、`finishReason === 'length'` の失敗扱い
- 位置付き OCR 出力の画像上オーバーレイ（closed Shadow DOM）
- 位置なし・画像要素が見つからない場合の対訳パネル（原文＋訳文）
- 既存の翻訳キャッシュ・用語集・プロンプト設定の再利用
- 設定トグル `imageTranslationEnabled`（既定 false）と `<all_urls>` 権限の共有・返却
- エラー時のトースト、Escape / × でのキャンセルと結果破棄

### 含まない

- 画像ホバーのボタン、ポップアップ・専用ビューアタブからの起動
- 画像 OCR 結果の永続キャッシュ
- CSS background-image の位置特定（対訳パネル表示のみ）
- `object-fit` による描画領域の完全な補正（画像要素の矩形を基準）
- テキスト選択可能な訳画像の書き出し、EPUB/DOCX 等
- ライブ字幕・他サイト字幕

## 3. 機能要件

### FR-1 起動と権限

- Options の PDF セクションにある「右クリックメニューから画像を翻訳」トグル（`imageTranslationEnabled`）がオンのときだけ、画像の右クリックメニューに `translate-image`（"Translate this image"）を表示する
- 有効化時に既存の `<all_urls>` 権限を要求し、拒否されたら設定を保存せずトグルを戻す
- 他の全サイト機能（`floatingButton` / `autoTranslatePages` / `composeTranslationEnabled` / `pdfAutoRedirect`）がすべてオフのときだけ `<all_urls>` を返却する
- `<all_urls>` がブラウザ側で剥奪されたら `imageTranslationEnabled` を false に戻し、メニューから項目を消す
- メニュー生成は設定に依存するため、`SYNC_CONTENT_SCRIPT` を契機に `ensureContextMenus(settings)` で作り直す

### FR-2 画像の取得

- `info.srcUrl` が `http:` / `https:` の画像は background が `fetch(srcUrl, { credentials: 'include', redirect: 'follow' })` で取得し、上限 20MB で data URL 化する（`LctBgImage.fetchImageDataUrl`）
- Content-Type が `image/*` 以外（HTML エラーページ等）は失敗。Content-Type がない場合のみ URL 拡張子から推定する
- `data:image/*;base64` はそのまま使う。`blob:` など background で取得できない URL は content script が `fetch(srcUrl)` で取得を試みる
- 取得失敗時はトーストでエラー表示

### FR-3 OCR

- `GET_SETTINGS` で `pdfOcrModel` を確認し、未設定ならトーストで設定画面（PDF セクション）を案内する（background のメニューハンドラでも事前にチェックする）
- `GET_MODEL_CONTEXT` と `LctPdfOcr.resolveMaxEdge` で長辺上限を決め、canvas に白背景を敷いて画像を縮小し、JPEG quality 0.85 の素の base64 を `OCR_PAGE` へ送る
- プロファイルは `LctPdfOcr.resolveProfile(settings)`、プロンプトは `LctPdfOcr.PROFILES[profile].prompt`
- `LctPdfOcr.parseOcrOutput` でパース。空または実質 2 文字未満なら generic プロンプトで 1 回だけ再試行する
- `finishReason === 'length'` はエラー（出力途中切れ）として扱う
- OCR 結果はキャッシュしない

### FR-4 翻訳

- OCR 行テキストを `LctTranslateClient.translate` で一括送信する（`targetLanguage` / `sourceLanguage` は既存設定。画像はページ言語と異なる場合が多いため、`sourceLanguage` が `auto` でもページ言語へ上書きせず `auto` のまま送る）
- 各項目は id で行に対応させ、一部行だけ失敗した場合は原文を残し、リクエスト失敗や全行失敗時はエラーとしてトースト表示する
- 翻訳キャッシュ・用語集・リクエスト形式・温度など既存設定がそのまま効く

### FR-5 表示

- 対象の `<img>` は `currentSrc` または `src` が `srcUrl` と一致する可視要素のうち最大面積のもの
- 位置あり（`parsed.positioned` かつ全行に box、画像要素あり）: 画像の矩形に一致する枠に、box を画像ピクセル座標からパーセントへ変換して訳文を重ねる。行高からフォントサイズを算出し 8〜28px にクランプする。背景は黒（`rgba(12,12,14,0.88)`）、文字は白、枠線は深紅
- 位置なし・画像要素なし: 画像の下（収まらなければ上、画像要素がなければ右下）に固定の対訳パネルを出す。原文と訳文のペアをスクロール可能なリストで表示する
- ホストは closed Shadow DOM。`translate="no"`、`z-index: 2147483647`、ページ操作を邪魔しないよう `pointer-events: none`（パネルと閉じるボタンのみ auto）
- スクロール（capture）と resize で画像に追従する。位置ありのオーバーレイは画像が DOM から消えるか画面外なら閉じる／隠す
- 閉じるボタンと Escape で閉じ、実行中の処理結果も世代番号で破棄する。連続実行時は前のオーバーレイを閉じる

## 4. 変更ファイル

| ファイル | 内容 |
| --- | --- |
| `background/image-bridge.js` | `LctBgImage.fetchImageDataUrl(srcUrl)`（新規） |
| `content/image.js` | 画像翻訳のオーケストレーションとオーバーレイ UI（新規） |
| `background/content-injection.js` | `CONTENT_SCRIPTS` に `hash.js` / `pdf/ocr.js` / `content/image.js` を追加、`translateImageInTab` を公開 |
| `background/lifecycle.js` | `ensureContextMenus(settings)` の再構築、`translate-image` メニューとクリック処理、`permissions.onRemoved` でのリセット、`LctBgLifecycle` の公開 |
| `background/messages.js` | `SYNC_CONTENT_SCRIPT` でメニューを再構築 |
| `content/messages.js` | `TRANSLATE_IMAGE` ケース |
| `settings/defaults.js` | `imageTranslationEnabled: false` |
| `options/options.html` / `options.js` / `autotranslate.js` / `events.js` / `i18n.js` | トグル、`<all_urls>` 共有・返却、OCR 設定の progressive disclosure 条件、文言 |
| `popup/popup.js` | `CONTENT_SCRIPTS` コピーの同期 |
| `tests/image-translation-test.mjs` | 新規テスト |

## 5. 制約・注意

- 画像はテキストより機微度が高いため、OCR は既存の `ocrPage` の localhost 検証（`assertLocalhostUrl`）を通る
- 画像の取得には `<all_urls>` 権限が必要（別オリジンの画像に対応するため）。トグルがオフの間は権限を要求しない
- CSS background-image は位置を特定できないため対訳パネル表示になる
- 画像 OCR は毎回実行される（同じ画像の再翻訳は翻訳キャッシュのみが効く）

## 6. テスト

```powershell
node tests/image-translation-test.mjs
node tests/scriptlists-test.mjs
node tests/no-undef-test.mjs
node tests/settings-keys-test.mjs
node tests/options-ux-test.mjs
node tests/pdf-context-menu-test.mjs
```

実機確認（手動）: Options で OCR モデルを設定し画像翻訳をオン（`<all_urls>` 許可）→ 英語テキスト入りの画像を右クリック → 「Translate this image」→ オーバーレイまたは対訳パネルが表示されること。
