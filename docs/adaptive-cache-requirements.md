# 適応型キャッシュ・パーソナル用語集自動育成 要件定義書

- 対象: 本リポジトリ (Local LLM Translator / `offline-browser-translate`) の翻訳キャッシュおよび用語集連携機能
- 作成日: 2026-12-25
- ステータス: **Phase 1–2 実装済み（テスト通過） / Phase 3 ドラフト**
- 関連ファイル: `cache.js`, `background/translate.js`, `background/glossary.js`, `background/messages.js`, `background/lifecycle.js`, `options/options.js`, `settings/defaults.js`

## 1. 目的

現行の翻訳キャッシュを見直し、以下の 2 点を同時に達成する。

1. **キャッシュの品質と寿命の最適化**: 一度きりしか読まない長文で永続枠が圧迫される問題や、よく使う定型表現が FIFO で押し出される問題を解消し、使い込むほど自然に体感速度が上がるキャッシュへ改善する。
2. **「使うほど自分仕様に育つ」パーソナル用語集育成**: Hermes Agent のスキル自動生成のような自己改善ループ（観測 → 抽出 → 昇格 → 剪定）を翻訳拡張に安全な形で取り入れ、頻出語・訳ブレ語・ユーザーの手動修正から用語集候補を自動収集し、ワンクリックのバッチ承認で辞書を育てられるようにする。

外部通信やリモート分析は一切追加せず、すべての観測・集計・永続化をブラウザ内ローカル（IndexedDB / `storage.local`）で完結させる。

## 2. 現行コードレビュー所見

現行実装（`cache.js`, `background/translate.js`, `background/glossary.js`, `background/messages.js`, `background/lifecycle.js`, `options/options.js`）を精査した結果、以下の 6 点の課題と既存資産を確認した。

| # | 区分 | 箇所 | 所見と影響 |
| --- | --- | --- | --- |
| R-1 | 設計課題 | `cache.js:72-91, 117-138` | **FIFO 退避で頻出訳が押し出される**: `cacheGetMany()` はヒット時に `mem` へ戻すだけで IndexedDB 側の `ts` や参照回数を更新しない。`maybeTrim()` は `ts` 昇順（書き込み時刻が古い順）で削除するため、頻繁に使う UI 文言や定番フレーズでも古いと上限（10万件）到達時に削除される。 |
| R-2 | 設計課題 | `background/translate.js:587-597` | **1回限りの長文が無条件に永続化される**: `persistResults()` は出現回数や文字数を見ずに `missGroups` 全件を IndexedDB へ書き込む。ニュース本文や PDF 段落などの再出現率が極めて低い長文が `MAX_ENTRIES = 100,000` の枠とディスク領域（`keyPath: 'k'` に原文全文を連結）を消費する。 |
| R-3 | 仕様乖離 | `cache.js:96-112`, `background/lifecycle.js:97-110`, `README.md:146` | **`session` モードでも IndexedDB に書き込んでいる**: `README.md` では「ブラウザ終了まで（`session`）」モードはメモリ保持でディスクに書かないと説明しているが、実際は `cacheSetMany()` が `cacheMode` を見ず IndexedDB に書き込み、次回起動時の `lifecycle.js` で `cacheClear()` している。クラッシュ時や終了前にディスクへ痕跡が残る。 |
| R-4 | 設計課題 | `background/messages.js:325-362`, `background/translate.js:619-623` | **1語追加のたびに既存キャッシュが論理的に全ミス・孤立化する**: `ADD_GLOSSARY_TERM`（cache quick-fix）は `cacheClear()` を呼ばず対象 1 件だけ削除しているが、`invalidateGlossary()` により次回翻訳から `glossarySig` が変わるため `promptSig` も変化する。結果として既存の全キャッシュがヒットしなくなり、古いハッシュのレコードがゴミとして IndexedDB に残留する。 |
| R-5 | 性能課題 | `cache.js:291-313` | **キャッシュ検索時の全件走査**: `cacheList({ query })` はクエリなし時は `cursor.advance(offset)` で高速だが、検索語あり時は全件カーソル走査となる。数万〜10万件規模では検索 UI がもたつく原因になる。 |
| R-6 | 構造不足 | `background/messages.js:181-234` | **ドメイン文脈が翻訳パイプラインへ渡っていない**: `TRANSLATE` ハンドラは `sender` を部分結果送信（`makePartialReporter`）にのみ使用しており、ページホスト名（ドメイン）を `translate()` / `cache` へ渡していない。ドメイン横断の出現判定やサイト別プロファイルにはホスト名（パス・クエリ除外）の受け渡しが必要。 |

