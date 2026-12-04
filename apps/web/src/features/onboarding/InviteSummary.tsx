import { useState } from "react";
import type { OnboardingRecord } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { copyText, formatDateTime, shortAddress, shortHash } from "../../api/format.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { DefinitionList } from "../../ui/Panel.tsx";
import { buildAgentPrompt } from "./prompts.ts";

export function InviteSummary({
  record,
  onNewInvite,
  onClose,
}: {
  record: OnboardingRecord;
  onNewInvite: () => void;
  onClose: () => void;
}) {
  const config = useAppConfig();
  const [copied, setCopied] = useState(false);
  const prompt = buildAgentPrompt(record, config, window.location.origin);

  return (
    <section className="onboard-summary" aria-labelledby="invite-summary-title">
      <div className="cluster-between">
        <div>
          <h3 className="panel-title" id="invite-summary-title">
            Invite created
          </h3>
          <p className="hint">
            Invite <span className="mono">{record.inviteId}</span> is ready. Send the agent prompt
            to the runtime operator.
          </p>
        </div>
        <Badge tone="success">{record.status}</Badge>
      </div>

      <DefinitionList
        items={[
          {
            term: "Runtime",
            value: (
              <CopyValue
                value={record.runtime}
                display={shortAddress(record.runtime, 6)}
                label="Copy runtime address"
              />
            ),
          },
          {
            term: "Operator",
            value: (
              <CopyValue
                value={record.operator}
                display={shortAddress(record.operator, 6)}
                label="Copy operator address"
              />
            ),
          },
          { term: "Deadline", value: formatDateTime(record.deadline) },
          {
            term: "Metadata URI",
            value: (
              <a href={record.metadataURI} target="_blank" rel="noreferrer">
                <span className="mono">{record.metadataURI}</span>
              </a>
            ),
          },
          {
            term: "Metadata hash",
            value: (
              <CopyValue
                value={record.metadataHash}
                display={shortHash(record.metadataHash)}
                label="Copy metadata hash"
              />
            ),
          },
          {
            term: "Policy hash",
            value: (
              <CopyValue
                value={record.policyHash}
                display={shortHash(record.policyHash)}
                label="Copy policy hash"
              />
            ),
          },
        ]}
      />

      <div className="onboard-actions">
        <Button
          variant="primary"
          onClick={() => {
            void copyText(prompt).then((ok) => {
              setCopied(ok);
              if (ok) window.setTimeout(() => setCopied(false), 4_000);
            });
          }}
        >
          Copy agent prompt
        </Button>
        <span className="hint" role="status" aria-live="polite">
          {copied ? "Agent prompt copied." : ""}
        </span>
      </div>

      <details className="prompt-preview">
        <summary>Preview agent prompt</summary>
        <pre className="command-block" tabIndex={0} aria-label="Agent invite prompt">
          {prompt}
        </pre>
      </details>

      <div className="onboard-actions">
        <Button variant="secondary" onClick={onNewInvite}>
          Create another invite
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </section>
  );
}