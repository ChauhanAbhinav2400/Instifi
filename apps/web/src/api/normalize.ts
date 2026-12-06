/**
 * Adapters between the API projections and the web view models.
 *
 * The web plan (`40-web.md`) and the API implementation describe the same
 * domain with slightly different field names. This module is the only place
 * that knows both, so pages never have to.
 */

type Raw = Record<string, unknown>;

const ZERO = "0x0000000000000000000000000000000000000000";
const ZERO_HASH = `0x${"0".repeat(64)}`;

const asRaw = (value: unknown): Raw =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {};

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback;

const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value)
    ? value
    : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))
      ? Number(value)
      : fallback;

const big = (value: unknown, fallback = "0"): string => {
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  if (typeof value === "bigint") return value.toString();
  return fallback;
};

const bool = (value: unknown, fallback = false): boolean =>
  typeof value === "boolean" ? value : fallback;

const addr = (value: unknown, fallback: string = ZERO): string =>
  typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) ? value : fallback;

const hash = (value: unknown, fallback: string = ZERO_HASH): string =>
  typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value) ? value : fallback;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function networkLabel(network: string): string {
  if (network === "hedera-testnet") return "Hedera Testnet";
  if (network === "hedera-local") return "Hedera Local";
  if (network === "anvil-test") return "Anvil Test";
  return network;
}

function nativeFor(chainId: number) {
  return chainId === 296
    ? { name: "HBAR", symbol: "HBAR", decimals: 18 as const }
    : { name: "Ether", symbol: "ETH", decimals: 18 as const };
}

function explorerFor(network: string, chainId: number): string | undefined {
  if (network === "hedera-testnet" || chainId === 296) return "https://hashscan.io/testnet";
  return undefined;
}

/** Build-time RPC override (`VITE_RPC_URL`); undefined outside Vite. */
function viteRpcUrl(): string | undefined {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  const value = env?.VITE_RPC_URL?.trim();
  return value ? value : undefined;
}

/**
 * The browser's read RPC. `/api/config` does not publish `rpcUrl` today, so a
 * local chain on any port but 8545 needs `VITE_RPC_URL`; without it every
 * balance and receipt read hit a dead port.
 */
export function rpcFor(network: string, chainId: number, raw: Raw, override = viteRpcUrl()): string {
  if (typeof raw.rpcUrl === "string" && raw.rpcUrl) return raw.rpcUrl;
  if (override) return override;
  if (chainId === 296) return "https://testnet.hashio.io/api";
  if (network === "hedera-local") return "http://127.0.0.1:7546";
  return "http://127.0.0.1:8545";
}

