---
name: graphhopper
description: "designing→implementing→polishのgoal駆動ループ。Use when: 複数ファイルにまたがる変更・設計判断を含む実装の依頼。単一ファイルの小修正・質問回答・一回きりのコマンド実行には使うな（直接やれ）。designing中はsource編集が物理ブロックされる。"
---

# graphhopper — designing/implementing/polish ループ

graphhopper本体（Claude Code版）の3相グラフをopencodeに移植したもの。
判断は「メイン + graphhopper-verifier」の2層で足りる（判断役を増やさない。無条件に走る合議は置かない）。
designing は**ユーザーとの質問と合意**の段階で、設計ドキュメントを書く段階ではない。

## どのnodeに何を振るか（typesafe流「need→手段」対応表）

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

独立した問いなら並列に投げ、メインが統合する。判断は増やさない。
auditor は「監査して」と頼まれた時と、外部の記事・プラクティスを渡された時にだけ呼ぶ（高価なモデルなので空振りさせない）。
渡すものは 3 点: **対象**（ファイル/ディレクトリ）・**種類**（prompt / harness / 両方）・**目標モデル**（未指定なら prompt-audit の既定に従う）。auditor のモデルは config の割当で固定されているので、invoke で model を指定しない。
レシピのコードブロック（`skills/graphhopper/refs/**` の実行手順）は auditor の変更提案の対象外。適用はメインが行う。
相談（`graphhopper_invoke`）は履歴に `invoke` として自動で残る。記録用のツールは無い。

**難易度がどこで決まるか**:

- goal start では判定しない（`difficulty: null` で始まる）。
- implementing へ移るときに、題と決定記録の「決めたこと」から 1 回だけ判定し、**上がる方向だけ**反映する。
  書き換わるのは hard だけで（easy・normal・判定なしの goal に hard と出たとき）、下がる・同じ・判定できないは何も変えない。
- 下限は hard 0.7（implementing の判定）。判定できない・下限未満は「判定なし」で、元の難易度のまま。
  `.graphhopper/decisions.jsonl` の `kind: "difficulty"` 行で分かる。
- 難易度が効く先は cascade の昇格（hard）。verify の角度の枠は easy が 1 だが、goal start で判定しない今は easy にならないので、実質は `verify` の start が測る route で 2 か 4。
  advisor を呼ぶかは難易度で縛らない（メインとユーザーの裁量）。

phase 案内（次のアクションの全文）は system ではなく**会話の中**に届く。
`<context key="graphhopper-phase">` が現在の phase と次のアクションで、新しい値が前の値を置き換える
（古い案内は無効）。handoff の通知は `## graphhopper handoff メモ` で始まるメッセージとして届く。
goal start・`graphhopper_phase`・resume・handoff load の応答にも
`次:` の形で同じ案内が出る（自動遷移では出ない）。案内が見当たらないときは `graphhopper_status` で
確認する。同期に失敗したときは継続メッセージに全文が付く。

**opencode 2本立て**: `task()`/`subagent` は TUI からは呼べるが **`execute` のカタログには無い**。
2.3.0 以降 `task()` はバックグラウンド（結果は後で届く）なので、判定を待って記録する経路
（verifier）は `graphhopper_verify`（角度ごとに `opencode run` を待つ）か
`graphhopper_invoke`（1件ずつ）を使う。invoke は依頼文の先頭に次の 3 行を自動で足す。
- 持ち時間と、超過すると打ち切られること
- 時間内に必ず答えること。範囲が示されていればまずそこを読み、足りなければ自分で必要な範囲に絞る
- 判断に迷ったら、残りを読み続けず、今持っている証拠で答えること

`timeoutMs` で指定できるのは最大 600 秒で、既定は 120 秒（advisor / oracle / arena は 240 秒、
simplify と verify の角度は 300 秒）。この上限は回収（後述）の待ち時間を含まない。
時間切れは `[invoke: timedOut 123.4s]` の形で経過秒数つきで返り、回収の印が付いていなければ
そのままでは回答に使えない。そのときは範囲を絞るか `timeoutMs` を上げて呼び直す。
verify の角度も `timeoutMs` で延ばせる。時間切れの角度は「判定不能」として返り記録されないので、
もう一度 `graphhopper_verify` を呼ぶと、その角度だけ走り直す。

