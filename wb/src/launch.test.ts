import assert from "node:assert/strict";
import { request, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { currentRun, listProjects, runLogPath, spawnRun, type ActiveRun } from "./launch.ts";
import { renderTask } from "./render.ts";
import { startServer, type Launcher } from "./server.ts";
import { createTask, loadTask } from "./task.ts";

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

test("プロジェクトは workbench 自体と apps/ learn/ の下のフォルダ", () => {
  assert.deepEqual(listProjects(), [".", "apps/kakeibo", "learn/lean"]);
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
  const runningPage = renderTask(task, new Date(), { running: true, busy: true, log: "実働を起動 <b>" });
  assert.ok(runningPage.includes("止める"));
  assert.ok(runningPage.includes("実働を起動 &lt;b&gt;"));
  const replyPage = renderTask(task, new Date(), { running: false, busy: false, log: "" });
  assert.ok(replyPage.includes("返事して再開"));
  const busyPage = renderTask(make(), new Date(), { running: false, busy: true, log: "" });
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
