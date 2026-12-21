#### 角度の選び方（verify が自動で行う）

verify は固定の lens を持たない。変更ごとに角度（疑うこと＋見る範囲）を選んで並列に走らせる。

- 常設は `agreement`（合意・意図との照合）1 つ。ほかは verifier の専任の 1 回（選ぶ役）が、
  角度の一覧（`src/angles.ts`）から選ぶ。選ぶ数（枠）は難易度と変更の大きさで決まる（easy は 1／それ以外は route が polish（`verify` の start が測る）なら 4、advisor か未判定なら 2。ここの advisor は小さい diff を指す route 名で、相談役の `graphhopper-advisor` とは別物。`agreement` は別で、この数に入らない）。
  選ぶ役が失敗したら既定の角度（wiring・test-efficacy・cleanup・behavior）で進め、本文に出る
- メインは `add` で角度を足せる（枠の外。1 つの diff につき 2 個まで）。一覧に無い角度は `title`/`doubt` が必須
- 前の diff で drift だった角度は次の diff へ持ち越され、`prior`（valid/invalid/unresolved）で前回の指摘の扱いを判定する。
  `unresolved` があれば drift 扱い
- 1 巡目に drift があれば、同じ種類の問題を探す追い検証 `siblings` が 1 回だけ続く（最大 2 巡）
- **diff トリガ付きチェック**（`refs/checks.md`）: 変更の形（触った path と変わった行）から機械的に
  決まる確認。当たった項目は選ぶ役の判断に依らず**必ず角度として入る**（`angle_slots` の枠を消費しない。
  1 回の verify で記載順の先頭から最大 4 件。4 件を超えて落ちた項目はその回は走らないだけで枠にも数えない）。
  一覧の書き方と項目は `refs/checks.md`。当たりすぎたらトリガを狭める
- `verify({ mode: "start" })` の `angle_slots` は上の枠の数（持ち越した角度は `add` と check 由来を除き枠に数えるので、選ぶ役が選ぶのは残りだけ）。固定の lens 名は返らない

#### verify（Code Mode レシピ）

polish/verify は **Code Mode で実行する**。`execute` の中で `tools.*` を `await` する（`task()`/`subagent` は呼べない）。

**入口は `graphhopper_verify` 1 本。大きい diff は simplify を挟んで 2 バッチ、小さい diff は 1 バッチ**

```js
// recipe: start
// mode: "start": route を測り、simplify が要る（大diff）なら diff の path を返して止まる。要らなければ何も返さず終わる（続く tail が検証する）
const r = await tools.graphhopper_verify({ mode: "start" });
if (r.simplify) {
  const proposal = await tools.graphhopper_invoke({
    agent: "graphhopper-simplify",
    prompt:
      "3レンズ（再利用・品質・効率）で整理案を出せ。適用はしない（提案のみ）。\n" +
      "goal id は .graphhopper/state.json の goal_id。design: .graphhopper/plans/<goal_id>.md\n" +
      `diff: ${r.diff}\n`,
  });
  return { stop: "simplify", diff: r.diff, proposal };
}
// simplify が不要（小diff）: 何も返さず終わる。続けて tail を同じバッチで実行してよい
```

```js
// recipe: tail
await tools.graphhopper_phase({ phase: "polish" }); // 冪等（既にpolishなら無変化）。implementingのまま実行しても通す
// finish: simplify の要否を見ずに検証して記録まで済ませる。診断・退避が今の差分と合っていなければ内部で用意する
const v = await tools.graphhopper_verify({ mode: "finish" });
if (v.stop === "diag") return v; // 診断が失敗したら検証せずに止まる
if (v.missing.length) return { stop: "verify", missing: v.missing, bodies: v.bodies };
// 記録が効いていない（旧 plugin・記録失敗）まま complete に進ませない。
// plugin を再読み込みして recipe: tail をやり直す（記録まで済んだ verify は必ず level を返す）
if (!v.level) return { stop: "record", reason: "記録が返らなかった（plugin を再読み込みして recipe: tail をやり直す）", bodies: v.bodies };
if (v.level === "drift") {
  return { stop: "drift", target: v.target, bodies: v.bodies, next: v.next };
}
// phase(done) を自分で呼ばない: done への遷移は completeGoal が行う。先に done にすると
// complete が拒否されたときに戻れない（done から出る遷移が無い）
const completed = await tools.graphhopper_goal({ action: "complete" });
if (typeof completed === "string" && completed.startsWith("error:")) {
  return { stop: "complete", reason: completed };
}
return { stop: "clean", summaries: v.summaries, completed };
```

