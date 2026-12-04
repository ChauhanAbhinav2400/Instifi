import { Logger } from "./log.ts";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type HttpOptions = {
  timeoutMs?: number;
  retries?: number;
  retryBaseMs?: number;
  retryCapMs?: number;
  fetchImpl?: FetchLike;
  logger?: Logger;
  maxBytes?: number;
  headers?: Record<string, string>;
};

export class HttpError extends Error {
  readonly code: string;
  readonly status: number;
  readonly body: unknown;
  readonly retryAfterMs: number | null;

  constructor(input: {
    code: string;
    message: string;
    status: number;
    body?: unknown;
    retryAfterMs?: number | null;
  }) {
    super(input.message);
    this.name = "HttpError";
    this.code = input.code;
    this.status = input.status;
    this.body = input.body;
    this.retryAfterMs = input.retryAfterMs ?? null;
  }
}

export type JsonResponse<T> = {
  data: T;
  status: number;
  headers: Headers;
  url: string;
};

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BYTES = 1024 * 1024;

export async function requestJson<T>(
  url: string,
  init: RequestInit & { body?: string } = {},
  options: HttpOptions = {},
): Promise<JsonResponse<T>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
  const retries = options.retries ?? 0;
  const retryBaseMs = options.retryBaseMs ?? 1000;
  const retryCapMs = options.retryCapMs ?? 30_000;

  let attempt = 0;
  for (;;) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers: {
          accept: "application/json",
          ...options.headers,
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (attempt < retries) {
        await sleep(backoff(attempt, retryBaseMs, retryCapMs));
        attempt++;
        continue;
      }
      throw new HttpError({
        code: "network_error",
        message: `network error: ${error instanceof Error ? error.message : String(error)}`,
        status: 0,
      });
    }

    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new HttpError({
        code: "response_too_large",
        message: `response exceeded ${maxBytes} bytes`,
        status: response.status,
      });
    }

    let data: unknown = null;
    if (text.length > 0) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new HttpError({
          code: "invalid_json",
          message: "response was not valid JSON",
          status: response.status,
          body: text.slice(0, 512),
        });
      }
    }

    if (response.ok) {
      return { data: data as T, status: response.status, headers: response.headers, url };
    }

    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
    if (response.status === 429) {
      if (attempt < retries) {
        await sleep(retryAfterMs ?? backoff(attempt, retryBaseMs, retryCapMs));
        attempt++;
        continue;
      }
      throw new HttpError({
        code: "rate_limited",
        message: errorMessage(data) ?? "rate limited",
        status: 429,
        body: data,
        retryAfterMs,
      });
    }

    const retryable = response.status >= 500;
    if (retryable && attempt < retries) {
      await sleep(retryAfterMs ?? backoff(attempt, retryBaseMs, retryCapMs));
      attempt++;
      continue;
    }

    throw new HttpError({
      code: errorCode(data) ?? `http_${response.status}`,
      message: errorMessage(data) ?? response.statusText ?? "request failed",
      status: response.status,
      body: data,
      retryAfterMs,
    });
  }
}

/**
 * Try route variants in order. Only 404 and 405 are treated as "this route
 * does not exist"; every other failure is authoritative for that request.
 */
export async function requestFirstJson<T>(
  urls: string[],
  init: RequestInit & { body?: string } = {},
  options: HttpOptions = {},
): Promise<JsonResponse<T> & { variant: number }> {
  let lastError: unknown;
  for (let index = 0; index < urls.length; index++) {
    try {
      const result = await requestJson<T>(urls[index], init, options);
      return { ...result, variant: index };
    } catch (error) {
      lastError = error;
      if (error instanceof HttpError && (error.status === 404 || error.status === 405)) continue;
      throw error;
    }
  }
  throw lastError;
}

export function isHttpError(error: unknown): error is HttpError {
  return error instanceof HttpError;
}

function errorCode(data: unknown): string | null {
  const record = asRecord(data);
  const error = asRecord(record?.error);
  if (typeof error?.code === "string") return error.code;
  if (typeof record?.code === "string") return record.code;
  return null;
}

function errorMessage(data: unknown): string | null {
  const record = asRecord(data);
  const error = asRecord(record?.error);
  if (typeof error?.message === "string") return error.message;
  if (typeof record?.message === "string") return record.message;
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(60_000, Math.max(0, seconds * 1000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.min(60_000, Math.max(0, date - Date.now()));
  return null;
}

function backoff(attempt: number, baseMs: number, capMs: number): number {
  return Math.min(capMs, baseMs * 2 ** attempt);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}