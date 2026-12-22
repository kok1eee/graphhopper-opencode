---
name: graphhopper
description: "designing→implementing→polishのgoal駆動ループ。Use when: 複数ファイルにまたがる変更・設計判断を含む実装の依頼。単一ファイルの小修正・質問回答・一回きりのコマンド実行には使うな（直接やれ）。designing中はsource編集が物理ブロックされる。"
---

# graphhopper — designing/implementing/polish ループ

判断は「メイン + graphhopper-verifier」の 2 層で足りる（判断役を増やさない。無条件に走る合議は置かない）。
designing は**ユーザーとの質問と合意**の段階で、設計ドキュメントを書く段階ではない。

## どのnodeに何を振るか（need→手段対応表）

| Need | 手段 | 使い分け |
|---|---|---|
| 実装後のdrift検出 | verifier（角度を選んで並列） | 合意との照合＋変更ごとに選ぶ角度 |
| 手詰まり打開 | oracle（escalate時） | 失敗文脈を渡して助言のみ受け取る |
| 気軽な相談 | `graphhopper-advisor`（任意） | 判断の第二意見。呼ぶかはメインが決める。stuck時はoracle（advisorで代替しない）。出力は非拘束 |
| 設計案の並列生成 | `graphhopper-arena`（任意・designing） | 1 案に固定したくないときに N=3 で候補を出し、advisor の採点→メインが graft。手順は [refs/arena.md](refs/arena.md) |
| repo内事実収集 | researcher（read-only） | graft-first。判断を含めない |
| repo外公式doc | librarian（read-only） | URL・引用付き。判断を含めない |
| 大diff整理 | simplify（route=polishのみ） | 提案のみ。適用はメイン |
| ルール/harnessの棚卸し | `graphhopper-auditor`（依頼時のみ） | prompt-audit / harness-audit を回し、指摘と差分案を返す。適用はメイン。goal 完了ごとには呼ばない |

独立した問いは並列に投げ、メインが統合する。auditor は「監査して」と頼まれた時と、外部の記事・プラクティスを渡された時にだけ呼ぶ（対象・種類・目標モデルを渡す。モデルは config 固定で invoke 指定しない。`refs/**` のレシピは提案対象外）。

難易度は goal start では判定せず、implementing 移行時に 1 回だけ判定して上がる方向だけ反映する。詳細は [refs/verifier.md](refs/verifier.md)。

- 難易度スコア 0.7 以上を hard とし、hard になると cascade の切替先が昇格する。
- verify の角度枠は easy なら選ぶ角度 1、それ以外は route により 4（polish）/ 2（advisor）。いずれも agreement 1 は別枠。

phase 案内は会話の `<context key="graphhopper-phase">` に届く（新しい値が古い値を置き換える）。見当たらないときは `graphhopper_status`。

**opencode の呼び出し経路**: `task()`/`subagent` は TUI からは呼べるが **`execute` のカタログには無い**。判定を待って記録する経路は `graphhopper_verify`（角度ごとに `opencode run` を待つ）か `graphhopper_invoke`（1件ずつ）を使う。

`timeoutMs` は最大 600 秒、既定 120 秒（advisor / oracle / arena は 240 秒、simplify と verify の角度は 300 秒。回収待ちは含まない）。

- 時間切れは `[invoke: timedOut 123.4s]` で返り、`graphhopper_invoke` は同じセッションから最大 90 秒回収する（読めた範囲だけなので未確認を含む。verify の角度は回収しない）。
- 時間切れのときは範囲を絞るか `timeoutMs` を上げて呼び直す。

verify は `refs/checks.md` の diff トリガ付きチェックも最大 4 件実行する。

**polish/verify の手順は Code Mode のレシピに固定済み**（[refs/verifier.md](refs/verifier.md)）。調査・相談は `graphhopper_invoke` で同期実行できる。

agent→モデル束縛はセッション開始時に凍結される。モデル割当を変えたら `bun scripts/gen-agents.ts` して opencode を再起動する。

