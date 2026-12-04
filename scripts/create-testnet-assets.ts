import {
  AccountId,
  Client,
  PrivateKey,
  TokenCreateTransaction,
  TokenSupplyType,
  TokenType,
  TopicCreateTransaction,
} from "@hiero-ledger/sdk";
import {
  DEPLOYMENTS_DIR,
  exists,
  fail,
  isMain,
  readJson,
  requireEnv,
  writeJson,
} from "./lib/common.ts";
import path from "node:path";

const HTS_FILE = path.join(DEPLOYMENTS_DIR, "hts-testnet.json");
const HCS_FILE = path.join(DEPLOYMENTS_DIR, "hcs-testnet.json");
const BUSDC_DECIMALS = 6;
const BUSDC_SUPPLY = 10_000_000n * 10n ** BigInt(BUSDC_DECIMALS);

type HtsSidecar = {
  schemaVersion: "instifi.hts";
  chainId: 296;
  symbol: "iUSDC";
  name: string;
  decimals: number;
  tokenId: string;
  evmAddress: `0x${string}`;
  treasury: string;
  supplyType: "INFINITE";
  initialSupply: string;
  transactionId: string;
  createdAt: string;
};

type HcsSidecar = {
  schemaVersion: "instifi.hcs";
  chainId: 296;
  publisher: `0x${string}`;
  topics: { market?: string; decisions?: string; economics?: string };
  transactions: { market?: string; decisions?: string; economics?: string };
  createdAt: string;
  complete: boolean;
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

function evmAddressOf(key: PrivateKey): `0x${string}` {
  return `0x${key.publicKey.toEvmAddress().toLowerCase()}`;
}

function clientFor(accountVar: string, keyVar: string): Client {
  const accountId = requireEnv(accountVar);
  const key = parseKey(requireEnv(keyVar));
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(accountId), key);
  return client;
}

async function createBusdc(only: boolean): Promise<void> {
  if (!only) return;
  if (exists(HTS_FILE)) {
    const existing = readJson<HtsSidecar>(HTS_FILE);
    throw new Error(
      `existing_evidence: ${HTS_FILE} already records iUSDC ${existing.tokenId} (${existing.evmAddress}); ` +
        "reconcile it instead of creating a duplicate",
    );
  }

  const treasuryKey = parseKey(requireEnv("HTS_OPERATOR_PRIVATE_KEY"));
  const client = clientFor("HTS_OPERATOR_ACCOUNT_ID", "HTS_OPERATOR_PRIVATE_KEY");
  const treasury = AccountId.fromString(requireEnv("HTS_OPERATOR_ACCOUNT_ID"));

  try {
    // Infinite supply plus a treasury supply key: the faucet can top the
    // treasury up forever instead of running dry at a hard cap.
    const response = await new TokenCreateTransaction()
      .setTokenName("InstiFi Test USDC")
      .setTokenSymbol("iUSDC")
      .setDecimals(BUSDC_DECIMALS)
      .setTokenType(TokenType.FungibleCommon)
      .setSupplyType(TokenSupplyType.Infinite)
      .setInitialSupply(BUSDC_SUPPLY)
      .setSupplyKey(treasuryKey.publicKey)
      .setTreasuryAccountId(treasury)
      .freezeWith(client)
      .execute(client);

    const receipt = await response.getReceipt(client);
    if (!receipt.tokenId) throw new Error("hts_create_failed: receipt has no tokenId");

    const tokenId = receipt.tokenId.toString();
    const evmAddress = `0x${receipt.tokenId.toEvmAddress().toLowerCase()}` as `0x${string}`;
    const sidecar: HtsSidecar = {
      schemaVersion: "instifi.hts",
      chainId: 296,
      symbol: "iUSDC",
      name: "InstiFi Test USDC",
      decimals: BUSDC_DECIMALS,
      tokenId,
      evmAddress,
      treasury: treasury.toString(),
      supplyType: "INFINITE",
      initialSupply: BUSDC_SUPPLY.toString(),
      transactionId: response.transactionId.toString(),
      createdAt: new Date().toISOString(),
    };

    writeJson(HTS_FILE, sidecar);
    console.log(
      `iUSDC created: tokenId=${tokenId} evmAddress=${evmAddress} tx=${response.transactionId.toString()}`,
    );
    console.log(`wrote ${HTS_FILE.replace(`${process.cwd()}/`, "")}`);
  } finally {
    client.close();
  }
}

