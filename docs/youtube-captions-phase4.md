# YouTube 字幕翻訳 Phase 4 フォローアップ（追従仕上げ）

- 対象: 本リポジトリ (Local LLM Translator)
- 前提: [youtube-captions-requirements.md](youtube-captions-requirements.md) は Phase 1 完了時点でクローズ済み。本書はその後続として、同書 Phase 4 のうち再生追従に関する項目を扱う
- ステータス: 実装・ユニットテスト済み（実機確認は利用者環境で手動確認が必要）

## 1. 目的

再生中の字幕取りこぼし・遅延を減らす。対象は次曲の追従まわりに限定する。

1. **`ratechange` 対応** — 再生速度変更時にプリフェッチ窓を即座に再計算する
2. **`popstate` 対応** — ブラウザの戻る/進むでもセッションを再構築する
3. **in-flight abort** — シーク先が大きく変わった・teardown・動画遷移時に実行中の翻訳リクエストを中断する
4. **セッション内メモの整理** — 動画遷移・無効化時にセッション内メモをクリアする

## 2. 要件

### FR-P4-1 ratechange

- `video` の `ratechange` イベントで即座に `prefetch()` を呼び、`playbackRate` に比例したプリフェッチ窓を広げる/反映する
- teardown で必ずリスナーを解除する

### FR-P4-2 popstate

- `window` の `popstate` で既存の `yt-navigate-finish` と同じナビゲーション処理を行う
- `session.videoId` 比較により、`yt-navigate-finish` や 250ms tick フォールバックと重複しても冪等にする
- YouTube 以外・非動画ページへ戻った場合は字幕を無効化する

### FR-P4-3 in-flight abort

- `TRANSLATE` は任意の `requestId` を受け取れるようにする。`requestId` がある場合のみ背景側で `AbortController` を登録する
- `CANCEL_TRANSLATE` メッセージで該当 `requestId` の実行を中断する
- 中断はプロバイダへの fetch まで透過する。中断エラー (`name === 'AbortError'`) はリトライ・per-item フォールバックへ進まず、キャッシュにも書き込まない
- セッション側はローカル race も併用し、シーク等で背景の応答を待たずに次の cue へ進める
- `seeked` では、in-flight cue が新しい再生位置のプリフェッチ窓（`endMs > nowMs - 1000 && startMs <= nowMs + PREFETCH_AHEAD_MS * rate`）の外にある場合のみ中断する。窓内なら従来どおり継続する
- teardown（disable / 画面遷移 / 言語 rebuild / セッション差し替え）では常に in-flight を中断する
- 中断された cue は失敗回数にカウントせず `pending` に戻す

### FR-P4-4 セッション内メモ

- `disable()` と動画 ID 変化時（`handleNavigation`）に `memory.clear()` を行う
- 同一動画内のセッション差し替えではメモを維持し、同一文言の再翻訳を避ける

## 3. 実装メモ

| ファイル | 変更 |
| --- | --- |
| `captions/session.js` | `ratechange`/`popstate` リスナー、`requestId` 付与、`cancelInflight`、ローカル中断 race、シーク窓判定、teardown 中断、メモリクリア |
| `translate-client.js` | `options.requestId` の透過、`cancel(send, requestId)` 追加 |
| `background/messages.js` | `TRANSLATE` の `requestId` → `AbortController` 登録、`CANCEL_TRANSLATE` ケース、`{ signal }` を `translate()` へ受け渡し |
| `background/translate.js` | `options.signal` を全翻訳経路（プロバイダ呼び出し・PLaMo/plain フォールバック）へ透過、`AbortError` は再試行せず再 throw、キャッシュ保存前の abort チェック |
| `provider-transport.js` | `fetchWithTimeout` の外部 `AbortSignal` 対応（タイムアウトと区別、リスナー解除） |
| `tests/caption-session-test.mjs` | ratechange / popstate / シーク中断・維持 / disable 中断 / メモリクリアの回帰テスト追加 |
| `tests/provider-transport-test.mjs` | 外部 signal 中断・事前中断のテスト追加 |
| `tests/provider-adapters-test.mjs` | プロバイダアダプタの signal 透過（リトライ含む）テスト追加 |
| `tests/background-cancel-test.mjs` | `TRANSLATE` + `CANCEL_TRANSLATE` の背景結合テスト（新規） |

プロトコル上の注意:

- `requestId` を付けない既存の `TRANSLATE` は従来どおり動作する（AbortController も登録しない）
- `CANCEL_TRANSLATE` は既に完了・未知の `requestId` には `{ ok: false }` を返す
- 中断は通常の `[Background] Error:` ログを出さず `{ error: 'Translation aborted' }` を返す

## 4. 対象外（今回見送り）

- ライブ配信への対応
- DOM `.ytp-caption-segment` フォールバック
- 表示秒数・プリフェッチ秒数のオプション露出
- `vssId` による翻訳済みトラック除外（仕様未確認）
- 8 秒以内優先度の引き上げ（背景は item priority を未使用で、現行キューは時系列順のため実益なし）

## 5. テスト

```powershell
node tests/caption-session-test.mjs
node tests/caption-selftest.mjs
node tests/caption-wiring-test.mjs
node tests/caption-capture-test.mjs
node tests/provider-transport-test.mjs
node tests/provider-adapters-test.mjs
node tests/background-cancel-test.mjs
```

実機確認（手動）: YouTube 動画で字幕 ON → 再生速度変更 → 前後シーク・ブラウザ戻る/進むで字幕が追従し、古いリクエストが残らないこと。
