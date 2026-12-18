import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAST_EVAL_TIMEOUT_MS, fastEvalNote, runFastEval } from "./fast-eval";
import { readConfig } from "./state";

const root = (): string => mkdtempSync(join(tmpdir(), "gh-fast-eval-"));

describe("runFastEval", () => {
  test("exit 0 は PASS と出力", async () => {
    const r = await runFastEval(root(), "echo fast-ok");
    expect(r.ok).toBe(true);
    expect(r.timedOut).toBe(false);
    expect(r.output).toContain("fast-ok");
    expect(fastEvalNote("cmd", r)).toBe("\nfast_eval: PASS (cmd)");
  });

  test("非0は FAIL と stderr の末尾", async () => {
    const r = await runFastEval(root(), "echo boom >&2; exit 3");
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(false);
    const note = fastEvalNote("tsc", r);
    expect(note).toContain("fast_eval: FAIL (tsc)");
    expect(note).toContain("boom");
  });

  test("FAIL の注記は末尾 12 行だけを添える", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `L${String(i + 1).padStart(2, "0")}`);
    const r = await runFastEval(root(), `printf '%s\\n' ${lines.join(" ")}; exit 1`);
    expect(r.ok).toBe(false);
    const note = fastEvalNote("cmd", r);
    expect(note).toContain("L20");
    expect(note).toContain("\nL09\n");
    expect(note).not.toContain("\nL08\n");
  });

  test("64KB を超える出力でも pipe が詰まらず PASS になる", async () => {
    const cmd = 'i=0; while [ $i -lt 5000 ]; do echo "line-$i-xxxxxxxxxxxxxxxxxxxxxxxx"; i=$((i+1)); done';
    const r = await runFastEval(root(), cmd, 5000);
    expect(r.ok).toBe(true);
    expect(r.timedOut).toBe(false);
    expect(r.output.length).toBeGreaterThan(100_000);
  });

  test("timeout は 15 秒既定・孫プロセスごと打ち切り TIMEOUT を返す", async () => {
    expect(FAST_EVAL_TIMEOUT_MS).toBe(15_000);
    const r = await runFastEval(root(), "sleep 1; echo late", 50);
    expect(r.timedOut).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.output).not.toContain("late");
    expect(fastEvalNote("slow", r)).toBe("\nfast_eval: TIMEOUT (slow)");
  });
});

describe("config の eval_fast_cmd", () => {
  test("trim して読み、空・未設定は null", () => {
    const r = root();
    expect(readConfig(r).eval_fast_cmd ?? null).toBeNull();
    mkdirSync(join(r, ".graphhopper"), { recursive: true });
    writeFileSync(
      join(r, ".graphhopper", "config.json"),
      JSON.stringify({ eval_fast_cmd: "  npx tsc --noEmit  " }),
      "utf8",
    );
    expect(readConfig(r).eval_fast_cmd).toBe("npx tsc --noEmit");
    writeFileSync(
      join(r, ".graphhopper", "config.json"),
      JSON.stringify({ eval_fast_cmd: "   " }),
      "utf8",
    );
    expect(readConfig(r).eval_fast_cmd).toBeNull();
  });
});