**活かせる既存資産**:
- `options/options.js:756-863` および `background/messages.js:325-362` に、キャッシュ一覧から用語集へ登録する `ADD_GLOSSARY_TERM`（cache quick-fix）UI とバックエンド経路が既に実装されている。
- `background/glossary.js` は Aho-Corasick オートマトンによる部分一致と `glossaryExactIndex` による完全一致（LLM 呼び出し前の即時解決）を備えており、用語集が増えてもプロンプト肥大化（最大 40 語/バッチ）を抑えられる構造になっている。

## 3. スコープ

### 含む
- **Phase 1（キャッシュ基盤の健全化と自動選別）**:
  - `cache.js` の `session` モードを真のメモリ専用化（R-3 解消）
  - IndexedDB スキーマ v2 への無停止マイグレーション（`hits`, `lastHitAt`, `domains`, `tier` メタデータ追加）
  - 2 段階自動昇格（Admission Control: 初回は短期枠、2 回目以降または複数ページ出現で永続 Hot 枠へ昇格）
  - 頻度×鮮度（LFU/LRU ハイブリッド + Decay）による自動剪定（R-1, R-2 解消）
  - 長文セグメントの永続化上限（文字数しきい値）
- **Phase 2（パーソナル用語集の自動候補収集とバッチ承認）**:
  - 観測データからの用語候補自動抽出（訳ブレ検出・複数ページ頻出の短文/固有名詞・ユーザー手動修正）
  - `glossaryCandidates` ストアと Options 画面の「用語候補」キュー UI（バッジ通知・一括承認/却下・訳語微調整）
  - バッチ反映による `glossarySig` 変更頻度の抑制と、孤立キャッシュのクリーンアップ方針（R-4 解消）
- **Phase 3（ドメイン別プロファイルと自動棚卸し）**:
  - ドメイン（ホスト名）単位でのよく使う用語セット・トーン設定の緩やかな紐づけ
  - 長期間未ヒットの用語・キャッシュの自動剪定および棚卸し提案

### 含まない
- **用語集（Glossary）への完全自動登録（人間承認なし）**: 誤訳や多義語（`Post`, `Build`, `Issue` 等）の永久固定による品質劣化を防ぐため、用語集への最終反映は必ずユーザー承認（ワンクリック一括）を挟む。
- リモート同期・クラウドバックアップ・外部テレメトリ
- 全文検索エンジン（転置インデックスの独自実装等）の導入（R-5 は上限・上限文字数・デバウンス・走査件数キャップで現実的に対処）
- URL パスやクエリ文字列の保存（プライバシー保護のため保存はホスト名のみ）

## 4. 機能要件

### FR-1 `session` モードのメモリ専用化（R-3 対応）
- `cacheMode === 'session'` のとき、`cacheGetMany` / `cacheSetMany` は `mem`（メモリ `Map`）のみを読み書きし、IndexedDB を開かず書き込まない。
- `cacheMode === 'persistent'` のときのみ IndexedDB を読み書きする。
- `cacheMode` を `persistent` から `session` / `off` へ切り替えても既存の IndexedDB データを勝手に消去せず、明示的な「Clear cache」操作時のみ削除する（既存のユーザー期待に合わせる）。

### FR-2 観測メタデータの記録（Layer 1）
- `background/messages.js` の `TRANSLATE` ハンドラで `sender && sender.tab && sender.tab.url` からホスト名のみを安全に抽出（`http:` / `https:` 以外は `''`、パス・クエリ・ポートは保持しない）し、`translate()` の `options.host` として渡す。
- キャッシュレコードに以下のメタデータを保持する:
  - `hits`: 累計参照回数（初期値 `1`、ヒットごとにインクリメント）
  - `lastHitAt`: 最終参照タイムスタンプ（UNIX ms）
  - `domains`: 出現ホスト名の配列（重複なし、最大 5 件）
  - `tier`: `'cold'`（初回・短期枠）または `'hot'`（昇格済み永続枠）
- メタデータ更新の書き込み負荷を抑えるため、`cacheGetMany()` でのヒット更新はメモリ上で即時反映し、IndexedDB への `hits` / `lastHitAt` 書き戻しは非同期・バッチ（デバウンス 2〜5 秒、または同一キーの連続更新を間引く）で実行する。