1. 常に `recipe: start` と `recipe: tail` を連結して貼る（ルール文書を変えた goal は例外。下の「順序」）。start が `r.simplify` 真なら `stop: "simplify"` を return してスクリプトが終わる（tail は走らない。この return が simplify 省略の防止）。偽なら tail まで進む（route を事前に見て判断しない）
2. `stop: "simplify"` で止まったら（route=polish の大diff）提案を適用する（下の「simplify の適用」。ここで編集するのでバッチが切れる）
3. 適用後は `recipe: tail` だけを実行する（ルール文書を変えた goal は usability を済ませてから。下の「順序」）

`verify` は計画（今の diff の角度の組）を保存し、同じ diff 指紋のあいだは保存済みの結果と合成する。`lens` で一部だけ再実行（`tools.graphhopper_verify({ lens: ["wiring"] })`。計画に無い id はエラー）、`add` で角度を足せる。記録は `verify` が行う（旧 `verifier_set` / `router_check` は削除済み）。追い検証が走ると `v.results` に `siblings` が入る。

**順序（ルール文書を変えた goal）**: `AGENTS.md`・`skills/**.md`・`src/agents.ts` を変えた goal は、連結せず `recipe: start` だけを実行する（`r.simplify` が真なら `stop: "simplify"` が返るので提案を適用し、偽なら何も返らないのでそのまま）→ usability → `recipe: tail` の順にする（連結すると usability の前に tail が走る。usability で文書を直したら差分が変わるので `start` からやり直す）。

**UI 変更があるとき**: verify の出力に `ui: true` が付く（`ui_verify.globs` に一致）。`refs/ui-verify.md` のとおりアプリを実走して `.graphhopper/tmp/ui-<goal>/` にスクショ、`.log.md` に `ui-<goal>` の観測結果を残してから `recipe: tail` へ。証拠が無いと `complete` は `ui_verify` ゲートで拒否する。

**drift が返ったら**: `v.next` に従う（target=implementing なら `graphhopper_phase({ phase: "implementing" })` で戻して直し、`v.bodies` を読む。design/requirements は人間待ちで、ユーザーに確認してから resume して phase を戻す）。直したら `recipe: start` からやり直す。ルール文書を直したなら上の「順序」に従い usability もやり直してから `tail`（drift を握り潰して complete はできない）。

**止められたら**:
- 差し戻し上限（`verify_drift_max`、既定 3）で pause → 止まってユーザーに聞く。続けるなら `goal(resume)`（回数は数え直す）。見直すなら resume のあと `phase({ phase: "designing" })`（resume が先）。この停止は `loop_stop_count` に数えない。
- `stop: "verify"`（`missing` がある）→ 不足を補って `recipe: tail` を再実行する（時間切れの角度は記録されないので、その角度だけ走り直す）。
- `stop: "diag"`（診断が失敗・timeout）→ eval を直してから `recipe: start` からやり直す。
- `stop: "record"`（`level` が返らない）→ plugin を再読み込みして `recipe: tail` をやり直す。
- UI 実走（`ui_verify` ゲート）: `.graphhopper/tmp/ui-<goal>/` に画像 + `.log.md` に `ui-<goal>` の 1 行が必要。無ければ `refs/ui-verify.md` を実行する（省略は理由を log に書き、人間の判断で `force: true`）。
- complete の拒否（`error:` 文字列）: usability 未記録 → 上の usability 手順で記録し直してから complete。文書を直したなら上の「順序」に従い `start` からやり直して usability を記録し直す（最終版で検証し直す）。diff ゲート → `recipe: tail` をもう一度（clean を取り直す）。phase は polish のままでよい（done は complete が行う）。

#### 採点基準とゲート

- rubric は goal 開始時に凍結され、goal 中に `src/prompts.ts` / `src/verify.ts` を直しても効かない。凍結ファイルの欠落・不一致は `rubric_tampered` で verify が止まる（**verify に force は無い**）。
- 止まったら採点コード（`src/prompts.ts` / `src/verify.ts` / `src/angles.ts` / `src/verdict.ts`）と agent md を開始時の内容へ戻し、検証し直す。戻せないなら新しい goal でやり直す。
- `verifier_self_modified` は既定 observe（記録して通す）。enforce のときだけ complete が止まる。`force: true` は全ゲートを飛ばす（戻せない削除・外部操作など、人間が判断したときだけ）。

