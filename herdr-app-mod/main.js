// graphhopper board — Herdr アプリの mod。ctrl-alt-g で開く。
// 全リポジトリの .graphhopper/ を src/board/cli.ts に読ませ、その JSON を描くだけ。
// 読み取り専用。変えるのは「スペースへ」（そのリポジトリのスペースを選ぶ／無ければ作る）だけ。

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, run, spaces, props, closeOverlay, checking, settings, window, home } from "herdr";

const REPO = "/Users/tazawa-masayoshi/Documents/personal-dev/graphhopper-opencode";
const CLI = `${REPO}/src/board/cli.ts`;
const DETAIL_WIDTH = 100;

const PHASES = ["designing", "implementing", "polish", "done"];

const shortModel = (m) => (m && m.includes("/") ? m.slice(m.indexOf("/") + 1) : m ?? "");

/** 帯は構造化データで描くので、テキスト側の同じ節は落とす */
function withoutFlow(lines) {
  const i = lines.indexOf("## ワークフロー");
  if (i < 0) return lines;
  const j = lines.findIndex((l, k) => k > i && l.startsWith("## "));
  return [...lines.slice(0, i), ...lines.slice(j < 0 ? lines.length : j)];
}

function flowSummary(f) {
  const parts = [];
  if (f.verifyRounds) parts.push(`検証 ${f.verifyRounds} 回${f.driftRounds ? `（要修正 ${f.driftRounds}）` : ""}`);
  if (f.attempts) parts.push(`attempt ${f.attempts} 回${f.evalFails ? `（eval 失敗 ${f.evalFails}）` : ""}`);
  if (f.route) parts.push(`route ${f.route.route}（${f.route.diffLines} 行）`);
  if (f.consulted) parts.push(`相談 ${f.consulted} 回`);
  return parts.join("・");
}

function statusColor(t, label) {
  if (label === "進行中") return t.working;
  if (label === "完了") return t.done;
  if (label === "停止(古)") return t.ansi1;
  return t.blocked;
}

/** ワークフローの帯と、コーダー・検証の表 */
function flowView(f, goal, t) {
  const cur = f.current ?? (goal?.status === "done" ? "done" : null);
  const at = PHASES.indexOf(cur);
  const chips = [];
  PHASES.forEach((p, i) => {
    const on = p === cur;
    const past = at >= 0 && i < at;
    chips.push(
      div()
        .px(6)
        .py(2)
        .rounded(5)
        .text_size(11)
        .text_color(on ? t.accent_foreground : past ? t.muted : t.dim)
        .when(on, (el) => el.bg(t.accent).font_semibold())
        .child(p),
    );
    if (i < PHASES.length - 1) chips.push(div().text_size(11).text_color(t.dim).child("→"));
  });
  const rows = [h_flex().gap(4).items_center().children(chips)];
  const sum = flowSummary(f);
  if (sum) rows.push(div().text_size(11).text_color(t.dim).child(sum));
  if (f.coder.length) {
    rows.push(
      h_flex()
        .gap(8)
        .text_size(11)
        .text_color(t.muted)
        .child(div().w(56).text_color(t.dim).child("コーダー"))
        .child(f.coder.map((c) => `${c.phase} ${shortModel(c.model)}`).join(" / ")),
    );
  }
  if (f.verifier.length) {
    rows.push(
      h_flex()
        .gap(8)
        .text_size(11)
        .text_color(t.muted)
        .child(div().w(56).text_color(t.dim).child("検証"))
        .child(
          h_flex().gap(10).children(
            f.verifier.map((v) =>
              h_flex()
                .gap(4)
                .items_center()
                .child(div().text_color(v.level === "drift" ? t.blocked : v.level === "clean" ? t.done : t.dim).child(v.lens))
                .child(div().text_color(t.dim).child(shortModel(v.model) || v.level)),
            ),
          ),
        ),
    );
  }
  return v_flex().gap(4).flex_none().children(rows);
}

