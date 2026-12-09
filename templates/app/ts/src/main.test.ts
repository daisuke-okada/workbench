import assert from "node:assert/strict";
import { test } from "node:test";
import { greet } from "./main.ts";

test("名前を入れて挨拶する", () => {
  assert.equal(greet("太郎"), "こんにちは、太郎さん");
});
