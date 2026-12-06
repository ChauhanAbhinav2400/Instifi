import { useState } from "react";
import type { Address } from "../../api/types.ts";
import { formatDateTime, shortAddress, shortHash } from "../../api/format.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { CheckboxField } from "../../ui/Field.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { DefinitionList } from "../../ui/Panel.tsx";
import type { InviteDraft } from "./InviteForm.tsx";

export type PreparedInvite = {
  message: string;
  nonce?: string;
  digest?: string;
  deadline: string | number;
  metadataHash: Address;
  policyHash: Address;
  chainId?: number;
  registry?: Address;
  canonicalization?: string;
};

export function InviteReviewStep({
  draft,
  prepared,
  onBack,
  onConfirm,
  busy,
  stage,
  error,
}: {
  draft: InviteDraft;
  prepared: PreparedInvite;
  onBack: () => void;
  onConfirm: () => void;
  busy: boolean;
  stage: string | null;
  error: string | null;
}) {
  const config = useAppConfig();
  const [confirmed, setConfirmed] = useState(false);

  return (
    <div className="stack stack-4 onboard-review">
      <div className="cluster-between">
        <div>
          <h3 className="panel-title">3. Review the invite</h3>
          <p className="hint">
            The profile, policy, hashes, and deadline below are what the operator signs. Nothing
            is created until you confirm.
          </p>
        </div>
        <Badge tone="warning">Not yet signed</Badge>
      </div>

      <DefinitionList
        items={[
          { term: "Agent name", value: draft.name },
          {
            term: "Description",
            value: draft.description.trim() || "No description",
          },
          {
            term: "Runtime",
            value: (
              <CopyValue
                value={draft.runtime}
                display={draft.runtime}
                label="Copy runtime address"
              />
            ),
          },
          {
            term: "Operator",
            value: <CopyValue value={draft.operator} label="Copy operator address" />,
          },
          {
            term: "Deadline",
            value: `${formatDateTime(draft.deadlineUnix)} (${draft.deadlineMinutes} minutes)`,
          },
          { term: "Network", value: `${config.networkLabel} (${config.chainId})` },
          ...(draft.vault
            ? [{ term: "Vault", value: <span className="mono">{draft.vault}</span> }]
            : []),
        ]}
      />

      <div>
        <h4 className="onboard-subtitle">Hashes from prepare</h4>
        <DefinitionList
          items={[
            {
              term: "Metadata hash",
              value: (
                <CopyValue
                  value={prepared.metadataHash}
                  display={shortHash(prepared.metadataHash)}
                  label="Copy metadata hash"
                />
              ),
            },
            {
              term: "Policy hash",
              value: (
                <CopyValue
                  value={prepared.policyHash}
                  display={shortHash(prepared.policyHash)}
                  label="Copy policy hash"
                />
              ),
            },
            ...(prepared.nonce
              ? [{ term: "Nonce", value: <span className="mono">{prepared.nonce}</span> }]
              : []),
          ]}
        />
        <p className="hint">
          The profile hash is the default until the runtime joins; it may send its
          own name and description. The policy hash is what the operator commits to.
        </p>
      </div>

      <div>
        <h4 className="onboard-subtitle">Policy JSON</h4>
        <pre className="policy-preview" tabIndex={0} aria-label="Policy JSON to sign">
          {JSON.stringify(draft.policy, null, 2)}
        </pre>
      </div>

      <div>
        <h4 className="onboard-subtitle">Message to sign</h4>
        <pre className="command-block" tabIndex={0} aria-label="Invite message to sign">
          {prepared.message}
        </pre>
      </div>

      <CheckboxField
        label="I reviewed this pinned profile and policy and authorize the operator signature."
        checked={confirmed}
        onChange={setConfirmed}
        hint="The wallet will sign a message. It is not a transaction and spends no gas."
      />

      {stage ? (
        <p className="status-note" role="status">
          {stage}
        </p>
      ) : null}
      {error ? (
        <Alert tone="danger" title="Invite not created">
          {error}
        </Alert>
      ) : null}

      <div className="onboard-actions">
        <Button variant="secondary" onClick={onBack} disabled={busy}>
          Back to edit
        </Button>
        <Button
          variant="primary"
          onClick={onConfirm}
          disabled={!confirmed || busy}
          loading={busy}
        >
          Sign and create invite
        </Button>
        <span className="hint">
          Runtime <span className="mono">{shortAddress(draft.runtime, 6)}</span>
        </span>
      </div>
    </div>
  );
}