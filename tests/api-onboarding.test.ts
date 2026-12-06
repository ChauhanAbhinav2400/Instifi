import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { MemoryStore } from "../apps/api/src/store.ts";
import { buildApi } from "../apps/api/src/server.ts";
import { expireIfNeeded } from "../apps/api/src/service.ts";
import { hashCanonicalJson } from "../apps/api/src/hashing.ts";
import { inviteMessage, joinMessage } from "../apps/api/src/signatures.ts";
import { ADDR, CLOCK, OPERATOR_KEY, RUNTIME_KEY, FakeChain, testConfig } from "./api-support.ts";

const operator = privateKeyToAccount(OPERATOR_KEY);
const runtime = privateKeyToAccount(RUNTIME_KEY);
const VAULT = ADDR(0xc1);

async function makeApi() {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = new MemoryStore();
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  return { api, store, chain, clock };
}

const profile = {
  name: "Northwind Credit",
  description: "Fixed-rate testnet lender",
  services: [],
  x402Support: false,
};
const policy = {
  schemaVersion: "instifi.lender.policy.v1",
  objective: "preservation",
  rules: {
    minAprBps: 500,
    maxAprBps: 2000,
    maxPrincipal: "450000000",
    minMonths: 1,
    maxMonths: 12,
    maxLtvBps: 5000,
    maxUtilizationBps: 8000,
    maxRevisions: 3,
    repriceCooldownSeconds: 300,
    minImprovementBps: 25,
    offerValiditySeconds: 900,
    oracleMaxAgeSeconds: 300,
    validUntil: null,
  },
};

function prepareBody(deadline: number) {
  return {
    operator: operator.address,
    runtime: runtime.address,
    vault: VAULT,
    profile,
    policy,
    deadline,
  };
}

/** A runtime-signed join body: the API requires signature + signatureDeadline. */
async function signedJoin(
  id: string,
  now: number,
  extra: Record<string, unknown> = {},
  signer = runtime,
) {
  const signatureDeadline = now + 300;
  const signature = await signer.signMessage({
    message: joinMessage({ chainId: 31337, id, runtime: runtime.address, deadline: signatureDeadline }),
  });
  return { runtime: runtime.address, signature, signatureDeadline, ...extra };
}

function jsonHeaders(extra: Record<string, string> = {}) {
  return { "content-type": "application/json", ...extra };
}

