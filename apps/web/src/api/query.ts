import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, isApiError } from "./client.ts";

type CacheEntry = {
  data: unknown;
  error: unknown;
  at: number;
};

const cache = new Map<string, CacheEntry>();
const subscribers = new Set<{ key: string; refresh: (force: boolean) => void }>();

const STALE_MS = 2_000;

export type QueryOptions = {
  /** Poll interval in milliseconds. */
  interval?: number;
  enabled?: boolean;
  staleTime?: number;
  retry?: number;
};

export type QueryResult<T> = {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  refreshing: boolean;
  refetch: () => void;
  updatedAt: number | null;
};

function getCached<T>(key: string): QueryResult<T> {
  const entry = cache.get(key);
  return {
    data: entry?.data as T | undefined,
    error: entry?.error ?? null,
    loading: !entry,
    refreshing: false,
    refetch: () => undefined,
    updatedAt: entry?.at ?? null,
  };
}

export function invalidate(prefix: string | string[]): void {
  const prefixes = Array.isArray(prefix) ? prefix : [prefix];
  for (const [key, entry] of cache) {
    if (prefixes.some((item) => key.startsWith(item))) {
      entry.at = 0;
    }
  }
  for (const subscriber of subscribers) {
    if (prefixes.some((item) => subscriber.key.startsWith(item))) {
      subscriber.refresh(true);
    }
  }
}

export function invalidateAll(): void {
  for (const entry of cache.values()) entry.at = 0;
  for (const subscriber of subscribers) subscriber.refresh(true);
}

export function useApiQuery<T>(
  path: string | null,
  options: QueryOptions = {},
): QueryResult<T> {
  const { interval, enabled = true, staleTime = STALE_MS, retry = 2 } = options;
  const key = path ?? "";
  const active = enabled && Boolean(path);
  const [state, setState] = useState<QueryResult<T>>(() =>
    path ? getCached<T>(key) : { data: undefined, error: null, loading: false, refreshing: false, refetch: () => undefined, updatedAt: null },
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(
    async (force: boolean) => {
      if (!path || !active) return;
      if (inFlight.current) return;
      const cached = cache.get(key);
      if (!force && cached && cached.data !== undefined && Date.now() - cached.at < staleTime) {
        return;
      }
      inFlight.current = true;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setState((previous) => ({
        ...previous,
        loading: previous.data === undefined && !cached?.data,
        refreshing: previous.data !== undefined || Boolean(cached?.data),
        error: previous.data === undefined ? previous.error : null,
      }));
      let attempt = 0;
      for (;;) {
        try {
          const data = await api.get<T>(path, controller.signal);
          const entry = { data, error: null, at: Date.now() } satisfies CacheEntry;
          cache.set(key, entry);
          inFlight.current = false;
          if (mounted.current && !controller.signal.aborted) {
            setState({
              data,
              error: null,
              loading: false,
              refreshing: false,
              refetch: stateRef.current.refetch,
              updatedAt: entry.at,
            });
          }
          return;
        } catch (error) {
          if (controller.signal.aborted) {
            inFlight.current = false;
            return;
          }
          const retryable = !isApiError(error, "not_found") && !isApiError(error, "validation_failed");
          if (retryable && attempt < retry) {
            attempt += 1;
            await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
            continue;
          }
          const previous = cache.get(key);
          const entry = {
            data: previous?.data,
            error,
            at: previous?.at ?? 0,
          } satisfies CacheEntry;
          cache.set(key, entry);
          inFlight.current = false;
          if (mounted.current && !controller.signal.aborted) {
            setState({
              data: entry.data as T | undefined,
              error,
              loading: false,
              refreshing: false,
              refetch: stateRef.current.refetch,
              updatedAt: entry.at || null,
            });
          }
          return;
        }
      }
    },
    [active, key, path, retry, staleTime],
  );

  const refetch = useCallback(() => {
    void load(true);
  }, [load]);

  useEffect(() => {
    mounted.current = true;
    if (!active) {
      setState((previous) =>
        previous.loading
          ? { ...previous, loading: false, refreshing: false }
          : previous,
      );
      return () => {
        mounted.current = false;
      };
    }
    const subscriber = { key, refresh: (force: boolean) => void load(force) };
    subscribers.add(subscriber);
    const cached = cache.get(key);
    if (!cached || cached.data === undefined || Date.now() - cached.at >= staleTime) {
      void load(false);
    } else {
      setState({
        data: cached.data as T,
        error: cached.error,
        loading: false,
        refreshing: false,
        refetch,
        updatedAt: cached.at,
      });
    }
    return () => {
      mounted.current = false;
      subscribers.delete(subscriber);
      abortRef.current?.abort();
    };
  }, [active, key, load, refetch, staleTime]);

  useEffect(() => {
    if (!active || !interval) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, interval);
    return () => window.clearInterval(timer);
  }, [active, interval, load]);

  useEffect(() => {
    if (!active) return;
    const onFocus = () => {
      const cached = cache.get(key);
      if (!cached || Date.now() - cached.at >= staleTime) void load(false);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, key, load, staleTime]);

  return { ...state, refetch };
}

export function toApiError(error: unknown): ApiError | null {
  return error instanceof ApiError ? error : null;
}
