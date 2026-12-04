import {
  requestFirstJson,
  requestJson,
  HttpError,
  type FetchLike,
} from "./http.ts";
import type { Logger } from "./log.ts";
import type {
  Address,
  AgentRecord,
  Hex,
  OfferView,
  OracleView,
  RequestDetail,
  RequestPage,
  RequestTerms,
} from "./types.ts";

export type MarketClientOptions = {
  apiUrl: string;
  mcpUrl?: string | null;
  chainId?: number | null;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  logger?: Logger;
};

export class McpError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "McpError";
    this.code = code;
  }
}

const PROTOCOL_VERSION = "instifi.v1";
const CLIENT_INFO = { name: "instifi-lender-runtime", version: "1.0.0" };

export class MarketClient {
  readonly apiUrl: string;
  readonly mcpUrl: string | null;
  readonly chainId: number | null;
  readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly logger?: Logger;
  private style: "v1" | "legacy" | null = null;
  private mcp: McpClient | null = null;

  constructor(options: MarketClientOptions) {
    this.apiUrl = options.apiUrl.replace(/\/+$/, "");
    this.mcpUrl = options.mcpUrl ?? null;
    this.chainId = options.chainId ?? null;
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as FetchLike);
    this.logger = options.logger;
    if (this.mcpUrl) {
      this.mcp = new McpClient({
        url: this.mcpUrl,
        timeoutMs: this.timeoutMs,
        fetchImpl: this.fetchImpl,
        logger: this.logger,
      });
    }
  }

  async listOpenRequests(cursor?: string | null): Promise<RequestPage> {
    const query = new URLSearchParams({ status: "OPEN" });
    if (this.chainId) query.set("chainId", String(this.chainId));
    if (cursor) query.set("cursor", cursor);
    const suffixes = [
      `/api/v1/market/requests?${query}`,
      `/api/market/requests?${query}`,
    ];
    const response = await this.restFirst<unknown>(suffixes);
    const record = asRecord(response);
    const items = asArray(record?.items ?? record?.requests).map(
      normalizeRequest,
    );
    const nextCursor = record?.nextCursor;
    return {
      items,
      nextCursor:
        typeof nextCursor === "string"
          ? nextCursor
          : nextCursor === null
            ? null
            : null,
      asOfBlock:
        typeof record?.asOfBlock === "string" ? record.asOfBlock : undefined,
      stale: typeof record?.stale === "boolean" ? record.stale : undefined,
    };
  }

  async getRequest(requestId: string): Promise<RequestDetail> {
    if (this.mcp) {
      try {
        const result = await this.mcp.callTool("get_request", { requestId });
        return normalizeRequestDetail(result);
      } catch (error) {
        this.noteMcpFailure(error);
      }
    }
    const suffixes = [
      `/api/v1/market/requests/${encodeURIComponent(requestId)}`,
      `/api/market/requests/${encodeURIComponent(requestId)}`,
    ];
    const response = await this.restFirst<unknown>(suffixes);
    return normalizeRequestDetail(response);
  }

  async getOffers(requestId: string): Promise<OfferView[]> {
    if (this.mcp) {
      try {
        const result = await this.mcp.callTool("get_offers", { requestId });
        const record = asRecord(result);
        return asArray(record?.items ?? record?.offers).map(normalizeOffer);
      } catch (error) {
        this.noteMcpFailure(error);
      }
    }
    const suffixes = [
      `/api/v1/market/requests/${encodeURIComponent(requestId)}/offers`,
      `/api/market/requests/${encodeURIComponent(requestId)}/offers`,
    ];
    const response = await this.restFirst<unknown>(suffixes);
    const record = asRecord(response);
    return asArray(record?.items ?? record?.offers).map(normalizeOffer);
  }

  async getAgentProfile(agentId: string): Promise<AgentRecord | null> {
    if (this.mcp) {
      try {
        const result = await this.mcp.callTool("get_agent_profile", {
          agentId,
        });
        return normalizeAgent(result);
      } catch (error) {
        this.noteMcpFailure(error);
      }
    }
    try {
      const suffixes = [
        `/api/v1/agents/${encodeURIComponent(agentId)}`,
        `/api/agents/${encodeURIComponent(agentId)}`,
      ];
      const response = await this.restFirst<unknown>(suffixes);
      return normalizeAgent(response);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    }
  }

  async health(): Promise<{ status: string; chainId?: number } | null> {
    try {
      const suffixes = ["/api/v1/health", "/api/health"];
      const response = await this.restFirst<unknown>(suffixes);
      const record = asRecord(response);
      const checks = asRecord(record?.checks);
      const manifest = asRecord(checks?.manifest);
      return {
        status: typeof record?.status === "string" ? record.status : "unknown",
        chainId:
          typeof manifest?.chainId === "number" ? manifest.chainId : undefined,
      };
    } catch {
      return null;
    }
  }

  async mcpInitialize(): Promise<unknown> {
    if (!this.mcp)
      throw new McpError("not_configured", "MCP URL is not configured");
    return this.mcp.initialize();
  }

  async mcpListTools(): Promise<unknown> {
    if (!this.mcp)
      throw new McpError("not_configured", "MCP URL is not configured");
    return this.mcp.listTools();
  }

  async mcpCallTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    if (!this.mcp)
      throw new McpError("not_configured", "MCP URL is not configured");
    return this.mcp.callTool(name, args);
  }

  private async restFirst<T>(suffixes: string[]): Promise<T> {
    const ordered =
      this.style === "v1"
        ? suffixes
        : this.style === "legacy"
          ? [...suffixes].reverse()
          : suffixes;
    const response = await requestFirstJson<T>(
      ordered.map((suffix) => `${this.apiUrl}${suffix}`),
      { method: "GET" },
      { timeoutMs: this.timeoutMs, retries: 2, fetchImpl: this.fetchImpl },
    );
    const chosen = ordered[response.variant] ?? ordered[0];
    this.style = chosen.startsWith("/api/v1") ? "v1" : "legacy";
    return response.data;
  }

  private noteMcpFailure(error: unknown) {
    this.logger?.warn("capability", {
      mcp: "unavailable",
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

export class McpClient {
  readonly url: string;
  readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly logger?: Logger;
  private nextId = 1;
  private sessionId: string | null = null;
  private unavailableUntil = 0;

  constructor(options: {
    url: string;
    timeoutMs: number;
    fetchImpl: FetchLike;
    logger?: Logger;
  }) {
    this.url = options.url;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl;
    this.logger = options.logger;
  }

  async initialize(): Promise<unknown> {
    return this.rpc("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
  }

  async listTools(): Promise<unknown> {
    return this.rpc("tools/list", {});
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const response = await this.rpc("tools/call", { name, arguments: args });
    const record = asRecord(response);
    if (record?.isError === true) {
      const content = asArray(record.content);
      const first = asRecord(content[0]);
      const message =
        typeof first?.text === "string" ? first.text : "MCP tool failed";
      let code = "mcp_tool_error";
      try {
        const parsed = asRecord(JSON.parse(message));
        const error = asRecord(parsed?.error);
        if (typeof error?.code === "string") code = error.code;
      } catch {
        // Keep the generic code.
      }
      throw new McpError(code, message);
    }
    const content = asArray(record?.content);
    const first = asRecord(content[0]);
    if (first && first.type === "text" && typeof first.text === "string") {
      try {
        return JSON.parse(first.text);
      } catch {
        return first.text;
      }
    }
    return response;
  }

  private async rpc(method: string, params: unknown): Promise<unknown> {
    if (Date.now() < this.unavailableUntil) {
      throw new McpError("mcp_unavailable", "MCP cooldown is active");
    }
    const id = this.nextId++;
    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      this.unavailableUntil = Date.now() + 60_000;
      throw new McpError(
        "mcp_network_error",
        error instanceof Error ? error.message : String(error),
      );
    }

    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;

    const text = await response.text();
    const parsed = parseMcpBody(
      text,
      response.headers.get("content-type") ?? "",
    );
    if (!response.ok) {
      this.unavailableUntil = Date.now() + 60_000;
      throw new McpError(`mcp_http_${response.status}`, "MCP request failed");
    }
    const record = asRecord(parsed);
    const error = asRecord(record?.error);
    if (error) {
      throw new McpError(
        typeof error.code === "number" ? `mcp_${error.code}` : "mcp_error",
        typeof error.message === "string"
          ? error.message
          : "MCP JSON-RPC error",
      );
    }
    return record?.result;
  }
}

function parseMcpBody(text: string, contentType: string): unknown {
  if (contentType.includes("text/event-stream")) {
    const lines = text.split(/\r?\n/);
    let last: unknown = null;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        last = JSON.parse(payload);
      } catch {
        // Ignore partial frames.
      }
    }
    return last;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new McpError("mcp_invalid_json", "MCP response was not JSON");
  }
}

export function normalizeRequest(value: unknown): RequestTerms {
  const record = asRecord(value);
  if (!record) throw new Error("request is not an object");
  const principal = String(record.principal ?? "0");
  return {
    requestId: String(record.requestId ?? record.id ?? ""),
    chainId: optionalNumber(record.chainId),
    marketplace: optionalAddress(record.marketplace),
    borrower: optionalAddress(record.borrower),
    principal,
    loanToken: optionalAddress(record.loanToken),
    collateralToken: optionalAddress(record.collateralToken),
    durationMonths: Number(record.durationMonths ?? 0),
    maxAprBps: Number(record.maxAprBps ?? 0),
    maxInstallment: optionalString(
      record.maxInstallment ?? record.maxMonthlyPayment,
    ),
    maxCollateral: optionalString(
      record.maxCollateral ?? record.maxCollateralAmount,
    ),
    createdAt: optionalNumber(record.createdAt),
    expiresAt: Number(record.expiresAt ?? 0),
    termsHash: optionalHex(record.termsHash),
    status: String(record.status ?? "NONE"),
    offerCount: optionalNumber(record.offerCount),
    bestAprBps: optionalNumber(record.bestAprBps) ?? null,
    loanId:
      record.loanId === null || record.loanId === undefined
        ? null
        : String(record.loanId),
  };
}

export function normalizeOffer(value: unknown): OfferView {
  const record = asRecord(value);
  if (!record) throw new Error("offer is not an object");
  return {
    offerId: String(record.offerId ?? record.id ?? ""),
    requestId:
      record.requestId === undefined || record.requestId === null
        ? undefined
        : String(record.requestId),
    agentId:
      record.agentId === undefined || record.agentId === null
        ? undefined
        : String(record.agentId),
    agentAddress: optionalAddress(record.agentAddress),
    vault: optionalAddress(record.vault),
    aprBps: Number(record.aprBps ?? 0),
    installmentCount: optionalNumber(record.installmentCount),
    installment: optionalString(record.installment ?? record.emiAmount),
    finalInstallment: optionalString(record.finalInstallment),
    totalRepayment: optionalString(record.totalRepayment),
    collateral: optionalString(
      record.collateral ??
        record.collateralAmountRequired ??
        record.collateralAmount,
    ),
    expiresAt: Number(record.expiresAt ?? 0),
    status: String(record.status ?? "NONE"),
    cleanupPending:
      typeof record.cleanupPending === "boolean"
        ? record.cleanupPending
        : undefined,
    reservedAmount: optionalString(record.reservedAmount ?? record.reserved),
    termsHash: optionalHex(record.termsHash),
  };
}

export function normalizeOracle(value: unknown): OracleView | null {
  const record = asRecord(value);
  if (!record) return null;
  return {
    price: optionalString(record.price) ?? null,
    updatedAt: optionalNumber(record.updatedAt) ?? null,
    ageSeconds: optionalNumber(record.ageSeconds) ?? null,
    maxAgeSeconds: optionalNumber(record.maxAgeSeconds),
    fresh: record.fresh === true,
    source: optionalString(record.source),
    kind: optionalString(record.kind),
  };
}

export function normalizeRequestDetail(value: unknown): RequestDetail {
  const record = asRecord(value);
  if (!record) throw new Error("request detail is not an object");
  const request = record.request ?? record;
  return {
    request: normalizeRequest(request),
    offers: asArray(record.offers).map(normalizeOffer),
    oracle: normalizeOracle(record.oracle),
    asOfBlock: optionalString(record.asOfBlock),
    stale: typeof record.stale === "boolean" ? record.stale : undefined,
  };
}

function normalizeAgent(value: unknown): AgentRecord | null {
  const record = asRecord(value);
  const agent = asRecord(record?.agent) ?? record;
  if (!agent || !agent.agentId) return null;
  return {
    agentId: String(agent.agentId),
    operator:
      optionalAddress(agent.operator) ??
      ("0x0000000000000000000000000000000000000000" as Address),
    runtime:
      optionalAddress(agent.runtime) ??
      ("0x0000000000000000000000000000000000000000" as Address),
    vault:
      optionalAddress(agent.vault) ??
      ("0x0000000000000000000000000000000000000000" as Address),
    status: String(agent.status ?? "NONE"),
    metadataURI: optionalString(agent.metadataURI),
    eligible: typeof agent.eligible === "boolean" ? agent.eligible : undefined,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return String(value);
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalAddress(value: unknown): Address | undefined {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value))
    return undefined;
  return value.toLowerCase() as Address;
}

function optionalHex(value: unknown): Hex | undefined {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value))
    return undefined;
  return value.toLowerCase() as Hex;
}
