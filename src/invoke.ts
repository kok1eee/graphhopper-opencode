/**
 * graphhopper_invoke の実体（design g-mu5d6avj）。
 * `opencode run --model --agent` をargv配列でspawnし、結果を文字列で返す。
 * (v2 run に --dir は無い。対象dirはspawn cwdで運ぶ)
 * throwしない（エラーは文字列返却。呼び出し側は本文の error: 行で判定する）。
 */
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { execSync } from "node:child_process";
import { resolve } from "node:path";
import { GRAPHHOPPER_AGENTS } from "./agents";
import { checkModelAllowed } from "./model-policy";
import { getActive, readConfig, type GraphhopperConfig } from "./state";

export const PROMPT_MAX_CHARS = 12000;
export const STDOUT_MAX_CHARS = 30000;

/** 子 1 回分の使用量（opencode run --format json の step_finish から合算） */
export interface RunUsage {
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
  cache_write: number;
  cost: number;
}

export function addUsage(a?: RunUsage, b?: RunUsage): RunUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cache_read: a.cache_read + b.cache_read,
    cache_write: a.cache_write + b.cache_write,
    cost: a.cost + b.cost,
  };
}

/** opencode run --format json の stdout を「回答本文＋使用量」に直す。
 * JSON として読めない出力（fake binary・将来の形式変更）は生テキストとして返す（後方互換） */
export function parseRunStream(raw: string): { text: string; usage?: RunUsage; recognized: boolean } {
  const texts: string[] = [];
  let usage: RunUsage | undefined;
  let recognized = false;
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    let ev: unknown;
    try {
      ev = JSON.parse(t);
    } catch {
      continue;
    }
    const e = ev as {
      type?: unknown;
      part?: { type?: unknown; text?: unknown; tokens?: Record<string, unknown>; cost?: unknown };
    };
    if (typeof e.type !== "string") continue;
    if (e.type === "text" && e.part?.type === "text" && typeof e.part.text === "string") {
      recognized = true;
      texts.push(e.part.text);
      continue;
    }
    if (e.type === "step_finish") {
      recognized = true;
      const tk = e.part?.tokens as
        | { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } }
        | undefined;
      if (tk) {
        usage = addUsage(usage, {
          input: Number(tk.input ?? 0),
          output: Number(tk.output ?? 0),
          reasoning: Number(tk.reasoning ?? 0),
          cache_read: Number(tk.cache?.read ?? 0),
          cache_write: Number(tk.cache?.write ?? 0),
          cost: Number(e.part?.cost ?? 0),
        });
      }
      continue;
    }
    /* step_start / tool 系は「JSON 形式で動いている」証拠として扱う */
    if (e.type.startsWith("step_") || e.type.startsWith("tool")) recognized = true;
  }
  if (!recognized) return { text: raw, recognized: false };
  return { text: texts.join("\n"), usage, recognized: true };
}
import { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, MIN_TIMEOUT_MS } from "./invoke-limits";
export { ANGLE_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, MIN_TIMEOUT_MS } from "./invoke-limits";
/** 判断ノードのうち effort を上げる agent（advisor / oracle）の既定 timeout。
 * xhigh は既定 effort の約 2 倍の時間を使う（design g-mwjsd3om 判断2） */
export const JUDGEMENT_AGENT_TIMEOUT_MS = 240000;

/** 監査の既定 timeout。playbook を最後まで読んで数ファイルを見るので長く取る
 * （実測: 1 ファイルの監査でも 10 分を超えた。回収は SALVAGE_TIMEOUT_MS が別に足される） */
export const AUDITOR_TIMEOUT_MS = 600000;

/** invoke の既定 timeout。判断ノードと監査は長く取る */
export function defaultTimeoutMs(agent: string): number {
  if (agent === "graphhopper-advisor" || agent === "graphhopper-oracle") return JUDGEMENT_AGENT_TIMEOUT_MS;
  if (agent === "graphhopper-simplify") return SIMPLIFY_TIMEOUT_MS;
  if (agent === "graphhopper-auditor") return AUDITOR_TIMEOUT_MS;
  return DEFAULT_TIMEOUT_MS;
}

