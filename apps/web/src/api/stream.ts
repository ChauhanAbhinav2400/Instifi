import { useEffect, useRef, useState } from "react";
import { firstOnboardingTransition } from "./event-dedupe.ts";
import { invalidate } from "./query.ts";
import type { ProjectionEvent, ProjectionKind } from "./types.ts";

export const FAMILIES: Record<ProjectionKind, string[]> = {
  market: ["/api/market", "/api/loans", "/api/hcs", "/api/balances", "/api/vaults/summary"],
  loans: [
    "/api/loans",
    "/api/liquidation",
    "/api/market",
    "/api/agents",
    "/api/vaults/summary",
    "/api/hcs",
    "/api/balances",
  ],
  agents: ["/api/agents", "/api/vaults/summary"],
  balances: ["/api/balances"],
  onboarding: ["/api/agents/onboard", "/api/agents"],
  decisions: ["/api/decisions", "/api/hcs"],
  economics: ["/api/economics"],
  health: ["/api/health"],
};

/**
 * Agent and decision projections share the `/api/agents` prefix. The
 * onboarding queue lives under it too, but it is a separate, expensive read
 * that must only be refreshed by onboarding events or its own 5s poll.
 */
const INVALIDATE_EXCEPT: Partial<Record<ProjectionKind, string[]>> = {
  agents: ["/api/agents/onboard"],
  loans: ["/api/agents/onboard"],
};

export function useProjectionStream(): { paused: boolean; reconnectAt: number | null } {
  const [paused, setPaused] = useState(false);
  const [reconnectAt, setReconnectAt] = useState<number | null>(null);
  const attempt = useRef(0);
  const timer = useRef<number | null>(null);
  const stableTimer = useRef<number | null>(null);
  const source = useRef<EventSource | null>(null);
  const hadOpen = useRef(false);
  const seenOnboarding = useRef(new Set<string>());

  useEffect(() => {
    let disposed = false;

    const invalidateKind = (kind: ProjectionKind) => {
      const prefixes = FAMILIES[kind];
      if (prefixes) {
        invalidate(prefixes, {
          except: INVALIDATE_EXCEPT[kind],
          cancelRefetch: false,
        });
      }
    };

    const connect = () => {
      if (disposed) return;
      const eventSource = new EventSource("/api/stream");
      source.current = eventSource;

      eventSource.addEventListener("open", () => {
        setPaused(false);
        setReconnectAt(null);
        if (hadOpen.current) {
          invalidate(["/api/config", "/api/health", "/api/diagnostics"], {
            cancelRefetch: false,
          });
        }
        hadOpen.current = true;
        // Reset the backoff only once the connection has proven stable.
        // Resetting on every open turned a server that accepts then closes
        // into a one-second reconnect loop.
        if (stableTimer.current) window.clearTimeout(stableTimer.current);
        stableTimer.current = window.setTimeout(() => {
          attempt.current = 0;
        }, 10_000);
      });

      const typed: Array<[string, ProjectionKind[]]> = [
        ["agent.registered", ["agents", "onboarding"]],
        ["decision.recorded", ["decisions", "loans"]],
      ];
      for (const [eventName, kinds] of typed) {
        eventSource.addEventListener(eventName, () => {
          for (const kind of kinds) invalidateKind(kind);
        });
      }

      eventSource.addEventListener("onboarding.status", (event) => {
        let payload: unknown = null;
        try {
          const frame = JSON.parse((event as MessageEvent<string>).data) as {
            data?: unknown;
          };
          payload = frame?.data ?? null;
        } catch {
          payload = null;
        }
        // The list route republishes EXPIRED on every read. Without this
        // guard, invalidating the list refetches it and publishes again.
        if (!firstOnboardingTransition(seenOnboarding.current, payload)) return;
        for (const kind of ["onboarding", "agents"] as const) invalidateKind(kind);
      });

      eventSource.addEventListener("projection", (event) => {
        try {
          // The hub wraps every payload as {type, seq, data}; the kinds live in
          // data.kinds, not at the top level.
          const frame = JSON.parse((event as MessageEvent<string>).data) as {
            data?: { kinds?: ProjectionEvent["kinds"] };
          };
          const kinds = frame?.data?.kinds;
          if (!Array.isArray(kinds)) return;
          for (const kind of kinds) invalidateKind(kind);
        } catch (error) {
          console.warn("Ignoring malformed projection event", (event as MessageEvent<string>).lastEventId, error);
        }
      });

      eventSource.addEventListener("error", () => {
        eventSource.close();
        source.current = null;
        if (disposed) return;
        if (stableTimer.current) {
          window.clearTimeout(stableTimer.current);
          stableTimer.current = null;
        }
        setPaused(true);
        const delay = Math.min(1_000 * 2 ** attempt.current, 30_000);
        attempt.current += 1;
        setReconnectAt(Date.now() + delay);
        timer.current = window.setTimeout(connect, delay);
      });
    };

    connect();

    return () => {
      disposed = true;
      if (timer.current) window.clearTimeout(timer.current);
      if (stableTimer.current) window.clearTimeout(stableTimer.current);
      source.current?.close();
      source.current = null;
    };
  }, []);

  return { paused, reconnectAt };
}