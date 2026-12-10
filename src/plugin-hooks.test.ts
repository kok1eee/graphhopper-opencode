/**
 * plugin の hook 配線テスト（.opencode/plugins/graphhopper/hooks.ts）。
 *
 * ファイルは src/ に置いている。`.opencode/` は dot-dir で `bun test` の既定走査対象外のため。
 *
 * なぜ必要か: 入口の自動判定を廃止したこと（prompt hook が d1 を呼ばない）と、
 * handoff 案内・unreadable 通知の配線を、hook 登録 → 呼び出しまで fake ctx で固定する。
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks, tailLikes, tailWithMarker } from "../.opencode/plugins/graphhopper/hooks";
import { writeHandoff } from "./handoff";
import { readHistory, readState, resumeGoal, setEvalCmd, setPhase as stateSetPhase, startGoal } from "./state";
import { clearAllWaitTimers } from "../.opencode/plugins/graphhopper/shared";

type HookCb = (event: unknown) => void | Promise<void>;

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), "gh-plugin-hooks-"));
}

function readRows(root: string): Array<Record<string, unknown>> {
  try {
    const raw = readFileSync(join(root, ".graphhopper", "decisions.jsonl"), "utf-8");
    return raw
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
}

/** fake ctx。hook のコールバックを捕まえて、テストから直接叩けるようにする。
 * synthetic と instructions.entry は呼ばれた内容を記録する（design g-mwj6481n）。 */
function fakeCtx(opts: {
  parentID?: string | null;
  entryThrows?: boolean;
  /** session.get の挙動。throws=即失敗、hangs=応答しない（prompt hook の期限切れ） */
  get?: "ok" | "throws" | "hangs";
  /** session.context が返すメッセージ（テストから同じ配列に足して「進展」を作れる） */
  messages?: unknown[];
} = {}) {
  const hooks = new Map<string, HookCb[]>();
  const add = (name: string, cb: HookCb) => {
    const list = hooks.get(name) ?? [];
    list.push(cb);
    hooks.set(name, list);
  };
  const synthetic: Array<{ sessionID: string; text: string; description?: string; resume?: boolean }> = [];
  const entries = new Map<string, Map<string, string>>();
  const entryCalls: string[] = [];
  /* 子セッション判定（session.get）の回数。案内が無いときは呼ばれないことを固定する */
  let getCalls = 0;
  const sessionEntries = (sessionID: string) => {
    const m = entries.get(sessionID) ?? new Map<string, string>();
    entries.set(sessionID, m);
    return m;
  };
  const ctx = {
    tool: { hook: async (name: string, cb: HookCb) => add(name, cb) },
    session: {
      hook: async (name: string, cb: HookCb) => add(name, cb),
      get: async (
        { sessionID }: { sessionID: string },
        getOpts?: { signal?: AbortSignal },
      ) => {
        getCalls += 1;
        if (opts.get === "throws") throw new Error("session get failed");
        if (opts.get === "hangs") {
          /* 実 API と同じく signal で打ち切られる（design g-mwkgfssi 判断4） */
          await new Promise((_resolve, reject) => {
            const signal = getOpts?.signal;
            if (!signal) return;
            if (signal.aborted) reject(new Error("aborted"));
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        }
        return {
          id: sessionID,
          parentID: opts.parentID ?? null,
        };
      },
      context: async () => opts.messages ?? [],
      prompt: async () => undefined,
      synthetic: async (input: {
        sessionID: string;
        text: string;
        description?: string;
        resume?: boolean;
      }) => {
        synthetic.push(input);
        return { id: `msg-syn-${synthetic.length}`, sessionID: input.sessionID };
      },
      instructions: {
        entry: {
          list: async ({ sessionID }: { sessionID: string }) => {
            entryCalls.push(`list:${sessionID}`);
            return [...sessionEntries(sessionID).entries()].map(([key, value]) => ({ key, value }));
          },
          put: async ({
            sessionID,
            key,
            value,
          }: {
            sessionID: string;
            key: string;
            value: unknown;
          }) => {
            if (opts.entryThrows) throw new Error("entry unavailable");
            entryCalls.push(`put:${sessionID}:${key}`);
            sessionEntries(sessionID).set(key, String(value));
          },
          remove: async ({ sessionID, key }: { sessionID: string; key: string }) => {
            if (opts.entryThrows) throw new Error("entry unavailable");
            entryCalls.push(`remove:${sessionID}:${key}`);
            sessionEntries(sessionID).delete(key);
          },
        },
      },
    },
    event: {
      // イベントを1つも流さない（無限に待たない）
      subscribe: async function* () {
        return;
      },
    },
  };
  const entryValue = (sessionID: string, key = "graphhopper-phase") =>
    sessionEntries(sessionID).get(key) ?? null;
  return { ctx, hooks, synthetic, entryCalls, entryValue, entries, getCalls: () => getCalls };
}

/** d1 の応答を模した fetch（一時的にグローバルを差し替える） */
const patchFetch = (route: "light" | "direct" | "goal" = "light", confidence = 0.3) => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({
      answers: {
        route: { choice: route, confidence },
        difficulty: { choice: "normal", confidence: 0.9 },
      },
    }),
  })) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
};