時間切れを減らすために、子セッションの ID は呼び出し側が先に決めて渡している。自動で働くのは次の 1 つ。

- **時間切れのあとの回収（履歴: `salvage`）**: 時間切れになったら、同じセッションに
  「今ある材料で答えよ」と送り、最大 90 秒待つ（回収待ちは役によらず 90 秒）。
  答えが返れば `timedOut` のまま `[invoke: 時間切れのあと、同じセッションから回収した` で始まる行を
  付けて返す（読めた範囲だけなので、未確認が含まれる）。回収も時間切れ・空・エラーなら
  `[invoke: 時間切れのあとの回収も失敗した` と付けて返す（答えとしては使えない）。
  回収は `graphhopper_invoke` だけで、`graphhopper_verify` の角度は回収しない
  （急がせて出した判定を clean の根拠にしないため）。

verify は `refs/checks.md` の diff トリガ付きチェックも必ず実行する（当たった項目だけ・最大 4 件。
過去に踏んだ不具合を、角度を選ぶ役の判断に依らず拾うため）。

**polish/verify の手順は Code Mode のレシピに固定済み**
（refs/verifier.md）。調査（researcher/librarian）・簡易な相談（advisor）は
`graphhopper_invoke` で同期実行できる（`task()` でもよいが、結果が届く前に
`usability_set` を呼ばないこと）。
agent→モデル束縛はセッション開始時に凍結されるため、(1)モデル割当を変えたら
opencode を再起動する（プロセスを立て直せば同じセッションを再開してよい。再起動せず resume を続けても直らない）(2)最初の子でDB上のモデルを
確認してから本流（fan-out）を流す。(2)で割当と違うモデルが動いたら、そのセッションでは
`graphhopper_invoke` を使う（毎回configを読み直す）。枠切れ時のみ `task()`＋親継承を許す
（親がOAuthなら$0。結果のmodelは verify 等に明示し、復旧したら invoke に戻す）。
`graphhopper_invoke` の `model` は config の `model_allow` / `model_deny` で
機械的に検査される。deny 一致は拒否して止まる（フォールバックしない）。高額モデル
（Go の Kimi/GPT 等、月枠が小さいもの）は deny に入れる。
`task()` のモデルは `.opencode/agents/*.md` の焼き込み値で決まるため、
`bun scripts/gen-agents.ts` が bake 時に同じ deny で検査し、違反があれば書き込まず
exit 1 する。deny を変えたら焼き直す。`--check` で config とのズレを検出できる。
凍結された既存セッションは再起動で解ける（再起動せず resume を続けても反映されない）。
resume 時に catalog へ model_allow/model_deny 違反のモデルが焼かれていると応答に警告が付く。
cascade の切替先（baseline/escalate/quality 等）も deny で拒否され、拒否時は切り替えない
（goal 終了時の復元は通す）。CI は `bun scripts/gen-agents.ts --check-policy` で
`.graphhopper/config.example.json` を源に catalog と cascade 設定を検査する。
ローカルでは global catalog（`~/.config/opencode/agents`）も存在すれば検査する（`[global]` ラベル）。
**ルール文書の usability**（`AGENTS.md` / `skills/**.md` / `src/agents.ts` を変えた goal）:
- 確認: 先に `graphhopper_verify({mode:"start"})` で差分を退避し、返った `diff` の path を控える
  （goal id は `graphhopper_status` の `(<goal id>)`）。次に
  `graphhopper_invoke(agent: "graphhopper-usability", prompt: ...)` を呼び、prompt に
  「変更した文書のパス」「diff の path」「意図ログ `.graphhopper/plans/<goal>.intent.md`
  （存在する場合だけ。無ければその旨を書く）」を渡す
- 記録: `graphhopper_usability_set(level: clean|drift|skipped, reason)`
- 順序: usability は `recipe: tail` の**前**に済ませる（指摘で文書を直すと差分が変わり、
  diff ゲートの再検証が要るため）。`tail` は最終版で1回だけ回す
- drift は直して `graphhopper_verify({mode:"start"})` から再実行 / skipped は理由必須
  （例: 文言・typo のみで挙動や手順が変わらない）
- 記録なし・drift・レビュー後の変更は `complete` が止まる。迂回は
  `graphhopper_goal(action: "complete", force: true)`
- agent が見つからない場合は `bun scripts/gen-agents.ts` を実行して再試行
  （`task` はセッション開始時にモデル束縛が凍結されるため invoke 推奨）

