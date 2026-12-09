import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { escapeHtml, html, projectLabel, raw, renderList, renderTask } from "./render.ts";
import { startServer } from "./server.ts";
import { createTask, loadTask } from "./task.ts";

let home: string;
let server: Server;
let port: number;
let mockupPort: number;

before(async () => {
  ({ server, port, mockupPort } = await startServer(0));
});
after(() => server.close());
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wb-server-"));
  process.env.WB_HOME = home;
  return () => rmSync(home, { recursive: true, force: true });
});

/** fetch は Host ヘッダを変えられないため、http.request で送る。 */
function call(path: string, opts: { method?: string; headers?: Record<string, string>; body?: string; port?: number } = {}) {
  const to = opts.port ?? port;
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: to, path, method: opts.method ?? "GET", headers: { Host: `127.0.0.1:${to}`, ...opts.headers } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

const evil = '<script>alert("x")</script>';
const make = () =>
  createTask({ title: evil, goal: `目的 ${evil}`, done: "完了", project: "learn/demo", status: "waiting" });

test("タスクの内容は必ずエスケープされる(XSS 対策)", () => {
  const task = make();
  for (const page of [renderList([task]), renderTask(task)]) {
    assert.ok(!page.includes(evil), "生の <script> が埋め込まれている");
    assert.ok(page.includes(escapeHtml(evil)));
  }
  assert.equal(html`<b>${"<i>"}</b>${raw("<hr>")}`.html, "<b>&lt;i&gt;</b><hr>");
});

test("一覧は、返事待ちを「あなたの番」の欄に出す", () => {
  const page = renderList([make()]);
  assert.ok(page.includes("あなたの番(返事待ち・確認待ち)(1)"));
});

test("一覧と詳細を返す", async () => {
  const task = make();
  assert.equal((await call("/")).status, 200);
  const detail = await call(`/t/${task.id}`);
  assert.equal(detail.status, 200);
  assert.match(detail.body, /目的 &lt;script&gt;/);
  assert.equal((await call("/t/20990101-ffff")).status, 400);
});

test("ローカル以外の Host からは拒否する(DNS リバインディング対策)", async () => {
  const res = await call("/", { headers: { Host: "evil.example.com" } });
  assert.equal(res.status, 403);
});

test("X-WB ヘッダの無い書き込みと API は拒否する(CSRF 対策)", async () => {
  const task = make();
  const post = await call(`/t/${task.id}/status`, { method: "POST", body: '{"status":"done"}' });
  assert.equal(post.status, 403);
  assert.equal((await call("/api/stamp")).status, 403);
  assert.equal(loadTask(task.id).status, "waiting");
});

test("画面から状態を変えると、進捗ログにも残る", async () => {
  const task = make();
  const res = await call(`/t/${task.id}/status`, {
    method: "POST",
    headers: { "X-WB": "1", "Content-Type": "application/json" },
    body: '{"status":"done"}',
  });
  assert.equal(res.status, 200);
  const next = loadTask(task.id);
  assert.equal(next.status, "done");
  assert.match(next.log.at(-1)?.text ?? "", /画面から状態を done に変更/);

  const bad = await call(`/t/${task.id}/status`, { method: "POST", headers: { "X-WB": "1" }, body: '{"status":"finished"}' });
  assert.equal(bad.status, 400);
});

test("記録が変わると stamp が変わる", async () => {
  const before = (await call("/api/stamp", { headers: { "X-WB": "1" } })).body;
  make();
  const afterStamp = (await call("/api/stamp", { headers: { "X-WB": "1" } })).body;
  assert.notEqual(before, afterStamp);
});

test("workbench 自体のタスク(project が .)は workbench と表示する", () => {
  assert.equal(projectLabel("."), "workbench");
  assert.equal(projectLabel("learn/demo"), "learn/demo");
});

test("プロジェクトの mockup/ をタスクページに埋め込み、別ポートから配信する", async () => {
  const dir = join(home, "apps", "demo", "mockup");
  mkdirSync(join(dir, "sub"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<p>試作</p>");
  writeFileSync(join(dir, "sub", "two.html"), "<p>2</p>");
  writeFileSync(join(home, "apps", "demo", "secret.txt"), "秘密");
  writeFileSync(join(dir, "notes.txt"), "テキスト");
  symlinkSync(join(home, "apps", "demo", "secret.txt"), join(dir, "link.html"));
  const task = createTask({ title: "試作", goal: "g", done: "d", project: "apps/demo", status: "todo" });

  const base = `http://127.0.0.1:${mockupPort}/t/${task.id}/`;
  const page = await call(`/t/${task.id}`);
  assert.ok(page.body.includes(`<iframe class="mockup" name="mockup" src="${base}index.html"`));
  assert.ok(page.body.includes(`href="${base}sub/two.html"`));

  const mock = (path: string) => call(`/t/${task.id}/${path}`, { port: mockupPort });
  const file = await mock("index.html");
  assert.equal(file.status, 200);
  assert.equal(file.body, '<p>試作</p><script src="/__wb/pick.js"></script>', "場所を指すためのスクリプトを差し込む");
  assert.equal((await call("/__wb/pick.js", { port: mockupPort })).status, 200);
  assert.equal((await mock("sub/two.html")).status, 200);
  for (const bad of ["../secret.txt", "..%2Fsecret.txt", "notes.txt", "link.html", "missing.html", "%E0%A4%A"]) {
    assert.equal((await mock(bad)).status, 404, bad);
  }

  assert.equal((await call("/api/tasks", { port: mockupPort, headers: { "X-WB": "1" } })).status, 404, "モックアップ側からは API に届かない");
  assert.equal((await call(`/t/${task.id}/mockup/index.html`)).status, 404, "画面側のポートではモックアップを配信しない");
});

test("モックアップがなければ欄を出さない", async () => {
  const task = createTask({ title: "試作なし", goal: "g", done: "d", project: "apps/none", status: "todo" });
  assert.ok(!(await call(`/t/${task.id}`)).body.includes("<iframe"));
});

test("モックアップへのコメントは進捗に残り、次の再開で渡すものとして画面に出る", async () => {
  mkdirSync(join(home, "apps", "demo", "mockup"), { recursive: true });
  writeFileSync(join(home, "apps", "demo", "mockup", "index.html"), "<body><p>試作</p></body>");
  const task = createTask({ title: "試作", goal: "g", done: "d", project: "apps/demo", status: "waiting" });

  const headers = { "X-WB": "1" };
  const body = JSON.stringify({ file: "index.html", target: "「燃えるゴミ出し」", text: "曜日を\n大きく" });
  assert.equal((await call(`/t/${task.id}/comment`, { method: "POST", headers, body })).status, 200);
  assert.equal((await call(`/t/${task.id}/comment`, { method: "POST", headers, body: '{"text":"  "}' })).status, 400);

  assert.equal(loadTask(task.id).log.at(-1)?.text, "あなた: [コメント] index.html の 「燃えるゴミ出し」: 曜日を 大きく");
  assert.equal(loadTask(task.id).status, "waiting", "コメントでは状態を変えない");
  const page = (await call(`/t/${task.id}`)).body;
  assert.ok(page.includes("次に再開するときに渡すコメント(1件)"));
  assert.ok(page.includes("data-pick"));
});
