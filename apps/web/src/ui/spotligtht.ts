/**
 * Cosmetic only: feeds the cursor position into --mx / --my on the cards that
 * have a hover glow in styles.css. No state, no React, no effect on behaviour.
 */
const SELECTOR = ".stat-tile, .offer-card, .loan-card, .agent-card, .diagnostic-card";

export function installSpotlight(): void {
  if (typeof window === "undefined") return;
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  let frame = 0;
  document.addEventListener(
    "pointermove",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const card = target.closest<HTMLElement>(SELECTOR);
      if (!card) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--mx", `${event.clientX - rect.left}px`);
        card.style.setProperty("--my", `${event.clientY - rect.top}px`);
      });
    },
    { passive: true },
  );
}