export function adaptConfig(input: unknown): unknown {
  const raw = asRaw(input);
  const contractsRaw = asRaw(raw.contracts);
  const pick = (...names: string[]): string | undefined => {
    for (const name of names) {
      const value = contractsRaw[name];
      if (typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value)) return value;
    }
    return undefined;
  };
  const network = str(raw.network, "anvil-test");
  const chainId = num(raw.chainId, network === "hedera-testnet" ? 296 : 31337);
  const loanAsset = asRaw(raw.loanAsset);
  const collateralAsset = asRaw(raw.collateralAsset);
  const schedule = asRaw(raw.schedule);
  const capabilities = asRaw(raw.capabilities);
  const topics = raw.topics ? asRaw(raw.topics) : null;

  return {
    schemaVersion: "instifi.api",
    name: "InstiFi",
    network,
    networkLabel: str(raw.networkLabel, networkLabel(network)),
    chainId,
    rpcUrl: rpcFor(network, chainId, raw),
    explorerUrl: typeof raw.explorerUrl === "string" ? raw.explorerUrl : explorerFor(network, chainId),
    nativeCurrency: asRaw(raw.nativeCurrency).symbol ? raw.nativeCurrency : nativeFor(chainId),
    loanAsset: {
      symbol: "iUSDC",
      decimals: 6,
      kind: str(loanAsset.kind, "local-mock"),
      tokenId: typeof loanAsset.tokenId === "string" ? loanAsset.tokenId : undefined,
      address: addr(loanAsset.address, pick("LoanToken", "iUSDC") ?? ZERO),
    },
    collateralAsset: {
      symbol: "tWETH",
      decimals: 18,
      address: addr(collateralAsset.address, pick("CollateralToken", "tWETH") ?? ZERO),
    },
    contracts: {
      CreditMarketplace: addr(pick("CreditMarketplace", "Marketplace")),
      InstallmentLoan: addr(pick("InstallmentLoan", "Loans")),
      LenderAgentRegistry: addr(pick("LenderAgentRegistry", "AgentRegistry")),
      LenderVaultFactory: pick("LenderVaultFactory", "VaultFactory")
        ? addr(pick("LenderVaultFactory", "VaultFactory"))
        : undefined,
      MetadataRegistry: pick("MetadataRegistry") ? addr(pick("MetadataRegistry")) : undefined,
      CollateralEscrow: addr(pick("CollateralEscrow", "Escrow")),
      LoanToken: addr(pick("LoanToken", "iUSDC"), addr(loanAsset.address)),
      CollateralToken: addr(pick("CollateralToken", "tWETH"), addr(collateralAsset.address)),
      LiquidationPool: pick("LiquidationPool") ? addr(pick("LiquidationPool")) : undefined,
    },
    schedule: {
      graceSeconds: num(schedule.graceSeconds, 900),
      liquidationThresholdBps: num(schedule.liquidationThresholdBps, 8500),
    },
    requestLimits: asRaw(raw.requestLimits).minPrincipal
      ? raw.requestLimits
      : {
          minPrincipal: "1000000",
          maxPrincipal: "1000000000000",
          minMonths: 1,
          maxMonths: 36,
          maxAprBps: 10000,
        },
    capabilities: {
      hts: bool(capabilities.hts),
      hcs: bool(capabilities.hcs),
      ens: bool(capabilities.ens),
      x402: bool(capabilities.x402),
      chainlink: bool(capabilities.chainlink),
      postgres: bool(capabilities.postgres),
      model: bool(capabilities.model),
    },
    topics: topics
      ? {
          market: str(topics.market),
          decisions: str(topics.decisions),
          economics: str(topics.economics),
        }
      : undefined,
    protocolVersion: str(raw.protocolVersion, "instifi.lender"),
    oracle: raw.oracle
      ? {
          kind: str(asRaw(raw.oracle).kind, "simulation"),
          source: str(asRaw(raw.oracle).source),
          maxAgeSeconds: num(asRaw(raw.oracle).maxAgeSeconds, num(asRaw(raw.oracle).maxAge, 3600)),
        }
      : undefined,
    indexer: raw.indexer
      ? {
          cursor: str(asRaw(raw.indexer).cursor, "0"),
          lagBlocks: num(asRaw(raw.indexer).lagBlocks),
          healthy: bool(asRaw(raw.indexer).healthy, true),
        }
      : undefined,
  };
}

export function adaptHealth(input: unknown): unknown {
  const raw = asRaw(input);
  const statusRaw = str(raw.status, "degraded");
  const status = statusRaw === "unavailable" || statusRaw === "down" ? "down" : statusRaw;
  const reasons: Array<{ code: string; message: string }> = [];
  if (Array.isArray(raw.reasons)) {
    for (const item of raw.reasons) {
      const reason = asRaw(item);
      reasons.push({ code: str(reason.code, "unknown"), message: str(reason.message, "") });
    }
  }
  if (reasons.length === 0) {
    const checks = asRaw(raw.checks);
    const seen = new Set<string>();
    const note = (code: string, value: unknown) => {
      const check = asRaw(value);
      const state = str(check.status);
      if (!state || state === "ok") return;
      const message =
        code === "rpc"
          ? "The chain RPC is unavailable."
          : code === "oracle"
            ? "The price oracle is stale or unavailable."
            : code === "database"
              ? "The database is unavailable."
              : code === "indexer"
                ? "The event indexer is not advancing."
                : code === "hcs"
                  ? state === "not_configured"
                    ? "HCS is not configured on this deployment."
                    : "The HCS relay is degraded."
                  : code === "mcp"
                    ? "The MCP surface is unavailable."
                    : str(check.error) || `The ${code} check is ${state}.`;
      if (seen.has(code)) return;
      seen.add(code);
      reasons.push({ code, message });
    };
    note("manifest", checks.manifest);
    note("database", checks.database);
    note("rpc", checks.rpc);
    note("indexer", checks.indexer);
    note("oracle", checks.oracle);
    note("hcs", checks.hcs);
    note("mcp", checks.mcp);
    if (Array.isArray(raw.missingCapabilities)) {
      for (const item of raw.missingCapabilities) {
        const code = str(item, "capability");
        if (seen.has(code)) continue;
        seen.add(code);
        reasons.push({
          code,
          message: `${code.toUpperCase()} is not configured on this deployment.`,
        });
      }
    }
  }
  return {
    status,
    checkedAt: raw.checkedAt ?? Date.now(),
    capabilities: asRaw(raw.capabilities),
    reasons,
  };
}

