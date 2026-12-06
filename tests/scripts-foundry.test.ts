import { test } from "node:test";
import assert from "node:assert/strict";
import { foundryCommand } from "../scripts/lib/foundry.ts";

test("foundryCommand uses the local binary when it is on PATH", () => {
  const cmd = foundryCommand("forge", ["build"], { hasLocal: true, env: {} });
  assert.deepEqual(cmd, { command: "forge", args: ["build"], docker: false });
});

test("foundryCommand falls back to the Docker image as the caller's uid", () => {
  const cmd = foundryCommand("anvil", ["--port", "8546"], {
    hasLocal: false,
    env: {},
    cwd: "/repo/contracts",
    containerName: "anvil-x",
    uid: 1234,
    gid: 99,
  });
  assert.equal(cmd.command, "docker");
  assert.equal(cmd.docker, true);
  assert.ok(cmd.args.includes("1234:99"), "runs as the caller so output is not root-owned");
  assert.ok(cmd.args.includes("host"), "uses host networking so 127.0.0.1 ports work");
  assert.equal(cmd.args[cmd.args.indexOf("-w") + 1], "/repo/contracts");
  assert.equal(cmd.args[cmd.args.indexOf("--name") + 1], "anvil-x");
  assert.equal(cmd.args.at(-1), "anvil --port 8546");
});

test("FOUNDRY_DOCKER=1 forces the image even when forge is installed", () => {
  const cmd = foundryCommand("forge", ["build"], { hasLocal: true, env: { FOUNDRY_DOCKER: "1" } });
  assert.equal(cmd.docker, true);
});
