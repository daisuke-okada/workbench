import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  addProgress, createTask, listTasks, loadTask, parseStatus, parseTask, serializeTask, sortForList,
  WbError, type Task,
} from "./task.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wb-task-"));
  process.env.WB_HOME = home;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const base = { title: "Lean の基礎", goal: "命題論理を証明できる", done: "課題 01〜05 の verify が通る", project: "learn/lean" };

test("保存して読み戻すと同じ内容になる", () => {
  const task = createTask({ ...base, session: "s1" });
  const next = addProgress(task, { text: "課題 01 を解いた", session: "s1", status: "waiting" });
  assert.deepEqual(loadTask(task.id), next);
  assert.deepEqual(parseTask(serializeTask(next)), next);
  assert.equal(next.status, "waiting");
  assert.equal(next.log.length, 2);
});

test("目的・完了条件・タイトルが空なら作れない", () => {
  assert.throws(() => createTask({ ...base, goal: " " }), WbError);
  assert.throws(() => createTask({ ...base, done: "" }), WbError);
  assert.throws(() => createTask({ ...base, title: "" }), WbError);
  assert.throws(() => createTask({ ...base, title: "1行目\n2行目" }), WbError);
  assert.equal(listTasks().length, 0);
});

test("状態は決まった5つ以外を受け付けない", () => {
  assert.equal(parseStatus("review"), "review");
  assert.throws(() => parseStatus("finished"), WbError);
});

test("不正な ID はファイルパスとして使わない", () => {
  assert.throws(() => loadTask("../../etc/passwd"), WbError);
});

test("一覧は 返事待ち → 確認待ち → 進行中 → 未着手 → 完了 の順", () => {
  const make = (id: string, status: Task["status"], updated: string): Task => ({
    ...base, id, status, updated, created: updated, sessions: [], log: [],
  });
  const sorted = sortForList([
    make("a", "done", "2026-12-10T10:00:00+09:00"),
    make("b", "doing", "2026-12-10T09:00:00+09:00"),
    make("c", "waiting", "2026-12-10T08:00:00+09:00"),
    make("d", "doing", "2026-12-10T11:00:00+09:00"),
    make("e", "review", "2026-12-10T07:00:00+09:00"),
  ]);
  assert.deepEqual(sorted.map((t) => t.id), ["c", "e", "d", "b", "a"]);
});
