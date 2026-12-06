import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError, parseWith } from "../errors.ts";
import { newestFirst, paginate } from "../pagination.ts";
import {
  Address,
  OfferListQuery,
  PageQuery,
  PositiveId,
  PrepareAcceptBody,
  PrepareCancelRequestBody,
  PrepareCleanupBody,
  PrepareCreateRequestBody,
  PrepareExpireBody,
  PrepareOfferBody,
  PrepareRejectBody,
  PrepareReplaceBody,
  RequestListQuery,
  type OfferView,
  type OracleView,
  type RequestTerms,
} from "../schemas.ts";
import {
  cleanupReasonOf,
  collateralValue,
  loadOfferRecord,
  loadRequestRecord,
  ltvBps,
  offerViewsFor,
  quoteTerms,
  readAccounting,
  readOracle,
  requestTermsOf,
  requireFreshOracle,
  requireProductStore,
  toBig,
  type ServiceContext,
} from "../service.ts";
import type { Address as EvmAddress, OfferRecord, RequestRecord } from "../types.ts";
import { API_BASES, mount, mountPost } from "./surface.ts";

const MIN_PRINCIPAL = 1_000_000n;
const MAX_PRINCIPAL = 1_000_000_000_000_000n;
const MAX_COLLATERAL = 1_000_000_000_000_000_000_000_000n;
const MIN_REQUEST_WINDOW = 300;
const MAX_REQUEST_WINDOW = 7 * 86_400;
const VALID_FOR = 300;
const MAX_LTV_BPS = 8_000;
const ZERO = "0x0000000000000000000000000000000000000000";

interface Approval {
  token: EvmAddress;
  spender: EvmAddress;
  amount: string;
  reason: string;
}

export interface PreparedPayload {
  action: string;
  chainId: number;
  tx: {
    to: EvmAddress;
    abi: string;
    functionName: string;
    args: unknown[];
    chainId: number;
    value: string;
  };
  approvals: Approval[];
  validUntil: number;
}

export function prepared(input: {
  action: string;
  ctx: ServiceContext;
  to: EvmAddress | undefined;
  contract: string;
  functionName: string;
  args: unknown[];
  approvals?: Approval[];
  validUntil?: number;
}): PreparedPayload {
  const { ctx } = input;
  if (!input.to) {
    throw new AppError(
      "manifest_invalid",
      `${input.contract} is missing from the deployment manifest.`,
    );
  }
  return {
    action: input.action,
    chainId: ctx.config.chainId,
    tx: {
      to: input.to,
      abi: `contracts/out/${input.contract}.sol/${input.contract}.json`,
      functionName: input.functionName,
      args: input.args,
      chainId: ctx.config.chainId,
      value: "0",
    },
    approvals: input.approvals ?? [],
    validUntil: input.validUntil ?? ctx.now() + VALID_FOR,
  };
}

/* Brief aliases: `/api/market/prepare/*` carries the resource id in the body. */
const PrepareOfferAlias = PrepareOfferBody.extend({ requestId: PositiveId }).strict();
const PrepareReplaceAlias = PrepareReplaceBody.extend({ requestId: PositiveId }).strict();
const PrepareCancelAlias = PrepareCancelRequestBody.extend({ requestId: PositiveId }).strict();
const PrepareAcceptAlias = PrepareAcceptBody.extend({ offerId: PositiveId }).strict();
const PrepareRejectAlias = PrepareRejectBody.extend({ offerId: PositiveId }).strict();
const PrepareExpireAlias = z.object({ requestId: PositiveId }).strict();
const PrepareCleanupAlias = z.object({ offerId: PositiveId }).strict();