/** d1 呼び出しを数える fetch（describe をまたいで使う） */
const spyFetchForTest = () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return { ok: true, json: async () => ({ answers: {} }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return {
    calls: () => calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
};

const withKey = async <T>(fn: () => Promise<T>): Promise<T> => {
  const saved = process.env.LIQUID_API_KEY;
  process.env.LIQUID_API_KEY = "liquid_test";
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.LIQUID_API_KEY;
    else process.env.LIQUID_API_KEY = saved;
  }
};

const withoutKey = async <T>(fn: () => Promise<T>): Promise<T> => {
  const saved = process.env.LIQUID_API_KEY;
  delete process.env.LIQUID_API_KEY;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.LIQUID_API_KEY;
    else process.env.LIQUID_API_KEY = saved;
  }
};

/** prompt hook を1回叩く */
const runPromptHook = async (
  root: string,
  ctx: unknown,
  hooks: Map<string, HookCb[]>,
  event: { sessionID: string; text: string; metadata?: Record<string, unknown> },
) => {
  await registerHooks({ ctx: ctx as never, root });
  const cb = hooks.get("prompt")?.[0];
  if (!cb) throw new Error("prompt hook が登録されていない");
  await cb({
    sessionID: event.sessionID,
    prompt: { text: event.text },
    metadata: event.metadata,
  });
};

describe("plugin hook: 入口判定は走らない（2026-12-03 廃止）", () => {
  /* d1 呼び出しを数える fetch はファイル冒頭の spyFetchForTest を共有する */
  const spyFetch = spyFetchForTest;
  test("通常の入力では d1 を呼ばず、decisions.jsonl に decide/skip/nudge 行を残さない", async () => {
    const root = tmpRoot();
    const spy = spyFetch();
    try {
      await withKey(async () => {
        const { ctx, hooks, synthetic, getCalls } = fakeCtx();
        await runPromptHook(root, ctx, hooks, {
          sessionID: "s-main",
          text: "複数ファイルを変更する重い依頼",
        });
        await new Promise((r) => setTimeout(r, 50));
        expect(spy.calls()).toBe(0);
        /* 案内が無いので子セッション判定（session.get）も走らない */
        expect(getCalls()).toBe(0);
        expect(synthetic).toHaveLength(0);
        expect(readRows(root)).toHaveLength(0);
      });
    } finally {
      spy.restore();
    }
  });

  test("内部 prompt・子セッション・active goal・キー無しでも判定しない", async () => {
    const root = tmpRoot();
    const spy = spyFetch();
    try {
      await withKey(async () => {
        const internal = fakeCtx();
        await runPromptHook(root, internal.ctx, internal.hooks, {
          sessionID: "s-main",
          text: "[graphhopper-continuation] 続き",
          metadata: { graphhopper_internal: true },
        });
        const child = fakeCtx({ parentID: "s-parent" });
        await runPromptHook(root, child.ctx, child.hooks, {
          sessionID: "s-child",
          text: "subagent の依頼",
        });
        startGoal(root, "goal 中のテスト", "s-main2");
        const active = fakeCtx();
        await runPromptHook(root, active.ctx, active.hooks, {
          sessionID: "s-main2",
          text: "goal 中の依頼",
        });
      });
      await withoutKey(async () => {
        const { ctx, hooks } = fakeCtx();
        await runPromptHook(root, ctx, hooks, { sessionID: "s-main3", text: "依頼" });
      });
      await new Promise((r) => setTimeout(r, 50));
      expect(spy.calls()).toBe(0);
      expect(readRows(root)).toHaveLength(0);
    } finally {
      spy.restore();
    }
  });

  test("子セッションかの確認が時間切れでも判定せず、handoff 案内もしない", async () => {
    const root = tmpRoot();
    const spy = spyFetch();
    try {
      await withKey(async () => {
        const { ctx, hooks, synthetic } = fakeCtx({ get: "hangs" });
        await registerHooks({ ctx: ctx as never, root });
        const promptHook = hooks.get("prompt")?.[0];
        if (!promptHook) throw new Error("hook が登録されていない");
        startGoal(root, "手切れのテスト", "ses_a");
        writeHandoff(root, { sessionID: "ses_a" });
        const startedAt = Date.now();
        await promptHook({ sessionID: "s-new", prompt: { text: "続きをやる" } });
        /* 待ちは 400ms（design g-mwkgfssi 判断4）。hook 予算 1500ms まで待たない */
        expect(Date.now() - startedAt).toBeLessThan(600);
        expect(spy.calls()).toBe(0);
        expect(readRows(root)).toHaveLength(0);
        expect(synthetic).toHaveLength(0);
      });
    } finally {
      spy.restore();
    }
  });
});

