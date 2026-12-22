/** usability ゲートの純関数テスト（design g-mwfltxyt）。 */
import { describe, expect, test } from "bun:test";
import {
  PHASE_ACTION,
  isPolicyDocPath,
  policyDocsChanged,
  usabilityGateRefusal,
} from "./gate";

describe("案内文の呼び出し表記（design g-mwiwxc5a 判断6）", () => {
  test("phase の次アクションと昇格文は graphhopper_invoke を使い、task() を案内しない", () => {
    for (const text of [PHASE_ACTION.designing, PHASE_ACTION.implementing]) {
      expect(text).toContain("graphhopper_invoke");
      expect(text).not.toContain("task(");
      expect(text).not.toContain("subagent_type");
    }
  });
});

describe("isPolicyDocPath", () => {
  test("AI が読んで従う文書だけを対象にする", () => {
    expect(isPolicyDocPath("AGENTS.md")).toBe(true);
    expect(isPolicyDocPath("sub/AGENTS.md")).toBe(true);
    expect(isPolicyDocPath("skills/graphhopper/SKILL.md")).toBe(true);
    expect(isPolicyDocPath("skills/x/refs/y.md")).toBe(true);
    expect(isPolicyDocPath("src/agents.ts")).toBe(true);
    expect(isPolicyDocPath("src/prompts.ts")).toBe(true);
    expect(isPolicyDocPath("src/ponytail-rules.ts")).toBe(true);
  });
  test("生成物・docs・plan は対象外", () => {
    expect(isPolicyDocPath(".opencode/agents/graphhopper-verifier.md")).toBe(false);
    expect(isPolicyDocPath("docs/x.md")).toBe(false);
    expect(isPolicyDocPath(".graphhopper/plans/g-x.md")).toBe(false);
    expect(isPolicyDocPath("README.md")).toBe(false);
  });
});

describe("policyDocsChanged", () => {
  test("対象文書だけを抽出し、goal 開始前の dirty は除く", () => {
    const files = [
      "skills/a/SKILL.md",
      "src/agents.ts",
      "src/gate.ts",
      "docs/x.md",
      "skills/old.md",
    ];
    expect(policyDocsChanged(files, ["skills/old.md"])).toEqual([
      "skills/a/SKILL.md",
      "src/agents.ts",
    ]);
  });
  test("正規化して重複を除く", () => {
    expect(policyDocsChanged(["./AGENTS.md", "AGENTS.md"], null)).toEqual([
      "AGENTS.md",
    ]);
  });
});

describe("usabilityGateRefusal", () => {
  const review = (over: Record<string, unknown> = {}) => ({
    level: "clean" as const,
    reason: "ok",
    files: ["AGENTS.md"],
    doc_hash: "abc",
    ...over,
  });

  test("対象文書が無ければ常に通す", () => {
    expect(usabilityGateRefusal(null, [], null)).toBeNull();
  });
  test("記録が無ければ拒否", () => {
    expect(usabilityGateRefusal(null, ["AGENTS.md"], "abc")).toContain(
      "ルール文書が変更されています",
    );
  });
  test("drift は拒否", () => {
    expect(
      usabilityGateRefusal(review({ level: "drift", reason: "矛盾" }), ["AGENTS.md"], "abc"),
    ).toContain("drift");
  });
  test("レビュー後に内容が変わったら拒否", () => {
    expect(usabilityGateRefusal(review(), ["AGENTS.md"], "different")).toContain(
      "後にルール文書が変わっています",
    );
  });
  test("レビュー対象に無い文書が変わったら拒否", () => {
    expect(
      usabilityGateRefusal(review({ files: ["AGENTS.md"] }), ["AGENTS.md", "src/agents.ts"], "abc"),
    ).toContain("対象に含まれない文書");
  });
  test("doc_hash が無い記録は拒否", () => {
    expect(
      usabilityGateRefusal(review({ doc_hash: null }), ["AGENTS.md"], "abc"),
    ).toContain("指紋が記録されていません");
  });
  test("現在の指紋が計算できない（null）なら拒否", () => {
    expect(usabilityGateRefusal(review(), ["AGENTS.md"], null)).toContain(
      "指紋を計算できません",
    );
  });
  test("clean / skipped で hash 一致なら通す", () => {
    expect(usabilityGateRefusal(review(), ["AGENTS.md"], "abc")).toBeNull();
    expect(
      usabilityGateRefusal(review({ level: "skipped" }), ["AGENTS.md"], "abc"),
    ).toBeNull();
  });
});
