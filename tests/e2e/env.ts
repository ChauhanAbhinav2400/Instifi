import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mnemonicToAccount } from "viem/accounts";

/**
 * Shared e2e settings. Two modes:
 *
 * - anvil (default): globalSetup starts anvil + Postgres + API + Vite and a
 *   reference lender runtime; the wallet uses anvil's unlocked accounts.
 * - key: E2E_MODE=key (or E2E_BORROWER_KEY set without E2E_MODE). No local
 *   stack is started; E2E_BASE_URL points at a running console (e.g. Hedera
 *   testnet) and the wallet signs in node with private keys from env vars.
 */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const RUN_DIR = path.join(REPO_ROOT, "tests/e2e/.run");
export const STATE_FILE = path.join(RUN_DIR, "stack.json");

export type Mode = "anvil" | "key";
export const MODE: Mode =
  process.env.E2E_MODE === "key" || (!process.env.E2E_MODE && process.env.E2E_BORROWER_KEY)
    ? "key"
    : "anvil";

export const PORTS = {
  anvil: Number(process.env.E2E_ANVIL_PORT ?? 8546),
  postgres: Number(process.env.E2E_PG_PORT ?? 5435),
  api: Number(process.env.E2E_API_PORT ?? 4300),
  web: Number(process.env.E2E_WEB_PORT ?? 5300),
};

export const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";
/** Anvil accounts by role. 0 is the deployer/faucet/keeper key of the API. */
export const ANVIL_INDEX = { deployer: 0, keeper: 2, borrower: 3, operator: 4 } as const;
export const anvilAccount = (index: number) => mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: index });

export const BASE_URL =
  process.env.E2E_BASE_URL ?? (MODE === "anvil" ? `http://127.0.0.1:${PORTS.web}` : "");

export const RPC_URL =
  process.env.E2E_RPC_URL ?? (MODE === "anvil" ? `http://127.0.0.1:${PORTS.anvil}` : "https://testnet.hashio.io/api");

export type StackState = {
  mode: Mode;
  startedAt: string;
  containers: string[];
  pids: Array<{ name: string; pid: number }>;
  manifestPath?: string;
  contracts?: Record<string, string>;
  chainId?: number;
  runtime?: { dir: string; address: string; env: Record<string, string> };
};

export function readState(): StackState | null {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as StackState;
  } catch {
    return null;
  }
}

export function writeState(state: StackState): void {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}
