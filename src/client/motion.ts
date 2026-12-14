// Motion for visible feedback only. Never use a decorative animation as
// the clock for a hold, expiry, undo, or network request.
import { animate } from "motion/mini";

export const motion = {
  select: 150,
  reveal: 220,
  return: 260,
  wall: 320,
  exit: 220,
  easeOut: [0.2, 0.8, 0.22, 1] as [number, number, number, number],
  easeIn: [0.4, 0, 0.8, 0.38] as [number, number, number, number],
};

export function reduced(): boolean {
  return (typeof document !== "undefined" && document.body?.dataset?.userMotion === "off") ||
    (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
}

export function reveal(el: HTMLElement | null, action: "select" | "reveal" = "reveal"): void {
  if (!el || reduced() || typeof el.animate !== "function") return;
  const from = action === "select" ? "translateY(2px)" : "translateY(6px)";
  animate(el, { opacity: [0.45, 1], transform: [from, "translateY(0px)"] }, {
    duration: motion[action] / (document.body?.dataset.userMotion === "quiet" ? 1600 : 1000),
    ease: motion.easeOut,
  });
}

export function transitionFor(kind: "wall" | "return" | "exit"): string {
  if (reduced()) return "none";
  const curve = kind === "wall" ? [0.25, 1.15, 0.35, 1] : kind === "exit" ? motion.easeIn : motion.easeOut;
  return `transform ${motion[kind]}ms cubic-bezier(${curve.join(",")})`;
}
