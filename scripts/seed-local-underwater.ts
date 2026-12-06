import "dotenv/config";
import fs from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  parseEventLogs,
  stringToHex,
  type Address,
  type Hex,
} from "viem";

/**
 * Seed a local loan and run the undercollateral liquidation path.
 *
 * Uses anvil's unlocked accounts (no private keys in this file):
 *   0 operator/funder, 1 runtime, 2 keeper, 3 borrower (the account
 *   scripts/deploy.ts seeds and records as `manifest.borrower`).
 *
 * Steps: vault + deposit, agent registration, request -> offer -> accept,
 * liquidation-pool funding, a price drop to 200 USD/ETH, and finally
 * `InstallmentLoan.liquidate` from the keeper.
 *
 * Requires a freshly deployed local chain, before any other agent or request
 * exists: `pnpm exec tsx scripts/demo.ts` deploys it fresh.
 */
const manifest = JSON.parse(
  fs.readFileSync(process.env.DEPLOYMENT_MANIFEST ?? "deployments/local.json", "utf8"),
);
const rpc = manifest.rpcUrl as string;
const chain = defineChain({
  id: manifest.chainId,
  name: "Anvil Test",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
});
const publicClient = createPublicClient({ chain, transport: http(rpc) });
const wallet = (address: Address) => createWalletClient({ chain, account: address, transport: http(rpc) });

const ACCOUNTS = [
  "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
  "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
] as const;
const [funder, runtime, keeper, borrower] = ACCOUNTS;
if (manifest.borrower && String(manifest.borrower).toLowerCase() !== borrower.toLowerCase()) {
  throw new Error(`manifest borrower ${manifest.borrower} is not anvil account 3 (${borrower})`);
}

const c = manifest.contracts as Record<string, Address>;
const abi = {
  token: parseAbi([
    "function mint(address to, uint256 amount)",
    "function approve(address spender, uint256 amount) returns (bool)",
    "function balanceOf(address) view returns (uint256)",
  ]),
  factory: parseAbi(["function createVault() returns (address)", "function vaultsOf(address) view returns (address[])"]),
  vault: parseAbi(["function deposit(uint256 amount)", "function availableLiquidity() view returns (uint256)"]),
  registry: parseAbi([
    "function runtimeDigest(address operator, address runtime, uint64 agentId, address vault, bytes32 metadataURIHash, uint256 nonce, uint64 deadline) view returns (bytes32)",
    "function consentNonce(address operator) view returns (uint256)",
    "function registerAgent(address runtime, address vault, string metadataURI, uint64 deadline, bytes consent) returns (uint64)",
    "function agentIdOfWallet(address wallet) view returns (uint64)",
  ]),
  market: parseAbi([
    "function createRequest(uint256 principal, uint8 durationMonths, uint16 maxAprBps, uint256 maxMonthlyPayment, uint256 maxCollateralAmount, uint64 expiresAt) returns (uint64)",
    "function submitOffer(uint64 requestId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt) returns (uint64)",
    "function acceptOffer(uint64 offerId) returns (uint64)",
    "event RequestCreated(uint64 indexed requestId, address indexed borrower, bytes32 termsHash)",
    "event OfferSubmitted(uint64 indexed offerId, uint64 indexed requestId, uint64 indexed agentId, bytes32 termsHash)",
    "event OfferAccepted(uint64 indexed offerId, uint64 indexed requestId, uint64 indexed loanId, address borrower)",
  ]),
  pool: parseAbi(["function fund(uint256 amount)"]),
  loans: parseAbi(["function liquidate(uint64 loanId) returns (uint256 recovery, uint256 badDebt)"]),
  oracle: parseAbi(["function setPrice(uint256 price6)"]),
} as const;

async function write(address: Address, to: Address, data: Hex) {
  // Simulate first so a revert surfaces its decoded reason instead of a hash.
  await publicClient.call({ account: address, to, data });
  // Explicit limit: anvil's estimate for liquidate (escrow -> pool -> vault)
  // falls short and the mined tx runs out of gas.
  const hash = await wallet(address).sendTransaction({ account: address, to, data, gas: 3_000_000n });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`tx reverted: ${hash}`);
  return receipt;
}

