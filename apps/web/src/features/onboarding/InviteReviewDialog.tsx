import { useEffect, useState } from "react";
import type { OnboardingRecord } from "../../api/types.ts";
import { api, errorCopy } from "../../api/client.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { walletClientFromProvider, walletErrorMessage } from "../../wallet/chain.ts";
import { formatDateTime, shortAddress } from "../../api/format.ts";
import { useToast } from "../../ui/Toast.tsx";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { CheckboxField } from "../../ui/Field.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { Badge } from "../../ui/Badge.tsx";
import type { InviteDraft } from "./InviteForm.tsx";

type PrepareResponse = {
  message: string;
  nonce: string;
  digest: `0x${string}`;
  deadline: string | number;
};

export function InviteReviewDialog({
  open,
  draft,
  onClose,
  onCreated,
}: {
  open: boolean;
  draft: InviteDraft | null;
  onClose: () => void;
  onCreated: (record: OnboardingRecord) => void;
}) {
  const config = useAppConfig();
  const wallet = useWallet();
  const toast = useToast();
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setReviewed(false);
      setBusy(false);
      setStage(null);
      setError(null);
    }
  }, [open]);

  const create = async () => {
    if (!draft) return;
    setError(null);
    if (!wallet.account) {
      setError("Connect the operator wallet before signing.");
      return;
    }
    if (wallet.chainId !== config.chainId) {
      setError(`Wrong network. Switch to ${config.networkLabel} before signing.`);
      return;
    }
    setBusy(true);
    try {
      setStage("Preparing the invite message.");
      const body = {
        operator: draft.operator,
        runtime: draft.runtime,
        ...(draft.vault ? { vault: draft.vault } : {}),
        profile: { name: draft.name, description: draft.description, services: [] },
        policy: draft.policy,
        deadline: draft.deadlineUnix,
      };
      const prepared = await api.post<PrepareResponse>("/api/agents/onboard/invite/prepare", body);
      if (!prepared.message) {
        throw new Error("The prepare step returned no message to sign.");
      }
      setStage("Waiting for the wallet signature.");
      const client = walletClientFromProvider(wallet.account);
      const signature = await client.signMessage({
        account: wallet.account,
        message: prepared.message,
      });
      setStage("Creating the invite record.");
      const record = await api.post<OnboardingRecord>("/api/agents/onboard/invite", {
        ...body,
        deadline: prepared.deadline ?? draft.deadlineUnix,
        signature,
      });
      onCreated(record);
      toast.show({
        tone: "success",
        message: `Invite #${record.inviteId} created. Send the agent prompt to the runtime operator.`,
      });
      onClose();
    } catch (cause) {
      const message = walletErrorMessage(cause);
      const rejected =
        message.toLowerCase().includes("reject") ||
        message.toLowerCase().includes("denied") ||
        message.toLowerCase().includes("4001");
      setError(
        rejected
          ? "You rejected the signature request. No invite was created."
          : cause instanceof Error && cause.name === "ApiError"
            ? errorCopy(cause)
            : message,
      );
    } finally {
      setBusy(false);
      setStage(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (busy) return;
        onClose();
      }}
      title="Review the invite"
      description="This signs a message with the operator wallet. It is not a transaction and spends no gas."
      size="lg"
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void create()} disabled={!reviewed} loading={busy}>
            Sign and create invite
          </Button>
        </>
      }
    >
      {!draft ? (
        <p className="muted">No invite is prepared.</p>
      ) : (
        <div className="stack stack-4">
          <div className="cluster-between">
            <div>
              <h3 className="panel-title">{draft.name.trim() || "Profile not published"}</h3>
              <p className="muted">{draft.description.trim() || "No description"}</p>
            </div>
            <Badge tone="warning">Not yet signed</Badge>
          </div>

          <div className="split">
            <dl className="definition-list">
              <div className="definition-row">
                <dt>Operator</dt>
                <dd className="mono">{draft.operator}</dd>
              </div>
              <div className="definition-row">
                <dt>Runtime</dt>
                <dd className="mono">{draft.runtime}</dd>
              </div>
              <div className="definition-row">
                <dt>Consent deadline</dt>
                <dd>{formatDateTime(draft.deadlineUnix)}</dd>
              </div>
              <div className="definition-row">
                <dt>Deadline window</dt>
                <dd>{draft.deadlineMinutes} minutes</dd>
              </div>
            </dl>
            <dl className="definition-list">
              <div className="definition-row">
                <dt>Operator (short)</dt>
                <dd className="mono">{shortAddress(draft.operator, 6)}</dd>
              </div>
              <div className="definition-row">
                <dt>Runtime (short)</dt>
                <dd className="mono">{shortAddress(draft.runtime, 6)}</dd>
              </div>
              <div className="definition-row">
                <dt>Policy keys</dt>
                <dd>{Object.keys(draft.policy).length}</dd>
              </div>
              <div className="definition-row">
                <dt>Network</dt>
                <dd>{config.networkLabel} ({config.chainId})</dd>
              </div>
            </dl>
          </div>

          <div>
            <h3 className="panel-title">Pinned policy</h3>
            <pre className="policy-preview">{JSON.stringify(draft.policy, null, 2)}</pre>
          </div>

          {draft.name.trim().length === 0 ? (
            <Alert tone="danger" title="Profile not published">
              The runtime must return a name before an invite can be created.
            </Alert>
          ) : null}

          <CheckboxField
            label="I reviewed this pinned profile and policy"
            checked={reviewed}
            onChange={setReviewed}
            hint="Review the pinned profile and policy to continue."
          />

          {stage ? <p className="status-note" role="status">{stage}</p> : null}
          {error ? <Alert tone="danger" title="Invite not created">{error}</Alert> : null}
        </div>
      )}
    </Dialog>
  );
}