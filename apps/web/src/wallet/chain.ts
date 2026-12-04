import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http,
  type Address,
  type PublicClient,
  type WalletClient,
} from "viem";
import type { AppConfig } from "../api/types.ts";

export function chainFromConfig(config: AppConfig) {
  return defineChain({
    id: config.chainId,
    name: config.networkLabel,
    nativeCurrency: config.nativeCurrency,
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
}

export function publicClientFromConfig(config: AppConfig): PublicClient {
  return createPublicClient({
    chain: chainFromConfig(config),
    transport: http(config.rpcUrl),
    pollingInterval: 250,
  });
}

export function injectedProvider(): Eip1193Provider | null {
  if (typeof window === "undefined") return null;
  return window.ethereum ?? null;
}

export function walletClientFromProvider(account: Address): WalletClient {
  const provider = injectedProvider();
  if (!provider) throw new WalletError("No browser wallet detected.");
  return createWalletClient({
    account,
    transport: custom(provider as never),
  });
}

export class WalletError extends Error {
  readonly code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.name = "WalletError";
    this.code = code;
  }
}

export function walletErrorCode(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "number") return code;
  }
  return undefined;
}

export function walletErrorMessage(error: unknown): string {
  const code = walletErrorCode(error);
  if (code === 4001) return "You rejected the wallet request. Nothing was sent.";
  if (code === 4902) return "This network is not configured for InstiFi.";
  if (error instanceof Error && error.message) return error.message;
  return "The wallet request failed.";
}

export function chainIdHex(chainId: number): `0x${string}` {
  return `0x${chainId.toString(16)}`;
}