import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteGoal } from "./state";

/** .graphhopper の最小構成を作る */
function repo(goals: unknown[], state: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "gh-delete-"));
  const g = join(root, ".graphhopper");
  for (const d of ["plans/archive", "todos/archive", "tmp"]) mkdirSync(join(g, d), { recursive: true });
  writeFileSync(join(g, "goals.json"), JSON.stringify({ goals, active: null }));
  writeFileSync(join(g, "state.json"), JSON.stringify(state));
  writeFileSync(join(g, "history.jsonl"), '{"type":"goal_start","goal":"g-1"}\n');
  return root;
}

const goal = (id: string, status = "paused") => ({ id, title: `題 ${id}`, status });

describe("state: goal の片付け", () => {
  test("goals.json から外し、plans・todos を archive へ、tmp を消す（history は残す）", () => {
    const root = repo([goal("g-1"), goal("g-2", "done")]);
    const g = join(root, ".graphhopper");
    writeFileSync(join(g, "plans", "g-1.md"), "# 設計");
    writeFileSync(join(g, "plans", "g-1.log.md"), "# ログ");
    writeFileSync(join(g, "todos", "g-1.json"), "{}");
    writeFileSync(join(g, "tmp", "verify-g-1.json"), "{}");
    writeFileSync(join(g, "tmp", "diag-g-1.txt"), "診断");
    const history = readFileSync(join(g, "history.jsonl"), "utf8");

    expect(deleteGoal(root, "g-1")).toEqual({
      ok: true,
      archived: [join(g, "plans", "archive", "g-1.goal.json")],
    });

    const left = JSON.parse(readFileSync(join(g, "goals.json"), "utf8"));
    expect(left.goals.map((x: { id: string }) => x.id)).toEqual(["g-2"]);
    // 元 entry が残る（戻せる）
    const record = JSON.parse(readFileSync(join(g, "plans", "archive", "g-1.goal.json"), "utf8"));
    expect(record).toMatchObject({ id: "g-1", title: "題 g-1" });
    expect(record.deleted_at).toBeDefined();
    // 移した／消した
    expect(existsSync(join(g, "plans", "g-1.md"))).toBe(false);
    expect(existsSync(join(g, "plans", "archive", "g-1.md"))).toBe(true);
    expect(existsSync(join(g, "plans", "archive", "g-1.log.md"))).toBe(true);
    expect(existsSync(join(g, "todos", "archive", "g-1.json"))).toBe(true);
    expect(existsSync(join(g, "tmp", "verify-g-1.json"))).toBe(false);
    expect(existsSync(join(g, "tmp", "diag-g-1.txt"))).toBe(false);
    // 明示削除では退避した検証結果も残さない（完了時は残す）
    expect(existsSync(join(g, "tmp", "archive", "verify-g-1.json"))).toBe(false);
    // history は触らない
    expect(readFileSync(join(g, "history.jsonl"), "utf8")).toBe(history);
  });

  test("進行中（state.json が指している）は拒否して何も動かさない", () => {
    const root = repo([goal("g-1")], { goal_id: "g-1", phase: "implementing" });
    expect(deleteGoal(root, "g-1").ok).toBe(false);
    expect(deleteGoal(root, "g-1").reason).toContain("進行中");
    expect(JSON.parse(readFileSync(join(root, ".graphhopper", "goals.json"), "utf8")).goals.length).toBe(1);
  });

  test("goals.active が指しているものも拒否する", () => {
    const root = repo([goal("g-1"), goal("g-2")]);
    writeFileSync(
      join(root, ".graphhopper", "goals.json"),
      JSON.stringify({ goals: [goal("g-1"), goal("g-2")], active: "g-1" }),
    );
    expect(deleteGoal(root, "g-1").ok).toBe(false);
  });

  test("state に無くても status が active なら拒否する（記録の食い違い）", () => {
    const root = repo([goal("g-1", "active")], { goal_id: null });
    expect(deleteGoal(root, "g-1").ok).toBe(false);
    expect(JSON.parse(readFileSync(join(root, ".graphhopper", "goals.json"), "utf8")).goals.length).toBe(1);
  });

  test("無い id は拒否する", () => {
    const root = repo([goal("g-1")]);
    expect(deleteGoal(root, "g-9")).toEqual({ ok: false, reason: "goals.json にその goal が無い", archived: [] });
    expect(deleteGoal(root, "../etc").ok).toBe(false);
  });

  test("goals.json が壊れていたら拒否し、上書きしない", () => {
    const root = repo([goal("g-1")]);
    const p = join(root, ".graphhopper", "goals.json");
    writeFileSync(p, '{ "goals": [');
    const r = deleteGoal(root, "g-1");
    expect(r.ok).toBe(false);
    expect(readFileSync(p, "utf8")).toBe('{ "goals": [');
  });
});
