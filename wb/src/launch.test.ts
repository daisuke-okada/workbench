import assert from "node:assert/strict";
import { request, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { execFileSync } from "node:child_process";
import { currentRun, groupOf, listProjects, listTemplates, runLogPath, spawnRun, type ActiveRun } from "./launch.ts";
import { needsYou } from "./guard.ts";
import { renderList, renderTask } from "./render.ts";
import { startServer, type Launcher } from "./server.ts";
import { main } from "./cli.ts";
import { createTask, loadTask, WbError } from "./task.ts";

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
let running: ActiveRun | null = null;
const started: { task: string; message: string | undefined }[] = [];
const stopped: ActiveRun[] = [];
const launcher: Launcher = {
  current: () => running,
  start: (task, message) => {
    started.push({ task, message });
  },
  stop: (run) => {
    stopped.push(run);
  },
};

before(async () => {
  ({ server, port } = await startServer(0, launcher));
});
after(() => server.close());
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wb-launch-"));
  mkdirSync(join(home, "apps", "kakeibo"), { recursive: true });
  mkdirSync(join(home, "learn", "lean"), { recursive: true });
  process.env.WB_HOME = home;
  running = null;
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

const make = (status: "todo" | "waiting" | "done" = "todo") =>
  createTask({ title: "入力画面", goal: "家計簿を付けやすくする", done: "入力できる", project: "apps/kakeibo", status });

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

test("自走中は別のタスクを始めない。完了したタスクも始めない", async () => {
  const task = make();
  running = { pid: 1, task: "20990101-aaaa" };
  assert.equal((await post(`/t/${task.id}/run`, {})).status, 400);
  running = null;
  const done = make("done");
  assert.equal((await post(`/t/${done.id}/run`, {})).status, 400);
  assert.equal(started.length, 0);
});

test("X-WB ヘッダの無い起動は拒否する(CSRF 対策)", async () => {
  const task = make();
  assert.equal((await post(`/t/${task.id}/run`, {}, {})).status, 403);
  assert.equal(started.length, 0);
});

test("画面から自走を止めると、記録に残してあなたの番にする", async () => {
  const task = make();
  running = { pid: 4242, task: task.id };
  assert.equal((await post(`/t/${task.id}/stop`, {})).status, 200);
  assert.deepEqual(stopped, [{ pid: 4242, task: task.id }]);
  assert.equal(loadTask(task.id).status, "waiting");
  const other = make();
  assert.equal((await post(`/t/${other.id}/stop`, {})).status, 400);
});

test("詳細画面は、自走中なら止めるボタン、あなたの番なら返事欄を出す", () => {
  const task = make("waiting");
  const runningPage = renderTask(task, new Date(), { running: true, busy: true, log: "実働を起動 <b>", mockups: null, pending: [] });
  assert.ok(runningPage.includes("止める"));
  assert.ok(runningPage.includes("実働を起動 &lt;b&gt;"));
  const replyPage = renderTask(task, new Date(), { running: false, busy: false, log: "", mockups: null, pending: [] });
  assert.ok(replyPage.includes("返事して再開"));
  const busyPage = renderTask(make(), new Date(), { running: false, busy: true, log: "", mockups: null, pending: [] });
  assert.ok(busyPage.includes("別のタスクが自走中です"));
});

test("止まったプロセスのロックは自走中とみなさない", () => {
  mkdirSync(join(home, ".workbench"), { recursive: true });
  writeFileSync(join(home, ".workbench", "run.lock"), JSON.stringify({ pid: 2_147_483_000, task: "x" }));
  assert.equal(currentRun(), null);
  writeFileSync(join(home, ".workbench", "run.lock"), JSON.stringify({ pid: process.pid, task: "x" }));
  assert.equal(currentRun()?.task, "x");
});

test("切り離して起動した wb run の出力は、タスクごとのログに残る", async () => {
  spawnRun("20990101-ffff");
  const path = runLogPath("20990101-ffff");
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
  const page = renderList([], new Date(), { projects: ["."], templates: listTemplates(), running: null });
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
  const page = renderList([], new Date(), { projects: listProjects(), templates: listTemplates(), running: null });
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
