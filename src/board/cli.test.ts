import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detailPayload, listPayload } from "./cli";
import { readFlow, type Board, type BoardGoal } from "./model";

const NOW = Date.parse("2026-11-26T06:00:00Z");

function goal(over: Partial<BoardGoal>): BoardGoal {
  return {
    repo: "/r",
    repoName: "r",
    id: "g-1",
    title: "t",
    status: "paused",
    phase: null,
    createdAt: null,
    doneAt: null,
    lastEventAt: null,
    lastEventType: null,
    stop: null,
    verify: null,
    flow: readFlow([], null, null),
    error: null,
    ...over,
  };
}

const board = (goals: BoardGoal[]): Board => ({ repos: [{ path: "/r", error: null }], goals, errors: [] });

describe("board/cli: list", () => {
  test("状態名・相対時刻・検証の件数を出す", () => {
    const v = listPayload(
      board([
        goal({
          status: "paused",
          lastEventAt: "2026-11-24T06:00:00Z",
          stop: { reason: "guard_pause", at: "2026-11-24T06:00:00Z" },
          verify: {
            at: "2026-11-24T06:00:00Z",
            angles: [
              { lens: "a", level: "drift", summary: "" },
              { lens: "b", level: "clean", summary: "" },
            ],
            missing: [{ lens: "c", reason: "x" }],
            currentDiff: false,
          },
        }),
      ]),
      NOW,
    );
    const g = v.goals[0]!;
    expect(g.label).toBe("停止");
    expect(g.when).toBe("2日前");
    expect(g.stop).toBe("guard_pause");
    expect(g.verify).toEqual({ at: "2日前", drift: 1, clean: 1, missing: 1, currentDiff: false });
    expect(v.repos).toBe(1);
  });

  test("3 日以上止まっていれば「停止(古)」、進行中は先に並ぶ", () => {
    const v = listPayload(
      board([
        goal({ id: "old", status: "paused", lastEventAt: "2026-11-01T00:00:00Z" }),
        goal({ id: "run", status: "active", lastEventAt: "2026-11-26T05:00:00Z" }),
      ]),
      NOW,
    );
    expect(v.goals.map((g) => g.id)).toEqual(["run", "old"]);
    expect(v.goals[1]!.label).toBe("停止(古)");
  });
});

describe("board/cli: detail", () => {
  test("TUI と同じ整形の行を返す", () => {
    const root = mkdtempSync(join(tmpdir(), "board-cli-"));
    mkdirSync(join(root, ".graphhopper", "plans"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "goals.json"), JSON.stringify([{ id: "g-1", title: "題", status: "paused" }]));
    writeFileSync(join(root, ".graphhopper", "plans", "g-1.md"), "## 決めたこと\n- テスト\n");
    writeFileSync(
      join(root, ".graphhopper", "history.jsonl"),
      JSON.stringify({ ts: "2026-11-26T05:00:00Z", type: "phase", goal: "g-1", from: "designing", to: "implementing" }) + "\n",
    );
    const r = detailPayload(root, "g-1", 80, NOW);
    if ("error" in r) throw new Error(r.error);
    const text = r.lines.join("\n");
    // 帯は構造化データでも渡す（アプリはこちらを描く）
    expect(r.flow.current).toBe("implementing");
    expect(text).toContain("designing → implementing");
    expect(text).toContain("題");
    expect(text).toContain("## 検証結果");
    expect(text).toContain("## 決定記録");
    expect(text).toContain("テスト");
  });

  test("無い goal はエラーを返す（落ちない）", () => {
    const root = mkdtempSync(join(tmpdir(), "board-cli-none-"));
    mkdirSync(join(root, ".graphhopper"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "goals.json"), "[]");
    const r = detailPayload(root, "nope", 80, NOW);
    expect("error" in r && r.error).toContain("nope");
  });
});

describe("board/cli: archive", () => {
  test("archive サブコマンドが結果を JSON で返す", () => {
    const root = mkdtempSync(join(tmpdir(), "board-cli-archive-"));
    mkdirSync(join(root, ".graphhopper", "plans"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "goals.json"), JSON.stringify({ goals: [{ id: "g-1", title: "題", status: "paused" }], active: null }));
    writeFileSync(join(root, ".graphhopper", "state.json"), JSON.stringify({ goal_id: null, phase: "designing" }));
    const r = Bun.spawnSync(["bun", "src/board/cli.ts", "archive", root, "g-1"], { cwd: join(import.meta.dir, "..", "..") });
    const d = JSON.parse(r.stdout.toString());
    expect(d.ok).toBe(true);
    expect(d.archived[0]).toContain(join("plans", "archive", "g-1.goal.json"));
  });

  test("進行中は ok:false と理由を返す", () => {
    const root = mkdtempSync(join(tmpdir(), "board-cli-archive2-"));
    mkdirSync(join(root, ".graphhopper"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "goals.json"), JSON.stringify({ goals: [{ id: "g-1", title: "題", status: "active" }], active: "g-1" }));
    writeFileSync(join(root, ".graphhopper", "state.json"), JSON.stringify({ goal_id: "g-1", phase: "implementing" }));
    const r = Bun.spawnSync(["bun", "src/board/cli.ts", "archive", root, "g-1"], { cwd: join(import.meta.dir, "..", "..") });
    const d = JSON.parse(r.stdout.toString());
    expect(d.ok).toBe(false);
    expect(d.reason).toContain("進行中");
  });
});