goal 開始時の会話は `.graphhopper/plans/<goal>.intent.md` に `me:`/`assistant:` 付きで保存される。
designing 中の質問と答えは、implementing に進むときに同じファイルの後ろ（`## designing 中の会話`）へ足される。
この意図ログ（intent.md）を読むのは `graphhopper-advisor`（相談役の agent）と agreement 角度だけ（他の角度と実装 subagent には渡さない）。
決定記録（`.graphhopper/plans/<goal>.md`）は別で、advisor も verifier の各角度も読む。
verifier clean の後に差分を変えると `complete` は止まる（検証時点の diff の sha1 と照合）。
再検証するか、人間の判断で `force: true`（`goal_complete` に `diff_gate: forced`）。

## フェーズ

`route=polish` / `route=advisor` は `graphhopper_verify`（start/auto）が diff の大きさで決める**検証の重さの名前**
（polish=大きい diff / advisor=小さい diff）。`graphhopper-advisor`（相談役の agent）とは別物。

```
designing → implementing → polish（verify start で route 測定） ─┬─ route=polish:  simplify → verifier（角度 1+4）
                                                   └─ route=advisor: (simplify skip) → verifier（角度 1+2）
                 ↑______________________________________|
                     drift target=implementing の巻き戻し
```

### 入口判定（goal か direct か）

自動判定は行わない。goal を立てるかはメインが決める（複数ファイル・設計判断にまたがるなら goal）。

- 迷ったら `graphhopper_invoke(graphhopper-advisor)` で第二意見を取る
- 自動の入口判定・nudge・shadow は走らない
- goal start の難易度は判定しない（implementing の判定し直しだけ。上の「難易度がどこで決まるか」）

### designing

designing は**質問して合意を取る段階**。自動継続は止まる（idle でも継続メッセージは積まれない）。

- `graphhopper_goal(action: "start", title: ...)` で決定記録の雛形が `.graphhopper/plans/<goal-id>.md` にできる（既存は壊さない）。designing 中に書けるのは `.graphhopper/plans/` 配下だけ。
- まず調べられることは調べ（graft/CodeGraph・researcher・librarian）。**その調査のあとで**最初の質問をし、
  「**誰が・どの場面で使うか**」を確定する（調査で分かったことでも、ユーザーに確認してから決める）。
  質問は本文に書き、答えを待って**止まる**。1 回に聞くのは **1〜2 項目だけ**（まとめて聞くと答えが薄くなる）。
  各質問には推奨（私が選ぶ案）と、**採らない案とその理由を 1 行**、そして**自分の予想**（ユーザーがこう答えるだろう、を「たぶん X だと思いますが、違いますか」の形で）を添える。
  **質問を止める条件**（AND）: 「誰が・どの場面で」と各決定の「削ると: 何が壊れるか」が埋まり、
  かつ**直近 2 問で自分の予想が外れていない**こと。予想が当たっても、各決定は 1 回はユーザーの発言で裏付ける（予想だけで決めない）。
  「はい」とだけ返ってきたときは、予想文をそのまま決定記録に引用してよい（承認済みとして扱う）。
  それでも埋まらない項目は、決定記録の「やらないこと」に理由つきで書く。
  ユーザーの発言・調査結果に根拠が無いことは書かない（欠けていれば質問する）
- 答えが出そろったら、決定記録の 3 つの見出しを埋め、**最終確認は取らず**
  `graphhopper_phase(phase: "implementing")` を呼ぶ（自動では遷移しない）
  - 雛形の冒頭 2 行を埋める: `一言で:`（軸の言葉を 1 つ含む 1 文）と `誰が・どの場面で:`。見出しは増やさない（空でも遷移できるが、合意で担保する）。
  - `## 決めたこと`: ユーザーと合意した内容（判断ごとに 1 項目）。採らなかった案の理由と、
    `削ると: 何が壊れるか` を 1 行で添える（この表記で統一）。
    ユーザーの言い回しは 1 行だけそのまま引用する（`intent.md` の会話か、その場の発言から）。
    機械で守る判断（テスト・gate・nudge）は、その行に守り手を書く（例: `（test: src/angles.test.ts）`）
  - `## やらないこと`: この goal で変えないもの
  - `## 完了の確かめ方`: 終わったと言える観測。各項目に守り手タグを 1 つ添える（`test: <path>` / `gate: <名前>` / `実走: <画面>` / `目視: <何>`）
  - **3 見出しのどれかが無い・空・完了の確かめ方に守り手タグが無いと implementing 遷移が機械拒否される**。
    「空でない」は、雛形の括弧書きの行を除いて 8 文字以上の行が 1 つあること（守り手は 1 つ以上で足りる。各項目への付与と赤の確認は手順で守る）。
    やらないことが本当に無いなら「なし（確かめたこと: …）」のように、何を見て無いと判断したかを書く
  - 本番変更・戻せない削除・push・キー操作など「ユーザーの承認が要るもの」（この文書の同名節）は「決めたこと」に書き、implementing 中にユーザーへ確認する
