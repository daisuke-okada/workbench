import { addComment, addNote } from "./comments.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "./cli.ts";
import { blockMessage, needsYou } from "./guard.ts";
import { preBash, sessionStart, stop } from "./hooks.ts";
import {
  BILLING_ENV, claudeBin, claudeEnv, defaultDeps, parseVerdict, READ_ONLY_CONNECTOR_TOOLS, DOCS_TOOLS, run, supervisorArgs, workerArgs, type RunDeps, type Verdict,
} from "./runner.ts";
import { loadSession, saveSession } from "./session.ts";
import { createTask, loadTask, WbError } from "./task.ts";

const here = dirname(fileURLToPath(import.meta.url));
let home: string;
let proj: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wb-run-"));
  proj = join(home, "apps", "demo");
  mkdirSync(proj, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: proj });
  process.env.WB_HOME = home;
  process.env.WB_NO_NOTIFY = "1";
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const quiet = <T>(fn: () => T): T => {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
};
const makeTask = () =>
  createTask({ title: "デモ", goal: "動くものを作る", done: "テストが通る", project: "apps/demo", status: "todo" });

/** 実働の1回分の振る舞い。handoff を宣言するか、何もせずに止まるか。 */
type WorkerStep = { handoff: "waiting" | "review" | null; during?: () => void; text?: string; ok?: boolean };

function fakeDeps(workerSteps: WorkerStep[], verdicts: Verdict[], clock = { t: 0, step: 0 }) {
  const calls: { role: "worker" | "supervisor"; args: string[] }[] = [];
  const notes: string[] = [];
  let ids = 0;
  const deps: RunDeps = {
    claude(args) {
      clock.t += clock.step;
      if (args.includes("--permission-mode")) {
        calls.push({ role: "worker", args });
        const sid = args[args.indexOf("--session-id") + 1] ?? "";
        const resumed = args[args.indexOf("--resume") + 1] ?? "";
        const session = args.includes("--resume") ? resumed : sid;
        const step = workerSteps.shift() ?? { handoff: null };
        writeFileSync(join(proj, "work.txt"), `${calls.length}`);
        step.during?.();
        if (step.ok === false) return { text: step.text ?? "", ok: false, timedOut: false };
        quiet(() => main(["progress", "作業した", "--session", session, ...(step.handoff ? ["--status", step.handoff] : [])]));
        return { text: step.text ?? "作業しました", ok: true, timedOut: false };
      }
      calls.push({ role: "supervisor", args });
      const v = verdicts.shift() ?? { decision: "user", reason: "既定", instruction: "" };
      return { text: `審査しました\n${JSON.stringify(v)}`, ok: true, timedOut: false };
    },
    verify: () => "./verify: 通過",
    notify: (text) => notes.push(text),
    log: () => {},
    now: () => clock.t,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    after: () => {},
  };
  return { deps, calls, notes };
}

test("claude に渡す環境から、従量課金になる変数を必ず外す", () => {
  const env = claudeEnv({ ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_USE_BEDROCK: "1", PATH: "/bin" });
  for (const key of BILLING_ENV) assert.equal(env[key], undefined);
  assert.equal(env.PATH, "/bin");
});

test("claude は WB_CLAUDE、~/.local/bin、PATH の順に探す", () => {
  assert.equal(claudeBin({ WB_CLAUDE: "/x/claude", HOME: home }), "/x/claude");
  assert.equal(claudeBin({ HOME: home }), "claude");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  writeFileSync(join(home, ".local", "bin", "claude"), "");
  assert.equal(claudeBin({ HOME: home }), join(home, ".local", "bin", "claude"));
});

test("どの呼び出しにも --bare を付けない", () => {
  for (const args of [workerArgs("m", "s", false), workerArgs("m", "s", true), supervisorArgs("p", "s")]) {
    assert.ok(!args.includes("--bare"));
    assert.equal(args[0], "-p");
  }
  assert.ok(workerArgs("m", "s", true).includes("--resume"));
  assert.ok(!supervisorArgs("p", "s").some((a) => a === "Edit" || a === "Write" || a === "Bash"));
});

test("監視の答えは最後の JSON を読み、読めなければ人に回す", () => {
  assert.equal(parseVerdict('前置き {"x":1}\n{"decision":"continue","reason":"r","instruction":"i"}').decision, "continue");
  assert.equal(parseVerdict("JSON がない").decision, "user");
  assert.equal(parseVerdict('{"decision":"maybe","reason":"r"}').decision, "user");
});

