import type { ReactNode } from "react";
import { CountUp } from "./reactbits/CountUp.tsx";

export function Panel({
  title,
  description,
  actions,
  footer,
  children,
  id,
  tone,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  id?: string;
  tone?: "default" | "muted" | "warning" | "danger";
  className?: string;
}) {
  const headingId = id ? `${id}-heading` : undefined;
  return (
    <section
      className={`panel${tone && tone !== "default" ? ` panel-${tone}` : ""}${className ? ` ${className}` : ""}`}
      id={id}
      aria-labelledby={title ? headingId : undefined}
    >
      {title || description || actions ? (
        <header className="panel-header">
          <div className="panel-heading">
            {title ? (
              <h2 className="panel-title" id={headingId}>
                {title}
              </h2>
            ) : null}
            {description ? <div className="panel-description">{description}</div> : null}
          </div>
          {actions ? <div className="panel-actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className="panel-body">{children}</div>
      {footer ? <footer className="panel-footer">{footer}</footer> : null}
    </section>
  );
}

export function PageHeading({
  title,
  subtitle,
  actions,
  eyebrow,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  eyebrow?: string;
}) {
  return (
    <header className="page-heading">
      <div>
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1>{title}</h1>
        {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-heading-actions">{actions}</div> : null}
    </header>
  );
}

export function StatTile({
  label,
  value,
  unit,
  hint,
  loading = false,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: ReactNode;
  loading?: boolean;
}) {
  return (
    <div className="stat-tile">
      <p className="stat-label">{label}</p>
      {loading ? (
        <span className="skeleton skeleton-value" aria-hidden="true" />
      ) : (
        <p className="stat-value">
          <span className="stat-number">
            {typeof value === "number" ? <CountUp to={value} /> : value}
          </span>
          {unit ? <span className="stat-unit">{unit}</span> : null}
        </p>
      )}
      {hint ? <p className="stat-hint">{hint}</p> : null}
    </div>
  );
}

export type DefinitionItem = {
  term: ReactNode;
  value: ReactNode;
  mono?: boolean;
};

export function DefinitionList({
  items,
  emptyLabel = "No values to show.",
}: {
  items: DefinitionItem[];
  emptyLabel?: string;
}) {
  if (items.length === 0) return <p className="muted">{emptyLabel}</p>;
  return (
    <dl className="definition-list">
      {items.map((item, index) => (
        <div className="definition-row" key={index}>
          <dt>{item.term}</dt>
          <dd className={item.mono ? "mono" : undefined}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}