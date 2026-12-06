import type { BrowserContext, Page } from "@playwright/test";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ANVIL_INDEX, MODE, RPC_URL, anvilAccount } from "./env.ts";

/**
 * An injected EIP-1193 wallet for Playwright. The page gets a thin
 * `window.ethereum` whose `request` calls a Playwright binding; all signing
 * happens here in node.
 *
 * anvil mode: accounts are anvil's unlocked accounts and eth_sendTransaction,
 * personal_sign and eth_signTypedData_v4 are forwarded to anvil.
 * key mode: keys come from E2E_BORROWER_KEY / E2E_OPERATOR_KEY / E2E_KEEPER_KEY;
 * transactions are signed with viem and sent raw to E2E_RPC_URL (Hedera
 * testnet by default). Keys are never logged or sent to the page.
 */

export type Role = "borrower" | "operator" | "keeper";

type RpcError = { code: number; message: string; data?: unknown };
type RpcReply = { result?: unknown; error?: RpcError };

class WalletRpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
  }
}

const KEY_ENV: Record<Role, string> = {
  borrower: "E2E_BORROWER_KEY",
  operator: "E2E_OPERATOR_KEY",
  keeper: "E2E_KEEPER_KEY",
};

function keyAccount(role: Role): PrivateKeyAccount | null {
  const raw = process.env[KEY_ENV[role]]?.trim();
  if (!raw) return null;
  const hex = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  try {
    return privateKeyToAccount(hex);
  } catch {
    throw new Error(`${KEY_ENV[role]} is not a valid private key`);
  }
}

let rpcId = 0;
async function rpc(method: string, params: unknown[] = []): Promise<unknown> {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const body = (await response.json()) as RpcReply;
  if (body.error) throw new WalletRpcError(body.error.code, body.error.message, body.error.data);
  return body.result;
}

export function hasRole(role: Role): boolean {
  return MODE === "anvil" || keyAccount(role) !== null;
}

export function roleAddress(role: Role): Address {
  if (MODE === "anvil") return anvilAccount(ANVIL_INDEX[role]).address;
  const account = keyAccount(role);
  if (!account) throw new Error(`${KEY_ENV[role]} is not set`);
  return account.address;
}

export class TestWallet {
  role: Role;
  /** True once the page called eth_requestAccounts (or autoConnect is on). */
  authorized: boolean;
  /** Next request with this method fails with 4001 (user rejected). */
  rejectNext: string | null = null;
  private chainId: number | null = null;
  private pages = new Set<Page>();

  constructor(options: { role?: Role; autoConnect?: boolean } = {}) {
    this.role = options.role ?? "borrower";
    this.authorized = options.autoConnect ?? true;
  }

  get address(): Address {
    return roleAddress(this.role);
  }

  async attach(context: BrowserContext): Promise<void> {
    await context.exposeBinding("__e2eWalletRequest", async ({ page }, payload: string) => {
      if (page) this.pages.add(page);
      const { method, params } = JSON.parse(payload) as { method: string; params?: unknown[] };
      try {
        return JSON.stringify({ result: await this.handle(method, params ?? []) });
      } catch (error) {
        const e = error as { code?: number; message?: string; data?: unknown };
        return JSON.stringify({
          error: { code: typeof e.code === "number" ? e.code : -32603, message: e.message ?? String(error), data: e.data },
        });
      }
    });
    await context.addInitScript(INIT_SCRIPT);
  }

  /** Switches the active account and tells the page, like a wallet would. */
  async use(role: Role): Promise<void> {
    this.role = role;
    await this.emit("accountsChanged", this.authorized ? [this.address] : []);
  }

  async emit(event: string, payload: unknown): Promise<void> {
    for (const page of this.pages) {
      if (page.isClosed()) continue;
      await page.evaluate(([e, p]) => (window as any).__e2eEmit?.(e, p), [event, payload] as const);
    }
  }

  track(page: Page): void {
    this.pages.add(page);
  }

  private async currentChainId(): Promise<number> {
    if (this.chainId === null) this.chainId = Number.parseInt((await rpc("eth_chainId")) as string, 16);
    return this.chainId;
  }

