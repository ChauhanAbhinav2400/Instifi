import { useEffect, useRef, useState, type ElementType } from "react";
import "./blur-text.css";

/**
 * Blur Text — adapted from React Bits (reactbits.dev).
 *
 * Each word resolves from a soft blur on mount, staggered. The animation runs
 * once, and `prefers-reduced-motion` turns it off entirely.
 */
export function BlurText({
  text,
  className,
  delay = 55,
  as: Tag = "span",
}: {
  text: string;
  className?: string;
  delay?: number;
  as?: ElementType;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <Tag ref={ref as never} className={`blur-text${inView ? " is-visible" : ""}${className ? ` ${className}` : ""}`}>
      {text.split(" ").map((word, index) => (
        <span className="blur-text__word" style={{ animationDelay: `${index * delay}ms` }} key={`${word}-${index}`}>
          {word}
          {index < text.split(" ").length - 1 ? "\u00a0" : ""}
        </span>
      ))}
    </Tag>
  );
}
