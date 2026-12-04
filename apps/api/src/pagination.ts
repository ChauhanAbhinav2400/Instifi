import { AppError } from "./errors.ts";

export interface CursorPayload {
  v: 1;
  scope: string;
  after: string;
}

export function encodeCursor(scope: string, after: string): string {
  return Buffer.from(JSON.stringify({ v: 1, scope, after }), "utf8").toString("base64url");
}

export function decodeCursor(raw: string | undefined, scope: string): string | null {
  if (!raw) return null;
  let value: CursorPayload;
  try {
    value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as CursorPayload;
  } catch {
    throw new AppError("invalid_request", "Cursor is not valid base64url JSON.");
  }
  if (value.v !== 1 || value.scope !== scope || typeof value.after !== "string") {
    throw new AppError("invalid_request", "Cursor does not belong to this route.");
  }
  return value.after;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export function paginate<T>(
  ordered: T[],
  options: { cursor: string | undefined; scope: string; limit: number; id: (item: T) => string },
): Page<T> {
  const after = decodeCursor(options.cursor, options.scope);
  let start = 0;
  if (after !== null) {
    const index = ordered.findIndex((item) => options.id(item) === after);
    if (index < 0) throw new AppError("invalid_request", "Cursor points at a record that is not in this page scope.");
    start = index + 1;
  }
  const items = ordered.slice(start, start + options.limit);
  const nextIndex = start + items.length;
  const nextCursor =
    nextIndex < ordered.length && items.length > 0
      ? encodeCursor(options.scope, options.id(items[items.length - 1] as T))
      : null;
  return { items, nextCursor };
}

/** Newest-first by `(createdAt, id)` unless the caller pre-sorts. */
export function newestFirst<T>(items: T[], createdAt: (item: T) => number, id: (item: T) => string): T[] {
  return [...items].sort((a, b) => {
    const delta = createdAt(b) - createdAt(a);
    if (delta !== 0) return delta;
    return id(b).localeCompare(id(a), "en", { numeric: true });
  });
}