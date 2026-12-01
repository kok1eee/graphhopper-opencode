/**
 * graphhopper board — 各リポジトリの .graphhopper/ を読んで、goal の一覧に組み立てる。
 * 読み取り専用。壊れた記録は「読めない」として返し、呼び出し側（TUI）を止めない。
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

export type GoalStatus = "active" | "paused" | "done";

export interface VerifyAngle {
  lens: string;
  level: "clean" | "drift" | "unknown";
  summary: string;
  /** drift の本文（指摘の中身）。clean は持たない */
  body?: string | null;
  /** この観点を判定したモデル（記録にあるときだけ） */
  model?: string | null;
}

export interface VerifySummary {
  at: string | null;
  angles: VerifyAngle[];
  missing: { lens: string; reason: string }[];
  /** 判定が今の差分のものか。false=前の差分に対する判定。null=比べられない */
  currentDiff: boolean | null;
}

export interface BoardGoal {
  repo: string;
  repoName: string;
  id: string;
  title: string;
  status: GoalStatus;
  /** state.json がこの goal を指しているときだけ入る */
  phase: string | null;
  createdAt: string | null;
  doneAt: string | null;
  /** history の最後のイベント（この goal のもの） */
  lastEventAt: string | null;
  lastEventType: string | null;
  /** 自動継続が止まった理由（guard_pause / loop_stopped / eval_gave_up / goal_pause） */
  stop: { reason: string; at: string } | null;
  verify: VerifySummary | null;
  /** ワークフローの位置と、どのモデルが担当したか（記録から組み立てる） */
  flow: Flow;
  /** goals.json などが読めなかったときの説明 */
  error: string | null;
}

/** 詳細に出す「ワークフローのどのあたり」と「エージェント選択」 */
export interface Flow {
  /** 今の段階（state.json がこの goal を指していればその phase、無ければ最後の遷移の to） */
  current: string | null;
  /** phase イベント（新しい順・最大 5） */
  transitions: { from: string; to: string; at: string }[];
  /** コーダーのモデル（フェーズごとに最後の 1 件） */
  coder: { phase: string; model: string }[];
  /** 観点ごとの検証モデル */
  verifier: { lens: string; level: string; model: string | null }[];
  verifyRounds: number;
  driftRounds: number;
  attempts: number;
  evalFails: number;
  route: { route: string; diffLines: number } | null;
  consulted: number;
}

export interface Board {
  repos: { path: string; error: string | null }[];
  goals: BoardGoal[];
  errors: string[];
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".jj",
  ".venv",
  "venv",
  "dist",
  "build",
  "target",
  ".next",
  ".cache",
  "vendor",
]);

export interface ScanRoot {
  dir: string;
  depth: number;
}

/** 探す先。GH_BOARD_ROOTS は `dir` か `dir=深さ` を `:` 区切りで並べる（上書き） */
export function roots(env = process.env["GH_BOARD_ROOTS"]): ScanRoot[] {
  if (env) {
    return env
      .split(":")
      .filter(Boolean)
      .map((item) => {
        const m = /^(.*)=(\d+)$/.exec(item);
        return m ? { dir: m[1]!, depth: Number(m[2]) } : { dir: item, depth: 3 };
      });
  }
  const home = homedir();
  return [
    { dir: join(home, "Documents"), depth: 3 },
    { dir: join(home, "dotfiles"), depth: 2 },
  ];
}

/** `.graphhopper/` を持つリポジトリを探す。見つけた下も潜る（複数リポジトリの親自身が持つことがある）。
 * 同じパスは 1 回だけ数える。根は文字列（既定の深さ）か、根ごとの深さ付きで渡す */
