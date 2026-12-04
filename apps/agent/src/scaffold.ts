import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address } from "./types.ts";

/**
 * The runtime workspace. One hidden directory next to the agent holds the
 * runtime key, the pinned policy, the journal and the runtime config, so a
 * lender can find and move everything as a unit. The directory ignores itself in
 * git: a runtime key must never reach a repository.
 */
export const RUNTIME_DIR = ".instifi";
export const KEY_FILE = "runtime.key";
export const POLICY_FILE = "policy.json";
export const STATE_SUBDIR = "state";
export const RUNTIME_CONFIG_FILE = "runtime.json";

export interface RuntimeScaffold {
  dir: string;
  keyPath: string;
  policyPath: string;
  stateDir: string;
  runtimeConfigPath: string;
  address: Address;
  createdKey: boolean;
}

export function scaffoldRuntime(input: { dir?: string; cwd?: string } = {}): RuntimeScaffold {
  const cwd = input.cwd ?? process.cwd();
  const dir = resolve(cwd, input.dir ?? RUNTIME_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // `mkdir` mode is filtered by the umask, so set it explicitly.
  chmodSync(dir, 0o700);

  const keyPath = join(dir, KEY_FILE);
  let createdKey = false;
  if (!existsSync(keyPath)) {
    const key = generatePrivateKey();
    writeFileSync(keyPath, `${key}\n`, { mode: 0o600, flag: "wx" });
    createdKey = true;
  }
  chmodSync(keyPath, 0o600);
  if (statSync(keyPath).size > 256) {
    throw new Error(`${keyPath} is larger than a 32-byte key`);
  }
  const key = readFileSync(keyPath, "utf8").trim() as `0x${string}`;
  const address = privateKeyToAccount(key).address;

  const stateDir = join(dir, STATE_SUBDIR);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });

  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");

  return {
    dir,
    keyPath,
    policyPath: join(dir, POLICY_FILE),
    stateDir,
    runtimeConfigPath: join(dir, RUNTIME_CONFIG_FILE),
    address,
    createdKey,
  };
}