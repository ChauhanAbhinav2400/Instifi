import { createHash } from "node:crypto";
import { AppError } from "./errors.ts";
import { canonicalJson } from "../../../packages/protocol/src/index.ts";

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

interface Entry {
  requestHash: string;
  status: "pending" | "done";
  responseStatus: number | null;
  responseBody: unknown;
  expiresAt: number;
}

export interface ReplayResult {
  kind: "replay";
  status: number;
  body: unknown;
}

export interface FreshResult {
  kind: "fresh";
}

export type IdempotencyStart = ReplayResult | FreshResult;

/**
 * In-memory idempotency records with the same semantics as the planned table:
 * key scope is `(route, actor, key)`, the request hash is sha256 over canonical
 * JSON, and records are retained for 24 hours.
 */
export class IdempotencyStore {
  private entries = new Map<string, Entry>();

  constructor(private readonly now: () => number) {}

  private key(scope: string, actor: string, key: string): string {
    return `${scope}|${actor.toLowerCase()}|${key}`;
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }

  requireKey(value: string | undefined): string {
    if (!value) {
      throw new AppError("idempotency_key_required", "Idempotency-Key header is required for this route.");
    }
    if (!IDEMPOTENCY_KEY.test(value)) {
      throw new AppError(
        "invalid_request",
        "Idempotency-Key must match ^[A-Za-z0-9._:-]{8,128}$.",
      );
    }
    return value;
  }

  static requestHash(body: unknown): string {
    return createHash("sha256").update(canonicalJson(body), "utf8").digest("hex");
  }

  start(scope: string, actor: string, key: string, requestHash: string): IdempotencyStart {
    this.sweep();
    const entry = this.entries.get(this.key(scope, actor, key));
    if (!entry) return { kind: "fresh" };
    if (entry.requestHash !== requestHash) {
      throw new AppError("idempotency_conflict", "Idempotency-Key was used with a different request body.");
    }
    if (entry.status === "pending") {
      throw new AppError("idempotency_in_progress", "The same request is still in progress.", {
        retryAfterSeconds: 1,
      });
    }
    return { kind: "replay", status: entry.responseStatus ?? 200, body: entry.responseBody };
  }

  markPending(scope: string, actor: string, key: string, requestHash: string): void {
    this.entries.set(this.key(scope, actor, key), {
      requestHash,
      status: "pending",
      responseStatus: null,
      responseBody: null,
      expiresAt: this.now() + 86_400,
    });
  }

  complete(
    scope: string,
    actor: string,
    key: string,
    requestHash: string,
    status: number,
    body: unknown,
  ): void {
    this.entries.set(this.key(scope, actor, key), {
      requestHash,
      status: "done",
      responseStatus: status,
      responseBody: body,
      expiresAt: this.now() + 86_400,
    });
  }

  abandon(scope: string, actor: string, key: string): void {
    this.entries.delete(this.key(scope, actor, key));
  }
}