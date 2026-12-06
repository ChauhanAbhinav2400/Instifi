import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { STATE_FILE, readState, type StackState } from "./env.ts";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Stops only the processes and containers recorded for this run. */
export async function stopStack(state: StackState): Promise<void> {
  for (const { pid } of [...state.pids].reverse()) {
    // Detached children lead their own process group (pnpm/tsx/vite spawn more).
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Already gone.
      }
    }
  }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && state.pids.some(({ pid }) => alive(pid))) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  for (const { pid } of state.pids) {
    if (!alive(pid)) continue;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  for (const name of state.containers) spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
}

export default async function globalTeardown(): Promise<void> {
  const state = readState();
  if (!state || state.mode !== "anvil") return;
  if (process.env.E2E_KEEP_STACK === "1") {
    process.stdout.write(`[e2e stack] E2E_KEEP_STACK=1: leaving the stack running (${STATE_FILE})\n`);
    return;
  }
  await stopStack(state);
  fs.rmSync(STATE_FILE, { force: true });
}