### FR-3 2 段階自動昇格と長文制御（Layer 2 / R-1, R-2 対応）
- **永続化対象の文字数上限**: 原文テキストが `CACHE_PERSIST_MAX_CHARS`（既定 `600` 文字、設定または定数）を超える長文セグメントは、インメモリ `mem` のみに保持し IndexedDB へは永続化しない（同一セッション内の再描画や戻りは高速なまま、1回限り長文のディスク占有を防ぐ）。
- **Admission Control（自動昇格条件）**:
  - 初回翻訳時は `mem` に `tier: 'cold', hits: 1` として保持する（設定で「従来どおり初回から永続化」と「2回目以降で自動昇格（推奨）」を切り替え可能にするか、既定を自動昇格にするかは Phase 1 実装時に決定。既定は `cacheAdmissionMode: 'adaptive'` を推奨）。
  - 以下のいずれかを満たした時点で `tier: 'hot'` に昇格し、IndexedDB へ永続化する:
    1. 累計 `hits >= 2` に到達した（同一セッション内または短期枠での再出現）
    2. 異なる `domains`（2 ドメイン以上）で出現した
    3. ユーザーがキャッシュブラウザ等で手動確認・編集した
  - ※ MV3 Service Worker のスリープで `mem` が揮発しても 2 回目の出現を検知できるよう、軽量な「出現ブルームフィルタ / 直近キーハッシュリング（例: 最新 5,000 件の 64bit ハッシュのみを `storage.session` に保持）」を併用すると、Service Worker 再起動をまたいでも 2 回目出現を確実に昇格できる。
- **スコア型自動剪定（`maybeTrim` の刷新）**:
  - `MAX_ENTRIES`（既定 `100,000`）超過時、単純な `ts` 昇順ではなく以下の優先度で削除対象を選ぶ:
    1. `lastHitAt` が `CACHE_DECAY_DAYS`（既定 `60` 日）以上前のエントリを優先削除
    2. それでも超過している場合は `lastHitAt` の古い順（LRU）かつ `hits` の少ないエントリから 10% 分を削除

### FR-4 パーソナル用語集の自動候補抽出（Layer 3）
- 翻訳パイプラインまたはキャッシュ書き込みの裏側で、非同期かつ軽量に用語候補を抽出して `glossaryCandidates` ストア（上限 200 件、古い未処理候補は自動破棄）へ蓄積する。
- **抽出トリガー（いずれかを満たすもの）**:
  1. **訳ブレ検出**: 同一の短い原文（例: 1〜40 文字、または固有名詞パターン）に対し、異なる設定・コンテキスト等で異なる訳文が 2 種類以上観測された場合。候補には観測された訳文バリエーションと出現回数を保持する。
  2. **高頻度・短文の出現**: 1〜40 文字かつ句点を含まない表現で、`hits >= 3`（または 2 ドメイン以上で出現）に達し、まだ用語集に未登録のもの。
  3. **ユーザー手動修正（即時昇格候補）**: キャッシュ編集や quick-fix でユーザーが訳文を修正した場合、優先度高で候補へ登録（またはそのまま用語集へ送る既存の導線と統合）。
- **ノイズ除外ルール**:
  - 数字のみ・記号のみ・URL・メールアドレス・1 文字のみのセグメントは除外する。
  - 一般的なストップワード（英語の冠詞・前置詞単体等）や、ユーザーが一度「却下（Ignore）」した語は `ignoredCandidates` に記録して再提案しない。

### FR-5 バッチ承認 UI とキャッシュ整合性（R-4 対応）
- Options 画面の Glossary / Cache セクションに **「用語候補（自動抽出）」** パネルを追加し、未確認候補があれば件数バッジを表示する。
- 各候補行には「原文」「提案訳（複数バリエーションがある場合は選択可＋自由編集）」「出現回数・出現ドメイン数」「採用チェックボックス」「今後提案しない（却下）ボタン」を表示する。
- ユーザーが **「選択した候補を用語集に反映」** を押したタイミングで一括追加する（新メッセージ `BATCH_ADD_GLOSSARY_TERMS`）。
- **R-4（孤立キャッシュ問題）の解消方針**:
  - 用語集を更新して `glossarySig` が変わった際、古い `glossarySig` を持つキャッシュは二度とヒットしないため、以下のいずれかを明確に採用する:
    - **推奨案 A（部分無効化・タグ管理）**: 用語集反映時に追加・変更された用語を含むキャッシュエントリだけを削除するか、`glossarySig` 変更時にバックグラウンドで旧シグネチャの孤立エントリを非同期スイープする。
    - **シンプル案 B（バッチ反映時の一括整理）**: バッチ承認により更新頻度が大幅に下がるため、用語集の一括反映時に確認メッセージ付きで旧キャッシュを整理する（ただし `ADD_GLOSSARY_TERM` 単独実行時も古い孤立レコードが残らないよう整合性を統一する）。

