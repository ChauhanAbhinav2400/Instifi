import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AppError, parseWith } from "../errors.ts";
import { assertMetadataUriSafe } from "../metadata-uri.ts";
import { byteLength, hashCanonicalJson, hashText } from "../hashing.ts";
import { IdempotencyStore } from "../idempotency.ts";
import { newestFirst, paginate } from "../pagination.ts";
import { assertValidPolicy } from "../policy.ts";
import {
  AgentListQuery,
  AgentOffersQuery,
  CancelBody,
  ConfirmBody,
  ConsentBody,
  InviteBody,
  InvitePrepareBody,
  JoinBody,
  OnboardingListQuery,
  RegistrationTxBody,
  PositiveId,
} from "../schemas.ts";
import {
  agentStatus,
  agentSummaries,
  agentSummaryOf,
  expireIfNeeded,
  onboardingView,
  registrationDocument,
  requireProductStore,
  type ServiceContext,
} from "../service.ts";
import {
  cancelMessage,
  inviteMessage,
  joinMessage,
  recoversTo,
  sameAddress,
} from "../signatures.ts";
import type { AgentRecord, OnboardingRecord } from "../types.ts";
import type { RouteShorthandOptions } from "fastify";
import { getAddress } from "viem";
import { API_BASES, ONBOARDING_BASES, mount, mountPost, type Handler } from "./surface.ts";
import type { Profile } from "../schemas.ts";

const POLICY_MAX_BYTES = 16_384;
const DEADLINE_MIN = 60;
const DEADLINE_MAX = 3_600;
const RATE = (max: number): RouteShorthandOptions => ({
  config: { rateLimit: { max, timeWindow: "1 minute" } },
});

/** Display profile used when the operator leaves name and description blank. */
const defaultProfile = (runtime: string): Profile => ({
  name: `Agent ${runtime.slice(0, 8)}`,
  description: "",
  services: [],
});

interface Idem {
  replay: unknown | null;
  key: string;
  actor: string;
  requestHash: string;
}