describe("plugin hook: 判定をやめた後の system（g-mwn9al7r）", () => {
  test("通常の入力では synthetic も decisions 行も積まず、system は固定", async () => {
    const root = tmpRoot();
    const spy = spyFetchForTest();
    try {
      await withKey(async () => {
        const { ctx, hooks, synthetic } = fakeCtx();
        await registerHooks({ ctx: ctx as never, root });
        const promptHook = hooks.get("prompt")?.[0];
        const contextHook = hooks.get("context")?.[0];
        if (!promptHook || !contextHook) throw new Error("hook が登録されていない");

        await promptHook({
          sessionID: "s-main",
          prompt: { text: "複数ファイルを変更する重い依頼" },
        });
        await new Promise((r) => setTimeout(r, 50));

        /* 判定は走らず、会話にも decisions にも何も積まない */
        expect(spy.calls()).toBe(0);
        expect(synthetic).toHaveLength(0);
        expect(readRows(root)).toHaveLength(0);

        /* system は固定文 1 つだけで、入口判定の自動実行を案内しない */
        const system: Array<{ type: string; text?: string }> = [];
        await contextHook({ sessionID: "s-main", system });
        expect(system).toHaveLength(1);
        const injected = system.map((x) => x.text ?? "").join("\n");
        expect(injected).toContain("graphhopper（常駐）");
        expect(injected).toContain("入口の route 判定は自動では走らない");
        expect(injected).toContain("<context key=\"graphhopper-phase\">");
      });
    } finally {
      spy.restore();
    }
  });

  test("phase案内は entry に put し、同じ値なら再 put せず、goal 完了で remove する", async () => {
    const root = tmpRoot();
    const { ctx, hooks, entryValue, entryCalls, entries } = fakeCtx();
    await registerHooks({ ctx: ctx as never, root });
    const promptHook = hooks.get("prompt")?.[0];
    if (!promptHook) throw new Error("hook が登録されていない");

    const a = startGoal(root, "entry 同期のテスト", "s-main");
    await promptHook({ sessionID: "s-main", prompt: { text: "続き" } });
    const designing = entryValue("s-main");
    expect(designing).toContain(a.goal.title);
    expect(designing).toContain("phase: designing");
    expect(designing).not.toContain("YAGNI");

    /* 同じ phase のまま別セッションの idle が来ても put しない（値が同じ） */
    const putsAfterFirst = entryCalls.filter((c) => c.startsWith("put:")).length;
    await promptHook({ sessionID: "s-main", prompt: { text: "まだ designing" } });
    expect(entryCalls.filter((c) => c.startsWith("put:")).length).toBe(putsAfterFirst);

    /* implementing に進むと値が変わる（ponytail の全文が付く） */
    stateSetPhase(root, "implementing", "test");
    await promptHook({ sessionID: "s-main", prompt: { text: "実装する" } });
    const implementing = entryValue("s-main");
    expect(implementing).toContain("phase: implementing");
    expect(implementing).toContain("YAGNI");

    /* goal を complete すると案内は消える（古い phase を残さない） */
    const st = await import("./state");
    st.completeGoal(root);
    await promptHook({ sessionID: "s-main", prompt: { text: "完了後" } });
    expect(entryValue("s-main")).toBeNull();
    expect(entries.get("s-main")?.size ?? 0).toBe(0);
  });

  test("entry が使えない環境では system を変えずに続行する（合成もしない）", async () => {
    const root = tmpRoot();
    const { ctx, hooks, entryCalls } = fakeCtx({ entryThrows: true });
    await registerHooks({ ctx: ctx as never, root });
    const promptHook = hooks.get("prompt")?.[0];
    if (!promptHook) throw new Error("hook が登録されていない");
    startGoal(root, "entry 失敗のテスト", "s-main");
    /* 失敗しても例外を投げない（ユーザー入力を止めない） */
    await promptHook({ sessionID: "s-main", prompt: { text: "続き" } });
    expect(entryCalls.length).toBe(0);
  });
});

describe("eval 出力の truncation（harness-audit 指摘1）", () => {
  test("20 行以下はそのまま、超えたら先頭に省略した行数を書く", () => {
    const few = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    expect(tailWithMarker(few)).toBe(few);
    const many = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
    const out = tailWithMarker(many);
    expect(out.startsWith("[先頭 10 行を省略]\n")).toBe(true);
    expect(out.endsWith("l29")).toBe(true);
    expect(out).not.toContain("l0\n");
  });
});

