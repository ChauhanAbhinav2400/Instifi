import type { Timestamp } from "./types.ts";

const GROUP = /\B(?=(\d{3})+(?!\d))/g;

function toInteger(value: string | bigint | number): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("invalid number");
    return BigInt(Math.trunc(value));
  }
  if (/^-?\d+$/.test(value)) return BigInt(value);
  throw new Error("invalid integer");
}

/** Parse a decimal user input into base units. Returns null for bad input. */
export function parseBaseUnits(input: string, decimals: number): bigint | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d*\.?\d*$/.test(trimmed)) return null;
  const [wholeRaw, fractionRaw = ""] = trimmed.split(".");
  if (!wholeRaw && !fractionRaw) return null;
  if (fractionRaw.length > decimals) return null;
  const whole = wholeRaw === "" ? "0" : wholeRaw;
  const fraction = fractionRaw.padEnd(decimals, "0");
  try {
    return BigInt(`${whole}${fraction}`);
  } catch {
    return null;
  }
}

export function formatBaseUnits(value: string | bigint, decimals: number): string {
  return ((typeof value === "bigint" ? value : BigInt(value)) / 10n ** BigInt(decimals)).toString();
}

/**
 * Render a base-unit amount. Groups thousands, trims fraction digits and
 * never rounds a positive amount down to zero.
 */
export function formatToken(
  value: string | bigint | number,
  decimals: number,
  symbol?: string,
  maxFraction?: number,
): string {
  let amount: bigint;
  try {
    amount = toInteger(value);
  } catch {
    return "—";
  }
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const whole = absolute / base;
  const fraction = absolute % base;

  const limit = maxFraction ?? (decimals <= 6 ? 2 : 4);
  let fractionText = fraction.toString().padStart(decimals, "0").slice(0, limit).replace(/0+$/, "");

  if (absolute > 0n && whole === 0n && fractionText === "") {
    return `< 0.${"0".repeat(Math.max(limit - 1, 1))}1${symbol ? ` ${symbol}` : ""}`;
  }

  const wholeText = whole.toString().replace(GROUP, ",");
  const text = fractionText ? `${wholeText}.${fractionText}` : wholeText;
  const signed = negative ? `-${text}` : text;
  return symbol ? `${signed} ${symbol}` : signed;
}

export function formatUsdLike(value: string | bigint, decimals = 6): string {
  return `$${formatToken(value, decimals, undefined, 2)}`;
}

export function formatBps(bps: number): string {
  if (!Number.isFinite(bps)) return "—";
  const percent = bps / 100;
  const text = percent.toFixed(2).replace(/\.?0+$/, "");
  return `${text}%`;
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US");
}

export function parseTime(value: Timestamp | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value < 1e12 ? value * 1000 : value;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const numeric = Number(trimmed);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

export function formatDateTime(value: Timestamp | null | undefined): string {
  const ms = parseTime(value);
  if (ms === null) return "—";
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(ms));
}

/** Date only, e.g. "Jan 5, 2027". For dense tables where the time adds noise. */
export function formatDate(value: Timestamp | null | undefined): string {
  const ms = parseTime(value);
  if (ms === null) return "—";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(new Date(ms));
}

export function formatRelative(value: Timestamp | null | undefined, now = Date.now()): string {
  const ms = parseTime(value);
  if (ms === null) return "—";
  const delta = ms - now;
  const absolute = Math.abs(delta);
  const minutes = Math.round(absolute / 60_000);
  const hours = Math.round(absolute / 3_600_000);
  const days = Math.round(absolute / 86_400_000);
  let amount: string;
  if (absolute < 45_000) amount = "a moment";
  else if (minutes < 60) amount = `${minutes} min`;
  else if (hours < 24) amount = `${hours} h`;
  else amount = `${days} d`;
  if (delta >= 0) return amount === "a moment" ? "in a moment" : `in ${amount}`;
  return amount === "a moment" ? "just now" : `${amount} ago`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 s";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

export function shortAddress(address: string | null | undefined, size = 4): string {
  if (!address) return "—";
  if (address.length <= size * 2 + 2) return address;
  return `${address.slice(0, size + 2)}…${address.slice(-size)}`;
}

export function shortHash(hash: string | null | undefined): string {
  if (!hash) return "—";
  if (hash.length <= 18) return hash;
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

export function isoOrNull(value: Timestamp | null | undefined): string | null {
  const ms = parseTime(value);
  return ms === null ? null : new Date(ms).toISOString();
}

export function explorerTxUrl(explorerUrl: string | undefined, hash: string): string | null {
  if (!explorerUrl) return null;
  const base = explorerUrl.replace(/\/$/, "");
  const path = base.includes("hashscan") ? "transaction" : "tx";
  return `${base}/${path}/${hash}`;
}

export function explorerAddressUrl(explorerUrl: string | undefined, address: string): string | null {
  if (!explorerUrl) return null;
  const base = explorerUrl.replace(/\/$/, "");
  const path = base.includes("hashscan") ? "account" : "address";
  return `${base}/${path}/${address}`;
}

export async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, "").trim();
}
