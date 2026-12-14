/** verifier 角度の共通ルール（純粋層）。role 定義は src/agents.ts、ここは lens の文面だけ。 */
import * as state from "./state";
import { formatTodoList } from "./todos";

/* 言語版ガード（PEP 758 などの誤検知防止） */
export const VERSION_GUARD_RULE = [
  "言語版ガード: 構文・API の指摘前に requires-python / .python-version / toolchain の版を必ず確認する。",
  "Python 3.14+ では PEP 758 により括弧なし except（except A, B:）は有効な構文。版が 3.14+ なら誤検知として扱い、指摘しない（警告が出る場合のみ言及）。",
  "版が不明・3.13 以前なら従来通り指摘してよい。",
].join("\n");

/* 角度の並列 verify 用。verifier 自身は角度を起動しない（graphhopper_verify が起動する）ので、
 * 「投げてよい」ではなく「他は別セッション」と伝える（design g-mwiwxc5a 判断4）。
 */
export const PARALLEL_NOTE =
  "他の角度は別セッションで並列に走る。自分は担当の角度だけを検証し、他の角度の結果を仮定しない。";

/** 角度 verify の共通ルール（凍結の対象。角度の文面は凍結しない。design g-mwmqmg6b 判断6）。
 * 並列の注記・版の確認・効率則・証拠状態を 1 本にまとめる。 */
export function commonRules(): string[] {
  return [VERIFIER_EFFICIENCY_RULE, VERIFIER_EVIDENCE_RULE, "", VERSION_GUARD_RULE, "", PARALLEL_NOTE];
}

/* 全角度共通の証拠状態ルール（design g-mwiwxc5a 判断4）。level だけを書かせない。 */
export const VERIFIER_EVIDENCE_RULE =
  "findingsには証拠状態を必ず付ける: 裏付けあり / 証拠不足 / 診断未実行 / 実行失敗。原因不明のまま level だけ付けない。";

/* verifier調査効率則（graft-first＋診断添付）。全角度共通。
 * SKILL.md polish節・agents.ts verifier promptと一対で維持すること */
export const VERIFIER_EFFICIENCY_RULE = [
  "調査効率則: 意味・構造は graft MCP → 絞れなければ ast-grep、リテラルは path を指定した rg で探す（ファイル横断の漁り読みをしない）。Read は diff 本体＋指摘対象の関数・テスト単位のみ。graft 未構築なら従来の Read。全文 cat で数える・同一範囲の再読はしない。",
  "型・lint 診断は自分で実行しない（bash deny）。main 添付の診断ファイル（.graphhopper/tmp/diag-<goal>.txt）を Read して証拠に使え。無ければ「診断未実行（理由）」と明記し、不在を clean の根拠にしない。診断クリーン≠drift なし。",
].join("\n");

/** 進捗タスク一覧（lens に渡す）。source of truth は .graphhopper/todos/。読めないときは
 * 空文字ではなく「読めなかった」を明示する（fail-open で進捗チェックを消さない）。 */
export function todoSection(root: string, goalId: string): string {
  const loaded = state.readTodosStatus(root, goalId);
  if (!loaded.valid) {
    return [
      "",
      "## 進捗タスク（source of truth: .graphhopper/todos/）",
      "",
      "ストアを読み込めなかった（壊れている可能性がある）。進捗起因の drift は判定不能として扱い、",
      "『進捗は確認できなかった』と evidence_state に明記せよ。",
    ].join("\n");
  }
  if (loaded.store.items.length === 0) return "";
  const lines = [
    "",
    "## 進捗タスク（source of truth: .graphhopper/todos/）",
    "",
    formatTodoList(loaded.store),
    "",
    "未完了タスクが残っていないか、cancelled の理由が妥当かを見よ。",
  ];
  if (loaded.invalidCount > 0) {
    // 不正要素は store から消えている（drop される）。0件扱いすると進捗を見失うので明示する
    lines.push(
      "",
      `⚠ ストアに不正要素が ${loaded.invalidCount} 件ある（一覧から除かれている）。` +
        "進捗は完全には確認できないので、その旨を evidence_state に明記せよ。",
    );
  }
  return lines.join("\n");
}
