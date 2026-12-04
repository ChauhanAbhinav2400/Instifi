import { useId, type ReactNode } from "react";

type BaseFieldProps = {
  id?: string;
  label: string;
  hint?: string;
  error?: string | null;
  required?: boolean;
  disabled?: boolean;
};

export function Field({
  id,
  label,
  hint,
  error,
  required,
  children,
}: BaseFieldProps & { children: (props: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode }) {
  const generated = useId();
  const fieldId = id ?? generated;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={`field${error ? " field-invalid" : ""}`}>
      <label className="field-label" htmlFor={fieldId}>
        {label}
        {required ? <span className="field-required"> (required)</span> : null}
      </label>
      {children({ id: fieldId, describedBy, invalid: Boolean(error) })}
      {hint ? (
        <p className="field-hint" id={hintId}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="field-error" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function TextField({
  value,
  onChange,
  type = "text",
  placeholder,
  inputMode,
  autoComplete = "off",
  min,
  max,
  step,
  disabled,
  readOnly,
  ...base
}: BaseFieldProps & {
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "number" | "datetime-local" | "url";
  placeholder?: string;
  inputMode?: "text" | "decimal" | "numeric";
  autoComplete?: string;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  readOnly?: boolean;
}) {
  return (
    <Field {...base} disabled={disabled}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id}
          className="input"
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          inputMode={inputMode}
          autoComplete={autoComplete}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          readOnly={readOnly}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          aria-required={base.required || undefined}
        />
      )}
    </Field>
  );
}

export function TextareaField({
  value,
  onChange,
  rows = 12,
  placeholder,
  mono = false,
  ...base
}: BaseFieldProps & {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  mono?: boolean;
}) {
  return (
    <Field {...base}>
      {({ id, describedBy, invalid }) => (
        <textarea
          id={id}
          className={`textarea${mono ? " mono" : ""}`}
          value={value}
          rows={rows}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          aria-required={base.required || undefined}
          spellCheck={false}
        />
      )}
    </Field>
  );
}

export function SelectField({
  value,
  onChange,
  options,
  ...base
}: BaseFieldProps & {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <Field {...base}>
      {({ id, describedBy, invalid }) => (
        <select
          id={id}
          className="select"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          disabled={base.disabled}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function CheckboxField({
  id,
  label,
  checked,
  onChange,
  hint,
  error,
  disabled,
}: {
  id?: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: string;
  error?: string | null;
  disabled?: boolean;
}) {
  const generated = useId();
  const fieldId = id ?? generated;
  return (
    <div className={`checkbox-field${error ? " field-invalid" : ""}`}>
      <input
        id={fieldId}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
        aria-describedby={hint ? `${fieldId}-hint` : undefined}
      />
      <label htmlFor={fieldId}>{label}</label>
      {hint ? (
        <p className="field-hint" id={`${fieldId}-hint`}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
