import { useCallback, useEffect, useState } from "react";
import type { Address } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { publicClientFromConfig } from "../../wallet/chain.ts";
import { vaultFactoryAbi } from "../../tx/abis.ts";

export type OperatorVaults = {
  vaults: Address[];
  loading: boolean;
  error: unknown;
  refetch: () => void;
};

/**
 * Reads the operator's vaults straight from `LenderVaultFactory.vaultsOf`.
 * The vault is the unit of onboarding: it must exist before an invite can be
 * prepared, and it is owned by the operator wallet that created it.
 */
export function useOperatorVaults(operator: Address | null): OperatorVaults {
  const config = useAppConfig();
  const factory = config.contracts.LenderVaultFactory ?? null;
  const [vaults, setVaults] = useState<Address[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);

  const refetch = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!operator || !factory) {
      setVaults([]);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const client = publicClientFromConfig(config);
        const result = (await client.readContract({
          address: factory,
          abi: vaultFactoryAbi,
          functionName: "vaultsOf",
          args: [operator],
        })) as readonly Address[];
        if (cancelled) return;
        setVaults([...result]);
        setError(null);
      } catch (cause) {
        if (!cancelled) setError(cause);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [config, factory, operator, nonce]);

  return { vaults, loading, error, refetch };
}
