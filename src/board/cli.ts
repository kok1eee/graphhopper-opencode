#!/usr/bin/env bun
/**
 * Herdr アプリの mod（overlay）に渡すデータを JSON で出す読み取り専用 CLI。
 * パースはすべて src/board/model.ts に任せ、ここでは表示に必要な形に整えるだけ。
 *
 *   bun src/board/cli.ts list
 *   bun src/board/cli.ts detail <repo> <goalId> [width]
 *   bun src/board/cli.ts archive <repo> <goalId>   （goals.json から外して plans/todos を archive へ）
 */
import { resolve } from "node:path";
import { findRepos, readBoard, readDesign, readGoalEvents, roots, sortGoals, type BoardGoal } from "./model";
import { deleteGoal } from "../state";
import { ago, formatDetail, statusLabel } from "./render";

interface ListGoal {
  repo: string;
  repoName: string;
  id: string;
  title: string;
  status: BoardGoal["status"];
  /** 画面にそのまま出せる状態名（進行中 / 停止 / 停止(古) / 完了） */
  label: string;
  phase: string | null;
  /** 「3分前」等 */
  when: string;
  stop: string | null;
  verify: { at: string; drift: number; clean: number; missing: number; currentDiff: boolean | null } | null;
  error: string | null;
}

export function listPayload(board: ReturnType<typeof readBoard>, now: number): { repos: number; errors: string[]; goals: ListGoal[] } {
  return {
    repos: board.repos.length,
    errors: board.errors,
    goals: sortGoals(board.goals).map((g) => ({
      repo: g.repo,
      repoName: g.repoName,
      id: g.id,
      title: g.title,
      status: g.status,
      label: statusLabel(g, now),
      phase: g.phase,
      when: ago(g.lastEventAt ?? g.createdAt, now),
      stop: g.stop ? g.stop.reason : null,
      verify: g.verify
        ? {
            at: ago(g.verify.at, now),
            drift: g.verify.angles.filter((a) => a.level === "drift").length,
            clean: g.verify.angles.filter((a) => a.level === "clean").length,
            missing: g.verify.missing.length,
            currentDiff: g.verify.currentDiff,
          }
        : null,
      error: g.error,
    })),
  };
}

/** 詳細は TUI と同じ整形（formatDetail）をそのまま行で返す。mod は等幅で描くだけ */
export function detailPayload(
  repoPath: string,
  goalId: string,
  width: number,
  now: number,
): { lines: string[]; flow: BoardGoal["flow"]; repoName: string } | { error: string } {
  const repo = resolve(repoPath);
  const board = readBoard([repo]);
  const goal = board.goals.find((g) => g.id === goalId);
  if (!goal) return { error: `${repo} に goal ${goalId} が無い` };
  const lines = formatDetail(goal, readDesign(repo, goalId), readGoalEvents(repo, goalId), { width, now });
  return { lines, flow: goal.flow, repoName: goal.repoName };
}

function main(): void {
  const [cmd = "list", a, b, c] = process.argv.slice(2);
  const now = Date.now();
  if (cmd === "list") {
    process.stdout.write(JSON.stringify(listPayload(readBoard(findRepos(roots())), now)));
    return;
  }
  if (cmd === "archive") {
    if (!a || !b) throw new Error("usage: cli.ts archive <repo> <goalId>");
    process.stdout.write(JSON.stringify(deleteGoal(resolve(a), b)));
    return;
  }
  if (cmd === "detail") {
    if (!a || !b) throw new Error("usage: cli.ts detail <repo> <goalId> [width]");
    process.stdout.write(JSON.stringify(detailPayload(a, b, Number(c) || 100, now)));
    return;
  }
  throw new Error(`unknown command: ${cmd}`);
}

if (import.meta.main) main();
