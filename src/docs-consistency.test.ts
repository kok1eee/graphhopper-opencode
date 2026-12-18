/**
 * スキル文書の参照の腐りを機械検査する（AEL の checked-links 相当の軽い版）。
 * - 相対 Markdown リンクが実在するファイルを指す
 * - 文中の graphhopper_* 名が本番登録のツールに存在する
 * 対象は skills/graphhopper/**\/*.md と repo の AGENTS.md（履歴文書 docs/plans・docs/archive は対象外）。
 * 文書の意味の古さは verifier の docs-stale 角度の担当。
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { registerCoreTools } from "../.opencode/plugins/graphhopper/tools-core";
import { registerOpsTools } from "../.opencode/plugins/graphhopper/tools-ops";

const ROOT = join(import.meta.dir, "..");

function markdownFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith(".md")) out.push(p);
    }
  };
  walk(join(ROOT, "skills", "graphhopper"));
  out.push(join(ROOT, "AGENTS.md"));
  return out;
}

function registeredTools(): Set<string> {
  const names = new Set<string>();
  const ed = { add: (t: { name: string }) => void names.add(t.name) } as never;
  const gh = { ctx: {}, root: "" } as never;
  registerCoreTools(ed, gh);
  registerOpsTools(ed, gh);
  return names;
}

const files = markdownFiles();
const tools = registeredTools();

describe("文書の参照整合性", () => {
  test("検査対象と登録ツールが空でない（空振り防止）", () => {
    expect(files.length).toBeGreaterThan(5);
    expect(tools.size).toBeGreaterThan(0);
  });

  test("相対 Markdown リンク（インライン + 参照定義）は実在するファイルを指す", () => {
    const broken: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      const targets = [
        ...[...src.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]!),
        ...[...src.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)].map((m) => m[1]!),
      ];
      for (const target of targets) {
        if (/^(https?:|mailto:|#)/.test(target)) continue;
        const pathPart = target.split("#")[0]!;
        if (!pathPart) continue;
        const resolved = resolve(dirname(file), pathPart);
        if (!existsSync(resolved)) broken.push(`${relative(ROOT, file)} -> ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });

  test("文中の graphhopper_* 名は登録されているツールに存在する", () => {
    const unknown: string[] = [];
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/\bgraphhopper_[a-z][a-z0-9_]*\b/g)) {
          if (!tools.has(m[0])) unknown.push(`${relative(ROOT, file)}:${i + 1} ${m[0]}`);
        }
      });
    }
    expect(unknown).toEqual([]);
  });
});