- 設計の骨格に複数の妥当な案があり 1 案に固定したくないときは、[refs/arena.md](refs/arena.md) の手順で `graphhopper-arena` を N=3 並列に呼び、`graphhopper-advisor` の採点→メインの選択→graft で決定記録を 1 本に統合してよい（任意。合意で形が 1 つに決まっているときは使わない）
- 判断に自信がなければ `graphhopper_invoke(agent: "graphhopper-advisor")` で第二意見を取ってよい（任意）。
  prompt に決定記録と `.graphhopper/plans/<goal-id>.intent.md` の path を書き、「この 2 ファイルを Read してから答える」と明記する（要約して渡さない）
- 要件の公式doc裏付けが必要なら `graphhopper_invoke(agent: "graphhopper-librarian")`
- **このフェーズでは source 編集が hook で物理ブロックされる**（許可は `.graphhopper/plans/` 配下のみ。`design_gate_allow` で変更可）。
- **決定記録はこのフェーズを抜けた後は不変になる**。verifierが drift 検出のアンカーとして読むため、
  実装に合わせて書き直せると「driftを記録側の書き換えで消せる」穴になる。決定の経緯・棄却した代替案・進捗は
  `.graphhopper/plans/<goal-id>.log.md`（追記専用・ハードゲート無し、全phaseで自由に書ける）に持つ

### implementing

- 決定記録（`.graphhopper/plans/<goal-id>.md`）の「決めたこと」を実装する
- **受入テストを先に**（最初の実装ターン）: 完了の確かめ方の `test:` を先に書き（挙動をアサートし、実装詳細でなく。または既存テストの期待を変え）、`eval_cmd` と同じコマンドを 1 回実行して**赤**を確認してから本体を書く。元から緑・既存挙動の保護だけなら理由を `.log.md` に 1 行残す。テストが現実的でないときは無理に書かず、近い確認と理由を残す。手順は [refs/implementing.md](refs/implementing.md) の先頭
- **編集前に `ael contract <file>`**（ael が未導入なら `brew install 0xff-ai/tap/ael`。owner が出れば束縛対象。編集後は `ael check`、eval でも走る）。`.ael/` と `.ael/ael.pins` は勝手に変えない・`ael pin` は実行しない（承認は人間）。恒久契約は `.ael/`、goal の経緯は plans。手順は [refs/implementing.md](refs/implementing.md) の先頭
- **タスクの完了は `graphhopper_todo` で申告する**（`action: "done"` / 進行中は `"start"` /
  やらないと判断したものは `"cancel"`＋`reason` 必須 / 追加は `"add"` / 一覧は `"list"`）。
  進捗タスクは任意の道具で、使うなら自分で `add` する（決定記録からは作られない）。
  **未完了タスク（pending / in_progress）が残ると polish へ遷移できない**（eval_cmd 通過でも同じ）。
  使うなら完了のたびに `graphhopper_todo` を呼ぶこと
- goal中のsource編集は `graphhopper_hash` でsha1取得→ `graphhopper_edit`（hash検証付き）を使え。
  素のedit/writeはフォールバック。拒否（throw）はhash再取得の合図。複数ファイルは
  [refs/implementing.md](refs/implementing.md) の `hash` → `edit` レシピで1バッチにできる
- 詰まったら `graphhopper_invoke(agent: "graphhopper-researcher")` で並列調査。
  外部公式doc裏付けが必要なら `graphhopper-librarian` を使う
