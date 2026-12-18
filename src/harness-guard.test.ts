import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_FILES, harnessCodeHash } from "./harness-guard";

function rootWith(files: readonly string[], content = "a"): string {
  const root = mkdtempSync(join(tmpdir(), "gh-harness-"));
  for (const f of files) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), content, "utf8");
  }
  return root;
}

describe("harnessCodeHash", () => {
  test("監視対象のどれか 1 つが変わるとハッシュが変わる", () => {
    const root = rootWith(HARNESS_FILES);
    const h1 = harnessCodeHash(root);
    const target = join(root, HARNESS_FILES[1]!);
    writeFileSync(target, "b", "utf8");
    expect(harnessCodeHash(root)).not.toBe(h1);
  });

  test("ファイルが無くても throw しない（欠落は空文字扱い）", () => {
    const h = harnessCodeHash(mkdtempSync(join(tmpdir(), "gh-harness-empty-")));
    expect(typeof h).toBe("string");
    expect(h.length).toBe(40);
  });
});
