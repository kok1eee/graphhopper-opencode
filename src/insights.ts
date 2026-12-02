/**
 * L5（失敗の目録）: history.jsonl と decisions.jsonl を数えて、次のハーネス改善を選べる形にする。
 * 読み取り専用の純関数のみ。ファイル I/O は呼び出し側。
 */

export interface Ev {
  ts?: unknown;
  type?: unknown;
  goal?: unknown;
  level?: unknown;
  ok?: unknown;
  reason?: unknown;
  id?: unknown;
  kind?: unknown;
  decision_id?: unknown;
  result?: unknown;
  outcome?: unknown;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** history は type、decisions は kind に種類が入る（どちらも受ける） */
const kindOf = (e: Ev): string | null => str(e.type) ?? str(e.kind);

/** 失敗として数えるイベント型と表示名（順序が表示順） */
export const FAILURE_CAUSES: { key: string; label: string; match: (e: Ev) => boolean }[] = [
  { key: "eval", label: "eval 失敗", match: (e) => str(e.type) === "attempt" && e.ok === false },
  { key: "drift", label: "検証で要修正（巻き戻し）", match: (e) => str(e.type) === "verifier_verdict" && str(e.level) === "drift" },
  { key: "loop_stopped", label: "ループ停止", match: (e) => str(e.type) === "loop_stopped" },
  { key: "paused", label: "自動継続の停止", match: (e) => ["guard_pause", "goal_pause"].includes(str(e.type) ?? "") },
  { key: "angles", label: "検証の角度選び失敗", match: (e) => str(e.type) === "angle_select_failed" },
  { key: "verify_cap", label: "検証の上限到達", match: (e) => str(e.type) === "verify_cap" },
  { key: "design_gate", label: "design gate に弾かれた", match: (e) => ["design_gate_block", "design_doc_locked_block"].includes(str(e.type) ?? "") },
  { key: "hash_edit", label: "edit の拒否（oldString/hash）", match: (e) => str(e.type) === "hash_edit_refused" },
];

export interface FailureCause {
  key: string;
  label: string;
  count: number;
  /** 関与した goal（回数の多い順・最大 3） */
  goals: string[];
}

export interface FailureSummary {
  days: number;
  since: string;
  total: number;
  causes: FailureCause[];
  /** 原因を 1 つ以上持つ goal の数 */
  goalsWithFailures: number;
}

export const DEFAULT_DAYS = 30;

function within(e: Ev, sinceMs: number): boolean {
  const t = str(e.ts);
  if (!t) return false;
  const n = Date.parse(t);
  return !Number.isNaN(n) && n >= sinceMs;
}

/** 期間内のイベントを原因別に数える。0 件の原因は返さない */
export function summarizeFailures(events: Ev[], opts: { days?: number; now?: number } = {}): FailureSummary {
  const days = opts.days ?? DEFAULT_DAYS;
  const now = opts.now ?? Date.now();
  const sinceMs = now - days * 24 * 60 * 60 * 1000;
  const goalsByCause = new Map<string, Map<string, number>>();
  let total = 0;
  const allGoals = new Set<string>();
  for (const e of events) {
    if (!within(e, sinceMs)) continue;
    for (const c of FAILURE_CAUSES) {
      if (!c.match(e)) continue;
      total++;
      const g = str(e.goal);
      if (g) {
        allGoals.add(g);
        const m = goalsByCause.get(c.key) ?? new Map<string, number>();
        m.set(g, (m.get(g) ?? 0) + 1);
        goalsByCause.set(c.key, m);
      }
      break; // 1 イベントは 1 原因だけ
    }
  }
  const causes: FailureCause[] = [];
  for (const c of FAILURE_CAUSES) {
    const m = goalsByCause.get(c.key);
    if (!m) continue;
    const count = [...m.values()].reduce((a, b) => a + b, 0);
    const goals = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => g);
    causes.push({ key: c.key, label: c.label, count, goals });
  }
  causes.sort((a, b) => b.count - a.count);
  return {
    days,
    since: new Date(sinceMs).toISOString(),
    total,
    causes,
    goalsWithFailures: allGoals.size,
  };
}

export interface RouteRow {
  route: string;
  count: number;
  /** outcome 行が記録されている数 */
  recorded: number;
  /** outcome.result の内訳（baseline=clean 完了 / escalated / none=停止） */
  clean: number;
  escalated: number;
  paused: number;
  missing: number;
}

export interface RouteSummary {
  days: number;
  since: string;
  total: number;
  rows: RouteRow[];
}

/** entry gate（decide 行）の route 別に、その後の outcome を並べる。
 * outcome が無いものは missing として数える（推測はしない） */
export function summarizeRoutes(decisions: Ev[], opts: { days?: number; now?: number } = {}): RouteSummary {
  const days = opts.days ?? DEFAULT_DAYS;
  const now = opts.now ?? Date.now();
  const sinceMs = now - days * 24 * 60 * 60 * 1000;
  const outcomes = new Map<string, string>();
  for (const d of decisions) {
    if (kindOf(d) !== "outcome") continue;
    const id = str(d.decision_id);
    if (id) outcomes.set(id, str(d.result) ?? "unknown");
  }
  const rows = new Map<string, RouteRow>();
  let total = 0;
  for (const d of decisions) {
    if (kindOf(d) !== "decide" || !within(d, sinceMs)) continue;
    const route = str(d.result) ?? "unknown";
    const row = rows.get(route) ?? { route, count: 0, recorded: 0, clean: 0, escalated: 0, paused: 0, missing: 0 };
    row.count++;
    total++;
    const id = str(d.id);
    const outcome = id ? outcomes.get(id) : undefined;
    if (!outcome) {
      row.missing++;
    } else {
      row.recorded++;
      if (outcome === "escalated") row.escalated++;
      else if (outcome === "none" || outcome === "paused") row.paused++;
      else row.clean++;
    }
    rows.set(route, row);
  }
  const list = [...rows.values()].sort((a, b) => b.count - a.count);
  return { days, since: new Date(sinceMs).toISOString(), total, rows: list };
}

export function formatFailures(s: FailureSummary): string {
  if (s.total === 0) return `失敗の記録なし（直近 ${s.days} 日）`;
  const lines = [`失敗の目録: 直近 ${s.days} 日で ${s.total} 件 / 関与した goal ${s.goalsWithFailures} 件`];
  for (const c of s.causes) {
    const goals = c.goals.length ? `（${c.goals.join(", ")}）` : "";
    lines.push(`  ${String(c.count).padStart(3)}  ${c.label}${goals}`);
  }
  lines.push("次: 一番多い原因を 1 つ選び、ハーネス（ゲート・プロンプト・ツール）を 1 箇所だけ直す");
  return lines.join("\n");
}

export function formatRoutes(s: RouteSummary): string {
  if (s.total === 0) return `entry gate の記録なし（直近 ${s.days} 日）`;
  const lines = [`entry gate: 直近 ${s.days} 日で ${s.total} 件`];
  for (const r of s.rows) {
    lines.push(
      `  ${String(r.count).padStart(3)}  ${r.route.padEnd(8)} clean ${r.clean} / 昇格 ${r.escalated} / 停止 ${r.paused} / 未記録 ${r.missing}`,
    );
  }
  lines.push("見方: 未記録が多い route は「判定したが goal にならなかった」可能性がある（推測はしない）");
  return lines.join("\n");
}
