# Nostrバックアップ

公開リレーは投稿の保持を保証しないため、MY PACE / Hanoba の投稿を手元に NDJSON で保存するスクリプトです（Issue #102 段階1）。何度でも再実行でき、再実行は差分を追加するだけです。

## 使い方

```bash
pnpm backup:nostr                    # 既定の出力先 ~/nostr-backup/
pnpm backup:nostr -- --out <dir>     # 出力先を指定
pnpm test:backup                     # 純粋ロジック（重複排除・マージ・ページング）の単体テスト
```

出力先は**リポジトリの外**でなければなりません（リポ内を指定すると中止します）。出力はコミットしません。

| ファイル | 内容 |
|---|---|
| `events.ndjson` | 署名検証済みイベント。`created_at` 昇順、1行1イベント |
| `summary.json` | リレー別の状態・件数・最古/最新、全体の件数、タグ別件数、生成時刻 |

## 動作

- 取得対象: `kind` 1 / 6 / 30023 / 30001 のうち `#t` が `mypace` / `hanoba` / `plantstr` のもの。リレーの `limit` 上限に合わせ、`until` で遡ってページングし、新規が出なくなるまで続けます。続けて、取得した投稿者全員の kind 0（プロフィール）を取得します。
- `search.nos.today` は `#t` だけのフィルタを拒否するため、NIP-50 の `search` フィルタのみで問い合わせます。
- 接続できない・503・タイムアウト（1リクエスト15秒）のリレーは理由を記録してスキップし、全体は失敗させません。
- 署名が不正なイベントは捨てて件数を `invalidSignatures` に記録します。id で重複排除し、kind 0 / 30001 / 30023 は pubkey（と kind、d タグ）ごとに最新だけを残します。kind 1 / 6 はすべて残します。
- 既存の `events.ndjson` とマージするので、リレーが復旧した後に再実行すれば欠けていた分が入ります。

実装: `apps/api/scripts/backup-nostr/`（`lib.ts` 純粋ロジック、`relay.ts` WebSocket、`main.ts` 本体）。Node 標準の `WebSocket` と既存の `nostr-tools` のみを使い、依存は追加していません。