- **ユーザーの返事が要るとき（ファイルの場所・承認・選択）は `question` ツールで聞く**。
  implementing・polish はターンを終えると自動継続が積まれるため、本文で聞いて止まっても返事を待てず空回りする
  （stall 上限で pause されるまで続く）。`question` で待っている間はターンが終わらないので、自動継続は走らない。
  自由記述の答え（パスなど）も、自動で付く「自分で入力」欄で受けられる
> 詳細は [refs/implementing.md](refs/implementing.md) を読め（implementingに入ったら必読）

### polish

**Code Mode のレシピを実行する**（`execute` の中で `tools.*` を await する）。手順は散文で
追わず、[refs/verifier.md](refs/verifier.md) の `recipe: start` と `recipe: tail` を上から順に貼る。

- 常に `start` ＋ `tail` を連結して貼る（route は start を実行して初めて分かる）。小diff（route=advisor）はそのまま1バッチ、大diff（route=polish）は start が `stop: "simplify"` で止まる
- route=polish（大diff）: `start` を実行（simplify の提案が返る）→ 提案を適用 → `tail` を実行（2バッチ）
- simplify は route=polish のときだけの条件分岐 node（`verify({mode:"start"})` の `simplify` が真）。
  agent は提案のみ、適用はメインが Read と edit で行う（interface・signature・新規依存は high 扱いで人間確認）
- **第三者チェック（verifier）は省略できない**。`verify` は結果が空だと記録を拒否する
- ルール文書（`AGENTS.md` / `skills/**.md` / `src/agents.ts`）を変えた goal は、`tail` の前に
  usability を済ませる（指摘で文書を直すと差分が変わり、diff ゲートの再検証が要るため）

> レシピ（start / tail）、simplify の適用ルール、診断、モデル割当、usability、意図ログ、
> diff ゲートは [refs/verifier.md](refs/verifier.md) を読め（polishに入ったら必読）

### done

- `集約 clean` が記録されていれば `graphhopper_goal(action: "complete")` を呼ぶ（done への遷移は
  completeGoal が行う。`phase(done)` を先に呼ぶと、complete が拒否されたときに done から戻れない）
- self-graded完了は禁止（`graphhopper_goal(complete)` は直近verifierがcleanでないとエラーを返す）

## handoff（進捗メモで新しい会話へ引き継ぐ）

会話が長くなる前に `graphhopper_handoff`（action: write が既定。他に load / list / send / clear）で `.graphhopper/HANDOFF.md` に書き出し、goal を pause + unbind して新しい会話へ移る（compact より確実）。任意の `note` を添えられる。

- state 由来の欄は事実、`note` と会話要約は未検証の主張（メモにもそう書く）。**正は常に state**。
- 秘密は既知の形（`sk-`・`AKIA`・`Bearer`）だけ接頭辞＋`***` に伏せる。鍵らしき値を note に書かない。
- 新しい会話では案内に従い `handoff(action: "load")` を呼ぶ。メモの goal を検証して resume し、state とのズレを報告する（session メモは resume せず本文だけ）。
- goal が無いときは `kind: session` のメモ（note か compaction 要約があれば書ける。goal ありなら既定で goal メモ）。pending な別 goal のメモがあると write は error（`overwrite: true` で上書き）。

## compact運用（同一セッションを続ける場合）

`/compact` は同一セッションの圧縮で bind は継続する。`graphhopper_status` と design/log を読み直して続行する（`unbound` なら `resume`）。compact 前に log へ経緯を書く（要約に落ちる詳細の保全）。

## 検証のゲートと採点基準の凍結

- 採点基準（rubric）は goal 開始時に凍結され、goal 中に採点コードを直しても効かない。改ざんは `verify` が拒否する（force 無し）。
- complete のゲートは goal 開始時の `.graphhopper/config.json` で凍結。`enforce`=拒否、`observe`=記録して通す。既定は usability / verifier / diff_hash / ui_verify（`ui_verify.globs` が空なら無効）が enforce、`verifier_self_modified` が observe。
- `force: true` は complete 専用で全ゲートを飛ばす（observe の記録も残らない）。
- verifier の `severity` は任意申告。drift/clean の判定は変えない。未申告と 0 件は別。
- ハーネス（`.opencode/plugins/graphhopper/{hooks,tools-core,tools-ops,index}.ts`・`src/gate.ts`）も goal 開始時の指紋を凍結し、goal 中に変われば `verifier_self_modified` で記録する（enforce なら拒否）。