export function adaptAgentSummary(input: unknown): unknown {
  const raw = asRaw(input);
  const identity = asRaw(raw.identity);
  const profileRaw = asRaw(raw.profile);
  const lastRaw = raw.lastDecision ? asRaw(raw.lastDecision) : null;
  const accounting = asRaw(raw.vaultAccounting);
  const totalDisbursed = big(accounting.totalDisbursed);
  const principalRepaid = big(accounting.principalRepaid);
  let outstanding = big(accounting.outstandingPrincipal, "");
  if (!outstanding) {
    try {
      const value = BigInt(totalDisbursed) - BigInt(principalRepaid);
      outstanding = value > 0n ? value.toString() : "0";
    } catch {
      outstanding = "0";
    }
  }
  const hasProfile = profileRaw.name || raw.name;
  const profile = hasProfile
    ? {
        name: str(profileRaw.name, str(raw.name)),
        description: str(profileRaw.description, str(raw.description)),
        services: list(profileRaw.services).map((service) => {
          const item = asRaw(service);
          return { name: str(item.name), description: str(item.description) };
        }),
      }
    : null;
  return {
    agentId: str(raw.agentId),
    operator: addr(raw.operator),
    runtime: addr(raw.runtime),
    vault: addr(raw.vault),
    status: str(raw.status, "ACTIVE"),
    profile,
    identity: {
      status: str(identity.status, str(raw.identityStatus, "UNVERIFIED")),
      ensName: typeof identity.ensName === "string" ? identity.ensName : null,
      reason: typeof identity.reason === "string" ? identity.reason : null,
    },
    vaultAccounting: {
      availableLiquidity: big(accounting.availableLiquidity),
      totalReserved: big(accounting.totalReserved),
      totalDisbursed,
      principalRepaid,
      interestReceived: big(accounting.interestReceived),
      outstandingPrincipal: outstanding,
      badDebt: big(accounting.badDebt),
    },
    lastDecision: lastRaw
      ? {
          decisionId: str(lastRaw.decisionId),
          action: str(lastRaw.action),
          requestId: lastRaw.requestId ? str(lastRaw.requestId) : undefined,
          createdAt: lastRaw.createdAt ?? lastRaw.timestamp ?? 0,
          rationale: str(lastRaw.rationale),
          txHash: typeof lastRaw.txHash === "string" ? lastRaw.txHash : undefined,
        }
      : null,
    registeredAt: raw.registeredAt ?? null,
    lastSeenAt: raw.lastSeenAt ?? null,
    online: raw.online === true,
  };
}

export function adaptAgentList(input: unknown): unknown {
  const raw = asRaw(input);
  const items = list(raw.agents).length > 0 ? list(raw.agents) : list(raw.items);
  return { ...raw, agents: items.map(adaptAgentSummary) };
}

export function adaptAgentDetail(input: unknown): unknown {
  const raw = asRaw(input);
  const source = raw.agent ?? raw;
  return { ...raw, agent: adaptAgentSummary(source) };
}