describe("plugin hook: 進捗の証拠は diff と eval の合否だけ（g-mwoiwjif）", () => {
  /** idle hook を 1 回叩く */
  const runIdle = async (hooks: Map<string, HookCb[]>, sessionID: string) => {
    const cb = hooks.get("experimental.idle")?.[0];
    if (!cb) throw new Error("idle hook が登録されていない");
    await cb({ sessionID, background: [] });
  };

  /** git の一時 repo（jj ではない）。.graphhopper/ は追跡しない */
  async function gitRepo(extraCfg: Record<string, unknown> = {}): Promise<{
    root: string;
    restore: () => void;
    setup: () => Promise<void>;
  }> {
    const { $ } = await import("bun");
    const root = tmpRoot();
    await $`git init -q ${root}`.quiet();
    await $`git -C ${root} config user.email t@t`.quiet();
    await $`git -C ${root} config user.name t`.quiet();
    await Bun.write(`${root}/a.txt`, "one\n");
    await Bun.write(`${root}/.gitignore`, ".graphhopper/\n");
    await $`git -C ${root} add -A`.quiet();
    await $`git -C ${root} commit -qm init`.quiet();
    /* 進捗なしの停止を 2 回で試せるようにする（既定値を読まない） */
    const prevCfg = process.env.GRAPHHOPPER_CONFIG;
    const cfgPath = join(root, "gh-global.json");
    writeFileSync(cfgPath, JSON.stringify({ loop_max_stalls: 2, ...extraCfg }), "utf8");
    process.env.GRAPHHOPPER_CONFIG = cfgPath;
    return {
      root,
      restore: () => {
        if (prevCfg === undefined) delete process.env.GRAPHHOPPER_CONFIG;
        else process.env.GRAPHHOPPER_CONFIG = prevCfg;
      },
      setup: async () => {
        startGoal(root, "進捗のテスト", "s-main");
        stateSetPhase(root, "implementing");
      },
    };
  }

  /** 1 ターン分の tool 実行を履歴に足す（継続の重複判定を進める。実運用のターンに相当） */
  const pushTurn = (messages: unknown[], n: number): void => {
    messages.push({
      type: "assistant",
      id: `a${n}`,
      content: [{ type: "tool", id: `call${n}`, name: "edit", state: { status: "completed", input: {} } }],
      time: { created: n },
    });
  };

  test("差分が変わらなければ、todo を done にしても「進捗なし」で pause する", async () => {
    const { root, restore, setup } = await gitRepo();
    try {
      await setup();
      const messages: unknown[] = [];
      const { ctx, hooks } = fakeCtx({ messages });
      await registerHooks({ ctx: ctx as never, root });
      const { todoAction } = await import("./state");
      const gid = readState(root).goal_id!;
      todoAction(root, gid, "add", { text: "t1" });
      await runIdle(hooks, "s-main");
      pushTurn(messages, 1);
      // 申告（todo 完了）は「進んだ」証拠にしない
      todoAction(root, gid, "done", { id: "t1" });
      await runIdle(hooks, "s-main");
      expect(readState(root).guard.stalls).toBe(1);
      pushTurn(messages, 2);
      await runIdle(hooks, "s-main");
      const s = readState(root);
      expect(s.guard.stalls).toBe(2);
      const goals = (await import("./state")).readGoals(root);
      expect(goals.goals.find((g) => g.id === gid)?.status).toBe("paused");
    } finally {
      restore();
    }
  });

  /* 今回の実害の再現: eval の出力末尾（実行時間など）が毎回変わっても、コードが変わらなければ
   * 「進んだ」と見なさない。旧キーは eval 指紋を含んでいたので、この経路では一度も止まらなかった。 */
  test("eval の出力が毎回変わっても、コードが変わらなければ「進捗なし」で pause する", async () => {
    const { root, restore, setup } = await gitRepo();
    try {
      await setup();
      setEvalCmd(root, "echo \"run $RANDOM\"; exit 1");
      const messages: unknown[] = [];
      const { ctx, hooks } = fakeCtx({ messages });
      await registerHooks({ ctx: ctx as never, root });
      await runIdle(hooks, "s-main");
      pushTurn(messages, 1);
      await runIdle(hooks, "s-main");
      expect(readState(root).guard.stalls).toBe(1);
      pushTurn(messages, 2);
      await runIdle(hooks, "s-main");
      const s = readState(root);
      expect(s.guard.stalls).toBe(2);
      const goals = (await import("./state")).readGoals(root);
      expect(goals.goals[0].status).toBe("paused");
    } finally {
      restore();
    }
  });

  /** 進捗なしで止まるまで idle を回す（各回の前に 1 ターン分の履歴を足す） */
  const stallUntilPaused = async (
    hooks: Map<string, HookCb[]>,
    messages: unknown[],
    rounds = 3,
  ): Promise<void> => {
    for (let i = 1; i <= rounds; i++) {
      pushTurn(messages, i);
      await runIdle(hooks, "s-main");
    }
  };

  test("止まった後、何も変えずに resume すると 1 ターンでまた止まる（stuck_again）", async () => {
    const { root, restore, setup } = await gitRepo();
    try {
      await setup();
      const messages: unknown[] = [];
      const { ctx, hooks } = fakeCtx({ messages });
      await registerHooks({ ctx: ctx as never, root });
      await stallUntilPaused(hooks, messages);
      const stopped = readState(root);
      expect(stopped.guard.stuck_key).not.toBeNull();
      const gid = stopped.goal_id!;
      const goals = (await import("./state")).readGoals(root);
      expect(goals.goals.find((g) => g.id === gid)?.status).toBe("paused");

      resumeGoal(root, "s-main");
      // 何も変えずに 1 ターン
      pushTurn(messages, 10);
      await runIdle(hooks, "s-main");
      const again = readState(root);
      const after = (await import("./state")).readGoals(root);
      expect(after.goals.find((g) => g.id === gid)?.status).toBe("paused");
      expect(again.guard.stuck_key).toBe(stopped.guard.stuck_key); // 印は残る
      const last = readHistory(root).filter((h) => h.type === "guard_pause").pop() as
        | { reason?: string }
        | undefined;
      expect(last?.reason).toBe("stuck_again");
    } finally {
      restore();
    }
  });

  test("resume 後にファイルを変えれば続行し、印が消える", async () => {
    const { root, restore, setup } = await gitRepo();
    try {
      await setup();
      const messages: unknown[] = [];
      const { ctx, hooks } = fakeCtx({ messages });
      await registerHooks({ ctx: ctx as never, root });
      await stallUntilPaused(hooks, messages);
      expect(readState(root).guard.stuck_key).not.toBeNull();

      resumeGoal(root, "s-main");
      await Bun.write(`${root}/a.txt`, "one\ntwo\n");
      pushTurn(messages, 10);
      await runIdle(hooks, "s-main");
      const s = readState(root);
      expect(s.guard.stuck_key).toBeNull();
      expect(s.guard.stalls).toBe(0);
      const goals = (await import("./state")).readGoals(root);
      expect(goals.goals[0].status).toBe("active");
    } finally {
      restore();
    }
  });

  test("eval の連続失敗で止まると停止回数が増え、resume 後の 1 ターンでまた止まる", async () => {
    const { root, restore, setup } = await gitRepo({ max_eval_fails: 2 });
    try {
      await setup();
      setEvalCmd(root, 'echo "$RANDOM"; exit 1');
      const messages: unknown[] = [];
      const { ctx, hooks } = fakeCtx({ messages });
      await registerHooks({ ctx: ctx as never, root });
      pushTurn(messages, 1);
      await runIdle(hooks, "s-main");
      pushTurn(messages, 2);
      await runIdle(hooks, "s-main");
      const stopped = readState(root);
      expect(stopped.guard.stuck_key).not.toBeNull();
      expect(stopped.loop_stop_count).toBe(1); // giveUp も停止回数に数える
      const types = readHistory(root).map((h) => h.type);
      expect(types).not.toContain("loop_stopped"); // eval_gave_up と二重にしない

      resumeGoal(root, "s-main");
      pushTurn(messages, 3);
      await runIdle(hooks, "s-main");
      expect(readState(root).loop_stop_count).toBe(2);
      const last = readHistory(root).filter((h) => h.type === "guard_pause").pop() as
        | { reason?: string }
        | undefined;
      expect(last?.reason).toBe("stuck_again");
    } finally {
      restore();
    }
  });

  test("idle eval は pass でも fail でも eval_run を history に残す（scoreboard の eval 列の材料）", async () => {
    /* 記録が消えると health の scoreboard で eval 列が 0 のままになる。
     * 実装（hooks.ts の eval ブロック）から recordEvent を外すとこのテストが落ちる */
    const cases = [
      { cmd: "true", ok: true },
      { cmd: "false", ok: false },
    ] as const;
    for (const c of cases) {
      const { root, restore, setup } = await gitRepo({ max_eval_fails: 6 });
      try {
        await setup();
        setEvalCmd(root, c.cmd);
        const messages: unknown[] = [];
        const { ctx, hooks } = fakeCtx({ messages });
        await registerHooks({ ctx: ctx as never, root });
        await runIdle(hooks, "s-main");
        const gid = readState(root).goal_id!;
        const runs = readHistory(root).filter((h) => h.type === "eval_run");
        expect(runs.length).toBe(1);
        expect(runs[0]).toMatchObject({ goal: gid, ok: c.ok });
      } finally {
        restore();
      }
    }
  });

  test("未追跡の新規ファイルを作れば進捗になり、止まらない", async () => {
    const { root, restore, setup } = await gitRepo();
    try {
      await setup();
      const messages: unknown[] = [];
      const { ctx, hooks } = fakeCtx({ messages });
      await registerHooks({ ctx: ctx as never, root });
      await runIdle(hooks, "s-main");
      pushTurn(messages, 1);
      await runIdle(hooks, "s-main");
      expect(readState(root).guard.stalls).toBe(1);
      // 追跡されていない新規ファイルも「進んだ」証拠として数える
      await Bun.write(`${root}/b.txt`, "new file\n");
      pushTurn(messages, 2);
      await runIdle(hooks, "s-main");
      expect(readState(root).guard.stalls).toBe(0);
      // 追跡済みファイルの内容変更も同じ（git diff に出る）
      await Bun.write(`${root}/a.txt`, "one\ntwo\n");
      pushTurn(messages, 3);
      await runIdle(hooks, "s-main");
      const s = readState(root);
      expect(s.guard.stalls).toBe(0);
      const goals = (await import("./state")).readGoals(root);
      expect(goals.goals[0].status).toBe("active");
    } finally {
      restore();
    }
  });
});

