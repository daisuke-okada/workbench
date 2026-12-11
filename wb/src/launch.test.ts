import assert from "node:assert/strict";
import { request, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { execFileSync } from "node:child_process";
import { activeRuns, groupOf, listProjects, listTemplates, loadQueue, MAX_RUNS, pumpQueue, runLogPath, spawnRun, type ActiveRun } from "./launch.ts";
import { needsYou } from "./guard.ts";
import { docLinks, renderList, renderTask } from "./render.ts";
import type { Preview, Previewer } from "./preview.ts";
import { startServer, type Launcher } from "./server.ts";
import { main } from "./cli.ts";
import { addProgress, createTask, loadTask, WbError } from "./task.ts";

const quiet = <T>(fn: () => T): T => {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
};

let home: string;
let server: Server;
let port: number;
let runs: ActiveRun[] = [];
const started: { task: string; message: string | undefined }[] = [];
const stopped: ActiveRun[] = [];
const launcher: Launcher = {
  runs: () => runs,
  start: (task, message) => {
    started.push({ task, message });
    runs = [...runs, { pid: 100 + runs.length, task, project: loadTask(task).project, startedAt: "2026-12-11T00:00:00+09:00" }];
  },
  stop: (run) => {
    stopped.push(run);
    runs = runs.filter((r) => r !== run);
  },
};
let previews: Preview[] = [];
const previewer: Previewer = {
  list: () => previews,
  can: (project) => project === "apps/kakeibo",
  start: async (project) => {
    const p = { project, pid: 1, port: 5555, url: "http://127.0.0.1:5555/?setup=x", startedAt: "2026-12-11T00:00:00+09:00" };
    previews = [p];
    return p;
  },
  stop: (project) => {
    const had = previews.some((p) => p.project === project);
    previews = previews.filter((p) => p.project !== project);
    return had;
  },
};
const runningAs = (task: { id: string; project: string }, pid = 4242): ActiveRun =>
  ({ pid, task: task.id, project: task.project, startedAt: "2026-12-11T00:00:00+09:00" });

before(async () => {
  ({ server, port } = await startServer(0, launcher, previewer));
});
after(() => server.close());
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wb-launch-"));
  mkdirSync(join(home, "apps", "kakeibo"), { recursive: true });
  mkdirSync(join(home, "learn", "lean"), { recursive: true });
  process.env.WB_HOME = home;
  runs = [];
  previews = [];
  started.length = 0;
  stopped.length = 0;
  return () => rmSync(home, { recursive: true, force: true });
});

function post(path: string, body: unknown, headers: Record<string, string> = { "X-WB": "1" }) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: "POST", headers: { Host: `127.0.0.1:${port}`, "Content-Type": "application/json", ...headers } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

const make = (status: "todo" | "waiting" | "review" | "done" = "todo", project = "apps/kakeibo") =>
  createTask({ title: "入力画面", goal: "家計簿を付けやすくする", done: "入力できる", project, status });

test("プロジェクトは apps/ learn/ の下のフォルダ(_ で始まるものを除く)と、最後に workbench 自体", () => {
  mkdirSync(join(home, "apps", "_mockups"), { recursive: true });
  assert.deepEqual(listProjects(), ["apps/kakeibo", "learn/lean", "."]);
});

test("画面から新しいタスクを作り、すぐ自走させられる", async () => {
  const res = await post("/tasks", { title: "入力画面", goal: "目的", done: "完了条件", project: "apps/kakeibo", run: true });
  assert.equal(res.status, 200);
  const id = (JSON.parse(res.body) as { redirect: string }).redirect.replace("/t/", "");
  assert.equal(loadTask(id).project, "apps/kakeibo");
  assert.deepEqual(started, [{ task: id, message: undefined }]);
});

test("知らないプロジェクトや空の完了条件では作らない", async () => {
  assert.equal((await post("/tasks", { title: "t", goal: "g", done: "d", project: "../etc" })).status, 400);
  assert.equal((await post("/tasks", { title: "t", goal: "g", done: "", project: "." })).status, 400);
  assert.equal(started.length, 0);
});

test("返事を渡して再開する。改行は1行にまとめる", async () => {
  const task = make("waiting");
  const res = await post(`/t/${task.id}/run`, { message: "案 A で\n急がなくていい" });
  assert.equal(res.status, 200);
  assert.deepEqual(started, [{ task: task.id, message: "案 A で 急がなくていい" }]);
});