/** 最初の出力を待つ上限。判断ノードと監査は倍にする（xhigh で最初の応答が遅い） */
export function defaultFirstOutputMs(agent: string): number {
  return agent === "graphhopper-advisor" ||
    agent === "graphhopper-oracle" ||
    agent === "graphhopper-auditor"
    ? FIRST_OUTPUT_JUDGEMENT_MS
    : FIRST_OUTPUT_MS;
}

/** 子セッションの ID を先に決める（時間切れのあと同じセッションに続きを頼むため） */
export function newSessionID(): string {
  return `ses_${randomBytes(12).toString("hex")}`;
}
export const KILL_GRACE_MS = 5000;
/** 子が最初の出力を返すまでの上限。超えたら打ち切って 1 回だけやり直す。
 * 実測（gh-invoke 309 回）: 45 秒超は 2 回・60 秒超は 0 回。時間切れになった回は
 * 最初の応答が 55 秒で、以降も毎回 24〜62 秒待たされた。 */
export const FIRST_OUTPUT_MS = 45000;
/** 判断ノード（advisor / oracle）は xhigh で最初の応答が遅いので倍取る */
export const FIRST_OUTPUT_JUDGEMENT_MS = 90000;
/** 時間切れのあと、同じセッションに続きを頼んで答えを回収する持ち時間（本体の外に足す） */
export const SALVAGE_TIMEOUT_MS = 90000;
/** simplify の既定 timeout。成功した 10 回の最長が 273 秒で、120 秒では足りない */
export const SIMPLIFY_TIMEOUT_MS = 300000;
/** 時間切れのあと、同じセッションへ送る回収の依頼文 */
export const SALVAGE_PROMPT = [
  "持ち時間が切れた。これ以上ツールを呼ばず、ここまでに読んだ内容だけで依頼への答えを今すぐ書け。",
  "確かめられなかった点は「未確認」と明記する。",
].join("\n");
/** fan-out thundering herd回避用の起動ずらし上限。並列既定は維持しopt-inで使う */
export const MAX_DELAY_MS = 60000;
/** 子プロセス生存中のheartbeat間隔（無出力の長時間実行を「固まり」と誤認しないための通知間隔） */
export const HEARTBEAT_MS = 30000;
export const DEPTH_ENV = "GH_INVOKE_DEPTH";
export const MAX_DEPTH = 1;

/* v2 バイナリ解決 (R-M4 → mise 一本化)。
 * 供給元は mise 管理の `opencode` (PATH) ただ一つ。PATH がまだ v1 を指していると
 * 誤ランタイムで静かに走るため、`--version` の major を検査し v2 以外は null (fail loud)。 */

export interface InvokeArgs {
  agent: string;
  model?: string;
  prompt: string;
  root: string;
  timeoutMs?: number;
  /** 起動前の待機ms（並列fan-outの429 herd回避用。0既定・上限あり） */
  delayMs?: number;
}

export type SpawnFn = (
  cmd: string,
  args: string[],
  opts: SpawnOptions & { env?: NodeJS.ProcessEnv },
) => ChildProcess;

function defaultSpawn(
  cmd: string,
  args: string[],
  opts: SpawnOptions & { env?: NodeJS.ProcessEnv },
): ChildProcess {
  return spawn(cmd, args, opts);
}

