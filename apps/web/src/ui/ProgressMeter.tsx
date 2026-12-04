import type { ReactNode } from "react";

export function ProgressMeter({
  value,
  max,
  label,
  caption,
}: {
  value: number;
  max: number;
  label: string;
  caption?: ReactNode;
}) {
  const safeMax = max > 0 ? max : 1;
  const safeValue = Math.min(Math.max(value, 0), safeMax);
  return (
    <div className="progress">
      <div className="progress-header">
        <span className="progress-label">{label}</span>
        {caption ? <span className="progress-caption">{caption}</span> : null}
      </div>
      <progress value={safeValue} max={safeMax} aria-label={label}>
        {safeValue} of {safeMax}
      </progress>
    </div>
  );
}