- `graphhopper_invoke` の `model` は config の `model_allow`/`model_deny` で検査され、deny 一致は拒否（フォールバックしない）。高額モデルは deny に入れる。
- `task()` は `.opencode/agents/*.md` の焼き込み値で動き、bake 時に同じ deny で検査される（CI は `--check-policy`）。subagent は agent 定義の `model:` で固定され、config の割当変更に追従しない（再起動で解決）。
- 高額モデルを避けたいなら、agent 定義に model 指定のない `explore`/`general` は `task()` ではなく `graphhopper_invoke` に `model` を明示して呼ぶ。
- fan-out 前に最初の子のモデルを確認し、割当と違えば invoke を使う。

goal 開始時の会話は `.graphhopper/plans/<goal>.intent.md` に保存される（designing 中の質疑は implementing 移行時に追記）。意図ログを読むのは `graphhopper-advisor` と agreement 角度だけ。決定記録は advisor と全角度が読む。verifier clean 後に差分を変えると `complete` は止まる（`force: true` は人間判断）。

## フェーズ

`route=polish` / `route=advisor` は `graphhopper_verify` が diff の大きさで決める**検証の重さの名前**（polish=大きい diff / advisor=小さい diff）。`graphhopper-advisor`（相談役の agent）とは別物。

```
designing → implementing → polish（verify start で route 測定） ─┬─ route=polish:  simplify → verifier（agreement 1 + 選ぶ角度 4）
                                                   └─ route=advisor: (simplify skip) → verifier（agreement 1 + 選ぶ角度 2）
                 ↑______________________________________|
                     drift target=implementing の巻き戻し
```

### 入口判定（goal か direct か）

goal を立てるかはメインが決める（複数ファイル・設計判断にまたがるなら goal）。迷ったら `graphhopper_invoke(agent: "graphhopper-advisor")`。

### designing

designing は**質問して合意を取る段階**。自動継続は止まる。

- `graphhopper_goal(action: "start", title: ...)` で決定記録の雛形が `.graphhopper/plans/<goal-id>.md` にできる（既存は壊さない）。designing 中に書けるのは `.graphhopper/plans/` 配下だけ。
- まず調べ（graft/CodeGraph・researcher・librarian）、**そのあとで**「**誰が・どの場面で使うか**」を確認する（調査で分かったことでもユーザーに確認してから決める）。質問は本文に書き、答えを待って止まる。1 回に 1〜2 項目だけ。各質問に推奨・採らない案とその理由・予想（「たぶん X だと思いますが、違いますか」）を添える。
  **質問を止める条件**（AND）: 「誰が・どの場面で」と各決定の「削ると: 何が壊れるか」が埋まり、直近 2 問で予想が外れていない。予想が当たっても各決定は 1 回はユーザーの発言で裏付ける（予想だけで決めない）。「はい」だけなら予想文を引用して承認済みとしてよい。埋まらない項目は「やらないこと」に理由つきで書く。根拠の無いことは書かない。
- 答えが出そろったら決定記録の 3 見出しを埋め、最終確認は取らず `graphhopper_phase(phase: "implementing")` を呼ぶ。
  - 冒頭 2 行: `一言で:` と `誰が・どの場面で:`。
  - `## 決めたこと`: 判断ごとに 1 項目。採らなかった案の理由と `削ると: 何が壊れるか` を 1 行。ユーザーの言い回しを 1 行引用する。機械で守る判断は守り手を書く。
  - `## やらないこと`: この goal で変えないもの（無いなら何を見て無いと判断したかを書く）。
  - `## 完了の確かめ方`: 各項目に守り手タグ（`test: <path>` / `gate: <名前>` / `実走: <画面>` / `目視: <何>`）。3 見出しが空・守り手タグ無しは implementing 遷移が機械拒否される。
  - 本番変更・戻せない削除・push・キー操作は「決めたこと」に書き、implementing 中に確認する。
