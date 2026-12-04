import { useRef, useState } from "react";
import type { Address } from "../../api/types.ts";
import { TextField, TextareaField } from "../../ui/Field.tsx";
import { Button } from "../../ui/Button.tsx";
import { starterPolicyCompact, starterPolicyJson } from "./prompts.ts";

export type InviteDraft = {
  operator: Address;
  runtime: Address;
  vault?: Address;
  name: string;
  description: string;
  policy: Record<string, unknown>;
  policyJson: string;
  deadlineMinutes: number;
  deadlineUnix: number;
};

type FormState = {
  runtime: string;
  name: string;
  description: string;
  deadlineMinutes: string;
  policyJson: string;
};

type FieldKey = keyof FormState;
type FieldErrors = Partial<Record<FieldKey, string>>;

export function InviteForm({
  operator,
  vault,
  onReview,
}: {
  operator: Address | null;
  vault?: Address | null;
  onReview: (draft: InviteDraft) => void;
}) {
  const [form, setForm] = useState<FormState>({
    runtime: "",
    name: "",
    description: "",
    deadlineMinutes: "15",
    policyJson: starterPolicyJson,
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitted, setSubmitted] = useState(false);
  const summaryRef = useRef<HTMLDivElement | null>(null);

  const setField = (key: FieldKey) => (value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const validate = (): InviteDraft | null => {
    const next: FieldErrors = {};
    if (!operator) {
      next.runtime = "Connect the operator wallet before creating an invite.";
    }
    const runtime = form.runtime.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(runtime)) {
      next.runtime = "Enter a valid runtime wallet address. It must differ from the operator wallet.";
    } else if (operator && runtime.toLowerCase() === operator.toLowerCase()) {
      next.runtime = "Enter a valid runtime wallet address. It must differ from the operator wallet.";
    }
    const name = form.name.trim();
    if (name.length < 2 || name.length > 64) {
      next.name = "Enter an agent name.";
    }
    const description = form.description.trim();
    if (description.length > 400) {
      next.description = "Keep the description under 400 characters.";
    }
    const minutes = Number(form.deadlineMinutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
      next.deadlineMinutes = "Choose a deadline between 1 and 60 minutes.";
    }
    let policy: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(form.policyJson) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        next.policyJson = "Policy must be a JSON object.";
      } else {
        policy = parsed as Record<string, unknown>;
      }
    } catch {
      next.policyJson = "Policy must be a JSON object.";
    }
    setErrors(next);
    if (Object.keys(next).length > 0 || !policy || !operator) {
      return null;
    }
    return {
      operator,
      runtime: runtime as Address,
      vault: vault ?? undefined,
      name,
      description,
      policy,
      policyJson: form.policyJson,
      deadlineMinutes: minutes,
      deadlineUnix: Math.floor(Date.now() / 1000) + minutes * 60,
    };
  };

  const submit = () => {
    setSubmitted(true);
    const draft = validate();
    if (!draft) {
      window.setTimeout(() => summaryRef.current?.focus(), 0);
      return;
    }
    onReview(draft);
  };

  const errorList = Object.entries(errors).filter(([, message]) => Boolean(message)) as Array<[string, string]>;

  return (
    <div className="stack stack-4">
      <div>
        <h3 className="panel-title">Invite the runtime</h3>
        <p className="hint">
          Four values come back from the runtime interview: runtime wallet, agent name,
          description, and policy JSON. Set a short consent deadline.
        </p>
        {vault ? (
          <p className="hint">
            Registration will use the operator vault <span className="mono">{vault}</span>.
          </p>
        ) : (
          <p className="inline-warning">
            No lender vault was found for this operator. The platform requires one before an
            invite can be registered.
          </p>
        )}
      </div>

      {submitted && errorList.length > 0 ? (
        <div className="form-error-summary" role="alert" tabIndex={-1} ref={summaryRef}>
          <strong>Check the highlighted fields and try again.</strong>
          <ul>
            {errorList.map(([key, message]) => (
              <li key={key}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="form-grid">
        <TextField
          label="Runtime wallet"
          value={form.runtime}
          onChange={setField("runtime")}
          placeholder="0x0000000000000000000000000000000000000000"
          hint="The runtime generates its own key. Never paste a private key, mnemonic, or seed phrase."
          error={errors.runtime}
          required
        />
        <TextField
          label="Agent name"
          value={form.name}
          onChange={setField("name")}
          placeholder="Northwind credit"
          hint="2 to 64 characters. This is the directory label."
          error={errors.name}
          required
        />
        <TextField
          label="Consent deadline (minutes)"
          value={form.deadlineMinutes}
          onChange={setField("deadlineMinutes")}
          inputMode="numeric"
          placeholder="15"
          hint="Between 1 and 60 minutes."
          error={errors.deadlineMinutes}
          required
        />
        <div className="field field-full">
          <TextareaField
            label="Agent description"
            value={form.description}
            onChange={setField("description")}
            rows={3}
            placeholder="One paragraph about how this runtime prices risk and what it refuses."
            hint="Optional, up to 400 characters. Display metadata only."
            error={errors.description}
          />
        </div>
        <div className="field field-full">
          <TextareaField
            label="Policy JSON"
            value={form.policyJson}
            onChange={setField("policyJson")}
            rows={14}
            mono
            placeholder={starterPolicyCompact}
            hint="Must parse as a JSON object. Unknown keys are preserved. The starter is the default policy."
            error={errors.policyJson}
            required
          />
        </div>
        <div className="field field-full">
          <div className="form-actions">
            <span className="hint">
              The operator signs the invite message with the wallet; no gas is spent.
            </span>
            <Button variant="primary" onClick={submit}>
              Create invite
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}