export function adaptRequest(input: unknown): unknown {
  const raw = asRaw(input);
  return {
    requestId: str(raw.requestId),
    borrower: addr(raw.borrower),
    principal: big(raw.principal),
    durationMonths: num(raw.durationMonths, 1),
    maxAprBps: num(raw.maxAprBps),
    maxMonthlyPayment: big(raw.maxMonthlyPayment ?? raw.maxInstallment),
    maxInstallment: big(raw.maxInstallment ?? raw.maxMonthlyPayment),
    maxCollateral: big(raw.maxCollateral),
    expiresAt: raw.expiresAt ?? 0,
    status: str(raw.status, "OPEN"),
    termsHash: hash(raw.termsHash),
    createdAt: raw.createdAt ?? 0,
    txHash: hash(raw.txHash ?? raw.termsHash),
    offerCount: num(raw.offerCount),
  };
}

export function adaptRequestList(input: unknown): unknown {
  const raw = asRaw(input);
  const items = list(raw.requests).length > 0 ? list(raw.requests) : list(raw.items);
  return { ...raw, requests: items.map(adaptRequest), nextCursor: raw.nextCursor ?? null };
}

export function adaptRequestDetail(input: unknown): unknown {
  const raw = asRaw(input);
  return { ...raw, request: adaptRequest(raw.request ?? raw) };
}

export function adaptOffer(input: unknown): unknown {
  const raw = asRaw(input);
  return {
    offerId: str(raw.offerId),
    requestId: str(raw.requestId),
    agentId: str(raw.agentId),
    status: str(raw.status, "RESERVED"),
    aprBps: num(raw.aprBps),
    installment: big(raw.installment),
    totalRepayment: big(raw.totalRepayment),
    collateralRequired: big(raw.collateralRequired ?? raw.collateral),
    reservedAmount: big(raw.reservedAmount),
    expiresAt: raw.expiresAt ?? 0,
    cleanupPending: bool(raw.cleanupPending),
    txHash: hash(raw.txHash ?? raw.termsHash),
  };
}

export function adaptOfferList(input: unknown): unknown {
  const raw = asRaw(input);
  const items = list(raw.offers).length > 0 ? list(raw.offers) : list(raw.items);
  return { ...raw, offers: items.map(adaptOffer) };
}

export function adaptLoan(input: unknown): unknown {
  const raw = asRaw(input);
  const nextDue = raw.nextDue ?? raw.nextDueAt ?? 0;
  const grace = num(raw.graceSeconds, 900);
  const nextMs = typeof nextDue === "number" ? nextDue : Date.parse(String(nextDue)) / 1000 || 0;
  return {
    loanId: str(raw.loanId),
    requestId: str(raw.requestId),
    borrower: addr(raw.borrower),
    agentId: str(raw.agentId),
    vault: addr(raw.vault),
    principal: big(raw.principal),
    aprBps: num(raw.aprBps),
    total: big(raw.total ?? raw.totalRepayment),
    paid: big(raw.paid),
    principalPaid: big(raw.principalPaid),
    outstandingPrincipal: big(raw.outstandingPrincipal),
    outstandingObligation: big(raw.outstandingObligation),
    installmentCount: num(raw.installmentCount, 1),
    paidCount: num(raw.paidCount),
    collateral: big(raw.collateral),
    status: str(raw.status, "ACTIVE"),
    nextDueAt: raw.nextDueAt ?? raw.nextDue ?? null,
    graceSeconds: grace,
    amountDue: big(raw.amountDue),
    nextInstallmentIndex:
      raw.nextInstallmentIndex === null
        ? null
        : raw.nextInstallmentIndex !== undefined
          ? num(raw.nextInstallmentIndex)
          : num(raw.paidCount) + 1,
    paymentWindowClosesAt: raw.paymentWindowClosesAt ?? nextMs + grace,
    paymentWindowClosed: bool(raw.paymentWindowClosed),
    schedule: list(raw.schedule).map((entry) => {
      const row = asRaw(entry);
      return {
        index: num(row.index),
        principal: big(row.principal),
        interest: big(row.interest),
        amount: big(row.amount),
        dueAt: row.dueAt ?? 0,
        paidAt: row.paidAt ?? null,
        status: str(row.status) || undefined,
      };
    }),
    recovery: raw.recovery !== null && raw.recovery !== undefined ? big(raw.recovery) : undefined,
    badDebt: raw.badDebt !== null && raw.badDebt !== undefined ? big(raw.badDebt) : undefined,
    // Unknown until the creating transaction is indexed; never invent a zero hash.
    txHash: hash(raw.txHash, "") === ZERO_HASH ? "" : hash(raw.txHash, ""),
  };
}

