import type { FastifyInstance, RouteShorthandOptions } from "fastify";
import { verifyMessage } from "viem";
import { canonicalJson } from "../../../../packages/protocol/src/index.ts";
import { AppError, parseWith } from "../errors.ts";
import { hashBytes, hashCanonicalJson } from "../hashing.ts";
import { IdempotencyStore } from "../idempotency.ts";
import { newestFirst, paginate } from "../pagination.ts";
import { Address, DecisionBody, DecisionsQuery, FaucetBody, HcsActivityQuery, HcsMessagesQuery, SyncTxBody, HeartbeatBody, type DecisionView } from "../schemas.ts";
import { decisionView, readOracle, requireProductStore, type ServiceContext } from "../service.ts";
import type { DecisionRecord } from "../types.ts";
import { configuredTopics, decisionMessage } from "../hcs/envelope.ts";
import { CONTRACT_ABIS } from "../content/contracts.ts";
import { LOCAL_NATIVE_AMOUNT, collateralDeliveredBy } from "../faucet.ts";
import { dedupeHcsMessages, hcsMessageView } from "../hcs/view.ts";
import { LEADERBOARD_CAPS, LEADERBOARD_WEIGHTS, scoreLeaderboard } from "../leaderboard.ts";
import { enqueueDecisionOutbox, outboxDiagnostics } from "../db/outbox.ts";
import { mirrorHealth } from "../db/hcs-mirror.ts";
import { API_BASES, mount, mountPost } from "./surface.ts";
import { decisionQuotaVerdict, isDuplicateAbstain } from "../decision-limits.ts";
import { HEARTBEAT_MIN_INTERVAL_SECONDS, heartbeatMessage } from "../agent-heartbeat.ts";
import { syncTransaction } from "../sync.ts";
import { toolCatalog } from "./mcp.ts";

const RATE = (max: number): RouteShorthandOptions => ({
  config: { rateLimit: { max, timeWindow: "1 minute" } },
});

