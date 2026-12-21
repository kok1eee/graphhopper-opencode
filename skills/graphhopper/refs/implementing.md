# implementing — 手順とレシピ

## 編集前に契約を読む（AEL）

編集する source ファイルは、編集前に `ael contract <file>` で owner・禁止依存・不変条件・束縛テストを確認する（owner が出るファイルが束縛対象。出なければ対象外）。ael が無ければ `brew install 0xff-ai/tap/ael`。束縛対象なら編集後に `ael check`（AGENTS.md の eval コマンドに含まれ、eval でも走る）。`.ael/` と `.ael/ael.pins` は勝手に変えず、`ael pin` も実行しない。`spec/readonly`・`drift/*` が出たら変更を戻すか、`ael diff` を人間に見せて承認を求めて止まる（question ツール）。`ael pin` / `ael check --allow-spec-edit` は承認後に人間が実行する。AEL はテストを実行しないので束縛テストは `bun test` で通す。

## 受入テストを先に（最初の実装ターン）

1. 決定記録の「完了の確かめ方」から `test:` の受入テストを 1 つ選び、本体を書く前にテストを書く（新規、または既存テストの期待を変える）。守りたい振る舞いを 1 つ、最小の入力で。
2. **挙動をテストする** — ユーザーが観測できる結果（戻り値・エラー・保存された状態・画面）をアサートする。実装を壊したら落ち、内部だけ変えても落ちないテストにする。内部関数の呼び出しやモックの呼び出し順をアサートしない。
3. `eval_cmd` と同じコマンドを 1 回実行し、**赤**（期待した assertion 失敗・型エラー）を確認する。赤の出力を `.log.md` に 1 行控える。赤にならない（元から緑）なら既存挙動の保護テストなので、理由を `.log.md` に 1 行残して残りの `test:` で赤を見る。
4. 本体を実装して緑にする。`gate:` / `実走:` / `目視:` の項目は実装後に verify（`実走:` は [ui-verify.md](ui-verify.md)）で確かめる。

- **テストが現実的でないときは書かない**: テスト経路が不明・重い統合依存・再現が曖昧・大きな fixture 変更が要る、など。無理に書くより、最も近い実行可能な確認（対象スクリプト・手動再現・ブラウザ操作・ログ確認など）を使い、なぜテストにしなかったかを `.log.md` に残す。悪いテスト（モックばかり・実装詳細・時間依存）は足さない。
- **証拠を報告する**: 赤→緑のテスト名と結果（failing-before / passing-after）を log と完了報告に書く。赤を出せなかったときは、その理由と代わりに使った確認を書く。
- 赤を確認したターンをそのまま終えると idle の eval が失敗として数える（`fail_streak`）。赤は確認用なので、同じターンで本体を書いて緑にしてから終えてよい。
- テストを先に書けない事情（既存挙動の維持だけ等）があるときは、決定記録の守り手を `gate:` / `実走:` / `目視:` にして、テストが何を守るかを `.log.md` に書く。

- researcher / librarian の使い分け（調査の内外分離。両方とも最安tier・read-only）:
  - researcher = repo**内**（定義・構造・呼び出し関係をgraft-firstで）。librarian = repo**外**
    （公式doc・仕様・実装例を webfetch / context7 で。URLと引用付き、判断なし。
    context7に無い一般web（issue・blog・changelog）は websearch、
    コード例は webfetch（grep.app の URL を直接）にフォールバック）
  - **モデル**: 割当は config の割当表で決まる（既定は無料枠）。枠切れ・遅いときは
    課金枠のモデルに手動切替できる（割当表を書き換えて
    `bun scripts/gen-agents.ts` して再起動）
  - 独立した問いなら `graphhopper_invoke` で2体を**並列**に呼び、メインが統合する（discover fan-outと同型。
    1つの応答で2件をまとめて呼ぶ。`execute` の中ではない）
  - 外部問いが内部findingsに依存するなら**直列**にする（researcherで対象ライブラリ・版を
    特定してからlibrarianにdocを引かせる。逆順・同時投げは版ズレの温床）
  - researcherは外部調査を自分でやらずlibrarian委譲を提案し、librarianは判断を含めない（境界の二重化）
- **source編集は `hash` → `edit` のレシピで回す**（hash検証付き。素のedit/writeはフォールバック）。
  `edit` の拒否は throw なので、**編集ごとに捕まえて「適用済み」と「失敗」を返す**
  （途中まで適用された状態を取り違えない）。複数ファイルを1バッチで直せる:

  ```js
  // recipe: edit（implementing。execute に貼る）
  const edits = [
    { filePath: "src/a.ts", oldString: "…", newString: "…" },
    { filePath: "src/b.ts", oldString: "…", newString: "…" },
  ];
  const applied = [];
  for (const e of edits) {
    try {
      const h = await tools.graphhopper_hash({ filePath: e.filePath });
      const r = await tools.graphhopper_edit({
        filePath: e.filePath,
        expectedHash: h.sha1,
        oldString: e.oldString,
        newString: e.newString,
      });
      // graphhopper_edit は output スキーマ無し＝文字列が返る。no-goal 時だけ error 文字列
      if (typeof r === "string" && r.startsWith("error:")) throw new Error(r);
      applied.push(e.filePath);
    } catch (err) {
      return { applied, failed: { filePath: e.filePath, reason: String(err?.message ?? err) } };
    }
  }
  return { applied };
  ```

  - 同じファイルを続けて編集するときは、レシピのループが編集ごとに `hash` を取り直すので、
    そのまま edits に並べてよい（ループの外で何か足す必要は無い）
  - `failed` が返ったら applied の範囲だけ効いている。原因（hash 不一致＝別の変更が入った／
    oldString が複数一致）を直して残りを再実行する
  - `reason` が `no active goal` のときは、goal 外の作業なのでそのファイルだけ素の edit に落としてよい
