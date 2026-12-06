import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PageQuery } from "../apps/api/src/schemas.ts";
import { MAX_PAGE_LIMIT, mergeRequestLists, splitOffers } from "../apps/web/src/features/marketplace/lists.ts";
import type { FinancingRequest, Offer } from "../apps/web/src/api/types.ts";

const request = (requestId: string, status: string, createdAt: number) =>
  ({ requestId, status, createdAt }) as unknown as FinancingRequest;

test("the web page limit is the API's maximum page size", () => {
  assert.equal(PageQuery.parse({ limit: String(MAX_PAGE_LIMIT) }).limit, MAX_PAGE_LIMIT);
  assert.equal(PageQuery.safeParse({ limit: String(MAX_PAGE_LIMIT + 1) }).success, false);
});

test("open and funded pages merge newest first, one row per request", () => {
  const open = [request("3", "OPEN", 30), request("1", "OPEN", 10)];
  const funded = [request("2", "FUNDED", 20), request("3", "OPEN", 30), request("4", "CANCELLED", 40)];
  assert.deepEqual(
    mergeRequestLists(open, funded).map((item) => item.requestId),
    ["3", "2", "1"],
  );
  assert.deepEqual(mergeRequestLists(undefined, null), []);
});

test("list reads that feed whole-page views ask for the maximum page", () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(`../apps/web/src/features/${path}`, import.meta.url)), "utf8");
  for (const path of ["overview/OverviewPage.tsx", "agents/AgentDirectoryPage.tsx"]) {
    assert.match(read(path), /"\/api\/agents\?(source=db&)?limit=100"/, path);
  }
  const marketplace = read("marketplace/MarketplacePage.tsx");
  assert.ok(marketplace.includes("/api/agents?limit=${MAX_PAGE_LIMIT}"));
  assert.ok(marketplace.includes("/offers?limit=${MAX_PAGE_LIMIT}"));
  assert.ok(marketplace.includes("/api/market/requests?status=OPEN&limit=${MAX_PAGE_LIMIT}"));
  assert.ok(marketplace.includes("/api/market/requests?status=FUNDED&limit=${MAX_PAGE_LIMIT}"));
});

test("only live and accepted offers are shown by default; the rest is history", () => {
  const statuses: Array<Offer["status"]> = ["RESERVED", "ACCEPTED", "REPLACED", "EXPIRED", "REJECTED", "CANCELLED"];
  const { current, history } = splitOffers(statuses.map((status) => ({ status })));
  assert.deepEqual(current.map((offer) => offer.status), ["RESERVED", "ACCEPTED"]);
  assert.deepEqual(history.map((offer) => offer.status), ["REPLACED", "EXPIRED", "REJECTED", "CANCELLED"]);
});

test("FUNDED requests are called Funded everywhere on the board", () => {
  const page = readFileSync(
    fileURLToPath(new URL("../apps/web/src/features/marketplace/MarketplacePage.tsx", import.meta.url)),
    "utf8",
  );
  assert.ok(page.includes("fundedRequests.length} funded."));
  assert.ok(page.includes("Funded · {fundedRequests.length}"));
  assert.ok(!/Accepted · \{fundedRequests/.test(page));
  assert.ok(page.includes("Show history ("));
});
