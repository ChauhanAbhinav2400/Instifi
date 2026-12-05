import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Count Up — adapted from React Bits (reactbits.dev).
 *
 * Numbers tick from `from` to `to` the first time they scroll into view. The
 * upstream component leans on `motion`; this port uses a plain rAF loop so the
 * console keeps its dependency list, and it formats through Intl so dashes and
 * token amounts still render correctly.
 */
export function CountUp({
  to,
  from = 0,
  duration = 1.1,
  decimals = 0,
  separator = ",",
  prefix = "",
  suffix = "",
  className,
  startWhen = true,
}: {
  to: number;
  from?: number;
  duration?: number;
  decimals?: number;
  separator?: string;
  prefix?: string;
  suffix?: string;
  className?: string;
  startWhen?: boolean;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [value, setValue] = useState(from);
  const [played, setPlayed] = useState(false);

  const format = useMemo(() => {
    const formatter = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: false,
    });
    return (input: number) => {
      const plain = formatter.format(input);
      if (!separator) return plain;
      const [int, frac] = plain.split(".");
      const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
      return frac ? `${grouped}.${frac}` : grouped;
    };
  }, [decimals, separator]);

  useEffect(() => {
    if (!startWhen || played) return;
    const node = ref.current;
    if (!node) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reduce) {
      setValue(to);
      setPlayed(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setPlayed(true);
        const started = performance.now();
        const step = (now: number) => {
          const t = Math.min(1, (now - started) / (duration * 1000));
          const eased = 1 - Math.pow(1 - t, 3);
          setValue(from + (to - from) * eased);
          if (t < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [duration, from, played, startWhen, to]);

  return (
    <span ref={ref} className={className} aria-label={`${prefix}${format(to)}${suffix}`}>
      {prefix}
      {format(value)}
      {suffix}
    </span>
  );
}
