import { useEffect, useMemo, useState } from "react";
import { useRouter } from "../../router.tsx";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useApiQuery, invalidate } from "../../api/query.ts";
import type { AgentSummary, FinancingRequest, Offer } from "../../api/types.ts";
import { formatBps, formatDateTime, formatRelative, formatToken, shortAddress, shortHash } from "../../api/format.ts";
import { Badge, StatusBadge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { DefinitionList, PageHeading, Panel } from "../../ui/Panel.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { SpotlightCard } from "../../ui/reactbits/SpotlightCard.tsx";
import { useTx } from "../../tx/useTx.ts";
import { marketplaceAbi } from "../../tx/abis.ts";
import {
  agentName,
  identityCopy,
  lastDecisionCopy,
  vaultValue,
} from "../shared/agentPresentation.ts";
import { CreateRequestDialog } from "../requests/CreateRequestDialog.tsx";
import { AcceptOfferDialog } from "./AcceptOfferDialog.tsx";
import { POLL } from "../../api/intervals.ts";
import { MAX_PAGE_LIMIT, mergeRequestLists, splitOffers } from "./lists.ts";

type RequestList = { requests: FinancingRequest[]; nextCursor: string | null };
type SortKey = "aprBps" | "installment" | "collateralRequired" | "totalRepayment";

const SORT_LABELS: Record<SortKey, string> = {
  aprBps: "APR",
  installment: "Installment",
  collateralRequired: "Collateral",
  totalRepayment: "Total repayment",
};

export default function MarketplacePage() {
  const config = useAppConfig();
  const wallet = useWallet();
  const router = useRouter();
  const selectedId = router.params.requestId ?? null;
  const [createOpen, setCreateOpen] = useState(false);
  const [sort, setSort] = useState<SortKey>("aprBps");
  const [sortAnnouncement, setSortAnnouncement] = useState("");
  const [reviewOfferId, setReviewOfferId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  // One page per status: a single mixed page lets cancelled and expired rows
  // crowd open requests out.
  const openPage = useApiQuery<RequestList>(
    `/api/market/requests?status=OPEN&limit=${MAX_PAGE_LIMIT}`,
    { interval: POLL.live },
  );
  const fundedPage = useApiQuery<RequestList>(
    `/api/market/requests?status=FUNDED&limit=${MAX_PAGE_LIMIT}`,
    { interval: POLL.live },
  );
  const agents = useApiQuery<{ agents: AgentSummary[] }>(`/api/agents?limit=${MAX_PAGE_LIMIT}`, {
    interval: POLL.live,
  });
  const detail = useApiQuery<{ request: FinancingRequest }>(
    selectedId ? `/api/market/requests/${selectedId}` : null,
    { interval: POLL.live, enabled: Boolean(selectedId) },
  );
  const offers = useApiQuery<{ offers: Offer[] }>(
    selectedId ? `/api/market/requests/${selectedId}/offers?limit=${MAX_PAGE_LIMIT}` : null,
    { interval: POLL.live, enabled: Boolean(selectedId) },
  );

  useEffect(() => {
    setReviewOfferId(null);
  }, [wallet.account]);

  useEffect(() => {
    setShowHistory(false);
  }, [selectedId]);

  const list = useMemo(
    () => mergeRequestLists(openPage.data?.requests, fundedPage.data?.requests),
    [openPage.data, fundedPage.data],
  );
  const requestsLoading = openPage.loading && !openPage.data;
  const requestsError = openPage.data ? null : openPage.error;
  const refetchRequests = () => {
    openPage.refetch();
    fundedPage.refetch();
  };
  // A funded request is a past financing round that found a lender, so it stays
  // visible next to the open ones instead of disappearing from the board.
  const openRequests = list.filter((request) => request.status === "OPEN");
  const fundedRequests = list.filter((request) => request.status === "FUNDED");

  const selectedRequest =
    detail.data?.request ?? list.find((request) => request.requestId === selectedId) ?? null;

  const agentMap = useMemo(() => {
    const map = new Map<string, AgentSummary>();
    for (const agent of agents.data?.agents ?? []) map.set(agent.agentId, agent);
    return map;
  }, [agents.data]);

  const requestOpen = selectedRequest?.status === "OPEN";
  const accountIsBorrower = Boolean(
    wallet.account && selectedRequest && selectedRequest.borrower.toLowerCase() === wallet.account.toLowerCase(),
  );

  const executable = (offer: Offer): boolean => {
    if (!selectedRequest) return false;
    const expiry = typeof offer.expiresAt === "number" ? offer.expiresAt * 1000 : Date.parse(String(offer.expiresAt));
    return (
      offer.status === "RESERVED" &&
      !offer.cleanupPending &&
      requestOpen &&
      Number.isFinite(expiry) &&
      Date.now() < expiry &&
      accountIsBorrower
    );
  };

  const sortedOffers = useMemo(() => {
    const items = offers.data?.offers ?? [];
    return [...items].sort((a, b) => {
      if (sort === "aprBps") return a.aprBps - b.aprBps;
      const left = BigInt(a[sort] ?? "0");
      const right = BigInt(b[sort] ?? "0");
      return left === right ? 0 : left < right ? -1 : 1;
    });
  }, [offers.data, sort]);

  const acceptedCount = sortedOffers.filter((offer) => offer.status === "ACCEPTED").length;
  const { current: currentOffers, history: offerHistory } = splitOffers(sortedOffers);
  const visibleOffers = showHistory ? sortedOffers : currentOffers;
  const executableCount = sortedOffers.filter(executable).length;
  const reviewOffer = sortedOffers.find((offer) => offer.offerId === reviewOfferId) ?? null;
  const reviewAgent = reviewOffer ? agentMap.get(reviewOffer.agentId) ?? null : null;

  const releaseOffer = useTx({ config });
  const rejectOffer = useTx({ config });
  const cancelRequest = useTx({ config });

  const release = async (offer: Offer) => {
    await releaseOffer.run({
      steps: [
        {
          kind: "contract",
          label: `Release stale reservation for offer ${offer.offerId}`,
          address: config.contracts.CreditMarketplace,
          abi: marketplaceAbi,
          functionName: "releaseStaleOffer",
          args: [BigInt(offer.offerId)],
        },
      ],
      refresh: ["/api/market", "/api/agents", "/api/vaults/summary"],
      successMessage: "Reservation released.",
    });
  };

  const reject = async (offer: Offer) => {
    await rejectOffer.run({
      steps: [
        {
          kind: "contract",
          label: `Reject offer ${offer.offerId}`,
          address: config.contracts.CreditMarketplace,
          abi: marketplaceAbi,
          functionName: "rejectOffer",
          args: [BigInt(offer.offerId)],
        },
      ],
      refresh: ["/api/market", "/api/agents", "/api/vaults/summary"],
      successMessage: "Offer rejected. The reservation was released.",
    });
  };

  const cancel = async (request: FinancingRequest) => {
    const outcome = await cancelRequest.run({
      steps: [
        {
          kind: "contract",
          label: `Cancel request ${request.requestId}`,
          address: config.contracts.CreditMarketplace,
          abi: marketplaceAbi,
          functionName: "cancelRequest",
          args: [BigInt(request.requestId)],
        },
      ],
      refresh: ["/api/market", "/api/agents", "/api/vaults/summary"],
      successMessage: "Request cancelled. Losing reservations can now be released by anyone.",
    });
    if (outcome) {
      invalidate(["/api/market"]);
      detail.refetch();
    }
  };

  const requestRow = (request: FinancingRequest) => (
    <button
      type="button"
      key={request.requestId}
      className="request-row"
      role="listitem"
      aria-current={request.requestId === selectedId ? "true" : undefined}
      onClick={() => router.navigate(`/marketplace/${request.requestId}`)}
    >
      <span className="request-row-title">
        <span>Request #{request.requestId}</span>
        <span className="mono">{formatToken(request.principal, config.loanAsset.decimals, config.loanAsset.symbol)}</span>
      </span>
      <span className="request-row-meta">
        {request.durationMonths} months · max {formatBps(request.maxAprBps)} ·{" "}
        {shortAddress(request.borrower)}
      </span>
      <span className="request-row-meta">
        {request.status === "FUNDED" ? "Funded" : `Expires ${formatRelative(request.expiresAt)}`} ·{" "}
        {request.offerCount !== undefined ? `${request.offerCount} offers` : "offers live"}
      </span>
    </button>
  );

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Marketplace"
        subtitle="Executable offers from registered lender vaults. Terms are on-chain, not quotes."
        actions={
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            New financing request
          </Button>
        }
      />

      <div className="sidebar-layout">
        <Panel
          title="Requests"
          description={`${openRequests.length} open · ${fundedRequests.length} funded.`}
          className="sticky-panel"
        >
          <DataState
            state={
              requestsLoading
                ? "loading"
                : requestsError
                  ? "error"
                  : list.length === 0
                    ? "empty"
                    : "success"
            }
            error={requestsError}
            onRetry={refetchRequests}
            emptyTitle="No requests yet."
            emptyBody="Publish terms and independent lenders can discover the request."
            emptyAction={
              <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                New request
              </Button>
            }
          >
            <div className="stack stack-3">
              {openRequests.length > 0 ? (
                <div className="stack stack-2">
                  <p className="muted">Open · {openRequests.length}</p>
                  <div className="request-list" role="list">
                    {openRequests.map((request) => requestRow(request))}
                  </div>
                </div>
              ) : null}
              {fundedRequests.length > 0 ? (
                <div className="stack stack-2">
                  <p className="muted">Funded · {fundedRequests.length}</p>
                  <div className="request-list" role="list">
                    {fundedRequests.map((request) => requestRow(request))}
                  </div>
                </div>
              ) : null}
            </div>
          </DataState>
        </Panel>

        <div className="stack stack-6">
          {!selectedId ? (
            <Panel title="Select a request">
              <DataState
                state="empty"
                emptyTitle="Choose a request."
                emptyBody="Select a row to see its full terms, request hash, and executable offers."
              />
            </Panel>
          ) : detail.loading && !detail.data ? (
            <Panel title="Request">
              <DataState state="loading" loadingLabel="Reading the request." />
            </Panel>
          ) : detail.error && !detail.data ? (
            <Panel title="Request">
              <DataState state="error" error={detail.error} onRetry={detail.refetch} />
            </Panel>
          ) : !selectedRequest ? (
            <Panel title="Request">
              <DataState
                state="empty"
                emptyTitle="That record no longer exists."
                emptyBody="The request may have been filled or cancelled."
                emptyAction={<Button size="sm" onClick={refetchRequests}>Refresh requests</Button>}
              />
            </Panel>
          ) : (
            <>
              <RequestSummary
                request={selectedRequest}
                canCancel={accountIsBorrower && selectedRequest.status === "OPEN"}
                cancelling={cancelRequest.busy}
                onCancel={() => void cancel(selectedRequest)}
              />

              {cancelRequest.state.phase !== "idle" ? (
                <div className="status-note">{cancelRequest.state.error ?? cancelRequest.state.message ?? "Cancelling the request."}</div>
              ) : null}

              <Panel
                title="Offers"
                description="Live offers and the accepted one. APR, installment, and total come from the contract."
                actions={
                  <div className="sort-row">
                    <span className="muted" aria-live="polite">
                      {executableCount} executable {executableCount === 1 ? "offer" : "offers"}
                      {acceptedCount > 0 ? ` · ${acceptedCount} accepted` : ""}
                    </span>
                    {offerHistory.length > 0 ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-pressed={showHistory}
                        onClick={() => setShowHistory((value) => !value)}
                      >
                        {showHistory ? "Hide history" : `Show history (${offerHistory.length})`}
                      </Button>
                    ) : null}
                    <label className="field" htmlFor="offer-sort">
                      <span className="field-label">Sort offers</span>
                      <select
                        id="offer-sort"
                        className="select"
                        value={sort}
                        onChange={(event) => {
                          const value = event.target.value as SortKey;
                          setSort(value);
                          setSortAnnouncement(`${sortedOffers.length} offers sorted by ${SORT_LABELS[value]}.`);
                        }}
                      >
                        {(Object.keys(SORT_LABELS) as SortKey[]).map((key) => (
                          <option key={key} value={key}>
                            {SORT_LABELS[key]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <span id="offer-sort-status" className="sr-only" aria-live="polite">{sortAnnouncement}</span>
                  </div>
                }
              >
                <DataState
                  state={
                    offers.loading && !offers.data
                      ? "loading"
                      : offers.error && !offers.data
                        ? "error"
                        : visibleOffers.length === 0
                          ? "empty"
                          : "success"
                  }
                  error={offers.error}
                  onRetry={offers.refetch}
                  emptyTitle="Lenders are evaluating."
                  emptyBody={
                    offerHistory.length > 0
                      ? "No live offers right now. Earlier offers are under Show history."
                      : "No live offers to show yet. The list refreshes every three seconds."
                  }
                >
                  <ul className="offer-grid">
                    {visibleOffers.map((offer) => {
                      const agent = agentMap.get(offer.agentId) ?? null;
                      return (
                        <li key={offer.offerId}>
                          <OfferCard
                            offer={offer}
                            agent={agent}
                            request={selectedRequest}
                            executable={executable(offer)}
                            reason={offerBlockedReason(offer, selectedRequest, wallet.account, accountIsBorrower)}
                            onReview={() => setReviewOfferId(offer.offerId)}
                            onReject={() => void reject(offer)}
                            onRelease={() => void release(offer)}
                            pending={releaseOffer.busy || rejectOffer.busy}
                          />
                        </li>
                      );
                    })}
                  </ul>
                </DataState>
              </Panel>

              <Panel title="Request hash" description="The terms hash is written by the marketplace at creation." tone="muted">
                <CopyValue value={selectedRequest.termsHash} display={shortHash(selectedRequest.termsHash)} label="Copy request terms hash" />
                <p className="hint">
                  The hash commits to the chain, marketplace, borrower, principal, term, APR,
                  installment cap, collateral cap, expiry, and token addresses. The UI never
                  recomputes it.
                </p>
              </Panel>
            </>
          )}
        </div>
      </div>

      <AcceptOfferDialog
        open={Boolean(reviewOffer)}
        offer={reviewOffer}
        request={selectedRequest}
        agent={reviewAgent}
        onClose={() => setReviewOfferId(null)}
      />

      <CreateRequestDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
}

function RequestSummary({
  request,
  canCancel,
  cancelling,
  onCancel,
}: {
  request: FinancingRequest;
  canCancel: boolean;
  cancelling: boolean;
  onCancel: () => void;
}) {
  const config = useAppConfig();
  const wallet = useWallet();
  return (
    <Panel
      title={`Request #${request.requestId}`}
      description={`Borrower ${shortAddress(request.borrower, 6)} · created ${formatDateTime(request.createdAt)}`}
      actions={
        <div className="cluster">
          <StatusBadge status={request.status} />
          {request.status === "OPEN" && wallet.account && request.borrower.toLowerCase() !== wallet.account.toLowerCase() ? (
            <Badge tone="neutral">Read only</Badge>
          ) : null}
        </div>
      }
      footer={
        canCancel ? (
          <div className="cluster-between">
            <span className="hint">Cancelling leaves existing offers for anyone to release.</span>
            <Button variant="danger" size="sm" onClick={onCancel} loading={cancelling}>
              Cancel request
            </Button>
          </div>
        ) : null
      }
    >
      <div className="split">
        <DefinitionList
          items={[
            { term: "Principal", value: formatToken(request.principal, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
            { term: "Installments", value: `${request.durationMonths} monthly`, mono: true },
            { term: "Maximum APR", value: formatBps(request.maxAprBps), mono: true },
            {
              term: "Maximum installment",
              value: formatToken(request.maxInstallment ?? request.maxMonthlyPayment, config.loanAsset.decimals, config.loanAsset.symbol),
              mono: true,
            },
            {
              term: "Collateral cap",
              value: formatToken(request.maxCollateral, config.collateralAsset.decimals, config.collateralAsset.symbol),
              mono: true,
            },
          ]}
        />
        <DefinitionList
          items={[
            { term: "Borrower", value: <CopyValue value={request.borrower} display={shortAddress(request.borrower, 6)} label="Copy borrower address" /> },
            { term: "Expires", value: `${formatDateTime(request.expiresAt)} (${formatRelative(request.expiresAt)})` },
            { term: "Status", value: request.status },
            { term: "Request hash", value: <CopyValue value={request.termsHash} display={shortHash(request.termsHash)} label="Copy request hash" /> },
            { term: "Created", value: formatDateTime(request.createdAt) },
          ]}
        />
      </div>
    </Panel>
  );
}

function OfferCard({
  offer,
  agent,
  request,
  executable,
  reason,
  onReview,
  onReject,
  onRelease,
  pending,
}: {
  offer: Offer;
  agent: AgentSummary | null;
  request: FinancingRequest;
  executable: boolean;
  reason: string | null;
  onReview: () => void;
  onReject: () => void;
  onRelease: () => void;
  pending: boolean;
}) {
  const config = useAppConfig();
  const wallet = useWallet();
  const identity = identityCopy(agent?.identity ?? null);
  const identityClass = !identity
    ? ""
    : identity.tone === "danger" ? "identity-danger" : identity.tone === "warning" ? "identity-warning" : identity.tone === "success" ? "identity-success" : "";
  const isBorrower = Boolean(wallet.account && request.borrower.toLowerCase() === wallet.account.toLowerCase());
  return (
    <SpotlightCard
      as="article"
      className="offer-card" aria-labelledby={`offer-${offer.offerId}-title`}>
      <div className="offer-head">
        <div>
          <h3 className="offer-agent" id={`offer-${offer.offerId}-title`}>
            {agentName(agent)}
          </h3>
          <p className="offer-meta">Offer #{offer.offerId} · agent {offer.agentId}</p>
        </div>
        <StatusBadge status={offer.status} />
      </div>

      <div className="offer-terms">
        <div className="offer-term">
          <p className="offer-term-label">APR</p>
          <p className="offer-term-value">{formatBps(offer.aprBps)}</p>
        </div>
        <div className="offer-term">
          <p className="offer-term-label">Installment</p>
          <p className="offer-term-value">{formatToken(offer.installment, config.loanAsset.decimals, config.loanAsset.symbol)}</p>
        </div>
        <div className="offer-term">
          <p className="offer-term-label">Total repayment</p>
          <p className="offer-term-value">{formatToken(offer.totalRepayment, config.loanAsset.decimals, config.loanAsset.symbol)}</p>
        </div>
        <div className="offer-term">
          <p className="offer-term-label">Collateral required</p>
          <p className="offer-term-value">{formatToken(offer.collateralRequired, config.collateralAsset.decimals, config.collateralAsset.symbol)}</p>
        </div>
        <div className="offer-term">
          <p className="offer-term-label">Term</p>
          <p className="offer-term-value">{request.durationMonths} months</p>
        </div>
        <div className="offer-term">
          <p className="offer-term-label">Expires</p>
          <p className="offer-term-value">{formatRelative(offer.expiresAt)}</p>
        </div>
      </div>

      {identity ? (
        <p className={`offer-identity ${identityClass}`}>
          <Badge tone={identity.tone}>{identity.label}</Badge> {identity.body}
        </p>
      ) : null}

      <div className="offer-meta">
        <p>Lender vault free: {formatToken(vaultValue(agent?.vaultAccounting, "availableLiquidity"), config.loanAsset.decimals, config.loanAsset.symbol)}</p>
        <p>Lender vault reserved: {formatToken(vaultValue(agent?.vaultAccounting, "totalReserved"), config.loanAsset.decimals, config.loanAsset.symbol)}</p>
        <p>{lastDecisionCopy(agent)}</p>
      </div>

      {offer.cleanupPending ? (
        <p className="offer-reason">Reservation cleanup pending. Any wallet can release the stale reservation.</p>
      ) : null}
      {reason ? <p className="offer-reason">{reason}</p> : null}

      <div className="offer-actions">
        <Button variant="secondary" size="sm" onClick={onReview} disabled={!executable || pending}>
          Review this offer
        </Button>
        {isBorrower && offer.status === "RESERVED" ? (
          <Button variant="ghost" size="sm" onClick={onReject} disabled={pending}>
            Reject
          </Button>
        ) : null}
        {offer.cleanupPending ? (
          <Button variant="ghost" size="sm" onClick={onRelease} loading={pending}>
            Release stale reservation
          </Button>
        ) : null}
      </div>
    </SpotlightCard>
  );
}

function offerBlockedReason(
  offer: Offer,
  request: FinancingRequest,
  account: string | null,
  accountIsBorrower: boolean,
): string | null {
  if (offer.status !== "RESERVED") return `Offer status is ${offer.status}.`;
  if (offer.cleanupPending) return "Capital is reserved but cleanup is pending.";
  if (request.status !== "OPEN") return "The request is no longer open.";
  const expiry = typeof offer.expiresAt === "number" ? offer.expiresAt * 1000 : Date.parse(String(offer.expiresAt));
  if (!Number.isFinite(expiry) || Date.now() >= expiry) return "Capital is reserved but this offer expired.";
  if (!account) return "Connect the request's borrower wallet.";
  if (!accountIsBorrower) return "Connect the request's borrower wallet.";
  return null;
}