export function adaptLoanList(input: unknown): unknown {
  const raw = asRaw(input);
  const items = list(raw.loans).length > 0 ? list(raw.loans) : list(raw.items);
  return { ...raw, loans: items.map(adaptLoan) };
}

export function adaptLoanDetail(input: unknown): unknown {
  const raw = asRaw(input);
  return { ...raw, loan: adaptLoan(raw.loan ?? raw) };
}

export function adaptDecision(input: unknown): unknown {
  const raw = asRaw(input);
  const oracle = asRaw(raw.oracle);
  const evidence = asRaw(raw.evidence);
  const terms = asRaw(raw.terms);
  return {
    decisionId: str(raw.decisionId),
    agentId: str(raw.agentId),
    requestId: str(raw.requestId),
    action: str(raw.action, "ABSTAIN"),
    stage: str(raw.stage, str(raw.kind)),
    rationale: str(raw.rationale, str(raw.reason)),
    policyHash: hash(raw.policyHash),
    model: str(raw.model),
    revision: num(raw.revision),
    oraclePrice: str(raw.oraclePrice, str(oracle.price)),
    oracleAgeSeconds: num(raw.oracleAgeSeconds, num(oracle.ageSeconds)),
    liquidity: str(raw.liquidity, str(terms.liquidity, "0")),
    competitors: num(raw.competitors),
    aprBps: raw.aprBps !== undefined ? num(raw.aprBps) : terms.aprBps !== undefined ? num(terms.aprBps) : undefined,
    guardrail: typeof raw.guardrail === "string" ? raw.guardrail : undefined,
    error: typeof raw.error === "string" ? raw.error : undefined,
    txHash: typeof raw.txHash === "string" ? raw.txHash : undefined,
    paymentTx: typeof raw.paymentTx === "string" ? raw.paymentTx : undefined,
    reportHash: typeof raw.reportHash === "string" ? raw.reportHash : undefined,
    timestamp: raw.timestamp ?? raw.observedAt ?? 0,
    evidence: {
      verified: bool(raw.verified, bool(evidence.verified)),
      source: str(raw.source, str(evidence.source)),
      sequence: raw.sequence !== undefined ? num(raw.sequence) : evidence.sequence !== undefined ? num(evidence.sequence) : undefined,
      consensusTimestamp: raw.consensusTimestamp ?? evidence.consensusTimestamp,
    },
    terms,
  };
}

export function adaptDecisions(input: unknown): unknown {
  const raw = asRaw(input);
  const items = list(raw.decisions).length > 0 ? list(raw.decisions) : list(raw.items);
  return { ...raw, decisions: items.map(adaptDecision) };
}

export function adaptHcs(input: unknown): unknown {
  const raw = asRaw(input);
  const statusRaw = str(raw.status, "not_configured");
  const status = statusRaw === "connected" || statusRaw === "ok" ? "ok" : statusRaw === "degraded" ? "degraded" : "not_configured";
  const topics = raw.topics ? asRaw(raw.topics) : null;
  return {
    status,
    topics: topics && topics.market ? { market: str(topics.market), decisions: str(topics.decisions) } : null,
    relay: raw.relay
      ? {
          checkedAt: asRaw(raw.relay).lastPublishedAt ?? raw.lastSuccessAt ?? Date.now(),
          lastSequence: num(asRaw(raw.relay).lastSequence),
        }
      : null,
    messages: list(raw.messages).map((message) => {
      const item = asRaw(message);
      return {
        id: str(item.id),
        topic: str(item.topic, "market") === "decisions" ? "decisions" : "market",
        sequence: num(item.sequence),
        consensusTimestamp: item.consensusTimestamp ?? item.timestamp ?? 0,
        kind: str(item.kind),
        requestId: item.requestId ? str(item.requestId) : undefined,
        agentId: item.agentId ? str(item.agentId) : undefined,
        txHash: typeof item.txHash === "string" ? item.txHash : undefined,
        payload: asRaw(item.payload),
        verified: bool(item.verified),
      };
    }),
    error: raw.error && typeof raw.error === "object" ? raw.error : undefined,
  };
}

