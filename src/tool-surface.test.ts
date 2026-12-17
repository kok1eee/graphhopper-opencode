/**
 * 本番のツール表面（名前・必須引数・enum の値）のスナップショット。
 * 破壊的変更（削除・改名・必須引数の追加・enum の値変更）で落ちる。
 * AEL の `diff --fail-on-breaking` の軽い移植（説明文は固定しない）。
 */
import { describe, expect, test } from "bun:test";
import { registerCoreTools } from "../.opencode/plugins/graphhopper/tools-core";
import { registerOpsTools } from "../.opencode/plugins/graphhopper/tools-ops";

type ToolSurface = { required: string[]; enums: Record<string, string[]> };

function surface(): Record<string, ToolSurface> {
  const map = new Map<string, { name: string; input?: { required?: string[]; properties?: Record<string, { enum?: unknown }> } }>();
  const editor = { add: (t: { name: string }) => map.set(t.name, t) };
  const gh = { ctx: {}, root: "" };
  registerCoreTools(editor as never, gh as never);
  registerOpsTools(editor as never, gh as never);
  const out: Record<string, ToolSurface> = {};
  for (const [name, t] of [...map].sort()) {
    const enums: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(t.input?.properties ?? {})) {
      if (Array.isArray(v.enum)) enums[k] = [...v.enum] as string[];
    }
    out[name] = { required: [...(t.input?.required ?? [])], enums };
  }
  return out;
}

const EXPECTED: Record<string, ToolSurface> = {
  "graphhopper_diag": { required: [], enums: {} },
  "graphhopper_diff_stash": { required: [], enums: {} },
  "graphhopper_edit": { required: ["filePath", "expectedHash", "oldString", "newString"], enums: {} },
  "graphhopper_goal": { required: ["action"], enums: {"action": ["start", "pause", "resume", "complete", "clear"]} },
  "graphhopper_handoff": { required: [], enums: {"action": ["write", "load", "list", "send", "clear"]} },
  "graphhopper_hash": { required: ["filePath"], enums: {} },
  "graphhopper_health": { required: ["action"], enums: {"action": ["failures", "routes", "scoreboard"]} },
  "graphhopper_invoke": { required: ["agent", "prompt"], enums: {} },
  "graphhopper_phase": { required: ["phase"], enums: {"phase": ["designing", "implementing", "polish", "done"]} },
  "graphhopper_set_eval": { required: ["cmd"], enums: {} },
  "graphhopper_status": { required: [], enums: {} },
  "graphhopper_todo": { required: ["action"], enums: {"action": ["list", "start", "done", "cancel", "add", "reopen"]} },
  "graphhopper_usability_set": { required: ["level", "reason"], enums: {"level": ["clean", "drift", "skipped"]} },
  "graphhopper_verify": { required: [], enums: {"mode": ["auto", "start", "finish"]} },
};

describe("ツール表面", () => {
  test("本番登録の 14 ツールの名前・必須引数・enum は固定されている", () => {
    expect(surface()).toEqual(EXPECTED);
  });
});
