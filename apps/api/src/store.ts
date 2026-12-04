import { AppError } from "./errors.ts";
import type {
  AgentRecord,
  AuditEntry,
  DecisionRecord,
  FaucetClaim,
  LoanRecord,
  OfferRecord,
  OnboardingRecord,
  RequestRecord,
  StoreHealth,
} from "./types.ts";

/**
 * Store port. Routes depend only on this interface, so a PostgreSQL adapter can
 * be added later without touching route code.
 */
export interface ApiStore {
  readonly kind: "memory" | "postgres";
  readonly durable: boolean;

  health(): Promise<StoreHealth>;
  close(): Promise<void>;

  insertOnboarding(record: OnboardingRecord): Promise<void>;
  getOnboarding(id: string): Promise<OnboardingRecord | null>;
  updateOnboarding(id: string, patch: Partial<OnboardingRecord>): Promise<OnboardingRecord>;
  listOnboarding(): Promise<OnboardingRecord[]>;

  upsertAgent(record: AgentRecord): Promise<void>;
  getAgent(agentId: string): Promise<AgentRecord | null>;
  listAgents(): Promise<AgentRecord[]>;

  upsertRequest(record: RequestRecord): Promise<void>;
  getRequest(requestId: string): Promise<RequestRecord | null>;
  listRequests(): Promise<RequestRecord[]>;

  upsertOffer(record: OfferRecord): Promise<void>;
  getOffer(offerId: string): Promise<OfferRecord | null>;
  listOffers(): Promise<OfferRecord[]>;

  upsertLoan(record: LoanRecord): Promise<void>;
  getLoan(loanId: string): Promise<LoanRecord | null>;
  listLoans(): Promise<LoanRecord[]>;

  insertDecision(record: DecisionRecord): Promise<void>;
  findDecisionByHash(hash: string): Promise<DecisionRecord | null>;
  getDecision(decisionId: string): Promise<DecisionRecord | null>;
  listDecisions(): Promise<DecisionRecord[]>;

  insertFaucetClaim(claim: FaucetClaim): Promise<void>;
  getFaucetClaim(address: string): Promise<FaucetClaim | null>;

  putAudit(namespace: string, kind: string, id: string, payload: Record<string, unknown>): Promise<void>;
  listAudit(namespace: string, kind: string): Promise<AuditEntry[]>;
}

const key = (chainId: number, id: string) => `${chainId}:${id}`;

export class MemoryStore implements ApiStore {
  readonly kind = "memory" as const;
  readonly durable = false;

  private onboarding = new Map<string, OnboardingRecord>();
  private agents = new Map<string, AgentRecord>();
  private requests = new Map<string, RequestRecord>();
  private offers = new Map<string, OfferRecord>();
  private loans = new Map<string, LoanRecord>();
  private decisions = new Map<string, DecisionRecord>();
  private faucet = new Map<string, FaucetClaim>();
  private audit = new Map<string, AuditEntry>();

  async health(): Promise<StoreHealth> {
    return { status: "ok", latencyMs: 0, error: null };
  }

  async close(): Promise<void> {
    /* nothing to release */
  }

  async insertOnboarding(record: OnboardingRecord): Promise<void> {
    if (this.onboarding.has(record.id)) {
      throw new AppError("conflict", `Onboarding record ${record.id} already exists.`);
    }
    this.onboarding.set(record.id, { ...record });
  }

  async getOnboarding(id: string): Promise<OnboardingRecord | null> {
    const record = this.onboarding.get(id);
    return record ? { ...record } : null;
  }

  async updateOnboarding(id: string, patch: Partial<OnboardingRecord>): Promise<OnboardingRecord> {
    const current = this.onboarding.get(id);
    if (!current) throw new AppError("onboarding_not_found", `Onboarding record ${id} was not found.`);
    const next = { ...current, ...patch };
    this.onboarding.set(id, next);
    return { ...next };
  }

  async listOnboarding(): Promise<OnboardingRecord[]> {
    return [...this.onboarding.values()].map((record) => ({ ...record }));
  }

  async upsertAgent(record: AgentRecord): Promise<void> {
    this.agents.set(key(record.chainId, record.agentId), { ...record });
  }

  async getAgent(agentId: string): Promise<AgentRecord | null> {
    for (const record of this.agents.values()) {
      if (record.agentId === agentId) return { ...record };
    }
    return null;
  }

  async listAgents(): Promise<AgentRecord[]> {
    return [...this.agents.values()].map((record) => ({ ...record }));
  }

  async upsertRequest(record: RequestRecord): Promise<void> {
    this.requests.set(key(record.chainId, record.requestId), { ...record });
  }

  async getRequest(requestId: string): Promise<RequestRecord | null> {
    for (const record of this.requests.values()) {
      if (record.requestId === requestId) return { ...record };
    }
    return null;
  }

  async listRequests(): Promise<RequestRecord[]> {
    return [...this.requests.values()].map((record) => ({ ...record }));
  }

  async upsertOffer(record: OfferRecord): Promise<void> {
    this.offers.set(`${record.requestId}:${record.offerId}`, { ...record });
  }

  async getOffer(offerId: string): Promise<OfferRecord | null> {
    for (const record of this.offers.values()) {
      if (record.offerId === offerId) return { ...record };
    }
    return null;
  }

  async listOffers(): Promise<OfferRecord[]> {
    return [...this.offers.values()].map((record) => ({ ...record }));
  }

  async upsertLoan(record: LoanRecord): Promise<void> {
    this.loans.set(key(record.chainId, record.loanId), { ...record });
  }

