<h1 align="center">
  <img src="assets/logo.png" width="48" valign="middle"> Locallate
</h1>

**🌐 [English README](README.md)**

プライバシー重視のブラウザ拡張機能で、ローカル LLM を使ってウェブページを翻訳します。Ollama / LMStudio、または llama.cpp の `llama-server` などの OpenAI 互換サーバー経由で利用できます。**あなたのデータがマシンの外に出ることはありません。**

[![Get the Add-on](https://extensionworkshop.com/assets/img/documentation/publish/get-the-addon-178x60px.dad84b42.png)](https://addons.mozilla.org/en-GB/firefox/addon/local-llm-translator/)

## 機能

- 🔒 **100% プライベート** — すべての翻訳はローカルマシン上で行われます。Ollama / LMStudio / llama.cpp 経由
- 🦙 **自分でモデルを動かす** — ローカル LLM サーバーを一度インストールして翻訳モデルを読み込めば使えます。llama.cpp の `llama-server`、Ollama、LMStudio のいずれでも動作します
- 🎯 **スマートな優先順位付け** — 表示中のコンテンツや見出しを優先して翻訳します
- 🌍 **多言語対応** — たくさんの言語に対応 :3
- ⚡ **翻訳キャッシュ** — 任意機能：同じテキストを一度だけ翻訳して再利用します（フォーラムなどに便利）。デフォルトはオフ。ローカルに保存され、セッションのみ／適応型永続モード（繰り返し使われるフレーズを自動で IndexedDB に昇格）に加え、設定画面のキャッシュブラウザからヒット数順ソート・ドメイン検索・部分削除・用語集への即登録が可能です
- 📖 **用語集（Glossary）** — ユーザーが用意した辞書で、固有名詞や UI ラベルの訳を統一します。任意で有効化できる用語候補の自動収集、ドメイン別プロファイルによる優先適用、長期未参照用語の棚卸しにも対応しています
- 🚀 **自動翻訳** — 任意機能：外国語のページを読み込んだ瞬間に自動翻訳します。言語ごと・サイトごとの除外設定が可能です
- 🖼️ **画像翻訳（右クリック）** — ページ上の画像を右クリックして OCR し、訳文を画像に重ねて表示します（原文切替・対訳パネル切替・訳文コピー・`object-fit` 補正・セッション内 OCR キャッシュ対応）
- 🖱️ **ホバー段落翻訳** — 任意機能：段落にカーソルを合わせて `Ctrl`（`Alt` / `Shift` に変更可）を単押しすると、その段落の下に対訳を表示／非表示します（翻訳中の再タップ中断・`Esc` や「原文に戻す」での一括クリアに対応）
- 📄 **ページ全体のバイリンガル対訳モード** — 任意機能：設定画面の「Web翻訳・表示」から「対訳モード（原文＋訳文）」をオンにすると、原文を置き換えずに各段落・見出し・リスト項目の下へ訳文を並べて表示します（表示スタイルは標準／控えめ／くっきりの3種類から選択可能）
- 📚 **ファイル丸ごと翻訳・大容量 PDF 書籍対応** — Translator ページの「ファイル翻訳」タブから `.srt` / `.vtt` / `.md` / `.txt` / `.pdf` を構造保持のまま一括翻訳できます（範囲指定・対訳出力・途中保存と再開に対応）。PDF ビューアも 250MB 上限、ページ範囲指定、途中訳の自動保存＆復元、Markdown / HTML 保存に対応しています

## 必要要件

以下をローカルで動かしてください：

- **[Ollama](https://ollama.ai/)**（デフォルト: `http://localhost:11434`）
- **[LMStudio](https://lmstudio.ai/)**（デフォルト: `http://localhost:1234`）
- **その他の OpenAI 互換サーバー** — [llama.cpp](https://github.com/ggml-org/llama.cpp) の `llama-server`、[vLLM](https://github.com/vllm-project/vllm) など。サーバーのベース URL（例: `http://localhost:8080`）を **LMStudio / OpenAI-compatible URL** フィールドに入力してください。末尾の `/v1` は許容され、自動的に取り除かれます。いちばん手軽な選択肢は [Llama Windows (llama.app)](https://llama.app/) です — **LMStudio / OpenAI-compatible URL** フィールドに `http://127.0.0.1:9931`（デフォルトポート）を入力してください

翻訳に対応したモデル（例: `pfnet/plamo-3-translate-0.8b-GGUF`（llama.cpp）、`TranslateGemma`、`tencent.hunyuan-mt`、`qwen3` など）を読み込んだ上で、Provider は **Auto-detect（自動検出）** を選択すれば、上記2つのエンドポイントのどちらかが動いていれば自動で使われます

## インストール

### Firefox / Mullvad Browser

1. `about:debugging#/runtime/this-firefox` を開きます
2. **一時的なアドオンを読み込む（Load Temporary Add-on）** をクリックします
3. `manifest.json` ファイルを選択します

AMO（Firefox Add-ons）に提出する場合は、拡張機能フォルダをそのまま zip にして `manifest.json` を同梱してください（Firefox 向けの gecko 設定を含む状態のまま出荷します）。Chrome 専用の API は使っていないため、同じパッケージが Chrome / Edge と Firefox の両方で読み込めます。

### Chrome / Chromium
1. `chrome://extensions` を開きます
2. **デベロッパーモード** を有効にします
3. **パッケージ化されていない拡張機能を読み込む（Load unpacked）** をクリックします
4. 拡張機能のフォルダを選択します

> **ビルドは不要です。** 拡張機能は純粋なバニラ JavaScript で提供されています。Node.js・npm・バンドラー・Docker は不要です。

**近日公開予定:** Chrome ウェブストアでの拡張機能

## プレビュー

<p align="center">
  <img src="assets/translating.png" width="600" alt="拡張機能のスクリーンショット">
</p>

## 使い方

1. 拡張機能のアイコンをクリックします
2. ドロップダウンからモデルを選択します
3. 翻訳先の言語を選びます（原文を残して下に訳文を並べたい場合は、設定画面の **Web翻訳・表示 → 対訳モード（原文＋訳文）** をオンにします）
4. **Translate Page（ページを翻訳）** をクリックします

拡張機能は以下を行います：
- ページ内の表示されているテキストをすべて抽出します
- 見出しと表示中のコンテンツを優先します
- 進捗パーセンテージ付きでバッチ翻訳します（テキスト置換、または段落ごとのバイリンガル対訳表示）
- 新しく読み込まれたコンテンツ（無限スクロール）を自動翻訳します

## キーボードショートカット

| 操作 | ショートカット |
|------|----------------|
| ページを翻訳する／原文に戻す | `Alt+A` |
| 訳文と原文を切り替える | `Alt+B` |
| 選択範囲を翻訳する | `Alt+S` |
| フォーカス中の入力欄の文章を翻訳する（入力欄翻訳） | `Alt+T` |

- **Alt+B は切り替え先があるときだけ効きます。** まだ翻訳しておらずキャッシュも無い場合は、何も起きない代わりに翻訳を開始します。
- **Alt+T は設定の「入力欄翻訳」を有効にし、あらかじめ入力欄にフォーカスしておく必要があります。** 空・長すぎる・機密扱いの欄・未対応エディタの場合はトーストで理由を表示します。
- **キーの変更:** Chrome / Edge は `chrome://extensions/shortcuts`、Firefox は `about:addons` → 拡張機能 → **拡張機能のショートカットを管理** から変更できます。Firefox ではブラウザ側のショートカットと衝突すると既定値が未割り当てのままになることがあるため、その場合は手動で割り当ててください。
- ポップアップと右クリックメニューからも同じ操作ができます。

## プライバシー

この拡張機能はプライバシーを重視して設計されています：

- ✅ `localhost` にのみ接続します。外部ネットワークへのリクエストは一切発生しません
- ✅ アナリティクスやトラッキングなし
- ✅ データ収集なし
- ✅ 必要最小限の権限：既定では `localhost` へのアクセスのみ。自動翻訳や入力欄翻訳などのページ全体を使う機能を有効にした場合だけ、全サイトへのアクセスを任意で要求します
- ✅ 翻訳キャッシュは**デフォルトでオフ**です。有効にしても**ローカルに**保存され（メモリ上、または永続モードの場合は IndexedDB）、マシンの外に出ることはありません。ブラウザ終了時にクリアする設定、オフにする設定、いつでも手動でクリアすることも可能です

## 設定

ポップアップのヘッダーにある歯車アイコンからフルの **Settings** ページを開いて設定します：

| 設定 | 説明 |
|---------|-------------|
| Provider | 自動検出、Ollama のみ、または LMStudio / OpenAI 互換のみ |
| URLs | Ollama / LMStudio のカスタムエンドポイント |
| Max tokens/items per batch | バッチサイズの制御 |
| Temperature | モデルの創造性（低いほど一貫性が高くなります） |
| Request Format（*作業中*） | デフォルト JSON、Hunyuan-MT、Simple、または Custom |
| Show Glow | 翻訳済みテキストの視覚インジケーターの切り替え |
| Cache translations | 同一テキストの翻訳結果を再利用 — *オフ*（デフォルト）、*ブラウザ終了まで*、または*セッションをまたいで*。「Clear cache」ボタン付き |
| Automatically translate pages | 外国語ページを読み込み時に翻訳。言語とサイトの除外リスト付き — デフォルト*オフ* |
| Compose translation | 入力欄で訳文をプレビューし、その場で差し替え — デフォルト*オフ* |

## 自動翻訳

デフォルトでは、何も翻訳されません。**Options（オプション）→ Auto-Translate → Automatically translate pages** を有効にすると、ページの読み込み時に、ターゲット言語以外の言語が宣言されているページが即座に翻訳されます。

- **言語未宣言のページはスキップされます。** 言語はページの `lang` 属性（または `content-language` メタタグ）から読み取ります。何も宣言していないページは推測せずスキップします。誤った推測は、自分で読めるページを悪化させるために実際の推論リソースを浪費するからです。
- **トップレベルのページのみ。** iframe はスキップされるため、広告や埋め込みウィジェットによってリクエスト数が増えることはありません。
- **実行中の緊急停止手段。** 画面の隅に小さなバーが表示され、**Stop**（停止して元のテキストに戻す）と **Never on this site**（同じ処理に加えて、そのサイトを除外リストに追加する）が使えます。
- **除外設定。** すでに読める言語のリストと、除外したいサイトのリストを管理できます。サイトのエントリはサブドメインをカバーするため、`example.com` を指定すると `news.example.com` も除外されます。

全ウェブサイトへの実行権限が必要です。拡張機能は、ユーザーが何かを要求する前にページへ存在している必要があるためです。なお、この機能を有効にすると、開くすべてのページであなた自身のハードウェア上で翻訳処理が実行されることに留意してください。

## 入力欄翻訳（Compose Translation）

**Options → Compose Translation** を有効にし、原文言語と翻訳先言語を選びます。入力欄にフォーカスすると、右上端に小さな翻訳アイコンが表示されます。

1. 下書きを入力してアイコンをクリックします
2. プレビューで訳文を確認し、**Replace** を選ぶとその場で下書きを差し替えます
3. そのまま編集を続けるか、undo ボタンで差し替え前の下書きに戻せます

- **手動操作のみ。** 下書きは翻訳ボタンを押したときだけローカル LLM に送信され、入力中に自動送信されることはありません
- **対象。** textarea とプレーンテキストの `contenteditable` 欄に対応します。リッチテキスト欄は上書きせず、訳文のコピーに退避します
- **長文。** 3,000 Unicode code point を超える下書きは、段落・改行・文末・単語境界で分割して順次翻訳します（全体で 12,000 code point まで）。翻訳中は `翻訳中… 2/3` のように進捗を表示し、途中で下書きを編集すると残りのチャンクは送信しません。undo は 1 段階のみで、差し替え後にさらに編集すると使えません
- **安全性。** パスワード、OTP、決済情報などの機密欄と思われるフィールド、非表示・無効・読み取り専用の欄は除外します
- **キャッシュ。** 既存の翻訳キャッシュ設定が適用され、永続キャッシュが有効な場合は訳文がローカルの IndexedDB に保存され得ます

完全な仕様は [docs/compose-translation-requirements.md](docs/compose-translation-requirements.md) を参照してください。

## 翻訳キャッシュ

同じテキストを何度も翻訳し直さないように（フォーラムの定型文、メニュー、ユーザー名、繰り返しのフレーズなど）、翻訳結果をローカルにキャッシュして再利用できます。同じページ内でも、他のページでも使えます。**デフォルトはオフ**です。Options から有効にできます。

- **モード（Options → Translation Cache）：**
  - **Don't cache**（デフォルト）— すべてのセグメントを毎回新規に翻訳します。
  - **Until I close the browser**（ブラウザを閉じるまで）— 閲覧中はキャッシュで高速化し、次回のブラウザ起動時に消去されます。メモリ上に保持されるため、セッション間で翻訳データがディスクに残ることはありません。すべてのブラウザで動作します。
  - **Keep across sessions**（セッションをまたいで保持）— キャッシュはディスク（IndexedDB）に永続化され、自分でクリアするまで残ります。同じサイトを繰り返し訪問する場合に最適です。IndexedDB をブロックする強化ブラウザ（Mullvad / Tor ベースの Firefox など）では、このオプションは自動的に無効化され、メモリ上のセッションキャッシュにフォールバックします。
- **キャッシュされるもの：** 各ソーステキストセグメントの翻訳結果。ローカルに保存され（メモリ上、または永続モードの場合は IndexedDB）、アップロードされることはありません。
- **キーの仕組み：** ソーステキストに加えて、モデルの出力を決定づけるすべての要素 — モデル、ソース言語・ターゲット言語、リクエスト形式、プロンプトテンプレート、構造化出力モード、temperature — でキー付けされます。これらのいずれかを変更すると、古いキャッシュではなく新規の翻訳が得られるため、現在の設定と合わない出力をキャッシュが返すことはありません。
- **重複除去：** 1ページ内の同一文字列は一度だけ翻訳され、その結果がすべての出現箇所で再利用されます（これはキャッシュモードに関係なく行われます）。
- **適応型永続化（Options → Translation Cache）：** 永続モードでは **適応型（推奨）** により、初回出現テキストはメモリに留め、再出現または複数サイトで使われたフレーズ（600文字以内）だけを IndexedDB に昇格保存します（従来どおり全件保存する **すべて保存** も選択可能）。サイト情報はホスト名のみを保存し、URL パスやクエリ文字列は保存しません。上限超過時は 60 日以上未参照・低ヒットのエントリから優先的に削除されます。
- **閲覧・検索・部分削除＆用語集への即修正：** 設定画面の **キャッシュを閲覧・検索** から保存済みエントリを新しい順／ヒット数順（`×N`）で表示でき、原文・訳文・モデル名・言語コード・ドメイン名での検索（20,000件超の走査上限時には案内を表示）、個別削除／表示中の一括削除に対応しています。各行の **用語集へ** ボタンから訳文を編集してそのまま用語集へ登録すると、他のキャッシュを消さずに該当エントリだけを自動削除します。
- **クリア：** いつでも **キャッシュを消去** で全消去できます（ボタンには現在のエントリ数が表示されます）。

適応型キャッシュおよび用語集学習の設計仕様は [docs/adaptive-cache-requirements.md](docs/adaptive-cache-requirements.md) を参照してください。

## 用語集（Glossary）

TSV 形式の辞書を読み込み（Options → Glossary）、特定の用語の訳を固定します。各行は `source<TAB>translation`（ソースと訳をタブ区切り）で、2列目を空にするとその用語を翻訳せず原文のまま残します。マッチングは大文字小文字を区別します。`#target: ja` という行を入れると、その用語集がどの言語への翻訳用なのかを宣言できます。以降、そのターゲット言語が選択されているときだけ用語集が適用されます（用語集は特定の1言語へのマッピングなので、この方法が推奨です）。

2つのレベルで機能します：

- **文の中** — 翻訳対象のテキスト内で見つかった用語集の用語が、ハードヒントとしてプロンプトに注入されます。これによりモデルは固有名詞の訳を一貫させます（例: *The Companions* → *同胞団* をどこでも同じ訳に）。マッチした用語だけが送信されるため、大きな辞書でも問題ありません。
- **セグメント全体** — セグメントが用語集の用語*のみ*で構成される場合、モデルをバイパスしてマッピングが直接適用されます。これは、コンテキストのない短いラベルを小さなモデルが壊してしまうのを防ぐ確実な方法です。たとえば `About<TAB>概要` を追加しておけば、ナビ見出しの "About" は常に "概要" になります（壊れた "について" にはなりません）。

セグメント全体のマッチは翻訳キャッシュより優先されます。また、用語集を読み込んだりクリアしたりするとキャッシュが消去されます（同じソーステキストが異なる訳になりうるため）。固定プロンプト形式のモデル（TranslateGemma、Hunyuan-MT）ではセグメント全体の処理のみ適用されます。指示ブロックをプロンプトに注入すると出力が壊れるためです。

- **用語候補の自動提案（任意・既定オフ）：** Options → Glossary で **用語候補を自動で収集する** を有効にすると、繰り返し現れる短い用語（3回以上、または複数サイト）や訳揺れが起きた用語をローカルで自動検出し、設定画面の候補キューに表示します。訳文を選んでまとめて登録・却下できるため、ユーザー承認なしに用語集が書き換わることはありません。
- **ドメイン別プロファイル＆未参照用語の棚卸し：** ホスト名単位の利用統計（ホスト名のみ保存）をもとに、1ページで40語の上限を超える用語が一致した際は現在閲覧中のサイトでよく使う用語を優先してプロンプトへ投入します。また、60日以上参照されていない用語を設定画面に一覧表示し、一括削除で棚卸しできます。

## YouTube 字幕翻訳

英語などの YouTube 動画を、日本語字幕で見られます。字幕テキストはローカル LLM にだけ送信され、外部サービスには送られません。

- **対象**: 通常動画の `watch` ページとショート（`/shorts/<id>`）。ライブ配信・他サイトは未対応
- **使い方**: 動画ページで拡張機能のポップアップを開き、「YouTube の字幕を翻訳」をオンにする（設定 → Web翻訳・表示の「YouTube字幕翻訳を自動でオン」を有効にすると動画を開いた時点で自動開始します）
- **表示**: ポップアップの「原文と訳を併記する（バイリンガル）」で、原文＋訳の併記／訳のみを切り替えられます
- **カスタマイズ**: ポップアップから字幕の文字サイズと背景の濃さ（透過度）を調整でき、プレイヤー上の字幕をドラッグして好きな位置へ移動できます（ダブルクリックや位置リセットにも対応）。また設定 → Web翻訳・表示から「字幕の先読み時間（5〜60秒・既定20秒）」を調整できます
- **仕組み**: プレイヤーが使う字幕トラック（`/api/timedtext`）を `json3` で取得し、文単位に連結して既存の翻訳パイプラインで翻訳、プレイヤー上にオーバーレイ表示します。ネイティブ字幕は視覚的に隠します（DOM には残します）
- **注意**: 初回は字幕取得と翻訳に数秒かかります。字幕が存在する動画でのみ動作します
- **追従仕上げ**: 再生速度の変更でプリフェッチ窓を即時拡大し、シークやブラウザの戻る/進むではセッションを再構築、再生位置から離れた実行中の翻訳リクエストは中断します

仕様と制限は [docs/youtube-captions-requirements.md](docs/youtube-captions-requirements.md)、追従仕上げの変更は [docs/youtube-captions-phase4.md](docs/youtube-captions-phase4.md) を参照してください。

## PDF 翻訳

論文や技術資料の PDF を、開いたままオンデバイスで翻訳して読めます。PDF のテキストはローカル LLM にだけ送信され、外部サービスには送られません。

- **対象**: ローカル PDF（ビューアのファイル選択 / ドラッグ&ドロップ）と、`.pdf` で終わるタブ URL（arXiv の `/pdf/<id>` リンク含む）。拡張子なしでも `application/pdf` を返す URL は HEAD プローブで判定（FR-12）。スキャン PDF は Options → PDF で vision モデルを指定することで OCR 翻訳に対応
- **使い方**: PDF タブでポップアップを開き、「この PDF を翻訳」を押すとビューアが新しいタブで開き、翻訳を開始します。file URL アクセス未許可なら、ビューアのドロップゾーンから開いてください
- **表示**: 各ページを白い紙として描画。**訳文**（初期値）は原文の各段落位置に日本語を重ね、原文そのままの見た目で日本語化。**原文**は元 PDF のみ。**対訳**はページ下に対訳テキストを追加。ズーム、ダークモード、ページ番号ジャンプ、目次・サムネイルサイドバー、テキスト検索に対応
- **自動リダイレクト（任意・既定オフ）**: Options → PDF で「オンライン PDF を自動で翻訳ビューアで開く」を有効化すると、開いた PDF を自動的に翻訳ビューアへ切り替えます（ツールバーのリンクからいつでも元の組み込みビューアへ戻れます）
- **仕組み**: Mozilla pdf.js（Apache-2.0、`vendor/pdfjs/` に同梱）でページを描画しテキストを抽出。段落を復元（行連結・ハイフン結合・2カラム判定）してから既存の TRANSLATE パイプラインで翻訳するため、キャッシュや用語集もそのまま効きます
- **書き出し**: 「訳 PDF を保存」で各ページに訳文を重ねた PDF をダウンロード。画像ベース（ページ毎 JPEG）のため出力テキストは選択不可。長い訳文は元の文字ボックスに収まるよう自動縮小
- **注意**: CJK フォント埋め込みによる選択可能テキスト出力は今後の拡張候補

仕様とフェーズ計画は [docs/pdf-translation-requirements.md](docs/pdf-translation-requirements.md) を参照してください。

## 画像翻訳（右クリック）

ページ上の画像（図表、スクリーンショット、スライドなど）を右クリックして、その場で翻訳できます。画像はローカル LLM サーバーにだけ送信され、外部サービスには送られません。

- **使い方**: Options → PDF セクションの「右クリックメニューから画像を翻訳」を有効にし、OCR モデルを選択します。画像を右クリックして「Translate this image」を選ぶと OCR と翻訳が実行されます。有効化時に全ウェブサイトへのアクセス許可を求めます
- **表示**: 行の位置を返す OCR プロファイル（`paddle-spotting` / `dots-json` など）では、`object-fit` / `object-position` に合わせて画像の上に訳文を重ねて表示します。右上のツールバーから **原文切替**・**対訳パネル切替**・**訳文コピー**・**閉じる** を操作できます。位置情報がない場合や画像要素を特定できない場合は、コピー機能付きの対訳パネルを画像の近くに表示します
- **仕組み**: 画像を長辺上限に縮小してローカルサーバーの vision モデルで OCR し、既存の翻訳パイプラインで翻訳します。スキャン PDF の OCR と同じ設定（OCR モデル・プロファイル・解像度）を共用します
- **注意**: 画像 OCR の結果は同一ページ内のメモリ LRU キャッシュ（最大24件・ディスクには保存しません）に保持されるため、同じ画像を再度開く際の OCR を省略できます（翻訳結果は既存の翻訳キャッシュ設定に従います）。CSS の背景画像は対訳パネル表示になります

仕様は [docs/image-translation-requirements.md](docs/image-translation-requirements.md) を参照してください。

## ファイル構成

```
├── manifest.json          # 拡張機能マニフェスト (MV3)
├── translate-client.js    # 共有 TRANSLATE プロトコルクライアント（content・各ページ・PDF ビューア）
├── languages.js           # 言語一覧・リクエスト形式判定・権限パターン
├── provider-transport.js  # 共有プロバイダー HTTP トランスポート
├── prompt-templates.js    # バックグラウンドと Options で共有する組み込みプロンプトテンプレート
├── hash.js                # 共有 cyrb53 ハッシュ
├── i18n.js                # 共有 i18n コア（ページ辞書は各ページ側）
├── settings/
│   ├── defaults.js        # DEFAULT_SETTINGS（唯一の定義元）
│   └── client.js          # ページ共通の設定読み込み・差分保存ヘルパー
├── cache/                 # 翻訳キャッシュ（バックグラウンドワーカー）
│   ├── store.js           # IndexedDB スキーマ/接続 + v1→v2 移行（LctCacheStore）
│   └── cache.js           # メモリ層・適応型昇格・削除・統計・cache* API
├── background/            # バックグラウンドワーカー
│   ├── entry.js           # エントリポイント（ワーカーのファイルを順に読み込む）
│   ├── core.js            # ブラウザ API、デバッグ・perf ヘルパー
│   ├── providers.js       # プロバイダ検出・モデル一覧
│   ├── settings-store.js  # 設定キャッシュ
│   ├── glossary.js        # 用語集マッチングとプロンプトヒント
│   ├── glossary-candidates.js # 用語候補収集・ドメイン別プロファイル・未参照統計
│   ├── prompt.js          # プロンプトテンプレートと応答パース
│   ├── provider-calls.js  # Ollama/OpenAI 互換の低レベル HTTP 呼び出し・OCR・localhost 検証
│   ├── translate.js       # 翻訳パイプライン・バッチ・キャッシュ・用語集
│   ├── content-injection.js # コンテンツスクリプト登録・各エントリポイント
│   ├── captions-bridge.js # YouTube 字幕ブリッジ
│   ├── pdf-bridge.js      # PDF の probe/fetch
│   ├── pdf-redirect.js    # PDF 自動リダイレクト（任意 opt-in、DNR）
│   ├── image-bridge.js    # 画像翻訳用の画像取得/data URL ヘルパー
│   ├── messages.js        # メッセージルーター
│   └── lifecycle.js       # インストール・コンテキストメニュー・ショートカット
├── content/               # 注入されるページ側スクリプト断片（この順で読み込み）
│   ├── core.js            # 起動処理・compose 配線・設定リスナー
│   ├── text-extract.js    # ブロック本文抽出の共通正規化
│   ├── dom.js             # テキスト抽出・文分割・差し替え
│   ├── selection-dom.js   # 選択範囲・Shadow DOM・部分テキストノードのヘルパー
│   ├── widget.js          # 進捗ピル・トースト・ページ言語判定
│   ├── page.js            # ページ翻訳・自動翻訳
│   ├── messages.js        # メッセージルーター
│   ├── selection.js       # 選択範囲翻訳・フローティングボタン
│   ├── hover.js           # ホバー段落翻訳
│   ├── image-overlay.js   # 画像翻訳オーバーレイ UI
│   ├── image.js           # 画像 OCR + 翻訳フロー
│   ├── captions.js        # YouTube 字幕ブリッジ
│   └── startup.js         # 初回の設定取得と設定変更リスナー
├── compose/               # 入力欄でのその場翻訳
│   ├── policy.js          # 対象判定と下書きの上限
│   ├── session.js         # プレビュー・差し替え・undo・古い結果の破棄
│   ├── split.js           # 長文下書きのチャンク分割
│   ├── textarea.js        # textarea の読み書きと復元
│   ├── contenteditable.js # プレーンテキスト contenteditable アダプター
│   ├── ui.js              # トリガー・プレビュー・操作 UI
│   └── controller.js      # フォーカス・IME・翻訳・ライフサイクル制御
├── captions/              # YouTube 字幕翻訳
│   ├── parser.js          # 字幕の解析・文単位への連結
│   ├── fetcher.js         # 字幕の取得（プレイヤー捕捉 → 直接取得）
│   └── session.js         # 再生同期・翻訳キュー・オーバーレイ
├── mail/                  # Gmail / Outlook メールバナー翻訳（メールホスト限定）
│   ├── lang-detect.js     # 軽量な言語判定
│   ├── body-finder.js     # 本文候補の走査・可視性判定・ネスト除外の共通ヘルパー
│   ├── gmail.js           # Gmail 本文ファインダー
│   ├── outlook.js         # Outlook 読み取りペイン本文ファインダー
│   └── session.js         # 共有バナー・その場翻訳/復元セッション
├── pdf/                   # PDF 翻訳ビューア
│   ├── viewer.html        # ビューア画面（ドロップゾーン、ツールバー、進捗）
│   ├── viewer.css         # ビューアのスタイル
│   ├── viewer.js          # pdf.js 配線、翻訳キュー、モード切替
│   ├── navigation.js      # ページ番号ジャンプ、目次、リダイレクト URL ヘルパー
│   ├── sidebar.js         # 目次ツリー・遅延サムネイルサイドバー
│   ├── search.js          # 文書内検索バー・ハイライト・一致移動
│   ├── ocr-viewer.js      # ビューア向けスキャン PDF OCR パイプライン
│   ├── renderer.js        # Canvas 描画・サムネイル・オーバーレイ配置
│   ├── translate-runner.js # 可視ページ優先の翻訳キューとキャンセル制御
│   ├── export.js          # TXT およびラスター訳 PDF の書き出し
│   ├── viewer-helpers.js  # ビューア純粋ロジック（優先チャンク、検索、書き出し）
│   ├── paragraphs.js      # テキストアイテム → 読み順段落復元
│   ├── layout.js          # CJK ラップ + ボックス収めフォントサイズ
│   ├── pdf-write.js       # 依存なし JPEG 埋め込み PDF ライタ
│   ├── pdf-store.js       # PDF バイト列の IndexedDB 受け渡し
│   └── ocr.js             # スキャン PDF OCR ヘルパー（解析・プロファイル・キャッシュキー）
├── popup/
│   ├── popup.html         # ポップアップ UI
│   ├── popup.css          # ポップアップのスタイル
│   ├── popup-i18n.js      # ポップアップの en/ja 文字列
│   ├── popup.js           # ポップアップのコア
│   ├── providers.js       # プロバイダ状態バナー・モデル
│   ├── translation.js     # 翻訳/中断/復元コントロール
│   ├── youtube.js         # YouTube 字幕コントロール
│   ├── pdf.js             # PDF ボタン・probe
│   ├── events.js          # ポップアップのイベント配線
│   └── resize.js          # ポップアップサイズ保持
├── options/
│   ├── options.html       # 設定画面
│   ├── options.css        # 設定画面のスタイル
│   ├── i18n.js            # 設定画面の en/ja 文字列
│   ├── options.js         # 設定画面のコア（設定読み書き・未保存検知・確認ダイアログ）
│   ├── pickers.js         # 言語・モデル・シンプル選択ピッカーとモデル一覧取得
│   ├── prompts.js         # プロンプトテンプレート編集
│   ├── glossary.js        # 用語集エディタ・候補・インサイト
│   ├── cache.js           # キャッシュ操作・統計バー・キャッシュブラウザ
│   ├── autotranslate.js   # 全サイト権限トグル・除外リスト
│   └── events.js          # 設定画面のイベント配線・サイドバーナビゲーション
├── translator/
│   ├── translator.html    # 単体翻訳ページ
│   ├── translator.css     # 単体翻訳ページのスタイル
│   ├── i18n.js            # 単体翻訳ページの en/ja 文字列
│   └── translator.js      # 単体翻訳ページのロジック
├── components/            # 複数の拡張ページで共有する UI
│   ├── picker.js          # 言語/モデルピッカー + シンプルセレクト
│   └── toast.js           # トースト通知
├── vendor/pdfjs/          # Mozilla pdf.js prebuilt（Apache-2.0、NOTICE 参照）
├── docs/                  # 機能要件定義書
├── tests/                 # Node ユニットテスト + e2e/run-e2e.py（Playwright）
├── tools/                 # mock-llm-server.mjs、bench-server-concurrency.mjs
├── assets/                # README 用画像
├── icons/                 # 拡張機能アイコン
├── AGENTS.md              # コーディングエージェント向けリポジトリメモ
├── LICENSE
├── README.md
└── README.ja.md
```

## テスト

Node のユニットテストはすべてブラウザ不要・オフライン（Node `vm` + シム）で動作し、pass/fail 件数を出力して失敗時は非ゼロ終了します。リポジトリルートで単体実行できます：

```
node tests/<name>.mjs
```

Windows で全ユニットテストを実行する場合（PowerShell；古いドキュメントの bash ループは pwsh では動きません）：

```powershell
$failed = @()
Get-ChildItem tests -Filter *.mjs | Where-Object { $_.Name -notmatch 'source|fixture' } | ForEach-Object {
  node $_.FullName | Out-Null
  if ($LASTEXITCODE -ne 0) { $failed += $_.Name }
}
if ($failed.Count -gt 0) { Write-Output ("FAILED: " + ($failed -join ', ')); exit 1 }
Write-Output "ALL UNIT SUITES PASSED"
```

主なスイート：

- **配線・不変条件：** `scriptlists-test.mjs`（manifest/entry/content script/HTML のリスト）、`no-undef-test.mjs`（未定義識別子）、`settings-keys-test.mjs`、`i18n-consistency-test.mjs`
- **バックグラウンド・キャッシュ：** `background-*`、`cache-adaptive-test.mjs`、`cache-browser-test.mjs`、`cache-store-test.mjs`（IndexedDB の移行・バックフィル・フォールバック）
- **コンテンツ・各機能：** `image-translation-test.mjs`、`image-translation-flow-test.mjs`（OCR→翻訳→オーバーレイ、キャッシュ、エラー、キャンセル）、`hover-translation-test.mjs`、`selection-translation-test.mjs`、`compose-*-test.mjs`、`caption-*-test.mjs` / `caption-selftest.mjs`、`mail-*-test.mjs`（Gmail + Outlook）、`pdf-*-test.mjs`、`popup-*-test.mjs`、`options-*-test.mjs`、`translator-test.mjs`
- **共有 UI・ヘルパー：** `components-ui-test.mjs`、`languages-test.mjs`、`core-utils-test.mjs`、`provider-*-test.mjs`、`commands-*-test.mjs`

### エンドツーエンド（Playwright）

`tests/e2e/run-e2e.py` は展開済み拡張機能をヘッドレス Chromium で起動し、組み込みのモック LLM サーバーとフィクスチャ HTTP サーバーに対して動作を検証します（ネットワークや実モデルは不要）。拡張機能の読み込み、Options/単体翻訳/ポップアップ各ページ、ページ・対訳・自動翻訳、画像翻訳（OCR・オーバーレイ・Escape・OCR キャッシュ再利用）、PDF ビューア（テキスト PDF + スキャン OCR、キャッシュ/失敗時リトライ、ナビゲーション/検索/サイドバー/書き出し、自動リダイレクト）、入力欄翻訳、キャッシュ/用語集、ホバー/選択翻訳、Gmail/Outlook メールバナー、YouTube 字幕をカバーします。

```
python tests/e2e/run-e2e.py
```

Python 3 と `playwright` が必要です。`E2E_HEADED=1` で画面あり起動、`E2E_BROWSER=/path/to/chromium` で使用ブラウザを上書きできます。YouTube と PDF 自動リダイレクトの確認では、必要なホスト権限を付与した一時的な拡張機能コピーを起動します。各チェックは `ok`/`FAIL` を出力し、失敗時は非ゼロ終了します。

## 開発

拡張機能は純粋なバニラ JavaScript です。ビルドは不要です：

- Node.js・npm・バンドラー・Docker は不要です
- ブラウザ上で直接動作します

### デバッグログ

Options（オプション）→ Output Settings で **"Enable debug logging"** を有効にして保存してください。

ログを見るには、`about:debugging#/runtime/this-firefox` を開き、**Locallate** を見つけ、**Inspect** をクリックします。`[Background]` プレフィックスのメッセージが Console タブに表示されます。

## ライセンス

MIT — [LICENSE](LICENSE) を参照してください。

このプロジェクトは [Eldoprano/offline-browser-translate](https://github.com/Eldoprano/offline-browser-translate) をベースにしています。
