import { test } from "node:test";
import assert from "node:assert/strict";
import { demoPreflight } from "../scripts/demo.ts";

test("demo fails fast with a clear message when DATABASE_URL is unset", () => {
  assert.match(String(demoPreflight({}, false)), /DATABASE_URL is not set/);
  assert.match(String(demoPreflight({ DATABASE_URL: "  " }, false)), /DATABASE_URL/);
  assert.equal(demoPreflight({ DATABASE_URL: "postgres://x@127.0.0.1/db" }, false), null);
  assert.equal(demoPreflight({}, true), null, "--deploy-only does not need the API");
});
