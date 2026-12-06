import { parseAbi } from "viem";

export const erc20Abi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
]);

/**
 * Hedera Token Service system contract. `associateToken` is a real call on
 * chain 296; it is not an ERC-20 method, so it cannot live in `erc20Abi`.
 */
export const HTS_SYSTEM_CONTRACT = "0x0000000000000000000000000000000000000167" as const;

export const htsAbi = parseAbi([
  "function associateToken(address account, address token) returns (int64)",
]);

export const marketplaceAbi = parseAbi([
  "function createRequest(uint256 principal, uint8 durationMonths, uint16 maxAprBps, uint256 maxMonthlyPayment, uint256 maxCollateralAmount, uint64 expiresAt) returns (uint64)",
  "function acceptOffer(uint64 offerId) returns (uint64)",
  "function rejectOffer(uint64 offerId)",
  "function cancelRequest(uint64 requestId)",
  "function cancelOffer(uint64 offerId)",
  "function releaseStaleOffer(uint64 offerId) returns (bool)",
  "function getRequest(uint64 requestId) view returns ((address borrower, uint32 durationMonths, uint16 maxAprBps, uint8 status, uint8 reserved, uint64 createdAt, uint64 expiresAt, uint64 loanId, uint256 principal, uint256 maxMonthlyPayment, uint256 maxCollateralAmount))",
  "event RequestCreated(uint64 indexed requestId, address indexed borrower, bytes32 termsHash)",
  "event OfferAccepted(uint64 indexed offerId, uint64 indexed requestId, uint64 indexed loanId, address borrower)",
]);

export const loanAbi = parseAbi([
  "function payInstallment(uint64 loanId)",
  "function markDefault(uint64 loanId)",
  "function liquidate(uint64 loanId) returns (uint256 recovery, uint256 badDebt)",
  "function isOverdue(uint64 loanId) view returns (bool)",
  "function pool() view returns (address)",
]);

export const registryAbi = parseAbi([
  "function registerAgent(address runtime, address vault, string metadataURI, uint64 deadline, bytes consent) returns (uint64)",
  "function setStatus(uint64 agentId, uint8 status)",
  "function retireAgent(uint64 agentId)",
  "function agentIdOfWallet(address runtime) view returns (uint64)",
  "function getAgent(uint64 agentId) view returns ((address operator, address runtime, address vault, uint8 status, uint64 registeredAt, uint64 updatedAt, string metadataURI))",
  "event AgentRegistered(uint64 indexed agentId, address indexed operator, address indexed runtime, address vault, bytes32 metadataURIHash)",
]);

export const metadataAbi = parseAbi([
  "function setHashes(uint64 agentId, bytes32 metadataHash, bytes32 policyHash)",
]);

export const vaultAbi = parseAbi([
  "function deposit(uint256 amount)",
  "function withdrawFreeLiquidity(uint256 amount)",
  "function availableLiquidity() view returns (uint256)",
]);

export const vaultFactoryAbi = parseAbi([
  "function createVault() returns (address)",
  "function vaultsOf(address operator) view returns (address[])",
  "function allVaults() view returns (address[])",
  "function vaultCount() view returns (uint256)",
  "event VaultCreated(address indexed vault, address indexed operator, uint256 index)",
]);

export const STATUS_ENUM = { ACTIVE: 1, PAUSED: 2, RETIRED: 3 } as const;