#### 何が自動で守られるか

- 集約（`level`/`target`）と self-graded の拒否（results が空なら記録しない）は `verify` の機械処理。メインの裁量で drift を握り潰せない。
- path の受け渡し・順序・指紋照合・判定の読み取りも `verify` が行う（散文で守らなくてよい）。

#### simplify の適用（メインの仕事。agent は提案のみ）

- simplify の diff を inline で subagent に渡さない。`graphhopper_diff_stash` の返却 path で渡す（verifier と共用。agent は shell ツール不可なので自分で diff は取れない）。
- 各 finding を該当ファイルで Read して裏付けを取る（裏付けの無い指摘は適用しない）。
- critical: 挙動不変・局所のみ自動適用（typo / rename / 冗長な中間変数削除）。interface・signature・新規依存は high 扱い。
- high: 人間に確認 / medium・note: 報告のみ。
- 適用後は `recipe: tail`。route は simplify 前の記録値に固定する（再測定しない）。

#### 診断

`verify` は goal の `eval_cmd` を実行し `.graphhopper/tmp/diag-<goal>.txt` に書く（任意コマンドは渡せない）。

- `failed` / `timeout` は verifier に進まない（直すものがある証拠）。
- `unset`（eval_cmd 未設定）でも verifier は走るが、「診断未実行（理由）」を明記し、不在を clean の根拠にしない。
- 診断クリーン≠drift なし（挙動 drift は診断に出ない）。

#### モデル割当と起動ずらし

- 割当は `.graphhopper/config.json` の `agents["graphhopper-verifier"]`。モデル名はこの文書に書かない。変えたら `bun scripts/gen-agents.ts` と再起動。
- `verify` は角度を 5 秒ずつずらして起動する。単一プロキシ（claude-oauth 等）への同時投入は `Timed out waiting for response headers` になりうる。ずらしの損は小さい。
- `model` は `model_allow` / `model_deny` で検査され、deny 一致は止まる（フォールバックしない）。

#### ルール文書の usability

対象は `AGENTS.md`・`skills/**.md`・`src/agents.ts`。変更した goal は complete の前に記録が要る。

1. `graphhopper_verify({ mode: "start" })` で差分を退避し、返った `diff` の path を控える（goal id は `graphhopper_status` の `(<goal id>)`）。
2. `graphhopper_invoke(agent: "graphhopper-usability", prompt: ...)` に「変更した文書のパス」「diff の path」「意図ログ `.graphhopper/plans/<goal>.intent.md`（無ければ『意図ログなし』）」を書く。
3. `graphhopper_usability_set(level: clean|drift|skipped, reason: ...)` で記録（clean=問題なし / drift=直して手順1から / skipped=文言のみ等で確認不要と判断、reason 必須）。
4. agent が見つからなければ `bun scripts/gen-agents.ts` を実行して再試行（古いセッションでは `graphhopper_invoke` を使う）。

記録なし・drift・レビュー後の文書変更は complete が止まる。迂回は `force: true`（理由を log に残す）。

#### 意図ログ

goal 開始時の会話が `.graphhopper/plans/<goal>.intent.md` に保存される。agreement と advisor だけが読み、実装 subagent には渡さない（決定を再審議して止まるため）。キーのマスクは best-effort で、コンパクション前の履歴は取れないことがある。

#### diff ゲート

**verifier clean の後に差分を変えると complete は止まる**。止められたら `recipe: tail` を再実行して clean を取り直す（変更を戻す必要はない）。人間がこの差分で問題ないと判断した場合だけ `force: true`（`diff_gate: forced` が残る）。VCS 無し・baseline 無しでは無効（`diff_gate: unavailable`）。

- 測るのは `.graphhopper/` を除いた差分。入るのは `config.json` と `config.example.json` の 2 つだけ。
- 止まった原因が分からないときは `graphhopper_diff_stash` の `path` の diff を読み、何が差分に入ったか確かめる。
- diff 肥大は検証コスト ×角度数。goal を小さく切るのが最大の節約（drift の巻き戻しはさらに 3 倍）。
- CI は `bun scripts/gen-agents.ts --check-policy` で catalog と cascade を検査する。見逃し率は `health({action:"scoreboard"})` で見る。
