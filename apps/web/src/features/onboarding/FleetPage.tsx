import { useEffect, useMemo, useState } from "react";
import type { Address, AgentSummary, OnboardingRecord } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { Link } from "../../router.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useApiQuery } from "../../api/query.ts";
import { formatDateTime, shortAddress } from "../../api/format.ts";
import { StatusBadge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { DefinitionList, PageHeading, Panel } from "../../ui/Panel.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { SetupPromptCard } from "./SetupPromptCard.tsx";
import { InviteForm, type InviteDraft } from "./InviteForm.tsx";
import { InviteReviewDialog } from "./InviteReviewDialog.tsx";
import { InviteSummary } from "./InviteSummary.tsx";
import { PendingApprovals } from "./PendingApprovals.tsx";
import { buildSetupPrompt } from "./prompts.ts";
import { agentName } from "../shared/agentPresentation.ts";

export default function FleetPage() {
  const config = useAppConfig();
  const wallet = useWallet();
  const [createdInvite, setCreatedInvite] = useState<OnboardingRecord | null>(null);
  const [draft, setDraft] = useState<InviteDraft | null>(null);

  const agents = useApiQuery<{ agents: AgentSummary[] }>(
    wallet.account ? `/api/agents?operator=${wallet.account}` : null,
    { interval: 5_000, enabled: Boolean(wallet.account) },
  );
  const onboarding = useApiQuery<{ items: OnboardingRecord[] }>(
    wallet.account ? `/api/agents/onboard?operator=${wallet.account}` : null,
    { interval: 5_000, enabled: Boolean(wallet.account) },
  );
  const pending = useApiQuery<{ items: OnboardingRecord[] }>(
    wallet.account ? `/api/agents/onboard?operator=${wallet.account}&status=CONSENTED` : null,
    { interval: 5_000, enabled: Boolean(wallet.account) },
  );

  const prompt = useMemo(() => buildSetupPrompt(config, window.location.origin), [config]);

  useEffect(() => {
    setCreatedInvite(null);
    setDraft(null);
  }, [wallet.account]);

  const fleetAgents = agents.data?.agents ?? [];
  const onboardingRecords = onboarding.data?.items ?? [];
  const fallbackVault = (fleetAgents[0]?.vault ?? null) as Address | null;

  const focusForm = () => {
    if (!wallet.account) {
      void wallet.connect().catch(() => undefined);
      return;
    }
    document.getElementById("invite-form")?.scrollIntoView({ block: "start", behavior: "smooth" });
    const input = document.querySelector<HTMLInputElement>("#invite-form input");
    input?.focus();
  };

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Fleet / onboarding"
        subtitle="Invite a runtime, review the pinned profile and policy, then approve registration on-chain."
        actions={
          <Button variant="primary" onClick={focusForm}>
            Create invite
          </Button>
        }
      />

      {!wallet.account ? (
        <Alert tone="info" title="Connect the operator wallet">
          The setup prompt and the runtime flow below are readable. Signing an invite or
          registration requires the operator wallet.
        </Alert>
      ) : null}

      <Panel
        title="Who does what"
        description="The operator keeps the vault and policy. The runtime generates its own key and signs only what the policy allows."
      >
        <div className="split">
          <div className="stack stack-3">
            <h3 className="panel-title">Operator</h3>
            <ul className="gap-list">
              <li>Owns the lender vault and withdraws free liquidity.</li>
              <li>Interviews the runtime, reviews the policy, and signs the invite.</li>
              <li>Approves registration and pins the profile and policy hashes.</li>
              <li>Never shares a private key, mnemonic, or seed phrase.</li>
            </ul>
          </div>
          <div className="stack stack-3">
            <h3 className="panel-title">Runtime</h3>
            <ul className="gap-list">
              <li>Generates a dedicated runtime key and returns only its address.</li>
              <li>Reads MCP market state and submits, replaces, or cancels offers.</li>
              <li>Cannot withdraw vault capital, move funds, or change the policy.</li>
              <li>Signs a consent digest after joining the invite.</li>
            </ul>
          </div>
        </div>
      </Panel>

      <Panel title="Runtime setup prompt" description="Copy the exact text; the runtime interviews the operator before any policy is pinned.">
        <SetupPromptCard prompt={prompt} />
      </Panel>

      <Panel title="Managed runner" tone="muted">
        <div className="cluster-between">
          <div>
            <p className="strong">Managed runner unavailable in this build</p>
            <p className="muted">
              This deployment does not host a runtime for you. Bring your own runtime and use the
              setup prompt.
            </p>
          </div>
          <Button variant="secondary" disabled>
            Managed runner
          </Button>
        </div>
      </Panel>

      {createdInvite ? <InviteSummary record={createdInvite} /> : null}

      <Panel
        title="Create an invite"
        description="The review dialog shows the pinned profile, policy, deadline, operator, and runtime before signing."
        id="invite-form"
      >
        <InviteForm operator={wallet.account} vault={fallbackVault} onReview={(next) => setDraft(next)} />
      </Panel>

      <PendingApprovals
        items={pending.data?.items ?? []}
        loading={pending.loading && !pending.data}
        error={pending.error}
        onRetry={pending.refetch}
        fallbackVault={fallbackVault}
      />

      <Panel
        title="Fleet agents"
        description="Pinned directory labels, registry status, and the vault address. No liveness fields are shown."
        actions={<Link to="/agents">Open directory</Link>}
      >
        <DataState
          state={
            !wallet.account
              ? "empty"
              : agents.loading && !agents.data
                ? "loading"
                : agents.error && !agents.data
                  ? "error"
                  : fleetAgents.length === 0
                    ? "empty"
                    : "success"
          }
          error={agents.error}
          onRetry={agents.refetch}
          emptyTitle={wallet.account ? "No agents yet." : "Connect an operator wallet to see its fleet."}
          emptyBody={
            wallet.account
              ? "Copy the setup prompt, create an invite, and approve the runtime consent when it appears."
              : undefined
          }
        >
          <div className="stack stack-3">
            {fleetAgents.map((agent) => (
              <div className="lender-row" key={agent.agentId}>
                <div>
                  <p className="lender-name">{agentName(agent)}</p>
                  <p className="lender-meta">
                    Agent #{agent.agentId} · vault <span className="mono">{shortAddress(agent.vault, 6)}</span> ·
                    registered {formatDateTime(agent.registeredAt)}
                  </p>
                </div>
                <div className="cluster">
                  <StatusBadge status={agent.status} />
                  <Link to={`/agents/${agent.agentId}`}>View</Link>
                </div>
              </div>
            ))}
          </div>
        </DataState>
      </Panel>

      {wallet.account ? (
        <Panel title="Onboarding records" description="Operator-scoped invites and their current status.">
          <DataState
            state={onboarding.loading && !onboarding.data ? "loading" : onboardingRecords.length === 0 ? "empty" : "success"}
            emptyTitle="No onboarding records yet."
            emptyBody="Create an invite to start the runtime handshake."
          >
            <div className="stack stack-3">
              {onboardingRecords.map((record) => (
                <div className="consent-card" key={record.inviteId}>
                  <div className="cluster-between">
                    <div>
                      <p className="strong">{record.profile?.name?.trim() || "Profile not published"}</p>
                      <p className="hint">
                        Invite {record.inviteId} · runtime{" "}
                        <CopyValue value={record.runtime} display={shortAddress(record.runtime, 6)} label="Copy runtime address" />
                      </p>
                    </div>
                    <StatusBadge status={record.status} />
                  </div>
                  <DefinitionList
                    items={[
                      { term: "Deadline", value: formatDateTime(record.deadline) },
                      { term: "Policy hash", value: <span className="mono">{record.policyHash}</span> },
                      { term: "Updated", value: formatDateTime(record.updatedAt) },
                    ]}
                  />
                </div>
              ))}
            </div>
          </DataState>
        </Panel>
      ) : null}

      <InviteReviewDialog
        open={Boolean(draft)}
        draft={draft}
        onClose={() => setDraft(null)}
        onCreated={(record) => {
          setCreatedInvite(record);
          setDraft(null);
        }}
      />

      <p className="hint">
        The browser never asks for a runtime key. If a flow asks for one, stop and check the
        integration guide.
      </p>
    </div>
  );
}