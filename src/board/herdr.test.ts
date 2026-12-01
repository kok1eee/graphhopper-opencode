import { describe, expect, test } from "bun:test";
import {
  findWorkspace,
  mergeWorkspaces,
  moveToRepo,
  parseCreatedId,
  parsePaneCwds,
  parseWorkspaceList,
  type RunResult,
} from "./herdr";

// herdr 0.9.5 の実際の応答の形。workspace には cwd が入らず、cwd は pane 側にある
const wsList = (...items: { workspace_id: string; label?: string }[]): string =>
  JSON.stringify({
    id: "cli:workspace:list",
    result: {
      type: "workspace_list",
      workspaces: items.map((w, i) => ({
        active_tab_id: `${w.workspace_id}:t1`,
        agent_status: "unknown",
        focused: i === 0,
        number: i + 1,
        pane_count: 1,
        tab_count: 1,
        ...w,
      })),
    },
  });

const paneList = (...items: { workspace_id: string; pane_id: string; cwd: string }[]): string =>
  JSON.stringify({
    id: "cli:pane:list",
    result: {
      type: "pane_list",
      panes: items.map((p) => ({
        agent_status: "unknown",
        focused: false,
        foreground_cwd: p.cwd,
        revision: 0,
        tab_id: `${p.workspace_id}:t1`,
        terminal_id: `term_${p.pane_id}`,
        ...p,
      })),
    },
  });

describe("board/herdr: ワークスペースの対応付け", () => {
  test("workspace list から id と名前を取り出す（cwd は入っていない）", () => {
    expect(parseWorkspaceList(wsList({ workspace_id: "ws-1", label: "amu-tool" }))).toEqual([
      { id: "ws-1", cwd: null, label: "amu-tool" },
    ]);
    expect(parseWorkspaceList("not json")).toEqual([]);
    expect(parseWorkspaceList(JSON.stringify({ result: {} }))).toEqual([]);
  });

  test("pane list からワークスペースの作業フォルダを取る（根のペインを優先）", () => {
    const text = paneList(
      { workspace_id: "w1", pane_id: "w1:p2", cwd: "/Users/x/split-sub" },
      { workspace_id: "w1", pane_id: "w1:p1", cwd: "/Users/x/main" },
      { workspace_id: "w2", pane_id: "w2:p1", cwd: "/Users/x/other" },
    );
    expect([...parsePaneCwds(text)]).toEqual([
      ["w1", "/Users/x/main"],
      ["w2", "/Users/x/other"],
    ]);
    expect(parsePaneCwds("壊れ").size).toBe(0);
  });

  test("workspace と pane を突き合わせる", () => {
    const list = parseWorkspaceList(wsList({ workspace_id: "w1", label: "a" }, { workspace_id: "w2" }));
    const merged = mergeWorkspaces(list, new Map([["w2", "/Users/x/b"]]));
    expect(merged).toEqual([
      { id: "w1", cwd: null, label: "a" },
      { id: "w2", cwd: "/Users/x/b", label: null },
    ]);
  });

  test("同じリポジトリの下を作業フォルダにしていれば当てる（深い方を選ぶ）", () => {
    const list = [
      { id: "a", cwd: "/Users/x/amu-repos", label: null },
      { id: "b", cwd: "/Users/x/amu-repos/amu-tool", label: "amu-tool" },
      { id: "c", cwd: "/Users/x/amu-repos/amu-tool2", label: null },
    ];
    expect(findWorkspace(list, "/Users/x/amu-repos/amu-tool")?.id).toBe("b");
    expect(findWorkspace(list, "/Users/x/amu-repos/new")?.id).toBe("a");
    expect(findWorkspace(list, "/Users/x/elsewhere")).toBeNull();
  });

  test("親・子しか無いときは一番近いものを選ぶ", () => {
    // 親: 遠い親（/Users/x）と近い親（/Users/x/amu-repos）→ 近い方
    const parents = [
      { id: "far", cwd: "/Users/x", label: null },
      { id: "near", cwd: "/Users/x/amu-repos", label: null },
    ];
    expect(findWorkspace(parents, "/Users/x/amu-repos/amu-tool")?.id).toBe("near");
    // 子: 深い子（…/a/b）と浅い子（…/a）→ 浅い方
    const children = [
      { id: "deep", cwd: "/Users/x/amu-repos/amu-tool/a/b", label: null },
      { id: "shallow", cwd: "/Users/x/amu-repos/amu-tool/a", label: null },
    ];
    expect(findWorkspace(children, "/Users/x/amu-repos/amu-tool")?.id).toBe("shallow");
  });
});

