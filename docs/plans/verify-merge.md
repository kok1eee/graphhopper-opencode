# 計画: polish を verify に畳む（22 → 14 ツール）

出典: Fable のレビュー（2026-12-03）の #2。第 1 段（diag/diff_stash の内部化）は commit `d11be550` で完了。
**各段は独立した goal として回す**（1 段 = 1 goal。まとめてやらない）。

## 現状（第 1 段の後）

レシピの往復: `router_check` → `verify` → `verifier_set` = **3 回**。simplify は router_check の後・verify の前。

## 第 2 段: 記録を verify に畳む（3 → 2 往復）

- `verifier_set` の execute 本体（`checkVerifierResults` → `aggregateVerdicts` → `setVerifierVerdict` →
  drift 回数・上限 pause → next 文）を `src/verdict-record.ts` の関数へ切り出す。
- `graphhopper_verify` に `record?: boolean`（既定 false）を足す。true なら実行後に同じ関数で記録し、
  返り値に `level` / `target` / `next` / `paused` / `verify_drift_count` を足す。
- `refs/verifier.md` の tail を verify(record: true) 1 回に。`verifier_set` は互換のため残す。
- 検証: 既存の plugin テスト + レシピテスト + 新規「record: true で history に verdict が入る」。
- **完了**（2026-12-03、goal `g-mx6t0ufo`）。`src/verdict-record.ts` に記録を集約し、`verify({ record: true })` で 2 往復になった。

## 第 3 段: 2 モード化（router_check を吸収）

- `verify` の入力を `mode: "auto" | "start" | "finish"` にする（既定 auto）。
  - auto: route を測り、simplify が要る（大diff）なら diff の path を返して止まる（検証しない）。
    要らなければ diag → stash → 角度計画 → 角度実行 → 記録まで 1 回で行う。
  - start: route / angle_slots / simplify / diff の path だけ返す（角度は走らせない・記録もしない）。
  - finish: simplify の要否を見ずに diag → stash → 角度計画 → 角度実行 → 記録。
  - `record?: boolean` は公開入力から外す（auto / finish は常に記録、start は常に記録しない）。
- simplify の位置は今と同じ（start の後・finish の前）。ユーザーの好み（verify の後に simplify しない）を維持。
- `router_check` は登録から外す（本体は `routeCheckOnce()` に切り出して verify と共有）。`verifier_set` も finish に吸収して外す。
  どちらも `registerOpsTools` の `legacy: true`（テスト用）でだけ登録する。
- 検証: レシピ 2 本（小diff / 大diff）の呼び出し順テストを更新。agents を `bun scripts/gen-agents.ts` で再生成。
- **完了**（2026-12-08、goal `g-mxebasyq`）。`bun test` 869 pass / `tsc` green。レシピは `recipe: start` / `recipe: tail` を常に連結して貼る形（start の `return` が simplify 省略を防ぐ）。
  次の goal からは再起動が必要（plugin は起動時コード）。

## 第 4 段: 死んでいるツールの整理

実データで休眠を確認済み（2026-12-03 時点）:
- `discover_*`（3 本）: history のイベント 0 件
- `decide`: 使用痕跡なし
- `attempt`: 30 日で 8 件、eval_cmd があると無効
- `scoreboard`: eval 列が死んでいる（`eval_run` 1 件）

- 先に「呼び出し元が無い」ことを grep で確認してから、登録を外す（実装は残す）。
- `eval_run` を pass/fail 両方で記録するようにしてから scoreboard を health に吸収する（別件でも可）。
- **完了**（2026-12-08、goal `g-mxecc90f`）。6 本を `legacy: true`（テスト・切り分け用）だけの登録にし、`health` に `action: "scoreboard"` を足した。
  `skills/discover` は `docs/archive/skills/discover.md` へ移動（休眠と復帰手順を冒頭に記載）。`bun test` 870 pass / `tsc` green。
  `eval_run` の pass 記録（scoreboard の eval 列）は**未着手**で、別件として残る。

## やらないこと

- ツールの実装ごと削除する（登録を外すだけ。戻せるように）
- レシピの意味（角度・siblings・simplify の順）を変える
- d1 の間引き（Fable の #3）は別 goal

## 各段の完了条件（共通）

1. `bun test && npx tsc --noEmit` が green。
2. `refs/verifier.md` のレシピテスト（`src/skills-recipe.test.ts`）が新しい順序で通る。
3. 実際の goal を 1 本回して、polish が新しい経路で完了する（目視 or 次の goal で確認）。
