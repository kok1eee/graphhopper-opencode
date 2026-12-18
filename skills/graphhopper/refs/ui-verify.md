# ui-verify — アプリを実走して証拠を残す（UI 変更の verify）

UI・アプリ表示の変更を含む goal は、**実際にアプリを動かした証拠**を残してから `recipe: tail`（verify → complete）へ進む。テストが通っても画面が壊れていれば意味がないため、テストの代わりではなく追加で行う。

## いつ必須か（確認手順）

1. プロジェクトの `.graphhopper/config.json` に `ui_verify.globs` を置く（例: `{"ui_verify": {"globs": ["src/**/*.tsx", "src/**/*.css"]}}`）。空・未設定ならこの手順は何も要求されない。
2. `graphhopper_verify({ mode: "start" })`（auto でも可）を呼び、返り値に **`ui: true`** があれば本手順が必要（start / auto / finish の出力に、UI 変更時だけ付く）。
3. design の「完了の確かめ方」に `実走: <画面>`（または画面・操作の確認）があるときも同じ。

証拠が無いと `complete` は `ui_verify` ゲートで拒否される。回避は `force: true`（人間の判断）か、config の `gates.ui_verify: "observe"`（記録して通す）。

## 手順

1. **起動方法と入口を確かめる** — プロジェクトの `AGENTS.md`・README・`package.json` の scripts から、起動コマンド・URL・テストデータ（fixture かログイン不要の入口）を読む。書いていなければ調べて 1 行特定する。起動できない場合は手順 5 へ。
2. **アプリを起動する** — dev サーバー等をバックグラウンドで起動する（例: `bun run dev`）。表示 URL を控える。
3. **変更した画面を操作する** — chrome-devtools MCP を headless / isolated で使う（`autoConnect`・個人プロファイル・ログイン済みブラウザは使わない）。
   - 変更点の**正常系**を 1 回（変更した操作・表示を実際にたどる）
   - **異常系**を 1 回（空・不正入力・権限なしなど、変更が関わる失敗系）
4. **証拠を残す**
   - スクリーンショットを `.graphhopper/tmp/ui-<goal>/` に 1 枚以上保存する（png / jpg / jpeg / webp / gif。名前は `<画面>-<正常|異常>.png` など）。
   - `.graphhopper/plans/<goal>.log.md` に、`ui-<goal>` を含む 1 行で結果を書く。例:
     `- ui-<goal>: 正常系 ログイン後に一覧表示 OK（tmp/ui-<goal>/list-normal.png）/ 異常系 空メールでエラー表示 OK（list-error.png）`
5. **起動できないとき** — 試したコマンド・エラー・未確認の範囲を `.log.md` に書く。省略して完了するかは人間が判断し、`force: true` を使う（黙って省略しない）。

## 完了後に見るもの

- `graphhopper_verify` の角度 `ui-evidence`（`ANGLES` 一覧にあり、選ぶ役が UI 変更で選べる。`add` で明示追加も可）が、画像と log を見て「変更した画面の正常系・異常系を確かに確認したか」「テストだけの合格を実走の代わりにしていないか」を確認する。
- スクリーンショットは `.graphhopper/tmp/` 配下（git 追跡外）なので commit には乗らない。残したい場合は別途保存する。
