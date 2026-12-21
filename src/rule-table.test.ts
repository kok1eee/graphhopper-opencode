/**
 * AGENTS.md の「ルールと守り手」表を検査する（pstack の correct の rule table）。
 * ルールだけ増えて守り手が死んでいる状態を、参照先の実在チェックで止める。
 * 守り手の表記: test: <path>（.test.ts で test()/it() を含む） /
 * file: <path> / gate: <name>（DEFAULT_GATES）。
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_GATES } from "./state";

const ROOT = join(import.meta.dir, "..");

interface RuleRow {
  rule: string;
  guard: string;
}

function parseRuleTable(md: string): RuleRow[] {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+ルールと守り手\s*$/.test(l));
  if (start === -1) return [];
  const rows: RuleRow[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##\s+/.test(line)) break;
    const t = line.trim();
    if (!t.startsWith("|")) continue;
    const cells = t
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (cells.length < 2) continue;
    if (cells[0] === "ルール") continue;
    if (/^-+$/.test(cells[0]!.replace(/[:\s]/g, ""))) continue;
    rows.push({ rule: cells[0]!, guard: cells[1]! });
  }
  return rows;
}

function validateRuleTable(
  md: string,
  root: string,
  gateNames: readonly string[] = Object.keys(DEFAULT_GATES),
): string[] {
  const rows = parseRuleTable(md);
  if (rows.length === 0) return ["ルールと守り手の表が無い"];
  const problems: string[] = [];
  if (rows.length < 5) problems.push(`行が少なすぎる（${rows.length}）`);
  for (const row of rows) {
    const tokens = [...row.guard.matchAll(/\b(test|file|gate):\s*`([^`]+)`/g)];
    if (tokens.length === 0) {
      problems.push(`守り手が無い: ${row.rule}`);
      continue;
    }
    for (const [, kind, target] of tokens) {
      if (kind === "gate") {
        if (!gateNames.includes(target!)) problems.push(`未知の gate: ${target} (${row.rule})`);
        continue;
      }
      if (kind === "test" && !target!.endsWith(".test.ts")) {
        problems.push(`test: は .test.ts を指す: ${target}`);
        continue;
      }
      if (!existsSync(join(root, target!))) {
        problems.push(`存在しない path: ${target} (${row.rule})`);
        continue;
      }
      if (kind === "test") {
        const src = readFileSync(join(root, target!), "utf8");
        if (!/\b(?:test|it)(?:\.each)?\s*\(/.test(src)) {
          problems.push(`テスト内容が無い: ${target} (${row.rule})`);
        }
      }
    }
  }
  return problems;
}

describe("AGENTS.md のルールと守り手", () => {
  test("実表が存在し、全行の守り手が実在する", () => {
    const md = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
    expect(parseRuleTable(md).length).toBeGreaterThanOrEqual(5);
    expect(validateRuleTable(md, ROOT)).toEqual([]);
  });

  const head = "## ルールと守り手\n\n| ルール | 守り手 |\n|---|---|\n";
  const table = (...rows: string[]): string => `${head}${rows.join("\n")}\n`;
  const okRow = "| ok | file: `src/state.ts` |";
  const five = Array.from({ length: 5 }, () => okRow);

  test("正しい合成表は通る", () => {
    expect(validateRuleTable(table(...five), ROOT)).toEqual([]);
  });

  test("壊れた表はそれぞれの理由で落ちる（混入なしの完全一致）", () => {
    expect(validateRuleTable("## ルールと守り手\n\nなし\n", ROOT)).toEqual([
      "ルールと守り手の表が無い",
    ]);
    expect(validateRuleTable(table(...five.slice(0, 4)), ROOT)).toEqual([
      "行が少なすぎる（4）",
    ]);
    expect(validateRuleTable(table(...five, "| a | なし |"), ROOT)).toEqual(["守り手が無い: a"]);
    expect(validateRuleTable(table(...five, "| a | file: `src/nope.ts` |"), ROOT)).toEqual([
      "存在しない path: src/nope.ts (a)",
    ]);
    expect(validateRuleTable(table(...five, "| a | gate: `nope` |"), ROOT)).toEqual([
      "未知の gate: nope (a)",
    ]);
    expect(validateRuleTable(table(...five, "| a | test: `src/state.ts` |"), ROOT)).toEqual([
      "test: は .test.ts を指す: src/state.ts",
    ]);
  });

  test("中身が空のテストファイルは落ちる", () => {
    const tmp = mkdtempSync(join(tmpdir(), "gh-rule-table-"));
    writeFileSync(join(tmp, "ok.ts"), "x\n");
    writeFileSync(join(tmp, "empty.test.ts"), "");
    const ok = "| ok | file: `ok.ts` |";
    const rows = Array.from({ length: 5 }, () => ok);
    expect(
      validateRuleTable(table(...rows, "| a | test: `empty.test.ts` |"), tmp),
    ).toEqual(["テスト内容が無い: empty.test.ts (a)"]);
  });
});