/** PATH 上の `opencode` が v2 か（v1 誤爆防止）。 */
function isV2Binary(bin: string): boolean {
  try {
    const out = execSync(`${JSON.stringify(bin)} --version`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const major = /v?(\d+)\./.exec(out.trim());
    return major !== null && Number(major[1]) >= 2;
  } catch {
    return false;
  }
}

let cachedV2Binary: string | null | undefined;

/** v2 binary解決: GH_OPENCODE_BIN (検査なし・明示指定優先) > PATH の v2 `opencode`。
 * どちらも無ければ null (fail loud)。 */
export function resolveBinary(): string | null {
  const envBin = process.env["GH_OPENCODE_BIN"];
  if (envBin) return envBin;
  if (cachedV2Binary !== undefined) return cachedV2Binary;
  cachedV2Binary = (() => {
    try {
      const bin = execSync("command -v opencode", {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return bin && isV2Binary(bin) ? bin : null;
    } catch {
      return null;
    }
  })();
  return cachedV2Binary;
}

function validModel(m: string): boolean {
  return m.includes("/") && !/\s/.test(m) && m.length < 200;
}

// モデル許可判定は src/model-policy.ts に置く（src/agents.ts からも使うため循環を避ける）。
// 既存の import 経路（`./invoke`）を壊さないよう再エクスポートする。
export { checkModelAllowed } from "./model-policy";
export type { ModelCheck, ModelPolicy } from "./model-policy";

/** argv組立（純関数・shell非経由）。`--` でmessage境界を明示する。
 * v2 の `run` に `--dir` は無い (R-M4 実測) ため付けない。対象 dir は spawn 側の
 * `cwd` (RunChildOpts.cwd = root) で運ぶ。v2 run は cwd を project として解決する。
 *
 * `--standalone` は必須（2026-10-30 実測）。既定の v2 run は background service
 * （共有サーバ）に生成を委譲するため、timeout で CLI のプロセスグループを kill しても
 * **サーバ側で生成が続き課金だけが残る**（300秒killの63秒後に子セッションが完走した）。
 * private server を子プロセス内に立てれば group kill で生成も止まる。 */
export function buildArgs(a: {
  agent: string;
  model?: string;
  dir: string;
  title: string;
  prompt: string;
  /** 先に決めた子セッション ID。無ければ新規作成される（--session は無い ID を作る） */
  sessionID?: string;
}): string[] {
  void a.dir;
  const args = ["run", "--standalone", "--format", "json"];
  if (a.model) args.push("--model", a.model);
  if (a.sessionID) args.push("--session", a.sessionID);
  args.push("--agent", a.agent, "--title", a.title, "--", a.prompt);
  return args;
}

/** モデル解決: 引数 → 昇格時の表 → config既定 → 未指定（子の既定。継承とは呼ばない）。
 * 昇格時の表（cascade.agents.quality）は、進行中の goal があり、apply=always か
 * goal が昇格済みのときだけ使う（hooks の task() 経路と同じ条件）。 */
export function resolveModel(root: string, agent: string, model?: string): string | undefined {
  if (model) return model;
  const cfg = readConfig(root);
  const quality = cfg.cascade.enabled ? cfg.cascade.agents.quality[agent] : undefined;
  const active = quality ? getActive(root) : null;
  if (quality && active) {
    const level = active.state.cascade?.level ?? null;
    if (cfg.cascade.agents.apply === "always" || level === "escalated") return quality;
  }
  return cfg.agents[agent];
}

/** 無応答で打ち切ったあとのやり直し・回収に使う代替モデル。替えられなければ現在のモデル。
 * モデルを明示指定した呼び出しと、model_allow / model_deny で拒否される候補は替えない。 */
export function alternativeModel(input: {
  cfg: GraphhopperConfig;
  agent: string;
  current?: string;
  explicit: boolean;
}): string | undefined {
  if (input.explicit || !input.cfg.cascade.enabled) return input.current;
  const cand = input.cfg.cascade.agents.quality[input.agent] ?? input.cfg.cascade.escalate;
  if (!cand || cand === input.current) return input.current;
  const allowed = checkModelAllowed(cand, { allow: input.cfg.model_allow, deny: input.cfg.model_deny });
  return allowed.ok ? cand : input.current;
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n... (truncated)` : s;
}

export interface InvokeResult {
  output: string;
  timedOut: boolean;
  /** 起動から終了までの実測ミリ秒（timeout の報告と較正に使う） */
  elapsedMs: number;
  fallbackWarning: boolean;
  /** clientキャンセルでkillしたか（並列fan-outの取り消し漏れ防止） */
  cancelled: boolean;
  /** 最初の出力が来ないまま打ち切ったか */
  idleTimedOut?: boolean;
  /** 子が答えを返せなかったか（kill された・非0終了）。本文の文字列ではなくこれで判定する */
  failed?: boolean;
  /** 無応答で打ち切ったあと、別モデルで 1 回やり直したか */
  restarted?: boolean;
  /** 時間切れのあと、同じセッションから答えを回収できたか */
  salvaged?: boolean;
  /** 子の使用量（--format json の step_finish 合算。取れなければ undefined） */
  usage?: RunUsage;
}

export interface RunChildOpts {
  timeoutMs: number;
  cwd: string;
  childEnv: NodeJS.ProcessEnv;
  /** 中断伝播: abortでgroup killしcancelledで返す（tool 呼び出しの中断 signal） */
  signal?: AbortSignal;
  /** heartbeat間隔ms（onTick呼び出し。0以下で無効） */
  heartbeatMs?: number;
  onTick?: (elapsedMs: number) => void;
  /** 最初の出力を待つ上限ms（0以下で無効）。超えたら idleTimedOut で kill する */
  firstOutputMs?: number;
  /** SIGTERM後のSIGKILLまでの猶予ms（既定KILL_GRACE_MS。テスト用に短縮可） */
  killGraceMs?: number;
}

/** 子プロセス実行（seam付き・group kill対応・中断/heartbeat付き）。 */
export function runChild(
  binary: string,
  args: string[],
  opts: RunChildOpts,
  spawnFn: SpawnFn = defaultSpawn,
): Promise<InvokeResult> {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    const child = spawnFn(binary, args, {
      cwd: opts.cwd,
      env: opts.childEnv,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let done = false;
    /* timer が発火したか。SIGTERM で子が先に exit しても、timeout を「非0終了」と
     * 取り違えないよう finish 側でこのフラグを優先する。abort も同じ理由でフラグにする
     * （abort → SIGTERM → 子が exit 143 を返す経路があり、引数渡しでは取りこぼす） */
    let timedOut = false;
    let cancelled = false;
    let idleTimedOut = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (idleTimer) clearTimeout(idleTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (beat) clearInterval(beat);
      opts.signal?.removeEventListener("abort", onAbort);
      const elapsedMs = Date.now() - started;
      const elapsedS = (elapsedMs / 1000).toFixed(1);
      const fallbackWarning = /Falling back to default agent/.test(stderr);
      /* --format json のイベント列から本文だけを取り出す（JSON が混ざらないように） */
      const parsed = parseRunStream(stdout);
      let output = truncate(parsed.text, STDOUT_MAX_CHARS);
      const errTail = stderr.split("\n").slice(-20).join("\n").trim();
      if (cancelled) {
        output += `\nerror: invoke cancelled by client (killed after ${elapsedS}s)`;
      } else if (idleTimedOut) {
        output += `\nerror: invoke gave no output for ${((opts.firstOutputMs ?? 0) / 1000).toFixed(0)}s (killed; no first output)`;
      } else if (timedOut) {
        output += `\nerror: invoke timeout after ${elapsedS}s (limit ${(opts.timeoutMs / 1000).toFixed(0)}s; killed)`;
        // timeout時も子のstderr末尾を添付する（何に時間を食ったかの切り分け用。空なら省略）
        if (errTail) output += `\nstderr tail:\n${errTail}`;
      } else if (code !== 0) {
        output += `\nerror: opencode run exited with code ${code}\n${errTail}`;
      }
      if (fallbackWarning) {
        output += `\nwarning: agent fell back to default (read-only not enforced by agent def)`;
      }
      const failed = cancelled || idleTimedOut || timedOut || code !== 0;
      resolvePromise({
        output,
        timedOut,
        elapsedMs,
        fallbackWarning,
        cancelled,
        idleTimedOut,
        failed,
        ...(parsed.usage ? { usage: parsed.usage } : {}),
      });
    };
    let code: number | null = 0;
    // 最初の出力が来たら「無応答」の見張りを外す（stderr の「> 役 · モデル」も出力とみなす）
    const sawOutput = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
    };
    child.stdout?.on("data", (c: Buffer) => {
      sawOutput();
      stdout += c.toString("utf8");
    });
    child.stderr?.on("data", (c: Buffer) => {
      sawOutput();
      stderr += c.toString("utf8");
    });
    child.on("error", () => finish());
    child.on("exit", (c) => {
      code = c;
      finish();
    });
    const killGroup = (sig: NodeJS.Signals): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          // kill失敗は無視（孤児化の可能性をtimeout文で明示済み）
        }
      }
    };
    const graceMs = opts.killGraceMs ?? KILL_GRACE_MS;
    if (opts.firstOutputMs && opts.firstOutputMs > 0) {
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (timedOut || cancelled) return;
        idleTimedOut = true;
        killGroup("SIGTERM");
        graceTimer = setTimeout(() => {
          killGroup("SIGKILL");
          finish();
        }, graceMs);
      }, opts.firstOutputMs);
    }
    const timer = setTimeout(() => {
      // 無応答で打ち切り中なら、そちらの印を優先する（やり直しの判定に使う）
      if (idleTimedOut) return;
      sawOutput();
      timedOut = true;
      killGroup("SIGTERM");
      graceTimer = setTimeout(() => {
        killGroup("SIGKILL");
        finish();
      }, graceMs);
    }, opts.timeoutMs);
    // 中断伝播: clientキャンセルで即kill（取り消し後も裏で回り続ける事故を防ぐ）
    const onAbort = (): void => {
      sawOutput();
      cancelled = true;
      killGroup("SIGTERM");
      setTimeout(() => {
        if (!done) killGroup("SIGKILL");
        finish();
      }, graceMs);
    };
    if (opts.signal?.aborted) {
      onAbort();
    } else {
      opts.signal?.addEventListener("abort", onAbort, { once: true });
    }
    // heartbeat: 長時間実行の「固まり」知覚を防ぐ（onTick で呼び出し側へ中継）
    const hb = opts.heartbeatMs ?? HEARTBEAT_MS;
    const beat =
      hb > 0 && opts.onTick
        ? setInterval(() => {
            if (!done) opts.onTick?.(Date.now() - started);
          }, hb)
        : null;
  });
}

/** graphhopper_invoke 本体。成功・失敗すべて文字列で返す。 */
export async function invoke(
  args: InvokeArgs,
  spawnFn: SpawnFn = defaultSpawn,
): Promise<string> {
  return (await invokeStructured(args, spawnFn)).output;
}

/**
 * 依頼文の先頭に持ち時間を足す（design g-mwmykjt4 のあとの goal 判断B）。
 * 子は自分の残り時間を知らないため、上限と「渡された範囲だけ読む」を毎回明示する。
 * 呼び出し側が書いた本文は変えずに後ろへ置く。
 */
export function withTimeBudget(prompt: string, timeoutMs: number): string {
  const sec = Math.max(1, Math.round(timeoutMs / 1000));
  return [
    `[invoke] 持ち時間: 最大 ${sec} 秒。超過すると打ち切られる。`,
    "時間内に必ず答える。呼び出し側が範囲を示していればまずそこを読み、足りなければ自分で必要な範囲に絞って読む（無関係な横断探索・全ファイルの読み通しはしない）。",
    "判断に迷ったら、残りを読み続けず、今持っている証拠で答える（不足は明記する）。",
    "",
    prompt,
  ].join("\n");
}

export type InvokeStructuredResult = InvokeResult;

export interface InvokeOpts {
  spawnFn?: SpawnFn;
  signal?: AbortSignal;
  heartbeatMs?: number;
  onTick?: (elapsedMs: number) => void;
  /** 時間切れのあと同じセッションから答えを回収するか（既定 true。verify の角度は false） */
  salvage?: boolean;
  /** 回収の持ち時間ms（テスト用に短縮可） */
  salvageTimeoutMs?: number;
  /** 最初の出力を待つ上限ms（テスト用に短縮可。既定は役ごとの defaultFirstOutputMs） */
  firstOutputMs?: number;
  /** 子セッションIDの採番（テスト用に固定可） */
  nextSessionID?: () => string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface RunOnceOpts {
  model?: string;
  sessionID: string;
  timeoutMs: number;
  /** 依頼文（省略時は元の prompt）。回収のときだけ差し替える */
  prompt?: string;
}

/**
 * 1 回の実行と、その後の回復（design g-mwonzg9x）。
 * - 最初の出力が来ないまま打ち切られたら、新しいセッションで 1 回だけ別モデルでやり直す
 * - 時間切れなら、同じセッションに「今ある材料で答えよ」と送って答えを回収する
 * 実行そのものは run に差し替えられる（単体テストはここを偽物にする）。
 */
export async function runWithRecovery(input: {
  run: (o: RunOnceOpts) => Promise<InvokeResult>;
  model?: string;
  sessionID: string;
  timeoutMs: number;
  /** やり直しと回収に使う代替モデル（同じなら不要） */
  altModel?: string;
  salvage: boolean;
  salvageTimeoutMs: number;
  nextSessionID: () => string;
}): Promise<InvokeResult> {
  const run = input.run;
  const retryModel = input.altModel ?? input.model;
  let sessionID = input.sessionID;
  let r = await run({ model: input.model, sessionID, timeoutMs: input.timeoutMs });
  let restarted = false;
  if (r.idleTimedOut && !r.cancelled) {
    restarted = true;
    sessionID = input.nextSessionID();
    // 残りの持ち時間だけ与える（無応答で捨てた分を二重に取らない）
    const remaining = Math.max(MIN_TIMEOUT_MS, input.timeoutMs - r.elapsedMs);
    const second = await run({ model: retryModel, sessionID, timeoutMs: remaining });
    r = {
      ...second,
      elapsedMs: r.elapsedMs + second.elapsedMs,
      ...(addUsage(r.usage, second.usage) ? { usage: addUsage(r.usage, second.usage) } : {}),
    };
  }
  // 中身を `opencode session export <ID>` で見られるよう、打ち切った子の ID を添える
  const withSession = (x: InvokeResult, note: string): InvokeResult => ({
    ...x,
    restarted,
    output: `${x.output}\n[invoke: ${note}session: ${sessionID}]`,
  });
  if (r.cancelled || (!r.timedOut && !r.idleTimedOut)) return { ...r, restarted };
  // やり直しも無応答なら、時間切れを待たずに返す（回収する中身が無い）
  if (r.idleTimedOut || !input.salvage || input.salvageTimeoutMs <= 0) return withSession(r, "");
  const salv = await run({
    model: retryModel,
    sessionID,
    timeoutMs: input.salvageTimeoutMs,
    prompt: SALVAGE_PROMPT,
  });
  const elapsedMs = r.elapsedMs + salv.elapsedMs;
  if (salv.failed || salv.timedOut || salv.cancelled || salv.idleTimedOut || salv.output.trim() === "") {
    return withSession(
      { ...r, elapsedMs, ...(addUsage(r.usage, salv.usage) ? { usage: addUsage(r.usage, salv.usage) } : {}) },
      "時間切れのあとの回収も失敗した。",
    );
  }
  return withSession(
    {
      ...r,
      salvaged: true,
      elapsedMs,
      ...(addUsage(r.usage, salv.usage) ? { usage: addUsage(r.usage, salv.usage) } : {}),
      fallbackWarning: r.fallbackWarning || salv.fallbackWarning,
      output: salv.output,
    },
    "時間切れのあと、同じセッションから回収した（読めた範囲だけ・未確認を含む）。",
  );
}

/** invoke の構造化版（tool の output 用）。判定は runChild の機械値を使う。 */
export async function invokeStructured(
  args: InvokeArgs,
  spawnFn: SpawnFn = defaultSpawn,
  invokeOpts: InvokeOpts = {},
): Promise<InvokeStructuredResult> {
  const fail = (output: string): InvokeStructuredResult => ({
    output,
    timedOut: false,
    elapsedMs: 0,
    fallbackWarning: false,
    cancelled: false,
  });
  const depth = Number(process.env[DEPTH_ENV] ?? "0");
  if (depth >= MAX_DEPTH) {
    return fail(
      `error: nested graphhopper_invoke refused (depth=${depth}). v1 forbids recursion.`,
    );
  }
  if (!Object.hasOwn(GRAPHHOPPER_AGENTS, args.agent)) {
    return fail(
      `error: unknown agent "${args.agent}". must be one of: ${Object.keys(GRAPHHOPPER_AGENTS).join(", ")}`,
    );
  }
  const cfg = readConfig(args.root);
  const model = resolveModel(args.root, args.agent, args.model);
  if (args.model && !validModel(args.model)) {
    return fail(
      `error: invalid model "${args.model}". must be provider/model without whitespace`,
    );
  }
  // モデル許可/拒否（design g-mw8qwiy6）。課金事故を止めるため確定値で判定し、
  // 拒否時はフォールバックせず理由と修正先を返す（判断5）
  const allowed = checkModelAllowed(model, {
    allow: cfg.model_allow,
    deny: cfg.model_deny,
  });
  if (!allowed.ok) {
    const source = args.model ? "arg" : "config";
    const fix =
      "fix: ~/.config/opencode/graphhopper.json か .graphhopper/config.json の model_allow/model_deny を直す";
    if (allowed.kind === "unresolved") {
      return fail(
        `error: model unresolved for agent "${args.agent}" while model_allow/model_deny is set. ` +
          `model を明示するか config の agents["${args.agent}"] を設定せよ。${fix}`,
      );
    }
    if (allowed.kind === "deny") {
      return fail(
        `error: model "${model}" is denied by model_deny (rule: ${allowed.rule}, source: ${source}). ${fix}`,
      );
    }
    return fail(
      `error: model "${model}" is not in model_allow (source: ${source}, allow: ${(cfg.model_allow ?? []).join(", ")}). ${fix}`,
    );
  }
  if (args.prompt.length > PROMPT_MAX_CHARS) {
    return fail(
      `error: prompt too long (${args.prompt.length} > ${PROMPT_MAX_CHARS}). split or use --file manually`,
    );
  }
  const binary = resolveBinary();
  if (!binary)
    return fail(
      "error: opencode v2 binary not found (set GH_OPENCODE_BIN, or install v2 as `opencode` on PATH)",
    );
  const root = resolve(args.root);
  const timeoutMs = Math.min(
    MAX_TIMEOUT_MS,
    Math.max(MIN_TIMEOUT_MS, args.timeoutMs ?? defaultTimeoutMs(args.agent)),
  );
  const childEnv: NodeJS.ProcessEnv = { ...process.env, [DEPTH_ENV]: String(depth + 1) };
  // 壊れたbearerの混入防止: AWS_BEARER_TOKEN_BEDROCK は全認証手段より優先されるため、
  // 陳腐な値がsession envにあるとSSOプロファイルがshadowされてBedrock系が全滅する
  // （2026-09-28実証）。正規運用はSSOプロファイルのため子には渡さない
  delete childEnv["AWS_BEARER_TOKEN_BEDROCK"];
  // 起動ずらし（herd回避・opt-in）。中断済みならspawn前に諦める
  if (invokeOpts.signal?.aborted) {
    return {
      output: "error: invoke cancelled by client (before spawn)",
      timedOut: false,
      elapsedMs: 0,
      fallbackWarning: false,
      cancelled: true,
    };
  }
  const delayMs = Math.min(MAX_DELAY_MS, Math.max(0, args.delayMs ?? 0));
  if (delayMs > 0) await sleep(delayMs);
  if (invokeOpts.signal?.aborted) {
    return {
      output: "error: invoke cancelled by client (during delay)",
      timedOut: false,
      elapsedMs: 0,
      fallbackWarning: false,
      cancelled: true,
    };
  }
  const firstOutputMs = invokeOpts.firstOutputMs ?? defaultFirstOutputMs(args.agent);
  const runOnce = (o: RunOnceOpts): Promise<InvokeResult> =>
    runChild(
      binary,
      buildArgs({
        agent: args.agent,
        model: o.model,
        dir: root,
        title: "gh-invoke",
        prompt: withTimeBudget(o.prompt ?? args.prompt, o.timeoutMs),
        sessionID: o.sessionID,
      }),
      {
        timeoutMs: o.timeoutMs,
        // 回収（prompt 差し替え）は持ち時間 90 秒だけで縛る。無応答の見張りは最初の実行とやり直しだけ
        firstOutputMs: o.prompt === undefined ? firstOutputMs : 0,
        cwd: root,
        childEnv,
        signal: invokeOpts.signal,
        heartbeatMs: invokeOpts.heartbeatMs,
        onTick: invokeOpts.onTick,
      },
      spawnFn,
    );
  return runWithRecovery({
    run: runOnce,
    model,
    sessionID: (invokeOpts.nextSessionID ?? newSessionID)(),
    timeoutMs,
    altModel: alternativeModel({ cfg, agent: args.agent, current: model, explicit: !!args.model }),
    salvage: invokeOpts.salvage ?? true,
    salvageTimeoutMs: invokeOpts.salvageTimeoutMs ?? SALVAGE_TIMEOUT_MS,
    nextSessionID: invokeOpts.nextSessionID ?? newSessionID,
  });
}
