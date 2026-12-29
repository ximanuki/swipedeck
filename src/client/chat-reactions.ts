import type { ChatMessage } from "../shared/agent-chat";
import { t } from "./i18n";

/**
 * Recorded reactions always show. `remove` is null where the chat cannot be written to: the owner's
 * own chip is then a plain badge like the others, never a dead button.
 */
export function paintReactions(row: HTMLElement, attached: ChatMessage["reactions"], pending: string | undefined,
  remove: ((emoji: string) => void) | null) {
  const old = row.querySelector(".thread-reactions");
  if (!old && !attached?.length && !pending) return;
  const focused = old?.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.emoji;
  const list = document.createElement("div");
  list.className = "thread-reactions";
  const emojis = new Set(attached?.map(r => r.emoji));
  if (pending) emojis.add(pending);
  for (const emoji of emojis) {
    const mine = attached?.some(r => r.emoji === emoji && r.by === "owner");
    const agent = attached?.some(r => r.emoji === emoji && r.by === "agent");
    const waiting = emoji === pending;
    const removable = remove && mine && !waiting;
    const chip = document.createElement(removable ? "button" : "span");
    chip.className = "thread-reaction";
    chip.dataset.emoji = emoji;
    chip.toggleAttribute("data-owner", mine || waiting);
    chip.toggleAttribute("data-pending", waiting);
    const badge = document.createElement("span");
    badge.className = "thread-reaction-badge";
    badge.textContent = emoji;
    if (agent && (mine || waiting)) badge.append(" 2");
    if (waiting) badge.append(" …");
    chip.append(badge);
    const who = t(agent ? (mine || waiting ? "chat.react.both" : "chat.react.agent") : "chat.react.owner");
    if (removable) {
      (chip as HTMLButtonElement).type = "button";
      chip.addEventListener("click", () => remove(emoji));
    } else chip.setAttribute("role", "img");
    chip.setAttribute("aria-label", t(waiting ? "chat.react.pending" : removable ? "chat.react.remove" : "chat.react.badge", { who, emoji }));
    list.append(chip);
  }
  old?.remove();
  if (list.childElementCount) {
    const bubble = row.querySelector(".thread-copy");
    if (bubble) bubble.after(list);
    else row.querySelector(".thread-meta")?.before(list);
  }
  if (focused) {
    const match = Array.from(list.querySelectorAll("button")).find(b => b.dataset.emoji === focused);
    (match ?? row.querySelector<HTMLButtonElement>(".thread-actions-trigger"))?.focus({ preventScroll: true });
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
