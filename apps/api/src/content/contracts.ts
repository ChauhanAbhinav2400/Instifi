import { parseAbi } from "viem";

/**
 * Write/read ABI for an external runtime.
 *
 * An external harness cannot read `contracts/out` from this repository, and
 * Sourcify does not have the testnet deployment. Serving the exact JSON keeps
 * signature drift out of the integration.
 */
export const CONTRACT_ABIS = {
  CreditMarketplace: parseAbi([
    "function submitOffer(uint64 requestId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt) returns (uint64 offerId)",
    "function replaceOffer(uint64 previousOfferId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt) returns (uint64 offerId)",
    "function cancelOffer(uint64 offerId)",
    "function activeOffer(uint64 requestId, uint64 agentId) view returns (uint64)",
    "function getOffer(uint64 offerId) view returns ((address vault, uint16 aprBps, uint8 installmentCount, uint8 status, uint8 reserved, uint64 requestId, uint64 agentId, uint64 expiresAt, uint64 createdAt, uint256 emiAmount, uint256 totalRepayment, uint256 collateralAmountRequired))",
    "function getRequest(uint64 requestId) view returns ((address borrower, uint32 durationMonths, uint16 maxAprBps, uint8 status, uint8 reserved, uint64 createdAt, uint64 expiresAt, uint64 loanId, uint256 principal, uint256 maxMonthlyPayment, uint256 maxCollateralAmount))",
    "function getRequestOffers(uint64 requestId) view returns (uint64[])",
    "function createRequest(uint256 principal, uint8 durationMonths, uint16 maxAprBps, uint256 maxMonthlyPayment, uint256 maxCollateralAmount, uint64 expiresAt) returns (uint64)",
    "function acceptOffer(uint64 offerId) returns (uint64)",
    "function rejectOffer(uint64 offerId)",
    "function cancelRequest(uint64 requestId)",
    "function releaseStaleOffer(uint64 offerId) returns (bool)",
  ]),
  LenderVault: parseAbi([
    "function deposit(uint256 amount)",
    "function withdrawFreeLiquidity(uint256 amount)",
    "function availableLiquidity() view returns (uint256)",
    "function totalReserved() view returns (uint256)",
    "function reservationOf(uint64 offerId) view returns (uint256)",
  ]),
  LenderAgentRegistry: parseAbi([
    "function registerAgent(address runtime, address vault, string metadataURI, uint64 deadline, bytes consent) returns (uint64)",
    "function retireAgent(uint64 agentId)",
    "function setStatus(uint64 agentId, uint8 status)",
    "function agentIdOfWallet(address wallet) view returns (uint64)",
    "function isEligible(uint64 agentId) view returns (bool)",
    "function getAgent(uint64 agentId) view returns ((address operator, address runtime, address vault, uint8 status, uint64 registeredAt, uint64 updatedAt, string metadataURI))",
  ]),
  MetadataRegistry: parseAbi([
    "function setHashes(uint64 agentId, bytes32 metadataHash, bytes32 policyHash)",
    "function hashesOf(uint64 agentId) view returns ((bytes32 metadataHash, bytes32 policyHash, uint64 updatedAt))",
  ]),
  LoanToken: parseAbi([
    "function balanceOf(address owner) view returns (uint256)",
    "function allowance(address owner, address spender) view returns (uint256)",
    "function approve(address spender, uint256 amount) returns (bool)",
    "function decimals() view returns (uint8)",
  ]),
} as const;