test("宣言が承認されたら、あなたの番にして通知する", () => {
  const task = makeTask();
  const { deps, calls, notes } = fakeDeps([{ handoff: "waiting" }], [{ decision: "user", reason: "方針の判断が要る", instruction: "" }]);
  assert.equal(run({ taskId: task.id }, deps), "user");
  assert.equal(loadTask(task.id).status, "waiting");
  assert.deepEqual(calls.map((c) => c.role), ["worker", "supervisor"]);
  assert.match(notes[0] ?? "", /あなたの番/);
});

test("差し戻されたら、指示を付けて同じセッションを再開する", () => {
  const task = makeTask();
  const { deps, calls } = fakeDeps(
    [{ handoff: "review" }, { handoff: "review" }],
    [{ decision: "continue", reason: "テストが足りない", instruction: "境界のテストを足す" }, { decision: "user", reason: "完了", instruction: "" }],
  );
  assert.equal(run({ taskId: task.id }, deps), "user");
  const second = calls[2]?.args ?? [];
  assert.ok(second.includes("--resume"));
  assert.match(second[1] ?? "", /境界のテストを足す/);
  assert.equal(loadTask(task.id).status, "review");
  assert.ok(loadTask(task.id).log.some((e) => e.text.includes("差し戻し")));
});

test("宣言せずに止まり続けたら、差し戻しの上限で止めてあなたに回す", () => {
  const task = makeTask();
  const { deps, calls } = fakeDeps([], []);
  assert.equal(run({ taskId: task.id, maxSendbacks: 3 }, deps), "limit");
  assert.equal(calls.filter((c) => c.role === "worker").length, 4);
  assert.equal(loadTask(task.id).status, "waiting");
});

test("時間の上限を超えたら止める", () => {
  const task = makeTask();
  const { deps } = fakeDeps([], [], { t: 0, step: 31 * 60_000 });
  assert.equal(run({ taskId: task.id, minutes: 60, maxSendbacks: 10 }, deps), "limit");
  assert.match(loadTask(task.id).log.at(-1)?.text ?? "", /時間の上限/);
});

test("あなたの返事で、前回の実働セッションを再開する", () => {
  const task = makeTask();
  const first = fakeDeps([{ handoff: "waiting" }], []);
  run({ taskId: task.id }, first.deps);
  const worker = first.calls[0]?.args[first.calls[0].args.indexOf("--session-id") + 1];

  const second = fakeDeps([{ handoff: "review" }], []);
  run({ taskId: task.id, message: "案 A で" }, second.deps);
  const args = second.calls[0]?.args ?? [];
  assert.equal(args[args.indexOf("--resume") + 1], worker);
  assert.match(args[1] ?? "", /あなたからの返事です: 案 A で/);
});

test("監視には、あなたの返事を判断材料として渡す", () => {
  const task = makeTask();
  run({ taskId: task.id }, fakeDeps([{ handoff: "waiting" }], []).deps);
  const second = fakeDeps([{ handoff: "review" }], []);
  run({ taskId: task.id, message: "完了条件は hello world に読み替えてよい" }, second.deps);
  const prompt = second.calls.find((c) => c.role === "supervisor")?.args[1] ?? "";
  assert.match(prompt, /- 完了条件は hello world に読み替えてよい/);
  assert.match(prompt, /人の最新の指示を優先/);
});

test("完了条件はあなたが変えられ、変えた記録が残る", () => {
  const task = makeTask();
  quiet(() => main(["task", "edit", task.id, "--done", "hello world の1行"]));
  const next = loadTask(task.id);
  assert.equal(next.done, "hello world の1行");
  assert.match(next.log.at(-1)?.text ?? "", /あなた: 完了条件を「hello world の1行」に変更/);
  assert.throws(() => quiet(() => main(["task", "edit", task.id])), WbError);
});

test("プロジェクトを移したタスクは、新しいセッションで経緯を渡して始める", () => {
  const task = makeTask();
  const first = fakeDeps([{ handoff: "waiting" }], []);
  run({ taskId: task.id }, first.deps);

  const moved = join(home, "apps", "moved");
  mkdirSync(moved, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: moved });
  quiet(() => main(["task", "edit", task.id, "--project", "apps/moved"]));

  const second = fakeDeps([{ handoff: "review" }], []);
  run({ taskId: task.id, message: "続きをお願い" }, second.deps);
  const args = second.calls[0]?.args ?? [];
  assert.ok(args.includes("--session-id"), "移したあとは --resume しない");
  assert.match(args[1] ?? "", /これまでの経緯/);
  assert.match(args[1] ?? "", /プロジェクトを「apps\/moved」に変更/);
  assert.match(args[1] ?? "", /あなたからの指示: 続きをお願い/);
});

