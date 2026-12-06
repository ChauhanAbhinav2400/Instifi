import type {
  Address,
  OfferView,
  OracleView,
  RequestDetail,
  RequestPage,
  RequestTerms,
} from "./types.ts";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type HttpOptions = {
  timeoutMs?: number;
  retries?: number;
  fetchImpl?: FetchLike;
};

export type JsonResponse<T> = {
  data: T;
  status: number;
  headers: Headers;
  url: string;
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

const DEFAULT_TIMEOUT_MS = 8_000;

export async function requestJson<T>(
  url: string,
  init: RequestInit & { body?: string } = {},
  options: HttpOptions = {},
): Promise<JsonResponse<T>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = options.retries ?? 0;
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers: {
          accept: "application/json",
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (attempt < retries) {
        await sleep(backoff(attempt));
        continue;
      }
      throw new HttpError({
        code: "network_error",
        message: `network error: ${error instanceof Error ? error.message : String(error)}`,
        status: 0,
      });
    }
    const text = await response.text();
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
    if (response.ok) return { data: data as T, status: response.status, headers: response.headers, url };
    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
    if ((response.status === 429 || response.status >= 500) && attempt < retries) {
      await sleep(retryAfterMs ?? backoff(attempt));
      continue;
    }
    throw new HttpError({
      code: errorCode(data) ?? (response.status === 429 ? "rate_limited" : `http_${response.status}`),
      message: errorMessage(data) ?? response.statusText ?? "request failed",
      status: response.status,
      body: data,
      retryAfterMs,
    });
  }
}

function errorCode(data: unknown): string | null {
  const record = asRecord(data);
  const error = asRecord(record?.error);
  if (typeof error?.code === "string") return error.code;
  return typeof record?.code === "string" ? record.code : null;
}

function errorMessage(data: unknown): string | null {
  const record = asRecord(data);
  const error = asRecord(record?.error);
  if (typeof error?.message === "string") return error.message;
  return typeof record?.message === "string" ? record.message : null;
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(60_000, Math.max(0, seconds * 1000));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(60_000, Math.max(0, date - Date.now())) : null;
}

function backoff(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** attempt);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type MarketClientOptions = {
  apiUrl: string;
  chainId?: number | null;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
};

export class MarketClient {
  readonly apiUrl: string;
  readonly chainId: number | null;
  readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  constructor(options: MarketClientOptions) {
    this.apiUrl = options.apiUrl.replace(/\/+$/, "");
    this.chainId = options.chainId ?? null;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
  }
  async listOpenRequests(cursor?: string | null): Promise<RequestPage> {
    // One API serves one chain, and its strict query schema rejects unknown
    // keys: sending chainId made every `once`/`watch` tick fail with
    // invalid_request. The chain is checked against /api/health instead.
    const query = new URLSearchParams({ status: "OPEN" });
    if (cursor) query.set("cursor", cursor);
    const record = asRecord(
      await this.getJson(`/api/v1/market/requests?${query}`),
    );
    return {
      items: asArray(record?.items ?? record?.requests).map(normalizeRequest),
      nextCursor: typeof record?.nextCursor === "string" ? record.nextCursor : null,
    };
  }
  async getRequest(requestId: string): Promise<RequestDetail> {
    return normalizeRequestDetail(await this.getJson(`/api/v1/market/requests/${encodeURIComponent(requestId)}`));
  }
  async health(): Promise<{ status: string; chainId?: number } | null> {
    try {
      const record = asRecord(await this.getJson("/api/v1/health"));
      const manifest = asRecord(asRecord(record?.checks)?.manifest);
      return {
        status: typeof record?.status === "string" ? record.status : "unknown",
        chainId: typeof manifest?.chainId === "number" ? manifest.chainId : undefined,
      };
    } catch {
      return null;
    }
  }
  private async getJson<T>(path: string): Promise<T> {
    return (await requestJson<T>(
      `${this.apiUrl}${path}`,
      { method: "GET" },
      { timeoutMs: this.timeoutMs, retries: 2, fetchImpl: this.fetchImpl },
    )).data;
  }
}

export function normalizeRequest(value: unknown): RequestTerms {
  const record = asRecord(value);
  if (!record) throw new Error("request is not an object");
  return {
    requestId: String(record.requestId ?? record.id ?? ""),
    chainId: optionalNumber(record.chainId),
    marketplace: optionalAddress(record.marketplace),
    borrower: optionalAddress(record.borrower),
    principal: String(record.principal ?? "0"),
    loanToken: optionalAddress(record.loanToken), collateralToken: optionalAddress(record.collateralToken),
    durationMonths: Number(record.durationMonths ?? 0), maxAprBps: Number(record.maxAprBps ?? 0),
    maxInstallment: optionalString(record.maxInstallment ?? record.maxMonthlyPayment),
    maxCollateral: optionalString(record.maxCollateral ?? record.maxCollateralAmount),
    createdAt: optionalNumber(record.createdAt), expiresAt: Number(record.expiresAt ?? 0),
    status: String(record.status ?? "NONE"),
  };
}

export function normalizeOffer(value: unknown): OfferView {
  const record = asRecord(value);
  if (!record) throw new Error("offer is not an object");
  return {
    offerId: String(record.offerId ?? record.id ?? ""),
    requestId: optionalString(record.requestId), agentId: optionalString(record.agentId),
    agentAddress: optionalAddress(record.agentAddress), vault: optionalAddress(record.vault),
    aprBps: Number(record.aprBps ?? 0), installmentCount: optionalNumber(record.installmentCount),
    totalRepayment: optionalString(record.totalRepayment),
    collateral: optionalString(record.collateral ?? record.collateralAmountRequired ?? record.collateralAmount),
    expiresAt: Number(record.expiresAt ?? 0), status: String(record.status ?? "NONE"),
    reservedAmount: optionalString(record.reservedAmount ?? record.reserved),
  };
}

export function normalizeOracle(value: unknown): OracleView | null {
  const record = asRecord(value);
  if (!record) return null;
  return {
    price: optionalString(record.price) ?? null, updatedAt: optionalNumber(record.updatedAt) ?? null,
    maxAgeSeconds: optionalNumber(record.maxAgeSeconds), fresh: record.fresh === true,
    source: optionalString(record.source),
  };
}

export function normalizeRequestDetail(value: unknown): RequestDetail {
  const record = asRecord(value);
  if (!record) throw new Error("request detail is not an object");
  return {
    request: normalizeRequest(record.request ?? record),
    offers: asArray(record.offers).map(normalizeOffer),
    oracle: normalizeOracle(record.oracle),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function optionalString(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value);
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalAddress(value: unknown): Address | undefined {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value)
    ? (value.toLowerCase() as Address)
    : undefined;
}