test("別のプロジェクトなら並列に始める。同じプロジェクトなら順番待ちに並べ、空いたら始める", async () => {
  const a = make();
  const b = make("todo", "learn/lean");
  const c = make();
  assert.equal(JSON.parse((await post(`/t/${a.id}/run`, {})).body).result, "started");
  assert.equal(JSON.parse((await post(`/t/${b.id}/run`, {})).body).result, "started");
  assert.equal(JSON.parse((await post(`/t/${c.id}/run`, { message: "急ぎで" })).body).result, "queued");
  assert.deepEqual(started.map((s) => s.task), [a.id, b.id]);
  assert.deepEqual(loadQueue().map((q) => q.task), [c.id]);

  assert.equal((await post(`/t/${a.id}/stop`, {})).status, 200);
  assert.deepEqual(started.at(-1), { task: c.id, message: "急ぎで" }, "止めて空いたら順番待ちを始める");
  assert.deepEqual(loadQueue(), []);
});

test("同時に自走できるのは上限まで。超えた分は順番待ち", async () => {
  for (let i = 0; i < MAX_RUNS; i++) {
    mkdirSync(join(home, "apps", `p${i}`), { recursive: true });
    runs.push(runningAs(make("todo", `apps/p${i}`)));
  }
  const task = make();
  assert.equal(JSON.parse((await post(`/t/${task.id}/run`, {})).body).result, "queued");
  assert.deepEqual(pumpQueue(launcher), [], "空くまで始めない");
  runs.pop();
  assert.deepEqual(pumpQueue(launcher), [task.id]);
});

test("完了したタスクと、自走中のタスクは始めない", async () => {
  const done = make("done");
  assert.equal((await post(`/t/${done.id}/run`, {})).status, 400);
  const task = make();
  runs.push(runningAs(task));
  assert.equal((await post(`/t/${task.id}/run`, {})).status, 400);
  assert.equal(started.length, 0);
});

test("順番待ちはやめられる", async () => {
  const task = make();
  runs.push(runningAs(make()));
  await post(`/t/${task.id}/run`, {});
  assert.equal((await post(`/t/${task.id}/unqueue`, {})).status, 200);
  assert.deepEqual(loadQueue(), []);
  assert.equal((await post(`/t/${task.id}/unqueue`, {})).status, 400);
});

test("自走中への指示は記録に残し、「止めてすぐ伝える」は止めてから指示つきで再開する", async () => {
  const task = make();
  runs.push(runningAs(task));
  assert.equal((await post(`/t/${task.id}/note`, { message: "色は\n控えめに" })).status, 200);
  assert.equal(loadTask(task.id).log.at(-1)?.text, "あなた: [指示] 色は 控えめに");
  assert.equal((await post(`/t/${task.id}/note`, { message: " " })).status, 400);

  assert.equal((await post(`/t/${task.id}/run`, { message: "今すぐ直して", interrupt: true })).status, 200);
  assert.equal(stopped.length, 1);
  assert.deepEqual(started, [{ task: task.id, message: "今すぐ直して" }]);
});

test("X-WB ヘッダの無い起動は拒否する(CSRF 対策)", async () => {
  const task = make();
  assert.equal((await post(`/t/${task.id}/run`, {}, {})).status, 403);
  assert.equal(started.length, 0);
});

test("画面から自走を止めると、記録に残してあなたの番にする", async () => {
  const task = make();
  runs.push(runningAs(task));
  assert.equal((await post(`/t/${task.id}/stop`, {})).status, 200);
  assert.deepEqual(stopped, [runningAs(task)]);
  assert.equal(loadTask(task.id).status, "waiting");
  const other = make();
  assert.equal((await post(`/t/${other.id}/stop`, {})).status, 400);
});

test("詳細画面は、自走中なら止めるボタンと指示欄、順番待ちならやめるボタン、あなたの番なら返事欄を出す", () => {
  const task = make("waiting");
  const base = { running: false, queued: false, log: "", mockups: null, pending: [], preview: null, previewable: false };
  const runningPage = renderTask(task, new Date(), { ...base, running: true, log: "実働を起動 <b>" });
  assert.ok(runningPage.includes("止める"));
  assert.ok(runningPage.includes("次の区切りで伝える"));
  assert.ok(runningPage.includes("実働を起動 &lt;b&gt;"));
  assert.ok(renderTask(task, new Date(), { ...base, queued: true }).includes("順番待ちをやめる"));
  assert.ok(renderTask(task, new Date(), base).includes("返事して再開"));
});

