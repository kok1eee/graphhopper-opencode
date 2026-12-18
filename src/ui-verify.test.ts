/**
 * UI 実走の証拠ゲートの部品: glob 一致・config 読み取り・証拠の有無。
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig, uiEvidenceMissing, uiTouched } from "./state";

const dir = (): string => mkdtempSync(join(tmpdir(), "gh-ui-verify-"));

describe("uiTouched（単純 glob）", () => {
  test("* は / を跨がない、** は跨ぐ、? は1文字", () => {
    expect(uiTouched(["src/a.tsx"], ["src/*.tsx"])).toBe(true);
    expect(uiTouched(["src/x/a.tsx"], ["src/*.tsx"])).toBe(false);
    expect(uiTouched(["src/x/a.tsx"], ["src/**/*.tsx"])).toBe(true);
    expect(uiTouched(["src/a.tsx"], ["src/**/*.tsx"])).toBe(true);
    expect(uiTouched(["src/a1.css"], ["src/a?.css"])).toBe(true);
    expect(uiTouched(["src/a12.css"], ["src/a?.css"])).toBe(false);
    expect(uiTouched(["README.md"], ["src/**/*.tsx"])).toBe(false);
  });

  test("globs が空なら常に false", () => {
    expect(uiTouched(["src/a.tsx"], [])).toBe(false);
  });
});

describe("config の ui_verify.globs", () => {
  test("文字列の glob だけ読む", () => {
    const root = dir();
    mkdirSync(join(root, ".graphhopper"), { recursive: true });
    writeFileSync(
      join(root, ".graphhopper", "config.json"),
      JSON.stringify({ ui_verify: { globs: ["src/**/*.tsx", " ", 123, "src/*.css"] } }),
      "utf8",
    );
    expect(readConfig(root).ui_verify?.globs).toEqual(["src/**/*.tsx", "src/*.css"]);
  });

  test("未設定なら空配列", () => {
    expect(readConfig(dir()).ui_verify?.globs).toEqual([]);
  });
});

describe("uiEvidenceMissing（画像 + log の 2 条件）", () => {
  test("画像が無ければ理由を返す", () => {
    const root = dir();
    const msg = uiEvidenceMissing(root, "g1");
    expect(msg).toContain("証拠画像がありません");
    expect(msg).toContain("ui-verify.md");
  });

  test("画像はあるが log に ui-<goal> が無ければ理由を返す", () => {
    const root = dir();
    mkdirSync(join(root, ".graphhopper", "tmp", "ui-g1"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "tmp", "ui-g1", "shot.png"), "x");
    writeFileSync(join(root, ".graphhopper", "tmp", "ui-g1", "notes.txt"), "x"); // 画像以外は数えない
    expect(uiEvidenceMissing(root, "g1")).toContain("観測結果");
    mkdirSync(join(root, ".graphhopper", "plans"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "plans", "g1.log.md"), "- 結果なし\n");
    expect(uiEvidenceMissing(root, "g1")).toContain(".log.md");
  });

  test("画像 1 枚 + log に ui-<goal> があれば null", () => {
    const root = dir();
    mkdirSync(join(root, ".graphhopper", "tmp", "ui-g1"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "tmp", "ui-g1", "shot.webp"), "x");
    mkdirSync(join(root, ".graphhopper", "plans"), { recursive: true });
    writeFileSync(
      join(root, ".graphhopper", "plans", "g1.log.md"),
      "- ui-g1: 正常系 OK（tmp/ui-g1/shot.webp）\n",
    );
    expect(uiEvidenceMissing(root, "g1")).toBeNull();
  });
});