  async getLoan(loanId: string): Promise<LoanRecord | null> {
    for (const record of this.loans.values()) {
      if (record.loanId === loanId) return { ...record };
    }
    return null;
  }

  async listLoans(): Promise<LoanRecord[]> {
    return [...this.loans.values()].map((record) => ({ ...record }));
  }

  async insertDecision(record: DecisionRecord): Promise<void> {
    this.decisions.set(record.decisionId, { ...record });
  }

  async findDecisionByHash(hash: string): Promise<DecisionRecord | null> {
    for (const record of this.decisions.values()) {
      if (record.decisionHash.toLowerCase() === hash.toLowerCase()) return { ...record };
    }
    return null;
  }

  async getDecision(decisionId: string): Promise<DecisionRecord | null> {
    const record = this.decisions.get(decisionId);
    return record ? { ...record } : null;
  }

  async listDecisions(): Promise<DecisionRecord[]> {
    return [...this.decisions.values()].map((record) => ({ ...record }));
  }

  async insertFaucetClaim(claim: FaucetClaim): Promise<void> {
    this.faucet.set(claim.address.toLowerCase(), { ...claim });
  }

  async getFaucetClaim(address: string): Promise<FaucetClaim | null> {
    const claim = this.faucet.get(address.toLowerCase());
    return claim ? { ...claim } : null;
  }

  async putAudit(
    namespace: string,
    kind: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const auditKey = `${namespace}:${kind}:${id}`;
    const now = Math.floor(Date.now() / 1000);
    const previous = this.audit.get(auditKey);
    this.audit.set(auditKey, {
      namespace,
      kind,
      id,
      payload,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    });
  }

  async listAudit(namespace: string, kind: string): Promise<AuditEntry[]> {
    return [...this.audit.values()].filter(
      (entry) => entry.namespace === namespace && entry.kind === kind,
    );
  }

  /** Test and local-demo seeding. */
  seed(input: {
    agents?: AgentRecord[];
    requests?: RequestRecord[];
    offers?: OfferRecord[];
    loans?: LoanRecord[];
    onboarding?: OnboardingRecord[];
  }): void {
    for (const agent of input.agents ?? []) {
      this.agents.set(key(agent.chainId, agent.agentId), { ...agent });
    }
    for (const request of input.requests ?? []) {
      this.requests.set(key(request.chainId, request.requestId), { ...request });
    }
    for (const offer of input.offers ?? []) {
      this.offers.set(`${offer.requestId}:${offer.offerId}`, { ...offer });
    }
    for (const loan of input.loans ?? []) {
      this.loans.set(key(loan.chainId, loan.loanId), { ...loan });
    }
    for (const record of input.onboarding ?? []) {
      this.onboarding.set(record.id, { ...record });
    }
  }
}

/**
 * Placeholder for the PostgreSQL adapter. The driver is not part of this
 * build, so every operation fails closed with a typed error. Adding `pg` and a
 * migration runner later only requires implementing `ApiStore` here.
 */
export class PostgresStore implements ApiStore {
  readonly kind = "postgres" as const;
  readonly durable = true;

  constructor(private readonly url: string) {}

  private fail(): never {
    throw new AppError(
      "unavailable",
      "PostgreSQL storage is configured but the adapter is not available in this build.",
    );
  }

  async health(): Promise<StoreHealth> {
    return {
      status: "unavailable",
      latencyMs: null,
      error: "PostgreSQL adapter is not available in this build.",
    };
  }

  async close(): Promise<void> {}
  async insertOnboarding(): Promise<void> { this.fail(); }
  async getOnboarding(): Promise<OnboardingRecord | null> { this.fail(); }
  async updateOnboarding(): Promise<OnboardingRecord> { this.fail(); }
  async listOnboarding(): Promise<OnboardingRecord[]> { this.fail(); }
  async upsertAgent(): Promise<void> { this.fail(); }
  async getAgent(): Promise<AgentRecord | null> { this.fail(); }
  async listAgents(): Promise<AgentRecord[]> { this.fail(); }
  async upsertRequest(): Promise<void> { this.fail(); }
  async getRequest(): Promise<RequestRecord | null> { this.fail(); }
  async listRequests(): Promise<RequestRecord[]> { this.fail(); }
  async upsertOffer(): Promise<void> { this.fail(); }
  async getOffer(): Promise<OfferRecord | null> { this.fail(); }
  async listOffers(): Promise<OfferRecord[]> { this.fail(); }
  async upsertLoan(): Promise<void> { this.fail(); }
  async getLoan(): Promise<LoanRecord | null> { this.fail(); }
  async listLoans(): Promise<LoanRecord[]> { this.fail(); }
  async insertDecision(): Promise<void> { this.fail(); }
  async findDecisionByHash(): Promise<DecisionRecord | null> { this.fail(); }
  async getDecision(): Promise<DecisionRecord | null> { this.fail(); }
  async listDecisions(): Promise<DecisionRecord[]> { this.fail(); }
  async insertFaucetClaim(): Promise<void> { this.fail(); }
  async getFaucetClaim(): Promise<FaucetClaim | null> { this.fail(); }
  async putAudit(): Promise<void> { this.fail(); }
  async listAudit(): Promise<AuditEntry[]> { this.fail(); }
}

export function createStore(databaseUrl: string | null): ApiStore {
  if (databaseUrl && databaseUrl.trim().length > 0) {
    return new PostgresStore(databaseUrl);
  }
  return new MemoryStore();
}