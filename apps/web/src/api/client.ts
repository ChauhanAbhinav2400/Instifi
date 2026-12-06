import type { ApiErrorCode } from "./types.ts";
import { normalizeResponse } from "./normalize.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;
  readonly requestId?: string;

  constructor(options: {
    status: number;
    code: ApiErrorCode;
    message: string;
    details?: Record<string, unknown>;
    requestId?: string;
  }) {
    super(options.message);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.requestId = options.requestId;
  }
}

export function isApiError(value: unknown, code?: ApiErrorCode): value is ApiError {
  if (!(value instanceof ApiError)) return false;
  if (!code) return true;
  return value.code === code;
}

const NETWORK_COPY =
  "The platform API is unreachable. Check your connection and retry.";

export function errorCopy(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 0) return NETWORK_COPY;
    switch (error.code) {
      case "validation_failed":
        return "Check the highlighted fields and try again.";
      case "not_found":
        return "That record no longer exists. Refresh the page.";
      case "conflict":
      case "duplicate":
        return "This action was already completed. Refresh to see the latest state.";
      case "needs_association":
        return "This token is not associated with your account yet.";
      case "unauthorized":
        return "The connected wallet is not authorized for this action.";
      case "rate_limited":
        return "Too many requests. Wait a moment and retry.";
      case "not_configured":
        return "Not configured on this deployment.";
      case "idempotency_key_required":
        return "Retry the action; this request was missing its idempotency key.";
      case "capability_unavailable":
        return "This feature is unavailable on this deployment.";
      case "oracle_stale":
        return "The price oracle is stale. This action is blocked until a fresh price is available.";
      case "manifest_invalid":
        return "The deployment manifest is invalid. Product actions are disabled.";
      case "upstream_unavailable":
        return "The chain or platform service is unavailable. No transaction was sent.";
      case "internal":
        return "The platform could not complete this request. Retry in a moment.";
      default:
        return error.message || "The platform could not complete this request.";
    }
  }
  if (error instanceof Error && error.message) return error.message;
  return "The platform could not complete this request. Retry in a moment.";
}

async function parseBody(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  /** Stable across retries when the caller wants replay protection. */
  idempotencyKey?: string;
  /** Abort a stuck request instead of leaving the UI on a spinner. */
  timeoutMs?: number;
};

/**
 * Every write needs a key: the API rejects writes without one on faucet,
 * decisions and onboarding. A fresh key per call matches user-initiated
 * actions; callers that retry a prepared payload pass their own.
 */
function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `key_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (method === "POST" || method === "PUT" || method === "DELETE") {
    headers["idempotency-key"] = options.idempotencyKey ?? newIdempotencyKey();
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      // React Query owns freshness. Letting the browser serve a cached GET for
      // the API's max-age showed pre-transaction state right after a receipt.
      cache: "no-cache",
      signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });
  } catch (cause) {
    throw new ApiError({
      status: 0,
      code: "upstream_unavailable",
      message: NETWORK_COPY,
      details: cause instanceof Error ? { cause: cause.message } : undefined,
    });
  }

  const body = await parseBody(response);

  if (response.status === 429) {
    const retryAfter = Number(response.headers.get("retry-after") ?? "");
    throw new ApiError({
      status: 429,
      code: "rate_limited",
      message: "Rate limit exceeded for this route group.",
      details: Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : undefined,
    });
  }

  if (response.ok) return normalizeResponse(path, body) as T;

  if (typeof body === "object" && body !== null && "error" in body) {
    const envelope = (body as { error?: Record<string, unknown> }).error;
    if (envelope && typeof envelope.message === "string") {
      throw new ApiError({
        status: response.status,
        code: (typeof envelope.code === "string" ? envelope.code : "internal") as ApiErrorCode,
        message: envelope.message,
        details:
          envelope.details && typeof envelope.details === "object"
            ? (envelope.details as Record<string, unknown>)
            : undefined,
        requestId: typeof envelope.requestId === "string" ? envelope.requestId : undefined,
      });
    }
  }

  throw new ApiError({
    status: response.status,
    code: response.status === 404 ? "not_found" : "internal",
    message:
      response.status === 404
        ? "That record no longer exists. Refresh the page."
        : "The platform returned an unreadable response.",
  });
}

export const api = {
  get<T>(path: string, signal?: AbortSignal) {
    return apiRequest<T>(path, { signal });
  },
  post<T>(path: string, body: unknown, idempotencyKey?: string) {
    return apiRequest<T>(path, { method: "POST", body, idempotencyKey });
  },
};