- 設計の骨格に複数の案があり 1 案に固定したくないときは [refs/arena.md](refs/arena.md) の arena（`graphhopper-arena` を N=3 並列→advisor 採点→graft）を使ってよい（任意。合意で形が 1 つに決まっているときは使わない）。
- 判断に自信がなければ `graphhopper_invoke(agent: "graphhopper-advisor")` に決定記録と `.graphhopper/plans/<goal-id>.intent.md` の path を渡し、Read してから答えさせる。公式doc裏付けは `graphhopper-librarian`。
- 決定記録はこのフェーズを抜けた後は不変。verifier が drift 検出のアンカーとして読むため、実装に合わせて書き直せる穴を作らない。経緯・棄却案・進捗は `.graphhopper/plans/<goal-id>.log.md`（追記専用、全 phase で書ける）に持つ。

### implementing

- 決定記録（`.graphhopper/plans/<goal-id>.md`）の「決めたこと」を実装する。
- **受入テストを先に**: 完了の確かめ方の `test:` を先に書き（挙動をアサートする）、`graphhopper_set_eval` で設定した `eval_cmd` と同じコマンドで**赤**を確認してから本体を書く。元から緑・保護だけなら理由を `.log.md` に 1 行。テストが現実的でないときは近い確認と理由を残す。手順は [refs/implementing.md](refs/implementing.md)。
- **タスクは任意**: 使うなら `graphhopper_todo` で管理する（未完了タスクが残ると polish へ遷移できない）。
- goal 中の source 編集は `graphhopper_hash` → `graphhopper_edit`（hash 検証付き）。拒否（throw）は hash 再取得の合図。複数ファイルは [refs/implementing.md](refs/implementing.md) のレシピ。
- **ユーザーの返事が要るとき（場所・承認・選択）は `question` ツールで聞く**。本文で聞いて止まっても自動継続で空回りする（`question` の間はターンが終わらないので自動継続は走らない。自由記述も「自分で入力」で受けられる）。
- 詰まったら `graphhopper-researcher`、外部公式docは `graphhopper-librarian`（対応表参照）。

### polish

**Code Mode のレシピを実行する**（`execute` 内で `tools.*` を await する）。手順は散文で追わず、[refs/verifier.md](refs/verifier.md) の `recipe: start` と `recipe: tail` を上から順に貼る。

- `start` と `tail` を連結して貼る（route は start で分かる。simplify 不要なら tail まで進む）。route=polish は start が `stop: "simplify"` で止まるので、`graphhopper_invoke(agent: "graphhopper-simplify")` で提案を得て適用してから `tail` だけを別バッチで貼る（詳細は [refs/verifier.md](refs/verifier.md)）。
- simplify は提案のみ、適用はメインが Read と edit で行う（interface・signature・新規依存は high 扱いで人間確認）。
- ルール文書（`AGENTS.md` / `skills/**.md` / `src/agents.ts`）を変えた goal は、連結せず `start` だけ先に実行し、`tail` の前に usability を済ませて `graphhopper_usability_set` で記録する（手順は [refs/verifier.md](refs/verifier.md)）。順序は `start` →（route=polish なら simplify を適用）→ usability → `tail`。usability で文書を直したら差分が変わるので `start` からやり直す（simplify の要否も測り直す）。
- レシピ・simplify の適用・診断・モデル割当・意図ログ・diff ゲートは [refs/verifier.md](refs/verifier.md)。

### done

- clean が記録されていれば `graphhopper_goal(action: "complete")` を呼ぶ（done への遷移は complete だけが行う。`phase(done)` は拒否される）。

## handoff（進捗メモで新しい会話へ引き継ぐ）

会話が長くなる前に `graphhopper_handoff`（write が既定。load/list/send/clear）で `.graphhopper/HANDOFF.md` に書き出し、goal を pause + unbind して新しい会話へ移る（compact より確実）。任意の `note` を添えられる。

- state 由来の欄は事実、`note` と会話要約は未検証の主張（正は常に state）。
- 鍵らしき値を note に書かない（既知の形は伏せ字になる）。
- 新しい会話では案内に従い `handoff(action: "load")`。メモの goal を検証して resume し、state とのズレを報告する（session メモは resume せず本文だけ）。
- goal が無いときは `kind: session` のメモ。pending な別 goal のメモがあると write は error（`overwrite: true` で上書き）。
- 1 goal 1 driver: 自動継続（idle 注入・cascade 切替）は bind したセッションだけが受ける。別セッションへ移すときは `graphhopper_handoff` で書き出すか、session_id を指定して resume で bind し直す。