function emptyHcs(publisher: `0x${string}`): HcsSidecar {
  return {
    schemaVersion: "instifi.hcs",
    chainId: 296,
    publisher,
    topics: {},
    transactions: {},
    createdAt: new Date().toISOString(),
    complete: false,
  };
}

async function createHcs(only: boolean): Promise<void> {
  if (!only) return;

  const publisher = requireEnv("HCS_RELAY_SIGNER_ADDRESS").toLowerCase() as `0x${string}`;
  const relayKey = parseKey(requireEnv("HCS_RELAY_SIGNER_PRIVATE_KEY"));
  if (evmAddressOf(relayKey) !== publisher) {
    throw new Error(
      "publisher_mismatch: HCS_RELAY_SIGNER_ADDRESS does not match HCS_RELAY_SIGNER_PRIVATE_KEY",
    );
  }

  let sidecar: HcsSidecar;
  if (exists(HCS_FILE)) {
    sidecar = readJson<HcsSidecar>(HCS_FILE);
    if (sidecar.chainId !== 296) throw new Error(`topic_mismatch: ${HCS_FILE} chainId is not 296`);
    if (sidecar.publisher.toLowerCase() !== publisher) {
      throw new Error(`topic_mismatch: ${HCS_FILE} publisher does not match the current relay key`);
    }
    if (sidecar.complete) {
      console.log(`hcs already complete: ${HCS_FILE.replace(`${process.cwd()}/`, "")}`);
      return;
    }
    console.log("resuming partial HCS evidence; confirmed topics are never recreated");
  } else {
    sidecar = emptyHcs(publisher);
    writeJson(HCS_FILE, sidecar);
  }

  const client = clientFor("HCS_OPERATOR_ACCOUNT_ID", "HCS_OPERATOR_PRIVATE_KEY");
  const roles = ["market", "decisions", "economics"] as const;

  try {
    for (const role of roles) {
      if (sidecar.topics[role]) continue;

      const transaction = new TopicCreateTransaction().setTopicMemo(`instifi:${role}:testnet`);
      if (role === "market") transaction.setSubmitKey(relayKey.publicKey);

      const response = await transaction.execute(client);
      const receipt = await response.getReceipt(client);
      if (!receipt.topicId) throw new Error(`hcs_create_failed: ${role} receipt has no topicId`);

      sidecar.topics[role] = receipt.topicId.toString();
      sidecar.transactions[role] = response.transactionId.toString();
      writeJson(HCS_FILE, sidecar);
      console.log(
        `${role} topic created: ${sidecar.topics[role]} tx=${response.transactionId.toString()}`,
      );
    }
  } finally {
    client.close();
  }

  sidecar.complete = true;
  writeJson(HCS_FILE, sidecar);
  console.log(
    `market=${sidecar.topics.market} decisions=${sidecar.topics.decisions} economics=${sidecar.topics.economics} publisher=${publisher}`,
  );
  console.log(`wrote ${HCS_FILE.replace(`${process.cwd()}/`, "")}`);
}

function arg(name: string): string | undefined {
  const argv = process.argv.slice(2);
  const withEquals = argv.find((entry) => entry.startsWith(`--${name}=`));
  if (withEquals) return withEquals.slice(name.length + 3);
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

if (isMain(import.meta.url)) {
  const target = arg("only");
  if (target && target !== "hts" && target !== "hcs") {
    fail(new Error(`invalid_argument: --only must be hts or hcs`));
  }

  createBusdc(target !== "hcs")
    .then(() => createHcs(target !== "hts"))
    .catch(fail);
}