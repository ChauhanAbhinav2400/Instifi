import { parseAbi } from "viem";

export const registryAbi = parseAbi([
  "function runtimeDigest(address operator, address runtime, uint64 agentId, address vault, bytes32 metadataURIHash, uint256 nonce, uint64 deadline) view returns (bytes32)",
  "function consentNonce(address operator) view returns (uint256)",
  "function agentIdOfWallet(address wallet) view returns (uint64)",
  "function isEligible(uint64 agentId) view returns (bool)",
  "function getAgent(uint64 agentId) view returns ((address operator, address runtime, address vault, uint8 status, uint64 registeredAt, uint64 updatedAt, string metadataURI))",
]);

export const marketplaceAbi = parseAbi([
  "function submitOffer(uint64 requestId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt) returns (uint64 offerId)",
  "function replaceOffer(uint64 previousOfferId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt) returns (uint64 offerId)",
  "function cancelOffer(uint64 offerId)",
  "function activeOffer(uint64 requestId, uint64 agentId) view returns (uint64)",
  "function getRequest(uint64 requestId) view returns ((address borrower, uint32 durationMonths, uint16 maxAprBps, uint8 status, uint8 reserved, uint64 createdAt, uint64 expiresAt, uint64 loanId, uint256 principal, uint256 maxMonthlyPayment, uint256 maxCollateralAmount))",
  "function getOffer(uint64 offerId) view returns ((address vault, uint16 aprBps, uint8 installmentCount, uint8 status, uint8 reserved, uint64 requestId, uint64 agentId, uint64 expiresAt, uint64 createdAt, uint256 emiAmount, uint256 totalRepayment, uint256 collateralAmountRequired))",
]);

export const vaultAbi = parseAbi([
  "function availableLiquidity() view returns (uint256)",
  "function totalReserved() view returns (uint256)",
  "function totalDisbursed() view returns (uint256)",
  "function principalRepaid() view returns (uint256)",
  "function interestReceived() view returns (uint256)",
]);

export const oracleAbi = parseAbi([
  "function freshPrice() view returns (uint256)",
  "function updatedAt() view returns (uint256)",
  "function maxAge() view returns (uint256)",
]);

export const metadataRegistryAbi = parseAbi([
  "function hashesOf(uint64 agentId) view returns ((bytes32 metadataHash, bytes32 policyHash, uint64 updatedAt))",
  "function policyHashOf(uint64 agentId) view returns (bytes32)",
]);

export const OFFER_FUNCTIONS = ["submitOffer", "replaceOffer", "cancelOffer"] as const;
export type OfferFunction = (typeof OFFER_FUNCTIONS)[number];