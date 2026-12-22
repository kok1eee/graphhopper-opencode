/**
 * verdict-record — verifier の判定を記録する共通本体（design verify-merge 第2段）。
 *
 * `graphhopper_verify` とテストがここを通る（旧 verifier_set は削除済み）。
 * 検証（checkVerifierResults）→ 集約（aggregateVerdicts）→ 記録（setVerifierVerdict）→
 * drift 回数・上限 pause → next 文、を 1 箇所に閉じる（入口ごとに手順がずれないように）。
 */
import type { $ as BunShell } from "bun";
import * as state from "./state";
import {
  aggregateVerdicts,
  checkVerifierResults,
  collectSeverity,
  type VerifierResult,
} from "./verdict";

type Shell = typeof BunShell;

export interface RecordedVerdict {
  level: "clean" | "drift";
  target?: state.DriftTarget;
  lens: string[];
  next: string;
  paused: boolean;
  verify_drift_count: number;
  /** 人間向けの要約（tool の text にそのまま使う） */
  text: string;
}

export interface RecordOptions {
  /** 監査証跡の要約。省略時は results の summary から組み立てる */
  reason?: string;
  model?: string;
  /** 呼び出し元が解決済みの diff 指紋（verify は検証した値を使い回す） */
  diffHash?: string | null;
}

/** results の summary から reason を組み立てる（verify の既定） */
export function autoReason(results: VerifierResult[]): string {
  return results
    .map((r) => (r.summary ? `${r.lens}: ${r.summary}` : r.lens))
    .join(" / ");
}

export async function recordVerifierVerdict(
  shell: Shell,
  root: string,
  active: state.ActiveLoop | null,
  results: VerifierResult[],
  opts: RecordOptions = {},
): Promise<RecordedVerdict> {
  // 検証した差分の指紋（stash 時点。無ければ現在の全文 diff）
  const diffHash =
    opts.diffHash ??
    state.getStashDiffHash(root) ??
    (await state.computeDiffHash(
      shell,
      root,
      await state.resolveBaseline(shell, root, active?.state ?? null),
    ));
  const savedPlan = active ? state.readSavedVerify(root, active.goal.id)?.plan ?? null : null;
  const rejected = checkVerifierResults(results, { plan: savedPlan, diffHash });
  if (rejected) throw new Error(rejected.replace(/^error:\s*/, ""));
  const decided = aggregateVerdicts(results);
  const severityEntries = collectSeverity(results);
  const reason = (opts.reason ?? autoReason(results)).trim();
  if (!reason) throw new Error("reason が空です（監査証跡のため必須）");
  const lens = results.map((r) => r.lens);
  const result = state.setVerifierVerdict(root, {
    level: decided.level,
    reason,
    target: decided.target,
    lens,
    angles: results.map((r) => ({
      lens: r.lens,
      level: r.level,
      ...(r.summary ? { summary: r.summary } : {}),
      ...(r.prior ? { prior: r.prior } : {}),
    })),
    model: opts.model,
    models: results.map((r) => r.model ?? opts.model ?? null),
    diff_hash: diffHash,
    design_hash: active ? state.planHash(root, active.goal.id) : null,
    severity: severityEntries,
  });
  /* severity の矛盾（clean なのに must-fix）は記録だけ（判定は変えない） */
  const sev = state.sumSeverity(severityEntries);
  if (decided.level === "clean" && sev.must_fix > 0 && active) {
    state.recordEvent(root, {
      type: "severity_inconsistent",
      goal: active.goal.id,
      must_fix: sev.must_fix,
    });
  }
  if (result.last_verifier?.level === "clean") {
    const next = "graphhopper_goal(action: 'complete')（done への遷移は complete が行う）";
    return {
      level: "clean",
      lens,
      next,
      paused: false,
      verify_drift_count: result.verify_drift_count,
      text: `verifier verdict: clean\n同じターン内で続けること: ${next}。途中で報告して止まらない。`,
    };
  }
  /* 差し戻しの回数を数え、上限なら pause して人間に聞く（design g-mwoxgpsa） */
  const cap = state.noteVerifyDrift(root);
  // 差し戻しの本文は tmp/verify-<goal>.json にしか残らない。コンパクション後も読めるよう next で場所を渡す
  const readBodies = active
    ? `.graphhopper/tmp/verify-${active.goal.id}.json の results[].body を Read し、指摘ごとに直した場所を .graphhopper/plans/${active.goal.id}.log.md に 1 行ずつ書く`
    : "verifier の指摘本文（.graphhopper/tmp/verify-<goal>.json の results[].body）を Read し、指摘ごとに直した場所を記録する";
  const next = cap.capped
    ? "ユーザーに聞く（続けるなら graphhopper_goal(action: 'resume')。巻き戻しが要るならそのあと graphhopper_phase(phase: 'implementing') / 見直すなら resume のあと graphhopper_phase(phase: 'designing')）"
    : decided.target === "implementing"
      ? `graphhopper_phase(phase: 'implementing') で巻き戻す。戻したら ${readBodies}`
      : "人間の hand-back を待つ（design/requirementsは自動で戻らない）";
  const byLens = cap.byLens.map((x) => `${x.lens} ${x.count}`).join(" / ");
  const capLine = cap.capped
    ? [
        `差し戻しが上限（${cap.max} 回）に達したため goal を pause した（自動継続は止まる）。`,
        `角度ごとの差し戻し（再開前の分も含む累計）: ${byLens}`,
        "この場で止まり、ユーザーに聞くこと。続けるなら graphhopper_goal(action: 'resume')（回数は数え直す）→ 巻き戻し先が implementing なら graphhopper_phase(phase: 'implementing')（design/requirements は人間待ち）、見直すなら resume のあと graphhopper_phase(phase: 'designing')（順序は resume が先）。勝手に resume しない。",
      ].join("\n")
    : `差し戻し ${cap.count}/${cap.max} 回目。`;
  return {
    level: "drift",
    ...(decided.target ? { target: decided.target } : {}),
    lens,
    next,
    paused: cap.capped,
    verify_drift_count: cap.count,
    text: [
      `verifier verdict: drift -> ${decided.target ?? "-"}`,
      `reason: ${reason}`,
      `lens: ${results.map((r) => `${r.lens}=${r.level}`).join(",")}`,
      capLine,
      `次: ${next}`,
    ].join("\n"),
  };
}
