import { useEffect, useRef, useState } from "react";
import { invalidate } from "./query.ts";
import type { ProjectionEvent, ProjectionKind } from "./types.ts";

const FAMILIES: Record<ProjectionKind, string[]> = {
  market: ["/api/market", "/api/offers", "/api/loans"],
  loans: ["/api/loans", "/api/liquidation", "/api/market", "/api/agents"],
  agents: ["/api/agents", "/api/fleet"],
  onboarding: ["/api/agents/onboard", "/api/fleet"],
  decisions: ["/api/decisions", "/api/hcs"],
  economics: ["/api/economics"],
  health: ["/api/health"],
};

export function useProjectionStream(): { paused: boolean; reconnectAt: number | null } {
  const [paused, setPaused] = useState(false);
  const [reconnectAt, setReconnectAt] = useState<number | null>(null);
  const attempt = useRef(0);
  const timer = useRef<number | null>(null);
  const source = useRef<EventSource | null>(null);
  const hadOpen = useRef(false);

  useEffect(() => {
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const eventSource = new EventSource("/api/stream");
      source.current = eventSource;

      eventSource.addEventListener("open", () => {
        attempt.current = 0;
        setPaused(false);
        setReconnectAt(null);
        if (hadOpen.current) {
          invalidate(["/api/config", "/api/health", "/api/diagnostics"]);
        }
        hadOpen.current = true;
      });

      const typed: Array<[string, ProjectionKind[]]> = [
        ["agent.registered", ["agents", "onboarding"]],
        ["decision.recorded", ["decisions", "loans"]],
        ["onboarding.status", ["onboarding", "agents"]],
      ];
      for (const [eventName, kinds] of typed) {
        eventSource.addEventListener(eventName, () => {
          for (const kind of kinds) {
            const prefixes = FAMILIES[kind];
            if (prefixes) invalidate(prefixes);
          }
        });
      }

      eventSource.addEventListener("projection", (event) => {
        try {
          const parsed = JSON.parse((event as MessageEvent<string>).data) as ProjectionEvent;
          if (!parsed || !Array.isArray(parsed.kinds)) return;
          for (const kind of parsed.kinds) {
            const prefixes = FAMILIES[kind];
            if (prefixes) invalidate(prefixes);
          }
        } catch (error) {
          console.warn("Ignoring malformed projection event", (event as MessageEvent<string>).lastEventId, error);
        }
      });

      eventSource.addEventListener("error", () => {
        eventSource.close();
        source.current = null;
        if (disposed) return;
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
      source.current?.close();
      source.current = null;
    };
  }, []);

  return { paused, reconnectAt };
}