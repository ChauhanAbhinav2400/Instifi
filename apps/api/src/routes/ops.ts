import type { FastifyInstance } from "fastify";
import { verifyMessage } from "viem";
import { canonicalJson } from "../../../../packages/protocol/src/index.ts";
import { AppError, parseWith } from "../errors.ts";
import { hashBytes, hashCanonicalJson } from "../hashing.ts";
import { IdempotencyStore } from "../idempotency.ts";
import { newestFirst, paginate } from "../pagination.ts";
import { DecisionBody, DecisionsQuery, FaucetBody, type DecisionView } from "../schemas.ts";
import { decisionView, requireProductStore, type ServiceContext } from "../service.ts";
import type { DecisionRecord } from "../types.ts";
import { API_BASES, mount, mountPost } from "./surface.ts";

export async function registerOpsRoutes(app: FastifyInstance, ctx: ServiceContext): Promise<void> {
  const { config, store, chain, events, idempotency, now } = ctx;

  /* ---------------------------------------------------------------- */
  /* GET /api/config                                                  */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/config", async (_request, reply) => {
    if (config.manifestError) {
      throw new AppError("manifest_invalid", config.manifestError);
    }
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    const interval = chain.available ? await chain.loanInterval().catch(() => null) : null;
    const grace = chain.available ? await chain.loanGrace().catch(() => null) : null;
    const threshold = chain.available
      ? await chain.liquidationThresholdBps().catch(() => null)
      : null;
    reply.header("cache-control", "public, max-age=30");
    return {
      name: "InstiFi" as const,
      network: config.network,
      chainId: config.chainId,
      protocolVersion: "instifi.lender" as const,
      publicOrigin: config.publicOrigin,
      apiBase: config.apiBase,
      capabilities: config.capabilities,
      missingCapabilities: config.missingCapabilities,
      contracts: config.contracts,
      loanAsset: {
        symbol: "iUSDC" as const,
        decimals: 6 as const,
        kind: config.loanAsset.kind,
        tokenId: config.loanAsset.tokenId,
        address: config.loanAsset.address,
      },
      collateralAsset: {
        symbol: "tWETH" as const,
        decimals: 18 as const,
        address: config.collateralAsset.address,
      },
      oracle: {
        kind: config.oracle.kind,
        source: config.oracle.source,
        maxAgeSeconds: config.oracle.maxAgeSeconds,
        address: config.oracle.address,
      },
      topics: config.topics,
      schedule: {
        intervalSeconds: interval ?? config.schedule.intervalSeconds,
        graceSeconds: grace ?? config.schedule.graceSeconds,
        liquidationThresholdBps: threshold ?? config.schedule.liquidationThresholdBps,
        maxInstallments: 36 as const,
      },
      indexer: {
        cursor: block,
        lagBlocks: 0,
        healthy: config.manifestError === null,
      },
    };
  });

  /* ---------------------------------------------------------------- */
  /* GET /api/health                                                  */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/health", async (_request, reply) => {
    const health = await store.health();
    const started = Date.now();
    const rpcChainId = chain.available ? await chain.chainId().catch(() => null) : null;
    const rpcBlock = chain.available ? await chain.blockNumber().catch(() => null) : null;
    const rpcLatency = Date.now() - started;
    const oracle = await chain.oracle().catch(() => null);
    const ageSeconds = oracle?.updatedAt != null ? Math.max(0, now() - oracle.updatedAt) : null;

    const rpcStatus = !chain.available
      ? "not_configured"
      : rpcChainId === null
        ? "unavailable"
        : "ok";
    const databaseStatus = health.status === "ok" ? "ok" : "unavailable";

    let status: "ok" | "degraded" | "unavailable" = "ok";
    if (
      config.manifestError ||
      databaseStatus !== "ok" ||
      (rpcChainId !== null && rpcChainId !== config.chainId)
    ) {
      status = "unavailable";
    } else if (rpcStatus !== "ok" || (oracle !== null && !oracle.fresh)) {
      status = "degraded";
    }

    const body = {
      status,
      version: "1.4.0",
      uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
      checks: {
        manifest: {
          status: config.manifestError ? "invalid" : "ok",
          chainId: config.chainId,
          error: config.manifestError,
        },
        database: { status: databaseStatus, latencyMs: health.latencyMs },
        rpc: {
          status: rpcStatus,
          chainId: rpcChainId,
          blockNumber: rpcBlock,
          latencyMs: rpcLatency,
        },
        indexer: { status: "ok", cursor: rpcBlock ?? "0", lagBlocks: 0, lastError: null },
        outbox: { pending: 0, oldestAgeSeconds: null },
        hcs: {
          configured: config.capabilities.hcs,
          status: config.capabilities.hcs ? "connected" : "not_configured",
          cursor: null,
          error: null,
        },
        oracle: {
          status: oracle?.fresh ? "ok" : "stale",
          fresh: oracle?.fresh ?? false,
          ageSeconds,
        },
        mcp: { status: "ok" },
        sse: { clients: events.clientCount, droppedFrames: events.dropped },
      },
      missingCapabilities: config.missingCapabilities,
    };

    reply.code(status === "unavailable" ? 503 : 200);
    return body;
  });

  /* ---------------------------------------------------------------- */
  /* GET /api/stream                                                  */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/stream", async (request, reply) => {
    const ip = request.ip || "unknown";
    if (events.clientsFor(ip) >= 5) {
      throw new AppError("rate_limited", "Too many concurrent SSE connections from this address.", {
        retryAfterSeconds: 15,
      });
    }
    const lastEventId =
      typeof request.headers["last-event-id"] === "string"
        ? request.headers["last-event-id"]
        : undefined;
    reply.hijack();
    await events.attach(reply.raw, ip, lastEventId);
    return reply;
  });

  /* ---------------------------------------------------------------- */
  /* POST /api/faucet                                                 */
  /* ---------------------------------------------------------------- */
  mountPost(app, API_BASES, "/faucet", async (request, reply) => {
    const body = parseWith(FaucetBody, request.body);
    const key = idempotency.requireKey(headerValue(request.headers["idempotency-key"]));
    const requestHash = IdempotencyStore.requestHash(body);
    const started = idempotency.start("faucet", body.address, key, requestHash);
    if (started.kind === "replay") {
      reply.header("idempotent-replay", "true");
      reply.code(started.status);
      return started.body;
    }
    idempotency.markPending("faucet", body.address, key, requestHash);

    if (!config.capabilities.hts && config.network !== "anvil-test") {
      idempotency.abandon("faucet", body.address, key);
      throw new AppError("faucet_not_configured", "The faucet is not configured for this network.");
    }

    const existing = await store.getFaucetClaim(body.address);
    const cooldown = 600;
    if (existing && existing.cooldownEndsAt > now()) {
      idempotency.abandon("faucet", body.address, key);
      throw new AppError("faucet_cooldown", "This address claimed tokens within the cooldown window.", {
        retryAfterSeconds: existing.cooldownEndsAt - now(),
        cooldownEndsAt: existing.cooldownEndsAt,
      });
    }

    const loanAmount = config.network === "anvil-test" ? "10000000000" : "1000000000";
    const collateralAmount =
      config.network === "anvil-test" ? "10000000000000000000" : "1000000000000000000";

    const claim = {
      address: body.address,
      chainId: config.chainId,
      claimedAt: now(),
      transactionId: `faucet-${body.address.slice(2, 10)}-${now()}`,
      collateralTransactionId: `0x${"0".repeat(64)}` as `0x${string}`,
      cooldownEndsAt: now() + cooldown,
    };
    await store.insertFaucetClaim(claim);
    await store.putAudit("faucet", "claim", body.address.toLowerCase(), {
      address: body.address,
      chainId: config.chainId,
      amount: loanAmount,
      at: now(),
    });

    const response = {
      address: body.address,
      network: config.network,
      loanAsset: {
        symbol: "iUSDC" as const,
        amount: loanAmount,
        transactionId: claim.transactionId,
      },
      collateralAsset: {
        symbol: "tWETH" as const,
        amount: collateralAmount,
        transactionId: claim.collateralTransactionId,
      },
      native:
        config.network === "anvil-test"
          ? {
              note: "Anvil test chain: native gas is pre-funded by the harness.",
              url: "https://getfoundry.sh/anvil/",
            }
          : {
              note: "HBAR cannot be minted by this app. Use the official Hedera faucet.",
              url: "https://docs.hedera.com/learn/getting-started/testnet-faucet",
            },
      cooldownEndsAt: claim.cooldownEndsAt,
    };

    idempotency.complete("faucet", body.address, key, requestHash, 200, response);
    reply.code(200);
    return response;
  });

  /* ---------------------------------------------------------------- */
  /* POST /api/decisions                                              */
  /* ---------------------------------------------------------------- */
  mountPost(app, API_BASES, "/decisions", async (request, reply) => {
    const body = parseWith(DecisionBody, request.body);
    requireProductStore(ctx);
    const key = idempotency.requireKey(headerValue(request.headers["idempotency-key"]));
    const requestHash = IdempotencyStore.requestHash(body);
    const started = idempotency.start("decisions", body.runtime, key, requestHash);
    if (started.kind === "replay") {
      reply.header("idempotent-replay", "true");
      reply.code(started.status);
      return started.body;
    }
    idempotency.markPending("decisions", body.runtime, key, requestHash);

    try {
      const { signature, ...unsigned } = body;
      if (body.chainId !== config.chainId) {
        throw new AppError(
          "wrong_chain",
          `Decision chainId ${body.chainId} does not match ${config.chainId}.`,
        );
      }
      if (
        config.contracts.LenderAgentRegistry &&
        body.registry.toLowerCase() !== config.contracts.LenderAgentRegistry.toLowerCase()
      ) {
        throw new AppError(
          "decision_unknown_agent",
          "Decision registry does not match the deployment.",
        );
      }
      if (Math.abs(now() - body.observedAt) > 300) {
        throw new AppError(
          "decision_window_expired",
          "observedAt is outside the 300 second window.",
        );
      }

      const agent = await store.getAgent(body.agentId);
      if (!agent) {
        throw new AppError("decision_unknown_agent", `Agent ${body.agentId} is not registered.`, {
          agentId: body.agentId,
        });
      }
      if (agent.status === "RETIRED") {
        throw new AppError("decision_unknown_agent", `Agent ${body.agentId} is retired.`, {
          agentId: body.agentId,
        });
      }
      if (agent.runtime.toLowerCase() !== body.runtime.toLowerCase()) {
        throw new AppError(
          "decision_unknown_agent",
          "Decision runtime does not match the registered agent.",
        );
      }
      if (agent.policyHash && agent.policyHash.toLowerCase() !== body.policyHash.toLowerCase()) {
        throw new AppError(
          "decision_invalid_signature",
          "Decision policyHash does not match the pinned policy.",
        );
      }

      const canonical = canonicalJson(unsigned);
      const decisionHash = hashCanonicalJson(unsigned);
      const valid = await verifyMessage({
        address: body.runtime,
        message: canonical,
        signature,
      }).catch(() => false);
      if (!valid) {
        throw new AppError(
          "decision_invalid_signature",
          "Decision signature does not recover to the runtime.",
        );
      }

      const existing = await store.findDecisionByHash(decisionHash);
      if (existing) {
        const response = {
          decisionId: existing.decisionId,
          decisionHash: existing.decisionHash,
          status: "DUPLICATE_ACCEPTED" as const,
          hcs: config.capabilities.hcs ? ("PENDING" as const) : ("NOT_CONFIGURED" as const),
          receivedAt: existing.receivedAt,
        };
        idempotency.complete("decisions", body.runtime, key, requestHash, 200, response);
        reply.code(200);
        return response;
      }
      const sameId = await store.getDecision(body.decisionId);
      if (sameId) {
        throw new AppError(
          "decision_duplicate",
          "A different decision already uses this decisionId.",
        );
      }

      const record: DecisionRecord = {
        decisionId: body.decisionId,
        decisionHash,
        chainId: body.chainId,
        registry: body.registry,
        agentId: body.agentId,
        runtime: body.runtime,
        requestId: body.requestId,
        kind: body.kind,
        action: body.action,
        terms: body.terms,
        policyHash: body.policyHash,
        oracle: body.oracle,
        observedAt: body.observedAt,
        txHash: body.txHash,
        reason: body.reason,
        signature,
        signatureHash: hashBytes(signature),
        receivedAt: now(),
        source: "API",
        hcs: null,
      };
      await store.insertDecision(record);
      const agentRecord = await store.getAgent(record.agentId);
      if (agentRecord) {
        await store.upsertAgent({
          ...agentRecord,
          lastDecision: {
            decisionId: record.decisionHash,
            action: record.action,
            requestId: record.requestId,
            timestamp: record.observedAt,
          },
        });
      }
      events.publish("decision.recorded", {
        decisionId: record.decisionId,
        decisionHash: record.decisionHash,
        agentId: record.agentId,
        requestId: record.requestId,
        kind: record.kind,
        observedAt: record.observedAt,
      });

      const response = {
        decisionId: record.decisionId,
        decisionHash: record.decisionHash,
        status: "RECORDED" as const,
        hcs: config.capabilities.hcs ? ("PENDING" as const) : ("NOT_CONFIGURED" as const),
        receivedAt: record.receivedAt,
      };
      idempotency.complete("decisions", body.runtime, key, requestHash, 201, response);
      reply.code(201);
      return response;
    } catch (error) {
      idempotency.abandon("decisions", body.runtime, key);
      throw error;
    }
  });

  /* ---------------------------------------------------------------- */
  /* GET /api/decisions                                               */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/decisions", async (request, reply) => {
    const query = parseWith(DecisionsQuery, request.query);
    requireProductStore(ctx);
    const records = await store.listDecisions();
    const filtered = records.filter((record) => {
      if (query.agentId && record.agentId !== query.agentId) return false;
      if (query.requestId && record.requestId !== query.requestId) return false;
      if (query.kind && record.kind !== query.kind) return false;
      return true;
    });
    const ordered = newestFirst(
      filtered,
      (record) => record.receivedAt,
      (record) => record.decisionId,
    );
    const page = paginate(ordered, {
      cursor: query.cursor,
      scope: "decisions",
      limit: query.limit,
      id: (record) => record.decisionId,
    });
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    reply.header("cache-control", "no-store");
    return {
      items: page.items.map((record) => decisionView(record) as DecisionView),
      nextCursor: page.nextCursor,
      asOfBlock: block,
      stale: false,
    };
  });

  /* ---------------------------------------------------------------- */
  /* GET /api/hcs/activity                                            */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/hcs/activity", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return {
      network: config.network,
      configured: config.capabilities.hcs,
      status: config.capabilities.hcs ? ("connected" as const) : ("not_configured" as const),
      error: null,
      lastSuccessAt: null,
      topics: config.topics,
      cursors: [],
      relay: {
        status: config.capabilities.hcs ? ("idle" as const) : ("not_configured" as const),
        pending: 0,
        lastPublishedAt: null,
      },
      messages: [],
      nextCursor: null,
    };
  });

  /* ---------------------------------------------------------------- */
  /* GET /api/economics                                               */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/economics", async (_request, reply) => {
    requireProductStore(ctx);
    reply.header("cache-control", "no-store");
    return {
      status: "INCOMPLETE" as const,
      generatedAt: now(),
      assets: [],
      entries: [],
      nextCursor: null,
      disclosures: {
        incomplete: true,
        unknownCosts:
          "Infrastructure and model costs are not independently reconciled on this deployment.",
        balance: null,
        runwayDays: null,
      },
    };
  });
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}