import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "./cli.ts";
import { MAX_STOP_BLOCKS, sessionStart, stop, wbBin } from "./hooks.ts";
import { loadSession } from "./session.ts";
import { listTasks } from "./task.ts";

let home: string;
let proj: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wb-hooks-"));
  proj = join(home, "learn", "demo");
  mkdirSync(proj, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: proj });
  process.env.WB_HOME = home;
  delete process.env.WB_SESSION_ID;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const input = (session = "s1", cwd?: string) => ({ session_id: session, cwd: cwd ?? proj });
const wb = (...args: string[]) => {
  const log = console.log;
  console.log = () => {};
  try {
    return main([...args, "--session", "s1"]);
  } finally {
    console.log = log;
  }
};
const newTask = () => wb("task", "new", "--title", "デモ", "--goal", "目的", "--done", "完了条件", "--project", "learn/demo");

test("質問だけ(ファイルを変えていない)のセッションは止めない", () => {
  sessionStart(input());
  assert.equal(stop(input()).kind, "allow");
});

test("ファイルを変えたのにタスクが無ければ止める", () => {
  sessionStart(input());
  writeFileSync(join(proj, "a.txt"), "x");
  const result = stop(input());
  assert.equal(result.kind, "block");
  assert.match(result.kind === "block" ? result.reason : "", /wb task new/);
});

test("タスクを作れば通り、その後の変更には進捗が要る", () => {
  sessionStart(input());
  writeFileSync(join(proj, "a.txt"), "x");
  newTask();
  assert.equal(stop(input()).kind, "allow");

  appendFileSync(join(proj, "a.txt"), "y");
  assert.equal(stop(input()).kind, "block");

  wb("progress", "a.txt を更新");
  assert.equal(stop(input()).kind, "allow");
});

test("未追跡ファイルの中身の変更も検出する(回帰テスト)", () => {
  sessionStart(input());
  writeFileSync(join(proj, "new.txt"), "1");
  newTask();
  writeFileSync(join(proj, "new.txt"), "2");
  assert.equal(stop(input()).kind, "block");
});

test(`${MAX_STOP_BLOCKS} 回続けて止めたら、それ以上は止めずに知らせる`, () => {
  sessionStart(input());
  writeFileSync(join(proj, "a.txt"), "x");
  for (let i = 0; i < MAX_STOP_BLOCKS; i++) assert.equal(stop(input()).kind, "block");
  const last = stop(input());
  assert.equal(last.kind, "allow");
  assert.match(last.kind === "allow" ? (last.note ?? "") : "", /止めるのをやめました/);
  assert.equal(loadSession("s1")?.stopBlocks, 0);
});

test("workbench の外のセッションは記録も制止もしない", () => {
  const outside = mkdtempSync(join(tmpdir(), "wb-outside-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: outside });
    assert.equal(sessionStart(input("x", outside)).kind, "allow");
    writeFileSync(join(outside, "a.txt"), "x");
    assert.equal(stop(input("x", outside)).kind, "allow");
    assert.equal(loadSession("x"), null);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test("SessionStart はセッション ID と PATH を環境ファイルに書き、続きのタスクを伝える", () => {
  sessionStart(input());
  writeFileSync(join(proj, "a.txt"), "x");
  newTask();
  const envFile = join(home, "env");
  const result = sessionStart(input(), envFile);
  assert.match(readFileSync(envFile, "utf8"), /export WB_SESSION_ID='s1'/);
  assert.ok(existsSync(join(wbBin(), "wb")), "記録の置き場所を変えても、wb コマンドの場所は変わらない");
  assert.match(result.kind === "allow" ? (result.context ?? "") : "", /タスク .*「デモ」/);
  assert.equal(listTasks()[0]?.sessions[0], "s1");
});