describe("plugin hook: 子セッションのモデル切替", () => {
  test("拒否された子セッションの切替先は switchModel を呼ばず、警告は1回だけ", async () => {
    const prevCfg = process.env.GRAPHHOPPER_CONFIG;
    const cfgPath = join(tmpRoot(), "global.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        cascade: {
          enabled: true,
          agents: { quality: { "graphhopper-verifier": "opencode-go/gpt-6-luna" } },
        },
        model_deny: ["opencode-go/gpt-6-luna"],
      }),
      "utf8",
    );
    process.env.GRAPHHOPPER_CONFIG = cfgPath;
    const prevWarn = console.warn;
    const warns: string[] = [];
    console.warn = (...a: unknown[]) => {
      warns.push(a.map(String).join(" "));
    };
    try {
      const root = tmpRoot();
      startGoal(root, "t", "s1");
      let switched = 0;
      const event = {
        type: "session.created",
        data: {
          sessionID: "child1",
          parentID: "s1",
          agent: "graphhopper-verifier",
          model: { providerID: "x", id: "y" },
        },
      };
      // bound でない親の子は切替対象外。判定が shouldSwitchChild より前にあると
      // ここでも警告が出る（順序の退行を検出する）
      const unrelated = {
        type: "session.created",
        data: {
          sessionID: "child2",
          parentID: "other",
          agent: "graphhopper-verifier",
          model: { providerID: "x", id: "y" },
        },
      };
      const ctx = {
        tool: { hook: async () => {} },
        session: {
          hook: async () => {},
          get: async () => ({ id: "s1", parentID: null }),
          context: async () => [],
          prompt: async () => undefined,
          switchModel: async () => {
            switched++;
          },
        },
        event: {
          subscribe: async function* () {
            yield event;
            yield event;
            yield unrelated;
          },
        },
      };
      await registerHooks({ ctx: ctx as never, root });
      await new Promise((r) => setTimeout(r, 80));
      expect(switched).toBe(0);
      expect(warns.filter((w) => w.includes("model_deny")).length).toBe(1);
    } finally {
      console.warn = prevWarn;
      if (prevCfg === undefined) delete process.env.GRAPHHOPPER_CONFIG;
      else process.env.GRAPHHOPPER_CONFIG = prevCfg;
    }
  });
});

