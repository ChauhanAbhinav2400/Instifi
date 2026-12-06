import { useState } from "react";
import type { Hex } from "viem";
import type { Address, OnboardingRecord } from "../../api/types.ts";
import { api, errorCopy } from "../../api/client.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useRouter } from "../../router.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { invalidate } from "../../api/query.ts";
import { formatDateTime, parseTime, shortAddress, shortHash } from "../../api/format.ts";
import { publicClientFromConfig } from "../../wallet/chain.ts";
import { useTx } from "../../tx/useTx.ts";
import { metadataAbi, registryAbi } from "../../tx/abis.ts";
import { useToast } from "../../ui/Toast.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { Alert } from "../../ui/Feedback.tsx";

type ConfirmFailure = { agentId: string; vault: Address; txHash: Hex; hashTxHash?: Hex; message: string };

export function PendingApprovals({
  items,
  loading,
  error,
  onRetry,
  fallbackVault,
}: {
  items: OnboardingRecord[];
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  fallbackVault: Address | null;
}) {
  return (
    <section className="onboard-approvals" aria-labelledby="pending-approvals-title">
      <div className="cluster-between">
        <div>
          <h3 className="panel-title" id="pending-approvals-title">
            Pending operator approvals
          </h3>
          <p className="hint">
            Runtime consent is waiting. Registration is signed by the operator wallet.
          </p>
        </div>
        <Badge tone={items.length > 0 ? "warning" : "neutral"}>{items.length} waiting</Badge>
      </div>
      {error && items.length > 0 ? (
        <p className="hint" role="status">
          The API is rate limiting this console. Showing the last known list; it retries
          automatically.
        </p>
      ) : null}
      <DataState
        state={
          loading && items.length === 0
            ? "loading"
            : error && items.length === 0
              ? "error"
              : items.length === 0
                ? "empty"
                : "success"
        }
        error={error}
        onRetry={onRetry}
        emptyTitle="No consent is waiting for approval."
        emptyBody="A runtime appears here after it joins the invite and posts a signed consent."
      >
        <div className="stack stack-4">
          {items.map((record) => (
            <ConsentCard key={record.inviteId} record={record} fallbackVault={fallbackVault} />
          ))}
        </div>
      </DataState>
    </section>
  );
}

