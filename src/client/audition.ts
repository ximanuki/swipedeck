import { HOLD_MS } from "../shared/answer";
import type { Fx } from "./fx";
import { t } from "./i18n";

/** This preview never references the queue, card or submit handler. */
export function bindHoldPreview(pad: HTMLButtonElement, fx: Fx, ready: () => boolean) {
  let frame = 0;
  let started = 0;
  let pointer: number | "key" | null = null;
  function reset() {
    if (pointer !== null) fx.holdStop();
    pointer = null;
    cancelAnimationFrame(frame);
    pad.style.removeProperty("--progress");
    pad.removeAttribute("data-state");
    pad.querySelector("span")!.textContent = t("studio.press");
  }
  function press(id: number | "key") {
    if (pointer !== null || !ready()) return;
    pointer = id;
    started = performance.now();
    pad.dataset.state = "held";
    fx.holdStart(HOLD_MS);
    const tick = () => {
      if (pointer === null || !pad.isConnected) return;
      const progress = Math.min(1, (performance.now() - started) / HOLD_MS);
      pad.style.setProperty("--progress", String(progress));
      if (progress < 1) { frame = requestAnimationFrame(tick); return; }
      fx.holdStop();
      fx.tone("slam");
      pad.dataset.state = "confirmed";
      pad.querySelector("span")!.textContent = t("studio.slam");
    };
    frame = requestAnimationFrame(tick);
  }
  pad.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    press(e.pointerId);
  });
  pad.addEventListener("pointermove", (e) => {
    if (pointer !== e.pointerId || pad.dataset.state === "confirmed") return;
    const r = pad.getBoundingClientRect();
    if (e.clientX < r.left - 10 || e.clientX > r.right + 10 || e.clientY < r.top - 10 || e.clientY > r.bottom + 10) reset();
  });
  for (const event of ["pointerup","pointercancel","lostpointercapture"] as const) {
    pad.addEventListener(event, (e) => { if (pointer === e.pointerId) reset(); });
  }
  pad.addEventListener("keydown", (e) => {
    if (e.code !== "Space" && e.key !== "Enter") return;
    e.preventDefault();
    if (!e.repeat) press("key");
  });
  pad.addEventListener("keyup", (e) => {
    if (pointer === "key" && (e.code === "Space" || e.key === "Enter")) { e.preventDefault(); reset(); }
  });
  pad.addEventListener("blur", reset);
  window.addEventListener("blur", reset);
  document.addEventListener("visibilitychange", () => { if (document.hidden) reset(); });
  return reset;
}
