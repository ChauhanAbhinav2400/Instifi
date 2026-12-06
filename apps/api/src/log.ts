/**
 * Listener for `pg.Pool` "error" events. An idle client dropped by the server
 * is not a reason to crash the process (the pool evicts it and the next query
 * reconnects), but it must not vanish either: write one structured line.
 */
export function logPoolError(pool: string): (error: Error) => void {
  return (error) => {
    process.stderr.write(
      `${JSON.stringify({
        level: "error",
        message: "database pool error",
        pool,
        error: String(error?.message ?? error).slice(0, 280),
      })}\n`,
    );
  };
}
