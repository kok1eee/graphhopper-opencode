// graphhopper board — Herdr アプリの mod。ctrl-alt-g で開く。
// 全リポジトリの .graphhopper/ を src/board/cli.ts に読ませ、その JSON を描くだけ。
// 読み取り専用。変えるのは「スペースへ」（そのリポジトリのスペースを選ぶ／無ければ作る）だけ。

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, run, spaces, props, closeOverlay, checking, settings, window, home } from "herdr";

const REPO = "/Users/tazawa-masayoshi/Documents/personal-dev/graphhopper-opencode";
const CLI = `${REPO}/src/board/cli.ts`;
const DETAIL_WIDTH = 100;

function statusColor(t, label) {
  if (label === "進行中") return t.working;
  if (label === "完了") return t.done;
  if (label === "停止(古)") return t.ansi1;
  return t.blocked;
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
    this.loadDetail(g, cx);
  }

  loadDetail(g, cx) {
    if (!g || !this.bun) return;
    const key = `${g.repo}\0${g.id}`;
    cx.spawn(async (cx2) => {
      let lines = null;
      let failure = null;
      try {
        const r = await exec(this.bun, [CLI, "detail", g.repo, g.id, String(DETAIL_WIDTH)], { cwd: REPO, timeout: 20_000 });
        const d = r.code === 0 ? JSON.parse(r.stdout) : null;
        if (!d) throw new Error((r.stderr || r.stdout || "").trim() || `exit ${r.code}`);
        lines = d.error ? [`(${d.error})`] : d.lines;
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
        this.detail = { lines };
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

    const button = (label, on) =>
      h_flex()
        .px(8)
        .py(3)
        .rounded(6)
        .text_size(12)
        .text_color(t.muted)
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
      .when(Boolean(g), (el) => el.child(button("スペースへ", () => this.openSpace(g))))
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
          .overflow_y_scrollbar()
          .font_family(mono)
          .text_size(12)
          .text_color(t.foreground)
          .child(this.detail ? this.detail.lines.join("\n") : "読み込み中…")
      : v_flex()
          .id("gh-list")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .children(goals.length ? goals.map(row) : [div().p(10).text_size(12).text_color(t.dim).child("該当する goal がありません（d で完了も表示）")]);

    const footer = h_flex()
      .flex_none()
      .gap(12)
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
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
          if (inDetail) {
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
