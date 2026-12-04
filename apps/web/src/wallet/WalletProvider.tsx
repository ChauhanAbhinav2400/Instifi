import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Address, AppConfig } from "../api/types.ts";
import { invalidate } from "../api/query.ts";
import { useToast } from "../ui/Toast.tsx";
import {
  chainIdHex,
  injectedProvider,
  walletErrorCode,
  walletErrorMessage,
  WalletError,
} from "./chain.ts";

export type WalletStatus = "detecting" | "disconnected" | "connecting" | "connected" | "wrong-network";

export type WalletState = {
  status: WalletStatus;
  account: Address | null;
  chainId: number | null;
  hasProvider: boolean;
  lastError: string | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  reconnect: () => Promise<void>;
  switchNetwork: () => Promise<void>;
};

const WalletContext = createContext<WalletState | null>(null);

type Listener = (...args: unknown[]) => void;

export function WalletProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  const toast = useToast();
  const [status, setStatus] = useState<WalletStatus>("detecting");
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [hasProvider, setHasProvider] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const accountRef = useRef<Address | null>(null);
  const listenersRef = useRef<{ provider: Eip1193Provider; handlers: Array<[string, Listener]> } | null>(null);

  const computeStatus = useCallback(
    (nextAccount: Address | null, nextChain: number | null): WalletStatus => {
      if (!nextAccount) return "disconnected";
      if (nextChain === null || nextChain !== config.chainId) return "wrong-network";
      return "connected";
    },
    [config.chainId],
  );

  const apply = useCallback(
    (nextAccount: Address | null, nextChain: number | null) => {
      accountRef.current = nextAccount;
      setAccount(nextAccount);
      setChainId(nextChain);
      setStatus(computeStatus(nextAccount, nextChain));
    },
    [computeStatus],
  );

  const readChain = useCallback(async (provider: Eip1193Provider): Promise<number | null> => {
    try {
      const value = (await provider.request({ method: "eth_chainId" })) as string;
      return Number.parseInt(value, 16);
    } catch {
      return null;
    }
  }, []);

  // Detect and restore a previous authorized account without prompting.
  useEffect(() => {
    const provider = injectedProvider();
    if (!provider) {
      setHasProvider(false);
      setStatus("disconnected");
      return;
    }
    setHasProvider(true);
    let cancelled = false;
    void (async () => {
      try {
        const accounts = (await provider.request({ method: "eth_accounts" })) as Address[];
        if (cancelled) return;
        if (!accounts || accounts.length === 0) {
          apply(null, null);
          return;
        }
        const nextChain = await readChain(provider);
        if (cancelled) return;
        apply(accounts[0], nextChain);
      } catch {
        if (!cancelled) apply(null, null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apply, readChain]);

  // Account and chain listeners are attached once per provider.
  useEffect(() => {
    const provider = injectedProvider();
    if (!provider || !provider.on) return;

    const onAccounts = (...args: unknown[]) => {
      const accounts = (args[0] ?? []) as Address[];
      if (!accounts.length) {
        accountRef.current = null;
        setAccount(null);
        setChainId(null);
        setStatus("disconnected");
        setLastError(null);
        toast.show({ tone: "info", message: "Wallet disconnected." });
        return;
      }
      const next = accounts[0];
      if (next.toLowerCase() === (accountRef.current ?? "").toLowerCase()) return;
      accountRef.current = next;
      setAccount(next);
      setStatus("connecting");
      setLastError(null);
      void readChain(provider).then((nextChain) => {
        if (accountRef.current?.toLowerCase() !== next.toLowerCase()) return;
        setChainId(nextChain);
        setStatus(computeStatus(next, nextChain));
      });
      invalidate(["/api/balances", "/api/loans", "/api/fleet", "/api/agents"]);
      toast.show({
        tone: "warning",
        message: "Wallet account changed. Review the connected address before signing.",
      });
    };

    const onChain = (...args: unknown[]) => {
      const raw = args[0];
      const next = typeof raw === "string" ? Number.parseInt(raw, 16) : Number(raw);
      if (!Number.isFinite(next)) return;
      setChainId(next);
      const current = accountRef.current;
      setStatus(current ? computeStatus(current, next) : "disconnected");
      invalidateAllForChain();
    };

    const handlers: Array<[string, Listener]> = [
      ["accountsChanged", onAccounts],
      ["chainChanged", onChain],
    ];
    for (const [event, handler] of handlers) provider.on(event, handler);
    listenersRef.current = { provider, handlers };
    return () => {
      const current = listenersRef.current;
      if (!current) return;
      for (const [event, handler] of current.handlers) {
        current.provider.removeListener?.(event, handler);
      }
      listenersRef.current = null;
    };
    // chainId is read from state inside the handler; attaching once avoids
    // duplicate listeners during a chain change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computeStatus, toast, readChain]);

  const connect = useCallback(async () => {
    const provider = injectedProvider();
    if (!provider) {
      setHasProvider(false);
      setStatus("disconnected");
      throw new WalletError("No browser wallet detected.");
    }
    setStatus("connecting");
    setLastError(null);
    try {
      const accounts = (await provider.request({ method: "eth_requestAccounts" })) as Address[];
      if (!accounts || accounts.length === 0) {
        setStatus("disconnected");
        throw new WalletError("The wallet returned no account.");
      }
      const nextAccount = accounts[0];
      accountRef.current = nextAccount;
      setAccount(nextAccount);
      const nextChain = await readChain(provider);
      setChainId(nextChain);
      setStatus(computeStatus(nextAccount, nextChain));
      invalidate(["/api/balances"]);
      if (nextChain !== config.chainId) {
        try {
          await switchNetworkInternal(provider, config);
          const switched = await readChain(provider);
          setChainId(switched);
          setStatus(computeStatus(nextAccount, switched));
        } catch (error) {
          setLastError(walletErrorMessage(error));
        }
      }
      toast.show({ tone: "success", message: "Wallet connected." });
    } catch (error) {
      const code = walletErrorCode(error);
      setStatus("disconnected");
      if (code === 4001) {
        setLastError("You rejected the wallet request. Nothing was sent.");
        toast.show({ tone: "warning", message: "You rejected the wallet request. Nothing was sent." });
      } else {
        const message = walletErrorMessage(error);
        setLastError(message);
        toast.show({ tone: "error", message, persistent: true });
      }
      throw error;
    }
  }, [computeStatus, config, readChain, toast]);

  const disconnect = useCallback(async () => {
    const provider = injectedProvider();
    accountRef.current = null;
    setAccount(null);
    setChainId(null);
    setStatus("disconnected");
    setLastError(null);
    invalidate(["/api/balances", "/api/loans", "/api/fleet", "/api/agents"]);
    if (provider) {
      try {
        await provider.request({
          method: "wallet_revokePermissions",
          params: [{ eth_accounts: {} }],
        });
      } catch {
        // Wallets that do not implement the permission API still disconnect locally.
      }
    }
    toast.show({ tone: "info", message: "Wallet disconnected." });
  }, [toast]);

  const reconnect = useCallback(async () => {
    const provider = injectedProvider();
    if (provider) {
      try {
        await provider.request({
          method: "wallet_revokePermissions",
          params: [{ eth_accounts: {} }],
        });
      } catch {
        // Revocation is best effort.
      }
    }
    accountRef.current = null;
    setAccount(null);
    setChainId(null);
    setStatus("disconnected");
    await connect();
  }, [connect]);

  const switchNetwork = useCallback(async () => {
    const provider = injectedProvider();
    if (!provider) throw new WalletError("No browser wallet detected.");
    try {
      await switchNetworkInternal(provider, config);
      const nextChain = await readChain(provider);
      setChainId(nextChain);
      setStatus(computeStatus(accountRef.current, nextChain));
      setLastError(null);
      invalidateAllForChain();
      toast.show({ tone: "success", message: `Network switched to ${config.networkLabel}.` });
    } catch (error) {
      const message = walletErrorMessage(error);
      setLastError(message);
      throw error;
    }
  }, [computeStatus, config, readChain, toast]);

  const value = useMemo<WalletState>(
    () => ({
      status,
      account,
      chainId,
      hasProvider,
      lastError,
      connect,
      disconnect,
      reconnect,
      switchNetwork,
    }),
    [account, chainId, connect, disconnect, hasProvider, lastError, reconnect, status, switchNetwork],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

function invalidateAllForChain() {
  invalidate(["/api/"]);
}

async function switchNetworkInternal(provider: Eip1193Provider, config: AppConfig): Promise<void> {
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: chainIdHex(config.chainId) }],
    });
  } catch (error) {
    if (walletErrorCode(error) !== 4902) throw error;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: chainIdHex(config.chainId),
          chainName: config.networkLabel,
          nativeCurrency: config.nativeCurrency,
          rpcUrls: [config.rpcUrl],
          blockExplorerUrls: config.explorerUrl ? [config.explorerUrl] : undefined,
        },
      ],
    });
  }
}

export function useWallet(): WalletState {
  const context = useContext(WalletContext);
  if (!context) throw new Error("useWallet must be used inside WalletProvider");
  return context;
}