test("onboarding happy path: prepare -> invite -> join -> consent -> registered", async () => {
  const { api, chain, clock } = await makeApi();
  const deadline = clock.t + 900;

  const prepare = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(deadline),
  });
  assert.equal(prepare.statusCode, 200);
  const prepared = prepare.json();
  assert.equal(prepared.canonicalization, "instifi.canonical-json.v1");
  assert.equal(prepared.chainId, 31337);
  assert.equal(prepared.metadataHash, hashCanonicalJson(profile));
  assert.equal(prepared.policyHash, hashCanonicalJson(policy));
  assert.ok(prepared.message.startsWith("InstiFi API v1\naction: onboarding.invite\n"));

  const inviteSignature = await operator.signMessage({ message: prepared.message });
  const invite = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders({ "idempotency-key": "invite-0001" }),
    payload: { ...prepareBody(deadline), signature: inviteSignature },
  });
  assert.equal(invite.statusCode, 201);
  assert.equal(invite.headers["idempotent-replay"], undefined);
  assert.match(String(invite.headers.location), /^\/api\/agents\/onboard\/[a-f0-9]{32}$/);
  const record = invite.json();
  assert.equal(record.status, "INVITED");
  assert.match(record.id, /^[a-f0-9]{32}$/);
  assert.ok(record.metadataURI.startsWith("http://127.0.0.1:4000/"));
  assert.ok(record.metadataURI.endsWith(`/${record.id}/registration.json`));
  assert.ok(record.expiresAt >= deadline);
  assert.ok(record.expiresAt >= clock.t + 900);

  // Replaying the invite with the same key and body returns the same record.
  const replay = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders({ "idempotency-key": "invite-0001" }),
    payload: { ...prepareBody(deadline), signature: inviteSignature },
  });
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.headers["idempotent-replay"], "true");
  assert.equal(replay.json().id, record.id);

  const signatureDeadline = clock.t + 300;
  const joinSignature = await runtime.signMessage({
    message: joinMessage({
      chainId: 31337,
      id: record.id,
      runtime: runtime.address,
      deadline: signatureDeadline,
    }),
  });
  const join = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/join`,
    headers: jsonHeaders({ "idempotency-key": "join-000001" }),
    payload: {
      runtime: runtime.address,
      signature: joinSignature,
      signatureDeadline,
    },
  });
  assert.equal(join.statusCode, 200);
  const joined = join.json();
  assert.equal(joined.status, "JOINED");
  assert.match(joined.digest, /^0x[0-9a-fA-F]{64}$/);

  // Join is single-use: a different idempotency key is a typed conflict.
  const secondJoin = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/join`,
    headers: jsonHeaders({ "idempotency-key": "join-000002" }),
    payload: await signedJoin(record.id, clock.t),
  });
  assert.equal(secondJoin.statusCode, 409);
  assert.equal(secondJoin.json().error.code, "join_already_consumed");

  const consentSignature = await runtime.signMessage({ message: { raw: joined.digest } });
  const consent = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/consent`,
    headers: jsonHeaders({ "idempotency-key": "consent-0001" }),
    payload: { signature: consentSignature },
  });
  assert.equal(consent.statusCode, 200);
  assert.equal(consent.json().status, "CONSENTED");

  // Registration document before confirm is inactive but reproducible.
  const docBefore = await api.app.inject({
    method: "GET",
    url: `/api/agents/onboard/${record.id}/registration.json`,
  });
  assert.equal(docBefore.statusCode, 200);
  assert.equal(docBefore.json().active, false);
  assert.equal(docBefore.json().instifi.metadataHashInput.name, "Northwind Credit");
  assert.equal(docBefore.headers["cache-control"], "no-store");

  const txHash = `0x${"ab".repeat(32)}` as `0x${string}`;
  chain.registerAgent({
    agentId: "7",
    txHash,
    operator: operator.address,
    runtime: runtime.address,
    vault: VAULT,
    metadataURI: record.metadataURI,
    metadataHash: record.metadataHash,
    policyHash: record.policyHash,
    status: 1,
    now: clock.t,
  });

  const registrationTx = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/registration-tx`,
    headers: jsonHeaders({ "idempotency-key": "registration-tx-0001" }),
    payload: { txHash, agentId: "7", vault: VAULT },
  });
  assert.equal(registrationTx.statusCode, 200);
  assert.equal(registrationTx.json().txHash, txHash);

  const confirm = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/confirm`,
    headers: jsonHeaders({ "idempotency-key": "confirm-001" }),
    payload: { txHash, agentId: "7", vault: VAULT },
  });
  assert.equal(confirm.statusCode, 200);
  assert.equal(confirm.json().status, "REGISTERED");
  assert.equal(confirm.json().agentId, "7");

  const poll = await api.app.inject({ method: "GET", url: `/api/agents/onboard/${record.id}` });
  assert.equal(poll.json().status, "REGISTERED");
  assert.equal(poll.json().agentId, "7");

  const doc = await api.app.inject({
    method: "GET",
    url: `/api/agents/onboard/${record.id}/registration.json`,
  });
  assert.equal(doc.json().active, true);
  assert.equal(doc.headers["cache-control"], "public, max-age=60");
  assert.equal(doc.json().registrations[0].agentId, "7");
  assert.equal(doc.json().instifi.onboardingId, record.id);

  const agent = await api.app.inject({ method: "GET", url: "/api/agents/7" });
  assert.equal(agent.statusCode, 200);
  assert.equal(agent.json().name, "Northwind Credit");
  assert.equal(agent.json().identityConfigured, false);
  assert.equal(agent.json().identity.status, "NOT_CONFIGURED");
  assert.equal(agent.json().registrationTxHash, txHash);
  assert.equal(agent.json().status, "ACTIVE");

  await api.close();
});

test("onboarding negative cases are typed", async () => {
  const { api, chain, clock } = await makeApi();
  const deadline = clock.t + 900;

  const sameAddress = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: { ...prepareBody(deadline), runtime: operator.address },
  });
  assert.equal(sameAddress.statusCode, 422);
  assert.equal(sameAddress.json().error.code, "operator_runtime_same");

  const badDeadline = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(clock.t + 10),
  });
  assert.equal(badDeadline.statusCode, 422);
  assert.equal(badDeadline.json().error.code, "invite_deadline_invalid");

  const prepare = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(deadline),
  });
  const prepared = prepare.json();

  const wrongSigner = await runtime.signMessage({ message: prepared.message });
  const badInvite = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders({ "idempotency-key": "invite-bad01" }),
    payload: { ...prepareBody(deadline), signature: wrongSigner },
  });
  assert.equal(badInvite.statusCode, 401);
  assert.equal(badInvite.json().error.code, "invite_signature_invalid");

  const missingKey = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders(),
    payload: { ...prepareBody(deadline), signature: wrongSigner },
  });
  assert.equal(missingKey.statusCode, 400);
  assert.equal(missingKey.json().error.code, "idempotency_key_required");

  const goodSignature = await operator.signMessage({ message: prepared.message });
  const invite = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders({ "idempotency-key": "invite-good1" }),
    payload: { ...prepareBody(deadline), signature: goodSignature },
  });
  assert.equal(invite.statusCode, 201);
  const record = invite.json();

  const wrongRuntimeJoin = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/join`,
    headers: jsonHeaders({ "idempotency-key": "join-wrong1" }),
    payload: await signedJoin(record.id, clock.t, { runtime: ADDR(0xdead) }),
  });
  assert.equal(wrongRuntimeJoin.statusCode, 403);
  assert.equal(wrongRuntimeJoin.json().error.code, "runtime_mismatch");

  const join = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/join`,
    headers: jsonHeaders({ "idempotency-key": "join-good01" }),
    payload: await signedJoin(record.id, clock.t),
  });
  assert.equal(join.statusCode, 200);
  const digest = join.json().digest;

  const wrongConsent = await operator.signMessage({ message: { raw: digest } });
  const badConsent = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/consent`,
    headers: jsonHeaders({ "idempotency-key": "consent-bad1" }),
    payload: { signature: wrongConsent },
  });
  assert.equal(badConsent.statusCode, 401);
  assert.equal(badConsent.json().error.code, "consent_signature_invalid");

  const consent = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/consent`,
    headers: jsonHeaders({ "idempotency-key": "consent-ok1" }),
    payload: { signature: await runtime.signMessage({ message: { raw: digest } }) },
  });
  assert.equal(consent.statusCode, 200);

  const txHash = `0x${"cd".repeat(32)}` as `0x${string}`;
  chain.registerAgent({
    agentId: "9",
    txHash,
    operator: operator.address,
    runtime: runtime.address,
    vault: VAULT,
    metadataURI: record.metadataURI,
    status: "ACTIVE",
    now: clock.t,
  });

  const mismatch = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/confirm`,
    headers: jsonHeaders({ "idempotency-key": "confirm-bad1" }),
    payload: { txHash, agentId: "9", vault: ADDR(0xbeef) },
  });
  assert.equal(mismatch.statusCode, 409);
  assert.equal(mismatch.json().error.code, "registration_mismatch");

  const unknown = await api.app.inject({
    method: "GET",
    url: `/api/agents/onboard/${"0".repeat(32)}`,
  });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json().error.code, "onboarding_not_found");

  // Expiry is computed lazily from the authoritative consent deadline.
  clock.t = deadline + 1;
  const expired = await api.app.inject({ method: "GET", url: `/api/agents/onboard/${record.id}` });
  assert.equal(expired.json().status, "EXPIRED");
  const lateJoin = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/join`,
    headers: jsonHeaders({ "idempotency-key": "join-late01" }),
    payload: await signedJoin(record.id, clock.t),
  });
  assert.equal(lateJoin.statusCode, 410);
  assert.equal(lateJoin.json().error.code, "onboarding_expired");

  await api.close();
});

test("an already expired invite is not rewritten and republished on every read", async () => {
  let published = 0;
  const record = {
    id: "invite-expired",
    status: "INVITED",
    deadline: 100,
    updatedAt: 100,
  };
  const ctx = {
    now: () => 200,
    events: {
      publish: () => {
        published += 1;
      },
    },
    store: {
      updateOnboarding: async (_id: string, patch: Record<string, unknown>) => ({ ...record, ...patch }),
    },
  } as never;

  const first = await expireIfNeeded(ctx, record as never);
  assert.equal(first.status, "EXPIRED");
  assert.equal(published, 1);

  // The second read found EXPIRED already; republishing made the console
  // invalidate the list that produced the read.
  const second = await expireIfNeeded(ctx, first);
  assert.equal(second.status, "EXPIRED");
  assert.equal(published, 1);
});

test("the operator may leave the profile to the runtime", async () => {
  const { api, clock } = await makeApi();
  const deadline = clock.t + 900;
  const body = prepareBody(deadline);
  delete (body as Record<string, unknown>).profile;

  const prepare = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: body,
  });
  assert.equal(prepare.statusCode, 200);
  const prepared = prepare.json();
  assert.match(prepared.profile.name, /^Agent 0x/);

  const signature = await operator.signMessage({ message: prepared.message });
  const invite = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders({ "idempotency-key": "invite-default-profile" }),
    payload: { ...body, signature },
  });
  assert.equal(invite.statusCode, 201);
  const record = invite.json();

  const chosen = { name: "Runtime Chosen", description: "Picked by the runtime.", services: [] };
  const joined = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/join`,
    headers: jsonHeaders({ "idempotency-key": "join-default-profile" }),
    payload: await signedJoin(record.id, clock.t, { profile: chosen }),
  });
  assert.equal(joined.statusCode, 200);
  assert.equal(joined.json().metadataHash, hashCanonicalJson(chosen));

  const polled = await api.app.inject({ method: "GET", url: `/api/agents/onboard/${record.id}` });
  assert.equal(polled.json().profile.name, "Runtime Chosen");
  await api.close();
});

