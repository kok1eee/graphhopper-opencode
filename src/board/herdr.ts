/**
 * herdr への操作（ワークスペースの一覧・focus・作成）。CLI をそのまま呼ぶ。
 * 実行関数は注入できるようにして、テストでは herdr を起動しない。
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

export interface HerdrWorkspace {
  id: string;
  cwd: string | null;
  label: string | null;
}

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type Runner = (argv: string[]) => RunResult;

const ID_KEYS = ["workspace_id", "id"];
const LABEL_KEYS = ["label", "name", "title"];

function pick(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v !== "") return v;
  }
  return null;
}

/** 木を歩いて、predicate を通った最初の object を集める（応答の入れ子が変わっても拾えるように） */
function walkObjects(root: unknown, pred: (o: Record<string, unknown>) => boolean): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || !v) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (pred(o)) {
      out.push(o);
      return;
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(root, 0);
  return out;
}

/** `herdr workspace list` の JSON からワークスペースの id と名前を取り出す。
 * cwd は応答に入らない（pane list から足す） */
export function parseWorkspaceList(text: string): HerdrWorkspace[] {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return [];
  }
  const out: HerdrWorkspace[] = [];
  const seen = new Set<string>();
  for (const o of walkObjects(root, (x) => typeof x["workspace_id"] === "string")) {
    const id = pick(o, ID_KEYS);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, cwd: null, label: pick(o, LABEL_KEYS) });
  }
  return out;
}

/** `herdr pane list` の JSON から、ワークスペースごとの作業フォルダを取り出す。
 * そのワークスペースの根のペイン（<ws>:p1）を優先し、無ければ id 順で先頭のペインを使う */
export function parsePaneCwds(text: string): Map<string, string> {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return new Map();
  }
  const best = new Map<string, { pane: string; cwd: string }>();
  for (const o of walkObjects(
    root,
    (x) => typeof x["workspace_id"] === "string" && typeof x["cwd"] === "string" && typeof x["pane_id"] === "string",
  )) {
    const ws = o["workspace_id"] as string;
    const pane = o["pane_id"] as string;
    const cwd = o["cwd"] as string;
    const cur = best.get(ws);
    if (!cur || rankPane(pane, ws) < rankPane(cur.pane, ws)) best.set(ws, { pane, cwd });
  }
  const out = new Map<string, string>();
  for (const [ws, v] of best) out.set(ws, v.cwd);
  return out;
}

/** 根のペイン（<ws>:p1）が一番近い。番号が小さいほど近い */
function rankPane(paneId: string, wsId: string): number {
  const m = /:p(\d+)$/.exec(paneId);
  if (!m) return 1e6;
  return paneId.startsWith(`${wsId}:`) ? Number(m[1]) : 1000 + Number(m[1]);
}

/** workspace list と pane list を突き合わせて、cwd 付きのワークスペース一覧にする */
export function mergeWorkspaces(list: HerdrWorkspace[], cwds: Map<string, string>): HerdrWorkspace[] {
  return list.map((w) => ({ ...w, cwd: cwds.get(w.id) ?? w.cwd }));
}

function norm(p: string): string {
  const r = resolve(p);
  try {
    return realpathSync(r);
  } catch {
    return r;
  }
}

/** repoPath と同じワークスペースを優先。無ければ「その下」「その上」の順に近いものを選ぶ
 * （amu-repos のような親フォルダで開いたワークスペースも拾う） */
export function findWorkspace(list: HerdrWorkspace[], repoPath: string): HerdrWorkspace | null {
  const repo = norm(repoPath);
  const ranked: { ws: HerdrWorkspace; rank: number; distance: number }[] = [];
  for (const ws of list) {
    if (!ws.cwd) continue;
    const cwd = norm(ws.cwd);
    if (cwd === repo) ranked.push({ ws, rank: 0, distance: 0 });
    else if (cwd.startsWith(`${repo}/`)) ranked.push({ ws, rank: 1, distance: cwd.length - repo.length });
    else if (repo.startsWith(`${cwd}/`)) ranked.push({ ws, rank: 2, distance: repo.length - cwd.length });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.distance - b.distance);
  return ranked[0]?.ws ?? null;
}

export interface MoveResult {
  action: "focused" | "created" | "failed";
  id?: string;
  message: string;
}

/** 既存のワークスペースへ移る。無ければ作って移る（opencode は起動しない） */
export function moveToRepo(
  repoPath: string,
  repoName: string,
  run: Runner,
): MoveResult {
  const listed = run(["workspace", "list"]);
  // workspace list には cwd が入らないので、ペインの作業フォルダから補う
  const panes = listed.status === 0 ? run(["pane", "list"]) : { status: 1, stdout: "", stderr: "" };
  if (listed.status === 0) {
    const cwds = panes.status === 0 ? parsePaneCwds(panes.stdout) : new Map<string, string>();
    const hit = findWorkspace(mergeWorkspaces(parseWorkspaceList(listed.stdout), cwds), repoPath);
    if (hit) {
      const focused = run(["workspace", "focus", hit.id]);
      if (focused.status === 0) return { action: "focused", id: hit.id, message: `${hit.label ?? repoName} に移りました` };
      return { action: "failed", message: `移れませんでした: ${firstLine(focused.stderr)}` };
    }
  }
  const created = run(["workspace", "create", "--cwd", repoPath, "--label", repoName, "--focus"]);
  if (created.status !== 0) {
    const listNote = listed.status === 0 ? "" : `（一覧も取れない: ${firstLine(listed.stderr)}）`;
    return { action: "failed", message: `作れませんでした${listNote}: ${firstLine(created.stderr)}` };
  }
  const id = parseCreatedId(created.stdout) ?? undefined;
  return { action: "created", ...(id ? { id } : {}), message: `${repoName} を開いて移りました` };
}

/** `workspace create` の応答から id を拾う（形が変わっても木を歩いて workspace_id を探す） */
export function parseCreatedId(text: string): string | null {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  const direct = pick((root as { result?: { workspace?: Record<string, unknown> } })?.result?.workspace ?? {}, ID_KEYS);
  if (direct) return direct;
  let found: string | null = null;
  const walk = (v: unknown, depth: number): void => {
    if (found || depth > 8 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const id = pick(o, ID_KEYS);
    if (id) {
      found = id;
      return;
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(root, 0);
  return found;
}

function firstLine(s: string): string {
  return (s.split("\n").find((l) => l.trim()) ?? "").trim() || "理由不明";
}
