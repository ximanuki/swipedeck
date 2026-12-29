import { latestReaction, type ChatMessage } from "../shared/agent-chat";
import { t } from "./i18n";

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
  }
  if (focused) {
    const match = button?.dataset.emoji === focused ? button : row.querySelector<HTMLButtonElement>(".thread-actions-trigger");
    match?.focus({ preventScroll: true });
  }
}

/** One deadline per dialog. Detach the action before calling out, even on close or replacement. */
export function createReactionBar(input: HTMLElement, changed: () => void, canceled: () => void) {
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