### FR-6 キャッシュブラウザ検索の負荷軽減（R-5 対応）
- `cacheList({ query })` の検索入力に 200〜300ms のデバウンスを入れる（未実装なら追加）。
- 検索時の走査には件数上限または分割チャンク（例: 最大スキャン件数に達したら「さらに検索」ボタンを表示）を設け、10万件規模でも UI スレッドや Service Worker が長時間ブロックされないようにする。
- 一覧表示に `hits`（使用回数）と `lastHitAt` のソート切替（新着順 / よく使われる順）を追加し、キャッシュの中身を見直しやすくする。

## 5. データモデル・スキーマ設計

### IndexedDB (`llm-translator-cache`, `DB_VERSION = 2`)

既存の `DB_VERSION = 1` から `onupgradeneeded` で既存データを壊さずにマイグレーションする。

**Store 1: `translations`（既存拡張）**
```js
{
  k: string,           // 主キー: model\0source\0target\0promptSig\0text
  v: string,           // 訳文
  ts: number,          // 初回作成時刻 (ms) — 既存互換のため維持
  lastHitAt: number,   // 最終参照時刻 (ms) — 新規インデックス 'lastHitAt'
  hits: number,        // 累計参照回数 (既定 1)
  domains: string[],   // 出現ホスト名 (最大 5 件、パスなし)
  sig: string          // promptSig の先頭/本体 (旧 glossarySig 孤立エントリの非同期スイープ用)
}
```
- 既存 v1 レコードの読み出し時は `hits ?? 1`、`lastHitAt ?? ts`、`domains ?? []` としてフォールバック処理し、フルマイグレーションによる起動遅延を避ける。

**Store 2: `glossary_candidates`（Phase 2 新規）**
```js
{
  source: string,          // 主キー: 正規化済み原文（trim済み）
  targetLang: string,      // 対象言語コード
  variants: {              // 観測された訳文と回数
    [translatedText: string]: number
  },
  hits: number,            // 累計出現回数
  domains: string[],       // 出現ホスト名 (最大 5 件)
  reason: 'drift' | 'freq' | 'manual', // 抽出理由（訳ブレ / 頻出 / 手動修正）
  status: 'pending' | 'ignored',       // 未確認 / 却下済み
  updatedAt: number        // 最終更新時刻 (ms) — インデックス 'updatedAt'
}
```

### 追加設定キー（`settings/defaults.js` 単一管理）
- `cacheAdmissionMode`: `'adaptive'`（2回目/複数ドメインで永続化・既定） | `'all'`（従来どおり全件永続化）
- `cacheAutoCandidates`: `false`（Phase 2: 用語候補の自動収集オン/オフ。プライバシー・オプトイン思想に合わせ既定 `false` またはキャッシュ有効時のみ動作）
- ※ 新規キー追加時は `tests/settings-keys-test.mjs` のチェックを通すこと。

## 6. 変更対象ファイル（予定）

| Phase | ファイル | 変更内容 |
| --- | --- | --- |
| Phase 1 | `cache.js` | `DB_VERSION = 2`、`lastHitAt` インデックス追加、`session` モードのメモリ専用化（`cacheSetMany`/`cacheGetMany` に `persistent` フラグ渡し）、`hits`/`lastHitAt`/`domains` 記録、非同期ヒット書き戻し、LRU+Decay 剪定、`cacheList` ソート・スキャン上限対応 |
| Phase 1 | `background/translate.js` | `options.host` の受け取り、長文永続化フィルタ、Admission Control（`storage.session` の軽量出現リング連携）、`cacheMode` に応じた `persistent` フラグ制御 |
| Phase 1 | `background/messages.js` | `TRANSLATE` での `sender.tab.url` からのホスト名抽出、`CACHE_LIST` へのソート指定渡し |
| Phase 1 | `settings/defaults.js` | `cacheAdmissionMode` の追加 |
| Phase 2 | `background/glossary-candidates.js`（新規） | 用語候補抽出・ノイズ除外・`glossary_candidates` CRUD・バッチ昇格ロジック（`manifest.json` と `background/entry.js` の両方に同一順で追加） |
| Phase 2 | `background/messages.js` | `GLOSSARY_CANDIDATES_LIST`, `GLOSSARY_CANDIDATES_APPLY`, `GLOSSARY_CANDIDATES_DISMISS` 追加、孤立キャッシュスイープ連携 |
| Phase 2 | `options/options.html` / `options.js` / `glossary.js` / `events.js` / `i18n.js` / `options.css` | キャッシュモード切替、キャッシュ一覧の頻度表示・ソート、用語候補キュー UI（en/ja 両言語辞書） |
| Phase 1-2 | `tests/cache-adaptive-test.mjs`（新規）, `tests/cache-browser-test.mjs`, `tests/background-messages-test.mjs`, `tests/no-undef-test.mjs`, `tests/settings-keys-test.mjs` | ユニット・ワイヤリングテストの追加と更新 |

