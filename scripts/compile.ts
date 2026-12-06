import { spawnSync } from "node:child_process";
import { CONTRACTS_DIR, fail, isMain } from "./lib/common.ts";
import { foundryCommand } from "./lib/foundry.ts";

/**
 * Compiles the Foundry project. Artifacts land in contracts/out/<Name>.sol/<Name>.json
 * and are required by every deploy and seed script. Falls back to the Foundry
 * Docker image when `forge` is not installed.
 */
export function compileContracts(): void {
  const { command, args } = foundryCommand("forge", ["build"], { cwd: CONTRACTS_DIR });
  const result = spawnSync(command, args, {
    cwd: CONTRACTS_DIR,
    stdio: "inherit",
    env: process.env,
  });

  if (result.error) throw new Error(`forge build could not start: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`forge build failed with exit code ${result.status ?? "unknown"}`);
  }
}

if (isMain(import.meta.url)) {
  try {
    compileContracts();
    console.log("compile ok: contracts/out");
  } catch (error) {
    fail(error);
  }
}