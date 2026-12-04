import { useEffect, useState } from "react";
import { copyText } from "../api/format.ts";

export function CopyValue({
  value,
  display,
  label,
  mono = true,
}: {
  value: string;
  display?: string;
  label: string;
  mono?: boolean;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2_000);
    return () => window.clearTimeout(timer);
  }, [state]);

  return (
    <span className="copy-value">
      <span className={mono ? "mono copy-text" : "copy-text"}>{display ?? value}</span>
      <button
        type="button"
        className="copy-button"
        aria-label={label}
        onClick={() => {
          void copyText(value).then((ok) => setState(ok ? "copied" : "failed"));
        }}
      >
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}
      </button>
      <span className="sr-only" role="status">
        {state === "copied" ? `${label}: copied.` : state === "failed" ? `${label}: copy failed.` : ""}
      </span>
    </span>
  );
}