  async handle(method: string, params: unknown[]): Promise<unknown> {
    if (this.rejectNext === method) {
      this.rejectNext = null;
      throw new WalletRpcError(4001, "User rejected the request.");
    }
    switch (method) {
      case "eth_chainId":
        return `0x${(await this.currentChainId()).toString(16)}`;
      case "net_version":
        return String(await this.currentChainId());
      case "eth_accounts":
        return this.authorized ? [this.address] : [];
      case "eth_requestAccounts":
        this.authorized = true;
        return [this.address];
      case "wallet_revokePermissions":
        this.authorized = false;
        return null;
      case "wallet_requestPermissions":
        this.authorized = true;
        return [{ parentCapability: "eth_accounts" }];
      case "wallet_switchEthereumChain": {
        const wanted = Number.parseInt((params[0] as { chainId: string }).chainId, 16);
        if (wanted !== (await this.currentChainId())) {
          throw new WalletRpcError(4902, `Unrecognized chain ${wanted}.`);
        }
        return null;
      }
      case "wallet_addEthereumChain": {
        const wanted = Number.parseInt((params[0] as { chainId: string }).chainId, 16);
        if (wanted !== (await this.currentChainId())) {
          throw new WalletRpcError(4901, `The test wallet is wired to chain ${await this.currentChainId()}.`);
        }
        return null;
      }
      case "personal_sign":
        return this.personalSign(params[0] as Hex, params[1] as Address);
      case "eth_signTypedData_v4":
        return this.signTypedData(params[0] as Address, params[1] as string);
      case "eth_sendTransaction":
        return this.sendTransaction(params[0] as Record<string, string>);
      default:
        return rpc(method, params);
    }
  }

  private assertFrom(from: string | undefined): void {
    if (from && from.toLowerCase() !== this.address.toLowerCase()) {
      throw new WalletRpcError(4100, `The requested account ${from} is not the active test account.`);
    }
  }

  private async personalSign(data: Hex, from: Address): Promise<Hex> {
    this.assertFrom(from);
    if (MODE === "anvil") return (await rpc("personal_sign", [data, this.address])) as Hex;
    const account = keyAccount(this.role)!;
    return account.signMessage({ message: { raw: data } });
  }

  private async signTypedData(from: Address, json: string): Promise<Hex> {
    this.assertFrom(from);
    if (MODE === "anvil") return (await rpc("eth_signTypedData_v4", [this.address, json])) as Hex;
    const account = keyAccount(this.role)!;
    const typed = JSON.parse(json) as { domain: any; types: Record<string, any>; primaryType: string; message: any };
    const { EIP712Domain: _domain, ...types } = typed.types;
    return account.signTypedData({ domain: typed.domain, types, primaryType: typed.primaryType, message: typed.message });
  }

  private async sendTransaction(tx: Record<string, string>): Promise<Hex> {
    this.assertFrom(tx.from);
    if (MODE === "anvil") return (await rpc("eth_sendTransaction", [{ ...tx, from: this.address }])) as Hex;
    const account = keyAccount(this.role)!;
    const id = await this.currentChainId();
    const chain = defineChain({
      id,
      name: `chain-${id}`,
      nativeCurrency: { name: "Native", symbol: id === 296 ? "HBAR" : "ETH", decimals: 18 },
      rpcUrls: { default: { http: [RPC_URL] } },
    });
    const client = createWalletClient({ account, chain, transport: http(RPC_URL) });
    const big = (value?: string) => (value ? BigInt(value) : undefined);
    return client.sendTransaction({
      account,
      chain,
      to: tx.to as Address | undefined,
      data: tx.data as Hex | undefined,
      value: big(tx.value),
      gas: big(tx.gas),
    } as any);
  }
}

export async function receipt(hash: Hex) {
  const client = createPublicClient({ transport: http(RPC_URL) });
  return client.waitForTransactionReceipt({ hash });
}

/** anvil only: move chain time forward and mine a block. */
export async function timeTravel(seconds: number): Promise<void> {
  if (MODE !== "anvil") throw new Error("time travel is only available on anvil");
  await rpc("evm_increaseTime", [seconds]);
  await rpc("evm_mine", []);
}

export { rpc };

const INIT_SCRIPT = `(() => {
  if (window.ethereum && window.ethereum.__e2e) return;
  const listeners = new Map();
  const provider = {
    __e2e: true,
    isMetaMask: false,
    async request(args) {
      const raw = await window.__e2eWalletRequest(JSON.stringify({ method: args.method, params: args.params || [] }));
      const reply = JSON.parse(raw);
      if (reply.error) {
        const error = new Error(reply.error.message);
        error.code = reply.error.code;
        if (reply.error.data !== undefined) error.data = reply.error.data;
        throw error;
      }
      return reply.result;
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return provider;
    },
    removeListener(event, fn) {
      listeners.get(event)?.delete(fn);
      return provider;
    },
  };
  window.__e2eEmit = (event, payload) => {
    for (const fn of listeners.get(event) || []) fn(payload);
  };
  window.ethereum = provider;
})();`;
