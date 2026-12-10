// Target Identity Pill + stale-target notice for the Comment drawer and the 分からん sheet.
// The pill always shows the snapshotted destination (avatar · Bot · #n · title) — never "the current
// card" — and the notice explains, calmly, why sending is held when that card left the queue.

import { avatarImg } from "./avatars";
import { copyText } from "./clipboard";
import { t } from "./i18n";
import type { TargetSnapshot, TargetStatus } from "./target";

function span(cls: string, text?: string): HTMLSpanElement {
  const s = document.createElement("span");
  s.className = cls;
  if (text !== undefined) s.textContent = text;
  return s;
}

/** Renders the pill into `el` (textContent only; no HTML from card data). */
export function renderTargetPill(el: HTMLElement, snap: TargetSnapshot | null, status: TargetStatus = "live"): void {
  el.replaceChildren();
  el.classList.add("target-pill");
  if (!snap) {
    el.removeAttribute("data-step");
    el.dataset.state = "none";
    el.removeAttribute("data-card-id");
    el.textContent = t("drawer.noTarget");
    el.setAttribute("aria-label", t("drawer.noTarget"));
    return;
  }
  el.dataset.state = status;
  el.dataset.cardId = snap.cardId;
  el.setAttribute("aria-label", t("target.aria", { bot: snap.bot, n: snap.itemNumber, title: snap.title }));
  const av = avatarImg(snap.bot, "bot-av-pill");
  const body = document.createElement("span");
  body.className = "tp-body";
  const line = document.createElement("span");
  line.className = "tp-line";
  const kicker = document.createElement("span");
  kicker.className = "tp-kicker";
  kicker.textContent = t("target.kicker");
  const bot = document.createElement("b");
  bot.className = "tp-bot";
  bot.setAttribute("data-testid", "target-pill-bot");
  bot.textContent = snap.bot;
  const sep = document.createElement("span");
  sep.className = "tp-sep";
  sep.setAttribute("aria-hidden", "true");
  sep.textContent = "·";
  const num = document.createElement("span");
  num.className = "tp-num";
  num.setAttribute("data-testid", "target-pill-number");
  num.textContent = `#${snap.itemNumber}`;
  line.append(kicker, bot, sep, num);
  const title = document.createElement("span");
  title.className = "tp-title";
  title.setAttribute("data-testid", "target-pill-title");
  title.textContent = snap.title;
  body.append(line, title);
  if (snap.question && snap.question.total > 1) {
    // Multi-question card: which question this comment is about (frozen with the snapshot).
    const q = snap.question;
    const stepRow = span("tp-qrow");
    const badge = span("tp-step", t("target.step", { step: q.index + 1, n: q.total }));
    badge.setAttribute("data-testid", "target-pill-step");
    stepRow.appendChild(badge);
    if (q.prompt) {
      const prompt = span("tp-prompt", q.prompt.replace(/\s+/g, " ").trim());
      prompt.setAttribute("data-testid", "target-pill-prompt");
      stepRow.appendChild(prompt);
    }
    body.appendChild(stepRow);
    el.dataset.step = String(q.index + 1);
    el.setAttribute("aria-label", `${t("target.aria", { bot: snap.bot, n: snap.itemNumber, title: snap.title })} · ${t("target.stepAria", { step: q.index + 1, n: q.total, prompt: q.prompt })}`);
  } else {
    el.removeAttribute("data-step");
  }
  const lock = document.createElement("span");
  lock.className = "tp-lock";
  lock.textContent = t("target.locked");
  el.append(av, body, lock);
}

/**
 * Shows (status "gone" / "changed") or hides (status "live") the inline stale notice in `host`.
 * `draft()` returns the text the copy button puts on the clipboard; the draft itself is never touched.
 */
export function renderStaleNotice(host: HTMLElement | null | undefined, status: TargetStatus, draft: () => string, testid: string): void {
  if (!host) return;
  if (status === "live") {
    host.hidden = true;
    host.replaceChildren();
    return;
  }
  host.hidden = false;
  host.className = "target-stale";
  host.setAttribute("role", "status");
  host.setAttribute("data-testid", testid);
  host.dataset.state = status;
  host.replaceChildren();
  const head = document.createElement("b");
  head.className = "ts-head";
  const dot = document.createElement("span");
  dot.className = "signal-dot-inline";
  dot.setAttribute("aria-hidden", "true");
  head.append(dot, document.createTextNode(t("target.stale.title")));
  const msg = document.createElement("span");
  msg.className = "ts-msg";
  msg.textContent = t(status === "gone" ? "target.stale.gone" : "target.stale.changed");
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "btn paper sm ts-copy";
  copy.setAttribute("data-testid", `${testid}-copy`);
  copy.textContent = t("target.stale.copy");
  copy.addEventListener("click", () => {
    void copyText(draft()).then((ok) => {
      copy.textContent = t(ok ? "target.stale.copied" : "target.stale.copyFailed");
    });
  });
  host.append(head, msg, copy);
}
