import {
  AccountId,
  Client,
  PrivateKey,
  Status,
  TopicMessageSubmitTransaction,
  TransactionId,
  TransactionReceiptQuery,
} from "@hiero-ledger/sdk";
import { keccak256 } from "viem";
import type { OutboxTransport, SubmitResult } from "../db/outbox.ts";
import type { HcsMessageRow } from "../db/store.ts";
import type { TopicKind } from "../db/hcs-mirror.ts";
import { byteLength } from "./envelope.ts";

const MIRROR_TIMEOUT_MS = 8_000;

export function parseHederaKey(value: string): PrivateKey {
  const trimmed = value.trim();
  const parsers = [
    () => PrivateKey.fromStringECDSA(trimmed),
    () => PrivateKey.fromStringED25519(trimmed),
    () => PrivateKey.fromStringDer(trimmed),
    () => PrivateKey.fromString(trimmed),
  ];
  for (const parse of parsers) {
    try {
      return parse();
    } catch {
      // Try the next encoding.
    }
  }
  throw new Error("invalid_env: could not parse a Hedera private key");
}

export interface HederaTransportOptions {
  operatorAccountId: string;
  operatorKey: string;
  /** Signs messages for topics that have a submit key (the market topic does). */
  relayKey?: string;
  network?: "testnet" | "mainnet" | "previewnet";
}

/**
 * Network side of the outbox relay. The relay persists the transaction id before
 * calling `submit`, so `receipt` is the recovery path after a crash: a message
 * that already reached consensus is confirmed instead of being sent twice.
 */
export function createHederaTransport(options: HederaTransportOptions): OutboxTransport {
  const network = options.network ?? "testnet";
  const accountId = AccountId.fromString(options.operatorAccountId);
  const operatorKey = parseHederaKey(options.operatorKey);
  const relayKey = options.relayKey ? parseHederaKey(options.relayKey) : null;

  const client = () => {
    const instance =
      network === "mainnet"
        ? Client.forMainnet()
        : network === "previewnet"
          ? Client.forPreviewnet()
          : Client.forTestnet();
    instance.setOperator(accountId, operatorKey);
    return instance;
  };

  return {
    newTransactionId(): string {
      return TransactionId.generate(accountId).toString();
    },

    async submit(input): Promise<SubmitResult> {
      if (!input.topicId) {
        return { status: "FAILED", error: "topic_not_configured" };
      }
      const message = JSON.stringify(input.payload);
      if (byteLength(message) > 1024) {
        // The SDK would chunk this. Refuse instead: every consumer would have to
        // reassemble, and our envelopes are built to fit.
        return { status: "FAILED", error: `message_too_large:${byteLength(message)}` };
      }

      const instance = client();
      try {
        const transaction = new TopicMessageSubmitTransaction()
          .setTransactionId(TransactionId.fromString(input.transactionId))
          .setTopicId(input.topicId)
          .setMessage(message);
        const frozen = await transaction.freezeWith(instance);
        const signed = relayKey ? await frozen.sign(relayKey) : frozen;
        await signed.execute(instance);
        // `execute` resolves once a node accepted the submission; consensus is
        // confirmed through `receipt`.
        return { status: "UNKNOWN" };
      } catch (error) {
        return { status: "FAILED", error: describeHederaError(error) };
      } finally {
        instance.close();
      }
    },

    async receipt(transactionId): Promise<SubmitResult> {
      const instance = client();
      try {
        const receipt = await new TransactionReceiptQuery()
          .setTransactionId(TransactionId.fromString(transactionId))
          .execute(instance);
        if (receipt.status === Status.Success) return { status: "SUCCESS" };
        return { status: "FAILED", error: `receipt_status:${String(receipt.status)}` };
      } catch (error) {
        return receiptFailure(error);
      } finally {
        instance.close();
      }
    },
  };
}

function describeHederaError(error: unknown): string {
  const status = (error as { status?: unknown }).status;
  const message = (error as Error)?.message ?? "hedera submit failed";
  return status === undefined ? message.slice(0, 240) : `${String(status)}: ${message.slice(0, 200)}`;
}

function receiptFailure(error: unknown): SubmitResult {
  const status = String((error as { status?: unknown }).status ?? "");
  const message = (error as Error)?.message ?? "";
  const combined = `${status} ${message}`;
  if (/RECEIPT_NOT_FOUND|UNKNOWN_TRANSACTION/i.test(combined)) return { status: "UNKNOWN" };
  if (/INVALID_TRANSACTION_ID|INVALID_TOPIC_ID|UNAUTHORIZED|INVALID_SIGNATURE/i.test(combined)) {
    return { status: "FAILED", error: combined.slice(0, 240) };
  }
  return { status: "UNKNOWN" };
}

interface MirrorMessage {
  consensus_timestamp?: string;
  topic_id?: string;
  message?: string;
  sequence_number?: number;
  payer_account_id?: string;
  chunk_info?: unknown;
}

interface MirrorPage {
  messages?: MirrorMessage[];
  links?: { next?: string | null };
}

/**
 * One mirror page of topic messages, already shaped for `mirrorMessagePage`.
 * `afterSequence` is exclusive: the mirror returns sequence numbers greater
 * than it.
 */
export async function fetchTopicMessages(input: {
  mirrorUrl: string;
  chainId: number;
  topicId: string;
  topicKind: TopicKind;
  afterSequence?: string;
  limit?: number;
}): Promise<HcsMessageRow[]> {
  const base = input.mirrorUrl.replace(/\/+$/, "");
  const after = input.afterSequence && input.afterSequence !== "0" ? `&sequencenumber=gt:${input.afterSequence}` : "";
  const url = `${base}/api/v1/topics/${input.topicId}/messages?limit=${input.limit ?? 100}&order=asc${after}`;

  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(MIRROR_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`mirror_topic_lookup_failed: HTTP ${response.status} for ${input.topicId}`);
  }
  const page = (await response.json()) as MirrorPage;

  return (page.messages ?? [])
    .filter((message) => typeof message.sequence_number === "number")
    .map((message) => {
      const raw = Buffer.from(message.message ?? "", "base64");
      const payload = decodePayload(raw);
      return {
        chainId: input.chainId,
        topicId: input.topicId,
        sequenceNumber: String(message.sequence_number),
        topicKind: input.topicKind,
        consensusTimestamp: message.consensus_timestamp ?? "0.0",
        messageType: typeof payload.type === "string" ? payload.type : null,
        messageHash: keccak256(new Uint8Array(raw)),
        payer: message.payer_account_id ?? null,
        payload,
        isChunked: Boolean(message.chunk_info),
      } satisfies HcsMessageRow;
    });
}

function decodePayload(raw: Buffer): Record<string, unknown> {
  const text = raw.toString("utf8");
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to the raw form.
  }
  return { encoding: "base64", raw: raw.toString("base64") };
}
