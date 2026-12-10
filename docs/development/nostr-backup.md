# Nostrバックアップ

公開リレーは投稿の保持を保証しないため、MY PACE / Hanoba の投稿を手元に NDJSON で保存するスクリプトです（Issue #102 段階1）。何度でも再実行でき、再実行は差分を追加するだけです。

## 使い方

```bash
pnpm backup:nostr                    # 既定の出力先 ~/nostr-backup/
pnpm backup:nostr -- --out <dir>     # 出力先を指定
pnpm test:backup                     # 純粋ロジック（重複排除・マージ・ページング・kind 5 の絞り込み）の単体テスト
```

`pnpm test:backup` は内部で `pnpm install` が走り `pnpm-workspace.yaml` を書き換えることがあります。コミットに含めず `git checkout pnpm-workspace.yaml` で戻すか、`cd apps/api && npx tsx --test scripts/backup-nostr/lib.test.ts` で直接実行してください。

出力先は**リポジトリの外**でなければなりません（リポ内を指定すると中止します）。出力はコミットしません。

| ファイル | 内容 |
|---|---|
| `events.ndjson` | 署名検証済みイベント。`created_at` 昇順、1行1イベント |
| `summary.json` | リレー別の状態・件数・最古/最新、全体の件数、タグ別件数、生成時刻 |

## 動作

- 取得対象: `kind` 1 / 6 / 30023 / 30001 のうち `#t` が `mypace` / `hanoba` / `plantstr` のもの。リレーの `limit` 上限に合わせ、`until` で遡ってページングし、新規が出なくなるまで続けます。続けて、取得した投稿者全員の kind 0（プロフィール）と、保存済み投稿への削除要求（kind 5、NIP-09）を取得します。
- kind 5 は、保存済みイベントの id を `#e`、アドレス可能イベント（30001 / 30023）の座標 `kind:pubkey:d` を `#a` に入れ、100件ずつのバッチで問い合わせ、1バッチが `limit` を超えて一致しても `until` で遡って取り切ります（途中で失敗したリレーは `partial` として理由を記録）。取得後に「`e` が同じ署名者の保存済み id を指す」または「`a` が同じ署名者の保存済み座標を指す」ものだけを残します（無関係な kind 5 は保存しません）。署名検証・id での重複排除・再実行時のマージは他の kind と同じで、`summary.json` の投稿数（`posts`）には kind 5 を含めず、`byKind["5"]` に出ます。
- `search.nos.today` は `#t` だけのフィルタを拒否するため、NIP-50 の `search` フィルタのみで問い合わせます。
- 接続できない・503・タイムアウト（1リクエスト15秒）のリレーは理由を記録してスキップし、全体は失敗させません。
- 署名が不正なイベントは捨てて件数を `invalidSignatures` に記録します。id で重複排除し、kind 0 / 30001 / 30023 は pubkey（と kind、d タグ）ごとに最新だけを残します。kind 1 / 6 はすべて残します。
- 既存の `events.ndjson` とマージするので、リレーが復旧した後に再実行すれば欠けていた分が入ります。

実装: `apps/api/scripts/backup-nostr/`（`lib.ts` 純粋ロジック、`relay.ts` WebSocket、`main.ts` 本体）。Node 標準の `WebSocket` と既存の `nostr-tools` のみを使い、依存は追加していません。

## 自前リレー（archive relay）への再送

`events.ndjson` を自前リレーのリポジトリの `scripts/replay.mjs` で再送できます（`node scripts/replay.mjs <wss://リレー> ~/nostr-backup/events.ndjson`）。リレーは `t` が `mypace` / `hanoba` の投稿だけを受け付けるため、`plantstr` のみの投稿は拒否されます（想定どおり）。

- 送信順は「投稿 → kind 5 → kind 0」です。kind 5 は対象が保存済みでないと墓標が残らず、後から対象を送ると削除済みの投稿が復活してしまうため、必ず投稿の後に送ります。
- リレーは NIP-09 で削除を処理します。削除済みの id を再送しても `blocked: deleted` で拒否され、復活しません。
- kind 5 は、そのリレーに受理済みイベントがある著者のものだけ受け付けます。kind 0 も、著者が `mypace` / `hanoba` の投稿を持つ場合だけ受け付けます。足りない分は、リレーが受け付けない（自分たちの投稿者ではない）ものです。
