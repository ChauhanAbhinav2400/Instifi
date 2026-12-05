import { useEffect, useState } from "react";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useRouter } from "../../router.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { invalidate } from "../../api/query.ts";
import { useBalances } from "../../api/balances.ts";
import type { AgentSummary, FinancingRequest, Offer } from "../../api/types.ts";
import { formatBps, formatRelative, formatToken, shortAddress } from "../../api/format.ts";
import { publicClientFromConfig } from "../../wallet/chain.ts";
import { useTx } from "../../tx/useTx.ts";
import { HTS_SYSTEM_CONTRACT, erc20Abi, htsAbi, marketplaceAbi } from "../../tx/abis.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { DefinitionList } from "../../ui/Panel.tsx";
import { TxProgress } from "../../ui/TxProgress.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { parseEventLogs } from "viem";
import { agentName, identityCopy } from "../shared/agentPresentation.ts";
import { EnsEvidence } from '../agents/EnsEvidence.tsx';

export function AcceptOfferDialog({
  open,
  offer,
  request,
  agent,
  onClose,
}: {
  open: boolean;
  offer: Offer | null;
  request: FinancingRequest | null;
  agent: AgentSummary | null;
  onClose: () => void;
}) {
  const config = useAppConfig();
  const wallet = useWallet();
  const router = useRouter();
  const tx = useTx({ config });
  const [preflight, setPreflight] = useState<string | null>(null);
  const balances = useBalances(open ? wallet.account : null, { poll: false });

  useEffect(() => {
    if (open) {
      setPreflight(null);
      tx.reset();
    }
    // Reset once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const identity = identityCopy(agent?.identity ?? null);

  const accept = async () => {
    if (!offer || !request) return;
    setPreflight(null);
    if (!wallet.account) {
      setPreflight("Connect the request's borrower wallet.");
      return;
    }
    if (wallet.chainId !== config.chainId) {
      setPreflight(`Wrong network. Switch to ${config.networkLabel} before signing.`);
      return;
    }
    if (request.borrower.toLowerCase() !== wallet.account.toLowerCase()) {
      setPreflight("Connect the request's borrower wallet.");
      return;
    }

    const steps = [];
    if (config.loanAsset.kind === "hts") {
      if (balances.data?.associated === null || balances.data?.associated === undefined) {
        setPreflight("HTS association could not be checked; retry before accepting.");
        return;
      }
      if (balances.data.associated === false) {
        steps.push({
          kind: "contract" as const,
          label: `Associate ${config.loanAsset.symbol}`,
          address: HTS_SYSTEM_CONTRACT,
          abi: htsAbi,
          functionName: "associateToken",
          args: [wallet.account, config.contracts.LoanToken],
        });
      }
    }

    try {
      const publicClient = publicClientFromConfig(config);
      const allowance = (await publicClient.readContract({
        address: config.contracts.CollateralToken,
        abi: erc20Abi,
        functionName: "allowance",
        args: [wallet.account, config.contracts.CollateralEscrow],
      })) as bigint;

      const totalSteps = steps.length + (allowance < BigInt(offer.collateralRequired) ? 2 : 1);
      if (steps.length > 0) {
        steps[0].label = `Step 1 of ${totalSteps}: Associate ${config.loanAsset.symbol}`;
      }
      let offset = steps.length;
      if (allowance < BigInt(offer.collateralRequired)) {
        steps.push({
          kind: "contract" as const,
          label: `Step ${offset + 1} of ${totalSteps}: Approve ${config.collateralAsset.symbol}`,
          address: config.contracts.CollateralToken,
          abi: erc20Abi,
          functionName: "approve",
          args: [config.contracts.CollateralEscrow, BigInt(offer.collateralRequired)],
        });
        offset += 1;
      }
      steps.push({
        kind: "contract" as const,
        label: `Step ${offset + 1} of ${totalSteps}: Accept offer`,
        address: config.contracts.CreditMarketplace,
        abi: marketplaceAbi,
        functionName: "acceptOffer",
        args: [BigInt(offer.offerId)],
      });

      const outcome = await tx.run({
        steps,
        refresh: ["/api/offers", "/api/market", "/api/loans", "/api/agents", "/api/balances"],
        successMessage: "Loan created. Collateral locked and iUSDC sent to your wallet.",
        onConfirmed: ({ receipts }) => {
          let loanId: string | null = null;
          for (const receipt of receipts) {
            const events = parseEventLogs({
              abi: marketplaceAbi,
              eventName: "OfferAccepted",
              logs: receipt.logs,
            });
            const last = events[events.length - 1];
            if (last?.args?.loanId !== undefined) loanId = String(last.args.loanId);
          }
          invalidate(["/api/loans", "/api/market", "/api/offers", "/api/agents"]);
          onClose();
          router.navigate(loanId ? `/loans?loan=${loanId}` : "/loans");
        },
      });
      if (!outcome) {
        setPreflight("The offer was not accepted. Review the transaction details below and retry when the wallet and price are ready.");
      }
    } catch {
      setPreflight("The offer could not be accepted. The price may have moved; refresh and review current offers.");
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (tx.busy) return;
        onClose();
      }}
      title="Review offer"
      description="Accepting locks collateral and moves iUSDC from the lender vault to your wallet."
      size="md"
      dismissible={!tx.busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={tx.busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void accept()}
            loading={tx.busy}
            disabled={!offer || !request}
          >
            Accept offer
          </Button>
        </>
      }
    >
      {!offer || !request ? (
        <p className="muted">No offer is selected.</p>
      ) : (
        <div className="stack stack-4">
          <div className="cluster-between">
            <div>
              <p className="strong">{agentName(agent)}</p>
              <p className="muted">Offer #{offer.offerId} · agent {offer.agentId}</p>
            </div>
            <Badge tone={identity.tone}>{identity.label}</Badge>
          </div>

          {agent ? <details><summary>Inspect lender identity, accounts and payment preferences</summary><EnsEvidence agentId={agent.agentId}/></details> : null}
          {config.loanAsset.kind === "hts" && balances.data?.associated === false ? (
            <Alert tone="info" title={`${config.loanAsset.symbol} association required`}>
              Your account is not associated with the loan token. The first step adds the
              association before collateral approval.
            </Alert>
          ) : null}

          <div className="split">
            <DefinitionList
              items={[
                { term: "APR", value: formatBps(offer.aprBps), mono: true },
                { term: "Installment", value: formatToken(offer.installment, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
                { term: "Total repayment", value: formatToken(offer.totalRepayment, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
                { term: "Collateral required", value: formatToken(offer.collateralRequired, config.collateralAsset.decimals, config.collateralAsset.symbol), mono: true },
              ]}
            />
            <DefinitionList
              items={[
                { term: "Principal", value: formatToken(request.principal, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
                { term: "Term", value: `${request.durationMonths} monthly installments` },
                { term: "First due", value: "Set on-chain at acceptance" },
                { term: "Offer expires", value: formatRelative(offer.expiresAt) },
                { term: "Borrower", value: shortAddress(request.borrower, 6) },
              ]}
            />
          </div>

          <p className="status-note">
            Acceptance re-checks the oracle on-chain. If the price moved or the offer expired, the
            transaction reverts and nothing moves. Approval is for the exact collateral, never
            unlimited.
          </p>

          {preflight ? <Alert tone="danger" title="Offer not accepted">{preflight}</Alert> : null}
          <TxProgress state={tx.state} explorerUrl={config.explorerUrl} />
        </div>
      )}
    </Dialog>
  );
}
