# arena — designing で複数の設計案を並列生成し、採点→graft で 1 本に統合する

1 案に固定したくない設計判断（複数の妥当な形があるとき）で使う任意の手順。pstack の `arena` を設計案向けに縮小したもの。コード候補の並列生成や UI プロトタイプ比較は対象外。

- 使う場面: designing で、設計の骨格（決めたこと／やらないこと／完了の確かめ方）に複数の案があり、1 回目の案で固定したくないとき。
- 使わない場面: ユーザーとの合意で形が 1 つに決まっているとき、小さい修正、調査だけのとき。
- 採点役: `graphhopper-advisor`（読み取り専用）。最終選択と graft はメインが行う。
- 候補数: 既定 N=3（同一モデル）。4 本以上にするとき、または `graphhopper_invoke` の `model` で既定にないモデルへ格上げするときは、SKILL.md「ユーザーの承認が要るもの」の『既定を超える fan-out の本数、または既定にないモデルへの格上げ』に当たるので、ユーザーに聞いて承認を得る。
- タイムアウト: arena の既定は 240 秒（cross-judge で呼ぶ advisor も既定 240 秒。上限 600 秒）。足りなければ `timeoutMs` で延ばす。`graphhopper_invoke` は throw せず、エラーや時間切れは結果文字列の `[invoke: timedOut …]` や `error:` 行で返る。

## 1. Frame（先に決める）

候補に渡すブリーフと、選ぶための評価基準（rubric）を先に決める。候補には rubric を見せない（見せると基準に寄せてくる）。rubric は採点役とメインだけが使う。

- 成果物: この goal の決定記録（`.graphhopper/plans/<goal>.md`）のドラフト。
- 評価基準（3〜6 個、具体的で採点できるもの。例）:
  - 決定記録の 3 見出し・「一言で」「誰が・どの場面で」が埋まり、各判断に「削ると」と守り手タグがあるか
  - ユーザーとの合意（意図ログ）と矛盾しないか
  - repo の一次情報（ファイル・テスト・既存の仕組み）に裏付けられているか
  - スコープが最小で、既存の仕組みを再利用しているか
  - 実装・検証の手順が具体的で実行可能か
- ブリーフ（全候補に同じ文面）: goal の題、意図ログの path、既存の決定記録の path（あれば）、関連するファイルの path、制約（触ってはいけないもの・スコープ外）。長くしない（`graphhopper_invoke` の prompt 上限は 12000 文字）。

## 2. Fan out（並列生成）

`execute` の中で `graphhopper_invoke` を N 並列に呼ぶ（`delayMs` で 5 秒ずつ起動をずらして herd を避ける。`delayMs` は起動前の待ちで `timeoutMs` とは別枠）。候補は読み取り専用の `graphhopper-arena`。各候補の出力（決定記録のドラフト＋却下した代替案）を、メインが write ツールで `.graphhopper/plans/<goal>.arena/candidate-N.md` に保存する（designing 中も plans 配下は書ける。write ツールが親ディレクトリを作る）。

```js
// recipe: fan-out（execute に貼る。goal と brief を埋める）
const goal = "<goal-id>";
const brief = [
  "goal: <題>",
  "意図ログ: .graphhopper/plans/" + goal + ".intent.md",
  "既存の決定記録: .graphhopper/plans/" + goal + ".md",
  "関連ファイル: <path>",
  "制約: <スコープ外・触ってはいけないもの>",
].join("\n");
const calls = [0, 1, 2].map((i) =>
  tools.graphhopper_invoke({
    agent: "graphhopper-arena",
    prompt: brief,
    delayMs: i * 5000,
  }),
);
const settled = await Promise.allSettled(calls);
return settled.map((r, i) => ({
  candidate: i + 1,
  ok: r.status === "fulfilled",
  text: r.status === "fulfilled" ? r.value : String(r.reason),
}));
```