export function findRepos(roots: (string | ScanRoot)[], maxDepth = 3): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (dir: string, depth: number, limit: number): void => {
    if (depth > limit) return;
    let real: string;
    try {
      real = resolve(dir);
    } catch {
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);
    let st;
    try {
      st = statSync(real);
    } catch {
      return;
    }
    if (!st.isDirectory()) return;
    if (existsSync(join(real, ".graphhopper"))) out.push(real);
    let names: string[];
    try {
      names = readdirSync(real);
    } catch {
      return;
    }
    for (const n of names) {
      if (n.startsWith(".")) continue;
      if (SKIP_DIRS.has(n)) continue;
      walk(join(real, n), depth + 1, limit);
    }
  };
  for (const r of roots) {
    if (typeof r === "string") walk(r, 0, maxDepth);
    else walk(r.dir, 0, r.depth);
  }
  return out.sort();
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function asArray(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  const goals = (v as { goals?: unknown } | null)?.goals;
  return Array.isArray(goals) ? goals : [];
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function statusOf(g: unknown): GoalStatus {
  const s = str((g as { status?: unknown }).status);
  return s === "active" || s === "paused" || s === "done" ? s : "paused";
}

interface RawEvent {
  ts?: unknown;
  type?: unknown;
  goal?: unknown;
  reason?: unknown;
  from?: unknown;
  to?: unknown;
  phase?: unknown;
  level?: unknown;
  ok?: unknown;
  route?: unknown;
  diff_lines?: unknown;
}

function readHistory(path: string): RawEvent[] {
  if (!existsSync(path)) return [];
  const out: RawEvent[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const v = JSON.parse(t) as unknown;
      if (v && typeof v === "object") out.push(v as RawEvent);
    } catch {
      // 途中で切れた行は無視する
    }
  }
  return out;
}

const STOP_TYPES = new Set(["guard_pause", "loop_stopped", "eval_gave_up", "goal_pause"]);

/** 同じ停止とみなす間隔（goal_pause と guard_pause は同時に書かれる） */
const STOP_WINDOW_MS = 5000;

/** 一番新しい停止を返す。同じ停止の中に理由付きのイベント（guard_pause 等）があればその理由、
 * 無ければイベント種別（goal_pause / loop_stopped）を理由にする */
function findStop(events: RawEvent[]): { reason: string; at: string } | null {
  let newest: { type: string; at: string; t: number } | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    const type = str(e.type);
    const at = str(e.ts);
    if (!type || !STOP_TYPES.has(type) || !at) continue;
    const t = Date.parse(at);
    if (!newest) newest = { type, at, t };
    else if (Number.isNaN(t) || Number.isNaN(newest.t) || newest.t - t > STOP_WINDOW_MS) break;
    const reason = str(e.reason);
    if (reason) return { reason, at };
  }
  return newest ? { reason: newest.type, at: newest.at } : null;
}

/** 判定の json フェンス（先頭）を取り除いて本文だけにする。画面では level/summary を別に出すため */
export function stripVerdictBlock(text: string): string {
  return text.replace(/^\s*```json\s*\n[\s\S]*?```\s*/, "").trim();
}

/** tmp/verify-<goal>.json を読む。無ければ null。results は観点ごとの判定、
 * missing は計画にあって結果が無い観点（未実行か判定不能）。
 * currentDiffHash（今の差分の指紋）を渡すと、判定が今の差分のものかを比べる */
