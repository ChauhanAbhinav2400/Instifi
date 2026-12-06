import { randomBytes } from "node:crypto";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import rateLimit from "@fastify/rate-limit";
import { ZodError } from "zod";
import { AppError, type ErrorCode } from "./errors.ts";
import { createStore, type ApiStore } from "./store.ts";
import { configWithStoreCapability, loadConfig, type ApiConfig } from "./config.ts";
import { createChain, type ChainReads } from "./chain.ts";
import { createFaucet, type Faucet } from "./faucet.ts";
import { openStore, type Store } from "./db/index.ts";
import { startHcsWorkers, type HcsWorkers } from "./hcs/worker.ts";
import { startChainSync, type ChainSync } from "./sync.ts";
import { startEventIndexer, type EventIndexer } from "./indexer/worker.ts";
import { IdempotencyStore } from "./idempotency.ts";
import { SseHub } from "./events.ts";
import type { ServiceContext } from "./service.ts";
import { registerOnboardingRoutes } from "./routes/onboarding.ts";
import { registerMarketRoutes } from "./routes/market.ts";
import { registerLoanRoutes } from "./routes/loans.ts";
import { registerOpsRoutes } from "./routes/ops.ts";
import { registerMcpRoutes } from "./routes/mcp.ts";
import { AGENT_SKILL_MD } from "./content/agent-skill.ts";

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_BODY = 64 * 1024;

declare module "fastify" {
  interface FastifyRequest {
    ctx: ServiceContext;
    requestId: string;
  }
}

export interface BuildOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  store?: ApiStore;
  chain?: ChainReads;
  faucet?: Faucet;
  config?: ApiConfig;
  /** Data-layer store for HCS, outbox and projections. Defaults to DATABASE_URL. */
  dataStore?: Store | null;
  /** Start the HCS relay and mirror loops. Defaults to on outside tests. */
  hcsWorkers?: boolean;
  /** Hydrate projection tables from chain. Defaults to on outside tests. */
  chainSync?: boolean;
  /** Project contract logs. Defaults to on outside tests when a deployment block exists. */
  eventIndexer?: boolean;
  /**
   * Receives every unexpected (500) error. The response stays generic; this is
   * the only place the cause is visible. Defaults to one JSON line on stderr.
   */
  onInternalError?: (error: unknown, context: { requestId: string; method: string; url: string }) => void;
}

function logInternalError(error: unknown, context: { requestId: string; method: string; url: string }): void {
  const err = error as { message?: string; code?: string; stack?: string };
  process.stderr.write(
    `${JSON.stringify({
      level: "error",
      message: "internal_error",
      ...context,
      error: err?.message ?? String(error),
      code: err?.code,
      stack: err?.stack?.split("\n").slice(0, 6).join("\n"),
    })}\n`,
  );
}

export interface BuiltApi {
  app: FastifyInstance;
  ctx: ServiceContext;
  listen(): Promise<string>;
  close(): Promise<void>;
}

/**
 * X-Forwarded-For is client controlled unless a proxy really is in front of the
 * API. Trusting it unconditionally let any caller rotate the header and dodge
 * the per-IP rate limit, so trust is opt-in: `TRUST_PROXY` names the hops or
 * addresses that may set it.
 */
function trustProxySetting(env: NodeJS.ProcessEnv): FastifyServerOptions["trustProxy"] {
  const raw = (env.TRUST_PROXY ?? "").trim();
  if (!raw || raw.toLowerCase() === "false") return false;
  const hops = Number(raw);
  // Fastify forwards a hop count to proxy-addr at runtime, but its type omits
  // the numeric form.
  if (Number.isInteger(hops) && hops > 0) return hops as unknown as FastifyServerOptions["trustProxy"];
  const hopsOrAddresses = raw.split(",").map((value) => value.trim()).filter(Boolean);
  return hopsOrAddresses.length > 0 ? hopsOrAddresses : false;
}