## ユーザーの承認が要るもの

次は実行前にユーザーへ聞き、承認を得てから進める（goal 中の phase 遷移では代替できない）。
承認が要る操作に当たったら、その操作の直前で止めて聞く（自動継続の対象外。承認待ちの間に先へ進まない）。

- 本番環境の変更（EC2 上のデプロイ・設定・サービス再起動）
- 戻せない削除（DB・バケット・ファイル）。先に dump や設定のバックアップを取る
- push / merge（goal 完了時に commit まではしてよいが、push は指示があるまでしない）
- API キーの発行・失効・ローテーション
- implementing 以降に、承認済みの決定記録の内容を変える必要が出たとき（designing 中の加筆・verifier 指摘の反映は含まない。承認されても design は書き換えず、log に追記する）
- `AGENTS.md`・`skills/**.md` の一括置換（同じ置換を複数箇所へ一度に適用すること。1 行ずつの修正なら不要）
- 既定を超える fan-out の本数、または既定にないモデルへの格上げ
  （phase 連動の cascade 切替、verifier の角度の並列実行など定常の呼び出しは対象外）

判断に迷ったら「戻せるか」「外に出るか（push・本番・外部 API）」「お金が動くか」の 3 つで見る。

## phase 連動のモデル切替

`.graphhopper/config.json` の `cascade.phase_models`（phase → モデル）を置くと `graphhopper_phase` ごとにメインを切り替える（`"main"` は goal 開始時のモデル）。推奨は designing/polish だけ `"main"`、implementing は baseline。`cascade.checkpoint` は implementing の途中確認を 1 goal 1 回。subagent は agent 定義の `model:` で固定され追従しないので、モデル未指定の explore/general は main 中に呼ぶと main で動く。

## 自動継続と上限ガード

自動継続は `experimental.idle` で synthetic を積む（同じ execution で次ステップ）。background（subagent/shell）の間は待つ。

- 上限（回数・停滞・待ち時間・drift 回数）に達すると pause し、`guard_pause` / `verify_cap` を history に残す。止まったらまず history のその行の `reason` を見て原因を特定する。既定値は `.graphhopper/config.json`（無ければ `src/state.ts` の `DEFAULT_CONFIG`）。
- 止まったら実質的な変更（log 追記・phase 変更・コード修正など）を入れてから `graphhopper_goal(resume)`。何も変えずに resume すると同じ進捗キーを見て 1 ターンで再停止する（`force: true` で解除）。
- drift 上限で止まったときは、巻き戻し先へ `phase` を戻して直す（design/requirements は人間待ち。resume が先）。

## 組み込み `/goal` との併用禁止

`/goal` も idle で継続を積むため併用すると二重ループ。`graphhopper_goal(start/resume)` は `/goal` が active なら拒否する（`goal_conflict`）。

## 学びのループ（correct / reflect / eval）

- **同じ間違いを 2 回したら** → [refs/correct.md](refs/correct.md)。その場の修正ではなく構造で塞ぐ（アーキテクチャ → 型/lint/CI → 挙動テスト → 文書）。ルールと守り手の対応は `AGENTS.md` の「ルールと守り手」表に置く。
- **セッションの学びを残すとき** → [refs/reflect.md](refs/reflect.md)。会話から長く効く学びだけを採り、既存の refs への改善案（Accepted / Rejected / Backlog）にして承認後に反映する。
- **skill / prompt の変更を確かめるとき** → [refs/eval.md](refs/eval.md)。盲検の A/B で、事前登録した決定論チェックと rubric により promote / trim / reject を決める。機械的な修正では省略する。

## 参照

- eval が赤いとき: [refs/debugging.md](refs/debugging.md)（手順の目安と順序）
- 同じ間違いを 2 回したとき: [refs/correct.md](refs/correct.md)
- セッションの学びを残す: [refs/reflect.md](refs/reflect.md) / skill 変更の盲検テスト: [refs/eval.md](refs/eval.md)
- 迷いやすい落とし穴: [refs/gotchas.md](refs/gotchas.md)
- 検証の角度・レシピ: [refs/verifier.md](refs/verifier.md) / 実装中の手順: [refs/implementing.md](refs/implementing.md)
- UI 変更のアプリ実走（スクショと log の証拠）: [refs/ui-verify.md](refs/ui-verify.md)
