import { latestReaction, type ChatMessage } from "../shared/agent-chat";
import { t } from "./i18n";

export function inkCenterOffsetX(alphaOrRgba: Uint8ClampedArray, width: number, height: number): number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return 0;
  const pixels = width * height;
  if (alphaOrRgba.length !== pixels && alphaOrRgba.length !== pixels * 4) return 0;
  const stride = alphaOrRgba.length / pixels;
  let minX = width, maxX = -1;
  for (let i = 0; i < pixels; i++) {
    if (alphaOrRgba[(i + 1) * stride - 1]! <= 8) continue;
    const x = i % width;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }
  if (maxX < 0) return 0;
  const offset = width / 2 - (minX + maxX + 1) / 2;
  if (Math.abs(offset) < 0.5) return 0;
  return Math.max(-3, Math.min(3, Math.round(offset * 2) / 2)) || 0;
}

const emojiOffsets = new Map<string, number>();
let emojiScale = 1;

function calibrateReactionEmojiOffset(badge: HTMLElement): number {
  let dx = 0;
  try {
    const font = getComputedStyle(badge).font;
    const scale = window.devicePixelRatio || 1;
    if (scale !== emojiScale) {
      emojiOffsets.clear();
      emojiScale = scale;
    }
    const cached = emojiOffsets.get(font);
    if (cached !== undefined) dx = cached;
    else {
      // Bitmap emoji can select different glyphs at 1x and 2x. Rasterize at
      // display resolution, then measure in CSS pixels before clamping.
      const canvas = document.createElement("canvas");
      const size = Math.round(40 * scale);
      canvas.width = canvas.height = Math.max(40, size);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        ctx.clearRect(0, 0, size, size);
        ctx.scale(size / 40, size / 40);
        ctx.font = font;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#000";
        ctx.fillText("👍", 20, 20);
        if (size !== 40) {
          ctx.resetTransform();
          ctx.globalCompositeOperation = "copy";
          ctx.drawImage(canvas, 0, 0, size, size, 0, 0, 40, 40);
        }
        dx = inkCenterOffsetX(ctx.getImageData(0, 0, 40, 40).data, 40, 40);
        emojiOffsets.set(font, dx);
      }
    }
  } catch { /* Canvas readback may be disabled. Keep normal centering and retry on the next render. */ }
  const { style } = badge.closest<HTMLElement>("#agentDialog") ?? badge;
  const value = `${dx}px`;
  if (style.getPropertyValue("--reaction-emoji-x") !== value) style.setProperty("--reaction-emoji-x", value);
  return dx;
}

// patchFeed builds rows off-document. Read a single mounted badge after the batch.
let calibrationQueued = false;
function scheduleReactionCalibration() {
  if (calibrationQueued) return;
  calibrationQueued = true;
  queueMicrotask(() => {
    calibrationQueued = false;
    const badge = document.querySelector<HTMLElement>("#agentDialog .thread-reaction-badge");
    if (badge) calibrateReactionEmojiOffset(badge);
  });
}

// A pending choice masks the committed badge without mutating it. Undo just removes the mask.
export function visibleReaction(attached: ChatMessage["reactions"], pending?: string) {
  return pending ? { emoji: pending, by: "owner" as const } : latestReaction(attached);
}

export function paintReactions(row: HTMLElement, attached: ChatMessage["reactions"], pending: string | undefined,
  remove: ((emoji: string) => void) | null) {
  const old = row.querySelector(".thread-reactions");
  const current = visibleReaction(attached, pending);
  if (!old && !current) return;
  const focused = old?.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.emoji;
  old?.remove();
  let button: HTMLButtonElement | undefined;
  if (current) {
    const { emoji, by } = current;
    const list = document.createElement("div");
    list.className = "thread-reactions";
    if (remove && by === "owner" && !pending) {
      button = document.createElement("button");
      button.type = "button";
      button.addEventListener("click", () => remove(emoji));
    }
    const chip = button ?? document.createElement("span");
    if (!button) chip.setAttribute("role", "img");
    chip.className = "thread-reaction";
    chip.dataset.emoji = emoji;
    chip.toggleAttribute("data-owner", by === "owner");
    chip.toggleAttribute("data-pending", !!pending);
    const badge = document.createElement("span");
    badge.className = "thread-reaction-badge";
    badge.textContent = emoji;
    chip.append(badge);
    const who = t(by === "agent" ? "chat.react.agent" : "chat.react.owner");
    chip.setAttribute("aria-label", t(pending ? "chat.react.pending" : button ? "chat.react.remove" : "chat.react.badge", { who, emoji }));
    list.append(chip);
    const bubble = row.querySelector(".thread-copy");
    if (bubble) bubble.after(list);
    else row.querySelector(".thread-meta")?.before(list);
    scheduleReactionCalibration();
  }
  if (focused) {
    const match = button?.dataset.emoji === focused ? button : row.querySelector<HTMLButtonElement>(".thread-actions-trigger");
    match?.focus({ preventScroll: true });
  }
}

/** One deadline per dialog. Detach the action before calling out, even on close or replacement. */
export function createReactionBar(input: HTMLElement, changed: () => void, canceled: () => void) {
  new MutationObserver(scheduleReactionCalibration).observe(document.documentElement, {
    attributeFilter: ["data-design", "data-mode", "data-surface"],
  });
  window.addEventListener("resize", () => {
    if (window.devicePixelRatio !== emojiScale) scheduleReactionCalibration();
  });
  const bar = document.createElement("div");
  bar.className = "chat-reaction-undo";
  bar.hidden = true;
  const countdown = document.createElement("span");
  countdown.setAttribute("role", "status");
  const undo = document.createElement("button");
  const send = document.createElement("button");
  undo.type = send.type = "button";
  undo.dataset.action = "undo";
  send.dataset.action = "send";
  bar.append(countdown, undo, send);
  input.before(bar);
  let active: { id: string; emoji: string; end: number; dispatch: () => void } | undefined;
  let timer = 0;
  function finish(commit: boolean) {
    if (!active) return;
    clearTimeout(timer);
    const selected = active;
    active = undefined;
    bar.hidden = true;
    if (commit) selected.dispatch();
    else canceled();
    changed();
  }
  function tick() {
    if (!active) return;
    const left = active.end - Date.now();
    if (left <= 0) return finish(true);
    const n = Math.ceil(left / 1000);
    countdown.textContent = active.emoji + " " + t("chat.react.countdown", { n });
    undo.textContent = t("chat.react.undo");
    send.textContent = t("chat.react.send");
    timer = window.setTimeout(tick, left - (n - 1) * 1000);
  }
  undo.onclick = () => finish(false);
  send.onclick = () => finish(true);
  return {
    flush: () => finish(true),
    cancel: () => finish(false),
    current: () => active,
    start(id: string, emoji: string, dispatch: () => void) {
      finish(true);
      active = { id, emoji, end: Date.now() + 3000, dispatch };
      tick();
      bar.hidden = false;
      changed();
      undo.focus({ preventScroll: true });
    },
  };
}