test("画面で付いたコメントは、次の再開で一度だけ渡す", () => {
  const task = makeTask();
  const { deps, calls } = fakeDeps([{ handoff: "waiting" }, { handoff: "waiting" }, { handoff: "waiting" }], []);
  run({ taskId: task.id }, deps);
  addComment(loadTask(task.id), { file: "index.html", target: "「追加」", text: "ボタンを大きく" });

  run({ taskId: task.id, message: "見ました" }, deps);
  const prompt = calls[2]?.args[1] ?? "";
  assert.match(prompt, /あなたからの返事です: 見ました/);
  assert.match(prompt, /画面でもらったコメント/);
  assert.match(prompt, /- \[コメント\] index\.html の 「追加」: ボタンを大きく/);

  run({ taskId: task.id }, deps);
  assert.doesNotMatch(calls[4]?.args[1] ?? "", /画面でもらったコメント/, "渡したコメントは繰り返さない");
});

test("実働に渡すコネクタは、読み取り専用のものと Claude Docs の読み書きだけ(消す・書き出すは渡さない)", () => {
  const args = workerArgs("m", "00000000-0000-4000-8000-000000000001", false);
  for (const tool of [...READ_ONLY_CONNECTOR_TOOLS, ...DOCS_TOOLS]) assert.ok(args.includes(tool), tool);
  for (const tool of args.filter((a) => a.startsWith("mcp__"))) {
    if (DOCS_TOOLS.includes(tool)) continue;
    assert.match(tool, /__(get|read|list|search)_[a-z_]+$/, `${tool} は読み取り専用に見えない`);
  }
  for (const tool of args.filter((a) => a.startsWith("mcp__"))) {
    assert.doesNotMatch(tool, /(delete|export|share|trash|send|forward)/, `${tool} は自走に渡さない`);
  }
});

test("同じプロジェクトで別のタスクが自走中なら始めない。終わったらロックを外し、順番待ちを進める", () => {
  const task = makeTask();
  const lock = join(home, ".workbench", "runs", "other.lock");
  mkdirSync(join(home, ".workbench", "runs"), { recursive: true });
  writeFileSync(lock, JSON.stringify({ pid: process.ppid, task: "other", project: task.project, startedAt: "2026-12-11T00:00:00+09:00" }));
  assert.throws(() => run({ taskId: task.id }, fakeDeps([], []).deps), /同じプロジェクト/);

  rmSync(lock);
  let after = 0;
  const { deps } = fakeDeps([{ handoff: "waiting" }], []);
  run({ taskId: task.id }, { ...deps, after: () => (after += 1) });
  assert.equal(existsSync(join(home, ".workbench", "runs", `${task.id}.lock`)), false);
  assert.equal(after, 1);
});

test("自走中に画面で出した指示は、次に実働へ話しかけるとき(差し戻し)に渡す", () => {
  const task = makeTask();
  const { deps, calls } = fakeDeps(
    [{ handoff: "review", during: () => addNote(loadTask(task.id), "ボタンは右下に") }, { handoff: "review" }],
    [{ decision: "continue", reason: "テストが足りない", instruction: "テストを足す" }, { decision: "user", reason: "完了", instruction: "" }],
  );
  run({ taskId: task.id }, deps);
  const second = calls.filter((c) => c.role === "worker")[1]?.args[1] ?? "";
  assert.match(second, /差し戻し/);
  assert.match(second, /- \[指示\] ボタンは右下に/);
});

test("Claude の利用上限で止まったら、再試行せず返事待ちにして知らせる", () => {
  const task = makeTask();
  const { deps, calls, notes } = fakeDeps([{ handoff: null, ok: false, text: "Claude AI usage limit reached|1765400000" }], []);
  assert.equal(run({ taskId: task.id }, deps), "limit");
  assert.equal(calls.length, 1);
  assert.equal(loadTask(task.id).status, "waiting");
  assert.match(notes.join("\n"), /利用上限/);
});