function ConsentCard({ record, fallbackVault }: { record: OnboardingRecord; fallbackVault: Address | null }) {
  const config = useAppConfig();
  const wallet = useWallet();
  const router = useRouter();
  const toast = useToast();
  const tx = useTx({ config });
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<ConfirmFailure | null>(null);
  const [registering, setRegistering] = useState(false);

  const vault = (record.vault ?? record.registration?.vault ?? fallbackVault ?? null) as Address | null;
  const expiresAt = parseTime(record.deadline);
  const expired = expiresAt !== null && expiresAt <= Date.now();
  const profileName = record.profile?.name?.trim() ?? "";
  const missingProfile = profileName.length === 0;
  const missingConsent = !record.consent;
  const wrongOperator = Boolean(wallet.account && record.operator.toLowerCase() !== wallet.account.toLowerCase());

  const blockedReason =
    !wallet.account
      ? "Connect the operator wallet before registering."
      : wrongOperator
      ? "The connected wallet is not this request's operator."
      : missingConsent
        ? "This onboarding request has no runtime consent signature."
        : expired
          ? "Invite expired. The consent deadline has passed; create a new invite."
          : missingProfile
            ? "The pinned profile is incomplete."
            : !vault
              ? "This onboarding record has no lender vault. Create the vault before registration."
              : null;

  const confirmRecord = async (agentId: string, vaultAddress: Address, txHash: Hex, hashTxHash?: Hex) => {
    try {
      await api.post(`/api/agents/onboard/${record.inviteId}/confirm`, {
        txHash,
        agentId,
        vault: vaultAddress,
        hashTxHash,
      });
      toast.show({ tone: "success", message: `Agent #${agentId} registered and confirmed.` });
      invalidate(["/api/fleet", "/api/agents", "/api/agents/onboard"]);
      router.navigate("/lender");
    } catch (cause) {
      setFailure({
        agentId,
        vault: vaultAddress,
        txHash,
        hashTxHash,
        message: `Registration confirmed on-chain, but the confirmation API failed. ${errorCopy(cause)}`,
      });
    }
  };

  const register = async () => {
    setError(null);
    setFailure(null);
    if (!wallet.account) {
      setError("Connect the operator wallet before registering.");
      return;
    }
    if (blockedReason) {
      setError(blockedReason);
      return;
    }
    if (wallet.chainId !== config.chainId) {
      setError(`Wrong network. Switch to ${config.networkLabel} before signing.`);
      return;
    }
    if (!vault || !record.consent) return;

    setRegistering(true);
    const publicClient = publicClientFromConfig(config);
    const deadlineUnix = BigInt(Math.floor((expiresAt ?? Date.now()) / 1000));
    const metadataRegistry = config.contracts.MetadataRegistry;
    const willPinHashes = Boolean(
      metadataRegistry &&
        record.metadataHash &&
        record.policyHash &&
        !/^0x0{64}$/i.test(record.metadataHash) &&
        !/^0x0{64}$/i.test(record.policyHash),
    );

    try {
      let agentId = (await publicClient.readContract({
        address: config.contracts.LenderAgentRegistry,
        abi: registryAbi,
        functionName: "agentIdOfWallet",
        args: [record.runtime],
      })) as bigint;

      let registrationHash: Hex;

      if (agentId === 0n) {
        const outcome = await tx.run({
          steps: [
            {
              kind: "contract",
              label: willPinHashes ? "Step 1 of 2: Register agent on-chain" : "Register agent on-chain",
              address: config.contracts.LenderAgentRegistry,
              abi: registryAbi,
              functionName: "registerAgent",
              args: [record.runtime, vault, record.metadataURI, deadlineUnix, record.consent.signature],
            },
          ],
          refresh: ["/api/fleet", "/api/agents"],
          successMessage: "Registration transaction confirmed.",
        });
        if (!outcome) return;
        registrationHash = outcome.hashes[0];
        agentId = (await publicClient.readContract({
          address: config.contracts.LenderAgentRegistry,
          abi: registryAbi,
          functionName: "agentIdOfWallet",
          args: [record.runtime],
        })) as bigint;
        if (agentId === 0n) {
          setError("Registration confirmed but the registry returned no agent id.");
          return;
        }
        // Persist the hash before pinning. A skipped second prompt then leaves a
        // recoverable invite instead of an agent with zero hashes.
        await api.post(`/api/agents/onboard/${record.inviteId}/registration-tx`, {
          txHash: registrationHash,
          agentId: agentId.toString(),
          vault,
        });
      } else {
        // The runtime, or an earlier attempt that lost the response, already
        // registered this agent. Recover the transaction hash from the indexed
        // AgentRegistered event so pinning and confirmation can continue.
        let recovered = record.registration?.txHash ?? null;
        if (!recovered || !/^0x[0-9a-fA-F]{64}$/.test(recovered)) {
          const result = await api.post<{ txHash: Hex }>(
            `/api/agents/onboard/${record.inviteId}/recover-registration`,
            {},
          );
          recovered = result.txHash;
        }
        if (!recovered || !/^0x[0-9a-fA-F]{64}$/.test(recovered)) {
          setError("This agent is registered, but its registration transaction could not be recovered. Retry in a moment or contact the operator.");
          return;
        }
        registrationHash = recovered as Hex;
      }

      let hashTxHash: Hex | undefined;
      if (metadataRegistry && willPinHashes) {
        const hashOutcome = await tx.run({
          steps: [
            {
              kind: "contract",
              label: "Step 2 of 2: Pin the profile and policy hashes",
              address: metadataRegistry,
              abi: metadataAbi,
              functionName: "setHashes",
              args: [agentId, record.metadataHash, record.policyHash],
            },
          ],
          refresh: ["/api/fleet", "/api/agents"],
          successMessage: "Profile and policy hashes pinned.",
        });
        if (!hashOutcome) return;
        hashTxHash = hashOutcome.hashes[0];
      }

      const agent = (await publicClient.readContract({
        address: config.contracts.LenderAgentRegistry,
        abi: registryAbi,
        functionName: "getAgent",
        args: [agentId],
      })) as { operator: Address; runtime: Address };

      if (
        agent.operator.toLowerCase() !== record.operator.toLowerCase() ||
        agent.runtime.toLowerCase() !== record.runtime.toLowerCase()
      ) {
        setError("The registered agent does not match this consent request.");
        return;
      }

      await confirmRecord(String(agentId), vault, registrationHash, hashTxHash);
    } catch (cause) {
      setError(errorCopy(cause));
    } finally {
      setRegistering(false);
    }
  };

  return (
    <article className="consent-card" aria-labelledby={`consent-${record.inviteId}-title`}>
      <div className="cluster-between">
        <div>
          <h3 className="panel-title" id={`consent-${record.inviteId}-title`}>
            {missingProfile ? "Profile not published" : profileName}
          </h3>
          <p className="hint">
            Invite {record.inviteId} · runtime <span className="mono">{shortAddress(record.runtime, 6)}</span>
          </p>
        </div>
        <Badge tone={expired ? "danger" : "warning"}>{expired ? "Expired" : record.status}</Badge>
      </div>

      <p className="muted">{record.profile?.description?.trim() ? record.profile.description : "No description"}</p>

      <dl className="definition-list">
        <div className="definition-row">
          <dt>Runtime</dt>
          <dd>
            <CopyValue
              value={record.runtime}
              display={record.runtime}
              label="Copy runtime address"
            />
          </dd>
        </div>
        <div className="definition-row">
          <dt>Deadline</dt>
          <dd>{formatDateTime(record.deadline)}</dd>
        </div>
        <div className="definition-row">
          <dt>Consent digest</dt>
          <dd>
            {record.consent ? (
              <CopyValue value={record.consent.digest} display={shortHash(record.consent.digest)} label="Copy consent digest" />
            ) : (
              "Missing"
            )}
          </dd>
        </div>
        <div className="definition-row">
          <dt>Signature</dt>
          <dd>
            {record.consent ? (
              <CopyValue
                value={record.consent.signature}
                display={shortHash(record.consent.signature)}
                label="Copy runtime consent signature"
              />
            ) : (
              "Missing"
            )}
          </dd>
        </div>
        <div className="definition-row">
          <dt>Metadata URI</dt>
          <dd className="mono">{record.metadataURI}</dd>
        </div>
        <div className="definition-row">
          <dt>Metadata hash</dt>
          <dd>
            <CopyValue
              value={record.metadataHash}
              display={shortHash(record.metadataHash)}
              label="Copy metadata hash"
            />
          </dd>
        </div>
        <div className="definition-row">
          <dt>Policy hash</dt>
          <dd>
            <CopyValue value={record.policyHash} display={shortHash(record.policyHash)} label="Copy policy hash" />
          </dd>
        </div>
        <div className="definition-row">
          <dt>Vault</dt>
          <dd className="mono">{vault ?? "Not provided"}</dd>
        </div>
      </dl>

      {expired ? (
        <p className="inline-warning">
          Invite expired. The consent deadline has passed; create a new invite.
        </p>
      ) : null}
      {blockedReason && !expired ? <p className="inline-warning">{blockedReason}</p> : null}
      {error ? <Alert tone="danger" title="Registration not completed">{error}</Alert> : null}
      {failure ? (
        <Alert tone="warning" title="Confirmation pending">
          {failure.message}{" "}
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void confirmRecord(failure.agentId, failure.vault, failure.txHash, failure.hashTxHash)
            }
          >
            Retry confirmation
          </Button>
        </Alert>
      ) : null}

      <div className="cluster">
        <Button
          variant="primary"
          size="sm"
          onClick={() => void register()}
          disabled={Boolean(blockedReason) || tx.busy || registering || Boolean(failure)}
          loading={tx.busy || registering}
        >
          Approve and register
        </Button>
        <span className="hint">The operator wallet signs the registration and hash pinning.</span>
      </div>

      {tx.state.phase !== "idle" ? (
        <div className="status-note" role="status">
          {tx.state.error ?? tx.state.message ?? "Waiting for the wallet."}
        </div>
      ) : null}
    </article>
  );
}