/**
 * ハーネス eval（harness/loop/graph の記事の「ハーネス自体を試す」）。
 * モデルの賢さではなく、**ゲートが効いているか**を一時ディレクトリで確かめる。
 * 1 本でも落ちたら、実際に goal を回す前にハーネスの退行に気づける。
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPhaseMove, designGateRefusal } from "./gate";
import { recordTemplate } from "./record";
import * as state from "./state";
import { todoGateError } from "./todos";

function root(): string {
  const r = mkdtempSync(join(tmpdir(), "gh-harness-"));
  mkdirSync(join(r, ".graphhopper", "plans"), { recursive: true });
  return r;
}

describe("ハーネス eval", () => {
  test("designing 中の source 編集は design gate で止まる（plans/ 配下だけ書ける）", () => {
    const refusal = designGateRefusal("edit", "/repo/src/index.ts", [".graphhopper/plans/"]);
    expect(refusal).toContain("designing");
    expect(refusal).toContain(".graphhopper/plans/");
    // 許可パスはこの関数まで来ない（hook 側で allow 判定）。ここでは文面が理由を説明していることだけ見る
    expect(refusal).toContain("graphhopper_phase");
  });

  test("eval が落ちると fail_streak が増え、通れば 0 に戻る", () => {
    const r = root();
    state.startGoal(r, "t", "s");
    expect(state.recordAttempt(r, false, "eval failed: x").fail_streak).toBe(1);
    expect(state.recordAttempt(r, false, "eval failed: x").fail_streak).toBe(2);
    expect(state.recordAttempt(r, true, "").fail_streak).toBe(0);
  });

  test("drift の巻き戻し（polish→implementing）は通り、飛び越し（designing→polish）は止まる", () => {
    const r = root();
    state.startGoal(r, "t", "s");
    // designing のまま polish へは行けない
    expect(state.setPhaseChecked(r, "polish").ok).toBe(false);
    state.setPhase(r, "implementing");
    state.setPhase(r, "polish");
    // verifier が drift を返したときの戻り辺
    expect(state.setPhaseChecked(r, "implementing").ok).toBe(true);
  });

  test("未完了の todo が残っていると polish へ進めない", () => {
    const store = {
      goal_id: "g-1",
      items: [{ id: "t1", text: "残っている", status: "pending" as const, updated_at: new Date().toISOString() }],
      updated_at: new Date().toISOString(),
    };
    expect(todoGateError(store)).toContain("t1");
    expect(todoGateError({ ...store, items: [] })).toBeNull();
  });

  test("決定記録が雛形のままだと implementing へ進めない", () => {
    const r = root();
    const g = state.startGoal(r, "t", "s").goal;
    // startGoal が雛形を生成する
    const err = checkPhaseMove(r, "implementing");
    expect(err).toContain("決定記録");
    // 3 見出しを埋めれば通る
    writeFileSync(
      join(r, ".graphhopper", "plans", `${g.id}.md`),
      recordTemplate(g.id, "t")
        .replace(/^（ユーザーと合意した内容.*$/m, "- 入口を 1 つにする")
        .replace(/^（この goal で変えないもの.*$/m, "- 検証の仕組みは変えない")
        .replace(/^（終わったと言える観測.*$/m, "- test: src/foo.test.ts が通る"),
      "utf8",
    );
    expect(checkPhaseMove(r, "implementing")).toBeNull();
  });
});