export async function registerOpsRoutes(app: FastifyInstance, ctx: ServiceContext): Promise<void> {
  const { config, store, chain, faucet, dataStore, hcs, events, idempotency, now } = ctx;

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
  mount(app, API_BASES, "/oracle", async (_request, reply) => {
    const view = await readOracle(ctx);
    reply.header("cache-control", "public, max-age=5");
    // The adapter normalises the feed to the loan asset's decimals, so LTV is
    // collateral(18) * price / 1e18 = value in iUSDC base units.
    return { ...view, decimals: config.loanAsset.decimals, stale: !view.fresh };
  });

  mount(app, API_BASES, "/contracts/abi", async (_request, reply) => {
    reply.header("cache-control", "public, max-age=300");
    return { chainId: config.chainId, contracts: CONTRACT_ABIS };
  });

  mount(app, API_BASES, "/contracts/abi/:name", async (request, reply) => {
    const params = request.params as { name: string };
    const abi = (CONTRACT_ABIS as Record<string, unknown>)[params.name];
    if (!abi) {
      throw new AppError("not_found", `No ABI is published for ${params.name}.`);
    }
    reply.header("cache-control", "public, max-age=300");
    return { chainId: config.chainId, name: params.name, abi };
  });

  mount(app, API_BASES, "/health", async (_request, reply) => {
    const health = await store.health();
    const started = Date.now();
    const rpcChainId = chain.available ? await chain.chainId().catch(() => null) : null;
    const rpcBlock = chain.available ? await chain.blockNumber().catch(() => null) : null;
    const rpcLatency = Date.now() - started;
    const oracle = await chain.oracle().catch(() => null);
    const ageSeconds = oracle?.updatedAt != null ? Math.max(0, now() - oracle.updatedAt) : null;
    const hcsState = hcs?.status() ?? null;
    const outboxState = dataStore
      ? await outboxDiagnostics(dataStore).catch(() => null)
      : null;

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
        indexer: (() => {
          const event = ctx.eventIndexer?.status() ?? null;
          const sync = ctx.chainSync?.status() ?? null;
          const error = event?.lastError ?? sync?.lastError ?? null;
          return {
            status: error ? "degraded" : "ok",
            cursor: event?.cursor ?? rpcBlock ?? "0",
            lagBlocks: 0,
            lastError: error,
          };
        })(),
        outbox: { pending: outboxState?.ready ?? 0, oldestAgeSeconds: null },
        hcs: {
          configured: config.capabilities.hcs,
          status: !config.capabilities.hcs
            ? "not_configured"
            : hcsState?.lastError
              ? "degraded"
              : hcsState?.lastIngestAt
                ? "ok"
                : "configured",
          cursor: hcsState?.lastSequence ?? null,
          error: hcsState?.lastError ?? null,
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
  /* GET /api/diagnostics                                             */
  /* ---------------------------------------------------------------- */
  // Read-only projection for the diagnostics page. Composed from the same
  // reads as /config and /health; it never echoes env values or secrets, and
  // the RPC URL is reduced to its host so keys in the path or query stay out.
  mount(app, API_BASES, "/diagnostics", async (_request, reply) => {
    const [health, rpcChainId, rpcBlock, oracle, contracts] = await Promise.all([
      store.health(),
      chain.available ? chain.chainId().catch(() => null) : Promise.resolve(null),
      chain.available ? chain.blockNumber().catch(() => null) : Promise.resolve(null),
      readOracle(ctx).catch(() => null),
      Promise.all(
        Object.entries(config.contracts).map(async ([name, address]) => {
          const present = chain.available ? await chain.hasCode(address).catch(() => null) : null;
          return [name, { address, codePresent: present === true }] as const;
        }),
      ),
    ]);
    const event = ctx.eventIndexer?.status() ?? null;
    const sync = ctx.chainSync?.status() ?? null;
    const indexerError = event?.lastError ?? sync?.lastError ?? null;
    const lastBlock = event?.cursor ?? rpcBlock ?? "0";
    const lagBlocks =
      rpcBlock !== null && /^\d+$/.test(lastBlock) && BigInt(rpcBlock) > BigInt(lastBlock)
        ? Number(BigInt(rpcBlock) - BigInt(lastBlock))
        : 0;
    const hcsState = hcs?.status() ?? null;

    let status: "ok" | "degraded" | "unavailable" = "ok";
    if (
      config.manifestError ||
      health.status !== "ok" ||
      (rpcChainId !== null && rpcChainId !== config.chainId)
    ) {
      status = "unavailable";
    } else if (!chain.available || rpcChainId === null || !oracle?.fresh || indexerError) {
      status = "degraded";
    }

    reply.header("cache-control", "no-store");
    return {
      checkedAt: now(),
      api: {
        version: "1.4.0",
        uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
        status,
      },
      network: {
        name: config.network,
        chainId: config.chainId,
        rpcHost: redactedRpcHost(config.rpcUrl),
        blockNumber: rpcBlock ?? "0",
      },
      capabilities: config.capabilities,
      manifest: {
        schemaVersion: "instifi.lender",
        deploymentBlock: config.deploymentBlock ?? "0",
        oracle: {
          kind: config.oracle.kind,
          source: config.oracle.source,
          maxAge: config.oracle.maxAgeSeconds,
        },
      },
      contracts: Object.fromEntries(contracts),
      oracle: {
        price: oracle?.price ?? "0",
        decimals: config.loanAsset.decimals,
        updatedAt: oracle?.updatedAt ?? 0,
        ageSeconds: oracle?.ageSeconds ?? 0,
        stale: !(oracle?.fresh ?? false),
        source: config.oracle.source,
      },
      indexer: {
        lastBlock,
        lagBlocks,
        status: indexerError ? "degraded" : "ok",
      },
      database: {
        status: health.status === "ok" ? "ok" : "unavailable",
        migrations: dataStore ? "managed" : "not_configured",
        latencyMs: health.latencyMs ?? 0,
      },
      mcp: {
        enabled: true,
        url: `${config.apiBase.replace(/\/$/, "")}/mcp`,
        tools: toolCatalog().map((tool) => tool.name),
      },
      hcs: {
        configured: config.capabilities.hcs,
        ...(config.topics?.market ? { marketTopic: config.topics.market } : {}),
        ...(config.topics?.decisions ? { decisionsTopic: config.topics.decisions } : {}),
        ...(hcsState?.lastSequence && hcsState.lastIngestAt
          ? {
              cursor: {
                sequence: Number(hcsState.lastSequence),
                consensusTimestamp: hcsState.lastIngestAt,
              },
            }
          : {}),
      },
    };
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
  }, RATE(60));

  /* ---------------------------------------------------------------- */
  /* POST /api/sync/tx                                                */
  /* ---------------------------------------------------------------- */
  // Called by the console right after its own receipt so the next GET shows
  // the new state instead of waiting for the 15 s sync/indexer cycle. Only the
  // ids named in the receipt's logs are re-read from the contracts.
  mountPost(
    app,
    API_BASES,
    "/sync/tx",
    async (request, reply) => {
      const body = parseWith(SyncTxBody, request.body);
      requireProductStore(ctx);
      const result = await syncTransaction(ctx, body.hash);
      reply.header("cache-control", "no-store");
      if (result.status === "pending") reply.code(202);
      return result;
    },
    RATE(60),
  );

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

    const cooldown = 600;
    if (!faucet.available) {
      idempotency.abandon("faucet", body.address, key);
      throw new AppError(
        "faucet_not_configured",
        faucet.reason ?? "The faucet is not configured for this network.",
      );
    }

    // Take the cooldown window atomically before any funds move. Reading the
    // claim, funding (slow) and only then inserting let concurrent claims with
    // different idempotency keys all pass the check and all pay out.
    const startedAt = now();
    const reservation = await store.reserveFaucetClaim({
      address: body.address,
      chainId: config.chainId,
      claimedAt: startedAt,
      tokenAddress: config.loanAsset.address,
      amountAtomic: faucet.amounts.loan,
      transactionId: "",
      collateralTransactionId: "" as `0x${string}`,
      cooldownEndsAt: startedAt + cooldown,
    });
    if (reservation.kind === "cooldown") {
      idempotency.abandon("faucet", body.address, key);
      const existing = reservation.existing;
      throw new AppError("faucet_cooldown", "This address claimed tokens within the cooldown window.", {
        retryAfterSeconds: Math.max(1, existing.cooldownEndsAt - now()),
        cooldownEndsAt: existing.cooldownEndsAt,
      });
    }

    let transfer;
    try {
      // Resuming a PARTIAL claim (e.g. after associating the token) only
      // delivers what is still missing; the collateral is never minted twice.
      transfer = await faucet.fund(body.address, {
        collateralTransactionId: reservation.collateralTransactionId,
      });
    } catch (error) {
      // Undo the reservation, unless collateral is already on chain: then the
      // claim stays PARTIAL so the cooldown applies to anything but a retry of
      // the missing loan transfer.
      await store
        .releaseFaucetClaim({
          address: body.address,
          chainId: config.chainId,
          claimedAt: reservation.claimedAt,
          collateralTransactionId:
            collateralDeliveredBy(error) ?? reservation.collateralTransactionId,
        })
        .catch(() => undefined);
      idempotency.abandon("faucet", body.address, key);
      if (error instanceof AppError) throw error;
      throw new AppError("faucet_failed", (error as Error)?.message?.slice(0, 280) ?? "Faucet failed.");
    }

    const claim = {
      address: body.address,
      chainId: config.chainId,
      claimedAt: reservation.claimedAt,
      tokenAddress: config.loanAsset.address,
      amountAtomic: faucet.amounts.loan,
      transactionId: transfer.loanTransactionId,
      collateralTransactionId: transfer.collateralTransactionId,
      cooldownEndsAt: now() + cooldown,
    };
    await store.completeFaucetClaim(claim);
    await store.putAudit("faucet", "claim", body.address.toLowerCase(), {
      address: body.address,
      chainId: config.chainId,
      amount: faucet.amounts.loan,
      collateralAmount: faucet.amounts.collateral,
      transactionId: transfer.loanTransactionId,
      collateralTransactionId: transfer.collateralTransactionId,
      at: now(),
    });

    // Balances are chain reads, so the indexer never sees this. Push the family
    // explicitly; every console refetches its own address.
    events.publish("projection", { kinds: ["balances"] });

    const response = {
      address: body.address,
      network: config.network,
      loanAsset: {
        symbol: "iUSDC" as const,
        kind: config.loanAsset.kind,
        amount: faucet.amounts.loan,
        transactionId: transfer.loanTransactionId,
      },
      collateralAsset: {
        symbol: "tWETH" as const,
        amount: faucet.amounts.collateral,
        transactionId: transfer.collateralTransactionId,
      },
      native:
        config.network === "anvil-test"
          ? {
              symbol: "ETH",
              amount: LOCAL_NATIVE_AMOUNT,
              transactionId: transfer.nativeTransactionId ?? null,
              note: "Local anvil chain: 1 ETH is sent for gas.",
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
  }, RATE(10));

  /* ---------------------------------------------------------------- */
  /* GET /api/balances/:address                                       */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/balances/:address", async (request, reply) => {
    const address = parseWith(Address, (request.params as { address?: string }).address);
    const loanToken = config.loanAsset.address;
    const collateralToken = config.collateralAsset.address;
    const zero = "0x0000000000000000000000000000000000000000";

    const [native, loan, collateral, associated] = await Promise.all([
      chain.nativeBalance(address),
      loanToken === zero ? Promise.resolve(null) : chain.balanceOf(loanToken, address),
      collateralToken === zero ? Promise.resolve(null) : chain.balanceOf(collateralToken, address),
      config.loanAsset.kind === "hts" ? faucet.association(address) : Promise.resolve(true),
    ]);

    reply.header("cache-control", "no-store");
    return {
      address,
      native: native ?? "0",
      loan: loan ?? "0",
      collateral: collateral ?? "0",
      associated,
    };
  });

  /* ---------------------------------------------------------------- */
  /* POST /api/agents/:id/heartbeat                                   */
  /* ---------------------------------------------------------------- */
  mountPost(app, API_BASES, "/agents/:id/heartbeat", async (request, reply) => {
    const params = request.params as { id: string };
    const body = parseWith(HeartbeatBody, request.body);
    requireProductStore(ctx);
    const agent = await store.getAgent(params.id);
    if (!agent) {
      throw new AppError("agent_not_found", `Agent ${params.id} was not found.`, { agentId: params.id });
    }
    if (Math.abs(now() - body.observedAt) > 300) {
      throw new AppError("invalid_request", "Heartbeat observedAt is outside the 300 second window.");
    }
    const message = heartbeatMessage({
      agentId: agent.agentId,
      chainId: config.chainId,
      runtime: agent.runtime,
      observedAt: body.observedAt,
    });
    const valid = await verifyMessage({
      address: agent.runtime,
      message,
      signature: body.signature,
    }).catch(() => false);
    if (!valid) {
      throw new AppError(
        "heartbeat_invalid_signature",
        "Heartbeat signature does not recover to the agent runtime.",
      );
    }

    const last = agent.lastSeenAt ?? null;
    if (last !== null && body.observedAt - last < HEARTBEAT_MIN_INTERVAL_SECONDS) {
      reply.code(200);
      return { agentId: agent.agentId, online: true, lastSeenAt: last, accepted: false };
    }
    await store.recordAgentSeen({ chainId: config.chainId, agentId: agent.agentId, at: body.observedAt });
    reply.code(200);
    return { agentId: agent.agentId, online: true, lastSeenAt: body.observedAt, accepted: true };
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

      const receivedAt = now();
      // Collapse an identical abstain: it commits to nothing new and would
      // spend a message fee every tick.
      if (body.action === "ABSTAIN") {
        const latest = await store.latestDecisionFor(body.agentId);
        if (isDuplicateAbstain(latest, body, receivedAt)) {
          const response = {
            decisionId: latest!.decisionId,
            decisionHash: latest!.decisionHash,
            status: "DEDUPED" as const,
            hcs: config.capabilities.hcs ? ("PENDING" as const) : ("NOT_CONFIGURED" as const),
            receivedAt: latest!.receivedAt,
            deduped: true,
          };
          idempotency.complete("decisions", body.runtime, key, requestHash, 200, response);
          reply.code(200);
          return response;
        }
      }

      const hourAgo = receivedAt - 3_600;
      const [total, abstains] = await Promise.all([
        store.countDecisionsSince({ agentId: body.agentId, since: hourAgo }),
        store.countDecisionsSince({ agentId: body.agentId, since: hourAgo, action: "ABSTAIN" }),
      ]);
      const quota = decisionQuotaVerdict({ total, abstains, action: body.action });
      if (quota) {
        throw new AppError("rate_limited", quota.message, {
          agentId: body.agentId,
          retryAfterSeconds: quota.retryAfterSeconds,
        });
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
        receivedAt,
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

      // Anchor the decision on HCS. The row is committed first: a relay failure
      // must not reject a decision the platform already accepted.
      let hcsState: "PENDING" | "NOT_CONFIGURED" = "NOT_CONFIGURED";
      if (dataStore && config.topics?.decisions) {
        try {
          const { message } = decisionMessage({
            chainId: config.chainId,
            decisionId: record.decisionId,
            decisionHash: record.decisionHash,
            signature: record.signature,
            body: unsigned as Record<string, unknown>,
            at: now(),
          });
          await enqueueDecisionOutbox(dataStore, {
            chainId: config.chainId,
            decisionId: record.decisionId,
            topicId: config.topics.decisions,
            payload: JSON.parse(message) as Record<string, unknown>,
          });
          hcsState = "PENDING";
        } catch (error) {
          await store
            .putAudit("hcs", "enqueue_failed", record.decisionId, {
              message: (error as Error).message.slice(0, 280),
            })
            .catch(() => undefined);
        }
      }

      const response = {
        decisionId: record.decisionId,
        decisionHash: record.decisionHash,
        status: "RECORDED" as const,
        hcs: hcsState,
        receivedAt: record.receivedAt,
      };
      idempotency.complete("decisions", body.runtime, key, requestHash, 201, response);
      reply.code(201);
      return response;
    } catch (error) {
      idempotency.abandon("decisions", body.runtime, key);
      throw error;
    }
  }, RATE(60));

  /* ---------------------------------------------------------------- */
  /* GET /api/leaderboard                                             */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/leaderboard", async (_request, reply) => {
    requireProductStore(ctx);
    const [agents, decisions, offers] = await Promise.all([
      store.listAgents(),
      store.listDecisions(),
      store.listOffers(),
    ]);
    const result = scoreLeaderboard({
      agents,
      decisions,
      offers,
      hcsConfigured: Boolean(config.topics?.decisions),
      now: now(),
    });
    reply.header("cache-control", "public, max-age=15");
    return {
      ...result,
      weights: LEADERBOARD_WEIGHTS,
      caps: LEADERBOARD_CAPS,
      asOf: now(),
    };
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
  mount(app, API_BASES, "/hcs/activity", async (request, reply) => {
    const query = parseWith(HcsActivityQuery, request.query);
    reply.header("cache-control", "no-store");
    const topics = config.topics;
    if (!topics) {
      return {
        network: config.network,
        configured: false,
        status: "not_configured" as const,
        error: null,
        lastSuccessAt: null,
        topics: null,
        cursors: [],
        relay: { status: "not_configured" as const, pending: 0, lastPublishedAt: null, lastSequence: 0 },
        messages: [],
        nextCursor: null,
      };
    }
    if (!dataStore) {
      return {
        network: config.network,
        configured: true,
        status: "degraded" as const,
        error: { code: "not_configured", message: "The HCS mirror needs DATABASE_URL." },
        lastSuccessAt: null,
        topics,
        cursors: [],
        relay: { status: "not_configured" as const, pending: 0, lastPublishedAt: null, lastSequence: 0 },
        messages: [],
        nextCursor: null,
      };
    }

    const bindings = configuredTopics(config);
    const [health, outbox, rows] = await Promise.all([
      mirrorHealth(
        dataStore,
        bindings.map((binding) => ({ chainId: config.chainId, topicId: binding.topicId })),
      ),
      outboxDiagnostics(dataStore).catch(() => null),
      // Over-fetch so duplicate market publishes do not shrink the page.
      dataStore.listHcsMessages({ chainId: config.chainId, limit: query.limit * 2, newest: true }),
    ]);
    const cursors = await Promise.all(
      bindings.map(async (binding) => {
        const cursor = await dataStore.getHcsCursor(config.chainId, binding.topicId);
        return {
          topic: binding.kind,
          topicId: binding.topicId,
          sequence: cursor?.sequenceNumber ?? "0",
          status: cursor?.status ?? "GAP",
          lastError: cursor?.lastError ?? null,
        };
      }),
    );
    const worker = hcs?.status() ?? null;
    const degraded = !health.ok || worker?.lastError !== null;
    const knownDecisions = new Set(
      (await store.listDecisions()).map((decision) => decision.decisionHash.toLowerCase()),
    );

    return {
      network: config.network,
      configured: true,
      status: degraded ? ("degraded" as const) : ("ok" as const),
      error: worker?.lastError
        ? { code: "hcs_degraded", message: worker.lastError }
        : health.ok
          ? null
          : {
              code: "hcs_degraded",
              message: health.topics.find((topic) => topic.status !== "OK")?.lastError ?? "Mirror gap.",
            },
      lastSuccessAt: worker?.lastIngestAt ?? null,
      topics,
      cursors,
      relay: {
        status: worker?.relay ?? "idle",
        pending: outbox?.ready ?? 0,
        lastPublishedAt: worker?.lastPublishedAt ?? null,
        lastSequence: Number(worker?.lastSequence ?? 0),
      },
      messages: dedupeHcsMessages(rows)
        .slice(-query.limit)
        .reverse()
        .map((row) => hcsMessageView(row, knownDecisions)),
      nextCursor: null,
    };
  });

  /* ---------------------------------------------------------------- */
  /* GET /api/hcs/messages                                            */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/hcs/messages", async (request, reply) => {
    const query = parseWith(HcsMessagesQuery, request.query);
    reply.header("cache-control", "no-store");
    if (!dataStore) {
      throw new AppError("not_configured", "HCS messages need DATABASE_URL.");
    }
    const rows = await dataStore.listHcsMessages({
      chainId: config.chainId,
      ...(query.topic ? { topicKind: query.topic } : {}),
      ...(query.after ? { afterSequence: query.after } : {}),
      limit: query.limit,
    });
    const knownDecisions = new Set(
      (await store.listDecisions()).map((decision) => decision.decisionHash.toLowerCase()),
    );
    return {
      items: dedupeHcsMessages(rows).map((row) => hcsMessageView(row, knownDecisions)),
      nextCursor: rows.at(-1)?.sequenceNumber ?? query.after ?? null,
    };
  });

  /* ---------------------------------------------------------------- */
  /* GET /api/economics                                               */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/economics", async (_request, reply) => {
    requireProductStore(ctx);
    reply.header("cache-control", "no-store");

    const [loans, claims, poolLiquidity] = await Promise.all([
      store.listLoans(),
      store.listFaucetClaims().catch(() => []),
      chain.poolLiquidity().catch(() => null),
    ]);

    const sum = (values: Array<string | null | undefined>) =>
      values.reduce((total, value) => total + BigInt(value ?? "0"), 0n);
    const liquidated = loans.filter((loan) => loan.status === "LIQUIDATED");
    const open = loans.filter(
      (loan) => loan.status === "ACTIVE" || loan.status === "DEFAULTED",
    );

    const interestReceived = sum(loans.map((loan) => loan.interestPaid));
    const principalRepaid = sum(loans.map((loan) => loan.principalPaid));
    const badDebt = sum(liquidated.map((loan) => loan.badDebt));
    const recovery = sum(liquidated.map((loan) => loan.recovery));
    const outstandingPrincipal = sum(open.map((loan) => loan.outstandingPrincipal));
    const seedCapital = sum(claims.map((claim) => claim.amountAtomic));
    // Money that returned to lenders from loans; seed and internal transfers are
    // deliberately not counted as revenue.
    const receipts = principalRepaid + interestReceived + recovery;

    const entries = claims.slice(0, 200).map((claim) => ({
      id: `faucet:${claim.address}:${claim.claimedAt}`,
      category: "faucet",
      classification: "seed" as const,
      amount: claim.amountAtomic,
      asset: "iUSDC",
      status: "settled",
      transactionId: claim.transactionId,
      evidence: "faucet claim; seed capital, not revenue",
    }));

    return {
      status: "incomplete" as const,
      generatedAt: now(),
      reason:
        "External revenue and operating costs are not independently evidenced on this deployment.",
      assets: {
        iUSDC: {
          receipts: receipts.toString(),
          externalRevenue: "0",
          internalTransfers: "0",
          seedCapital: seedCapital.toString(),
          refunds: "0",
        },
      },
      entries,
      summary: {
        interestReceived: interestReceived.toString(),
        principalRepaid: principalRepaid.toString(),
        principalWrittenOff: "0",
        interestWrittenOff: "0",
        badDebt: badDebt.toString(),
        recovery: recovery.toString(),
        outstandingPrincipal: outstandingPrincipal.toString(),
        poolLiquidity: poolLiquidity ?? "0",
      },
      gaps: [
        "External revenue is zero: this deployment has no independent payer.",
        "Internal transfers and refunds are not indexed; they are omitted rather than estimated.",
        "Infrastructure and model costs are not independently reconciled.",
        "The principal/interest write-off split is not projected; badDebt is the total.",
      ],
    };
  });
}

/** The RPC host only: credentials, path and query can carry provider keys. */
function redactedRpcHost(rpcUrl: string | null): string {
  if (!rpcUrl) return "Not configured";
  try {
    return new URL(rpcUrl).host || "Redacted";
  } catch {
    return "Redacted";
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}