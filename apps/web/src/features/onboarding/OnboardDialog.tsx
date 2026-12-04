import { useEffect, useMemo, useState } from "react";
import type { Address, OnboardingRecord } from "../../api/types.ts";
import { api, errorCopy } from "../../api/client.ts";
import { normalizeResponse } from "../../api/normalize.ts";
import { invalidate } from "../../api/query.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { walletClientFromProvider, walletErrorMessage } from "../../wallet/chain.ts";
import { Alert } from "../../ui/Feedback.tsx";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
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
    profile: { name: draft.name, description: draft.description, services: [] },
    policy: draft.policy,
    deadline: draft.deadlineUnix,
  };
}

async function createInviteRecord(
  body: Record<string, unknown>,
  signature: string,
): Promise<OnboardingRecord> {
  const response = await fetch("/api/agents/onboard/invite", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: JSON.stringify({ ...body, signature }),
  });
  const payload = (await response.json().catch(() => null)) as
    | OnboardingRecord
    | { error?: { message?: string } }
    | null;
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "error" in payload
        ? payload.error?.message
        : undefined;
    throw new Error(message ?? "The platform could not create the invite.");
  }
  return normalizeResponse("/api/agents/onboard/invite", payload) as OnboardingRecord;
}

export function OnboardDialog({
  open,
  onClose,
  fallbackVault,
  pending,
}: {
  open: boolean;
  onClose: () => void;
  fallbackVault: Address | null;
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
    const result = validateInvite(values, wallet.account, fallbackVault);
    setErrors(result.errors);
    setShowErrors(true);
    setPrepareError(null);
    setSignError(null);
    setStage(null);
    if (!result.draft) return;
    if (!fallbackVault) {
      setPrepareError("Create the operator vault before preparing an invite.");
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
      setStage("Waiting for the wallet signature.");
      const client = walletClientFromProvider(wallet.account);
      const signature = await client.signMessage({
        account: wallet.account,
        message: prepared.message,
      });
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

          {step === "form" ? <SetupPromptCard prompt={prompt} /> : null}

          {step === "form" ? (
            <>
              <InviteForm
                values={values}
                onChange={changeField}
                errors={errors}
                operator={wallet.account}
                vault={fallbackVault}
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