describe("plugin hook: tool 実行後の phase案内の同期（design g-mwj6481n 判断4）", () => {
  const runAfter = async (hooks: Map<string, HookCb[]>, tool: string, sessionID: string) => {
    for (const cb of hooks.get("execute.after") ?? []) await cb({ tool, sessionID, input: {} });
  };

  test("graphhopper_ の tool の直後に entry を更新する（次の idle・prompt を待たない）", async () => {
    const root = tmpRoot();
    const { ctx, hooks, entryValue, entryCalls } = fakeCtx();
    await registerHooks({ ctx: ctx as never, root });

    startGoal(root, "tool 後の同期テスト", "s-main");
    await runAfter(hooks, "graphhopper_goal", "s-main");
    expect(entryValue("s-main")).toContain("phase: designing");

    stateSetPhase(root, "implementing", "test");
    await runAfter(hooks, "graphhopper_phase", "s-main");
    expect(entryValue("s-main")).toContain("phase: implementing");

    /* graphhopper 以外の tool では同期しない（毎 tool の RPC を避ける） */
    const before = entryCalls.length;
    stateSetPhase(root, "polish", "test");
    await runAfter(hooks, "read", "s-main");
    expect(entryCalls.length).toBe(before);
    expect(entryValue("s-main")).toContain("phase: implementing");
  });
});

describe("plugin hook: handoff メモの案内（design g-mwj6481n 判断5）", () => {
  const HANDOFF_HEADER = "## graphhopper handoff メモ";

  test("goal 進行中・キー無しでも、新セッションに handoff 案内を1回だけ積む", async () => {
    const root = tmpRoot();
    await withoutKey(async () => {
      const { ctx, hooks, synthetic, getCalls } = fakeCtx();
      await registerHooks({ ctx: ctx as never, root });
      const promptHook = hooks.get("prompt")?.[0];
      if (!promptHook) throw new Error("hook が登録されていない");

      startGoal(root, "handoff 案内のテスト", "ses_a");
      expect(writeHandoff(root, { sessionID: "ses_a" })).not.toBeNull();

      await promptHook({ sessionID: "s-new", prompt: { text: "続きをやる" } });
      const notes = synthetic.filter((m) => m.text.startsWith(HANDOFF_HEADER));
      expect(notes).toHaveLength(1);
      expect(notes[0].sessionID).toBe("s-new");
      expect(notes[0].resume).toBe(false);
      /* 出すと決めたときだけ子セッション判定をする（1 回で足りる） */
      expect(getCalls()).toBe(1);

      /* 2 回目の入力では積まない */
      await promptHook({ sessionID: "s-new", prompt: { text: "もう一度" } });
      expect(synthetic.filter((m) => m.text.startsWith(HANDOFF_HEADER))).toHaveLength(1);

      /* メモを書いた本人のセッションには出さない */
      await promptHook({ sessionID: "ses_a", prompt: { text: "書いた本人" } });
      expect(synthetic.filter((m) => m.sessionID === "ses_a")).toHaveLength(0);
      /* 2 回目以降と書いた本人は、メモの判定で外れるので session.get を増やさない */
      expect(getCalls()).toBe(1);
    });
  });

  test("子セッションには出さない", async () => {
    const root = tmpRoot();
    await withoutKey(async () => {
      const { ctx, hooks, synthetic, getCalls } = fakeCtx({ parentID: "ses_parent" });
      await registerHooks({ ctx: ctx as never, root });
      const promptHook = hooks.get("prompt")?.[0];
      if (!promptHook) throw new Error("hook が登録されていない");
      startGoal(root, "handoff 子セッションのテスト", "ses_a");
      writeHandoff(root, { sessionID: "ses_a" });
      await promptHook({ sessionID: "s-child", prompt: { text: "調査して" } });
      expect(synthetic).toHaveLength(0);
      expect(getCalls()).toBe(1);
    });
  });
});

