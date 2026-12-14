import type { CodexReceipt, SummaryResponse } from "../shared/types";
import { avatarImg } from "./avatars";
import { getLocale, t } from "./i18n";
import { icon } from "./icons";

type Latest = NonNullable<SummaryResponse["latestCodex"]>;
const pad = (n: number) => String(n).padStart(2, "0");
const stamp = (ms: number) => {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join(":");
};
export function phase(r: CodexReceipt) {
  if (r.issue) return r.issue;
  if (r.completedAt) return "complete";
  if (r.resumedAt) return "resumed";
  return r.receivedAt ? "received" : "saved";
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text) node.textContent = text;
  return node;
}

export function receiptView(r: CodexReceipt, hero?: Latest) {
  const stage = phase(r);
  const wrap = el("section", "codex-receipt" + (hero ? " receipt-hero" : ""));
  wrap.setAttribute("data-testid", "codex-receipt");
  wrap.dataset.phase = stage;
  if (r.issue) wrap.dataset.issue = "true";
  if (hero) {
    const agent = el("div", "receipt-agent");
    agent.append(avatarImg("Codex", "receipt-avatar"), el("span", "", "Codex"), el("small", "", "#" + hero.itemNumber));
    if (r.preview) agent.append(el("span", "receipt-preview", t("receipt.preview")));
    wrap.append(agent, el("p", "receipt-subject", hero.title));
  } else if (r.preview) {
    wrap.append(el("span", "receipt-preview", t("receipt.preview")));
  }
  const heading = el(hero ? "h2" : "p", "receipt-heading", t("receipt." + stage));
  if (r.issue) heading.prepend(icon("warn"));
  wrap.append(heading);

  const progress = el("ol", "receipt-steps");
  progress.setAttribute("aria-label", t("receipt.progress"));
  const times = [r.savedAt, r.receivedAt, r.resumedAt];
  for (const [index, key] of ["save", "receive", "resume"].entries()) {
    const at = times[index];
    const active = !at && !r.issue && index > 0 && times[index - 1];
    const step = el("li", "receipt-step");
    step.dataset.state = at ? "done" : active ? "active" : "waiting";
    if (active) step.setAttribute("aria-current", "step");
    const mark = el("span", "receipt-mark");
    mark.setAttribute("aria-hidden", "true");
    if (at) mark.append(icon("check"));
    const label = el("span", "receipt-step-name", t("receipt." + key));
    const clock = el("time", "receipt-time", at ? stamp(at) : "—");
    if (at) clock.dateTime = new Date(at).toISOString();
    else clock.setAttribute("aria-label", t(active ? "receipt.inProgress" : "receipt.unverified"));
    step.append(mark, label, clock);
    progress.append(step);
  }
  wrap.append(progress);
  if (r.response && r.completedAt) {
    wrap.append(el("p", "receipt-response", r.response));
  } else {
    wrap.append(el("p", "receipt-explanation", t(r.preview && stage === "unavailable" ? "receipt.note.simulatedFailure" : "receipt.note." + stage)));
  }
  return wrap;
}

let fingerprint = "";
/** Keep the empty-state controls usable. Do not show a stale receipt during the undo window or an outage. */
export function showLatestReceipt(queue: HTMLElement, info?: Latest, filter?: string | null) {
  const mount = document.getElementById("latestReceipt");
  if (!mount) return;
  const current = info && (queue.dataset.stage === "done" || queue.dataset.stage === "welcome" || (queue.dataset.stage === "filtered" && filter === "Codex")) ? info : undefined;
  if (current) {
    queue.dataset.receipt = "true";
    // Another device may have answered the card. This tab then has no local
    // swipe history, but the server receipt still takes priority over practice.
    const practice = document.getElementById("tryInbox");
    if (practice) practice.hidden = true;
    const refresh = document.getElementById("qzRefresh");
    if (refresh) {
      refresh.hidden = false;
      const label = t("receipt.refresh");
      refresh.textContent = label;
      refresh.setAttribute("aria-label", label);
    }
    const key = JSON.stringify([current, getLocale()]);
    if (key !== fingerprint) {
      fingerprint = key;
      mount.replaceChildren(receiptView(current.receipt, current));
    }
    mount.hidden = false;
  } else {
    delete queue.dataset.receipt;
    if (fingerprint) { mount.replaceChildren(); fingerprint = ""; }
    mount.hidden = true;
  }
}