test("an operator supplied profile is not replaced at join", async () => {
  const { api, clock } = await makeApi();
  const deadline = clock.t + 900;
  const body = prepareBody(deadline);

  const prepare = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: body,
  });
  assert.equal(prepare.statusCode, 200);
  const prepared = prepare.json();

  const signature = await operator.signMessage({ message: prepared.message });
  const invite = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders({ "idempotency-key": "invite-operator-profile" }),
    payload: { ...body, signature },
  });
  assert.equal(invite.statusCode, 201);
  const record = invite.json();

  const joined = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/join`,
    headers: jsonHeaders({ "idempotency-key": "join-operator-profile" }),
    payload: await signedJoin(record.id, clock.t, {
      profile: { name: "Runtime Renamed", description: "Should not win.", services: [] },
    }),
  });
  assert.equal(joined.statusCode, 200);
  assert.equal(joined.json().metadataHash, hashCanonicalJson(profile));

  const polled = await api.app.inject({ method: "GET", url: `/api/agents/onboard/${record.id}` });
  assert.equal(polled.json().profile.name, profile.name);
  await api.close();
});

test("join requires a runtime signature over the body's signatureDeadline", async () => {
  const { api, clock } = await makeApi();
  const deadline = clock.t + 900;
  const prepare = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(deadline),
  });
  const signature = await operator.signMessage({ message: prepare.json().message });
  const invite = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders({ "idempotency-key": "invite-join-sig" }),
    payload: { ...prepareBody(deadline), signature },
  });
  const record = invite.json();
  const url = `/api/agents/onboard/${record.id}/join`;

  // Unsigned: anyone who knows the invite id could otherwise pick the profile.
  const unsigned = await api.app.inject({
    method: "POST",
    url,
    headers: jsonHeaders({ "idempotency-key": "join-unsigned" }),
    payload: { runtime: runtime.address, profile: { name: "Hijack", description: "x", services: [] } },
  });
  assert.equal(unsigned.statusCode, 400);

  // A signature over the invite's own deadline is no longer accepted: only the
  // short-lived signatureDeadline in the body is bound.
  const inviteDeadlineSig = await runtime.signMessage({
    message: joinMessage({ chainId: 31337, id: record.id, runtime: runtime.address, deadline: record.deadline }),
  });
  const replayable = await api.app.inject({
    method: "POST",
    url,
    headers: jsonHeaders({ "idempotency-key": "join-invite-deadline" }),
    payload: { runtime: runtime.address, signature: inviteDeadlineSig, signatureDeadline: clock.t + 300 },
  });
  assert.equal(replayable.statusCode, 401);
  assert.equal(replayable.json().error.code, "join_signature_invalid");

  // Signed by another key.
  const other = privateKeyToAccount(`0x${"5a".repeat(32)}`);
  const forged = await api.app.inject({
    method: "POST",
    url,
    headers: jsonHeaders({ "idempotency-key": "join-forged" }),
    payload: await signedJoin(record.id, clock.t, {}, other),
  });
  assert.equal(forged.json().error.code, "join_signature_invalid");

  const ok = await api.app.inject({
    method: "POST",
    url,
    headers: jsonHeaders({ "idempotency-key": "join-signed-ok" }),
    payload: await signedJoin(record.id, clock.t),
  });
  assert.equal(ok.statusCode, 200);
  await api.close();
});

test("a registered-on-chain invite past its consent deadline can still be confirmed", async () => {
  const { api, chain, clock } = await makeApi();
  const deadline = clock.t + 900;
  const prepare = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(deadline),
  });
  const inviteSig = await operator.signMessage({ message: prepare.json().message });
  const record = (
    await api.app.inject({
      method: "POST",
      url: "/api/agents/onboard/invite",
      headers: jsonHeaders({ "idempotency-key": "invite-late-confirm" }),
      payload: { ...prepareBody(deadline), signature: inviteSig },
    })
  ).json();
  const joined = (
    await api.app.inject({
      method: "POST",
      url: `/api/agents/onboard/${record.id}/join`,
      headers: jsonHeaders({ "idempotency-key": "join-late-confirm" }),
      payload: await signedJoin(record.id, clock.t),
    })
  ).json();
  const consent = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/consent`,
    headers: jsonHeaders({ "idempotency-key": "consent-late-confirm" }),
    payload: { signature: await runtime.signMessage({ message: { raw: joined.digest } }) },
  });
  assert.equal(consent.json().status, "CONSENTED");

  const txHash = `0x${"cd".repeat(32)}` as `0x${string}`;
  chain.registerAgent({
    agentId: "7",
    txHash,
    operator: operator.address,
    runtime: runtime.address,
    vault: VAULT,
    metadataURI: record.metadataURI,
    metadataHash: record.metadataHash,
    policyHash: record.policyHash,
    status: 1,
    now: clock.t,
  });
  const registrationTx = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/registration-tx`,
    headers: jsonHeaders({ "idempotency-key": "registration-tx-late" }),
    payload: { txHash, agentId: "7", vault: VAULT },
  });
  assert.equal(registrationTx.statusCode, 200);

  // The operator only gets to confirm after the consent deadline passed.
  clock.t = deadline + 60;
  const polled = await api.app.inject({ method: "GET", url: `/api/agents/onboard/${record.id}` });
  assert.equal(polled.json().status, "CONSENTED");

  const confirm = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${record.id}/confirm`,
    headers: jsonHeaders({ "idempotency-key": "confirm-late-01" }),
    payload: { txHash, agentId: "7", vault: VAULT },
  });
  assert.equal(confirm.statusCode, 200);
  assert.equal(confirm.json().status, "REGISTERED");
  await api.close();
});

test("a CONSENTED invite without a registration tx still expires", async () => {
  const record = { id: "invite-consented", status: "CONSENTED", deadline: 100, updatedAt: 100, txHash: null };
  const ctx = {
    now: () => 200,
    events: { publish: () => undefined },
    store: {
      updateOnboarding: async (_id: string, patch: Record<string, unknown>) => ({ ...record, ...patch }),
    },
  } as never;
  assert.equal((await expireIfNeeded(ctx, record as never)).status, "EXPIRED");
});
