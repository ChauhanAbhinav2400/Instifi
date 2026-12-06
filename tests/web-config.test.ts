import { test } from "node:test";
import assert from "node:assert/strict";
import { adaptConfig } from "../apps/web/src/api/normalize.ts";

const ADDRESS = "0x3020260cAcb5F509bf3072b5854f405560241dfA";

function config(contracts: Record<string, string>) {
  return {
    schemaVersion: "instifi.api",
    name: "InstiFi",
    network: "hedera-testnet",
    chainId: 296,
    contracts,
    loanAsset: { symbol: "iUSDC", decimals: 6, kind: "hts", address: "0x0000000000000000000000000000000000B2e15a" },
    collateralAsset: { symbol: "tWETH", decimals: 18, address: "0x0000000000000000000000000000000000000004" },
    schedule: {},
    capabilities: {},
  };
}

test("the vault factory survives config normalization", () => {
  const out = adaptConfig(
    config({
      CreditMarketplace: "0x0000000000000000000000000000000000000001",
      InstallmentLoan: "0x0000000000000000000000000000000000000002",
      LenderAgentRegistry: "0x0000000000000000000000000000000000000003",
      LenderVaultFactory: ADDRESS,
      CollateralEscrow: "0x0000000000000000000000000000000000000005",
      LoanToken: "0x0000000000000000000000000000000000000006",
      CollateralToken: "0x0000000000000000000000000000000000000007",
    }),
  ) as { contracts: Record<string, string | undefined> };

  // The console offers "Create lender vault" only when this is present, so a
  // dropped key silently disables the first onboarding step.
  assert.equal(out.contracts.LenderVaultFactory, ADDRESS);
});

test("a deployment without a factory reports undefined, not the zero address", () => {
  const out = adaptConfig(config({})) as { contracts: Record<string, string | undefined> };
  assert.equal(out.contracts.LenderVaultFactory, undefined);
});
test("the browser RPC prefers /api/config, then VITE_RPC_URL, then the network default", async () => {
  const { rpcFor } = await import("../apps/web/src/api/normalize.ts");
  assert.equal(rpcFor("anvil-test", 31337, { rpcUrl: "http://a:1" }, "http://b:2"), "http://a:1");
  assert.equal(rpcFor("anvil-test", 31337, {}, "http://127.0.0.1:8546"), "http://127.0.0.1:8546");
  assert.equal(rpcFor("anvil-test", 31337, {}, undefined), "http://127.0.0.1:8545");
  assert.equal(rpcFor("hedera-testnet", 296, {}, undefined), "https://testnet.hashio.io/api");
});
