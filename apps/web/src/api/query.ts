import { QueryClient, keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, ApiError, isApiError } from "./client.ts";

/**
 * Server-state layer backed by TanStack Query.
 *
 * Pages keep the small `useApiQuery` contract, but the cache, dedupe, background
 * refetch and "keep the previous data while fetching" behaviour come from the
 * library. That is what stops a poll from replacing rendered content with a
 * skeleton and shifting the layout.
 */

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
  /** True only when there is no data to render yet. Never during a refetch. */
  loading: boolean;
  refreshing: boolean;
  refetch: () => void;
  updatedAt: number | null;
};

/**
 * Retrying a rate limit is what turns a busy minute into a storm: every query
 * retries, the bucket stays empty, and the console keeps itself locked out.
 * Only network failures and 5xx are worth another attempt.
 */
function shouldRetry(failureCount: number, error: unknown, max: number): boolean {
  if (failureCount >= max) return false;
  if (isApiError(error)) {
    if (error.status === 0) return true;
    return error.status >= 500;
  }
  return true;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: STALE_MS,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: true,
      retry: (failureCount, error) => shouldRetry(failureCount, error, 2),
    },
  },
});

const keyOf = (path: string) => ["api", path] as const;

/**
 * One 429 is enough: every tab pauses network calls until the server's window
 * resets. Ticking observers keep running, but they fail locally instead of
 * asking the rate limiter for another rejection.
 */
let limitedUntil = 0;

async function fetchApi<T>(path: string, signal: AbortSignal): Promise<T> {
  const waitMs = limitedUntil - Date.now();
  if (waitMs > 0) {
    throw new ApiError({
      status: 429,
      code: "rate_limited",
      message: "The API is rate limiting this console; retrying after the window resets.",
      details: { retryAfterSeconds: Math.ceil(waitMs / 1000) },
    });
  }
  try {
    return await api.get<T>(path, signal);
  } catch (error) {
    if (isApiError(error, "rate_limited")) {
      const retry = Number(error.details?.retryAfterSeconds ?? 30);
      limitedUntil = Date.now() + Math.min(Math.max(retry, 3), 10) * 1000;
    }
    throw error;
  }
}

export function matchesInvalidate(
  path: string,
  prefixes: string[],
  except: string[] = [],
): boolean {
  if (except.some((item) => path.startsWith(item))) return false;
  return prefixes.some((item) => path.startsWith(item));
}

export function invalidate(
  prefix: string | string[],
  options: { except?: string[]; cancelRefetch?: boolean } = {},
): void {
  const prefixes = Array.isArray(prefix) ? prefix : [prefix];
  const except = options.except ?? [];
  void queryClient.invalidateQueries(
    {
      predicate: (query) => {
        const path = query.queryKey[1];
        if (typeof path !== "string") return false;
        // Agent and decision projections share the `/api/agents` prefix, but
        // the onboarding queue is a separate read. Without this, a decision
        // event refetches every agent subresource, including that endpoint.
        return matchesInvalidate(path, prefixes, except);
      },
    },
    // Callers that mirror a live stream must not cancel a poll that is already
    // in flight; joining it keeps the response and avoids a canceled request.
    { cancelRefetch: options.cancelRefetch ?? true },
  );
}

/**
 * The API caches balance reads for 3 s, so a refetch fired right after a write
 * can still get the pre-write value; with a 15 s poll the strip then lagged.
 * Refetch now and once more just after that window.
 */
export const WRITE_SETTLE_MS = 3_500;
export function invalidateAfterWrite(
  prefix: string | string[],
  options: { delayMs?: number; run?: (prefix: string | string[]) => void } = {},
): () => void {
  const run = options.run ?? ((value: string | string[]) => invalidate(value));
  run(prefix);
  const timer = setTimeout(() => run(prefix), options.delayMs ?? WRITE_SETTLE_MS);
  return () => clearTimeout(timer);
}

export function invalidateAll(): void {
  void queryClient.invalidateQueries();
}

export function useApiQuery<T>(
  path: string | null,
  options: QueryOptions = {},
): QueryResult<T> {
  const { interval, enabled = true, staleTime = STALE_MS, retry = 2 } = options;
  const active = enabled && Boolean(path);

  const query = useQuery({
    queryKey: keyOf(path ?? ""),
    queryFn: ({ signal }) => fetchApi<T>(path as string, signal),
    enabled: active,
    refetchInterval: interval ?? false,
    refetchIntervalInBackground: false,
    staleTime,
    placeholderData: keepPreviousData,
    retry: (failureCount, error) => shouldRetry(failureCount, error, retry),
  });

  return {
    data: query.data,
    error: query.error ?? null,
    loading: active && query.isPending,
    refreshing: active && query.isFetching && !query.isPending,
    refetch: () => {
      // Join an in-flight poll instead of cancelling and restarting it.
      void query.refetch({ cancelRefetch: false });
    },
    updatedAt: query.dataUpdatedAt || null,
  };
}

export function toApiError(error: unknown): ApiError | null {
  return error instanceof ApiError ? error : null;
}