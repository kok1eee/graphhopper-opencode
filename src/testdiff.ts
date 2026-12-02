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
  /** 消された行の先頭 3 件（根拠として見せる。元の行のまま 120 字まで） */
  samples: string[];
}

const ASSERTION =
  /expect\s*\(|\bassert\b|\bshould\b|t\.(?:Error|Fatal)f?\(|pytest\.raises|require\.NoError/;
const TEST_DECL = /^\s*(?:it|test|describe)\s*\(|\bdef test_|\bfunc Test/;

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
  for (const f of scanDiff(diff).files) {
    if (!isTestPath(f.path)) continue;
    if (f.path) files.push(f.path);
    for (const raw of f.lines) {
      // scanDiff は変更行を "+内容" / "-内容" に正規化し、ヘッダは落としている
      if (!raw.startsWith("-")) continue;
      const line = raw.slice(1);
      const isAssertion = ASSERTION.test(line);
      const isTest = TEST_DECL.test(line);
      if (isAssertion) removedAssertions++;
      if (isTest) removedTests++;
      if ((isAssertion || isTest) && samples.length < 3) samples.push(line.trim().slice(0, 120));
    }
  }
  return { testFiles: [...new Set(files)], removedAssertions, removedTests, samples };
}

/** verifier のプロンプトに足す 1 行。弱体化が無ければ null */
export function weakeningLine(w: TestWeakening): string | null {
  if (w.removedAssertions === 0 && w.removedTests === 0) return null;
  const files = w.testFiles.length ? `（${w.testFiles.slice(0, 3).join(", ")}）` : "";
  return (
    `テストの変更: 削除されたアサーション ${w.removedAssertions} 件 / テスト ${w.removedTests} 件${files}。` +
    "削除が正当か（仕様変更・重複解消）を確かめ、正当でなければ drift にせよ。"
  );
}