export async function registerOnboardingRoutes(
  app: FastifyInstance,
  ctx: ServiceContext,
): Promise<void> {
  const { config, store, chain, dataStore, events, idempotency, now } = ctx;

  const registry = () => {
    if (!config.contracts.LenderAgentRegistry) {
      throw new AppError("manifest_invalid", "LenderAgentRegistry is missing from the manifest.");
    }
    return config.contracts.LenderAgentRegistry;
  };

  const requireRecord = async (id: string): Promise<OnboardingRecord> => {
    const record = await store.getOnboarding(id);
    if (!record) {
      throw new AppError("onboarding_not_found", `Onboarding invite ${id} was not found.`, { id });
    }
    return expireIfNeeded(ctx, record);
  };

  const metadataURIFor = (id: string) =>
    `${config.apiBase}/api/agents/onboard/${id}/registration.json`;

  const assertMetadataURISafe = (uri: string) =>
    assertMetadataUriSafe(uri, {
      apiBase: config.apiBase,
      network: config.network,
      isTest: ctx.isTest,
    });

  const begin = (
    request: FastifyRequest,
    reply: FastifyReply,
    scope: string,
    actor: string,
    body: unknown,
  ): Idem => {
    const key = idempotency.requireKey(headerValue(request.headers["idempotency-key"]));
    const requestHash = IdempotencyStore.requestHash(body);
    const started = idempotency.start(scope, actor, key, requestHash);
    if (started.kind === "replay") {
      reply.header("idempotent-replay", "true");
      reply.code(started.status);
      return { replay: started.body, key, actor, requestHash };
    }
    idempotency.markPending(scope, actor, key, requestHash);
    return { replay: null, key, actor, requestHash };
  };

  const finish = (
    scope: string,
    idem: Idem,
    status: number,
    body: unknown,
  ): void => idempotency.complete(scope, idem.actor, idem.key, idem.requestHash, status, body);

  const abandon = (scope: string, idem: Idem): void =>
    idempotency.abandon(scope, idem.actor, idem.key);

  /* ---------------------------------------------------------------- */
  /* POST /agents/onboard/invite/prepare                              */
  /* ---------------------------------------------------------------- */
  const prepareInviteHandler: Handler = async (request) => {
    const body = parseWith(InvitePrepareBody, request.body);
    if (sameAddress(body.operator, body.runtime)) {
      throw new AppError("operator_runtime_same", "The operator and runtime addresses must differ.");
    }
    assertDeadline(now(), body.deadline);
    if (byteLength(body.policy) > POLICY_MAX_BYTES) {
      throw new AppError("policy_too_large", "Policy exceeds 16384 canonical bytes.", {
        maxBytes: POLICY_MAX_BYTES,
      });
    }
    assertValidPolicy(body.policy);
    const chainId = config.chainId;
    const registryAddress = registry();
    // The profile is display metadata; the operator may leave it to the runtime.
    const profile = body.profile ?? defaultProfile(body.runtime);
    const metadataHash = hashCanonicalJson(profile);
    const policyHash = hashCanonicalJson(body.policy);
    const message = inviteMessage({
      chainId,
      operator: body.operator,
      runtime: body.runtime,
      vault: body.vault,
      policyHash,
      deadline: body.deadline,
    });
    return {
      profile,
      metadataHash,
      policyHash,
      message,
      vault: body.vault,
      deadline: body.deadline,
      canonicalization: "instifi.canonical-json.v1" as const,
      chainId,
      registry: registryAddress,
    };
  };

  /* ---------------------------------------------------------------- */
  /* POST /agents/onboard/invite                                      */
  /* ---------------------------------------------------------------- */
  const inviteHandler: Handler = async (request, reply) => {
    const body = parseWith(InviteBody, request.body);
    const idem = begin(request, reply, "onboarding.invite", body.operator, body);
    if (idem.replay !== null) return idem.replay;

    try {
      if (sameAddress(body.operator, body.runtime)) {
        throw new AppError(
          "operator_runtime_same",
          "The operator and runtime addresses must differ.",
        );
      }
      assertDeadline(now(), body.deadline);
      if (byteLength(body.policy) > POLICY_MAX_BYTES) {
        throw new AppError("policy_too_large", "Policy exceeds 16384 canonical bytes.", {
          maxBytes: POLICY_MAX_BYTES,
        });
      }
      assertValidPolicy(body.policy);
      const chainId = config.chainId;
      const registryAddress = registry();
      const profile = body.profile ?? defaultProfile(body.runtime);
      const metadataHash = hashCanonicalJson(profile);
      const policyHash = hashCanonicalJson(body.policy);
      // Name and description are not part of the operator's signature. When the
      // operator supplied them, they stay authoritative through join.
      const message = inviteMessage({
        chainId,
        operator: body.operator,
        runtime: body.runtime,
        vault: body.vault,
        policyHash,
        deadline: body.deadline,
      });
      const valid = await recoversTo(message, body.signature, body.operator);
      if (!valid) {
        throw new AppError(
          "invite_signature_invalid",
          "Invite signature does not recover to the operator.",
        );
      }

      const id = randomBytes(16).toString("hex");
      const metadataURI = metadataURIFor(id);
      assertMetadataURISafe(metadataURI);
      const createdAt = now();
      const record: OnboardingRecord = {
        id,
        chainId,
        registry: registryAddress,
        status: "INVITED",
        operator: body.operator,
        runtime: body.runtime,
        vault: body.vault,
        profile,
        metadataURI,
        metadataHash,
        policyHash,
        deadline: body.deadline,
        expiresAt: Math.max(createdAt + 900, body.deadline),
        digest: null,
        consent: null,
        agentId: null,
        txHash: null,
        hashTxHash: null,
        cancelledAt: null,
        registeredAt: null,
        createdAt,
        updatedAt: createdAt,
      };
      await store.insertOnboarding(record);
      await store.putAudit("onboarding", "invite", id, {
        id,
        operator: body.operator,
        runtime: body.runtime,
        metadataHash,
        policyHash,
        deadline: body.deadline,
      });

      const response = {
        id,
        status: "INVITED" as const,
        chainId,
        registry: registryAddress,
        vault: body.vault,
        runtime: body.runtime,
        operator: body.operator,
        profile,
        metadataURI,
        metadataHash,
        policyHash,
        deadline: body.deadline,
        expiresAt: record.expiresAt,
        createdAt,
        apiBase: config.apiBase,
        skillUrl: `${config.publicOrigin}/agent-skill.md`,
      };
      events.publish("onboarding.status", { inviteId: id, status: "INVITED" });
      finish("onboarding.invite", idem, 201, response);
      reply.code(201);
      reply.header("location", `/api/agents/onboard/${id}`);
      return response;
    } catch (error) {
      abandon("onboarding.invite", idem);
      throw error;
    }
  };

  for (const base of ONBOARDING_BASES) {
    mountPost(app, [base], "/invite/prepare", prepareInviteHandler, RATE(60));
    mountPost(app, [base], "/invite", inviteHandler, RATE(60));
  }
  // Plan aliases: `/api/v1/onboarding/invites/prepare` and `/api/v1/onboarding/invites`.
  mountPost(app, ["/api/v1/onboarding"], "/invites/prepare", prepareInviteHandler, RATE(60));
  mountPost(app, ["/api/v1/onboarding/invites"], "", inviteHandler, RATE(60));

  /* ---------------------------------------------------------------- */
  /* GET /agents/onboard                                              */
  /* ---------------------------------------------------------------- */
  mount(app, ONBOARDING_BASES, "", async (request, reply) => {
    const query = parseWith(OnboardingListQuery, request.query);
    requireProductStore(ctx);
    const records = await store.listOnboarding();
    const live: OnboardingRecord[] = [];
    for (const record of records) live.push(await expireIfNeeded(ctx, record));
    const filtered = live.filter((record) => {
      if (query.status && record.status !== query.status) return false;
      if (query.operator && !sameAddress(record.operator, query.operator)) return false;
      if (query.chainId && record.chainId !== query.chainId) return false;
      if (query.registry && !sameAddress(record.registry, query.registry)) return false;
      return true;
    });
    const ordered = newestFirst(filtered, (record) => record.createdAt, (record) => record.id);
    const page = paginate(ordered, {
      cursor: query.cursor,
      scope: "onboarding.queue",
      limit: query.limit,
      id: (record) => record.id,
    });
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    reply.header("cache-control", "no-store");
    const items = page.items.map(onboardingView);
    return {
      items,
      records: items,
      nextCursor: page.nextCursor,
      asOfBlock: block,
      stale: false,
    };
  });

  /* ---------------------------------------------------------------- */
  /* GET /agents/onboard/:id                                          */
  /* ---------------------------------------------------------------- */
  mount(app, ONBOARDING_BASES, "/:id", async (request, reply) => {
    const params = request.params as { id: string };
    const record = await requireRecord(params.id);
    reply.header("cache-control", "no-store");
    return onboardingView(record);
  });

  /* ---------------------------------------------------------------- */
  /* GET /agents/onboard/:id/registration.json                        */
  /* ---------------------------------------------------------------- */
  mount(app, ONBOARDING_BASES, "/:id/registration.json", async (request, reply) => {
    const params = request.params as { id: string };
    const record = await requireRecord(params.id);
    if (record.status === "EXPIRED" && record.agentId === null) {
      throw new AppError("onboarding_not_found", `Onboarding invite ${params.id} was not found.`, {
        id: params.id,
      });
    }
    reply.header(
      "cache-control",
      record.status === "REGISTERED" ? "public, max-age=60" : "no-store",
    );
    return registrationDocument(ctx, record);
  });

  /* ---------------------------------------------------------------- */
  /* POST /agents/onboard/:id/join                                    */
  /* ---------------------------------------------------------------- */
  mountPost(app, ONBOARDING_BASES, "/:id/join", async (request, reply) => {
    const params = request.params as { id: string };
    const body = parseWith(JoinBody, request.body);
    const idem = begin(request, reply, "onboarding.join", params.id, body);
    if (idem.replay !== null) return idem.replay;

    try {
      requireChain(chain.available);
      const record = await requireRecord(params.id);
      assertStatus(record, ["INVITED"], "join_already_consumed");
      if (!sameAddress(record.runtime, body.runtime)) {
        throw new AppError("runtime_mismatch", "Join runtime does not match the invited runtime.");
      }
      if (body.signature) {
        const deadline = body.signatureDeadline ?? record.deadline;
        assertSignatureDeadline(now(), deadline);
        // The runtime may sign with a checksummed address and the invite's own
        // deadline. Accept both canonical forms instead of failing a valid
        // signature over address casing alone.
        const messages = new Set<string>();
        for (const runtimeForm of [record.runtime.toLowerCase() as `0x${string}`, getAddress(record.runtime)]) {
          for (const candidate of new Set([deadline, record.deadline])) {
            messages.add(
              joinMessage({ chainId: record.chainId, id: record.id, runtime: runtimeForm, deadline: candidate }),
            );
          }
        }
        let valid = false;
        for (const message of messages) {
          if (await recoversTo(message, body.signature, record.runtime)) {
            valid = true;
            break;
          }
        }
        if (!valid) {
          throw new AppError(
            "join_signature_invalid",
            "Join signature does not recover to the invited runtime.",
          );
        }
      }

      // A profile the operator supplied in the invite form is authoritative. Only
      // when the operator left it blank (the API defaulted it) may the runtime
      // bring its own display profile at join.
      const operatorPickedProfile =
        hashCanonicalJson(record.profile) !== hashCanonicalJson(defaultProfile(record.runtime));
      const profile = operatorPickedProfile ? record.profile : body.profile ?? record.profile;
      const metadataHash = hashCanonicalJson(profile);

      const nonce = await chain.consentNonce(record.operator);
      const digest = await chain.runtimeDigest({
        operator: record.operator,
        runtime: record.runtime,
        agentId: "0",
        vault: record.vault,
        metadataURIHash: hashText(record.metadataURI),
        nonce,
        deadline: record.deadline,
      });
      if (!digest) {
        throw new AppError("unavailable", "The registry did not return a runtime digest.");
      }
      const updated = await store.updateOnboarding(record.id, {
        status: "JOINED",
        digest,
        profile,
        metadataHash,
        updatedAt: now(),
      });
      await store.putAudit("onboarding", "join", record.id, {
        id: record.id,
        runtime: record.runtime,
        digest,
      });
      const response = {
        id: record.id,
        status: "JOINED" as const,
        digest,
        vault: record.vault,
        metadataURI: record.metadataURI,
        profile,
        metadataHash,
        policyHash: record.policyHash,
        deadline: record.deadline,
      };
      events.publish("onboarding.status", { inviteId: record.id, status: updated.status });
      finish("onboarding.join", idem, 200, response);
      reply.code(200);
      return response;
    } catch (error) {
      abandon("onboarding.join", idem);
      throw error;
    }
  });

  /* ---------------------------------------------------------------- */
  /* POST /agents/onboard/:id/registration-tx                         */
  /* ---------------------------------------------------------------- */
  mountPost(app, ONBOARDING_BASES, "/:id/registration-tx", async (request, reply) => {
    const params = request.params as { id: string };
    const body = parseWith(RegistrationTxBody, request.body);
    const idem = begin(request, reply, "onboarding.registration-tx", params.id, body);
    if (idem.replay !== null) return idem.replay;
    try {
      const record = await requireRecord(params.id);
      if (record.status !== "CONSENTED") {
        throw new AppError(
          "invalid_state_transition",
          `registration-tx requires CONSENTED, current status is ${record.status}.`,
        );
      }
      if (!sameAddress(record.vault, body.vault)) {
        throw new AppError("registration_mismatch", "Vault does not match the invite.");
      }
      requireChain(chain.available);
      const onchain = await chain.getAgent(body.agentId);
      if (!onchain || !sameAddress(String(onchain.runtime), record.runtime)) {
        throw new AppError("registration_mismatch", "Registration runtime does not match the invite.");
      }
      // Persist the hash as soon as registerAgent confirms. If pinning hashes is
      // skipped, the console can still retry instead of losing the transaction.
      await store.updateOnboarding(record.id, {
        agentId: body.agentId,
        vault: body.vault,
        txHash: body.txHash,
        updatedAt: now(),
      });
      const response = {
        id: record.id,
        status: record.status,
        agentId: body.agentId,
        vault: body.vault,
        txHash: body.txHash,
      };
      finish("onboarding.registration-tx", idem, 200, response);
      reply.code(200);
      return response;
    } catch (error) {
      abandon("onboarding.registration-tx", idem);
      throw error;
    }
  });

  /* ---------------------------------------------------------------- */
  /* POST /agents/onboard/:id/recover-registration                    */
  /* ---------------------------------------------------------------- */
  mountPost(app, ONBOARDING_BASES, "/:id/recover-registration", async (request, reply) => {
    const params = request.params as { id: string };
    const record = await requireRecord(params.id);
    if (record.status === "REGISTERED" && record.txHash) {
      return {
        id: record.id,
        status: record.status,
        agentId: record.agentId,
        vault: record.vault,
        txHash: record.txHash,
      };
    }
    if (record.status !== "CONSENTED") {
      throw new AppError(
        "invalid_state_transition",
        `recover-registration requires CONSENTED, current status is ${record.status}.`,
      );
    }
    requireChain(chain.available);
    if (!dataStore) {
      throw new AppError("not_configured", "Registration recovery needs the indexed chain events.");
    }
    // The runtime may have registered itself, or a previous approval may have
    // sent the transaction and lost the hash. The agent is the source of truth.
    const agentId = await chain.agentIdOfWallet(record.runtime);
    if (!agentId || agentId === "0") {
      throw new AppError(
        "agent_not_found",
        "The registry has no agent for this runtime yet. Register with a wallet instead of recovering.",
        { runtime: record.runtime },
      );
    }
    const txHash = await dataStore.findAgentRegistrationTx(config.chainId, agentId);
    if (!txHash) {
      throw new AppError(
        "unavailable",
        "The agent is registered on chain but its registration event is not indexed yet. Retry in a moment.",
        { agentId },
      );
    }
    const onchain = await chain.getAgent(agentId);
    if (
      !onchain ||
      !sameAddress(String(onchain.operator), record.operator) ||
      !sameAddress(String(onchain.runtime), record.runtime) ||
      !sameAddress(String(onchain.vault), record.vault) ||
      String(onchain.metadataURI) !== record.metadataURI
    ) {
      throw new AppError(
        "registration_mismatch",
        "The registered agent does not match this invite.",
        { agentId },
      );
    }
    const receipt = await chain.transactionReceipt(txHash as `0x${string}`);
    if (!receipt || receipt.status !== "success") {
      throw new AppError(
        "registration_tx_failed",
        "The indexed registration transaction is missing or reverted.",
        { txHash },
      );
    }
    await store.updateOnboarding(record.id, {
      agentId,
      vault: record.vault,
      txHash: txHash as `0x${string}`,
      updatedAt: now(),
    });
    reply.code(200);
    return { id: record.id, status: record.status, agentId, vault: record.vault, txHash };
  }, RATE(60));

  /* ---------------------------------------------------------------- */
  /* POST /agents/onboard/:id/consent                                 */
  /* ---------------------------------------------------------------- */
  mountPost(app, ONBOARDING_BASES, "/:id/consent", async (request, reply) => {
    const params = request.params as { id: string };
    const body = parseWith(ConsentBody, request.body);
    const idem = begin(request, reply, "onboarding.consent", params.id, body);
    if (idem.replay !== null) return idem.replay;

    try {
      requireChain(chain.available);
      const record = await requireRecord(params.id);
      assertStatus(record, ["JOINED"], "consent_already_consumed");
      if (!record.digest) {
        throw new AppError("invalid_state_transition", "Join has not produced a digest yet.");
      }

      const valid = await recoversTo({ raw: record.digest }, body.signature, record.runtime);
      if (!valid) {
        throw new AppError(
          "consent_signature_invalid",
          "Consent signature does not recover to the invited runtime.",
        );
      }

      // The stored digest must still match the registry, otherwise the signature
      // would revert inside `registerAgent`.
      const nonce = await chain.consentNonce(record.operator);
      const onchainDigest = await chain.runtimeDigest({
        operator: record.operator,
        runtime: record.runtime,
        agentId: "0",
        vault: record.vault,
        metadataURIHash: hashText(record.metadataURI),
        nonce,
        deadline: record.deadline,
      });
      if (!onchainDigest || onchainDigest.toLowerCase() !== record.digest.toLowerCase()) {
        throw new AppError(
          "metadata_hash_mismatch",
          "The stored digest no longer matches the registry runtimeDigest.",
        );
      }

      const updated = await store.updateOnboarding(record.id, {
        status: "CONSENTED",
        consent: body.signature,
        updatedAt: now(),
      });
      await store.putAudit("onboarding", "consent", record.id, {
        id: record.id,
        digest: record.digest,
        signature: body.signature,
      });
      const response = {
        id: record.id,
        status: "CONSENTED" as const,
        consent: body.signature,
        deadline: record.deadline,
        registration: {
          chainId: record.chainId,
          registry: record.registry,
          operator: record.operator,
          runtime: record.runtime,
          metadataURI: record.metadataURI,
          deadline: record.deadline,
        },
      };
      events.publish("onboarding.status", { inviteId: record.id, status: updated.status });
      finish("onboarding.consent", idem, 200, response);
      reply.code(200);
      return response;
    } catch (error) {
      abandon("onboarding.consent", idem);
      throw error;
    }
  });

  /* ---------------------------------------------------------------- */
  /* POST /agents/onboard/:id/confirm                                 */
  /* ---------------------------------------------------------------- */
  mountPost(app, ONBOARDING_BASES, "/:id/confirm", async (request, reply) => {
    const params = request.params as { id: string };
    const body = parseWith(ConfirmBody, request.body);
    const idem = begin(request, reply, "onboarding.confirm", params.id, body);
    if (idem.replay !== null) return idem.replay;

    try {
      const record = await requireRecord(params.id);
      if (record.status === "REGISTERED") {
        const identical =
          record.agentId === body.agentId &&
          sameAddress(record.vault, body.vault) &&
          record.txHash?.toLowerCase() === body.txHash.toLowerCase();
        if (!identical) {
          throw new AppError(
            "invalid_state_transition",
            "This invite is already registered with different registration fields.",
          );
        }
        const response = {
          id: record.id,
          status: "REGISTERED" as const,
          agentId: record.agentId,
          vault: record.vault,
          txHash: record.txHash,
          hashTxHash: record.hashTxHash,
          registeredAt: record.registeredAt,
        };
        finish("onboarding.confirm", idem, 200, response);
        reply.code(200);
        return response;
      }
      if (record.status !== "CONSENTED") {
        throw new AppError(
          "invalid_state_transition",
          `Confirm requires CONSENTED, current status is ${record.status}.`,
        );
      }
      requireChain(chain.available);

      const receipt = await chain.transactionReceipt(body.txHash);
      if (!receipt) {
        throw new AppError("unavailable", "Registration transaction receipt is not available yet.");
      }
      if (receipt.status !== "success") {
        throw new AppError("registration_tx_failed", "The registration transaction reverted.");
      }

      const onchain = await chain.getAgent(body.agentId);
      if (!onchain) {
        throw new AppError("registration_mismatch", "The agent is not present in the registry.");
      }
      if (!sameAddress(String(onchain.operator), record.operator)) {
        throw new AppError("registration_mismatch", "On-chain operator does not match the invite.");
      }
      if (!sameAddress(String(onchain.runtime), record.runtime)) {
        throw new AppError("registration_mismatch", "On-chain runtime does not match the invite.");
      }
      if (String(onchain.metadataURI) !== record.metadataURI) {
        throw new AppError(
          "registration_mismatch",
          "On-chain metadataURI does not match the invite.",
        );
      }
      if (
        !sameAddress(String(onchain.vault), record.vault) ||
        !sameAddress(body.vault, record.vault)
      ) {
        throw new AppError("registration_mismatch", "Vault does not match the invite.");
      }

      const hasMetadataRegistry = Boolean(config.contracts.MetadataRegistry);
      if (hasMetadataRegistry) {
        if (!body.hashTxHash) {
          throw new AppError(
            "metadata_hash_mismatch",
            "hashTxHash is required when MetadataRegistry is deployed.",
          );
        }
        // The transaction hash is operator supplied, so it proves nothing on its
        // own. Require the receipt to contain the HashesSet event for this agent.
        const pinned = await chain.metadataHashesFromTx(body.hashTxHash as `0x${string}`, body.agentId);
        if (!pinned) {
          throw new AppError(
            "metadata_hash_mismatch",
            "The provided transaction did not pin metadata hashes for this agent.",
          );
        }
        if (
          pinned.metadataHash.toLowerCase() !== record.metadataHash.toLowerCase() ||
          pinned.policyHash.toLowerCase() !== record.policyHash.toLowerCase()
        ) {
          throw new AppError(
            "metadata_hash_mismatch",
            "The transaction pinned different metadata hashes than the invite.",
          );
        }
        const hashes = await chain.metadataHashes(body.agentId);
        if (!hashes) {
          throw new AppError(
            "metadata_hash_mismatch",
            "Metadata hashes are not pinned for this agent.",
          );
        }
        if (
          hashes.metadataHash.toLowerCase() !== record.metadataHash.toLowerCase() ||
          hashes.policyHash.toLowerCase() !== record.policyHash.toLowerCase()
        ) {
          throw new AppError(
            "metadata_hash_mismatch",
            "Pinned metadata hashes do not match the invite.",
          );
        }
      }

      const registeredAt = now();
      const updated = await store.updateOnboarding(record.id, {
        status: "REGISTERED",
        agentId: body.agentId,
        vault: body.vault,
        txHash: body.txHash,
        hashTxHash: hasMetadataRegistry ? (body.hashTxHash ?? null) : null,
        registeredAt,
        updatedAt: registeredAt,
      });

      // The registry returns the status enum as a uint8, so map the index.
      const onchainStatus =
        typeof onchain.status === "number"
          ? agentStatus(onchain.status)
          : String(onchain.status ?? "").toUpperCase();
      const status =
        onchainStatus === "ACTIVE" || onchainStatus === "PAUSED" || onchainStatus === "RETIRED"
          ? (onchainStatus as AgentRecord["status"])
          : "PENDING";
      const agent: AgentRecord = {
        agentId: body.agentId,
        chainId: record.chainId,
        operator: record.operator,
        runtime: record.runtime,
        vault: record.vault,
        status,
        name: record.profile.name,
        description: record.profile.description ?? "",
        metadataURI: record.metadataURI,
        metadataHash: record.metadataHash,
        policyHash: record.policyHash,
        registeredAt,
        onboardingId: record.id,
        consentDeadline: record.deadline,
        registrationTxHash: body.txHash,
        lastDecision: null,
        accounting: null,
      };
      await store.upsertAgent(agent);
      await store.putAudit("onboarding", "registered", record.id, {
        id: record.id,
        agentId: body.agentId,
        txHash: body.txHash,
        hashTxHash: body.hashTxHash ?? null,
      });

      const response = {
        id: record.id,
        status: "REGISTERED" as const,
        agentId: body.agentId,
        vault: record.vault,
        txHash: body.txHash,
        ...(body.hashTxHash ? { hashTxHash: body.hashTxHash } : {}),
        registeredAt,
      };
      events.publish("agent.registered", {
        agentId: body.agentId,
        operator: record.operator,
        runtime: record.runtime,
        vault: record.vault,
        txHash: body.txHash,
      });
      events.publish("onboarding.status", {
        inviteId: record.id,
        status: updated.status,
        agentId: body.agentId,
      });
      finish("onboarding.confirm", idem, 200, response);
      reply.code(200);
      return response;
    } catch (error) {
      abandon("onboarding.confirm", idem);
      throw error;
    }
  });

  /* ---------------------------------------------------------------- */
  /* POST /agents/onboard/:id/cancel                                  */
  /* ---------------------------------------------------------------- */
  mountPost(app, ONBOARDING_BASES, "/:id/cancel", async (request, reply) => {
    const params = request.params as { id: string };
    const body = parseWith(CancelBody, request.body);
    const idem = begin(request, reply, "onboarding.cancel", params.id, body);
    if (idem.replay !== null) return idem.replay;

    try {
      const record = await requireRecord(params.id);
      if (!sameAddress(record.operator, body.operator)) {
        throw new AppError("forbidden", "Only the invited operator can cancel this invite.");
      }
      assertSignatureDeadline(now(), body.deadline);

      if (record.status === "CANCELLED") {
        const response = {
          id: record.id,
          status: "CANCELLED" as const,
          cancelledAt: record.cancelledAt ?? now(),
        };
        finish("onboarding.cancel", idem, 200, response);
        reply.code(200);
        return response;
      }
      if (record.status === "REGISTERED") {
        throw new AppError("invalid_state_transition", "A registered agent cannot be cancelled.");
      }

      const message = cancelMessage({
        chainId: record.chainId,
        id: record.id,
        operator: body.operator,
        deadline: body.deadline,
      });
      const valid = await recoversTo(message, body.signature, body.operator);
      if (!valid) {
        throw new AppError(
          "invite_signature_invalid",
          "Cancel signature does not recover to the operator.",
        );
      }

      const cancelledAt = now();
      const updated = await store.updateOnboarding(record.id, {
        status: "CANCELLED",
        cancelledAt,
        updatedAt: cancelledAt,
      });
      await store.putAudit("onboarding", "cancel", record.id, {
        id: record.id,
        operator: body.operator,
      });
      const response = { id: record.id, status: "CANCELLED" as const, cancelledAt };
      events.publish("onboarding.status", { inviteId: record.id, status: updated.status });
      finish("onboarding.cancel", idem, 200, response);
      reply.code(200);
      return response;
    } catch (error) {
      abandon("onboarding.cancel", idem);
      throw error;
    }
  });

  /* ---------------------------------------------------------------- */
  /* GET /agents                                                      */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/agents", async (request, reply) => {
    const query = parseWith(AgentListQuery, request.query);
    const live = query.source !== "db";
    const summaries = await agentSummaries(ctx, {
      status: query.status,
      operator: query.operator,
      live,
    });
    const ordered = newestFirst(
      summaries,
      (agent) => agent.registeredAt ?? 0,
      (agent) => agent.agentId,
    );
    const page = paginate(ordered, {
      cursor: query.cursor,
      scope: "agents",
      limit: query.limit,
      id: (agent) => agent.agentId,
    });
    const block = !live ? "0" : chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    reply.header("cache-control", "public, max-age=5");
    return {
      items: page.items,
      agents: page.items,
      nextCursor: page.nextCursor,
      asOfBlock: block,
      stale: false,
    };
  });

  /* ---------------------------------------------------------------- */
  /* GET /vaults/summary                                              */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/vaults/summary", async (_request, reply) => {
    requireProductStore(ctx);
    const agents = await store.listAgents();
    // A vault can back more than one registered agent; count its free cash once.
    // The synced row's accounting is the fallback when the live read fails.
    const vaults = new Map<string, AgentRecord["accounting"]>();
    for (const agent of agents) {
      if (agent.status === "RETIRED") continue;
      const vault = agent.vault.toLowerCase();
      if (!vaults.get(vault)) vaults.set(vault, agent.accounting ?? null);
    }
    let available = 0n;
    let reserved = 0n;
    let disbursed = 0n;
    let stale = false;
    for (const [vault, stored] of vaults) {
      const live = chain.available
        ? await chain.vaultAccounting(vault as `0x${string}`).catch(() => null)
        : null;
      if (live) {
        available += BigInt(live.available);
        reserved += BigInt(live.reserved);
        disbursed += BigInt(live.disbursed);
        continue;
      }
      stale = true;
      if (!stored) continue;
      available += BigInt(stored.availableLiquidity);
      reserved += BigInt(stored.totalReserved);
      disbursed += BigInt(stored.totalDisbursed);
    }
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    reply.header("cache-control", "public, max-age=5");
    return {
      vaults: vaults.size,
      availableLiquidity: available.toString(),
      totalReserved: reserved.toString(),
      totalDisbursed: disbursed.toString(),
      asOfBlock: block,
      stale,
    };
  });

  /* ---------------------------------------------------------------- */
  /* GET /agents/:id                                                  */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/agents/:id", async (request, reply) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    requireProductStore(ctx);
    const record = await store.getAgent(params.id);
    if (!record) {
      throw new AppError("agent_not_found", `Agent ${params.id} was not found.`, {
        agentId: params.id,
      });
    }
    const summary = await agentSummaryOf(ctx, record);
    const onboarding = (await store.listOnboarding()).find(
      (item) => item.agentId === params.id && item.status === "REGISTERED",
    );
    reply.header("cache-control", "public, max-age=5");
    const detail = {
      ...summary,
      onboardingId: onboarding?.id ?? null,
      consentDeadline: onboarding?.deadline ?? null,
      registrationTxHash: onboarding?.txHash ?? null,
    };
    return { ...detail, agent: detail };
  });

  /* ---------------------------------------------------------------- */
  /* GET /agents/:id/offers (agent offer list used by the web app)    */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/agents/:id/offers", async (request, reply) => {
    const params = request.params as { id: string };
    const query = parseWith(AgentOffersQuery, request.query);
    requireProductStore(ctx);
    const records = await store.listOffers();
    const offers = records.filter(
      (offer) =>
        offer.agentId === params.id && (!query.status || offer.status === query.status),
    );
    reply.header("cache-control", "public, max-age=5");
    return { offers, items: offers, nextCursor: null, asOfBlock: "0", stale: false };
  });
}

