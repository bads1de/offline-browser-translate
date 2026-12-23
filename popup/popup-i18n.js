/**
 * Popup UI translations (English / Japanese).
 *
 * The popup follows the UI language chosen on the settings page
 * (settings.uiLanguage: 'auto' | 'en' | 'ja'); 'auto' resolves from the
 * browser's locale. Static HTML is tagged with data-i18n attributes and
 * painted by applyI18nStatic() below; strings that popup.js builds at
 * runtime (toasts, banners, picker labels, ...) go through t(). The shared
 * helpers live in the root i18n.js.
 */

const POPUP_I18N = {
    en: {
        'page.title': 'Locallate',

        // Header
        'header.subtitle': 'Privacy-first translation with local LLMs',
        'openFullSettings': 'Open full settings page',
        'status.checking': 'Checking...',
        'status.checkError': 'Error checking providers',
        'status.connected': 'Connected: {providers}',
        'status.corsOllama': 'Ollama is running but blocking the extension (CORS)',
        'status.corsLmstudio': 'LMStudio is running but blocking the extension (CORS)',
        'status.noProviders': 'No providers found',

        // Main controls
        'model.label': 'Model',
        'model.loading': 'Loading models...',
        'model.noneFound': 'No models found',
        'model.loadError': 'Error loading models',
        'model.select': 'Select a model',
        'model.searchPlaceholder': 'Search models…',
        'model.refresh': 'Refresh models',
        'lang.to': 'Translate to',
        'lang.searchPlaceholder': 'Search languages…',
        'sourceLang.label': 'Source language:',
        'sourceLang.useDetected': 'Use detected',
        'status.detecting': 'detecting...',
        'status.unknown': 'unknown',
        'translate.page': 'Translate Page',
        'translate.loading': 'Translating...',
        'translate.cancel': 'Cancel translation',
        'restore.original': 'Original',
        'restore.translated': 'Translated',
        'restore.restore': 'Restore',
        'restore.toggleTitle': 'Toggle original/translated',
        'page.bilingual': 'Bilingual mode (original + translation)',

        // YouTube captions
        'youtube.captionBtn': 'Translate YouTube captions',
        'youtube.captionOn': 'YouTube captions: translating',
        'youtube.captionLoading': 'YouTube captions: loading…',
        'youtube.captionOff': 'Translate YouTube captions',
        'youtube.bilingual': 'Show original + translation (bilingual)',
        'youtube.fontSize': 'Size',
        'youtube.bgOpacity': 'Opacity',
        'youtube.dragHint': 'Drag captions on video to move',
        'youtube.resetPos': 'Reset position',

        // PDF translation
        'pdf.translateBtn': 'Translate this PDF',
        'pdf.openLocal': 'Open local PDF…',
        'pdf.preparing': 'Preparing…',
        'toast.pdfOnly': 'Open a PDF tab first',
        'toast.pdfFail': 'Could not fetch the PDF: {message}',
        'toast.pdfForbidden': 'The PDF is blocked (403). Save it with Ctrl/Cmd+S and open it via "Open local PDF…".',
        'toast.pdfTooLarge': 'This PDF is too large (over 100MB).',
        'toast.pdfFileHint': 'This is a file:// tab. Allow file URL access for the extension, or open the file via "Open local PDF…".',

        // Toasts
        'toast.selectModel': 'Please select a model first',
        'toast.youtubeOnly': 'Open a YouTube video or Shorts page first',
        'toast.youtubeOn': 'YouTube caption translation on',
        'toast.youtubeOff': 'YouTube caption translation off',
        'toast.youtubeFail': 'Could not start caption translation: {message}',
        'toast.youtubePosReset': 'Caption position reset',
        'toast.corsBlocked': 'Your LLM provider is blocking the extension (CORS). See the setup instructions above.',
        'toast.noProvider': 'No LLM provider running. Start Ollama or LMStudio first.',
        'toast.error': 'Error: {message}',

        // Footer
        'openTranslator': '📝 Open Translator',
        'footer.privacy': 'All translations stay on your device',
        'resize.handle': 'Drag to resize',

        // Picker shared strings
        'picker.pinned': 'Pinned',
        'picker.allLanguages': 'All languages',
        'picker.allModels': 'All models',
        'picker.noLangMatch': 'No languages match your search',
        'picker.noModels': 'No models available',
        'picker.noModelMatch': 'No models match your search',
        'picker.pin': 'Pin {name}',
        'picker.unpin': 'Unpin {name}',

        // Setup banners (HTML — our own strings, shown via innerHTML as before)
        'banner.noModels': `<div style="font-weight: bold; margin-bottom: 4px; color: var(--yellow, #E3C9A0);">No translation models found</div>
            <div>Your LLM provider is connected, but you have not downloaded a translation model yet.</div>
            <div style="margin-top: 6px;">Recommended model:</div>
            <div style="background: var(--bg1, #12121A); padding: 4px 8px; border-radius: 4px; font-family: monospace; display: flex; align-items: center; justify-content: space-between; margin-top: 4px;">
                <code>ollama pull translategemma</code>
            </div>
            <div style="margin-top: 6px; font-size: 11px; opacity: 0.8;">Or download a model in LMStudio (search for "translate"). Click the refresh button above when done.</div>`,
        'banner.corsOllama': `<div style="font-weight: bold; margin-bottom: 4px; color: var(--yellow, #E3C9A0);">Ollama is blocking the extension</div>
            <div>Ollama is running, but it is not allowing requests from browser extensions (CORS policy).</div>
            <div style="margin-top: 6px;">Fix: start Ollama with the environment variable <code style="background: var(--bg1, #12121A); padding: 1px 4px; border-radius: 3px;">OLLAMA_ORIGINS=*</code> (e.g. add <code style="background: var(--bg1, #12121A); padding: 1px 4px; border-radius: 3px;">Environment="OLLAMA_ORIGINS=*"</code> to its systemd unit, or set it in the app's environment).</div>
            <div style="margin-top: 6px; font-size: 11px; opacity: 0.8;"><a href="https://github.com/Eldoprano/offline-browser-translate/blob/main/docs/ollama-cors-setup.md" target="_blank" style="color: var(--accent, #C93A52);">More detailed instructions here</a>. Click the refresh button above when done.</div>`,
        'banner.corsLmstudio': `<div style="font-weight: bold; margin-bottom: 4px; color: var(--yellow, #E3C9A0);">LM Studio is blocking the extension</div>
            <div>LM Studio server is running, but Cross-Origin Resource Sharing (CORS) is disabled.</div>
            <div style="margin-top: 6px; line-height: 1.4;">
                To enable CORS:
                <ol style="margin: 4px 0; padding-left: 18px;">
                    <li>Open <b>LM Studio</b></li>
                    <li>Go to the <b>Developer</b> tab (server icon on the left sidebar)</li>
                    <li>Under <b>Server Settings</b>, activate <b>"Enable CORS"</b></li>
                    <li>Restart the server</li>
                </ol>
            </div>
            <div style="margin-top: 6px; font-size: 11px; opacity: 0.8;">Click the refresh button above when done.</div>`,
        'banner.noProvider': `<div style="font-weight: bold; margin-bottom: 4px; color: var(--yellow, #E3C9A0);">No LLM provider detected</div>
            <div>To use this extension, you need a local LLM server running:</div>
            <ol style="margin: 6px 0 2px 18px; padding: 0;">
                <li>Install <a href="https://ollama.com" target="_blank" style="color: var(--accent, #C93A52);">Ollama</a> or <a href="https://lmstudio.ai" target="_blank" style="color: var(--accent, #C93A52);">LMStudio</a></li>
                <li>Load a translation model (e.g. <code style="background: var(--bg1, #12121A); padding: 1px 4px; border-radius: 3px;">ollama pull translategemma</code>)</li>
                <li>Click the refresh button above</li>
            </ol>
            <div style="margin-top: 4px; font-size: 11px; opacity: 0.8;">llama.cpp, vLLM and other OpenAI-compatible servers also work. Put their base URL in the LMStudio URL field.</div>`
    },

    ja: {
        'page.title': 'Locallate',

        // ヘッダー
        'header.subtitle': 'ローカル LLM によるプライバシー重視の翻訳',
        'openFullSettings': '設定ページを開く',
        'status.checking': '確認中...',
        'status.checkError': 'プロバイダーの確認中にエラーが発生しました',
        'status.connected': '接続済み: {providers}',
        'status.corsOllama': 'Ollama は起動していますが、拡張機能をブロックしています (CORS)',
        'status.corsLmstudio': 'LM Studio は起動していますが、拡張機能をブロックしています (CORS)',
        'status.noProviders': 'プロバイダーが見つかりません',

        // メインコントロール
        'model.label': 'モデル',
        'model.loading': 'モデルを読み込み中...',
        'model.noneFound': 'モデルが見つかりません',
        'model.loadError': 'モデルの読み込みに失敗しました',
        'model.select': 'モデルを選択',
        'model.searchPlaceholder': 'モデルを検索…',
        'model.refresh': 'モデル一覧を更新',
        'lang.to': '翻訳先',
        'lang.searchPlaceholder': '言語を検索…',
        'sourceLang.label': '元の言語:',
        'sourceLang.useDetected': '検出された言語を使用',
        'status.detecting': '検出中...',
        'status.unknown': '不明',
        'translate.page': 'ページを翻訳',
        'translate.loading': '翻訳中...',
        'translate.cancel': '翻訳をキャンセル',
        'restore.original': '原文',
        'restore.translated': '訳文',
        'restore.restore': '復元',
        'restore.toggleTitle': '原文/訳文を切り替えます',
        'page.bilingual': '対訳モード（原文の下に訳文を表示）',

        // YouTube 字幕
        'youtube.captionBtn': 'YouTube の字幕を翻訳',
        'youtube.captionOn': 'YouTube 字幕: 翻訳中',
        'youtube.captionLoading': 'YouTube 字幕: 読み込み中…',
        'youtube.captionOff': 'YouTube の字幕を翻訳',
        'youtube.bilingual': '原文と訳を併記する（バイリンガル）',
        'youtube.fontSize': '文字サイズ',
        'youtube.bgOpacity': '背景の濃さ',
        'youtube.dragHint': '動画上の字幕はドラッグで移動可能',
        'youtube.resetPos': '位置をリセット',

        // PDF 翻訳
        'pdf.translateBtn': 'この PDF を翻訳',
        'pdf.openLocal': 'ローカル PDF を開く…',
        'pdf.preparing': '準備中…',
        'toast.pdfOnly': 'PDF タブを開いてから使ってください',
        'toast.pdfFail': 'PDF を取得できませんでした: {message}',
        'toast.pdfForbidden': 'PDF がブロックされました (403)。Ctrl/Cmd+S で保存し、「ローカル PDF を開く…」から開いてください。',
        'toast.pdfTooLarge': 'PDF が大きすぎます (100MB 超)。',
        'toast.pdfFileHint': 'このタブは file:// です。拡張機能の「ファイルの URL へのアクセス」を許可するか、「ローカル PDF を開く…」から開いてください。',

        // トースト
        'toast.selectModel': '先にモデルを選択してください',
        'toast.youtubeOnly': 'YouTube の動画またはショートを開いてから使ってください',
        'toast.youtubeOn': 'YouTube 字幕翻訳をオンにしました',
        'toast.youtubeOff': 'YouTube 字幕翻訳をオフにしました',
        'toast.youtubeFail': '字幕翻訳を開始できませんでした: {message}',
        'toast.youtubePosReset': '字幕の位置をリセットしました',
        'toast.corsBlocked': 'LLM プロバイダーが拡張機能をブロックしています (CORS)。上記のセットアップ手順を確認してください。',
        'toast.noProvider': 'LLM プロバイダーが起動していません。先に Ollama または LM Studio を起動してください。',
        'toast.error': 'エラー: {message}',

        // フッター
        'openTranslator': '📝 翻訳ページを開く',
        'footer.privacy': 'すべての翻訳は端末内で処理されます',
        'resize.handle': 'ドラッグでサイズを変更できます',

        // ピッカー共通
        'picker.pinned': 'ピン留め',
        'picker.allLanguages': 'すべての言語',
        'picker.allModels': 'すべてのモデル',
        'picker.noLangMatch': '検索に一致する言語はありません',
        'picker.noModels': '利用可能なモデルがありません',
        'picker.noModelMatch': '検索に一致するモデルはありません',
        'picker.pin': '{name} をピン留め',
        'picker.unpin': '{name} のピン留めを解除',

        // セットアップバナー（HTML — 独自文字列のため従来どおり innerHTML で表示）
        'banner.noModels': `<div style="font-weight: bold; margin-bottom: 4px; color: var(--yellow, #E3C9A0);">翻訳モデルが見つかりません</div>
            <div>LLM プロバイダーには接続できていますが、翻訳モデルがまだダウンロードされていません。</div>
            <div style="margin-top: 6px;">おすすめのモデル:</div>
            <div style="background: var(--bg1, #12121A); padding: 4px 8px; border-radius: 4px; font-family: monospace; display: flex; align-items: center; justify-content: space-between; margin-top: 4px;">
                <code>ollama pull translategemma</code>
            </div>
            <div style="margin-top: 6px; font-size: 11px; opacity: 0.8;">または LM Studio でモデルをダウンロードしてください（"translate" で検索）。完了したら上の更新ボタンをクリックしてください。</div>`,
        'banner.corsOllama': `<div style="font-weight: bold; margin-bottom: 4px; color: var(--yellow, #E3C9A0);">Ollama が拡張機能をブロックしています</div>
            <div>Ollama は起動していますが、ブラウザー拡張機能からのリクエストを許可していません (CORS ポリシー)。</div>
            <div style="margin-top: 6px;">修正: 環境変数 <code style="background: var(--bg1, #12121A); padding: 1px 4px; border-radius: 3px;">OLLAMA_ORIGINS=*</code> を付けて Ollama を起動してください（systemd ユニットの <code style="background: var(--bg1, #12121A); padding: 1px 4px; border-radius: 3px;">Environment="OLLAMA_ORIGINS=*"</code> への追加など、アプリの環境に設定します）。</div>
            <div style="margin-top: 6px; font-size: 11px; opacity: 0.8;"><a href="https://github.com/Eldoprano/offline-browser-translate/blob/main/docs/ollama-cors-setup.md" target="_blank" style="color: var(--accent, #C93A52);">詳細な手順はこちら</a>。完了したら上の更新ボタンをクリックしてください。</div>`,
        'banner.corsLmstudio': `<div style="font-weight: bold; margin-bottom: 4px; color: var(--yellow, #E3C9A0);">LM Studio が拡張機能をブロックしています</div>
            <div>LM Studio のサーバーは起動していますが、CORS (オリジン間リソース共有) が無効です。</div>
            <div style="margin-top: 6px; line-height: 1.4;">
                CORS を有効にするには:
                <ol style="margin: 4px 0; padding-left: 18px;">
                    <li><b>LM Studio</b> を開く</li>
                    <li><b>Developer</b> タブ（左サイドバーのサーバーアイコン）を開く</li>
                    <li><b>Server Settings</b> で <b>"Enable CORS"</b> を有効にする</li>
                    <li>サーバーを再起動する</li>
                </ol>
            </div>
            <div style="margin-top: 6px; font-size: 11px; opacity: 0.8;">完了したら上の更新ボタンをクリックしてください。</div>`,
        'banner.noProvider': `<div style="font-weight: bold; margin-bottom: 4px; color: var(--yellow, #E3C9A0);">LLM プロバイダーが検出されません</div>
            <div>この拡張機能を使うには、ローカル LLM サーバーを起動する必要があります:</div>
            <ol style="margin: 6px 0 2px 18px; padding: 0;">
                <li><a href="https://ollama.com" target="_blank" style="color: var(--accent, #C93A52);">Ollama</a> または <a href="https://lmstudio.ai" target="_blank" style="color: var(--accent, #C93A52);">LMStudio</a> をインストール</li>
                <li>翻訳モデルを読み込む（例: <code style="background: var(--bg1, #12121A); padding: 1px 4px; border-radius: 3px;">ollama pull translategemma</code>）</li>
                <li>上の更新ボタンをクリック</li>
            </ol>
            <div style="margin-top: 4px; font-size: 11px; opacity: 0.8;">llama.cpp、vLLM などその他の OpenAI 互換サーバーでも動作します。ベース URL を LMStudio URL 欄に入力してください。</div>`
    }
};

// Register with the shared i18n core (root i18n.js), then paint static text
// as soon as the script runs (it sits at the end of <body>, so the DOM is
// already parsed). popup.js re-applies once settings arrive, in case the
// saved preference differs from the detected locale.
i18nRegister('popup', POPUP_I18N);
i18nUse('popup');
applyI18nStatic();
