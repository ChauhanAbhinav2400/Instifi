import { z } from "zod";

/**
 * Error registry from plan `20-api.md` §7. Status and retryability are fixed
 * here; routes never choose a status inline.
 */
const REGISTRY = {
  invalid_request: [400, false],
  wrong_chain: [400, false],
  idempotency_key_required: [400, false],
  mcp_invalid_arguments: [400, false],
  unauthorized: [401, false],
  invite_signature_invalid: [401, false],
  join_signature_invalid: [401, false],
  consent_signature_invalid: [401, false],
  decision_invalid_signature: [401, false],
  heartbeat_invalid_signature: [401, false],
  forbidden: [403, false],
  runtime_mismatch: [403, false],
  agent_ineligible: [403, false],
  offer_not_owned: [403, false],
  not_borrower: [403, false],
  decision_unknown_agent: [403, false],
  not_found: [404, false],
  onboarding_not_found: [404, false],
  agent_not_found: [404, false],
  request_not_found: [404, false],
  offer_not_found: [404, false],
  loan_not_found: [404, false],
  mcp_tool_not_found: [404, false],
  method_not_allowed: [405, false],
  conflict: [409, false],
  onboarding_cancelled: [409, false],
  invalid_state_transition: [409, false],
  join_already_consumed: [409, false],
  consent_already_consumed: [409, false],
  registration_tx_failed: [409, false],
  registration_mismatch: [409, false],
  metadata_hash_mismatch: [409, false],
  request_closed: [409, false],
  offer_unavailable: [409, false],
  duplicate_active_offer: [409, false],
  vault_liquidity_insufficient: [409, false],
  reservation_not_live: [409, false],
  cleanup_not_applicable: [409, false],
  simulation_reverted: [409, false],
  loan_not_active: [409, false],
  not_overdue: [409, false],
  loan_not_liquidatable: [409, false],
  liquidation_healthy: [409, false],
  liquidation_pool_insufficient: [409, false],
  needs_association: [409, false],
  faucet_account_missing: [409, false],
  decision_duplicate: [409, false],
  idempotency_conflict: [409, false],
  idempotency_in_progress: [409, true],
  onboarding_expired: [410, false],
  request_expired: [410, false],
  offer_expired: [410, false],
  payment_window_closed: [410, false],
  payload_too_large: [413, false],
  policy_too_large: [413, false],
  unsupported_media_type: [415, false],
  unprocessable: [422, false],
  operator_runtime_same: [422, false],
  invite_deadline_invalid: [422, false],
  metadata_uri_invalid: [422, false],
  borrower_limits_exceeded: [422, false],
  collateral_limits_exceeded: [422, false],
  invalid_expiry: [422, false],
  invalid_bounds: [422, false],
  invalid_policy: [422, false],
  repayment_amount_mismatch: [422, false],
  decision_window_expired: [422, false],
  rate_limited: [429, true],
  faucet_cooldown: [429, true],
  internal_error: [500, true],
  faucet_failed: [500, true],
  mcp_execution_failed: [500, true],
  unavailable: [503, true],
  upstream_timeout: [503, true],
  indexer_lagging: [503, true],
  oracle_stale: [503, true],
  oracle_unavailable: [503, true],
  hcs_degraded: [503, true],
  not_configured: [503, false],
  manifest_invalid: [503, false],
  faucet_not_configured: [503, false],
  hcs_not_configured: [503, false],
} as const satisfies Record<string, readonly [number, boolean]>;

export type ErrorCode = keyof typeof REGISTRY;

export const ERROR_CODES = Object.keys(REGISTRY) as [ErrorCode, ...ErrorCode[]];

export const ErrorCodeSchema = z.enum(ERROR_CODES);

export const ErrorBody = z
  .object({
    error: z
      .object({
        code: ErrorCodeSchema,
        message: z.string().min(1).max(300),
        requestId: z.string().min(8).max(64),
        retryable: z.boolean(),
        details: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
  })
  .strict();

export type ErrorBody = z.infer<typeof ErrorBody>;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }

  get status(): number {
    return REGISTRY[this.code][0];
  }

  get retryable(): boolean {
    return REGISTRY[this.code][1];
  }

  toBody(requestId: string): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message.slice(0, 300),
        requestId,
        retryable: this.retryable,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

/** Zod issues without submitted values, per `20-api.md` §5. */
export const zodIssues = (error: z.ZodError) => ({
  issues: error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.map((part) => (typeof part === "symbol" ? String(part) : part)),
    code: issue.code,
  })),
});

export function parseWith<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError("invalid_request", "Request validation failed.", zodIssues(result.error));
  }
  return result.data;
}