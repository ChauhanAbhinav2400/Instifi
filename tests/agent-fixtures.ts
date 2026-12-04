import { keccak256, stringToHex } from "viem";
import type { Address, Hex, Policy, RequestTerms, VaultAccounting } from "../apps/agent/src/types.ts";

export const RUNTIME_KEY = keccak256(stringToHex("instifi-agent-test-runtime")) as Hex;
export const OTHER_KEY = keccak256(stringToHex("instifi-agent-test-other")) as Hex;

export const REGISTRY = "0x00000000000000000000000000000000000000aa" as Address;
export const MARKETPLACE = "0x00000000000000000000000000000000000000bb" as Address;
export const ORACLE = "0x00000000000000000000000000000000000000cc" as Address;
export const VAULT = "0x00000000000000000000000000000000000000dd" as Address;
export const OPERATOR = "0x00000000000000000000000000000000000000ee" as Address;
export const BORROWER = "0x00000000000000000000000000000000000000ff" as Address;
export const LOAN_TOKEN = "0x0000000000000000000000000000000000000011" as Address;
export const COLLATERAL_TOKEN = "0x0000000000000000000000000000000000000022" as Address;

export const CHAIN_TIME = 1_765_000_000;

export const policy: Policy = {
  schemaVersion: "instifi.lender.policy.v1",
  objective: "preservation",
  rules: {
    minAprBps: 480,
    maxAprBps: 1450,
    maxPrincipal: "250000000000",
    minMonths: 3,
    maxMonths: 12,
    maxLtvBps: 6500,
    maxUtilizationBps: 8000,
    maxRevisions: 2,
    repriceCooldownSeconds: 90,
    minImprovementBps: 25,
    offerValiditySeconds: 900,
    oracleMaxAgeSeconds: 300,
    validUntil: null,
  },
};

export function request(overrides: Partial<RequestTerms> = {}): RequestTerms {
  return {
    requestId: "42",
    chainId: 296,
    marketplace: MARKETPLACE,
    borrower: BORROWER,
    principal: "100000000000",
    loanToken: LOAN_TOKEN,
    collateralToken: COLLATERAL_TOKEN,
    durationMonths: 9,
    maxAprBps: 1800,
    maxInstallment: "20000000000",
    maxCollateral: "80000000000000000000",
    createdAt: CHAIN_TIME - 100,
    expiresAt: CHAIN_TIME + 86_400,
    status: "OPEN",
    ...overrides,
  };
}

export function vault(overrides: Partial<VaultAccounting> = {}): VaultAccounting {
  return {
    availableLiquidity: "300000000000",
    totalReserved: "0",
    totalDisbursed: "0",
    principalRepaid: "0",
    interestReceived: "0",
    ...overrides,
  };
}

export const oracle = {
  price: "3100000000",
  updatedAt: CHAIN_TIME - 10,
  maxAgeSeconds: 300,
  fresh: true,
  source: "chain",
};

export const profile = {
  name: "Northwind Conservative",
  description: "Fixed-term bUSDC lender.",
  services: [],
};

export const metadataHash = keccak256(stringToHex(canonical(profile))) as Hex;

export function canonical(value: unknown): string {
  const walk = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === "object") {
      return Object.keys(input as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((out, key) => {
          out[key] = walk((input as Record<string, unknown>)[key]);
          return out;
        }, {});
    }
    return input;
  };
  return JSON.stringify(walk(value));
}