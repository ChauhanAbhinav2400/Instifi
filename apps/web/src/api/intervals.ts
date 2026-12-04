/**
 * Poll cadences for the console.
 *
 * The SSE stream invalidates the queries a change actually touches, so polling
 * is a fallback for a missed frame, not the primary update path. A demo room
 * full of tabs multiplies every interval by the number of open consoles, and
 * the API's budget is per IP, so these stay deliberately slow.
 */
export const POLL = {
  /** Live numbers and lists that also move on stream events. */
  live: 15_000,
  /** Health, diagnostics and slow-moving totals. */
  slow: 30_000,
} as const;
