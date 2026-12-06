/**
 * Deduplicate onboarding status frames.
 *
 * The onboarding list route runs lazy expiry on every read and publishes an
 * `onboarding.status` frame even when the invite is already EXPIRED. Reacting
 * to every repeated frame invalidates the query that produced it, so one poll
 * becomes a request storm. Track the last status seen per invite and only
 * invalidate on a real transition; the 5s poll still covers removals.
 */
export const MAX_TRACKED_ONBOARDING = 512;

export function onboardingEventKey(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as { inviteId?: unknown; status?: unknown };
  if (typeof record.inviteId !== "string" || typeof record.status !== "string") {
    return null;
  }
  return `${record.inviteId}:${record.status}`;
}

/**
 * Returns true when this frame reports an invite state we have not seen.
 * A malformed payload returns true so an unknown frame is never silently lost.
 */
export function firstOnboardingTransition(
  seen: Set<string>,
  payload: unknown,
): boolean {
  const key = onboardingEventKey(payload);
  if (!key) return true;
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > MAX_TRACKED_ONBOARDING) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}
