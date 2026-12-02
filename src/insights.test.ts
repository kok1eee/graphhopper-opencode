import { describe, expect, test } from "bun:test";
import { formatFailures, formatRoutes, summarizeFailures, summarizeRoutes } from "./insights";

const NOW = Date.parse("2026-12-02T00:00:00Z");
const day = (n: number): string => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();

describe("insights: 失敗の目録", () => {
  test("8 種類の原因を数え、0 件の原因は出さない", () => {
    const ev = [
      { ts: day(1), type: "attempt", goal: "g-1", ok: false },
      { ts: day(1), type: "attempt", goal: "g-1", ok: false },
      { ts: day(2), type: "attempt", goal: "g-2", ok: true }, // 数えない
      { ts: day(2), type: "verifier_verdict", goal: "g-2", level: "drift" },
      { ts: day(2), type: "verifier_verdict", goal: "g-2", level: "clean" }, // 数えない
      { ts: day(3), type: "loop_stopped", goal: "g-3" },
      { ts: day(3), type: "guard_pause", goal: "g-3" },
      { ts: day(3), type: "goal_pause", goal: "g-3" },
      { ts: day(4), type: "angle_select_failed", goal: "g-4" },
      { ts: day(4), type: "verify_cap", goal: "g-4" },
      { ts: day(5), type: "design_gate_block", goal: "g-5" },
      { ts: day(5), type: "hash_edit_refused", goal: "g-6" },
    ];
    const s = summarizeFailures(ev, { now: NOW });
    const byKey = Object.fromEntries(s.causes.map((c) => [c.key, c.count]));
    expect(byKey).toEqual({
      eval: 2,
      drift: 1,
      loop_stopped: 1,
      paused: 2,
      angles: 1,
      verify_cap: 1,
      design_gate: 1,
      hash_edit: 1,
    });
    // ラベルは実態（oldString/hash）を指す
    expect(formatFailures(s)).toContain("edit の拒否（oldString/hash）");
    expect(s.total).toBe(10);
    // 件数の多い順
    expect(s.causes[0]!.count).toBe(2);
    expect(s.goalsWithFailures).toBe(6);
    expect(formatFailures(s)).toContain("失敗の目録");
  });

  test("期間外は数えない（30 日既定、days で変更）", () => {
    const ev = [
      { ts: day(40), type: "attempt", goal: "g-old", ok: false },
      { ts: day(1), type: "attempt", goal: "g-new", ok: false },
    ];
    expect(summarizeFailures(ev, { now: NOW }).total).toBe(1);
    expect(summarizeFailures(ev, { now: NOW, days: 60 }).total).toBe(2);
    expect(summarizeFailures([], { now: NOW }).total).toBe(0);
    expect(formatFailures(summarizeFailures([], { now: NOW }))).toContain("記録なし");
  });

  test("関与した goal は回数の多い順に 3 件まで", () => {
    const ev = [
      ...[1, 2, 3].map(() => ({ ts: day(1), type: "attempt", goal: "g-a", ok: false })),
      ...[1, 2].map(() => ({ ts: day(1), type: "attempt", goal: "g-b", ok: false })),
      { ts: day(1), type: "attempt", goal: "g-c", ok: false },
      { ts: day(1), type: "attempt", goal: "g-d", ok: false },
    ];
    expect(summarizeFailures(ev, { now: NOW }).causes[0]!.goals).toEqual(["g-a", "g-b", "g-c"]);
  });
});

describe("insights: entry gate の精度", () => {
  const decisions = [
    { ts: day(1), type: "decide", id: "d1", result: "direct" },
    { ts: day(1), type: "decide", id: "d2", result: "direct" }, // outcome 無し
    { ts: day(2), type: "decide", id: "d3", result: "goal" },
    { ts: day(2), type: "decide", id: "d4", result: "goal" },
    { ts: day(3), type: "decide", id: "d5", result: "goal" },
    { ts: day(1), type: "outcome", decision_id: "d1", result: "baseline" },
    { ts: day(2), type: "outcome", decision_id: "d3", result: "escalated" },
    { ts: day(3), type: "outcome", decision_id: "d5", result: "none" },
  ];

  test("route 別の件数と outcome の内訳を出す", () => {
    const s = summarizeRoutes(decisions, { now: NOW });
    expect(s.total).toBe(5);
    const direct = s.rows.find((r) => r.route === "direct")!;
    expect(direct).toMatchObject({ count: 2, recorded: 1, clean: 1, missing: 1 });
    const goal = s.rows.find((r) => r.route === "goal")!;
    expect(goal).toMatchObject({ count: 3, recorded: 2, escalated: 1, paused: 1, missing: 1 });
    expect(formatRoutes(s)).toContain("未記録");
  });

  test("outcome が無い route は missing に数える（推測しない）", () => {
    const s = summarizeRoutes([{ ts: day(1), type: "decide", id: "x", result: "direct" }], { now: NOW });
    expect(s.rows[0]).toEqual({ route: "direct", count: 1, recorded: 0, clean: 0, escalated: 0, paused: 0, missing: 1 });
  });
});
