import {
  closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { hostname } from "node:os";
import { keccak256, stringToHex } from "viem";
import { canonicalJson } from "./policy.ts";
import type { Address, EngineDecision, Hex, SignedDecision } from "./types.ts";
export type IntentStatus = "PENDING" | "CONFIRMED" | "FAILED" | "RECONCILE";
export type IntentAction = "SUBMIT" | "REPLACE" | "CANCEL";
export type IntentRecord = { hash: Hex; action: IntentAction; revision: number; at: number; txHash: Hex | null; status: IntentStatus };
export type RequestState = {
  revision: number; lastActionAt: number; offerId: string | null; lastIntentHash: Hex | null;
  intent: IntentRecord | null; decisionIds: string[]; lastDecisionAt: number; lastReasonHash: Hex | null;
};
export type OutboxEntry = { decisionId: string; body: SignedDecision; attempts: number; nextAt: number };
export type OnboardingState = {
  inviteId: string; status: "INVITED" | "JOINED" | "CONSENTED" | "REGISTERED" | "EXPIRED" | "CANCELLED";
  digest: Hex | null; consentSignature: Hex | null;
};
export type AgentState = {
  schemaVersion: "instifi.agent.state.v1"; chainId: number | null; registry: Address | null;
  runtime: Address; agentId: string | null; operator: Address | null; vault: Address | null;
  policyHash: Hex | null; onboarding: OnboardingState | null; requests: Record<string, RequestState>;
  outbox: OutboxEntry[]; actionTimes: number[]; stopped: { at: number; reason: string } | null;
  cursor: string | null; lastTickAt: number | null;
  /** Last processed HCS sequence per topic id. Only advanced after a full page. */
  hcsCursor: Record<string, string>;
};
export class StateError extends Error {
  readonly code: "journal_corrupt" | "journal_schema" | "journal_identity" | "journal_locked";
  constructor(code: StateError["code"], message: string) {
    super(message);
    this.name = "StateError";
    this.code = code;
  }
}
export const stateFilePath = (stateDir: string) => join(stateDir, "agent-state.json");
export function defaultState(identity: {
  runtime: Address;
  chainId?: number | null;
  registry?: Address | null;
}): AgentState {
  return {
    schemaVersion: "instifi.agent.state.v1", chainId: identity.chainId ?? null,
    registry: identity.registry ?? null, runtime: identity.runtime, agentId: null, operator: null,
    vault: null, policyHash: null, onboarding: null, requests: {}, outbox: [], actionTimes: [],
    stopped: null, cursor: null, lastTickAt: null, hcsCursor: {},
  };
}
export function loadState(
  path: string,
  identity: { runtime: Address; chainId?: number | null; registry?: Address | null },
): AgentState {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultState(identity);
    throw new StateError("journal_corrupt", `state file could not be read: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new StateError("journal_corrupt", `state file is not valid JSON: ${path}`);
  }
  const record = asRecord(parsed);
  if (!record) throw new StateError("journal_corrupt", `state file is not an object: ${path}`);
  if (record.schemaVersion !== "instifi.agent.state.v1") {
    throw new StateError("journal_schema", `unsupported state schema in ${path}`);
  }
  const runtime = String(record.runtime ?? "").toLowerCase();
  if (runtime !== identity.runtime.toLowerCase()) {
    throw new StateError("journal_identity", "state file belongs to another runtime");
  }
  if (identity.chainId != null && record.chainId != null && Number(record.chainId) !== identity.chainId) {
    throw new StateError("journal_identity", "state file belongs to another chain");
  }
  if (
    identity.registry &&
    record.registry &&
    String(record.registry).toLowerCase() !== identity.registry.toLowerCase()
  ) {
    throw new StateError("journal_identity", "state file belongs to another registry");
  }
  const base = defaultState(identity);
  return {
    ...base,
    chainId: optionalNumber(record.chainId) ?? base.chainId,
    registry: optionalAddress(record.registry) ?? base.registry,
    runtime: runtime as Address,
    agentId: record.agentId == null ? null : String(record.agentId),
    operator: optionalAddress(record.operator),
    vault: optionalAddress(record.vault),
    policyHash: optionalHex(record.policyHash),
    onboarding: normalizeOnboarding(record.onboarding),
    requests: normalizeRequests(record.requests),
    outbox: normalizeOutbox(record.outbox),
    actionTimes: Array.isArray(record.actionTimes)
      ? record.actionTimes.filter((value): value is number => Number.isSafeInteger(value) && value > 0)
      : [],
    stopped: normalizeStopped(record.stopped),
    cursor: typeof record.cursor === "string" ? record.cursor : null,
    lastTickAt: optionalNumber(record.lastTickAt),
    hcsCursor: normalizeHcsCursor(record.hcsCursor),
  };
}
export function saveState(path: string, state: AgentState): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  const fd = openSync(temp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(state, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
  try {
    const dirFd = openSync(dir, "r");
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch {
    // Directory fsync is not portable; the file fsync above is authoritative.
  }
}
export function emptyRequestState(): RequestState {
  return {
    revision: 0, lastActionAt: 0, offerId: null, lastIntentHash: null,
    intent: null, decisionIds: [], lastDecisionAt: 0, lastReasonHash: null,
  };
}
export function updateRequestState(
  state: AgentState,
  requestId: string,
  patch: Partial<RequestState>,
): RequestState {
  const next = { ...(state.requests[requestId] ?? emptyRequestState()), ...patch };
  state.requests[requestId] = next;
  return next;
}
function intentAction(decision: EngineDecision): IntentAction | null {
  return decision.kind === "BID" ? "SUBMIT" : decision.kind === "REPRICE" ? "REPLACE" : decision.kind === "CANCEL" ? "CANCEL" : null;
}
export function hashIntent(requestId: string, decision: EngineDecision, revision: number): Hex {
  const action = intentAction(decision);
  if (!action || decision.kind === "ABSTAIN") throw new Error("cannot hash an abstain intent");
  return keccak256(stringToHex(canonicalJson({
    requestId,
    action,
    aprBps: decision.kind === "CANCEL" ? null : decision.aprBps,
    collateral: decision.kind === "CANCEL" ? null : decision.collateral.toString(),
    expiresAt: decision.kind === "CANCEL" ? null : decision.expiresAt,
    revision,
  })));
}
export function hasLiveIntent(
  state: AgentState,
  requestId: string,
  intentHash: Hex,
): "duplicate" | "reconcile" | null {
  const request = state.requests[requestId];
  if (!request?.intent) return null;
  if (request.intent.status === "RECONCILE") return "reconcile";
  if (request.intent.status !== "PENDING" && request.intent.status !== "CONFIRMED") return null;
  return request.lastIntentHash?.toLowerCase() === intentHash.toLowerCase() ? "duplicate" : null;
}
export function markPending(
  state: AgentState,
  requestId: string,
  intentHash: Hex,
  decision: EngineDecision,
  at: number,
): RequestState {
  const action = intentAction(decision);
  if (!action) throw new Error("cannot mark an abstain intent pending");
  const existing = state.requests[requestId] ?? emptyRequestState();
  return updateRequestState(state, requestId, {
    lastIntentHash: intentHash,
    intent: {
      hash: intentHash, action,
      revision: action === "REPLACE" ? existing.revision + 1 : existing.revision,
      at, txHash: null, status: "PENDING",
    },
  });
}
export function markBroadcast(state: AgentState, requestId: string, txHash: Hex): RequestState {
  const request = state.requests[requestId] ?? emptyRequestState();
  return updateRequestState(state, requestId, {
    intent: request.intent ? { ...request.intent, txHash, status: "PENDING" } : null,
  });
}
export function markConfirmed(
  state: AgentState,
  requestId: string,
  at: number,
  offerId: string | null | undefined,
  revision: number,
): RequestState {
  const request = state.requests[requestId] ?? emptyRequestState();
  return updateRequestState(state, requestId, {
    revision,
    lastActionAt: at,
    offerId: offerId === undefined ? request.offerId : offerId,
    intent: request.intent ? { ...request.intent, status: "CONFIRMED" } : null,
  });
}
export function markFailed(state: AgentState, requestId: string, reason: string): RequestState {
  const request = state.requests[requestId] ?? emptyRequestState();
  return updateRequestState(state, requestId, {
    lastReasonHash: keccak256(stringToHex(reason)),
    intent: request.intent ? { ...request.intent, status: "FAILED" } : null,
  });
}
export function markReconcile(state: AgentState, requestId: string): RequestState {
  const request = state.requests[requestId] ?? emptyRequestState();
  return updateRequestState(state, requestId, {
    intent: request.intent ? { ...request.intent, status: "RECONCILE" } : null,
  });
}
export function pruneActionTimes(state: AgentState, now: number): void {
  state.actionTimes = state.actionTimes.filter((value) => value > now - 3600);
}
export function actionsThisHour(state: AgentState, now: number): number {
  pruneActionTimes(state, now);
  return state.actionTimes.length;
}
export const canAct = (state: AgentState, now: number, max: number) => actionsThisHour(state, now) < max;
export const recordAction = (state: AgentState, at: number) => void state.actionTimes.push(at);
export function appendDecisionId(state: AgentState, requestId: string, decisionId: string): void {
  const request = state.requests[requestId] ?? emptyRequestState();
  request.decisionIds.push(decisionId);
  if (request.decisionIds.length > 50) request.decisionIds = request.decisionIds.slice(-50);
  state.requests[requestId] = request;
}
export function acquireStateLock(path: string): () => void {
  const lockPath = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    const existing = JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: number; host?: string; at?: number };
    const alive = existing.pid && processAlive(existing.pid);
    const age = Date.now() - (existing.at ?? 0);
    if (alive && existing.host === hostname() && age < 120_000) {
      throw new StateError("journal_locked", `state file is locked by pid ${existing.pid}`);
    }
    unlinkSync(lockPath);
  } catch (error) {
    if (error instanceof StateError) throw error;
    try {
      unlinkSync(lockPath);
    } catch {
      // No lock file to remove.
    }
  }
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now() }), { mode: 0o600 });
  return () => {
    try {
      unlinkSync(lockPath);
    } catch {
      // Already removed.
    }
  };
}
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function normalizeRequests(value: unknown): Record<string, RequestState> {
  const record = asRecord(value);
  if (!record) return {};
  const out: Record<string, RequestState> = {};
  for (const [key, child] of Object.entries(record)) {
    const parsed = asRecord(child);
    if (!parsed) continue;
    out[key] = {
      ...emptyRequestState(),
      revision: optionalNumber(parsed.revision) ?? 0,
      lastActionAt: optionalNumber(parsed.lastActionAt) ?? 0,
      offerId: stringOrNull(parsed.offerId),
      lastIntentHash: optionalHex(parsed.lastIntentHash),
      intent: normalizeIntent(parsed.intent),
      decisionIds: Array.isArray(parsed.decisionIds)
        ? parsed.decisionIds.filter((id): id is string => typeof id === "string")
        : [],
      lastDecisionAt: optionalNumber(parsed.lastDecisionAt) ?? 0,
      lastReasonHash: optionalHex(parsed.lastReasonHash),
    };
  }
  return out;
}
function normalizeIntent(value: unknown): IntentRecord | null {
  const record = asRecord(value);
  if (!record) return null;
  const hash = optionalHex(record.hash);
  const action = record.action;
  const status = record.status;
  if (!hash) return null;
  if (action !== "SUBMIT" && action !== "REPLACE" && action !== "CANCEL") return null;
  if (status !== "PENDING" && status !== "CONFIRMED" && status !== "FAILED" && status !== "RECONCILE") return null;
  return {
    hash, action,
    revision: optionalNumber(record.revision) ?? 0,
    at: optionalNumber(record.at) ?? 0,
    txHash: optionalHex(record.txHash),
    status,
  };
}
function normalizeOnboarding(value: unknown): OnboardingState | null {
  const record = asRecord(value);
  if (!record) return null;
  const inviteId = typeof record.inviteId === "string" ? record.inviteId : null;
  const status = record.status;
  if (!inviteId) return null;
  if (!["INVITED", "JOINED", "CONSENTED", "REGISTERED", "EXPIRED", "CANCELLED"].includes(String(status))) {
    return null;
  }
  return {
    inviteId,
    status: status as OnboardingState["status"],
    digest: optionalHex(record.digest),
    consentSignature: optionalSignature(record.consentSignature),
  };
}
function normalizeOutbox(value: unknown): OutboxEntry[] {
  if (!Array.isArray(value)) return [];
  const out: OutboxEntry[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const body = asRecord(record?.body);
    const signature = optionalSignature(record?.signature);
    if (!record || typeof record.decisionId !== "string" || !body || !signature) continue;
    out.push({
      decisionId: record.decisionId,
      body: record.body as SignedDecision,
      attempts: optionalNumber(record.attempts) ?? 0,
      nextAt: optionalNumber(record.nextAt) ?? 0,
    });
  }
  return out;
}
function normalizeHcsCursor(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) return {};
  const out: Record<string, string> = {};
  for (const [topicId, cursor] of Object.entries(record)) {
    if (!/^\d+\.\d+\.\d+$/.test(topicId)) continue;
    if (typeof cursor !== "string" || !/^\d+$/.test(cursor)) continue;
    out[topicId] = cursor;
  }
  return out;
}
function normalizeStopped(value: unknown): { at: number; reason: string } | null {
  const record = asRecord(value);
  if (!record || !Number.isSafeInteger(record.at) || typeof record.reason !== "string") return null;
  return { at: Number(record.at), reason: record.reason };
}
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
function stringOrNull(value: unknown): string | null {
  return value == null ? null : String(value);
}
function optionalNumber(value: unknown): number | null {
  return Number.isSafeInteger(value) ? Number(value) : null;
}
function optionalAddress(value: unknown): Address | null {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) ? (value.toLowerCase() as Address) : null;
}
function optionalHex(value: unknown): Hex | null {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value) ? (value.toLowerCase() as Hex) : null;
}
function optionalSignature(value: unknown): Hex | null {
  return typeof value === "string" && /^0x[0-9a-fA-F]{130}$/.test(value) ? (value.toLowerCase() as Hex) : null;
}