export function adaptEconomics(input: unknown): unknown {
  const raw = asRaw(input);
  const statusRaw = str(raw.status, "incomplete").toLowerCase();
  const assetsRaw = raw.assets;
  const assets: Record<string, unknown> = {};
  if (Array.isArray(assetsRaw)) {
    for (const item of assetsRaw) {
      const row = asRaw(item);
      const symbol = str(row.symbol, str(row.asset, "UNKNOWN"));
      assets[symbol] = {
        receipts: big(row.receipts),
        externalRevenue: big(row.externalRevenue),
        internalTransfers: big(row.internalTransfers),
        seedCapital: big(row.seedCapital),
        refunds: big(row.refunds),
      };
    }
  } else {
    for (const [symbol, value] of Object.entries(asRaw(assetsRaw))) {
      const row = asRaw(value);
      assets[symbol] = {
        receipts: big(row.receipts),
        externalRevenue: big(row.externalRevenue),
        internalTransfers: big(row.internalTransfers),
        seedCapital: big(row.seedCapital),
        refunds: big(row.refunds),
      };
    }
  }
  const disclosures = asRaw(raw.disclosures);
  const gaps = Array.isArray(raw.gaps)
    ? raw.gaps.map((gap) => str(gap))
    : Object.entries(disclosures)
        .filter(([, value]) => typeof value === "string" && value)
        .map(([key, value]) => `${key}: ${str(value)}`);
  return {
    status: statusRaw === "ok" ? "ok" : "incomplete",
    generatedAt: raw.generatedAt ?? Date.now(),
    reason: typeof raw.reason === "string" ? raw.reason : gaps.length > 0 ? gaps[0] : null,
    assets,
    entries: list(raw.entries).map((entry) => {
      const row = asRaw(entry);
      return {
        id: str(row.id),
        category: str(row.category),
        classification: str(row.classification, "external"),
        amount: big(row.amount),
        asset: str(row.asset, "iUSDC"),
        status: str(row.status),
        transactionId: str(row.transactionId),
        evidence: str(row.evidence),
      };
    }),
    gaps,
  };
}

export function adaptOnboarding(input: unknown): unknown {
  const raw = asRaw(input);
  const profile = asRaw(raw.profile);
  const consent = raw.consent;
  const digest = typeof raw.digest === "string" ? raw.digest : undefined;
  const registration = raw.agentId
    ? {
        agentId: str(raw.agentId),
        vault: addr(raw.vault),
        txHash: hash(raw.txHash),
      }
    : null;
  return {
    inviteId: str(raw.inviteId, str(raw.id)),
    status: str(raw.status, "INVITED"),
    operator: addr(raw.operator),
    runtime: addr(raw.runtime),
    vault: addr(raw.vault),
    profile: {
      name: str(profile.name),
      description: str(profile.description),
      services: list(profile.services).map((service) => {
        const item = asRaw(service);
        return { name: str(item.name), description: str(item.description) };
      }),
    },
    policy: asRaw(raw.policy),
    policyHash: hash(raw.policyHash),
    metadataURI: str(raw.metadataURI),
    metadataHash: hash(raw.metadataHash),
    deadline: raw.deadline ?? 0,
    consent:
      typeof consent === "string"
        ? {
            digest: hash(digest),
            signature: consent,
            signedAt: raw.updatedAt ?? 0,
          }
        : consent
          ? consent
          : null,
    registration,
    createdAt: raw.createdAt ?? 0,
    updatedAt: raw.updatedAt ?? 0,
  };
}

export function adaptOnboardingList(input: unknown): unknown {
  const raw = asRaw(input);
  const items = list(raw.items).length > 0 ? list(raw.items) : list(raw.records);
  return { ...raw, items: items.map(adaptOnboarding) };
}

export function adaptOracle(input: unknown): unknown {
  const raw = asRaw(input);
  return {
    price: str(raw.price, "0"),
    decimals: num(raw.decimals, 6),
    updatedAt: raw.updatedAt ?? Date.now(),
    ageSeconds: num(raw.ageSeconds),
    stale: bool(raw.stale, raw.fresh === false),
    source: str(raw.source),
  };
}

