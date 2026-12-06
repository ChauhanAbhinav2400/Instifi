import fs from "node:fs";
import path from "node:path";
import { createPublicClient, http, type Address } from "viem";
import { REPO_ROOT, RPC_URL, readState } from "./env.ts";

const client = createPublicClient({ transport: http(RPC_URL) });

function abi(name: string) {
  const file = path.join(REPO_ROOT, `contracts/out/${name}.sol/${name}.json`);
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { abi: any[] }).abi;
}

function contract(name: string): Address {
  const address = readState()?.contracts?.[name];
  if (!address) throw new Error(`${name} address is not in the stack state`);
  return address as Address;
}

export async function loanOnChain(loanId: bigint | string) {
  return (await client.readContract({
    address: contract("InstallmentLoan"),
    abi: abi("InstallmentLoan"),
    functionName: "getLoan",
    args: [BigInt(loanId)],
  })) as { paidCount: number; installmentCount: number; status: number };
}

export async function loanIdOfRequest(requestId: string): Promise<bigint> {
  const total = (await client.readContract({
    address: contract("InstallmentLoan"),
    abi: abi("InstallmentLoan"),
    functionName: "loanCount",
  }).catch(() => null)) as bigint | null;
  const max = total ?? 50n;
  for (let id = 1n; id <= max; id++) {
    const loan = (await loanOnChain(id).catch(() => null)) as { requestId?: bigint } | null;
    if (loan && String(loan.requestId) === requestId) return id;
  }
  throw new Error(`no loan for request ${requestId}`);
}

/** Free iUSDC (6 decimals, as a number) in the newest vault the operator owns. */
export async function operatorVaultFree(operator: Address): Promise<number> {
  const vaults = (await client.readContract({
    address: contract("LenderVaultFactory"),
    abi: abi("LenderVaultFactory"),
    functionName: "vaultsOf",
    args: [operator],
  })) as Address[];
  const vault = vaults[vaults.length - 1];
  const free = (await client.readContract({
    address: vault,
    abi: abi("LenderVault"),
    functionName: "availableLiquidity",
  })) as bigint;
  return Number(free) / 1e6;
}