describe("board/herdr: 移動", () => {
  function recorder(replies: RunResult[]): { calls: string[][]; run: (argv: string[]) => RunResult } {
    const calls: string[][] = [];
    let i = 0;
    return {
      calls,
      run: (argv) => {
        calls.push(argv);
        const r = replies[Math.min(i, replies.length - 1)]!;
        i++;
        return r;
      },
    };
  }
  const ok = (stdout = ""): RunResult => ({ status: 0, stdout, stderr: "" });

  const existing = [
    wsList({ workspace_id: "ws-1", label: "amu-tool" }, { workspace_id: "ws-2", label: "dotfiles" }),
    paneList(
      { workspace_id: "ws-1", pane_id: "ws-1:p1", cwd: "/Users/x/amu-repos/amu-tool" },
      { workspace_id: "ws-2", pane_id: "ws-2:p1", cwd: "/Users/x/dotfiles" },
    ),
  ];

  test("既存があれば focus する（作成しない）", () => {
    const r = recorder([ok(existing[0]), ok(existing[1]), ok()]);
    const res = moveToRepo("/Users/x/amu-repos/amu-tool", "amu-tool", r.run);
    expect(res.action).toBe("focused");
    expect(r.calls[2]).toEqual(["workspace", "focus", "ws-1"]);
    expect(r.calls.some((c) => c[0] === "workspace" && c[1] === "create")).toBe(false);
  });

  test("cwd が応答に無くても、ペインから補って既存を当てる（実際の herdr の形）", () => {
    const r = recorder([ok(existing[0]), ok(existing[1]), ok()]);
    expect(moveToRepo("/Users/x/dotfiles", "dotfiles", r.run).action).toBe("focused");
  });

  test("ペイン一覧が取れなければ作成に回る（重複はするが止まらない）", () => {
    const r = recorder([
      ok(existing[0]),
      { status: 1, stdout: "", stderr: "pane list failed" },
      ok(JSON.stringify({ result: { workspace: { workspace_id: "ws-9" } } })),
    ]);
    expect(moveToRepo("/Users/x/amu-repos/amu-tool", "amu-tool", r.run)).toEqual({
      action: "created",
      id: "ws-9",
      message: "amu-tool を開いて移りました",
    });
    expect(r.calls[2]).toEqual([
      "workspace",
      "create",
      "--cwd",
      "/Users/x/amu-repos/amu-tool",
      "--label",
      "amu-tool",
      "--focus",
    ]);
  });

  test("herdr が失敗したら理由を返す（throw しない）", () => {
    const r = recorder([{ status: 1, stdout: "", stderr: "no herdr server is running" }]);
    const res = moveToRepo("/Users/x/other-repo", "other-repo", r.run);
    expect(res.action).toBe("failed");
    expect(res.message).toContain("no herdr server is running");
    // 一覧も作成も失敗したら、一覧側の理由も残す
    expect(res.message).toContain("一覧も取れない");
  });

  test("focus が失敗したら作成に進まず理由を返す", () => {
    const r = recorder([ok(existing[0]), ok(existing[1]), { status: 1, stdout: "", stderr: "focus denied" }]);
    const res = moveToRepo("/Users/x/amu-repos/amu-tool", "amu-tool", r.run);
    expect(res.action).toBe("failed");
    expect(res.message).toContain("focus denied");
    expect(r.calls.length).toBe(3);
  });

  test("一覧が失敗しても作成で復帰する", () => {
    const r = recorder([
      { status: 1, stdout: "", stderr: "socket down" },
      ok(JSON.stringify({ result: { workspace: { workspace_id: "ws-3" } } })),
    ]);
    const res = moveToRepo("/Users/x/new-repo", "new-repo", r.run);
    expect(res).toEqual({ action: "created", id: "ws-3", message: "new-repo を開いて移りました" });
    // 一覧が失敗したらペイン一覧は聞かない
    expect(r.calls.length).toBe(2);
  });

  test("作成の応答に id が無くても成功として扱う", () => {
    const r = recorder([ok(wsList({ workspace_id: "ws-1" })), ok(paneList()), ok(JSON.stringify({ result: { workspace: {} } }))]);
    const res = moveToRepo("/Users/x/new-repo", "new-repo", r.run);
    expect(res.action).toBe("created");
    expect(res.id).toBeUndefined();
    expect(parseCreatedId("not json")).toBeNull();
    expect(parseCreatedId(JSON.stringify({ result: { workspace: { workspace_id: "w1" } } }))).toBe("w1");
    expect(parseCreatedId(JSON.stringify({ result: { nested: { id: "w2" } } }))).toBe("w2");
  });
});
