import { useEffect, useMemo, useState } from "react";
import type { Address, OnboardingRecord } from "../../api/types.ts";
import { api, errorCopy } from "../../api/client.ts";
import { invalidate } from "../../api/query.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { injectedProvider, walletErrorMessage } from "../../wallet/chain.ts";
import { stringToHex, type Hex } from "viem";
import { Alert } from "../../ui/Feedback.tsx";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { useToast } from "../../ui/Toast.tsx";
import {
  InviteForm,
  emptyInviteForm,
  validateInvite,
  type InviteDraft,
  type InviteFieldErrors,
  type InviteFormValues,
} from "./InviteForm.tsx";
import { InviteReviewStep, type PreparedInvite } from "./InviteReviewStep.tsx";
import { InviteSummary } from "./InviteSummary.tsx";
import { PendingApprovals } from "./PendingApprovals.tsx";
import { SetupPromptCard } from "./SetupPromptCard.tsx";
import { buildSetupPrompt } from "./prompts.ts";

type Step = "form" | "review" | "created";

function inviteBody(draft: InviteDraft) {
  return {
    operator: draft.operator,
    runtime: draft.runtime,
    ...(draft.vault ? { vault: draft.vault } : {}),
    // A blank name means the runtime picks its own display profile at join.
    ...(draft.name.trim()
      ? { profile: { name: draft.name.trim(), description: draft.description, services: [] } }
      : {}),
    policy: draft.policy,
    deadline: draft.deadlineUnix,
  };
}


/**
 * Sign the invite message straight through the injected provider.
 *
 * viem's wallet client adds chain assertions before `personal_sign`; a wallet
 * that is slow or locked can leave that promise pending with no prompt at all.
 * Calling `personal_sign` directly is one request, and the timeout guarantees
 * the UI returns to a retry state instead of staying on "Working…".
 */