test("本物の起動経路でも API キーを渡さず、宣言と審査が回る(偽の claude)", () => {
  const task = makeTask();
  const fake = join(home, "fake-claude");
  const record = join(home, "calls.jsonl");
  writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ args, key: process.env.ANTHROPIC_API_KEY ?? null }) + "\\n");
const at = (f) => args.includes(f) ? args[args.indexOf(f) + 1] : null;
const session = at("--session-id") ?? at("--resume");
if (args.includes("--permission-mode")) {
  execFileSync(process.execPath, ["--no-warnings", ${JSON.stringify(join(here, "cli.ts"))}, "progress", "質問があります", "--status", "waiting", "--session", session]);
  console.log(JSON.stringify({ type: "result", result: "質問があります", session_id: session }));
} else {
  console.log(JSON.stringify({ type: "result", result: '{"decision":"user","reason":"人の判断が要る","instruction":""}', session_id: session }));
}
`,
  );
  chmodSync(fake, 0o755);
  process.env.WB_CLAUDE = fake;
  process.env.ANTHROPIC_API_KEY = "sk-should-not-leak";
  try {
    const outcome = run({ taskId: task.id }, { ...defaultDeps, log: () => {}, notify: () => {} });
    assert.equal(outcome, "user");
  } finally {
    delete process.env.WB_CLAUDE;
    delete process.env.ANTHROPIC_API_KEY;
  }
  const calls = readFileSync(record, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; key: string | null });
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.key, null);
    assert.ok(!c.args.includes("--bare"));
  }
  assert.equal(loadTask(task.id).status, "waiting");
  assert.ok(!existsSync(join(home, ".workbench", "run.lock")));
});

// ---- フックとガード ----

const workerSession = (id = "w1") => {
  const task = makeTask();
  saveSession({
    id, cwd: proj, project: "apps/demo", task: task.id, startedAt: "", lastActiveAt: "",
    startFingerprint: null, progressFingerprint: null, stopBlocks: 0, role: "worker", handoff: null,
  });
  return task;
};

test("実働エージェントは、ファイルを変えていなくても宣言しないと止まれない", () => {
  workerSession();
  const result = stop({ session_id: "w1", cwd: proj });
  assert.equal(result.kind, "block");
  quiet(() => main(["progress", "決めてほしいことがある", "--status", "waiting", "--session", "w1"]));
  assert.equal(loadSession("w1")?.handoff?.status, "waiting");
  assert.equal(stop({ session_id: "w1", cwd: proj }).kind, "allow");
});

test("監視エージェントには wb の指示を渡さず、止めもしない", () => {
  saveSession({
    id: "s1", cwd: proj, project: "apps/demo", task: null, startedAt: "", lastActiveAt: "",
    startFingerprint: null, progressFingerprint: null, stopBlocks: 0, role: "supervisor",
  });
  const started = sessionStart({ session_id: "s1", cwd: proj });
  assert.equal(started.kind === "allow" ? started.context : "x", undefined);
  writeFileSync(join(proj, "x.txt"), "x");
  assert.equal(stop({ session_id: "s1", cwd: proj }).kind, "allow");
});

test("あなたの確認が要る操作を見分ける", () => {
  for (const cmd of [
    "npm install lodash", "npm i -D vitest", "yarn add --dev jest", "pip install -U requests", "pnpm add zod", "pip install requests", "cargo add serde",
    "brew install jq", "gh repo create foo --public", "gh repo edit --visibility public", "gh auth login",
    "npm publish", "wb task edit 20261210-abcd --done x", "wb status 20261210-abcd done", "curl -X POST https://example.com", "curl -d a=1 https://example.com",
  ]) {
    assert.ok(needsYou(cmd), cmd);
  }
  for (const cmd of ["npm install", "npm ci", "pip install -r requirements.txt", "git push", "curl https://example.com", "npm test"]) {
    assert.equal(needsYou(cmd), null, cmd);
  }
  assert.match(blockMessage("ログイン"), /--status waiting/);
});

test("ガードは自走中の実働エージェントにだけ効く", () => {
  workerSession();
  assert.equal(preBash({ session_id: "w1", tool_input: { command: "npm install lodash" } }).kind, "block");
  assert.equal(preBash({ session_id: "w1", tool_input: { command: "git push" } }).kind, "allow");
  assert.equal(preBash({ session_id: "someone", tool_input: { command: "npm install lodash" } }).kind, "allow");
});