返ってきた本文を 1 候補ずつ `.graphhopper/plans/<goal>.arena/candidate-1.md` … に書く。`ok: false`・空・`[invoke: timedOut` を含む候補は使わず N-1 で進めて欠落を記録する（同じブリーフで 1 回だけ再実行してもよい）。`Promise.allSettled` を使い、1 候補の失敗で他の候補の結果を失わない。

## 3. Cross-judge（別の目で採点）

`graphhopper-advisor` に rubric と候補ファイルの path を渡し、基準ごとに採点させ、推奨ベースを返させる（下の recipe の rubric は Frame で決めた内容に置き換える）。候補の本文を prompt に貼らず、path を読ませる（prompt 上限対策）。

```js
// recipe: cross-judge（execute に貼る）
const goal = "<goal-id>";
const rubric = [
  "1. 決定記録の 3 見出しと守り手タグがあるか",
  "2. ユーザーの合意と矛盾しないか",
  "3. repo の一次情報に裏付けられているか",
  "4. スコープが最小で既存を再利用しているか",
  "5. 実装・検証の手順が具体的で実行可能か",
].join("\n");
const r = await tools.graphhopper_invoke({
  agent: "graphhopper-advisor",
  prompt: [
    "designing の設計案 arena の採点役。候補を Read で全部読み、下の基準ごとに 1〜5 点で採点し、推奨ベースを 1 つ選べ。",
    "rubric:\n" + rubric,
    "候補:",
    `.graphhopper/plans/${goal}.arena/candidate-1.md`,
    `.graphhopper/plans/${goal}.arena/candidate-2.md`,
    `.graphhopper/plans/${goal}.arena/candidate-3.md`,
    "出力: 基準ごとの点数表 → 推奨ベース（path）と理由 → 負け候補から取り込む価値のある点（1〜2 個ずつ）。",
  ].join("\n"),
});
return r;
```

## 4. Pick a base（メインが選ぶ）

メインが全候補を端から端まで読み、rubric の基準ごとに採点してベースを選ぶ（雰囲気で選ばない）。advisor の推奨と一致すれば採用。不一致なら両方の理由を読み、どちらが rubric に忠実かを判断する。同点ならスコープが最小で既存の仕組みを再利用している方（rubric の『スコープが最小で既存を再利用』の基準に揃える）を選ぶ。

- 全候補が同じ形に収束した → それが合意。そのまま採用し、graft は不要。
- 候補が大きく割れた → Frame が曖昧だった。Frame に戻ってブリーフを直し、1 回だけやり直す（割れた案を平均して混ぜない）。

## 5. Graft（良いとこ取り）

負け候補を 1 回ずつ見直し、ベースに取り込む価値のある点を 1〜2 個ずつ選んで手で取り込む（大半を貼り付けない）。1 つの筋の通った設計になるよう、ベースの言葉と構造に合わせて書き直す。

## 6. 記録と検証

- 最終的な決定記録を `.graphhopper/plans/<goal>.md` に書く（候補のコピーではなく、graft 後の統合版）。
- `.graphhopper/plans/<goal>.log.md` に合成メモを 1 ブロック残す: 採用ベースと理由、advisor の推奨（一致/不一致と判断）、候補ごとの採点、graft 元と取り込んだ点、却下した点、収束/断絶、欠落した候補。
- その後の designing（ユーザーへの確認・implementing 遷移）と検証は通常どおり（verifier の agreement が決定記録と意図ログを照合する）。
- 候補ファイル（`.graphhopper/plans/<goal>.arena/`）は作業用の証跡で、決定記録ではない。実装に合わせて書き換えない。

## 注意

- 候補は rubric を見ていないので、点数の低い候補にも独自の良い案が含まれることがある。採点だけで切り捨てず、Graft で拾う。
- 候補の出力をそのまま決定記録にしない（候補は事実確認を誤ることがある。メインが一次情報で裏付ける）。
- 並列呼び出しは課金・レートの影響を受ける。時間切れ・エラーは隠さず記録する。
