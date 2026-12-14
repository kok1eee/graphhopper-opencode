## Gotchas

- **live-docs-first**: 版依存の主張（SDK API・MCP仕様・外部CLI挙動・言語仕様の版差）は
  推測で書かず、context7 / 公式docで裏付けてから書く・直す。裏が取れない版詳細は
  「版未確認」と明記する（typesafe SKILL.mdの作法）
- **コード探索のtier**: 意味・構造 → graft（入口）→ LSP（点照会: file＋line特定済みの定義・参照・hover・診断のみ）→ ast-grep（構造パターン: `ast-grep -p '<pattern>' <path>` / `ast-grep --rule rule.yaml`）。リテラル・設定キー・1ファイル内 → path を指定した rg / native grep（広い探索だけ graft を要求される。`.` は絞りに数えない）。plain grep・findは使わない。graftの絞り込み前にlsp_workspace_symbolsを投げない（版ズレ・ノイズの温床）
- **`sg` は使わない**: macOSではast-grepのshimだが、Linux（Amazon Linux等）では newgrp へのsymlink＝「別グループで任意コマンド実行」。canonical名 `ast-grep` のみ使う（allowlistはsgをdeny済み）
- **tgrepはtier外の逃走経路**: 表現力は rg と同じで、利点は巨大repoでの速度のみ。通常は rg で足りる。どうしても遅い巨大repoでのみ、自分で `tgrep index .` または `tgrep serve .` を立てて `tgrep search` を使う（index/serve は状態変更のため allowlist では deny＝BYOS。stale index は取りこぼしの原因になるので更新に注意）
- **書き換え系フラグは禁止**: `ast-grep --update-all` / `ast-grep -U`、`ruff --fix` / `ruff format`、`pyright --createstub` はsubagent read-only不変条件のためdeny。使わない
- **診断クリーンをdriftなしの根拠にしない**: 挙動driftは診断に出ない。診断は補助証拠
- **言語版ガード（verifier共通の誤検知止め）**: 構文・APIの指摘前に requires-python / .python-version / toolchain の版を必ず確認する。Python 3.14+ では PEP 758 により括弧なし except（`except A, B:`）は有効な構文であり、版が 3.14+ なら指摘しない（警告が出る場合のみ言及）。版不明・3.13以前なら従来通り指摘してよい

- **designing中に無理にEdit/Writeしようとしてエラーになったら**: 合意が先という合図。ユーザーに質問して答えを得て、決定記録（決めたこと／やらないこと／完了の確かめ方）を埋めてから implementing へ遷移する
- **designing終了後に決定記録を書き直そうとしてエラーになったら**: 仕様変更や見落としがあっても 決定記録自体は書き換えない。`.graphhopper/plans/<goal-id>.log.md` に決定の経緯・棄却した代替案を追記する（決定記録はverifierのdrift検出アンカーなので不変を保つ）
- **質問せずに implementing に飛ばない**: designing は合意を取る段階。調べて分かることは調べ、残った判断をユーザーに聞いて答えを待つ。推測で決定記録を埋めて進めると、実装後の verify が「合意との照合」で意味を失う
- **route=polishなのに「念のため」でverifier fan-outを省略しない**: verify の start が測る route 判定はコード側の機械測定で、polish のときだけ fan-out が走る（合議を毎回は走らせない代わりに、この検証で担保する）
- **simplify の diff を inline で subagent に渡さない**: main context を汚す。`graphhopper_diff_stash` の返却pathで渡す（verifierと共用。agent は shell ツール不可なので自分で diff は取れない）
- **route=advisor なのに simplify を実行しない**: simplify は route=polish（大diff）のときだけの条件分岐 node。advisor（小diff）ではスキップが正しい。逆に polish で飛ばすのも禁止（レシピは `verify({mode:"start"})` の `simplify` で分岐する）
- **1 goal 1 driver**: 自動継続（idle 注入・cascade 切替）は bind したセッションだけが受ける（二重駆動防止）。
  別セッションへ移すときは `graphhopper_handoff` で書き出すか、session_id を指定して resume で bind し直す
- **非法遷移は拒否される**: designing→implementing→polish→done のみ（polish→implementing巻き戻し可）。
  特に `setPhase(done)` の直指定は不可（doneはverifier clean後のcompleteのみ）
- **simplify で critical を自動適用して設計を変えない**: interface / signature / 公開 API の振る舞いを変える提案は high 扱いで人間に提示。勝手に直すと design レベルの変更になる
- **simplify 適用後に eval_cmd を再実行しないで verifier に進まない**: critical 適用でコードが再変更されている。`recipe: tail` の `verify({mode:"finish"})` が内部で eval_cmd を回すので、`failed`/`timeout` でないことを見てから verifier に進む（`unset`＝eval_cmd 未設定でも verifier は走るが、診断の不在を clean の根拠にしない）
- **route=advisorだからverifier呼び出し自体を省略しない**: 「小diffだから自分で見れば十分」は禁止。`graphhopper_verify` は結果が空だと記録を機械的に拒否する（self-graded完了防止のゲート）ので、必ず `graphhopper_verify` を1回呼んで記録まで済ませる。`graphhopper_invoke` で自前の results を作ると3指紋の照合をすり抜けるため、`verify` 自体が壊れている場合の例外に限る
- **verifier fan-outへの指示を「重大な問題だけ報告」にしない**: 全件報告→機械集約が正しい順序（保守的な指示は再現率を落とす）。`results` に詰めるのは各角度の `level` そのまま（キーは `lens`/`level`/`target`/`model`/`severity`/`prior`。持ち越した角度の `prior` は verify が付けるのでそのまま渡す。`charter`・`verdict`・`note` は存在しない）。メインの裁量でdriftを握り潰さない（集約ルールがコード側にあるため握り潰せない）
- **`graphhopper_verify` の前提を飛ばさない**: 退避diff・診断・現在のdiffの指紋が3つ揃わないと throw する（design g-mwiocibp）。verify が診断と退避を内部で取り直す（simplify 適用後も `finish` を呼べばよい）
- **eval_cmd を設定せずに実装しない**: 未設定だと fail_streak が 0 のまま止まり、詰まっていても oracle への相談が起動しない。`graphhopper_set_eval` を最初に 1 度設定する（自己申告のツールは無い。設計は refs/implementing.md）
- **escalate: trueが出たのに自力でもう一度だけ試そうとしない**: 閾値はコード側の機械カウント。無視して回すと同じ失敗を繰り返すだけになりがちなので、必ずoracleに相談してから再試行する

- **モデル割当を変えたら opencode 再起動**: 実行中セッションのagent→モデル束縛は古いまま残る（`task()`は初回解決を維持し、config変更が伝播しない実証あり）。プロセスを立て直せば同じセッションを再開してよい（再起動せず resume を続けても直らない）。`graphhopper_invoke` と `graphhopper_verify` は毎回configを読み直すため新割当が効く。subagent呼び出しはinvoke系を優先し、fan-out前は最初に1件だけ投げてDBでモデルを確認せよ

- **config直書きはtmp+renameでatomicに**: `graphhopper.json` を直接dumpで書き換えると、同時刻のconfig読み出しとraceして壊れJSON→全agentモデル欠落→子が親mainを継承する。書換えは必ずtmp＋renameで行う
