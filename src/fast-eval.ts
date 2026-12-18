/**
 * 速い層の評価（config の eval_fast_cmd）。graphhopper_edit の直後に型/lint だけを回し、
 * 編集応答に結果を添える補助。合否・fail_streak・自動遷移は idle の eval_cmd だけが決める。
 */
export const FAST_EVAL_TIMEOUT_MS = 15_000;
export const FAST_EVAL_TAIL_LINES = 12;

export interface FastEvalResult {
  ok: boolean;
  output: string;
  timedOut: boolean;
}

/** sh -c で実行し exit code で合否。timeoutMs を超えたら kill して timedOut */
export async function runFastEval(
  root: string,
  cmd: string,
  timeoutMs = FAST_EVAL_TIMEOUT_MS,
): Promise<FastEvalResult> {
  /* detached で子を新しいプロセスグループの長にし、timeout 時はグループごと殺す
   * （sh だけ殺すと孫が pipe を握って読み取りが終わらない） */
  const proc = Bun.spawn(["sh", "-c", cmd], {
    cwd: root,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      try {
        proc.kill("SIGKILL");
      } catch {
        // 既に終了している
      }
    }
  }, timeoutMs);
  try {
    /* stdout/stderr は exited より先に読み始める（読み手が無いと 64KB 超で子が詰まる） */
    const [code, out, err] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const output = [out, err].filter(Boolean).join("\n");
    return { ok: !timedOut && code === 0, output, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

/** graphhopper_edit 応答の末尾に足す 1 ブロック（合否は参考情報） */
export function fastEvalNote(cmd: string, r: FastEvalResult): string {
  if (r.timedOut) return `\nfast_eval: TIMEOUT (${cmd})`;
  if (r.ok) return `\nfast_eval: PASS (${cmd})`;
  const tail = r.output.trimEnd().split("\n").slice(-FAST_EVAL_TAIL_LINES).join("\n").trim();
  return `\nfast_eval: FAIL (${cmd})${tail ? `\n${tail}` : ""}`;
}