describe("plugin hook: idle の phase案内フォールバック（design g-mwj6481n 判断7）", () => {
  const runIdle = async (hooks: Map<string, HookCb[]>, sessionID: string) => {
    const cb = hooks.get("experimental.idle")?.[0];
    if (!cb) throw new Error("idle hook が登録されていない");
    await cb({ sessionID, background: [] });
  };

  test("entry が使えないときは継続メッセージに phase案内の全文を付ける", async () => {
    const root = tmpRoot();
    const { ctx, hooks, synthetic } = fakeCtx({ entryThrows: true });
    await registerHooks({ ctx: ctx as never, root });
    startGoal(root, "idle フォールバックのテスト", "s-main");
    stateSetPhase(root, "implementing");
    await runIdle(hooks, "s-main");
    expect(synthetic.length).toBeGreaterThan(0);
    const cont = synthetic[synthetic.length - 1].text;
    expect(cont).toContain("## graphhopper 次のアクション");
    expect(cont).toContain("phase: implementing");
  });

  test("状態ファイルが読めない間は継続メッセージを積まない", async () => {
    const root = tmpRoot();
    mkdirSync(join(root, ".graphhopper"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "goals.json"), '{ "goals": [', "utf8");
    const { ctx, hooks, synthetic } = fakeCtx();
    await registerHooks({ ctx: ctx as never, root });
    const cb = hooks.get("experimental.idle")?.[0];
    if (!cb) throw new Error("idle hook が登録されていない");
    await cb({ sessionID: "s-unreadable-idle", background: [] });
    expect(synthetic.length).toBe(0);
  });

  test("designing の idle は継続メッセージを積まない（質問して答えを待つ）", async () => {
    const root = tmpRoot();
    const { ctx, hooks, synthetic } = fakeCtx();
    await registerHooks({ ctx: ctx as never, root });
    startGoal(root, "designing の待ち", "s-main");
    await runIdle(hooks, "s-main");
    expect(synthetic.length).toBe(0);
  });

  test("designing の idle はラウンド数・待ちの記録・eval を動かさない（implementing では動く）", async () => {
    const idleWith = async (cb: HookCb | undefined, background: unknown[]) => {
      if (!cb) throw new Error("idle hook が登録されていない");
      await cb({ sessionID: "s-main", background });
    };
    const marker = (root: string) => join(root, "eval-ran.txt");
    const setup = async (phase: "designing" | "implementing") => {
      const root = tmpRoot();
      const { ctx, hooks, synthetic } = fakeCtx();
      await registerHooks({ ctx: ctx as never, root });
      startGoal(root, "idle の比較", "s-main");
      setEvalCmd(root, `touch ${marker(root)}`);
      if (phase === "implementing") stateSetPhase(root, "implementing");
      return { root, cb: hooks.get("experimental.idle")?.[0], synthetic };
    };

    try {
      /* designing: background 待ちでも通常の idle でも、何も動かない */
      const d = await setup("designing");
      const guardBefore = JSON.stringify(readState(d.root).guard);
      await idleWith(d.cb, [{ kind: "subagent" }]);
      await idleWith(d.cb, []);
      expect(JSON.stringify(readState(d.root).guard)).toBe(guardBefore);
      expect(readState(d.root).guard.rounds).toBe(0);
      expect(readState(d.root).guard.wait_since).toBeNull();
      expect(existsSync(marker(d.root))).toBe(false);
      expect(readState(d.root).phase).toBe("designing");
      expect(d.synthetic.length).toBe(0);

      /* implementing: 同じ入力で待ちの記録と eval が動く（上の assert が空振りでないことの対） */
      const w = await setup("implementing");
      await idleWith(w.cb, [{ kind: "subagent" }]);
      expect(readState(w.root).guard.wait_since).not.toBeNull();
      const e = await setup("implementing");
      await idleWith(e.cb, []);
      expect(existsSync(marker(e.root))).toBe(true);
    } finally {
      clearAllWaitTimers();
    }
  });

  test("entry が使えるときは継続メッセージに全文を付けない（entry が運ぶ）", async () => {
    const root = tmpRoot();
    const { ctx, hooks, synthetic, entryValue } = fakeCtx();
    await registerHooks({ ctx: ctx as never, root });
    startGoal(root, "idle 正常系のテスト", "s-main");
    stateSetPhase(root, "implementing");
    await runIdle(hooks, "s-main");
    expect(entryValue("s-main")).toContain("phase: implementing");
    const cont = synthetic[synthetic.length - 1].text;
    expect(cont).not.toContain("## graphhopper 次のアクション");
  });
});

describe("plugin hook: 状態ファイルが読めないとき（g-mwoernih）", () => {
  test("次のユーザー入力で 1 回だけ通知し、2 回目は積まない", async () => {
    const root = tmpRoot();
    mkdirSync(join(root, ".graphhopper"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "goals.json"), '{ "goals": [', "utf8");
    const { ctx, hooks, synthetic } = fakeCtx();
    const sessionID = "s-unreadable-notice";
    await runPromptHook(root, ctx, hooks, { sessionID, text: "続き" });
    expect(synthetic.filter((s) => s.text.includes("壊れていて読めません")).length).toBe(1);
    await runPromptHook(root, ctx, hooks, { sessionID, text: "もう一度" });
    expect(synthetic.filter((s) => s.text.includes("壊れていて読めません")).length).toBe(1);
  });
});

describe("plugin hook: ループ検知の入力（design g-mwj6481n 判断6）", () => {
  test("instructions の通知（system 型）は履歴の入力から外し、synthetic は残す", () => {
    const likes = tailLikes([
      { type: "user", text: "依頼", time: { created: 1 } },
      {
        type: "system",
        text: 'The context under "graphhopper-phase" changed and supersedes the previous value:\n新しい案内',
        time: { created: 2 },
      },
      { type: "synthetic", text: "[graphhopper-continuation] 続き", time: { created: 3 } },
      { type: "assistant", content: [{ type: "text", text: "了解" }], time: { created: 4 } },
    ]);
    if (!likes) throw new Error("tailLikes が null");
    const texts = likes.map((m) => m.parts?.[0]?.text ?? "");
    expect(texts.some((t) => t.includes("supersedes"))).toBe(false);
    expect(texts.some((t) => t.includes("[graphhopper-continuation]"))).toBe(true);
    expect(likes.map((m) => m.info.role)).toEqual(["user", "user", "assistant"]);
  });
});

