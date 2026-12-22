/**
 * ハーネス（ゲート・hook・plugin）の指紋（AEL / CODEOWNERS の軽い移植）。
 * goal 開始時と complete 時で比べ、goal 中にゲートや hook が書き換えられていないかを見る。
 * 採点コードの rubric 凍結と対（rubric は「採点」、こちらは「守りの仕組み」）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha1Hex } from "./hashedit";

export const HARNESS_FILES = [
  ".opencode/plugins/graphhopper/hooks.ts",
  ".opencode/plugins/graphhopper/tools-core.ts",
  ".opencode/plugins/graphhopper/tools-ops.ts",
  ".opencode/plugins/graphhopper/index.ts",
  "src/gate.ts",
  "src/state.ts",
  "src/verdict-record.ts",
  "src/record.ts",
  "src/harness-guard.ts",
] as const;

/** 監視対象ファイルの内容の sha1（欠落は空文字として計算。読めなくても throw しない） */
export function harnessCodeHash(root: string): string {
  const parts = HARNESS_FILES.map((f) => {
    try {
      return readFileSync(join(root, f), "utf8");
    } catch {
      return "";
    }
  });
  return sha1Hex(parts.join("\n--\n"));
}
