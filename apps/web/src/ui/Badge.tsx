import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function statusTone(status: string): BadgeTone {
  switch (status) {
    case "ACTIVE":
    case "OPEN":
    case "RESERVED":
    case "REGISTERED":
    case "VERIFIED":
      return "success";
    case "FILLED":
    case "ACCEPTED":
    case "JOINED":
    case "CONSENTED":
    case "REPAID":
      return "accent";
    case "PAUSED":
    case "DEFAULTED":
    case "INVITED":
    case "UNVERIFIED":
    case "NOT_CONFIGURED":
      return "warning";
    case "RETIRED":
    case "CANCELLED":
    case "EXPIRED":
    case "REJECTED":
    case "LIQUIDATED":
    case "FAILED":
      return "danger";
    default:
      return "neutral";
  }
}

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={statusTone(status)}>{status}</Badge>;
}