test("一覧は自走中・順番待ちを先頭にまとめ、カードから状態に合った操作を出す", () => {
  const running = make();
  const queued = make();
  const waiting = make("waiting");
  const review = make("review");
  const now = new Date("2026-12-11T00:12:00+09:00");
  const page = renderList([waiting, review, queued, running], now, {
    projects: ["."], templates: [], queued: [queued.id], previews: [], previewable: [],
    runs: [{ task: running.id, startedAt: "2026-12-11T00:00:00+09:00", last: "00:11:00 実働エージェントを再開します" }],
  });
  assert.ok(page.indexOf("自走中・順番待ち(2)") < page.indexOf("あなたの番"));
  assert.ok(page.includes("自走中 12分"));
  assert.ok(page.includes("00:11:00 実働エージェントを再開します"));
  assert.ok(page.includes(`data-post="/t/${running.id}/note"`));
  assert.ok(page.includes(`data-post="/t/${queued.id}/unqueue"`));
  assert.ok(page.includes(`data-post="/t/${waiting.id}/run"`));
  assert.ok(page.includes(`data-post="/t/${review.id}/status"`), "確認待ちは一覧から完了にできる");
  assert.ok(!page.includes(`data-post="/t/${waiting.id}/status"`));
});

test("止まったプロセスのロックは自走中とみなさない", () => {
  mkdirSync(join(home, ".workbench", "runs"), { recursive: true });
  const lock = (pid: number, task: string) =>
    writeFileSync(join(home, ".workbench", "runs", `${task}.lock`), JSON.stringify({ pid, task, project: ".", startedAt: "2026-12-11T00:00:00+09:00" }));
  lock(2_147_483_000, "dead");
  lock(process.pid, "alive");
  assert.deepEqual(activeRuns().map((r) => r.task), ["alive"]);
});

