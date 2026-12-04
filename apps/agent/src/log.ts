export type LogLevel = "debug" | "info" | "warn" | "error";
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEYS = new Set([
  "privatekey",
  "private_key",
  "mnemonic",
  "seed",
  "authorization",
  "cookie",
  "set-cookie",
  "secret",
  "password",
  "apikey",
  "api_key",
]);
/** Structured JSON logger. Redaction runs before serialization. */
export class Logger {
  private readonly level: LogLevel;
  private readonly sink: (line: string) => void;
  constructor(options: { level?: LogLevel; sink?: (line: string) => void } = {}) {
    this.level = options.level ?? "info";
    this.sink = options.sink ?? ((line) => process.stderr.write(line + "\n"));
  }
  debug(event: string, fields: Record<string, unknown> = {}) {
    this.write("debug", event, fields);
  }
  info(event: string, fields: Record<string, unknown> = {}) {
    this.write("info", event, fields);
  }
  warn(event: string, fields: Record<string, unknown> = {}) {
    this.write("warn", event, fields);
  }
  error(event: string, fields: Record<string, unknown> = {}) {
    this.write("error", event, fields);
  }
  private write(level: LogLevel, event: string, fields: Record<string, unknown>) {
    if (ORDER[level] < ORDER[this.level]) return;
    const record: Record<string, unknown> = { ts: new Date().toISOString(), level, event };
    for (const [key, value] of Object.entries(fields)) record[key] = redactValue(key, value);
    this.sink(safeJson(record));
  }
}
function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ ts: new Date().toISOString(), level: "error", event: "log_serialize_failed" });
  }
}
export function redact(value: unknown): unknown {
  return redactValue("", value);
}
function redactValue(key: string, value: unknown): unknown {
  const normalized = key.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (SECRET_KEYS.has(normalized)) return "[REDACTED]";
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((item) => redactValue("", item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([childKey, child]) => [
        childKey,
        redactValue(childKey, child),
      ]),
    );
  }
  return value;
}
