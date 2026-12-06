import type { FinancingRequest } from "../../api/types.ts";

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
