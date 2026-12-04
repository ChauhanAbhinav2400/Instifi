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

export function signer(m: Manifest, keyName: string, index?: number) {
  const provider = process.env.SIGNER_PROVIDER ?? "env";
  if (provider === "env") {
    const key = process.env[keyName];
    if (!key) throw new Error(`Missing ${keyName}`);
    return privateKeyToAccount(key as Hex);
  }
  if (index !== undefined && m.network === "anvil-test") {
    const accounts = [
      "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
      "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
      "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc",
      "0x976EA74026E726554dB657fA54763abd0C3a0aa9",
      "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
      "0x23618e81E3f5cDf7fE2C3A2f2bA9b5F6C3f0F9f9",
    ];
    if (!accounts[index]) throw new Error("Local account unavailable");
    return accounts[index];
  }
  throw new Error(`Unsupported signer provider ${provider}`);
}

export const addr = (m: Manifest, name: string) => m.contracts[name];

export const enumToStatus = (value: number, names: readonly string[]) =>
  names[value] ?? "UNKNOWN";

export const zero = "0x0000000000000000000000000000000000000000" as Address;