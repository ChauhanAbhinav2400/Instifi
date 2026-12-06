import type { FinancingRequest, Offer } from "../../api/types.ts";

/** The largest page the API serves (PageQuery max). */
export const MAX_PAGE_LIMIT = 100;

const createdAtOf = (request: FinancingRequest): number =>
  typeof request.createdAt === "number" ? request.createdAt : Date.parse(String(request.createdAt)) || 0;

/**
 * OPEN and FUNDED requests are read as separate pages so a long tail of
 * cancelled or expired requests cannot crowd the open ones out of one page.
 * Merge them newest first, one row per request.
 */
export function mergeRequestLists(
  ...lists: Array<FinancingRequest[] | null | undefined>
): FinancingRequest[] {
  const byId = new Map<string, FinancingRequest>();
  for (const list of lists) {
    for (const request of list ?? []) {
      if (request.status !== "OPEN" && request.status !== "FUNDED") continue;
      if (!byId.has(request.requestId)) byId.set(request.requestId, request);
    }
  }
  return [...byId.values()].sort((a, b) => createdAtOf(b) - createdAtOf(a));
}

/**
 * The board shows what a borrower acts on: live (RESERVED) offers and the
 * ACCEPTED one. Replaced, expired, rejected and cancelled offers are history,
 * kept behind a toggle as the audit view.
 */
export function splitOffers<T extends Pick<Offer, "status">>(offers: T[]): { current: T[]; history: T[] } {
  const current: T[] = [];
  const history: T[] = [];
  for (const offer of offers) {
    if (offer.status === "RESERVED" || offer.status === "ACCEPTED") current.push(offer);
    else history.push(offer);
  }
  return { current, history };
}
