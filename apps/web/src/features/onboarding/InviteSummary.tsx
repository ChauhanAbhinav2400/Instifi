import { useState } from "react";
import type { OnboardingRecord } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { copyText, formatDateTime, shortAddress, shortHash } from "../../api/format.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { DefinitionList, Panel } from "../../ui/Panel.tsx";
import { buildAgentPrompt } from "./prompts.ts";

export function InviteSummary({ record }: { record: OnboardingRecord }) {
  const config = useAppConfig();
  const [copied, setCopied] = useState(false);
  const prompt = buildAgentPrompt(record, config, window.location.origin);

  return (
    <Panel
      title="Invite summary"
      description="Send the agent prompt to the runtime operator. Hashes come from the API response."
      actions={<Badge tone="success">{record.status}</Badge>}
    >
      <div className="stack stack-4">
        <div className="split">
          <DefinitionList
            items={[
              { term: "Invite id", value: record.inviteId, mono: true },
              { term: "Deadline", value: formatDateTime(record.deadline) },
              { term: "Runtime", value: <CopyValue value={record.runtime} display={shortAddress(record.runtime, 6)} label="Copy runtime address" /> },
              { term: "Operator", value: <CopyValue value={record.operator} display={shortAddress(record.operator, 6)} label="Copy operator address" /> },
            ]}
          />
          <DefinitionList
            items={[
              { term: "Metadata hash", value: <CopyValue value={record.metadataHash} display={shortHash(record.metadataHash)} label="Copy metadata hash" /> },
              { term: "Policy hash", value: <CopyValue value={record.policyHash} display={shortHash(record.policyHash)} label="Copy policy hash" /> },
              { term: "Metadata URI", value: <span className="mono">{record.metadataURI}</span> },
              { term: "Status", value: record.status },
            ]}
          />
        </div>

        <div className="cluster-between">
          <div>
            <h3 className="panel-title">Agent prompt</h3>
            <p className="hint">The runtime joins, signs the digest, and posts consent outside this browser.</p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void copyText(prompt).then((ok) => {
                setCopied(ok);
                if (ok) window.setTimeout(() => setCopied(false), 4_000);
              });
            }}
          >
            Copy agent prompt
          </Button>
        </div>
        <pre className="setup-prompt" tabIndex={0} aria-label="Agent invite prompt">
          {prompt}
        </pre>
        <p className="hint" role="status" aria-live="polite">
          {copied ? "Agent prompt copied." : ""}
        </p>
      </div>
    </Panel>
  );
}