export default class GraphhopperBoard extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.detail = null;
    this.detailKey = null;
    this.at = 0;
    this.showDone = false;
    this.loading = false;
    this.confirmArchive = false;
    this.notice = "";
    this.handle = cx.focus_handle();
    this.bun = null;
    if (checking()) return;
    this.resolveBun(cx);
    cx.timer.every(60_000, (cx2) => {
      if (this.bun && window()?.visible !== false) this.load(cx2);
    });
  }

  /** GUI アプリの PATH に bun があるとは限らないので、ログインシェルと候補から探す */
  resolveBun(cx) {
    cx.spawn(async (cx2) => {
      const candidates = [];
      try {
        const r = await exec("sh", ["-lc", "command -v bun"], { timeout: 10_000 });
        if (r.code === 0) candidates.push(r.stdout.trim().split("\n").pop());
      } catch {}
      candidates.push(`${home()}/.local/share/mise/shims/bun`, "/opt/homebrew/bin/bun", "/usr/local/bin/bun");
      for (const c of candidates.filter(Boolean)) {
        try {
          if ((await exec(c, ["--version"], { timeout: 10_000 })).code === 0) {
            this.bun = c;
            break;
          }
        } catch {}
      }
      if (!this.bun) this.error = "bun が見つかりません（ログインシェルの PATH・mise の shims・/opt/homebrew/bin を試しました）";
      cx2.notify();
      if (this.bun) this.load(cx2);
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  goals() {
    const all = this.data?.goals ?? [];
    return this.showDone ? all : all.filter((g) => g.status !== "done");
  }

  load(cx) {
    // 連打・タイマーの重なりで exec を積まない（1 本だけ走らせる）
    if (!this.bun || this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx2) => {
      try {
        const r = await exec(this.bun, [CLI, "list"], { cwd: REPO, timeout: 20_000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "").trim() || `exit ${r.code}`);
        this.data = JSON.parse(r.stdout);
        this.error = null;
        this.at = Math.min(this.at, Math.max(0, this.goals().length - 1));
        // 詳細を開いたまま更新したら、その goal を引き直す
        if (this.detailKey) this.loadDetail(this.detailGoal(), cx2);
      } catch (e) {
        // 一度読めていれば、古い一覧を残したまま理由だけ出す（詳細の本文は消さない）
        this.error = `${e?.message ?? e}`.slice(0, 400);
      } finally {
        this.loading = false;
        cx2.notify();
      }
    });
  }

  detailGoal() {
    return (this.data?.goals ?? []).find((g) => `${g.repo}\0${g.id}` === this.detailKey) ?? null;
  }

  openDetail(g, cx) {
    this.detailKey = `${g.repo}\0${g.id}`;
    this.detail = null;
    this.confirmArchive = false;
    this.notice = "";
    this.loadDetail(g, cx);
  }

  loadDetail(g, cx) {
    if (!g || !this.bun) return;
    const key = `${g.repo}\0${g.id}`;
    cx.spawn(async (cx2) => {
      let next = null;
      let failure = null;
      try {
        const r = await exec(this.bun, [CLI, "detail", g.repo, g.id, String(DETAIL_WIDTH)], { cwd: REPO, timeout: 20_000 });
        const d = r.code === 0 ? JSON.parse(r.stdout) : null;
        if (!d) throw new Error((r.stderr || r.stdout || "").trim() || `exit ${r.code}`);
        next = d.error ? { lines: [`(${d.error})`] } : { lines: d.lines, flow: d.flow };
      } catch (e) {
        failure = `詳細を読めませんでした: ${e?.message ?? e}`;
      }
      // 待っている間に別の goal を開いていたら、古い応答は捨てる
      if (this.detailKey !== key) return;
      if (failure) {
        // 読めていた本文は消さず、理由だけ出す
        if (this.detail) this.error = failure;
        else this.detail = { lines: [`(${failure})`] };
      } else {
        this.error = null;
        this.detail = next;
      }
      cx2.notify();
    });
  }

  /** goals.json から外して plans/todos を archive へ移す（CLI が実体） */
  archiveGoal(g, cx) {
    if (!g || !this.bun) return;
    this.confirmArchive = false;
    cx.spawn(async (cx2) => {
      try {
        const r = await exec(this.bun, [CLI, "archive", g.repo, g.id], { cwd: REPO, timeout: 20_000 });
        const d = r.code === 0 ? JSON.parse(r.stdout) : null;
        if (!d) throw new Error((r.stderr || r.stdout || "").trim() || `exit ${r.code}`);
        if (!d.ok) throw new Error(d.reason ?? "理由不明");
        this.notice = `${g.repoName} の ${g.id} を archive へ移しました`;
        this.detailKey = null;
        this.detail = null;
        // 一覧はすぐ実物から外す（読み込み中でも古い行を残さない）
        if (this.data) this.data = { ...this.data, goals: this.data.goals.filter((x) => x.id !== g.id || x.repo !== g.repo) };
        this.load(cx2);
      } catch (e) {
        this.error = `片付けられませんでした: ${e?.message ?? e}`;
      }
      cx2.notify();
    });
  }

  /** そのリポジトリのスペースへ。無ければシェル 1 枚で作る */
  openSpace(g) {
    if (!g) return;
    const mine = spaces().find((s) => s.folder === g.repo);
    this.close();
    if (mine) run("space.select", { id: mine.id });
    else run("space.new", { name: g.repoName, folder: g.repo, focus: true });
  }

  render(cx) {
    const t = theme();
    const goals = this.goals();
    this.at = Math.max(0, Math.min(this.at, goals.length - 1));
    const g = goals[this.at];
    const mono = settings().font_family ?? "JetBrains Mono";
    const inDetail = Boolean(this.detailKey);
    // 詳細では表示中の goal、一覧では選択中の行を対象にする
    const cur = inDetail ? this.detailGoal() : g;

    const button = (label, on, color) =>
      h_flex()
        .px(8)
        .py(3)
        .rounded(6)
        .text_size(12)
        .text_color(color ?? t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(on)
        .child(label);

    const head = h_flex()
      .items_center()
      .gap(10)
      .flex_none()
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("graphhopper board"))
      .child(
        div()
          .text_size(12)
          .text_color(t.dim)
          .child(`${goals.length} goals / ${this.data?.repos ?? "?"} repos${this.showDone ? " / 完了も表示" : ""}`),
      )
      .when(this.loading, (el) => el.child(div().text_size(12).text_color(t.dim).child("読み込み中…")))
      .child(div().flex_1())
      .when(inDetail, (el) => el.child(button("← 一覧へ", (_e, cx2) => {
        this.detailKey = null;
        this.detail = null;
        cx2.notify();
      })))
      .when(Boolean(cur), (el) => el.child(button("スペースへ", () => this.openSpace(cur))))
      .when(Boolean(cur) && cur.status !== "active", (el) =>
        el.child(
          button("archive へ", (_e, cx2) => {
            this.confirmArchive = true;
            cx2.notify();
          }, t.blocked),
        ),
      )
      .child(button("更新", (_e, cx2) => this.load(cx2)))
      .child(button("閉じる", () => this.close()));

    const row = (x, i) => {
      const on = i === this.at && !inDetail;
      return h_flex()
        .id(`gh-${x.repo}-${x.id}`)
        .h(30)
        .px(8)
        .rounded(6)
        .gap(8)
        .items_center()
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx2) => {
          this.at = i;
          this.openDetail(x, cx2);
        })
        .child(div().w(64).flex_none().text_size(12).text_color(statusColor(t, x.label)).child(x.label))
        .child(div().w(150).flex_none().text_size(12).truncate().text_color(t.muted).child(x.repoName))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(x.title))
        .when(Boolean(x.phase), (el) => el.child(div().w(90).flex_none().text_size(11).truncate().text_color(t.dim).child(x.phase)))
        .when(Boolean(x.verify && x.verify.drift > 0), (el) =>
          el.child(div().text_size(11).text_color(t.blocked).child(`要修正 ${x.verify.drift}`)),
        )
        .child(div().w(70).flex_none().text_right().text_size(11).text_color(t.dim).child(x.when));
    };

    const body = inDetail
      ? v_flex()
          .id("gh-detail")
          .flex_1()
          .min_h(0)
          .gap(6)
          .when(Boolean(this.detail?.flow), (el) => el.child(flowView(this.detail.flow, this.detailGoal(), t)))
          .child(
            v_flex()
              .flex_1()
              .min_h(0)
              .overflow_y_scrollbar()
              .font_family(mono)
              .text_size(12)
              .text_color(t.foreground)
              .child(this.detail ? withoutFlow(this.detail.lines).join("\n") : "読み込み中…"),
          )
      : v_flex()
          .id("gh-list")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .children(goals.length ? goals.map(row) : [div().p(10).text_size(12).text_color(t.dim).child("該当する goal がありません（d で完了も表示）")]);

    const footer = this.confirmArchive
      ? h_flex()
          .flex_none()
          .gap(10)
          .items_center()
          .text_size(11.5)
          .text_color(t.foreground)
          .child(div().flex_1().child("本当に archive へ移しますか？（plans・todos は archive/ へ移り、history は残ります）"))
          .child(button("やめる", (_e, cx2) => {
            this.confirmArchive = false;
            cx2.notify();
          }))
          .child(button("はい", (_e, cx2) => this.archiveGoal(cur, cx2), t.blocked))
      : h_flex()
          .flex_none()
          .gap(12)
          .items_center()
          .text_size(11)
          .text_color(t.dim)
          .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
          .when(!this.error && Boolean(this.notice), (el) => el.child(div().text_color(t.accent).child(this.notice)))
          .when(!this.error && Boolean(this.data?.errors?.length), (el) =>
            el.child(div().child(`読めない記録 ${this.data.errors.length} 件（例: ${this.data.errors[0]}）`)))
          .child(div().flex_1())
          .child(div().child("↑↓ 移動 / Enter 詳細 / o スペースへ / d 完了表示 / r 更新 / Esc 閉じる"));

    return v_flex()
      .id("gh-board")
      .track_focus(this.handle)
      .size_full()
      .p(14)
      .gap(8)
      .bg(t.popover)
      .text_size(12.5)
      .on_key_down((e, cx2) => {
        const k = e.key;
        if (k === "escape") {
          if (this.confirmArchive) this.confirmArchive = false;
          else if (inDetail) {
            this.detailKey = null;
            this.detail = null;
          } else {
            this.close();
          }
        } else if (k === "down" || k === "j") this.at = Math.min(goals.length - 1, this.at + 1);
        else if (k === "up" || k === "k") this.at = Math.max(0, this.at - 1);
        else if (k === "enter" && !inDetail && g) {
          this.openDetail(g, cx2);
        } else if (k === "o") this.openSpace(g);
        else if (k === "d" && !inDetail) {
          this.showDone = !this.showDone;
          this.at = 0;
        } else if (k === "r") this.load(cx2);
        else return;
        cx2.stop_propagation();
        cx2.notify();
      })
      .child(head)
      .child(body)
      .child(footer);
  }
}
