import type { ReactNode } from "react";
import { errorCopy } from "../api/client.ts";

export function Alert({
  tone = "danger",
  title,
  children,
}: {
  tone?: "danger" | "warning" | "info" | "success";
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className={`alert alert-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      {title ? <p className="alert-title">{title}</p> : null}
      <div className="alert-body">{children}</div>
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  return (
    <p className="inline-error" role="alert">
      {errorCopy(error)}
    </p>
  );
}

export function InlineNote({ children }: { children: ReactNode }) {
  return <p className="inline-note">{children}</p>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <p className="muted">{children}</p>;
}

export function EmptyHint({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-hint">
      <p className="empty-hint-title">{title}</p>
      {children ? <div className="empty-hint-body">{children}</div> : null}
    </div>
  );
}

export function Mono({ children }: { children: ReactNode }) {
  return <span className="mono">{children}</span>;
}