## compact運用

`/compact` は同一セッションの圧縮で bind は継続する。`graphhopper_status` と design/log を読み直して続行（`unbound` なら `resume`）。compact 前に log へ経緯を書く。

## 検証のゲートと採点基準の凍結

- 採点基準と complete のゲートは goal 開始時に凍結される（改ざんは verify が拒否する。complete のゲートは `.graphhopper/config.json` の `gates` で `enforce`=拒否 / `observe`=記録して通す）。`force: true` は complete と resume で使える（complete では全ゲートを飛ばし、observe の記録も残らない。resume では pause を解除する）。
- verifier の `severity` は任意申告で判定は変えない。ハーネスの指紋は goal 開始時に凍結し、変更は `verifier_self_modified` で記録する。

## ユーザーの承認が要るもの

次は実行前にユーザーへ聞き、承認を得てから進める（goal 中の phase 遷移では代替できない）。承認が要る操作に当たったら、その直前で止めて聞く（自動継続の対象外）。

- 本番環境の変更（EC2 上のデプロイ・設定・サービス再起動）
- 戻せない削除（DB・バケット・ファイル）。先に dump や設定のバックアップを取る
- push / merge（goal 完了時に commit まではしてよいが、push は指示があるまでしない）
- API キーの発行・失効・ローテーション
- implementing 以降に、承認済みの決定記録の内容を変える必要が出たとき（designing 中の加筆・verifier 指摘の反映は含まない。承認されても design は書き換えず、log に追記する）
- `AGENTS.md`・`skills/**.md` の一括置換（同じ置換を複数箇所へ一度に適用すること。1 行ずつの修正なら不要）
- 既定を超える fan-out の本数（既定は verifier の角度枠と arena の N=3）、または既定にないモデルへの格上げ（phase 連動の cascade 切替、verifier の角度の並列実行など定常の呼び出しは対象外）

判断に迷ったら「戻せるか」「外に出るか（push・本番・外部 API）」「お金が動くか」の 3 つで見る。

## phase 連動のモデル切替

`cascade.phase_models`（phase → モデル）を置くと `graphhopper_phase` ごとにメインを切り替える（`"main"` は goal 開始時のモデル）。推奨は designing/polish だけ `"main"`、implementing は baseline。

## 自動継続と上限ガード

- 上限（回数・停滞・待ち時間・drift 回数）に達すると pause し、`guard_pause` / `verify_cap` を history に残す。止まったら history の `reason` を見る。
- 止まったら実質的な変更（log 追記・phase 変更・コード修正など）を入れてから `graphhopper_goal(resume)`。何も変えずに resume すると同じ進捗キーで 1 ターンで再停止する（`force: true` で解除）。
- drift 上限で止まったときは、巻き戻し先へ `phase` を戻して直す（design/requirements は人間待ち。resume が先）。

## 組み込み `/goal` との併用禁止

`/goal` と併用しない（`graphhopper_goal(start/resume)` は `/goal` が active なら `goal_conflict` で拒否する）。

## 学びのループ（correct / reflect / eval）

- **同じ間違いを 2 回したら** → [refs/correct.md](refs/correct.md)。その場の修正ではなく構造で塞ぐ（アーキテクチャ → 型/lint/CI → 挙動テスト → 文書）。ルールと守り手の対応は `AGENTS.md` の「ルールと守り手」表に置く。
- **セッションの学びを残すとき** → [refs/reflect.md](refs/reflect.md)。会話から長く効く学びだけを採り、既存の refs への改善案にして承認後に反映する。
- **skill / prompt の変更を確かめるとき** → [refs/eval.md](refs/eval.md)。盲検の A/B で promote / trim / reject を決める。機械的な修正では省略する。

## 参照

- eval が赤いとき: [refs/debugging.md](refs/debugging.md)
- 検証の角度・レシピ: [refs/verifier.md](refs/verifier.md)
- 実装中の手順: [refs/implementing.md](refs/implementing.md)
- UI 変更のアプリ実走（スクショと log の証拠）: [refs/ui-verify.md](refs/ui-verify.md)
