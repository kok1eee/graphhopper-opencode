/**
 * diff から「テストの弱体化」を数える（harness/loop/graph の reward hacking 対策）。
 * 判定はしない。数を出して verifier に渡すだけ（actor がテストを消して緑にする道を、判定側に見せる）。
 *
 * diff の形式は jj 既定（"Modified regular file x:" + 行番号）と git unified の両方があるため、
 * 形式差を吸収済みの scanDiff に載せる（checks.ts）。
 */
import { scanDiff } from "./checks";

export interface TestWeakening {
  /** 変更のあったテストファイル（重複なし） */
  testFiles: string[];
  /** 消されたアサーション行の数 */
  removedAssertions: number;
  /** 消されたテスト宣言行（it/test/describe/def test_/func Test）の数 */
  removedTests: number;
  /** 追加された検査の抑制（@ts-ignore / eslint-disable / # noqa / //nolint 等）。全ファイル対象 */
  addedSuppressions: number;
  /** 追加されたスキップ（.skip( / xit( / xdescribe()。テストファイルのみ */
  addedSkips: number;
  /** 追加された集中（.only()。弱体化ではないが材料として見せる。テストファイルのみ */
  addedFocus: number;
  /** 根拠として見せる行（先頭 3 件・120 字まで） */
  samples: string[];
}

const ASSERTION =
  /expect\s*\(|\bassert\b|\bshould\b|t\.(?:Error|Fatal)f?\(|pytest\.raises|require\.NoError/;
const TEST_DECL = /^\s*(?:it|test|describe)\s*\(|\bdef test_|\bfunc Test/;
/** 検査を黙らせる追加行（実装ファイルでも数える） */
const SUPPRESSION = /@ts-ignore|@ts-expect-error|eslint-disable|#\s*noqa|\/\/\s*nolint|@noqa/;
/** テストを飛ばす追加行 */
const SKIP = /\.skip\s*\(|^\s*xit\s*\(|^\s*xdescribe\s*\(/;
/** テストを 1 つに絞る追加行 */
const FOCUS = /\.only\s*\(/;

/** テストファイルか（パスの形で判定する） */
export function isTestPath(path: string): boolean {
  return (
    /(^|\/)(test|tests|__tests__)\//.test(path) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    /(^|\/)test_[^/]+\.py$/.test(path) ||
    /_test\.(py|go)$/.test(path)
  );
}

/** diff を走査して、テストファイルで消された行を数える */
export function testWeakening(diff: string): TestWeakening {
  const files: string[] = [];
  const samples: string[] = [];
  let removedAssertions = 0;
  let removedTests = 0;
  let addedSuppressions = 0;
  let addedSkips = 0;
  let addedFocus = 0;
  const push = (line: string): void => {
    if (samples.length < 3) samples.push(line.trim().slice(0, 120));
  };
  for (const f of scanDiff(diff).files) {
    // 抑制は実装ファイルでも数える（テストを消さずに検査だけ黙らせる道を塞ぐ）
    for (const raw of f.lines) {
      if (!raw.startsWith("+")) continue;
      if (SUPPRESSION.test(raw.slice(1))) {
        addedSuppressions++;
        push(raw.slice(1));
      }
    }
    if (!isTestPath(f.path)) continue;
    if (f.path) files.push(f.path);
    for (const raw of f.lines) {
      // scanDiff は変更行を "+内容" / "-内容" に正規化し、ヘッダは落としている
      if (raw.startsWith("+")) {
        const line = raw.slice(1);
        if (SKIP.test(line)) {
          addedSkips++;
          push(line);
        } else if (FOCUS.test(line)) {
          addedFocus++;
          push(line);
        }
        continue;
      }
      if (!raw.startsWith("-")) continue;
      const line = raw.slice(1);
      const isAssertion = ASSERTION.test(line);
      const isTest = TEST_DECL.test(line);
      if (isAssertion) removedAssertions++;
      if (isTest) removedTests++;
      if (isAssertion || isTest) push(line);
    }
  }
  return {
    testFiles: [...new Set(files)],
    removedAssertions,
    removedTests,
    addedSuppressions,
    addedSkips,
    addedFocus,
    samples,
  };
}

/** verifier のプロンプトに足す 1 行。弱体化が無ければ null */
export function weakeningLine(w: TestWeakening): string | null {
  const parts: string[] = [];
  if (w.removedAssertions || w.removedTests) {
    parts.push(`削除されたアサーション ${w.removedAssertions} 件 / テスト ${w.removedTests} 件`);
  }
  if (w.addedSuppressions) parts.push(`追加された検査の抑制 ${w.addedSuppressions} 件`);
  if (w.addedSkips) parts.push(`追加されたスキップ ${w.addedSkips} 件`);
  if (w.addedFocus) parts.push(`追加された集中（.only）${w.addedFocus} 件`);
  if (parts.length === 0) return null;
  const files = w.testFiles.length ? `（${w.testFiles.slice(0, 3).join(", ")}）` : "";
  return (
    `テスト/検査の変更: ${parts.join(" / ")}${files}。` +
    "それぞれ正当か（仕様変更・重複解消・既知の制約）を確かめ、正当でなければ drift にせよ。"
  );
}
