import { AccountId, Client, PrivateKey, TokenAssociateTransaction, TransferTransaction } from "@hiero-ledger/sdk";
import { getAddress, isAddress, parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { artifact, clients, type Manifest } from "../packages/chain/src/index.ts";
import {
  DEPLOYMENTS_DIR,
  exists,
  fail,
  isMain,
  readJson,
  requireEnv,
  requirePrivateKey,
} from "./lib/common.ts";
import path from "node:path";

const HTS_FILE = path.join(DEPLOYMENTS_DIR, "hts-testnet.json");
const MANIFEST_FILE = path.join(DEPLOYMENTS_DIR, "hedera-testnet.json");

type HtsSidecar = {
  tokenId: string;
  evmAddress: Address;
  decimals: number;
};

function parseKey(text: string): PrivateKey {
  const value = text.trim();
  for (const parser of [
    () => PrivateKey.fromStringECDSA(value),
    () => PrivateKey.fromStringED25519(value),
    () => PrivateKey.fromStringDer(value),
    () => PrivateKey.fromString(value),
  ]) {
    try {
      return parser();
    } catch {
      // Try the next encoding.
    }
  }
  throw new Error("invalid_env: could not parse a Hedera private key");
}

function evmAddressOf(key: PrivateKey): Address {
  return getAddress(`0x${key.publicKey.toEvmAddress()}`);
}

function operatorClient(): Client {
  const client = Client.forTestnet();
  client.setOperator(
    AccountId.fromString(requireEnv("HTS_OPERATOR_ACCOUNT_ID")),
    parseKey(requireEnv("HTS_OPERATOR_PRIVATE_KEY")),
  );
  return client;
}

function mirrorBase(): string {
  return requireEnv("HEDERA_MIRROR_URL").replace(/\/+$/, "");
}

async function resolveAccount(address: Address): Promise<string> {
  const response = await fetch(`${mirrorBase()}/api/v1/accounts/${address}`, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`mirror_lookup_failed: ${address} returned HTTP ${response.status}`);
  }
  const body = (await response.json()) as { account?: string };
  if (!body.account) throw new Error(`mirror_lookup_failed: no account for ${address}`);
  return body.account;
}

async function isAssociated(accountId: string, tokenId: string): Promise<boolean> {
  const response = await fetch(`${mirrorBase()}/api/v1/accounts/${accountId}/tokens?limit=100`, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`mirror_lookup_failed: tokens for ${accountId} returned HTTP ${response.status}`);
  }
  const body = (await response.json()) as { tokens?: Array<{ token_id?: string }> };
  return (body.tokens ?? []).some((entry) => entry.token_id === tokenId);
}

async function associate(
  accountId: string,
  tokenId: string,
  key: PrivateKey,
  client: Client,
): Promise<string> {
  const associationClient = Client.forTestnet();
  associationClient.setOperator(AccountId.fromString(accountId), key);

  try {
    const response = await new TokenAssociateTransaction()
      .setAccountId(accountId)
      .setTokenIds([tokenId])
      .freezeWith(associationClient)
      .execute(associationClient);
    await response.getReceipt(associationClient);
    return response.transactionId.toString();
  } finally {
    associationClient.close();
  }
}

async function transfer(
  client: Client,
  tokenId: string,
  to: string,
  amount: bigint,
): Promise<string> {
  const from = AccountId.fromString(requireEnv("HTS_OPERATOR_ACCOUNT_ID"));
  const response = await new TransferTransaction()
    .addTokenTransfer(tokenId, from, -amount)
    .addTokenTransfer(tokenId, to, amount)
    .execute(client);
  await response.getReceipt(client);
  return response.transactionId.toString();
}

async function mintTWeth(recipients: Address[], amount: string, manifest: Manifest): Promise<void> {
  const address = manifest.contracts.CollateralToken;
  if (!address) throw new Error("token_mismatch: manifest has no CollateralToken address");

  const account = privateKeyToAccount(requirePrivateKey("HEDERA_DEPLOYER_PRIVATE_KEY"));
  const { publicClient, wallet } = clients(manifest);
  const value = parseUnits(amount, 18);

  for (const recipient of recipients) {
    const hash = await wallet(account).writeContract({
      address,
      abi: artifact("MockToken").abi as any,
      functionName: "mint",
      args: [recipient, value],
    } as any);
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (receipt.status !== "success") throw new Error(`mint reverted for ${recipient} (${hash})`);
    console.log(`minted ${amount} tWETH -> ${recipient} tx=${hash}`);
  }
}

