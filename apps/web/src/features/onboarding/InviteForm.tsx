import type { Address } from "../../api/types.ts";
import { Button } from "../../ui/Button.tsx";
import { CheckboxField, TextField, TextareaField } from "../../ui/Field.tsx";
import { starterPolicyJson } from "./prompts.ts";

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

export type InviteFormValues = {
  runtime: string;
  name: string;
  description: string;
  deadlineMinutes: string;
  policyJson: string;
};

export type InviteFieldErrors = Partial<Record<keyof InviteFormValues, string>>;

export const emptyInviteForm: InviteFormValues = {
  runtime: "",
  name: "",
  description: "",
  deadlineMinutes: "15",
  policyJson: starterPolicyJson,
};

export function validateInvite(
  values: InviteFormValues,
  operator: Address | null,
  vault: Address | null | undefined,
): { draft: InviteDraft | null; errors: InviteFieldErrors } {
  const errors: InviteFieldErrors = {};
  if (!operator) {
    errors.runtime = "Connect the operator wallet before creating an invite.";
  }
  const runtime = values.runtime.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(runtime)) {
    errors.runtime = "Enter a valid runtime wallet address. It must differ from the operator wallet.";
  } else if (operator && runtime.toLowerCase() === operator.toLowerCase()) {
    errors.runtime = "Enter a valid runtime wallet address. It must differ from the operator wallet.";
  }
  const name = values.name.trim();
  // Blank falls back to a name derived from the runtime address; a supplied name
// is authoritative and the runtime may not replace it at join.
  if (name.length === 1 || name.length > 64) {
    errors.name = "Leave the name blank or use 2 to 64 characters.";
  }
  const description = values.description.trim();
  if (description.length > 400) {
    errors.description = "Keep the description under 400 characters.";
  }
  const minutes = Number(values.deadlineMinutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    errors.deadlineMinutes = "Choose a deadline between 1 and 60 minutes.";
  }
  let policy: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(values.policyJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.policyJson = "Policy must be a JSON object.";
    } else {
      policy = parsed as Record<string, unknown>;
    }
  } catch {
    errors.policyJson = "Policy must be a valid JSON object.";
  }
  if (Object.keys(errors).length > 0 || !policy || !operator) {
    return { draft: null, errors };
  }
  return {
    draft: {
      operator,
      runtime: runtime as Address,
      vault: vault ?? undefined,
      name,
      description,
      policy,
      policyJson: values.policyJson,
      deadlineMinutes: minutes,
      deadlineUnix: Math.floor(Date.now() / 1000) + minutes * 60,
    },
    errors,
  };
}

export function InviteForm({
  values,
  onChange,
  errors,
  operator,
  vault,
  confirmed,
  onConfirmedChange,
  onSubmit,
  busy,
  showErrors,
}: {
  values: InviteFormValues;
  onChange: (key: keyof InviteFormValues, value: string) => void;
  errors: InviteFieldErrors;
  operator: Address | null;
  vault?: Address | null;
  confirmed: boolean;
  onConfirmedChange: (checked: boolean) => void;
  onSubmit: () => void;
  busy: boolean;
  showErrors: boolean;
}) {
  const errorList = Object.entries(errors).filter(([, message]) => Boolean(message)) as Array<
    [string, string]
  >;

  return (
    <form
      className="stack stack-4 onboard-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div>
        <h3 className="panel-title">2. Describe the runtime</h3>
        <p className="hint">
          Four values come back from the runtime interview: runtime wallet, agent name,
          description, and policy JSON. Set a short consent deadline.
        </p>
        {vault ? (
          <p className="hint">
            Registration will use the operator vault <span className="mono">{vault}</span>.
          </p>
        ) : operator ? (
          <p className="inline-warning">
            No lender vault was found for this operator. The platform requires one before an
            invite can be created.
          </p>
        ) : null}
      </div>

      {showErrors && errorList.length > 0 ? (
        <div className="form-error-summary" id="invite-error-summary" role="alert" tabIndex={-1}>
          <strong>Check the highlighted fields and try again.</strong>
          <ul>
            {errorList.map(([key, message]) => (
              <li key={key}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="form-grid">
        <div className="field-full">
          <TextField
            label="Runtime wallet address"
            value={values.runtime}
            onChange={(value) => onChange("runtime", value)}
            placeholder="0x…"
            hint="The runtime generates its own key. Never paste a private key, mnemonic, or seed phrase."
            error={showErrors ? errors.runtime : undefined}
            required
          />
        </div>
        <TextField
          label="Agent name"
          value={values.name}
          onChange={(value) => onChange("name", value)}
          placeholder="Northwind credit"
          hint="2 to 64 characters. This is the directory label."
          error={showErrors ? errors.name : undefined}
          required
        />
        <TextField
          label="Deadline · minutes (1 to 60)"
          value={values.deadlineMinutes}
          onChange={(value) => onChange("deadlineMinutes", value)}
          inputMode="numeric"
          placeholder="15"
          hint="Between 1 and 60 minutes."
          error={showErrors ? errors.deadlineMinutes : undefined}
          required
        />
        <div className="field-full">
          <TextareaField
            label="Agent description"
            value={values.description}
            onChange={(value) => onChange("description", value)}
            rows={2}
            placeholder="Independent lender on the InstiFi credit marketplace."
            hint="Optional, up to 400 characters. Display metadata only."
            error={showErrors ? errors.description : undefined}
          />
        </div>
        <div className="field-full">
          <TextareaField
            label="Policy JSON"
            value={values.policyJson}
            onChange={(value) => onChange("policyJson", value)}
            rows={12}
            mono
            placeholder={starterPolicyJson}
            hint="Must parse as a JSON object. Unknown keys are preserved. The starter is the default policy."
            error={showErrors ? errors.policyJson : undefined}
            required
          />
        </div>
      </div>

      <CheckboxField
        label="I reviewed the runtime profile and lending policy that will be pinned."
        checked={confirmed}
        onChange={onConfirmedChange}
        hint="The agent name, description, and policy are published in the platform metadata and pinned on-chain by hash."
      />

      <div className="form-actions">
        <span className="hint">
          The operator signs the invite message with the wallet; no gas is spent.
        </span>
        <Button
          type="submit"
          variant="primary"
          disabled={!operator || !vault || !confirmed || busy}
          loading={busy}
        >
          Create invite
        </Button>
      </div>
    </form>
  );
}