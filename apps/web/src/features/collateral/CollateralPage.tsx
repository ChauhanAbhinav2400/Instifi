import { Link } from "../../router.tsx";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { PageHeading, Panel } from "../../ui/Panel.tsx";

export default function CollateralPage() {
  const config = useAppConfig();
  return (
    <div className="stack stack-6">
      <PageHeading
        title="Collateral intelligence"
        subtitle="A deferred feature, stated honestly. No report is sold or generated here."
        actions={<Badge tone="warning">Unavailable on this deployment</Badge>}
      />

      <Panel title="Deterministic collateral reports are deferred" tone="muted">
        <div className="stack stack-4">
          <p>
            Deterministic collateral reports are deferred. This deployment does not sell, generate,
            or display a collateral report. No payment is requested.
          </p>
          {config.capabilities.x402 === false ? (
            <p className="inline-note">x402 payments are not configured on this deployment.</p>
          ) : (
            <p className="inline-note">
              x402 is configured, but the report product is still deferred. No purchase path is
              enabled.
            </p>
          )}
          <div className="cluster">
            <Link className="btn btn-secondary btn-md" to="/marketplace">
              Back to marketplace
            </Link>
          </div>
        </div>
      </Panel>
    </div>
  );
}