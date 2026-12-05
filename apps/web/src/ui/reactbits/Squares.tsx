import { useEffect, useRef } from "react";

/**
 * Squares — adapted from React Bits (reactbits.dev, Backgrounds/Squares).
 *
 * A canvas grid that drifts slowly and fills the cell under the pointer. The
 * upstream version hardcodes colours and runs forever; this port reads the
 * console's tokens (so it follows the theme), stops when off screen, and draws
 * one static frame when the reader asks for reduced motion.
 */
export function Squares({
  direction = "diagonal",
  speed = 0.25,
  squareSize = 44,
  className,
}: {
  direction?: "diagonal" | "up" | "right" | "down" | "left";
  speed?: number;
  squareSize?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const offset = { x: 0, y: 0 };
    let hover: { x: number; y: number } | null = null;
    let raf = 0;
    let visible = true;
    let line = "";
    let fill = "";

    // Custom properties come back as raw `light-dark(...)` text that canvas
    // cannot parse, so the stylesheet maps them onto `color` and
    // `outline-color` and we read those resolved values instead.
    const readColors = () => {
      const styles = getComputedStyle(canvas);
      line = styles.color || "rgba(128,128,128,0.18)";
      fill = styles.outlineColor || "rgba(128,128,128,0.12)";
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(canvas.offsetWidth * dpr);
      canvas.height = Math.floor(canvas.offsetHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      readColors();
      draw();
    };

    const draw = () => {
      const w = canvas.offsetWidth;
      const h = canvas.offsetHeight;
      ctx.clearRect(0, 0, w, h);
      const startX = Math.floor(offset.x / squareSize) * squareSize;
      const startY = Math.floor(offset.y / squareSize) * squareSize;
      ctx.lineWidth = 1;
      for (let x = startX; x < w + squareSize; x += squareSize) {
        for (let y = startY; y < h + squareSize; y += squareSize) {
          const sx = Math.round(x - (offset.x % squareSize)) + 0.5;
          const sy = Math.round(y - (offset.y % squareSize)) + 0.5;
          const cellX = Math.floor((x - startX) / squareSize);
          const cellY = Math.floor((y - startY) / squareSize);
          if (hover && cellX === hover.x && cellY === hover.y) {
            ctx.fillStyle = fill;
            ctx.fillRect(sx, sy, squareSize, squareSize);
          }
          ctx.strokeStyle = line;
          ctx.strokeRect(sx, sy, squareSize, squareSize);
        }
      }
    };

    const tick = () => {
      raf = 0;
      if (!visible) return;
      const step = Math.max(speed, 0.05);
      const wrap = (value: number) => ((value % squareSize) + squareSize) % squareSize;
      if (direction === "right") offset.x = wrap(offset.x - step);
      else if (direction === "left") offset.x = wrap(offset.x + step);
      else if (direction === "up") offset.y = wrap(offset.y + step);
      else if (direction === "down") offset.y = wrap(offset.y - step);
      else {
        offset.x = wrap(offset.x - step);
        offset.y = wrap(offset.y - step);
      }
      draw();
      raf = requestAnimationFrame(tick);
    };

    const onMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const startX = Math.floor(offset.x / squareSize) * squareSize;
      const startY = Math.floor(offset.y / squareSize) * squareSize;
      hover = {
        x: Math.floor((mx + offset.x - startX) / squareSize),
        y: Math.floor((my + offset.y - startY) / squareSize),
      };
      if (reduce) draw();
    };
    const onLeave = () => {
      hover = null;
      if (reduce) draw();
    };

    const observer = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      if (visible && !reduce && !raf) raf = requestAnimationFrame(tick);
    });
    observer.observe(canvas);

    // The theme toggle flips <html data-theme>; repaint with the new tokens.
    const themeWatch = new MutationObserver(() => {
      readColors();
      draw();
    });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    window.addEventListener("resize", resize);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    resize();
    if (!reduce) raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      themeWatch.disconnect();
      window.removeEventListener("resize", resize);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, [direction, speed, squareSize]);

  return <canvas ref={canvasRef} className={`squares${className ? ` ${className}` : ""}`} aria-hidden="true" />;
}
