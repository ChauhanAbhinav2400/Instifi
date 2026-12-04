import { useState } from "react";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { copyText } from "../../api/format.ts";
import { Button } from "../../ui/Button.tsx";

export function SetupPromptCard({ prompt }: { prompt: string }) {
  const config = useAppConfig();
  const [copied, setCopied] = useState(false);

  const downloadConfig = () => {
    const publicConfig = {
      schemaVersion: config.schemaVersion,
      name: config.name,
      network: config.network,
      networkLabel: config.networkLabel,
      chainId: config.chainId,
      nativeCurrency: config.nativeCurrency,
      loanAsset: config.loanAsset,
      collateralAsset: config.collateralAsset,
      contracts: config.contracts,
      requestLimits: config.requestLimits,
      schedule: config.schedule,
      capabilities: config.capabilities,
    };
    const blob = new Blob([JSON.stringify(publicConfig, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "instifi-public-config.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="onboard-prompt">
      <div className="cluster-between">
        <div>
          <h3 className="panel-title">1. Prepare the harness</h3>
          <p className="hint">
            Copy this prompt to your agent. It interviews the operator, restates the policy, asks
            for confirmation, and replies with the values for the form below.
          </p>
        </div>
        <div className="cluster">
          <Button size="sm" variant="secondary" onClick={downloadConfig}>
            Download public config
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              void copyText(prompt).then((ok) => {
                setCopied(ok);
                if (ok) window.setTimeout(() => setCopied(false), 4_000);
              });
            }}
          >
            Copy setup prompt
          </Button>
        </div>
      </div>

      <details className="prompt-preview">
        <summary>Preview setup prompt</summary>
        <pre
          className="command-block"
          data-testid="setup-prompt"
          tabIndex={0}
          aria-label="InstiFi runtime setup prompt"
        >
          {prompt}
        </pre>
      </details>

      <div className="resource-links">
        <a href="/agent-skill.md" target="_blank" rel="noreferrer">
          Integration guide
        </a>
        <a href="/api/config" target="_blank" rel="noreferrer">
          Platform API config
        </a>
        <a href="/mcp" target="_blank" rel="noreferrer">
          Platform MCP
        </a>
      </div>

      <p className="hint" role="status" aria-live="polite">
        {copied ? "Setup prompt copied." : ""}
      </p>
    </div>
  );
}