- **進捗タスクの完了申告（`graphhopper_todo`）**: 進捗タスクは任意の道具。使うなら
  `action: "add"` で自分で足す（決定記録からは作られない。保存先は `.graphhopper/todos/<goalId>.json`）。
  タスクを1つ終えるたびに `graphhopper_todo(action: "done", id: "tN")` で申告する。
  進行中は `action: "start"`、やらないと判断したものは `action: "cancel"` ＋`reason` 必須、
  一覧は `action: "list"`。
  **足したタスクに未完了（pending / in_progress）が1件でも残ると polish へ遷移できない**
  （eval_cmd が pass しても同じ。ゲート拒否メッセージに残りタスクが列挙される）。
  タスクを足したなら、polish へ進む**前に**全部を completed か cancelled にしておくこと
  （1 件も足していなければ、この手順は要らない）
- **eval_cmd を必ず設定する**（`graphhopper_set_eval`）。fail_streak は idle の eval だけが機械カウントする。
  自己申告のツールは無い。eval_cmd が無い goal では詰まりの検知
  （oracle への相談）が自動では起動しない。テスト手段が無い goal は `cmd: "true"` を設定し、
  詰まったと自分で判断したら `graphhopper_invoke(graphhopper-oracle)` を手動で呼ぶ。進捗メモは会話・log に残す
- **速い層（任意・opt-in）**: `.graphhopper/config.json` に `eval_fast_cmd`（例: `./node_modules/.bin/tsc --noEmit`）を置くと、implementing / polish の `graphhopper_edit` の直後に 1 回走り、編集応答の末尾に結果が付く（既定 15 秒で打ち切り。設定で延ばせない）。
  - `fast_eval: PASS (<cmd>)` 成功 / `fast_eval: FAIL (<cmd>)` は出力末尾 12 行つき / `fast_eval: TIMEOUT (<cmd>)` は 15 秒超え（コマンドを軽くするか `eval_fast_cmd` を外す）/ `fast_eval: error (...)` は実行自体に失敗（参考情報なので編集は成功のまま）
  - 数秒で終わる型/lint だけを入れ、遅いテストは入れない。合否・fail_streak・自動遷移は idle の eval_cmd だけが決める（参考情報）
  - 走るのは `graphhopper_edit` だけ。素の edit/write では型エラーがあっても次の idle の eval_cmd まで検出されない。
- **evalは自動**: eval_cmd設定後はターン終了ごとにidle evalが走る。遷移しない場合は `graphhopper_status` で phase と eval_cmd を確認する（goal切替でeval_cmdは消える。start白紙が仕様）
  - `ok: false` が続き `fail_streak` が `stuck_threshold`（既定2）に達すると `escalate: true` が返る
    （同じ判定の `escalate` が idle の eval 失敗文に追記される）
  - `escalate: true` が返ったら `graphhopper_invoke(agent: "graphhopper-oracle")` に相談する。これまでの
    失敗試行（何を試して何が起きたか）を渡し、助言を受けて別のアプローチで再試行する
  - 同一goal内の2回目以降のoracle相談も `graphhopper_invoke` を再度呼ぶ（invoke に session 継続は無い）。
    prompt には前回の質問・助言の結論（採用/棄却した案）・現在の失敗ログを要約して渡す
  - **これはrouter gate（diffサイズ）とは別軸のタイミング判断**——無条件で毎回 oracle を呼ぶのではなく、
    本当に詰まった時だけ上位モデルのコストを払う graph engineering の分岐点
  - stuck 信号は fail 系 1 つ＋進捗停滞系 2 つの計 3 系統。優先順位は fail_streak → 停滞系。
    停滞系（`stuck:`）は同じ理由なら 1 回だけ通知され（`noteStuckNotified`）、fail_streak の
    `escalate:` は毎回出る。知らせ方は 1 経路: idle の **eval 失敗文**に追記される。
    行名は `escalate: …`（fail_streak）と `stuck: …`（停滞系）。eval が pass している間は出ない
    （pass なら polish へ進むので要らない）。
    3 系統の内訳:
    - `fail_streak`（連続失敗。phase 遷移・resume でリセット）
    - 同一ファイル再編集（`stuck_edit_repeat` 既定5連。別ファイル・eval pass でリセット＝進捗停滞系）
    - diff 停滞（`stuck_diff_stall` 既定4。進捗キー＝差分の指紋＋eval 合否が変わらない idle の連続。
      差分変化・eval pass でリセット＝進捗停滞系）
    例外: eval 失敗で `max_eval_fails` に達した giveUp が先に処理され、
    そのときは escalate/stuck を出さずに goal を pause する。
  - 連続失敗が `max_eval_fails`（既定6）に達すると相談ではなく goal が pause する（giveUp）。修正して resume せよ。
    この停止も自動停止の回数（`loop_stop_max` 既定3）に数える。何も変えずに resume すると、次の判定で
    同じ進捗キーを見て 1 ターンでまた止まる（`guard_pause` の reason は `stuck_again`）。
- 全タスクを completed か cancelled にしたら、refs/verifier.md の `recipe: start` を実行する
  （route の測定は `verify` の start がレシピの中で行う。単独で先に呼ぶ必要はない）
- goal start時に初期汚れ（前goal未コミット分）を自動snapshotし、遷移判定は実効diff（測定－初期値）で行う。
  statusの `initial_dirt` で確認可。実効0時は「未実装」と断定せず `verify({mode:"start"})` で手動確認も可
