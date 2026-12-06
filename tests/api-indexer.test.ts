import test from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics, type Log } from "viem";
import { openMemoryStore } from "../apps/api/src/db/index.ts";
import { seedIndexerCursor } from "../apps/api/src/db/projections.ts";
import { EVENT_ABIS } from "../apps/api/src/indexer/abis.ts";
import { decodeContractLogs, ingestEventBatch, nextRange } from "../apps/api/src/indexer/worker.ts";

const chainId = 296;
const contract = "0x00000000000000000000000000000000000000aa" as const;
const txHash = `0x${"11".repeat(32)}` as const;
const blockHash = `0x${"22".repeat(32)}` as const;
const borrower = "0x00000000000000000000000000000000000000bb" as const;

const offerAcceptedAbi = [
  {
    type: "event",
    name: "OfferAccepted",
    inputs: [
      { type: "uint64", name: "offerId", indexed: true },
      { type: "uint64", name: "requestId", indexed: true },
      { type: "uint64", name: "loanId", indexed: true },
      { type: "address", name: "borrower", indexed: false },
    ],
  },
] as const;

function offerAcceptedLog(): Log {
  return {
    address: contract,
    topics: encodeEventTopics({
      abi: offerAcceptedAbi,
      eventName: "OfferAccepted",
      args: { offerId: 1n, requestId: 2n, loanId: 3n },
    }),
    data: encodeAbiParameters([{ type: "address", name: "borrower" }], [borrower]),
    blockNumber: 100n,
    blockHash,
    transactionHash: txHash,
    transactionIndex: 0,
    logIndex: 5,
    removed: false,
  } as Log;
}

test("the batch range advances by the configured size", () => {
  assert.deepEqual(nextRange("10", 100, 40), { from: 11, to: 50 });
  assert.deepEqual(nextRange("10", 20, 40), { from: 11, to: 20 });
  assert.equal(nextRange("100", 100, 40), null);
  assert.equal(nextRange("100", 99, 40), null);
});

test("logs decode into lowercase, bigint-free event payloads", () => {
  const events = decodeContractLogs({
    chainId,
    logs: [offerAcceptedLog()],
    contracts: { CreditMarketplace: contract },
    blockTimes: new Map([["100", 1_700_000_000]]),
  });

  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.eventName, "OfferAccepted");
  assert.equal(event.txHash, txHash);
  assert.equal(event.blockTime, 1_700_000_000);
  assert.deepEqual(event.payload, {
    offerId: "1",
    requestId: "2",
    loanId: "3",
    borrower,
  });
  assert.match(event.topic0, /^0x[0-9a-f]{64}$/);
});

test("a log from another contract is ignored", () => {
  const events = decodeContractLogs({
    chainId,
    logs: [offerAcceptedLog()],
    contracts: { CreditMarketplace: "0x00000000000000000000000000000000000000ff" },
    blockTimes: new Map(),
  });
  assert.equal(events.length, 0);
});

test("ingesting a batch stores the event, queues the market message and dedupes", async () => {
  const store = openMemoryStore();
  await seedIndexerCursor(store, { chainId, deploymentBlock: "100" });
  const events = decodeContractLogs({
    chainId,
    logs: [offerAcceptedLog()],
    contracts: { CreditMarketplace: contract },
    blockTimes: new Map([["100", 1_700_000_000]]),
  });

  const first = await ingestEventBatch(store, {
    chainId,
    events,
    from: "100",
    to: "100",
    marketTopicId: "0.0.1234",
  });
  assert.equal(first.inserted, 1);
  assert.equal(first.outboxInserted, 1);
  assert.equal(first.cursor, "100");

  const cursor = await store.getCursor(chainId, "logs");
  assert.equal(cursor?.blockNumber, "100");

  const outbox = await store.listOutbox();
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].kind, "HCS_MARKET");
  assert.equal(outbox[0].topicId, "0.0.1234");
  assert.equal(outbox[0].payload.type, "market.event");
  assert.equal(outbox[0].payload.eventName, "OfferAccepted");

  const replay = await ingestEventBatch(store, {
    chainId,
    events,
    from: "100",
    to: "100",
    marketTopicId: "0.0.1234",
  });
  assert.equal(replay.inserted, 0);
  assert.equal(replay.outboxInserted, 0);
  await store.close();
});
test("registry logs reach the agent row the decision check reads", async () => {
  const store = openMemoryStore();
  const registry = "0x00000000000000000000000000000000000000c1" as const;
  const metadata = "0x00000000000000000000000000000000000000c2" as const;
  const operator = "0x00000000000000000000000000000000000000d1" as const;
  const runtime = "0x00000000000000000000000000000000000000d2" as const;
  const vault = "0x00000000000000000000000000000000000000d3" as const;
  const metadataHash = `0x${"aa".repeat(32)}` as const;
  const policyHash = `0x${"bb".repeat(32)}` as const;
  const uriHash = `0x${"cc".repeat(32)}` as const;

  const agentAbi = EVENT_ABIS.LenderAgentRegistry;
  const hashesAbi = EVENT_ABIS.MetadataRegistry;
  const registered = {
    address: registry,
    topics: encodeEventTopics({
      abi: agentAbi,
      eventName: "AgentRegistered",
      args: { agentId: 4n, operator, runtime },
    }),
    data: encodeAbiParameters(
      [{ type: "address" }, { type: "bytes32" }],
      [vault, uriHash],
    ),
    blockNumber: 100n,
    blockHash,
    transactionHash: txHash,
    transactionIndex: 0,
    logIndex: 0,
    removed: false,
  } as Log;
  const hashes = {
    address: metadata,
    topics: encodeEventTopics({
      abi: hashesAbi,
      eventName: "HashesSet",
      args: { agentId: 4n },
    }),
    data: encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }],
      [metadataHash, policyHash, 1_700_000_000n],
    ),
    blockNumber: 101n,
    blockHash,
    transactionHash: txHash,
    transactionIndex: 0,
    logIndex: 0,
    removed: false,
  } as Log;

  await seedIndexerCursor(store, { chainId, deploymentBlock: "100" });
  const retired = {
    address: registry,
    topics: encodeEventTopics({
      abi: agentAbi,
      eventName: "AgentStatusChanged",
      args: { agentId: 4n },
    }),
    data: encodeAbiParameters([{ type: "uint8" }], [3]),
    blockNumber: 102n,
    blockHash,
    transactionHash: txHash,
    transactionIndex: 0,
    logIndex: 0,
    removed: false,
  } as Log;

  const events = decodeContractLogs({
    chainId,
    logs: [registered, hashes, retired],
    contracts: { LenderAgentRegistry: registry, MetadataRegistry: metadata },
    blockTimes: new Map([
      ["100", 1_700_000_000],
      ["101", 1_700_000_030],
      ["102", 1_700_000_060],
    ]),
  });
  assert.equal(events.length, 3);

  await ingestEventBatch(store, {
    chainId,
    events,
    from: "100",
    to: "102",
    marketTopicId: null,
  });

  const agent = await store.getAgent(chainId, "4");
  assert.equal(agent?.operatorAddress, operator);
  assert.equal(agent?.runtimeAddress, runtime);
  assert.equal(agent?.metadataHash, metadataHash);
  assert.equal(agent?.policyHash, policyHash);
  assert.equal(agent?.status, "RETIRED");
  await store.close();
});