## 7. 制約・プライバシー・互換性

- **Classic Scripts 規約遵守**: ビルド工程なし・ES Modules 禁止。新規バックグラウンドモジュールは IIFE + グローバル名前空間（例: `LctBgCandidates`）で公開し、`manifest.json`（Firefox）と `background/entry.js`（Chrome）の両方へ同じ順序で登録する。
- **プライバシー不変条件**:
  - 観測データには URL のパス・クエリ・ページタイトルを含めず、ホスト名（例: `github.com`）のみを保持する。
  - `cacheMode === 'off'` のときは観測も候補収集も一切動かさない。
  - `cacheMode === 'session'` のときは IndexedDB へ一切書き込まない（R-3 の完全解消）。
  - 外部ネットワーク通信はゼロを維持する。
- **Hardened ブラウザ互換**: IndexedDB がブロックされる環境（Mullvad / Tor 系 Firefox 等）では従来どおり `idbDisabled = true` でメモリフォールバックし、例外を投げずに動作を継続する。
- **Service Worker ライフサイクル**: MV3 Service Worker の強制終了に備え、遅延書き戻しキューは件数しきい値（例: 20 件）または短時間タイマーでフラッシュし、取りこぼしを最小化する。

## 8. 段階的実装ロードマップ

1. **Phase 1（キャッシュ基盤刷新 — 最優先）**:
   - R-3（`session` モードのメモリ専用化）修正
   - `DB_VERSION = 2`、`hits`/`lastHitAt`/`domains` 記録、長文永続化カット、2 回目出現での自動昇格、LRU+Decay 剪定
   - キャッシュブラウザに「使用回数表示」「よく使われる順ソート」を追加
2. **Phase 2（パーソナル用語集の自動育成）**:
   - 訳ブレ・頻出・手動修正からの候補自動抽出（`glossary_candidates`）
   - Options 画面の候補キュー UI と一括承認（`BATCH_ADD_GLOSSARY_TERMS`）
   - R-4（旧 `glossarySig` 孤立キャッシュの非同期クリーンアップ）対応
3. **Phase 3（サイト別プロファイル・自動棚卸し）**:
   - ドメイン単位のよく使う用語セット紐づけ・自動適用
   - 一定期間未参照の用語集エントリを棚卸し提案する機能

## 9. テスト計画

ブラウザ不要の Node `vm` テスト群（既存規約準拠）で以下を検証する。

```powershell
node tests/cache-adaptive-test.mjs
node tests/cache-browser-test.mjs
node tests/background-messages-test.mjs
node tests/background-glossary-test.mjs
node tests/scriptlists-test.mjs
node tests/no-undef-test.mjs
node tests/settings-keys-test.mjs
node tests/options-ux-test.mjs
```

### 主なテスト観点
- `session` モード時に IndexedDB の `put`/`open` が呼ばれないこと（R-3）
- 1 回目の翻訳では永続化されず、2 回目（または別ドメイン出現）で `tier: 'hot'` として IndexedDB に昇格すること
- 600 文字超の長文がメモリには乗るが IndexedDB に永続化されないこと
- `MAX_ENTRIES` 超過時に、古い未参照エントリが優先削除され、高頻度・最近ヒットしたエントリが生存すること
- 同一原文に複数訳が発生した際に `reason: 'drift'` で候補抽出され、却下済み語が再抽出されないこと
- バッチ承認で複数用語が 1 回の `storage.local.set` と 1 回の `glossarySig` 更新で反映されること
- v1 スキーマ既存データ（`hits`/`lastHitAt` なし）を読み込んでもエラーにならないこと