export function adaptBalances(input: unknown): unknown {
  const raw = asRaw(input);
  return {
    address: addr(raw.address),
    native: big(raw.native),
    loan: big(raw.loan),
    collateral: big(raw.collateral),
    associated:
      typeof raw.associated === "boolean" ? raw.associated : null,
  };
}

export function adaptLiquidation(input: unknown): unknown {
  const raw = asRaw(input);
  return {
    pool: typeof raw.pool === "string" ? raw.pool : null,
    totalRecovered: big(raw.totalRecovered),
    totalBadDebt: big(raw.totalBadDebt),
    liquidatedLoanCount: num(raw.liquidatedLoanCount),
    lastLiquidationAt: raw.lastLiquidationAt ?? null,
    oracle: raw.oracle ? asRaw(raw.oracle) : null,
  };
}

export function adaptDiagnostics(input: unknown): unknown {
  const raw = asRaw(input);
  return {
    checkedAt: raw.checkedAt ?? Date.now(),
    api: {
      version: str(asRaw(raw.api).version, "unknown"),
      uptimeSeconds: num(asRaw(raw.api).uptimeSeconds),
      status: str(asRaw(raw.api).status, "ok"),
    },
    network: {
      name: str(asRaw(raw.network).name),
      chainId: num(asRaw(raw.network).chainId),
      rpcHost: str(asRaw(raw.network).rpcHost),
      blockNumber: str(asRaw(raw.network).blockNumber),
      explorerUrl: typeof asRaw(raw.network).explorerUrl === "string" ? str(asRaw(raw.network).explorerUrl) : undefined,
    },
    capabilities: asRaw(raw.capabilities),
    manifest: asRaw(raw.manifest),
    contracts: asRaw(raw.contracts),
    oracle: asRaw(raw.oracle),
    indexer: asRaw(raw.indexer),
    database: asRaw(raw.database),
    mcp: asRaw(raw.mcp),
    hcs: asRaw(raw.hcs),
  };
}

export function adaptFleet(input: unknown): unknown {
  const raw = asRaw(input);
  return {
    agents: list(raw.agents).map(adaptAgentSummary),
    onboarding: list(raw.onboarding).map(adaptOnboarding),
    managedRunner: {
      available: false,
      reason: str(asRaw(raw.managedRunner).reason, "Managed runner unavailable in this build."),
    },
  };
}

/** Route-aware response adapter. Unknown routes pass through untouched. */
export function normalizeResponse(path: string, body: unknown): unknown {
  const route = path.split("?")[0] ?? "";
  if (route === "/api/config") return adaptConfig(body);
  if (route === "/api/health") return adaptHealth(body);
  if (route === "/api/fleet") return adaptFleet(body);
  if (route === "/api/balances" || route.startsWith("/api/balances/")) return adaptBalances(body);
  if (route === "/api/oracle") return adaptOracle(body);
  if (route === "/api/liquidation/summary") return adaptLiquidation(body);
  if (route === "/api/diagnostics") return adaptDiagnostics(body);
  if (route === "/api/hcs/activity") return adaptHcs(body);
  if (route === "/api/economics") return adaptEconomics(body);
  if (route === "/api/decisions") return adaptDecisions(body);
  if (route === "/api/agents") return adaptAgentList(body);
  if (route === "/api/agents/onboard") return adaptOnboardingList(body);
  if (route === "/api/agents/onboard/invite") return adaptOnboarding(body);
  if (/^\/api\/agents\/onboard\/[^/]+$/.test(route)) return adaptOnboarding(body);
  if (/^\/api\/agents\/[^/]+$/.test(route)) return adaptAgentDetail(body);
  if (/^\/api\/agents\/[^/]+\/offers$/.test(route)) return adaptOfferList(body);
  if (route === "/api/market/requests") return adaptRequestList(body);
  if (/^\/api\/market\/requests\/[^/]+$/.test(route) && !route.endsWith("/offers")) {
    return adaptRequestDetail(body);
  }
  if (/^\/api\/market\/requests\/[^/]+\/offers$/.test(route)) return adaptOfferList(body);
  if (route === "/api/loans") return adaptLoanList(body);
  if (/^\/api\/loans\/[^/]+$/.test(route)) return adaptLoanDetail(body);
  return body;
}