export function readVerify(root: string, goalId: string, currentDiffHash?: string | null): VerifySummary | null {
  const path = join(root, ".graphhopper", "tmp", `verify-${goalId}.json`);
  if (!existsSync(path)) return null;
  try {
    const v = readJson(path) as {
      diff_hash?: unknown;
      plan?: { entries?: { id?: unknown }[] };
      results?: {
        lens?: unknown;
        level?: unknown;
        summary?: unknown;
        body?: unknown;
        model?: unknown;
      }[];
    };
    const angles: VerifyAngle[] = [];
    for (const r of v.results ?? []) {
      const lens = str(r.lens);
      const level = str(r.level);
      if (!lens || !level) continue;
      angles.push({
        lens,
        level: level === "clean" || level === "drift" ? level : "unknown",
        summary: str(r.summary) ?? "",
        body: str(r.body) ? stripVerdictBlock(str(r.body)!) : null,
        model: str(r.model),
      });
    }
    // 計画（plan.entries）にあって結果が無い観点（まだ走っていない・判定できなかった）
    const missing = (v.plan?.entries ?? [])
      .map((e) => str(e.id))
      .filter((id): id is string => id !== null && !angles.some((a) => a.lens === id))
      .map((lens) => ({ lens, reason: "この diff では判定が無い（未実行か判定不能）" }));
    let at: string | null = null;
    try {
      at = new Date(statSync(path).mtimeMs).toISOString();
    } catch {
      at = null;
    }
    // 判定した差分と今の差分が違えば「前の差分の判定」。比べられなければ null
    const judged = str(v.diff_hash);
    const currentDiff = judged && currentDiffHash ? judged === currentDiffHash : null;
    return { at, angles, missing, currentDiff };
  } catch {
    return null;
  }
}

/** 1 リポジトリ分の goal を集める */
export function readRepo(repoPath: string): { goals: BoardGoal[]; errors: string[] } {
  const repo = resolve(repoPath);
  const repoName = basename(repo);
  const dir = join(repo, ".graphhopper");
  const errors: string[] = [];
  const goalsFile = join(dir, "goals.json");
  let rawGoals: unknown[] = [];
  try {
    rawGoals = asArray(readJson(goalsFile));
  } catch (e) {
    // 読めない（壊れている）ものだけ知らせる。ファイルが無いのは「まだ goal が無い」で正常
    if (existsSync(goalsFile)) errors.push(`${repoName}: goals.json が読めない（${(e as Error).message}）`);
    return { goals: [], errors };
  }
  if (rawGoals.length === 0) {
    const raw = readJson(goalsFile);
    if (!Array.isArray(raw) && !Array.isArray((raw as { goals?: unknown } | null)?.goals)) {
      errors.push(`${repoName}: goals.json の形が想定と違う`);
    }
  }
  let state: { goal_id?: unknown; phase?: unknown; stash_diff_hash?: unknown } = {};
  try {
    state = readJson(join(dir, "state.json")) as typeof state;
  } catch {
    // state.json は無いこともある（goal が全部終わった後など）
  }
  const activeId = str(state.goal_id);
  // 今の差分の指紋（最後に退避した diff）。検証結果が今の差分のものか比べるのに使う
  const currentDiffHash = str(state.stash_diff_hash);
  const events = readHistory(join(dir, "history.jsonl"));
  const out: BoardGoal[] = [];
  for (const g of rawGoals) {
    const id = str((g as { id?: unknown }).id);
    if (!id) continue;
    const status = statusOf(g);
    const goalEvents = events.filter((e) => str(e.goal) === id);
    const last = goalEvents[goalEvents.length - 1];
    const verify = readVerify(repo, id, currentDiffHash);
    if (!verify && existsSync(join(dir, "tmp", `verify-${id}.json`))) {
      errors.push(`${repoName}: ${id} の検証結果が読めない`);
    }
    out.push({
      repo,
      repoName,
      id,
      title: str((g as { title?: unknown }).title) ?? "(無題)",
      status,
      phase: activeId === id ? str(state.phase) : null,
      createdAt: str((g as { created_at?: unknown }).created_at),
      doneAt: str((g as { done_at?: unknown }).done_at),
      lastEventAt: last ? str(last.ts) : null,
      lastEventType: last ? str(last.type) : null,
      // 止まった理由は止まっている goal にだけ付ける（再開済みの goal に古い理由を出さない）
      stop: status === "paused" ? findStop(goalEvents) : null,
      verify,
      flow: readFlow(goalEvents, verify, activeId === id ? str(state.phase) : null),
      error: null,
    });
  }
  return { goals: out, errors };
}

/** 記録から「ワークフローのどのあたり」と「どのモデルが担当したか」を組み立てる。
 * 記録に無い項目は null / 0 で返す（古い goal や壊れた記録でも落とさない） */
