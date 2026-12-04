import type { CSSProperties, ReactNode } from "react";
import "./animated-list.css";

/**
 * Animated List — adapted from React Bits (reactbits.dev).
 *
 * Items rise into place with a short stagger when the list mounts, which is how
 * the live feed announces records that just arrived. The upstream version
 * animates through `motion`; this port drives the same curve with a CSS
 * animation so the console keeps its dependency list, and it renders statically
 * when the reader asks for reduced motion.
 */
export function AnimatedList<T>({
  items,
  getKey,
  renderItem,
  as: Tag = "ul",
  className = "",
  maxIndex = 10,
}: {
  items: T[];
  getKey: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => ReactNode;
  as?: "ul" | "ol";
  className?: string;
  maxIndex?: number;
}) {
  return (
    <Tag className={`animated-list${className ? ` ${className}` : ""}`}>
      {items.map((item, index) => (
        <li
          key={getKey(item, index)}
          className="animated-list__item"
          style={{ "--index": Math.min(index, maxIndex) } as CSSProperties}
        >
          {renderItem(item, index)}
        </li>
      ))}
    </Tag>
  );
}
