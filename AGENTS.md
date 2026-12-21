# graphhopper-opencode — opencode v2 プロジェクト

global `~/.config/opencode/AGENTS.md` (CodeGraph / graft-first / rg制限) を継承。
以下はこの repo 固有の追加分のみ。

- バイナリは mise 管理の `opencode` を使うこと。バージョンは repo で固定せず `latest`（global 設定と同じ）に追従させる。
  `opencode --version` が上がったら、`package.json` の `@opencode/plugin` も同じ版に揃える。
  opencode v1 (1.18.x) でこのディレクトリを開かない
  (v1 global plugin が `.graphhopper/` を誤ランタイムで駆動する)。
- eval: `bun test && npx tsc --noEmit && ael check` (green を維持)。
- 恒久的な仕様・禁止 import・不変条件は `.ael/system.k`（AEL）が単一の源（ael は Homebrew `0xff-ai/tap/ael` で導入）。編集する source ファイルは編集前に `ael contract <file>` を実行し（owner が出るファイルが束縛対象。出なければ対象外）、束縛対象なら編集後に `ael check`。`.ael/` と `.ael/ael.pins` は勝手に書き換えず `ael pin` も実行しない。`spec/readonly`・`drift/*` が出たら変更を戻すか、`ael diff` を人間に見せて承認を求めて止まる（question ツール）。`ael pin` / `ael check --allow-spec-edit` は承認後に人間が実行する。AEL はテストを実行しないので `bun test` は別に通す。意図・要件・振る舞いが正しいかは人間が確認する。
- graphhopper ループは止まらず最後まで進める:
  - verifier が clean なら、同じターン内で `graphhopper_verify({ mode: "finish" })`（記録まで済む）→ `graphhopper_goal(complete)` まで続ける（done への遷移は complete が行う）。途中で報告して止まらない。
  - graphhopper 自身は opencode plugin のみ（graphhopper 用の MCP サーバと dynamic workflow は無い。graft 等の他 MCP は別）。
  - `execute` 内の呼び方: graphhopper の tool は `tools.graphhopper_goal(...)` のようにフラットに呼ぶ（`tools.graphhopper.graphhopper_goal` ではない）。
  - `shell` は `execute` の中では呼べない。直接ツールとして呼ぶ。
  - `execute` 内の `tools.xxx(...)` はすべて `await` する（`tools.search` も Promise）。同期なのはグローバルの `search(...)` だけ。
  - 呼ぶツール名はカタログかグローバル `search` で確認したものだけを使う。名前を推測して直接呼び出さない（codegraph は `tools.codegraph.codegraph_explore`）。
  - `Unknown tool ...` のようなツール呼び出しエラーは作業の失敗ではない。止まらず、呼び方を直して同じ操作をやり直す。
- `.graphhopper/config.json` / global `graphhopper.json` の割当表を変えたら
  `bun scripts/gen-agents.ts` して再起動
  (`.opencode/agents/*.md` は生成物で直接編集しない)。
- 大きな変更後は `graft build` (MCP graft server が index なしだと tool 0 件になる)。
- `.opencode/` は graft・素の `rg`/`fd` に見えない (dot-dir)。探索時は `rg --hidden` / Glob を使う。
- Go モデルで `Insufficient account funds` が出たら: env キーが stored (`auth.json`)
  より優先される。枯渇アカウントの env キーを unset して stored 個人キーを使うこと。
## ルールと守り手

同じ間違いを 2 回したら、ルールを増やす前に守り手を構造へ降ろす（手順: [refs/correct.md](skills/graphhopper/refs/correct.md)）。この表の参照先は `src/rule-table.test.ts` が検査する。

| ルール | 守り手 |
|---|---|
| 層の import 規約を守る | test: `src/layering.test.ts` |
| 登録ツールの表面を変えない | test: `src/tool-surface.test.ts` |
| 文書のリンクとツール名を壊さない | test: `src/docs-consistency.test.ts` |
| ルール表の守り手を実在させる | test: `src/rule-table.test.ts` |
| eval と CI を green に保つ | file: `.github/workflows/ci.yml` |
| 採点コードとハーネスを goal 中に書き換えない | file: `src/harness-guard.ts`, gate: `verifier_self_modified` |
| 設計中の source 編集をしない | file: `.opencode/plugins/graphhopper/hooks.ts` |
| source 編集は hash 検証付きで行う | file: `src/hashedit.ts` |
| 仕様とコードの整合を保つ（.ael を無断で変えない） | file: `.ael/system.k`, file: `.ael/ael.pins` |
| 完了条件に守り手を書く | file: `src/record.ts`, test: `src/record.test.ts` |

## 完了報告の形（作業を見ていない人が読む）:
  - 要点から書く。結論 → 入ったもの → 注意点の順。process の自慢（何回レビューした等）を先頭に置かない。
  - 専門用語を噛み砕く。ファイル名・関数名は必要なものだけ。
  - design の path（`.graphhopper/plans/<goal>.md`）と、commit した change を書く。commit していなければ、その旨と未 commit の変更（どのファイルか）を書く。
  - 再起動・再ログインなど利用者側の操作が要る変更は明記する。
  - 確かめていないこと（目視・実機・本番）を、できたことと混ぜずに分けて書く。
