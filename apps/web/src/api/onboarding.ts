import { useApiQuery, type QueryResult } from "./query.ts";
import type { OnboardingRecord } from "./types.ts";
import { POLL } from "./intervals.ts";

/**
 * Operator-scoped queue of invites waiting for registration.
 *
 * The shell owns the 5s poll for the navigation badge. Pages and dialogs pass
 * `poll: false` so they read the same cache entry without scheduling a second
 * interval that would cancel the shell's in-flight fetch.
 */
export function usePendingApprovals(
  operator: string | null,
  options: { poll?: boolean } = {},
): QueryResult<{ items: OnboardingRecord[] }> {
  const poll = options.poll ?? true;
  return useApiQuery<{ items: OnboardingRecord[] }>(
    operator
      ? `/api/agents/onboard?operator=${operator}&status=CONSENTED`
      : null,
    { interval: poll ? POLL.live : undefined, enabled: Boolean(operator) },
  );
}