const JSON_TYPES = new Set([
  "application/json",
  "application/json; charset=utf-8",
  "application/json;charset=utf-8",
]);

export async function buildApi(options: BuildOptions = {}): Promise<BuiltApi> {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const isTest = env.NODE_ENV === "test";

  const store = options.store ?? createStore(env.DATABASE_URL ?? null);
  const baseConfig = options.config ?? loadConfig({ env, postgres: store.durable });
  const config = options.config ?? configWithStoreCapability(baseConfig, store.durable);
  const chain = options.chain ?? createChain(config);
  const faucet = options.faucet ?? createFaucet(config, env);
  const ownsDataStore =
    options.dataStore === undefined && Boolean((env.DATABASE_URL ?? "").trim());
  const dataStore =
    options.dataStore ??
    (ownsDataStore ? openStore({ databaseUrl: env.DATABASE_URL, env }) : null);
  const hcsWorkers =
    dataStore && config.topics && (options.hcsWorkers ?? !isTest)
      ? startHcsWorkers({ store: dataStore, config, env, apiStore: store, chain })
      : null;
  const events = new SseHub(config.chainId, now);
  const idempotency = new IdempotencyStore(now);

  const ctx: ServiceContext = {
    config,
    store,
    chain,
    faucet,
    dataStore,
    hcs: hcsWorkers,
    chainSync: null,
    eventIndexer: null,
    events,
    idempotency,
    now,
    isTest,
  };

  const app = Fastify({
    logger: false,
    bodyLimit: MAX_BODY,
    trustProxy: trustProxySetting(env),
    genReqId: () => `req_${randomBytes(6).toString("hex")}`,
  });

  /* 1. request-context */
  app.addHook("onRequest", async (request, reply) => {
    const incoming = request.headers["x-request-id"];
    const candidate = typeof incoming === "string" ? incoming : "";
    request.requestId = REQUEST_ID.test(candidate) ? candidate : `req_${randomBytes(6).toString("hex")}`;
    request.ctx = ctx;
    reply.header("x-request-id", request.requestId);
  });

  /* 2. cors */
  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (typeof origin === "string" && config.corsOrigins.includes(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "origin");
      reply.header("access-control-allow-credentials", "false");
      reply.header(
        "access-control-expose-headers",
        "x-request-id, retry-after, idempotent-replay, etag",
      );
    }
    if (request.method === "OPTIONS") {
      reply
        .header("access-control-allow-methods", "GET, POST, OPTIONS")
        .header("access-control-allow-headers", "content-type, idempotency-key, x-request-id, accept")
        .header("access-control-max-age", "600")
        .code(204);
      return reply.send();
    }
    return undefined;
  });

  /* 3. security-headers */
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    reply.header("content-security-policy", "frame-ancestors 'none'");
    return payload;
  });

  /* 5. content-type: reject non-JSON writes except `POST /mcp` (MCP accepts JSON too) */
  app.addHook("preValidation", async (request) => {
    if (request.method !== "POST" && request.method !== "PUT" && request.method !== "PATCH") return;
    if (request.url.split("?")[0] === "/mcp") return;
    const type = (request.headers["content-type"] ?? "").toLowerCase().trim();
    if (!type) {
      throw new AppError("unsupported_media_type", "Writes require Content-Type: application/json.");
    }
    if (!JSON_TYPES.has(type) && !type.startsWith("application/json;")) {
      throw new AppError("unsupported_media_type", "Only application/json is accepted.");
    }
  });

  /* 6. rate-limit: the same plugin and budget the reference deployment uses.
     The global window is generous because the console polls several read paths;
     sensitive routes narrow it per route. */
  const rateMax = Number(env.RATE_LIMIT_MAX ?? 10_000);
  await app.register(rateLimit, {
    max: Number.isFinite(rateMax) && rateMax > 0 ? rateMax : 10_000,
    timeWindow: "1 minute",
  });

  /* 11. error-handler */
  app.setErrorHandler((error, request, reply) => {
    const requestId = request.requestId ?? `req_${randomBytes(6).toString("hex")}`;
    if (error instanceof AppError) {
      if (typeof error.details?.retryAfterSeconds === "number") {
        reply.header("retry-after", String(error.details.retryAfterSeconds));
      }
      return reply.code(error.status).send(error.toBody(requestId));
    }
    if (error instanceof ZodError) {
      const mapped = new AppError("invalid_request", "Request validation failed.", {
        issues: error.issues.slice(0, 20).map((issue) => ({ path: issue.path, code: issue.code })),
      });
      return reply.code(mapped.status).send(mapped.toBody(requestId));
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 413) {
      const tooLarge = new AppError("payload_too_large", "Request body exceeds 64 KiB.");
      return reply.code(tooLarge.status).send(tooLarge.toBody(requestId));
    }
    if (status === 415) {
      const unsupported = new AppError("unsupported_media_type", "Only application/json is accepted.");
      return reply.code(unsupported.status).send(unsupported.toBody(requestId));
    }
    // @fastify/rate-limit raises an error with statusCode 429; without this the
    // custom handler would report a plugin limit as internal_error.
    if (status === 429) {
      const limited = new AppError("rate_limited", "Rate limit exceeded for this route group.");
      return reply.code(limited.status).send(limited.toBody(requestId));
    }
    if (status === 400 && /JSON/i.test((error as Error).message ?? "")) {
      const bad = new AppError("invalid_request", "Request body is not valid JSON.");
      return reply.code(bad.status).send(bad.toBody(requestId));
    }
    // Unexpected errors were swallowed without a trace, so a failing route
    // (e.g. POST /api/sync/tx) only ever showed "internal_error".
    try {
      (options.onInternalError ?? logInternalError)(error, { requestId, method: request.method, url: request.url });
    } catch {
      // Logging must never change the response.
    }
    const internal = new AppError("internal_error", "The request could not be completed.");
    return reply.code(internal.status).send(internal.toBody(requestId));
  });

  /* 12. not-found-handler */
  app.setNotFoundHandler((request, reply) => {
    const notFound = new AppError("not_found", `Route ${request.method} ${request.url} does not exist.`);
    reply.code(notFound.status).send(notFound.toBody(request.requestId));
  });

  /* 13. static integration guide linked from the console and invite responses */
  app.get("/agent-skill.md", async (_request, reply) => {
    reply.header("cache-control", "public, max-age=300");
    reply.type("text/markdown; charset=utf-8");
    return AGENT_SKILL_MD;
  });

  await registerOpsRoutes(app, ctx);
  await registerOnboardingRoutes(app, ctx);
  await registerMarketRoutes(app, ctx);
  await registerLoanRoutes(app, ctx);
  await registerMcpRoutes(app, ctx);

  const chainSync: ChainSync | null =
    chain.available && (options.chainSync ?? !isTest) ? startChainSync(ctx) : null;
  ctx.chainSync = chainSync;

  const eventIndexer: EventIndexer | null =
    dataStore &&
    chain.available &&
    config.deploymentBlock &&
    (options.eventIndexer ?? !isTest)
      ? startEventIndexer(ctx)
      : null;
  ctx.eventIndexer = eventIndexer;

  const startedAt = Date.now();

  return {
    app,
    ctx,
    async listen(): Promise<string> {
      const port = Number(env.API_PORT ?? 4000);
      const host = env.API_HOST ?? "127.0.0.1";
      await app.listen({ port, host });
      return `http://${host}:${port}`;
    },
    async close(): Promise<void> {
      eventIndexer?.stop();
      chainSync?.stop();
      await hcsWorkers?.stop();
      await app.close();
      await store.close();
      if (ownsDataStore && dataStore) await dataStore.close();
      void startedAt;
    },
  };
}

export function errorCodeOf(error: unknown): ErrorCode {
  return error instanceof AppError ? error.code : "internal_error";
}

export type { FastifyReply, FastifyRequest };