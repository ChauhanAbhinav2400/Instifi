import { useState } from "react";
import type { AgentSummary, OnboardingRecord } from "../../api/types.ts";
import { Link } from "../../router.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useApiQuery } from "../../api/query.ts";
import { usePendingApprovals } from "../../api/onboarding.ts";
import { formatDateTime, shortAddress } from "../../api/format.ts";
import { StatusBadge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { DefinitionList, PageHeading, Panel } from "../../ui/Panel.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useTx } from "../../tx/useTx.ts";
import { vaultFactoryAbi } from "../../tx/abis.ts";
import { OnboardDialog } from "./OnboardDialog.tsx";
import { useOperatorVaults } from "./useOperatorVaults.ts";
import { agentName } from "../shared/agentPresentation.ts";
import { POLL } from "../../api/intervals.ts";
import { EnsNamespace } from '../agents/EnsNamespace.tsx';

export default function FleetPage() {
  const config = useAppConfig();
  const tx = useTx({ config });
  const wallet = useWallet();
  const [onboardOpen, setOnboardOpen] = useState(false);
  const vaults = useOperatorVaults(wallet.account);
  const factory = config.contracts.LenderVaultFactory ?? null;

  const agents = useApiQuery<{ agents: AgentSummary[] }>(
    wallet.account ? `/api/agents?operator=${wallet.account}` : null,
    { interval: POLL.live, enabled: Boolean(wallet.account) },
  );
  const onboarding = useApiQuery<{ items: OnboardingRecord[] }>(
    wallet.account ? `/api/agents/onboard?operator=${wallet.account}` : null,
    { interval: POLL.live, enabled: Boolean(wallet.account) },
  );
  // The shell owns the badge's 5s poll; read the same cache entry without
  // scheduling a second interval that would cancel the shell's fetch.
  const pending = usePendingApprovals(wallet.account, { poll: false });

  const fleetAgents = (agents.data?.agents ?? []).filter((agent) => agent.status !== "RETIRED");
  const onboardingRecords = onboarding.data?.items ?? [];
  const operatorVault = vaults.vaults.length ? vaults.vaults[vaults.vaults.length - 1] : null;
  const fallbackVault = operatorVault;

  const createVault = async () => {
    if (!factory) return;
    const outcome = await tx.run({
      steps: [
        {
          kind: "contract",
          label: "Create lender vault",
          address: factory,
          abi: vaultFactoryAbi,
          functionName: "createVault",
        },
      ],
      successMessage: "Lender vault created.",
      onConfirmed: () => vaults.refetch(),
    });
    if (outcome) vaults.refetch();
  };

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Fleet / onboarding"
        subtitle="Invite a runtime, review the pinned profile and policy, then approve registration on-chain."
        actions={
          <Button variant="primary" onClick={() => setOnboardOpen(true)}>
            Create invite
          </Button>
        }
      />

      {!wallet.account ? (
        <Alert tone="info" title="Connect the operator wallet">
          The setup prompt and the runtime flow are readable. Signing an invite or registration
          requires the operator wallet.
        </Alert>
      ) : null}
      <Panel title="ENS namespace"><EnsNamespace /></Panel>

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

      <Panel
        title="Operator vault"
        description="Holds the lender's iUSDC and belongs to the operator wallet, not the runtime. Create it once and fund it; every agent you onboard is registered against it."
      >
        {!wallet.account ? (
          <Alert tone="info" title="Connect the operator wallet">
            Vaults are owned by the operator wallet. Connect it to create or inspect one.
          </Alert>
        ) : !factory ? (
          <Alert tone="warning" title="Vault factory not configured">
            This deployment does not expose a LenderVaultFactory, so a vault cannot be created here.
          </Alert>
        ) : vaults.loading && vaults.vaults.length === 0 ? (
          <p className="muted">Reading your vaults from the factory…</p>
        ) : vaults.error ? (
          <Alert tone="danger" title="Could not read your vaults">
            {vaults.error instanceof Error ? vaults.error.message : "The factory read failed."}
          </Alert>
        ) : vaults.vaults.length === 0 ? (
          <div className="stack stack-3">
            <p className="muted">
              This wallet does not own a lender vault yet. Create one here; the factory assigns
              ownership to the calling wallet, and the onboarding dialog uses it as the invite
              vault.
            </p>
            <div className="cluster">
              <Button variant="primary" onClick={() => void createVault()} loading={tx.busy}>
                Create lender vault
              </Button>
            </div>
            {tx.state.phase === "failed" && tx.state.error ? (
              <p className="hint" role="alert">
                {tx.state.error}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="stack stack-3">
            {vaults.vaults.map((vault) => (
              <div className="cluster-between" key={vault}>
                <CopyValue value={vault} display={shortAddress(vault, 8)} label="Copy vault address" />
                {vault === operatorVault ? <span className="hint">used for the next invite</span> : null}
              </div>
            ))}
            <p className="hint">
              A new vault starts empty. Fund it from the Lender dashboard after the agent is
              registered; the runtime can reserve capital but never withdraw it.
            </p>
          </div>
        )}
      </Panel>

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
                  <Link to={`/agents/${agent.agentId}`}>Manage ENS / view agent</Link>
                  <span>{agent.identity.ensName || 'ENS not attached'} · {agent.identity.status}</span>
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

      <OnboardDialog
        open={onboardOpen}
        onClose={() => setOnboardOpen(false)}
        fallbackVault={fallbackVault}
        vaults={vaults}
        creatingVault={tx.busy}
        onCreateVault={() => void createVault()}
        pending={{
          items: pending.data?.items ?? [],
          loading: pending.loading && !pending.data,
          error: pending.error,
          onRetry: pending.refetch,
        }}
      />

      <p className="hint">
        The browser never asks for a runtime key. If a flow asks for one, stop and check the
        integration guide.
      </p>
    </div>
  );
}
