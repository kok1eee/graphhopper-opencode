import { describe, expect, test } from "bun:test";
import { isTestPath, testWeakening, weakeningLine } from "./testdiff";

/** git unified diff を組み立てる */
const unified = (file: string, removed: string[], added: string[] = []): string =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    "@@ -1,3 +1,3 @@",
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    "",
  ].join("\n");

describe("testdiff: テストの弱体化", () => {
  test("jj 既定形式でもテストの削除を数える（本番の diff はこの形）", () => {
    // jj の実物は行頭に空白が付く（"  13   13: 内容"）。実物と同じ形で書く
    const jj = [
      "Modified regular file src/a.test.ts:",
      "  1   1: import { add } from \"./a\";",
      "  2    : test(\"x\", () => {",
      "  3    :   expect(add(1, 2)).toBe(3)",
      "       2:   expect(add(1, 2)).toBe(4)",
      "  4   3: });",
    ].join("\n");
    const w = testWeakening(jj);
    expect(w.testFiles).toEqual(["src/a.test.ts"]);
    expect(w.removedTests).toBe(1);
    expect(w.removedAssertions).toBe(1);
  });

  test("git unified 形式でも数える（フォールバック経路）", () => {
    const w = testWeakening(unified("src/a.test.ts", ['test("x", () => {', "  expect(add(1, 2)).toBe(3)", "});"]));
    expect(w.testFiles).toEqual(["src/a.test.ts"]);
    expect(w.removedTests).toBe(1);
    expect(w.removedAssertions).toBe(1);
  });

  test("実装ファイルの削除は数えない", () => {
    expect(testWeakening(unified("src/add.ts", ["expect(1).toBe(2)", "assert(x)"]))).toEqual({
      testFiles: [],
      removedAssertions: 0,
      removedTests: 0,
      addedSuppressions: 0,
      addedSkips: 0,
      addedFocus: 0,
      samples: [],
    });
  });

  test("--- で始まるヘッダ行や、追加行は数えない", () => {
    const d = [
      "diff --git a/t/x.test.js b/t/x.test.js",
      "--- a/t/x.test.js",
      "+++ b/t/x.test.js",
      "--- expect(9).toBe(9)", // ヘッダ扱い。数えない
      "-expect(1).toBe(1)",
      "+expect(2).toBe(2)", // 追加は数えない
    ].join("\n");
    const w = testWeakening(d);
    expect(w.removedAssertions).toBe(1);
    expect(w.samples).toEqual(["expect(1).toBe(1)"]);
  });

  test("言語ごとのアサーション・テスト宣言を拾う", () => {
    const py = testWeakening(unified("tests/test_api.py", ["def test_ok(self):", "    assert x == 1", "    with pytest.raises(ValueError):"]));
    expect(py.removedTests).toBe(1);
    expect(py.removedAssertions).toBe(2);
    const go = testWeakening(unified("pkg/foo_test.go", ["func TestFoo(t *testing.T) {", "if err != nil { t.Error(err) }", "require.NoError(t, err)"]));
    expect(go.removedTests).toBe(1);
    expect(go.removedAssertions).toBe(2);
    const js = testWeakening(unified("src/__tests__/x.js", ["describe(\"x\", () => {", "  expect(a).toEqual(b)"]));
    expect(js.removedTests).toBe(1);
    expect(js.removedAssertions).toBe(1);
  });

  test("サンプルは先頭 3 件を、元の行のまま 120 字まで", () => {
    const long = `expect(${"x".repeat(200)}).toBe(1)`;
    const w = testWeakening(
      unified("src/a.test.ts", ["expect(1).toBe(1)", "expect(2).toBe(2)", "expect(3).toBe(3)", long]),
    );
    expect(w.removedAssertions).toBe(4);
    expect(w.samples).toEqual(["expect(1).toBe(1)", "expect(2).toBe(2)", "expect(3).toBe(3)"]);
    expect(w.samples[0]).not.toContain("expect(4)");
    // 打ち切りは 120 字（個別に確認）
    const trunc = testWeakening(unified("src/a.test.ts", [long])).samples[0]!;
    expect(trunc.length).toBe(120);
  });

  test("パスの形でテストファイルを判定する", () => {
    expect(isTestPath("src/board/model.test.ts")).toBe(true);
    expect(isTestPath("tests/x.py")).toBe(true);
    expect(isTestPath("pkg/foo_test.go")).toBe(true);
    expect(isTestPath("src/__tests__/x.ts")).toBe(true);
    expect(isTestPath("src/model.ts")).toBe(false);
    expect(isTestPath("src/testdiff.ts")).toBe(false);
  });

  test("弱体化が無ければ行を出さない / あればファイル名つきで出す", () => {
    expect(weakeningLine(testWeakening(""))).toBeNull();
    // 追加だけなら null
    expect(weakeningLine(testWeakening(unified("src/a.test.ts", [], ["expect(1).toBe(1)"])))).toBeNull();
    const line = weakeningLine(testWeakening(unified("src/a.test.ts", ["assert(x)"])))!;
    expect(line).toContain("削除されたアサーション 1 件");
    expect(line).toContain("src/a.test.ts");
  });

  test("ファイルが多いときは 3 件までに絞る（件数は全部数える）", () => {
    const d = ["a", "b", "c", "d"]
      .map((n) => unified(`src/${n}.test.ts`, ["assert(x)"]))
      .join("\n");
    const w = weakeningLine(testWeakening(d))!;
    expect(w).toContain("削除されたアサーション 4 件");
    expect(w).toContain("src/a.test.ts, src/b.test.ts, src/c.test.ts");
    expect(w).not.toContain("src/d.test.ts");
  });

  test("追加された抑制・スキップ・集中も数える（検査を黙らせる道）", () => {
    const d = [
      unified("src/a.ts", [], ["// @ts-ignore", "const x: any = 1;"]),
      unified("src/a.test.ts", [], ['test.skip("x", () => {})', 'describe.only("y", () => {})']),
    ].join("\n");
    const w = testWeakening(d);
    expect(w.addedSuppressions).toBe(1);
    expect(w.addedSkips).toBe(1);
    expect(w.addedFocus).toBe(1);
    const line = weakeningLine(w)!;
    expect(line).toContain("追加された検査の抑制 1 件");
    expect(line).toContain("追加されたスキップ 1 件");
    expect(line).toContain("追加された集中（.only）1 件");
  });

  test("eslint-disable と noqa も抑制として数える（テスト外でも）", () => {
    const d = [
      unified("src/a.ts", [], ["/* eslint-disable no-console */"]),
      unified("tests/b.py", [], ["import os  # noqa"]),
    ].join("\n");
    expect(testWeakening(d).addedSuppressions).toBe(2);
  });
});
