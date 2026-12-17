/**
 * 層の import 規約（AEL の forbids から借用）。コメントで名乗っている境界を、
 * 実行時の import（型 import は除く）で固定する。Bun.Transpiler.scanImports は型 import を落とす。
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = import.meta.dir;
const PLUGIN = join(SRC, "..", ".opencode", "plugins", "graphhopper");
const transpiler = new Bun.Transpiler({ loader: "ts" });

function runtimeImports(path: string): string[] {
  return (transpiler.scanImports(readFileSync(path, "utf8")) as { path: string }[]).map((i) => i.path);
}
const srcFiles = (): string[] =>
  readdirSync(SRC).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
const pluginFiles = (): string[] => readdirSync(PLUGIN).filter((f) => f.endsWith(".ts"));

describe("層の import 規約", () => {
  test("R1: angles.ts は実行時 import を持たない（型 import だけ）", () => {
    expect(runtimeImports(join(SRC, "angles.ts"))).toEqual([]);
  });

  test("R2: verdict.ts の実行時 import は ./angles だけ（state は型のみ）", () => {
    expect(runtimeImports(join(SRC, "verdict.ts"))).toEqual(["./angles"]);
  });

  test("R3: 純粋層（angles / verdict / checks / testdiff）は node:*・bun を実行時 import しない", () => {
    for (const f of ["angles.ts", "verdict.ts", "checks.ts", "testdiff.ts"]) {
      const bad = runtimeImports(join(SRC, f)).filter((p) => /^(node:|bun)/.test(p));
      expect({ f, bad }).toEqual({ f, bad: [] });
    }
  });

  test("R4: src の非テストは .opencode を import しない", () => {
    for (const f of srcFiles()) {
      const bad = runtimeImports(join(SRC, f)).filter((p) => p.includes(".opencode"));
      expect({ f, bad }).toEqual({ f, bad: [] });
    }
  });

  test("R5: 非テスト（src と plugin）は bun:test を import しない", () => {
    for (const [dir, files] of [
      [SRC, srcFiles()],
      [PLUGIN, pluginFiles()],
    ] as const) {
      for (const f of files) {
        const bad = runtimeImports(join(dir, f)).filter((p) => p === "bun:test");
        expect({ f, bad }).toEqual({ f, bad: [] });
      }
    }
  });
});