test("切り離して起動した wb run の出力は、タスクごとのログに残る", async () => {
  const task = make("done");
  spawnRun(task.id);
  const path = runLogPath(task.id);
  for (let i = 0; i < 100 && !(existsSync(path) && readFileSync(path, "utf8").includes("wb:")); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.match(readFileSync(path, "utf8"), /wb: /);
});

test("雛形はアプリ(TypeScript)と学習(Lean)。作成先は apps/ と learn/", () => {
  assert.ok(listTemplates().includes("app/ts"));
  assert.ok(listTemplates().includes("learn/lean"));
  assert.equal(groupOf("app/ts"), "apps");
  assert.equal(groupOf("learn/lean"), "learn");
  const page = renderList([], new Date(), { projects: ["."], templates: listTemplates(), runs: [], queued: [], previews: [], previewable: [] });
  assert.ok(page.includes("新しいプロジェクト"));
  assert.ok(page.includes("アプリ(TypeScript)"));
});

test("画面から雛形でプロジェクトを作ると、noreply の作者と ./verify が入る", async () => {
  const res = await post("/projects", { kind: "learn/lean", name: "lean-basics" });
  assert.equal(res.status, 200, res.body);
  assert.match(res.body, /learn%2Flean-basics/);
  const dir = join(home, "learn", "lean-basics");
  assert.ok(existsSync(join(dir, "verify")));
  const email = execFileSync("git", ["-C", dir, "config", "user.email"], { encoding: "utf8" }).trim();
  assert.match(email, /@users\.noreply\.github\.com$/);
  assert.ok(listProjects().includes("learn/lean-basics"));
});

test("不正な名前、知らない雛形、既にある名前では作らない", async () => {
  assert.equal((await post("/projects", { kind: "learn/lean", name: "../evil" })).status, 400);
  assert.equal((await post("/projects", { kind: "../../etc", name: "x" })).status, 400);
  assert.equal((await post("/projects", { kind: "learn/lean", name: "lean" })).status, 400);
});

test("自走中にコミットの作者は変えさせない", () => {
  assert.ok(needsYou("git config user.email me@gmail.com"));
  assert.equal(needsYou("git config core.hooksPath .githooks"), null);
});

test("タスクの欄は、プロジェクトを選ばないと作れない。既定で workbench を選ばない", async () => {
  const page = renderList([], new Date(), { projects: listProjects(), templates: listTemplates(), runs: [], queued: [], previews: [], previewable: [] });
  assert.match(page, /<option value="" selected disabled>選んでください<\/option>/);
  assert.ok(page.includes("workbench 自体(この仕組みの改修)"));
  assert.ok(page.includes("＋ 新しいプロジェクトを作る"));
  assert.equal((await post("/tasks", { title: "t", goal: "g", done: "d", project: "" })).status, 400);
});

test("タスクと一緒に新しいプロジェクトを作れる。題が空ならプロジェクトも作らない", async () => {
  const bad = await post("/tasks", { title: "", goal: "g", done: "d", project: "__new__", newKind: "learn/lean", newName: "orphan" });
  assert.equal(bad.status, 400);
  assert.ok(!existsSync(join(home, "learn", "orphan")));

  const res = await post("/tasks", { title: "t", goal: "g", done: "d", project: "__new__", newKind: "learn/lean", newName: "logic" });
  assert.equal(res.status, 200, res.body);
  const id = (JSON.parse(res.body) as { redirect: string }).redirect.replace("/t/", "");
  assert.equal(loadTask(id).project, "learn/logic");
  assert.ok(existsSync(join(home, "learn", "logic", "verify")));
});

test("タスクのプロジェクトは後から変えられる。知らないプロジェクトには変えない", () => {
  const task = make();
  quiet(() => main(["task", "edit", task.id, "--project", "learn/lean"]));
  assert.equal(loadTask(task.id).project, "learn/lean");
  assert.throws(() => quiet(() => main(["task", "edit", task.id, "--project", "apps/nothing"])), WbError);
});

test("動かしてみる: 起動して開く URL を返す。自走中は動かさない。完了や自走で止める", async () => {
  const task = make("review");
  const res = await post(`/t/${task.id}/preview`, {});
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).url, "http://127.0.0.1:5555/?setup=x");

  assert.equal((await post(`/t/${task.id}/unpreview`, {})).status, 200);
  assert.deepEqual(previews, []);

  await post(`/t/${task.id}/preview`, {});
  await post(`/t/${task.id}/run`, { message: "直して" });
  assert.deepEqual(previews, [], "自走させるときは止める");
  assert.equal((await post(`/t/${task.id}/preview`, {})).status, 400, "自走中は動かさない");

  const other = make("review");
  await post(`/t/${other.id}/preview`, {});
  await post(`/t/${other.id}/status`, { status: "done" });
  assert.deepEqual(previews, [], "完了にしたら止める");
});

test("一覧のカードに、動かしてみる/開く/アプリを止めるを出す", () => {
  const task = make("review");
  const base = { projects: ["."], templates: [], runs: [], queued: [] };
  const idle = renderList([task], new Date(), { ...base, previews: [], previewable: ["apps/kakeibo"] });
  assert.ok(idle.includes(`data-post="/t/${task.id}/preview" data-open`));
  const on = renderList([task], new Date(), { ...base, previews: [{ project: "apps/kakeibo", url: "http://127.0.0.1:5555/" }], previewable: ["apps/kakeibo"] });
  assert.ok(on.includes('href="http://127.0.0.1:5555/"'));
  assert.ok(on.includes(`data-post="/t/${task.id}/unpreview"`));
  const none = renderList([task], new Date(), { ...base, previews: [], previewable: [] });
  assert.ok(!none.includes(`/t/${task.id}/preview`), "npm start が無ければ出さない");
});

test("進捗に書かれたドキュメントのリンクを、新しい順に「ドキュメントを開く」として出す", () => {
  let task = make("review");
  task = addProgress(task, { text: "下書き https://claude.ai/artifact/AAA111 を作成", session: null });
  task = addProgress(task, { text: "続き https://claude.ai/artifact/BBB222 と https://claude.ai/artifact/AAA111", session: null });
  assert.deepEqual(docLinks(task), ["https://claude.ai/artifact/BBB222", "https://claude.ai/artifact/AAA111"]);
  const page = renderList([task], new Date(), { projects: ["."], templates: [], runs: [], queued: [], previews: [], previewable: [] });
  assert.ok(page.includes('href="https://claude.ai/artifact/BBB222"'));
  assert.ok(page.includes("ドキュメント1を開く"));
  assert.ok(!renderList([make()], new Date(), { projects: ["."], templates: [], runs: [], queued: [], previews: [], previewable: [] }).includes("ドキュメント"));
});
