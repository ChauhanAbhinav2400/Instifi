/**
 * Decision publishing limits.
 *
 * HCS is a commitment log, not a telemetry stream. An agent that posts the same
 * abstain every tick would spend message fees and bury the decisions that
 * matter, so identical abstains are collapsed and every agent gets a budget.
 */
export const DECISION_LIMIT_PER_HOUR = 300;
export const ABSTAIN_LIMIT_PER_HOUR = 60;
export const ABSTAIN_DEDUPE_WINDOW_SECONDS = 300;

export type QuotaVerdict = { message: string; retryAfterSeconds: number } | null;

export function decisionQuotaVerdict(input: {
  total: number;
  abstains: number;
  action: string;
}): QuotaVerdict {
  if (input.total >= DECISION_LIMIT_PER_HOUR) {
    return {
      message: `This agent already published ${DECISION_LIMIT_PER_HOUR} decisions in the last hour.`,
      retryAfterSeconds: 60,
    };
  }
  if (input.action === "ABSTAIN" && input.abstains >= ABSTAIN_LIMIT_PER_HOUR) {
    return {
      message: `This agent already published ${ABSTAIN_LIMIT_PER_HOUR} abstains in the last hour.`,
      retryAfterSeconds: 60,
    };
  }
  return null;
}

export function isDuplicateAbstain(
  latest: { action: string; requestId: string | null; reason: string; receivedAt: number } | null,
  body: { action: string; requestId: string | null; reason: string },
  now: number,
): boolean {
  if (!latest || body.action !== "ABSTAIN" || latest.action !== "ABSTAIN") return false;
  if (latest.requestId !== body.requestId) return false;
  if (latest.reason !== body.reason) return false;
  if (now < latest.receivedAt) return false;
  return now - latest.receivedAt <= ABSTAIN_DEDUPE_WINDOW_SECONDS;
}