describe("plugin hook: designing の編集ゲート（execute.before）", () => {
  /** execute.before を1回叩く。拒否は throw で返る */
  const runBefore = async (root: string, tool: string, filePath: string): Promise<unknown> => {
    const { ctx, hooks } = fakeCtx();
    await registerHooks({ ctx: ctx as never, root });
    const cb = hooks.get("execute.before")?.[0];
    if (!cb) throw new Error("execute.before hook が登録されていない");
    return await cb({ tool, input: { filePath } });
  };

  test("designing 中は source 編集を拒否し、plans 配下と intent ログの扱いが分かれる", async () => {
    const root = tmpRoot();
    const g = startGoal(root, "gate", "s1").goal;
    await expect(runBefore(root, "edit", "src/a.ts")).rejects.toThrow(/"designing" phase/);
    // plans 配下は design を書くために通す
    await expect(runBefore(root, "edit", `.graphhopper/plans/${g.id}.md`)).resolves.toBeUndefined();
    // intent ログは phase を問わず不変
    await expect(
      runBefore(root, "edit", `.graphhopper/plans/${g.id}.intent.md`),
    ).rejects.toThrow(/immutable record/);
  });

  test("implementing 移行後は design doc が locked になる", async () => {
    const root = tmpRoot();
    const g = startGoal(root, "gate", "s1").goal;
    writeFileSync(join(root, ".graphhopper", "plans", `${g.id}.md`), "# design\n", "utf8");
    stateSetPhase(root, "implementing");
    await expect(
      runBefore(root, "write", `.graphhopper/plans/${g.id}.md`),
    ).rejects.toThrow(/immutable once the/);
    // source は通る
    await expect(runBefore(root, "edit", "src/a.ts")).resolves.toBeUndefined();
  });

  /* 状態ファイルが読めない間は phase を判断できないので、安全側で source 編集を止める（g-mwoernih） */
  test("状態ファイルが読めない間は source 編集を拒否し、.graphhopper 配下は通す", async () => {
    const root = tmpRoot();
    mkdirSync(join(root, ".graphhopper"), { recursive: true });
    writeFileSync(join(root, ".graphhopper", "goals.json"), '{ "goals": [', "utf8");
    await expect(runBefore(root, "edit", "src/a.ts")).rejects.toThrow(/state files/);
    // 修復のために .graphhopper 配下は通す
    await expect(
      runBefore(root, "edit", ".graphhopper/goals.json"),
    ).resolves.toBeUndefined();
  });
});

describe("plugin hook: goal の見張り（design g-mwu3tz06）", () => {
  /* 見張りは判断モデルを叩くので、fetch を差し替えてネットワークに出ないようにする。
   * 判定を使える状態にするため LIQUID_API_KEY はテスト内だけで立てる */
  const SAVED_KEY = process.env.LIQUID_API_KEY;
  const SAVED_FETCH = globalThis.fetch;

  async function waitFor(cond: () => boolean, ms = 1000): Promise<boolean> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (cond()) return true;
      await Bun.sleep(10);
    }
    return cond();
  }

  test("implementing の idle で判定が decisions.jsonl に 1 行残る（記録だけ・介入しない）", async () => {
    const root = tmpRoot();
    const { ctx, hooks, synthetic } = fakeCtx();
    await registerHooks({ ctx: ctx as never, root });
    startGoal(root, "見張りの配線", "s-main");
    stateSetPhase(root, "implementing");
    /* 材料になる履歴を 1 行足す（0 件なら判定しない仕様のため） */
    const st = await import("./state");
    st.recordEvent(root, { type: "phase", goal: st.getActive(root)!.goal.id, from: "designing", to: "implementing" });
    process.env.LIQUID_API_KEY = "liquid_test";
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({ answers: { loop: { noul: 0.2 }, stall: { noul: 0.1 }, overscope: { noul: 0.05 } } }),
    })) as unknown as typeof fetch;
    try {
      const cb = hooks.get("experimental.idle")?.[0];
      if (!cb) throw new Error("idle hook が登録されていない");
      const before = readState(root);
      await cb({ sessionID: "s-main", background: [] });
      const rowsOf = () =>
        existsSync(join(root, ".graphhopper", "decisions.jsonl"))
          ? readRows(root).filter((r) => r["kind"] === "watch")
          : [];
      expect(await waitFor(() => rowsOf().length > 0)).toBe(true);
      const w = rowsOf();
      expect(w.length).toBe(1);
      expect(w[0]!["goal"]).toBe(before.goal_id);
      expect(w[0]!["delivered"]).toBe(false);
      /* 介入しない: 判定そのものは state を変えない（phase も guard も判定の前後で同じ） */
      const after = readState(root);
      expect(after.phase).toBe("implementing");
      expect(synthetic.some((s) => s.text.includes("watch"))).toBe(false);
    } finally {
      globalThis.fetch = SAVED_FETCH;
      if (SAVED_KEY === undefined) delete process.env.LIQUID_API_KEY;
      else process.env.LIQUID_API_KEY = SAVED_KEY;
    }
  });

  test("designing の idle では見張りを呼ばない", async () => {
    const root = tmpRoot();
    const { ctx, hooks } = fakeCtx();
    await registerHooks({ ctx: ctx as never, root });
    startGoal(root, "designing は見張らない", "s-main");
    process.env.LIQUID_API_KEY = "liquid_test";
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return { ok: true, json: async () => ({ answers: {} }) };
    }) as unknown as typeof fetch;
    try {
      const cb = hooks.get("experimental.idle")?.[0];
      if (!cb) throw new Error("idle hook が登録されていない");
      await cb({ sessionID: "s-main", background: [] });
      await Bun.sleep(50);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = SAVED_FETCH;
      if (SAVED_KEY === undefined) delete process.env.LIQUID_API_KEY;
      else process.env.LIQUID_API_KEY = SAVED_KEY;
    }
  });
});