export function readFlow(
  events: RawEvent[],
  verify: VerifySummary | null,
  currentPhase: string | null,
): Flow {
  const transitions: Flow["transitions"] = [];
  const coder = new Map<string, string>();
  let verifyRounds = 0;
  let driftRounds = 0;
  let attempts = 0;
  let evalFails = 0;
  let consulted = 0;
  let route: Flow["route"] = null;
  for (const e of events) {
    const type = str(e.type);
    if (type === "phase") {
      const from = str(e.from);
      const to = str(e.to);
      const at = str(e.ts);
      if (from && to && at) transitions.unshift({ from, to, at });
    } else if (type === "cascade_switch") {
      const to = str(e.to);
      const phase = str(e.phase);
      if (to && phase) coder.set(phase, to);
    } else if (type === "verifier_verdict") {
      verifyRounds++;
      if (str(e.level) === "drift") driftRounds++;
    } else if (type === "attempt") {
      attempts++;
      if (e.ok === false) evalFails++;
    } else if (type === "router_check") {
      const r = str(e.route);
      if (r) route = { route: r, diffLines: typeof e.diff_lines === "number" ? e.diff_lines : 0 };
    } else if (type === "invoke") {
      consulted++;
    }
  }
  return {
    current: currentPhase ?? transitions[0]?.to ?? null,
    transitions: transitions.slice(0, 5),
    coder: [...coder].map(([phase, model]) => ({ phase, model })),
    verifier: (verify?.angles ?? []).map((a) => ({ lens: a.lens, level: a.level, model: a.model ?? null })),
    verifyRounds,
    driftRounds,
    attempts,
    evalFails,
    route,
    consulted,
  };
}

/** 詳細に出す 1 goal 分の history（時系列・そのまま） */
export function readGoalEvents(root: string, goalId: string): Record<string, unknown>[] {
  return readHistory(join(root, ".graphhopper", "history.jsonl"))
    .filter((e) => str(e.goal) === goalId)
    .map((e) => e as Record<string, unknown>);
}

/** 決定記録の本文。無ければ null */
export function readDesign(root: string, goalId: string): string | null {
  const p = join(root, ".graphhopper", "plans", `${goalId}.md`);
  try {
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
}

export function readBoard(repoPaths: string[]): Board {
  const goals: BoardGoal[] = [];
  const errors: string[] = [];
  const repos: { path: string; error: string | null }[] = [];
  for (const p of repoPaths) {
    const r = readRepo(p);
    repos.push({ path: p, error: r.errors[0] ?? null });
    errors.push(...r.errors);
    goals.push(...r.goals);
  }
  return { repos, goals, errors };
}

const STATUS_ORDER: Record<GoalStatus, number> = { active: 0, paused: 1, done: 2 };

function timeOf(g: BoardGoal): number {
  const t = g.lastEventAt ?? g.doneAt ?? g.createdAt;
  const n = t ? Date.parse(t) : NaN;
  return Number.isNaN(n) ? 0 : n;
}

/** 並び: 進行中 → 止まっている → 完了。各中は最後に動いた順（新しい方が上） */
export function sortGoals(goals: BoardGoal[]): BoardGoal[] {
  return [...goals].sort((a, b) => {
    const s = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (s !== 0) return s;
    return timeOf(b) - timeOf(a);
  });
}

/** done を隠す（既定）。--all のときはそのまま */
export function visibleGoals(goals: BoardGoal[], showDone: boolean): BoardGoal[] {
  return sortGoals(showDone ? goals : goals.filter((g) => g.status !== "done"));
}

/** paused のまま 3 日以上動いていない goal は「古い」 */
export const STALE_MS = 3 * 24 * 60 * 60 * 1000;

export function isStale(g: BoardGoal, now: number): boolean {
  if (g.status !== "paused") return false;
  const t = timeOf(g);
  // 日時が全く無い paused は「いつ止まったか分からない」ので古い扱いにする
  if (t === 0) return true;
  return now - t >= STALE_MS;
}
