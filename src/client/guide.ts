import { showDialog } from "./overlay-stack";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import { playSheet } from "./choreography";
import { $ } from "./dom";
import type { Fx } from "./fx";
import { applyI18n, t } from "./i18n";
import { reduced } from "./motion";

type Side = "left" | "right";

/** A gesture rehearsal with no card, send or undo dependencies. Pointer
 * cancellation, going back or a vertical pan must never make a choice. */
export function bindGuide(fx: Pick<Fx, "lockTick" | "sheetOpen">, blocked: () => boolean) {
  const dialog = $("guideDialog") as HTMLDialogElement;
  const pad = $("practicePad");
  const tile = pad.querySelector<HTMLElement>(".practice-tile")!;
  const choice = $("practiceChoice");
  const sideName = (side: Side) => t(side === "right" ? "guide.coffee" : "guide.teacup");
  let down: { id: number; x: number; y: number; width: number } | undefined;
  let result: Side | undefined;

  function resetDrag() {
    down = undefined;
    tile.style.removeProperty("transform");
    delete pad.dataset.drag;
    delete pad.dataset.preview;
  }
  function show(side?: Side) {
    result = side;
    pad.dataset.result = side ?? "";
    choice.textContent = side ? t("guide.result", { choice: sideName(side) }) : t("guide.neutral");
    for (const button of pad.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.practice === side));
    }
  }
  function choose(side: Side) {
    if (!dialog.open) return;
    show(side);
    fx.lockTick();
    if (!reduced() && !down) {
      const direction = side === "left" ? -1 : 1;
      tile.animate([{ translate: direction * 12 + "px", opacity: .78 }, { translate: "0", opacity: 1 }],
        { duration: 480, easing: "cubic-bezier(.22,.9,.26,1)" });
    }
  }
  pad.addEventListener("pointerdown", (e) => {
    if (down || !e.isPrimary || e.button !== 0 || (e.target as Element).closest("button")) return;
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, width: pad.clientWidth };
    pad.setPointerCapture(e.pointerId);
    pad.dataset.drag = "";
  });
  function intent(e: PointerEvent) {
    if (!down) return;
    const dx = e.clientX - down.x;
    if (Math.abs(dx) < down.width * .13 || Math.abs(e.clientY - down.y) > Math.abs(dx)) return;
    return dx < 0 ? "left" : "right";
  }
  pad.addEventListener("pointermove", (e) => {
    if (!down || down.id !== e.pointerId) return;
    const dx = e.clientX - down.x;
    pad.dataset.preview = intent(e) ?? "";
    const x = down.width * .26 * Math.tanh(dx / (down.width * .25));
    if (!reduced()) tile.style.transform = `translateX(${x}px) rotate(${x / 8}deg)`;
  });
  pad.addEventListener("pointerup", (e) => {
    if (!down || down.id !== e.pointerId) return;
    const side = intent(e);
    if (side) choose(side);
    resetDrag();
  });
  for (const type of ["pointercancel", "lostpointercapture"] as const) {
    pad.addEventListener(type, (e) => { if (down?.id === e.pointerId) resetDrag(); });
  }
  for (const button of pad.querySelectorAll<HTMLButtonElement>("[data-practice]")) {
    button.addEventListener("click", () => choose(button.dataset.practice as Side));
  }
  function open() {
    if (dialog.open) return;
    applyI18n(dialog);
    show();
    showDialog(dialog);
    markBackdropOpened(dialog);
    dialog.querySelector(".guide-body")!.scrollTop = 0;
    playSheet(dialog);
    fx.sheetOpen();
  }
  for (const id of ["settingsGuide", "emptyGuide", "sampleTag", "keyGuide"]) {
    $(id).addEventListener("click", open);
  }
  $("guideClose").addEventListener("click", () => dialog.close());
  bindBackdropDismiss(dialog, () => dialog.close());
  dialog.addEventListener("close", resetDrag);
  document.addEventListener("swipedeck:locale", () => { if (dialog.open) show(result); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "?" || e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    if ((e.target as Element)?.closest?.("input, textarea, [contenteditable], select")) return;
    if (dialog.open) dialog.close();
    else if (!blocked()) open();
    else return;
    e.preventDefault();
  });
  return dialog;
}
