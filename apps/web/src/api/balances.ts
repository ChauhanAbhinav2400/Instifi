import { useEffect, useState } from "react";
import type { Address, Balances } from "./types.ts";
import { useAppConfig } from "../app/ConfigProvider.tsx";
import { useApiQuery, type QueryResult } from "./query.ts";
import { publicClientFromConfig } from "../wallet/chain.ts";
import { erc20Abi } from "../tx/abis.ts";
import { POLL } from "./intervals.ts";

/**
 * Balances come from the platform projection when available. The API contract
 * also allows a direct chain fallback so the Max button and affordability
 * checks still work on deployments where the projection is not wired yet.
 */
export function useBalances(
  address: Address | null,
  options: { poll?: boolean } = {},
): QueryResult<Balances> {
  const config = useAppConfig();
  const poll = options.poll ?? true;
  const query = useApiQuery<Balances>(
    address ? `/api/balances/${address}` : null,
    { interval: poll ? POLL.live : undefined, enabled: Boolean(address) },
  );
  const [fallback, setFallback] = useState<Balances | null>(null);
  const [fallbackFailed, setFallbackFailed] = useState(false);

  useEffect(() => {
    setFallback(null);
    setFallbackFailed(false);
  }, [address]);

  useEffect(() => {
    if (!address || !query.error || fallback || fallbackFailed) return;
    let cancelled = false;
    void (async () => {
      try {
        const client = publicClientFromConfig(config);
        const [native, loan, collateral] = await Promise.all([
          client.getBalance({ address }),
          client.readContract({
            address: config.contracts.LoanToken,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [address],
          }) as Promise<bigint>,
          client.readContract({
            address: config.contracts.CollateralToken,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [address],
          }) as Promise<bigint>,
        ]);
        if (cancelled) return;
        setFallback({
          address,
          native: native.toString(),
          loan: loan.toString(),
          collateral: collateral.toString(),
          associated: null,
        });
      } catch {
        if (!cancelled) setFallbackFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [address, config, fallback, fallbackFailed, query.error]);

  if (fallback && query.error) {
    return { ...query, data: fallback, error: null, loading: false };
  }
  return query;
}
