import fs from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

export type Manifest = {
  schemaVersion: "instifi.deployment";
  name: "InstiFi";
  network: "hedera-testnet" | "anvil-test";
  chainId: number;
  rpcUrl: string;
  deploymentBlock: string;
  contracts: Record<string, Address>;
  transactions: Record<string, Hex>;
  loanAsset: { symbol: "iUSDC"; decimals: 6; kind: "hts" | "local-mock"; tokenId?: string };
  oracle: { kind: "chainlink" | "simulation"; feed?: Address; maxAge: number; source: string };
  topics?: { publisher: Address; market: string; decisions: string; economics: string };
  borrower?: Address;
  /** Installment schedule the InstallmentLoan was deployed with, in seconds. */
  schedule?: { intervalSeconds: number; graceSeconds: number };
};

export const manifestPath = () =>
  process.env.DEPLOYMENT_MANIFEST ?? "deployments/local.json";

export function loadManifest(): Manifest {
  return JSON.parse(fs.readFileSync(manifestPath(), "utf8")) as Manifest;
}

export function artifact(name: string) {
  return JSON.parse(
    fs.readFileSync(`contracts/out/${name}.sol/${name}.json`, "utf8"),
  ) as { abi: any[]; bytecode: { object: Hex } };
}

export function chainFor(m: Manifest) {
  return defineChain({
    id: m.chainId,
    name: m.network === "hedera-testnet" ? "Hedera Testnet" : "Anvil Test",
    nativeCurrency:
      m.chainId === 296
        ? { name: "HBAR", symbol: "HBAR", decimals: 18 }
        : { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [m.rpcUrl] } },
  });
}

export function clients(m: Manifest) {
  const chain = chainFor(m);
  const transport = http(m.rpcUrl);
  return {
    publicClient: createPublicClient({ chain, transport, pollingInterval: 250 }),
    wallet: (account: any) => createWalletClient({ chain, account, transport }),
  };
}

export async function read(
  m: Manifest,
  contract: string,
  address: Address,
  fn: string,
  args: readonly unknown[] = [],
): Promise<any> {
  return clients(m).publicClient.readContract({
    address,
    abi: artifact(contract).abi,
    functionName: fn,
    args,
  } as any);
}

export async function confirmed(
  m: Manifest,
  account: any,
  contract: string,
  address: Address,
  fn: string,
  args: readonly unknown[] = [],
) {
  const { publicClient, wallet } = clients(m);
  const abi = artifact(contract).abi;
  const { request } = await publicClient.simulateContract({
    account,
    address,
    abi,
    functionName: fn,
    args,
  } as any);
  const estimate = await publicClient.estimateContractGas({
    account,
    address,
    abi,
    functionName: fn,
    args,
  } as any);
  const hash = await wallet(account).writeContract({
    ...request,
    gas: (estimate * 12n) / 10n,
  } as any);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${fn} reverted`);
  return receipt;
}

export const addr = (m: Manifest, name: string) => m.contracts[name];

export const enumToStatus = (value: number, names: readonly string[]) =>
  names[value] ?? "UNKNOWN";

export const zero = "0x0000000000000000000000000000000000000000" as Address;