function assertDeadline(now: number, deadline: number): void {
  if (deadline < now + DEADLINE_MIN || deadline > now + DEADLINE_MAX) {
    throw new AppError(
      "invite_deadline_invalid",
      `deadline must be between now + ${DEADLINE_MIN} and now + ${DEADLINE_MAX} seconds.`,
      { minDeadline: now + DEADLINE_MIN, maxDeadline: now + DEADLINE_MAX },
    );
  }
}

function assertSignatureDeadline(now: number, deadline: number): void {
  if (deadline < now - 60 || deadline > now + DEADLINE_MAX) {
    throw new AppError("invalid_request", "Signature deadline is outside the allowed window.", {
      maxDeadline: now + DEADLINE_MAX,
    });
  }
}

function assertStatus(
  record: OnboardingRecord,
  allowed: OnboardingRecord["status"][],
  consumed: string,
) {
  if (record.status === "EXPIRED") {
    throw new AppError(
      "onboarding_expired",
      `Onboarding invite ${record.id} expired at ${record.deadline}.`,
      { id: record.id, expiresAt: record.deadline },
    );
  }
  if (record.status === "CANCELLED") {
    throw new AppError("onboarding_cancelled", `Onboarding invite ${record.id} was cancelled.`, {
      id: record.id,
    });
  }
  if (allowed.includes(record.status)) return;
  if (
    record.status === "JOINED" ||
    record.status === "CONSENTED" ||
    record.status === "REGISTERED"
  ) {
    throw new AppError(consumed as never, `This step is single-use and already consumed (${record.status}).`);
  }
  throw new AppError(
    "invalid_state_transition",
    `Expected ${allowed.join(" or ")}, current status is ${record.status}.`,
  );
}

function requireChain(available: boolean): void {
  if (!available) {
    throw new AppError("unavailable", "Chain RPC is required for this onboarding step.");
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}