async function main() {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const one = 10n ** 6n;

  console.log("1. vault");
  await write(funder, c.LoanToken, encodeFunctionData({ abi: abi.token, functionName: "mint", args: [funder, 50_000n * one] }));
  await write(funder, c.LenderVaultFactory, encodeFunctionData({ abi: abi.factory, functionName: "createVault" }));
  const vaults = (await publicClient.readContract({
    address: c.LenderVaultFactory,
    abi: abi.factory,
    functionName: "vaultsOf",
    args: [funder],
  })) as Address[];
  const vault = vaults[vaults.length - 1];
  await write(funder, c.LoanToken, encodeFunctionData({ abi: abi.token, functionName: "approve", args: [vault, 20_000n * one] }));
  await write(funder, vault, encodeFunctionData({ abi: abi.vault, functionName: "deposit", args: [20_000n * one] }));

  console.log("2. agent");
  const deadline = now + 1_800n;
  const metadataURI = "http://127.0.0.1:4000/api/agents/onboard/local/registration.json";
  const nonce = (await publicClient.readContract({
    address: c.LenderAgentRegistry,
    abi: abi.registry,
    functionName: "consentNonce",
    args: [funder],
  })) as bigint;
  const digest = (await publicClient.readContract({
    address: c.LenderAgentRegistry,
    abi: abi.registry,
    functionName: "runtimeDigest",
    args: [funder, runtime, 0n, vault, keccak256(stringToHex(metadataURI)), nonce, deadline],
  })) as Hex;
  // Anvil signs for its unlocked accounts; viem routes this through personal_sign.
  const consent = (await wallet(runtime).signMessage({
    account: runtime,
    message: { raw: digest },
  })) as Hex;
  await write(
    funder,
    c.LenderAgentRegistry,
    encodeFunctionData({
      abi: abi.registry,
      functionName: "registerAgent",
      args: [runtime, vault, metadataURI, deadline, consent],
    }),
  );

  console.log("3. request + offer + accept");
  const requestReceipt = await write(
    borrower,
    c.CreditMarketplace,
    encodeFunctionData({
      abi: abi.market,
      functionName: "createRequest",
      args: [300n * one, 3, 2_000, 200n * one, 2n * 10n ** 18n, now + 3_600n],
    }),
  );
  const requestId = parseEventLogs({
    abi: abi.market,
    eventName: "RequestCreated",
    logs: requestReceipt.logs,
  })[0]!.args.requestId;
  const offerReceipt = await write(
    runtime,
    c.CreditMarketplace,
    encodeFunctionData({
      abi: abi.market,
      functionName: "submitOffer",
      args: [requestId, 750, 10n ** 18n, now + 1_800n],
    }),
  );
  const offerId = parseEventLogs({
    abi: abi.market,
    eventName: "OfferSubmitted",
    logs: offerReceipt.logs,
  })[0]!.args.offerId;

  await write(borrower, c.CollateralToken, encodeFunctionData({ abi: abi.token, functionName: "mint", args: [borrower, 10n ** 18n] }));
  await write(borrower, c.CollateralToken, encodeFunctionData({ abi: abi.token, functionName: "approve", args: [c.CollateralEscrow, 10n ** 18n] }));
  const loanReceipt = await write(
    borrower,
    c.CreditMarketplace,
    encodeFunctionData({ abi: abi.market, functionName: "acceptOffer", args: [offerId] }),
  );
  const loanId = parseEventLogs({
    abi: abi.market,
    eventName: "OfferAccepted",
    logs: loanReceipt.logs,
  })[0]!.args.loanId;
  console.log(
    JSON.stringify({
      vault,
      requestId: String(requestId),
      offerId: String(offerId),
      loanId: String(loanId),
      acceptTx: loanReceipt.transactionHash,
    }),
  );

  console.log("4. pool funding + price drop");
  await write(funder, c.LoanToken, encodeFunctionData({ abi: abi.token, functionName: "mint", args: [funder, 1_000n * one] }));
  await write(funder, c.LoanToken, encodeFunctionData({ abi: abi.token, functionName: "approve", args: [c.LiquidationPool, 1_000n * one] }));
  await write(funder, c.LiquidationPool, encodeFunctionData({ abi: abi.pool, functionName: "fund", args: [1_000n * one] }));
  await write(keeper, c.PriceOracle, encodeFunctionData({ abi: abi.oracle, functionName: "setPrice", args: [200n * one] }));

  console.log("5. liquidate");
  const liquidation = await write(
    keeper,
    c.InstallmentLoan,
    encodeFunctionData({ abi: abi.loans, functionName: "liquidate", args: [loanId] }),
  );
  console.log(
    JSON.stringify({
      liquidated: true,
      loanId: String(loanId),
      price6: "200000000",
      liquidateTx: liquidation.transactionHash,
    }),
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