export async function registerMarketRoutes(
  app: FastifyInstance,
  ctx: ServiceContext,
): Promise<void> {
  const { config, store, chain, now } = ctx;

  const marketplace = config.contracts.CreditMarketplace;
  const escrow = config.contracts.CollateralEscrow;

  const prepareCreate = async (body: z.infer<typeof PrepareCreateRequestBody>) => {
    const principal = toBig(body.principal);
    if (principal < MIN_PRINCIPAL || principal > MAX_PRINCIPAL) {
      throw new AppError("invalid_bounds", "principal is outside the contract bounds.", {
        minPrincipal: MIN_PRINCIPAL.toString(),
        maxPrincipal: MAX_PRINCIPAL.toString(),
      });
    }
    const collateral = toBig(body.maxCollateral);
    if (collateral < 1n || collateral > MAX_COLLATERAL) {
      throw new AppError("invalid_bounds", "maxCollateral is outside the contract bounds.", {
        maxCollateral: MAX_COLLATERAL.toString(),
      });
    }
    if (toBig(body.maxInstallment) === 0n) {
      throw new AppError("invalid_bounds", "maxInstallment must be greater than zero.");
    }
    const timestamp = now();
    if (
      body.expiresAt < timestamp + MIN_REQUEST_WINDOW ||
      body.expiresAt > timestamp + MAX_REQUEST_WINDOW
    ) {
      throw new AppError("invalid_expiry", "expiresAt must be between now + 300 and now + 7 days.", {
        minExpiresAt: timestamp + MIN_REQUEST_WINDOW,
        maxExpiresAt: timestamp + MAX_REQUEST_WINDOW,
      });
    }
    const oracle = await requireFreshOracle(ctx);
    const quoted = quoteTerms(body.principal, body.maxAprBps, body.durationMonths);
    return {
      ...prepared({
        action: "market.createRequest",
        ctx,
        to: marketplace,
        contract: "CreditMarketplace",
        functionName: "createRequest",
        args: [
          body.principal,
          body.durationMonths,
          body.maxAprBps,
          body.maxInstallment,
          body.maxCollateral,
          body.expiresAt,
        ],
      }),
      terms: {
        principal: body.principal,
        durationMonths: body.durationMonths,
        maxAprBps: body.maxAprBps,
        maxInstallment: body.maxInstallment,
        maxCollateral: body.maxCollateral,
        expiresAt: body.expiresAt,
      },
      oracle,
      expectedOfferBounds: {
        maxTotalRepayment: quoted.totalRepayment,
        collateralRule: "total*10000 <= oracle.value(collateral)*8000" as const,
        maxCollateralValue: collateralValue(body.maxCollateral, oracle.price ?? "0"),
      },
    };
  };

  const prepareCancelRequest = async (
    requestId: string,
    body: z.infer<typeof PrepareCancelRequestBody>,
  ) => {
    const record = await loadRequestRecord(ctx, requestId);
    if (record.borrower.toLowerCase() !== body.borrower.toLowerCase()) {
      throw new AppError("not_borrower", "Only the request borrower can cancel this request.");
    }
    if (record.status === "EXPIRED" || record.expiresAt <= now()) {
      throw new AppError(
        "request_expired",
        `Request ${record.requestId} expired at ${record.expiresAt}.`,
        { requestId: record.requestId, expiresAt: record.expiresAt },
      );
    }
    if (record.status !== "OPEN") {
      throw new AppError("request_closed", `Request ${record.requestId} is ${record.status}.`);
    }
    return prepared({
      action: "market.cancelRequest",
      ctx,
      to: marketplace,
      contract: "CreditMarketplace",
      functionName: "cancelRequest",
      args: [record.requestId],
    });
  };

  const prepareExpireRequest = async (requestId: string) => {
    const record = await loadRequestRecord(ctx, requestId);
    if (record.status !== "OPEN") {
      throw new AppError("request_closed", `Request ${record.requestId} is ${record.status}.`);
    }
    if (record.expiresAt > now()) {
      throw new AppError("invalid_expiry", `Request ${record.requestId} has not expired yet.`, {
        requestId: record.requestId,
        expiresAt: record.expiresAt,
      });
    }
    return prepared({
      action: "market.expireRequest",
      ctx,
      to: marketplace,
      contract: "CreditMarketplace",
      functionName: "expireRequest",
      args: [record.requestId],
    });
  };

  const prepareOffer = async (requestId: string, body: z.infer<typeof PrepareOfferBody>) => {
    const record = await loadRequestRecord(ctx, requestId);
    return buildOffer(ctx, record, body, null);
  };

  const prepareReplace = async (requestId: string, body: z.infer<typeof PrepareReplaceBody>) => {
    const record = await loadRequestRecord(ctx, requestId);
    const previous = await loadOfferRecord(ctx, body.offerId);
    if (previous.requestId !== record.requestId) {
      throw new AppError("offer_not_found", `Offer ${body.offerId} does not belong to this request.`);
    }
    if (previous.agentId !== body.agentId) {
      throw new AppError("offer_not_owned", "The replaced offer belongs to a different agent.");
    }
    if (previous.status !== "RESERVED") {
      throw new AppError("offer_unavailable", `Offer ${body.offerId} is ${previous.status}.`);
    }
    return buildOffer(ctx, record, body, previous);
  };

  const prepareCancelOffer = async (
    offerId: string,
    body: { actor?: EvmAddress },
  ) => {
    const offer = await loadOfferRecord(ctx, offerId);
    if (body.actor) {
      const agent = await store.getAgent(offer.agentId);
      const allowed =
        (agent !== null &&
          (body.actor.toLowerCase() === agent.operator.toLowerCase() ||
            body.actor.toLowerCase() === agent.runtime.toLowerCase())) ||
        body.actor.toLowerCase() === offer.agentAddress.toLowerCase();
      if (!allowed) {
        throw new AppError(
          "offer_not_owned",
          "Only the agent operator or runtime can cancel this offer.",
        );
      }
    }
    if (offer.status !== "RESERVED") {
      throw new AppError("offer_unavailable", `Offer ${offer.offerId} is ${offer.status}.`);
    }
    return prepared({
      action: "market.cancelOffer",
      ctx,
      to: marketplace,
      contract: "CreditMarketplace",
      functionName: "cancelOffer",
      args: [offer.offerId],
    });
  };

  const prepareReject = async (offerId: string, body: z.infer<typeof PrepareRejectBody>) => {
    const offer = await loadOfferRecord(ctx, offerId);
    const record = await loadRequestRecord(ctx, offer.requestId);
    if (record.borrower.toLowerCase() !== body.borrower.toLowerCase()) {
      throw new AppError("not_borrower", "Only the request borrower can reject an offer.");
    }
    if (offer.status !== "RESERVED") {
      throw new AppError("offer_unavailable", `Offer ${offer.offerId} is ${offer.status}.`);
    }
    return prepared({
      action: "market.rejectOffer",
      ctx,
      to: marketplace,
      contract: "CreditMarketplace",
      functionName: "rejectOffer",
      args: [offer.offerId],
    });
  };

  const prepareAccept = async (offerId: string, body: z.infer<typeof PrepareAcceptBody>) => {
    const offer = await loadOfferRecord(ctx, offerId);
    const record = await loadRequestRecord(ctx, offer.requestId);
    if (record.borrower.toLowerCase() !== body.borrower.toLowerCase()) {
      throw new AppError("not_borrower", "Only the request borrower can accept an offer.");
    }
    if (record.status === "EXPIRED" || record.expiresAt <= now()) {
      throw new AppError("request_expired", `Request ${record.requestId} expired.`, {
        requestId: record.requestId,
        expiresAt: record.expiresAt,
      });
    }
    if (record.status !== "OPEN") {
      throw new AppError("request_closed", `Request ${record.requestId} is ${record.status}.`);
    }
    if (offer.status !== "RESERVED") {
      throw new AppError("offer_unavailable", `Offer ${offer.offerId} is ${offer.status}.`);
    }
    if (offer.expiresAt <= now()) {
      throw new AppError("offer_expired", `Offer ${offer.offerId} expired at ${offer.expiresAt}.`, {
        offerId: offer.offerId,
        expiresAt: offer.expiresAt,
      });
    }
    const oracle = await requireFreshOracle(ctx);
    const value = collateralValue(offer.collateral, oracle.price ?? "0");
    const ltv = ltvBps(offer.totalRepayment, value);
    if (ltv > MAX_LTV_BPS) {
      throw new AppError(
        "collateral_limits_exceeded",
        "Collateral value no longer satisfies the 80% LTV rule.",
        { ltvBps: ltv, maxLtvBps: MAX_LTV_BPS },
      );
    }
    const approvals: Approval[] = [];
    if (escrow && config.collateralAsset.address !== ZERO) {
      const allowance = await chain
        .allowance(config.collateralAsset.address, body.borrower, escrow)
        .catch(() => null);
      if (allowance === null || toBig(allowance) < toBig(offer.collateral)) {
        approvals.push({
          token: config.collateralAsset.address,
          spender: escrow,
          amount: offer.collateral,
          reason: "exact collateral lock",
        });
      }
    }
    return {
      ...prepared({
        action: "market.acceptOffer",
        ctx,
        to: marketplace,
        contract: "CreditMarketplace",
        functionName: "acceptOffer",
        args: [offer.offerId],
        approvals,
      }),
      review: {
        principal: record.principal,
        aprBps: offer.aprBps,
        installment: offer.installment,
        finalInstallment: offer.finalInstallment,
        totalRepayment: offer.totalRepayment,
        collateral: offer.collateral,
        ltvBps: ltv,
        firstDueAt: now() + config.schedule.intervalSeconds,
      },
      resultingLoanIdPreview: null,
    };
  };

  const prepareCleanup = async (offerId: string) => {
    const offer = await loadOfferRecord(ctx, offerId);
    const record = await loadRequestRecord(ctx, offer.requestId);
    const reason = cleanupReasonOf(offer, record, now());
    if (reason === "none") {
      throw new AppError("cleanup_not_applicable", "This offer is not eligible for cleanup.", {
        offerId: offer.offerId,
        status: offer.status,
      });
    }
    if (offer.status !== "RESERVED") {
      throw new AppError("reservation_not_live", `Offer ${offer.offerId} has no live reservation.`);
    }
    return {
      ...prepared({
        action: "market.cleanupOffer",
        ctx,
        to: marketplace,
        contract: "CreditMarketplace",
        functionName: "releaseStaleOffer",
        args: [offer.offerId],
      }),
      expectedRelease: offer.reservedAmount,
      reason,
    };
  };

  /* ---------------------------------------------------------------- */
  /* Reads                                                            */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/market/requests", async (request, reply) => {
    const query = parseWith(RequestListQuery, request.query);
    requireProductStore(ctx);
    const records = (await store.listRequests()).map((record) => ({
      ...record,
      status:
        record.status === "OPEN" && record.expiresAt <= now()
          ? ("EXPIRED" as const)
          : record.status,
    }));
    const filtered = records.filter((record) => {
      if (query.status && record.status !== query.status) return false;
      if (query.borrower && record.borrower.toLowerCase() !== query.borrower.toLowerCase()) {
        return false;
      }
      if (query.durationMonths && record.durationMonths !== query.durationMonths) return false;
      if (query.minPrincipal && toBig(record.principal) < toBig(query.minPrincipal)) return false;
      if (query.maxPrincipal && toBig(record.principal) > toBig(query.maxPrincipal)) return false;
      return true;
    });

    const index = await offersByRequest(ctx);
    const terms = filtered.map((record) => {
      const offers = (index.get(record.requestId) ?? []).filter(
        (offer) => offer.status === "RESERVED" && offer.expiresAt > now(),
      );
      const best = offers.reduce<number | null>(
        (acc, offer) => (acc === null || offer.aprBps < acc ? offer.aprBps : acc),
        null,
      );
      return {
        ...requestTermsOf(ctx, record),
        offerCount: offers.length,
        bestAprBps: best,
      } satisfies RequestTerms;
    });

    const ordered =
      query.sort === "best_apr"
        ? [...terms].sort((a, b) => (a.bestAprBps ?? 100_000) - (b.bestAprBps ?? 100_000))
        : query.sort === "largest"
          ? [...terms].sort((a, b) => (toBig(a.principal) < toBig(b.principal) ? 1 : -1))
          : newestFirst(terms, (item) => item.createdAt, (item) => item.requestId);

    const page = paginate(ordered, {
      cursor: query.cursor,
      scope: "market.requests",
      limit: query.limit,
      id: (item) => item.requestId,
    });
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    reply.header("cache-control", "public, max-age=5");
    return {
      items: page.items,
      requests: page.items,
      nextCursor: page.nextCursor,
      asOfBlock: block,
      stale: false,
    };
  });

  mount(app, API_BASES, "/market/requests/:id", async (request, reply) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    requireProductStore(ctx);
    const record = await loadRequestRecord(ctx, params.id);
    const offers = await offerViewsFor(ctx, record);
    const oracle = await readOracle(ctx).catch(() => emptyOracle(ctx));
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    // Count only live reservations, the same rule the request list uses.
    const live = offers.filter((offer) => offer.status === "RESERVED" && offer.expiresAt > now());
    reply.header("cache-control", "public, max-age=5");
    return {
      request: {
        ...requestTermsOf(ctx, record),
        offerCount: live.length,
        bestAprBps:
          live.length === 0 ? null : Math.min(...live.map((offer) => offer.aprBps)),
      } satisfies RequestTerms,
      offers,
      oracle,
      asOfBlock: block,
      stale: false,
    };
  });

  mount(app, API_BASES, "/market/requests/:id/offers", async (request, reply) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    const query = parseWith(OfferListQuery, request.query);
    requireProductStore(ctx);
    const record = await loadRequestRecord(ctx, params.id);
    const offers = await offerViewsFor(ctx, record, {
      executableOnly: query.executableOnly,
      status: query.status,
    });
    const page = paginate(offers, {
      cursor: query.cursor,
      scope: "market.request.offers",
      limit: query.limit,
      id: (offer) => offer.offerId,
    });
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    reply.header("cache-control", "public, max-age=5");
    return {
      items: page.items,
      offers: page.items,
      nextCursor: page.nextCursor,
      asOfBlock: block,
      stale: false,
    };
  });

  mount(app, API_BASES, "/market/offers/:id", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    requireProductStore(ctx);
    const offer = await loadOfferRecord(ctx, params.id);
    const record = await loadRequestRecord(ctx, offer.requestId);
    const reason = cleanupReasonOf(offer, record, now());
    const accounting = await readAccounting(ctx, offer.vault);
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    const offers = await offerViewsFor(ctx, record);
    const offerView: OfferView =
      offers.find((view) => view.offerId === offer.offerId) ??
      toOfferView(offer, reason !== "none");
    return {
      offer: offerView,
      request: requestTermsOf(ctx, record),
      vault: accounting,
      cleanupReason: reason,
      asOfBlock: block,
    };
  });

  mount(app, API_BASES, "/market/requests/:id/cleanup-targets", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    const query = parseWith(PageQuery, request.query ?? {});
    requireProductStore(ctx);
    const record = await loadRequestRecord(ctx, params.id);
    const offers = await offerViewsFor(ctx, record);
    const targets: Array<{
      offerId: string;
      agentId: string;
      vault: EvmAddress;
      reservedAmount: string;
      reason: "request_closed" | "request_expired" | "offer_expired" | "agent_ineligible";
      releaseFunction: "releaseStaleOffer";
    }> = [];
    for (const offer of offers) {
      const stored = await loadOfferRecord(ctx, offer.offerId);
      const reason = cleanupReasonOf(stored, record, now());
      if (reason === "none") continue;
      targets.push({
        offerId: stored.offerId,
        agentId: stored.agentId,
        vault: stored.vault,
        reservedAmount: stored.reservedAmount,
        reason,
        releaseFunction: "releaseStaleOffer",
      });
    }
    const page = paginate(targets, {
      cursor: query.cursor,
      scope: "market.cleanup",
      limit: query.limit,
      id: (target) => target.offerId,
    });
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    return { items: page.items, nextCursor: page.nextCursor, asOfBlock: block };
  });

  mount(app, API_BASES, "/market/vaults/:address/accounting", async (request) => {
    const params = request.params as { address: string };
    const address = parseWith(Address, params.address);
    const agents = await store.listAgents();
    const owner = agents.find((agent) => agent.vault.toLowerCase() === address.toLowerCase());
    if (!owner) {
      throw new AppError("not_found", `Vault ${address} is not owned by a registered agent.`, {
        vault: address,
      });
    }
    const accounting = await readAccounting(ctx, address);
    const reserved = (await store.listOffers())
      .filter(
        (offer) =>
          offer.vault.toLowerCase() === address.toLowerCase() && offer.status === "RESERVED",
      )
      .map((offer) => ({
        offerId: offer.offerId,
        requestId: offer.requestId,
        amount: offer.reservedAmount,
      }));
    return { ...accounting, reserved, stale: false };
  });

  /* ---------------------------------------------------------------- */
  /* Prepared actions — plan paths                                    */
  /* ---------------------------------------------------------------- */
  mountPost(app, API_BASES, "/market/requests/prepare-create", async (request) =>
    prepareCreate(parseWith(PrepareCreateRequestBody, request.body)),
  );
  mountPost(app, API_BASES, "/market/requests/:id/prepare-cancel", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    return prepareCancelRequest(params.id, parseWith(PrepareCancelRequestBody, request.body));
  });
  mountPost(app, API_BASES, "/market/requests/:id/prepare-expire", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    parseWith(PrepareExpireBody, request.body ?? {});
    return prepareExpireRequest(params.id);
  });
  mountPost(app, API_BASES, "/market/requests/:id/prepare-offer", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    return prepareOffer(params.id, parseWith(PrepareOfferBody, request.body));
  });
  mountPost(app, API_BASES, "/market/requests/:id/prepare-replace", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    return prepareReplace(params.id, parseWith(PrepareReplaceBody, request.body));
  });
  mountPost(app, API_BASES, "/market/offers/:id/prepare-cancel", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    const raw = (request.body ?? {}) as Record<string, unknown>;
    const actor = raw.actor === undefined ? undefined : parseWith(Address, raw.actor);
    return prepareCancelOffer(params.id, { actor });
  });
  mountPost(app, API_BASES, "/market/offers/:id/prepare-reject", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    return prepareReject(params.id, parseWith(PrepareRejectBody, request.body));
  });
  mountPost(app, API_BASES, "/market/offers/:id/prepare-accept", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    return prepareAccept(params.id, parseWith(PrepareAcceptBody, request.body));
  });
  mountPost(app, API_BASES, "/market/offers/:id/prepare-cleanup", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    parseWith(PrepareCleanupBody, request.body ?? {});
    return prepareCleanup(params.id);
  });

  /* ---------------------------------------------------------------- */
  /* Prepared actions — brief paths                                   */
  /* ---------------------------------------------------------------- */
  mountPost(app, API_BASES, "/market/prepare/create-request", async (request) =>
    prepareCreate(parseWith(PrepareCreateRequestBody, request.body)),
  );
  mountPost(app, API_BASES, "/market/prepare/offer", async (request) => {
    const body = parseWith(PrepareOfferAlias, request.body);
    return prepareOffer(body.requestId, body);
  });
  mountPost(app, API_BASES, "/market/prepare/replace", async (request) => {
    const body = parseWith(PrepareReplaceAlias, request.body);
    return prepareReplace(body.requestId, body);
  });
  mountPost(app, API_BASES, "/market/prepare/cancel", async (request) => {
    const body = parseWith(PrepareCancelAlias, request.body);
    return prepareCancelRequest(body.requestId, body);
  });
  mountPost(app, API_BASES, "/market/prepare/accept", async (request) => {
    const body = parseWith(PrepareAcceptAlias, request.body);
    return prepareAccept(body.offerId, body);
  });
  mountPost(app, API_BASES, "/market/prepare/reject", async (request) => {
    const body = parseWith(PrepareRejectAlias, request.body);
    return prepareReject(body.offerId, body);
  });
  mountPost(app, API_BASES, "/market/prepare/expire", async (request) => {
    const body = parseWith(PrepareExpireAlias, request.body);
    return prepareExpireRequest(body.requestId);
  });
  mountPost(app, API_BASES, "/market/prepare/cleanup", async (request) => {
    const body = parseWith(PrepareCleanupAlias, request.body);
    return prepareCleanup(body.offerId);
  });
}