async function signInviteMessage(account: `0x${string}`, message: string): Promise<Hex> {
  const provider = injectedProvider();
  if (!provider) throw new Error("No browser wallet detected. Install or unlock an EVM wallet.");
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(
      () =>
        reject(
          new Error(
            "The wallet did not open a signature request. Unlock it, switch to Hedera Testnet, then retry.",
          ),
        ),
      90_000,
    );
  });
  try {
    // Trace line for support: if this prints but the wallet shows nothing, the
    // request reached the provider and the wallet is holding it (locked, another
    // pending prompt, or a wallet-side RPC problem).
    console.info("onboarding.sign.request", { account, bytes: message.length });
    const signature = (await Promise.race([
      provider.request({
        method: "personal_sign",
        params: [stringToHex(message), account],
      }) as Promise<Hex>,
      timeout,
    ])) as Hex;
    console.info("onboarding.sign.ok", { bytes: signature?.length ?? 0 });
    return signature;
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

function createInviteRecord(
  body: Record<string, unknown>,
  signature: string,
): Promise<OnboardingRecord> {
  return api.post<OnboardingRecord>("/api/agents/onboard/invite", { ...body, signature });
}

export function OnboardDialog({
  open,
  onClose,
  fallbackVault,
  vaults,
  creatingVault,
  onCreateVault,
  pending,
}: {
  open: boolean;
  onClose: () => void;
  fallbackVault: Address | null;
  vaults: { vaults: Address[]; loading: boolean; error: unknown };
  creatingVault: boolean;
  onCreateVault: () => void;
  pending: {
    items: OnboardingRecord[];
    loading: boolean;
    error: unknown;
    onRetry: () => void;
  };
}) {
  const config = useAppConfig();
  const wallet = useWallet();
  const toast = useToast();
  const [values, setValues] = useState<InviteFormValues>(emptyInviteForm);
  const [errors, setErrors] = useState<InviteFieldErrors>({});
  const [showErrors, setShowErrors] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [step, setStep] = useState<Step>("form");
  const [draft, setDraft] = useState<InviteDraft | null>(null);
  const [prepared, setPrepared] = useState<PreparedInvite | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [signError, setSignError] = useState<string | null>(null);
  const [created, setCreated] = useState<OnboardingRecord | null>(null);

  const prompt = useMemo(
    () => buildSetupPrompt(config, window.location.origin),
    [config],
  );

  useEffect(() => {
    if (!open) return;
    setValues(emptyInviteForm);
    setErrors({});
    setShowErrors(false);
    setConfirmed(false);
    setStep("form");
    setDraft(null);
    setPrepared(null);
    setPreparing(false);
    setPrepareError(null);
    setSigning(false);
    setStage(null);
    setSignError(null);
    setCreated(null);
  }, [open]);

  const busy = preparing || signing;
  // The invite binds a vault, so onboarding needs one before the form is useful.
  // Fleet reads the operator's vaults from the factory; a fresh one shows up
  // here as soon as the create transaction confirms.
  const vault = vaults.vaults.length ? vaults.vaults[vaults.vaults.length - 1] : fallbackVault;

  const connect = () => {
    void wallet.connect().catch((cause) => {
      toast.show({ tone: "error", message: walletErrorMessage(cause) });
    });
  };

  const changeField = (key: keyof InviteFormValues, value: string) => {
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const startReview = async () => {
    const result = validateInvite(values, wallet.account, vault);
    setErrors(result.errors);
    setShowErrors(true);
    setPrepareError(null);
    setSignError(null);
    setStage(null);
    if (!result.draft) return;
    if (!vault) {
      setPrepareError("Create the operator vault first; the invite is registered against it.");
      return;
    }

    setDraft(result.draft);
    setPreparing(true);
    try {
      const response = await api.post<PreparedInvite>(
        "/api/agents/onboard/invite/prepare",
        inviteBody(result.draft),
      );
      if (!response?.message) {
        throw new Error("The prepare step returned no message to sign.");
      }
      setPrepared(response);
      setStep("review");
    } catch (cause) {
      setPrepareError(errorCopy(cause));
    } finally {
      setPreparing(false);
    }
  };

  const confirmInvite = async () => {
    if (!draft || !prepared) return;
    setSignError(null);
    if (!wallet.account) {
      setSignError("Connect the operator wallet before signing.");
      return;
    }
    if (wallet.chainId !== config.chainId) {
      setSignError(`Wrong network. Switch to ${config.networkLabel} before signing.`);
      return;
    }

    setSigning(true);
    try {
      setStage("Approve the signature request in your wallet.");
      const signature = await signInviteMessage(wallet.account, prepared.message);
      setStage("Creating the invite record.");
      const record = await createInviteRecord(
        { ...inviteBody(draft), deadline: prepared.deadline ?? draft.deadlineUnix },
        signature,
      );
      setCreated(record);
      setStep("created");
      invalidate(["/api/agents/onboard", "/api/agents", "/api/fleet"]);
      toast.show({
        tone: "success",
        message: `Invite #${record.inviteId} created. Send the agent prompt to the runtime operator.`,
      });
    } catch (cause) {
      const message = walletErrorMessage(cause);
      const rejected =
        message.toLowerCase().includes("reject") ||
        message.toLowerCase().includes("denied") ||
        message.toLowerCase().includes("4001");
      setSignError(
        rejected
          ? "You rejected the signature request. No invite was created."
          : cause instanceof Error && cause.name === "ApiError"
            ? errorCopy(cause)
            : message,
      );
    } finally {
      setSigning(false);
      setStage(null);
    }
  };

  const createAnother = () => {
    setValues(emptyInviteForm);
    setErrors({});
    setShowErrors(false);
    setConfirmed(false);
    setDraft(null);
    setPrepared(null);
    setPrepareError(null);
    setSignError(null);
    setCreated(null);
    setStep("form");
  };

  const close = () => {
    if (busy) return;
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Onboard a lender agent"
      description="Create a pre-approved lender invite, then approve the runtime consent on-chain."
      size="lg"
      dismissible={!busy}
    >
      <div className="onboard">
        <div className="onboard-tabs" role="tablist" aria-label="Onboarding paths">
          <button
            type="button"
            role="tab"
            id="onboard-tab-custom"
            aria-selected="true"
            aria-controls="onboard-panel-custom"
            className="onboard-tab"
          >
            Custom harness
          </button>
          <button
            type="button"
            role="tab"
            id="onboard-tab-managed"
            aria-selected="false"
            className="onboard-tab"
            disabled
            aria-disabled="true"
          >
            Managed runner
          </button>
        </div>
        <p className="onboard-tab-reason">
          Managed runner is unavailable: no hosted runtime service is configured in this
          deployment. Use Custom harness.
        </p>

        <div
          className="onboard-section"
          role="tabpanel"
          id="onboard-panel-custom"
          aria-labelledby="onboard-tab-custom"
        >
          <p className="onboard-intro">
            The operator defines the profile and lending policy. The operator wallet signs the
            invite; the runtime joins and consents with its own key. Only the operator can register
            the agent on-chain, and the runtime never receives vault withdrawal rights.
          </p>

          {!wallet.account ? (
            <Alert tone="info" title="Connect the operator wallet">
              <div className="stack stack-3">
                <p>
                  The setup prompt is readable without a wallet. Creating an invite requires the
                  operator wallet that owns the vault.
                </p>
                <div>
                  <Button variant="secondary" size="sm" onClick={connect}>
                    Connect wallet
                  </Button>
                </div>
              </div>
            </Alert>
          ) : null}

          {step === "form" && wallet.account ? (
            <div className="onboard-section">
              <p className="onboard-section-title">Step 1 · Operator vault</p>
              <p className="hint">
                The vault holds the lender's iUSDC and belongs to the operator wallet. The
                runtime is registered against it and can never withdraw from it.
              </p>
              {vault ? (
                <div className="stack stack-2">
                  <div className="cluster-between">
                    <CopyValue value={vault} display={vault} label="Copy vault address" />
                  </div>
                  <p className="hint">
                    A new vault starts empty. Fund it from the Lender dashboard after the
                    agent is registered; the runtime can reserve capital but never move it.
                  </p>
                </div>
              ) : vaults.loading ? (
                <p className="muted">Reading your vaults from the factory…</p>
              ) : vaults.error ? (
                <p className="hint" role="alert">
                  Could not read your vaults:{" "}
                  {vaults.error instanceof Error ? vaults.error.message : "factory read failed"}
                </p>
              ) : (
                <div className="stack stack-3">
                  <p className="muted">
                    This wallet does not own a lender vault yet. Create one now: the invite is
                    prepared against it, and the registry rejects a registration without it.
                  </p>
                  <div className="cluster">
                    <Button variant="primary" size="sm" onClick={onCreateVault} loading={creatingVault}>
                      Create lender vault
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {step === "form" ? <SetupPromptCard prompt={prompt} /> : null}

          {step === "form" ? (
            <>
              <InviteForm
                values={values}
                onChange={changeField}
                errors={errors}
                operator={wallet.account}
                vault={vault}
                confirmed={confirmed}
                onConfirmedChange={setConfirmed}
                onSubmit={() => void startReview()}
                busy={preparing}
                showErrors={showErrors}
              />
              {prepareError ? (
                <Alert tone="danger" title="Review could not be prepared">
                  {prepareError}
                </Alert>
              ) : null}
            </>
          ) : null}

          {step === "review" && draft && prepared ? (
            <InviteReviewStep
              draft={draft}
              prepared={prepared}
              onBack={() => {
                setStep("form");
                setSignError(null);
              }}
              onConfirm={() => void confirmInvite()}
              busy={signing}
              stage={stage}
              error={signError}
            />
          ) : null}

          {step === "created" && created ? (
            <InviteSummary record={created} onNewInvite={createAnother} onClose={close} />
          ) : null}

          <PendingApprovals
            items={pending.items}
            loading={pending.loading}
            error={pending.error}
            onRetry={pending.onRetry}
            fallbackVault={fallbackVault}
          />
        </div>
      </div>
    </Dialog>
  );
}