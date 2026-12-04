import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import "./spotlight-card.css";

/**
 * Spotlight Card — adapted from React Bits (reactbits.dev).
 *
 * A surface lit by a soft radial spotlight that follows the pointer and picks
 * up a faint edge highlight. The original ships hardcoded dark/light palettes;
 * here the surface, border, shadow and spotlight colour come from the console's
 * own variables so the card works in both themes.
 */
export function SpotlightCard({
  children,
  className = "",
  style,
  spotlightColor,
  intensity = 0.14,
  size = 420,
  smoothing = 0.4,
  as: Tag = "div",
  ...rest
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  spotlightColor?: string;
  intensity?: number;
  size?: number;
  smoothing?: number;
  as?: "div" | "section" | "article" | "li";
} & Omit<React.HTMLAttributes<HTMLElement>, "children" | "className" | "style">) {
  const rootRef = useRef<HTMLElement | null>(null);
  const lightRef = useRef<HTMLSpanElement | null>(null);
  const edgeRef = useRef<HTMLSpanElement | null>(null);
  const settings = useRef({ intensity, size, smoothing, spotlightColor });
  settings.current = { intensity, size, smoothing, spotlightColor };

  useEffect(() => {
    const root = rootRef.current;
    const light = lightRef.current;
    const edge = edgeRef.current;
    if (!root || !light || !edge) return;

    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reduce) return;

    const state = { x: 0, y: 0, presence: 0 };
    const pointer = { x: 0, y: 0, active: false };
    const tone = () => settings.current.spotlightColor ?? "var(--color-accent)";
    let raf = 0;
    let last = 0;
    let alive = true;

    const paint = () => {
      const s = settings.current;
      const stops = `color-mix(in srgb, ${tone()} 22%, transparent) 0%, color-mix(in srgb, ${tone()} 8%, transparent) 45%, transparent 72%`;
      const gradient = `radial-gradient(${s.size}px circle at ${state.x.toFixed(1)}px ${state.y.toFixed(1)}px, ${stops})`;
      light.style.background = gradient;
      edge.style.background = gradient.replace(`${s.size}px circle`, `${s.size * 0.7}px circle`);
      light.style.opacity = String(Math.min(1, state.presence * s.intensity * 4));
      edge.style.opacity = String(Math.min(1, state.presence * 0.5));
    };

    const tick = (now: number) => {
      raf = 0;
      if (!alive) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const rect = root.getBoundingClientRect();
      const target = pointer.active && pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom ? 1 : 0;
      const tx = pointer.x - rect.left;
      const ty = pointer.y - rect.top;
      if (state.presence < 0.02 && target > 0) {
        state.x = tx;
        state.y = ty;
      }
      const follow = 1 - Math.exp(-dt / (0.02 + settings.current.smoothing * 0.2));
      state.x += (tx - state.x) * follow;
      state.y += (ty - state.y) * follow;
      state.presence += (target - state.presence) * (1 - Math.exp(-dt / 0.18));
      if (Math.abs(target - state.presence) < 0.002) state.presence = target;
      paint();
      const moving = Math.abs(tx - state.x) > 0.2 || Math.abs(ty - state.y) > 0.2;
      if (moving || state.presence !== target) raf = requestAnimationFrame(tick);
    };

    const wake = () => {
      if (raf || !alive) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const onMove = (event: PointerEvent) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
      wake();
    };
    const onLeave = () => {
      pointer.active = false;
      wake();
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("scroll", wake, { capture: true, passive: true });
    root.addEventListener("pointerleave", onLeave);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("scroll", wake, { capture: true } as EventListenerOptions);
      root.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <Tag ref={rootRef as never} className={`spotlight-card${className ? ` ${className}` : ""}`} style={style} {...rest}>
      {children}
      <span ref={lightRef} className="spotlight-card__light" aria-hidden="true" />
      <span ref={edgeRef} className="spotlight-card__edge" aria-hidden="true" />
    </Tag>
  );
}