function toOfferView(offer: OfferRecord, cleanupPending: boolean): OfferView {
  return {
    offerId: offer.offerId,
    requestId: offer.requestId,
    agentId: offer.agentId,
    agentAddress: offer.agentAddress,
    vault: offer.vault,
    aprBps: offer.aprBps,
    installmentCount: offer.installmentCount,
    installment: offer.installment,
    finalInstallment: offer.finalInstallment,
    totalRepayment: offer.totalRepayment,
    collateral: offer.collateral,
    expiresAt: offer.expiresAt,
    status: offer.status,
    cleanupPending,
    reservedAmount: offer.reservedAmount,
    termsHash: offer.termsHash,
  };
}

async function buildOffer(
  ctx: ServiceContext,
  record: RequestRecord,
  body: {
    agentId: string;
    aprBps: number;
    collateral: string;
    expiresAt: number;
  },
  previous: OfferRecord | null,
) {
  const { config, chain, store, now } = ctx;
  if (record.status === "EXPIRED" || record.expiresAt <= now()) {
    throw new AppError(
      "request_expired",
      `Request ${record.requestId} expired at ${record.expiresAt}.`,
      { requestId: record.requestId, expiresAt: record.expiresAt },
    );
  }
  if (record.status !== "OPEN") {
    throw new AppError("request_closed", `Request ${record.requestId} is ${record.status}.`);
  }
  if (body.aprBps > record.maxAprBps) {
    throw new AppError("borrower_limits_exceeded", "APR exceeds the borrower maximum.", {
      maxAprBps: record.maxAprBps,
    });
  }
  if (body.expiresAt <= now() || body.expiresAt > record.expiresAt) {
    throw new AppError(
      "invalid_expiry",
      "Offer expiry must be after now and at or before request expiry.",
      { minExpiresAt: now(), maxExpiresAt: record.expiresAt },
    );
  }

  const quoted = quoteTerms(record.principal, body.aprBps, record.durationMonths);
  // The contract rejects the offer when either the regular installment or the
  // rounded-up final one exceeds maxMonthlyPayment (_priceOffer).
  if (
    toBig(quoted.installment) > toBig(record.maxInstallment) ||
    toBig(quoted.finalInstallment) > toBig(record.maxInstallment)
  ) {
    throw new AppError("borrower_limits_exceeded", "Installment exceeds the borrower maximum.", {
      maxInstallment: record.maxInstallment,
    });
  }
  if (toBig(body.collateral) > toBig(record.maxCollateral)) {
    throw new AppError("collateral_limits_exceeded", "Collateral exceeds the borrower maximum.", {
      maxCollateral: record.maxCollateral,
    });
  }

  const oracle = await requireFreshOracle(ctx);
  const value = collateralValue(body.collateral, oracle.price ?? "0");
  const ltv = ltvBps(quoted.totalRepayment, value);
  if (ltv > MAX_LTV_BPS) {
    throw new AppError(
      "collateral_limits_exceeded",
      "Collateral value does not satisfy the 80% LTV rule.",
      { ltvBps: ltv, maxLtvBps: MAX_LTV_BPS },
    );
  }

  const agent = await store.getAgent(body.agentId);
  const eligible = agent ? agent.status === "ACTIVE" : false;
  if (!eligible) {
    throw new AppError("agent_ineligible", `Agent ${body.agentId} is not eligible to offer.`, {
      agentId: body.agentId,
    });
  }
  if (chain.available) {
    const onchainEligible = await chain.isEligible(body.agentId).catch(() => null);
    if (onchainEligible === false) {
      throw new AppError("agent_ineligible", `Agent ${body.agentId} is not eligible on-chain.`, {
        agentId: body.agentId,
      });
    }
  }

  const accounting = agent ? await readAccounting(ctx, agent.vault, agent.accounting) : null;
  // replaceOffer releases the previous offer's reservation before reserving
  // the new one, so that amount counts as free for a replacement. Without it a
  // vault holding exactly one principal could never reprice its own offer.
  const released =
    previous && agent && previous.vault.toLowerCase() === agent.vault.toLowerCase()
      ? toBig(previous.reservedAmount || "0")
      : 0n;
  const spendable = accounting ? toBig(accounting.availableLiquidity) + released : null;
  if (accounting && spendable !== null && spendable < toBig(record.principal)) {
    throw new AppError(
      "vault_liquidity_insufficient",
      "Vault free liquidity is below the principal.",
      { availableLiquidity: accounting.availableLiquidity, required: record.principal },
    );
  }

  if (!previous) {
    const existing = (await store.listOffers()).filter(
      (offer) =>
        offer.requestId === record.requestId &&
        offer.agentId === body.agentId &&
        (offer.status === "RESERVED" || offer.status === "ACCEPTED"),
    );
    if (existing.length > 0) {
      throw new AppError(
        "duplicate_active_offer",
        "This agent already has an active offer on the request.",
        { offerId: existing[0]!.offerId },
      );
    }
  }

  const args = previous
    ? [previous.offerId, body.aprBps, body.collateral, body.expiresAt]
    : [record.requestId, body.aprBps, body.collateral, body.expiresAt];

  return {
    ...prepared({
      action: previous ? "market.replaceOffer" : "market.submitOffer",
      ctx,
      to: config.contracts.CreditMarketplace,
      contract: "CreditMarketplace",
      functionName: previous ? "replaceOffer" : "submitOffer",
      args,
    }),
    terms: {
      principal: record.principal,
      aprBps: body.aprBps,
      installmentCount: record.durationMonths,
      installment: quoted.installment,
      finalInstallment: quoted.finalInstallment,
      totalRepayment: quoted.totalRepayment,
      collateral: body.collateral,
      ltvBps: ltv,
      reservation: record.principal,
    },
    checks: {
      borrowerLimits: true,
      collateralLimit: true,
      ltvWithin8000: ltv <= MAX_LTV_BPS,
      oracleFresh: oracle.fresh,
      agentEligible: eligible,
      liquiditySufficient: spendable === null ? true : spendable >= toBig(record.principal),
      noDuplicateActiveOffer: true,
    },
    oracle,
  };
}

async function offersByRequest(ctx: ServiceContext): Promise<Map<string, OfferRecord[]>> {
  const index = new Map<string, OfferRecord[]>();
  for (const offer of await ctx.store.listOffers()) {
    const bucket = index.get(offer.requestId) ?? [];
    bucket.push(offer);
    index.set(offer.requestId, bucket);
  }
  return index;
}

function emptyOracle(ctx: ServiceContext): OracleView {
  return {
    kind: ctx.config.oracle.kind,
    source: ctx.config.oracle.source,
    price: null,
    updatedAt: null,
    ageSeconds: null,
    maxAgeSeconds: ctx.config.oracle.maxAgeSeconds,
    fresh: false,
    evaluatedAtBlock: "0",
  };
}

export type { FastifyRequest, FastifyReply };