function arg(name: string): string | undefined {
  const argv = process.argv.slice(2);
  const withEquals = argv.find((entry) => entry.startsWith(`--${name}=`));
  if (withEquals) return withEquals.slice(name.length + 3);
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

function positional(): string[] {
  const valueFlags = new Set(["amount", "tweth"]);
  const argv = process.argv.slice(2);
  const values: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const entry = argv[i];
    if (entry.startsWith("--")) {
      const [name, inline] = entry.slice(2).split("=", 2);
      if (!inline && valueFlags.has(name)) i += 1;
      continue;
    }
    values.push(entry);
  }
  return values;
}

async function main(): Promise<void> {
  const recipients = positional();
  if (recipients.length === 0) {
    throw new Error("usage: fund-testnet <0xaddress> [more addresses] [--amount 1000] [--tweth 10]");
  }
  for (const value of recipients) {
    if (!isAddress(value)) throw new Error(`invalid_argument: ${value} is not an EVM address`);
  }
  const addresses = recipients.map((value) => getAddress(value)) as Address[];

  const amount = arg("amount") ?? "1000";
  const twethAmount = arg("tweth") ?? "10";
  const busdcOnly = process.argv.includes("--busdc-only");
  const twethOnly = process.argv.includes("--tweth-only");
  const dryRun = process.argv.includes("--dry-run");

  if (!exists(HTS_FILE)) throw new Error(`missing_evidence: ${HTS_FILE} is required`);
  if (!exists(MANIFEST_FILE)) throw new Error(`missing_evidence: ${MANIFEST_FILE} is required`);
  const sidecar = readJson<HtsSidecar>(HTS_FILE);
  const manifest = readJson<Manifest>(MANIFEST_FILE);

  if (manifest.chainId !== 296) throw new Error("chain_mismatch: manifest is not chain 296");
  if (sidecar.decimals !== 6) throw new Error("decimals_mismatch: iUSDC sidecar is not 6 decimals");

  if (!twethOnly) {
    const smallest = parseUnits(amount, 6);
    console.log(
      `funding ${addresses.length} address(es) with ${amount} iUSDC (token ${sidecar.tokenId})`,
    );

    const client = operatorClient();

    const recipientKeys = new Map<Address, PrivateKey>();
    const keyList = (process.env.FUND_RECIPIENT_PRIVATE_KEYS ?? process.env.FUND_RECIPIENT_PRIVATE_KEY ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    for (const raw of keyList) {
      try {
        const key = parseKey(raw);
        recipientKeys.set(evmAddressOf(key), key);
      } catch {
        client.close();
        throw new Error("invalid_env: FUND_RECIPIENT_PRIVATE_KEYS contains an unparsable key");
      }
    }

    const failures: string[] = [];
    try {
      for (const address of addresses) {
        try {
          const accountId = await resolveAccount(address);
          if (dryRun) {
            console.log(`dry-run: ${address} is ${accountId}, would transfer ${amount} iUSDC`);
            continue;
          }

          if (!(await isAssociated(accountId, sidecar.tokenId))) {
            const key = recipientKeys.get(address);
            if (!key) {
              failures.push(address);
              console.error(
                `needs_association: ${address} (${accountId}) is not associated with token ${sidecar.tokenId}; ` +
                  "associate the wallet or set FUND_RECIPIENT_PRIVATE_KEY for it, then retry",
              );
              continue;
            }
            const associationTx = await associate(accountId, sidecar.tokenId, key, client);
            console.log(`associated ${address} (${accountId}) tx=${associationTx}`);
          }

          const tx = await transfer(client, sidecar.tokenId, accountId, smallest);
          console.log(`seed capital, not revenue: ${amount} iUSDC -> ${address} tx=${tx}`);
        } catch (error) {
          failures.push(address);
          console.error(`fund_failed: ${address}: ${(error as Error).message}`);
        }
      }
    } finally {
      client.close();
    }

    if (failures.length > 0) {
      throw new Error(`funding incomplete for ${failures.length} address(es)`);
    }
  }

  if (!busdcOnly) {
    if (dryRun) {
      console.log(`dry-run: would mint ${twethAmount} tWETH to ${addresses.length} address(es)`);
    } else {
      await mintTWeth(addresses, twethAmount, manifest);
    }
  }
}

if (isMain(import.meta.url)) {
  main().catch(fail);
}