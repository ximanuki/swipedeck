import { showDialog } from "./overlay-stack";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import type { Card } from "../shared/types";
import { avatarImg, resolveAgentDisplayName } from "./avatars";
import { $ } from "./dom";
import { t } from "./i18n";
import { icon, sourceIcon } from "./icons";
import { preview, searchQueue, type Scope } from "./queue-search";
import { cancelRailPress } from "./rail-pins";
import type { DeckState } from "./state";
import type { Pending } from "./toast";
import type { UndoQueue } from "./undo";

interface Navigation {
  state: DeckState;
  pending: UndoQueue<Pending>;
  blocked: () => boolean;
  pick: (card: Card, restore: boolean) => boolean;
  undo: (id: number) => void;
  history: () => void;
}

function label(cls: string, text: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = cls;
  el.textContent = text;
  return el;
}

// On a narrow screen move the same list into a native modal. Never clone the
// form, its ids, or the data. Search only affects discovery, not the deck.
export function initNavigator(d: Navigation) {
  const desktop = matchMedia("(min-width: 900px)");
  const modal = $("queueDialog") as HTMLDialogElement;
  const outbox = $("pendingDialog") as HTMLDialogElement;
  const panel = $("navigator");
  const input = $("queueSearch") as HTMLInputElement;
  const rows = $("queueItems");
  const tabs = panel.querySelectorAll<HTMLButtonElement>("[data-scope]");
  let scope: Scope = "all";
  let timeHandle: number | undefined;
  const designMenu = $("designMenu") as HTMLDialogElement;
  const editor = $("themeEditor") as HTMLDialogElement;
  const guide = $("guideDialog") as HTMLDialogElement;
  const contact = $("agentDialog") as HTMLDialogElement;
  const recovery = $("recoveryDialog") as HTMLDialogElement;
  const isOpen = () => modal.open || outbox.open || recovery.open || designMenu.open || editor.open || guide.open || contact.open;
  const close = () => {
    if (contact.open) { contact.close(); return; }
    if (guide.open) { guide.close(); return; }
    if (modal.open) modal.close();
    if (outbox.open) outbox.close();
    if (recovery.open) recovery.close();
    if (designMenu.open) designMenu.close();
    if (editor.open) editor.close();
  };
  const draw = (follow = false) => {
    const { state } = d;
    const total = state.unsnoozed().length;
    $("openQueue").setAttribute("aria-label", t("nav.open", { n: total }));
    $("navCount").textContent = String(total);
    $("navCount").setAttribute("aria-label", t("nav.open", { n: total }));
    for (const tab of tabs) tab.setAttribute("aria-pressed", String(tab.dataset.scope === scope));
    if (!desktop.matches && !modal.open) return;
    const current = state.current()?.id;
    const result = searchQueue(state.cards, state.snoozedIds, scope, input.value);
    const hits = input.value.trim() ? t("guide.searchHits", { n: result.length }) : "";
    if ($("queueHits").textContent !== hits) $("queueHits").textContent = hits;
    const oldFocus = rows.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : null;
    const frag = document.createDocumentFragment();
    let focused: HTMLButtonElement | undefined, selected: HTMLButtonElement | undefined;
    for (const card of result) {
      const b = document.createElement("button");
      b.className = "nav-row";
      b.type = "button";
      b.dataset.id = card.id;
      b.dataset.testid = "queue-row";
      if (card.id === current) {
        b.setAttribute("aria-current", "true");
        selected = b;
      }
      if (oldFocus === card.id) focused = b;
      const head = label("nav-meta", "");
      head.append(label("nav-agent", preview(card)));
      if (card.risk.irreversible) head.append(icon("lock"));
      const info = label("nav-info", "");
      const meta = label("nav-preview", "");
      meta.append(label("nav-name", resolveAgentDisplayName(card.botName)), label("nav-number", "#" + card.itemNumber));
      info.append(head, meta);
      b.title = preview(card);
      const face = avatarImg(card.botName, "nav-av");
      if (card.source === "sandbox" && face.dataset.kind === "fallback") {
        const initials = label("nav-initial", "");
        initials.appendChild(sourceIcon(card.botName));
        initials.setAttribute("aria-hidden", "true");
        b.append(initials);
      } else b.append(face);
      b.append(info);
      if (scope === "later") b.append(label("nav-wake", t("nav.restore")));
      // The button retains an immutable ask identity even during a queue merge.
      const restore = scope === "later";
      b.addEventListener("click", () => {
        if (!d.pick(card, restore)) return;
        if (restore) scope = "all";
        if (modal.open) modal.close();
        if (restore) draw(true);
        $("card").focus({ preventScroll: true });
      });
      frag.append(b);
    }
    if (!result.length) {
      const message = label("nav-empty", input.value.trim() ? t("nav.none") : scope === "later" ? t("nav.noneLater") : scope === "review" ? t("nav.noneReview") : t("nav.noneAll"));
      message.setAttribute("role", "status");
      frag.append(message);
    }
    rows.replaceChildren(frag);
    if (oldFocus && !outbox.open) (focused ?? input).focus({ preventScroll: true });
    if (follow && selected && !oldFocus) selected.scrollIntoView({ block: "nearest" });
  };
  const mount = () => {
    cancelRailPress($("ledbar"));
    if (desktop.matches && modal.open) modal.close();
    (desktop.matches ? $("queueRail") : modal).append(panel);
    $("app").insertBefore($("ledbar"), $("arena"));
    draw(true);
  };
  desktop.addEventListener("change", mount);
  mount();
  // The same filter controls stay one tap away on phones. Move, never clone,
  // the rail while the full queue dialog owns keyboard focus.
  modal.addEventListener("close", () => {
    cancelRailPress($("ledbar"));
    if (modal.open || desktop.matches) return;
    $("app").insertBefore($("ledbar"), $("arena"));
    window.dispatchEvent(new Event("resize"));
  });
  function open(search: boolean) {
    if (d.blocked() || isOpen()) return;
    if (!desktop.matches) {
      cancelRailPress($("ledbar"));
      $("navAgents").append($("ledbar"));
      showDialog(modal);
      markBackdropOpened(modal);
    }
    draw(true);
    if (search) { input.focus(); input.select(); }
  }
  $("openQueue").addEventListener("click", () => open(false));
  $("navRefresh").addEventListener("click", () => { close(); $("refreshQueue").click(); });
  $("queueClose").addEventListener("click", close);
  $("pendingClose").addEventListener("click", close);
  for (const dlg of [modal, outbox]) {
    bindBackdropDismiss(dlg, () => dlg.close());
  }
  for (const id of ["desktopHistory", "mobileHistory"]) {
    $(id).addEventListener("click", () => { close(); d.history(); });
  }
  input.addEventListener("input", () => { rows.scrollTop = 0; draw(); });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) rows.querySelector("button")?.click();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      focusRow(e.key === "ArrowDown" ? 0 : -1);
    }
    if (e.key === "Escape" && !input.value && desktop.matches) {
      e.preventDefault();
      ($("card").hidden ? $("showDesign") : $("card")).focus({ preventScroll: true });
    }
    if (e.key === "Escape" && input.value) {
      e.preventDefault();
      input.value = "";
      draw(true);
    }
  });
  // Focus real buttons rather than cloning the deck into a second listbox.
  // While browsing, the active ask, reader and any typed note stay untouched.
  function focusRow(index: number) {
    const row = Array.from(rows.querySelectorAll("button")).at(index);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  }
  rows.addEventListener("keydown", (e) => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const row = (e.target as Element).closest("button");
    if (!row) return;
    const options = Array.from(rows.querySelectorAll("button"));
    const index = options.indexOf(row);
    if (index < 0) return;
    if (e.key === "Escape" || (e.key === "ArrowUp" && !index)) input.focus({ preventScroll: true });
    else if (e.key === "ArrowUp") focusRow(index - 1);
    else if (e.key === "ArrowDown") focusRow(Math.min(options.length - 1, index + 1));
    else if (e.key === "Home") focusRow(0);
    else if (e.key === "End") focusRow(-1);
    else if (!(e.key === "Enter" && e.repeat)) return;
    e.preventDefault();
  });
  for (const tab of tabs) tab.addEventListener("click", () => {
    scope = tab.dataset.scope as Scope;
    rows.scrollTop = 0;
    draw(true);
  });
  document.addEventListener("keydown", (e) => {
    const command = desktop.matches && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
    const slash = !e.metaKey && !e.ctrlKey && e.key === "/";
    if (e.defaultPrevented || e.isComposing || (!command && !slash) || e.altKey || e.repeat) return;
    if ((e.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable], dialog") || d.blocked()) return;
    e.preventDefault();
    open(true);
  });
  // Entries disappear independently. Do not repurpose a button under a finger
  // when its timer ends, and never flush a neighbour on a stale undo.
  function drawPending() {
    const all = d.pending.all().filter((p) => p.state === "pending");
    const trigger = $("pendingMore");
    trigger.hidden = all.length < 2;
    trigger.textContent = all.length > 1 ? "+" + (all.length - 1) : "";
    trigger.setAttribute("aria-label", t("nav.showPending", { n: all.length }));
    if (!outbox.open) return;
    const container = $("pendingItems");
    for (const node of container.querySelectorAll<HTMLElement>("[data-pending]")) {
      if (!all.some((p) => p.id === Number(node.dataset.pending))) node.remove();
    }
    if (all.length === 0) { outbox.close(); return; }
    for (const p of all) {
      let row = container.querySelector<HTMLElement>(`[data-pending="${p.id}"]`);
      if (!row) {
        row = document.createElement("div");
        row.className = "nav-row pending-row";
        row.dataset.pending = String(p.id);
        row.dataset.source = p.payload.entry.card.source;
        const info = label("nav-info", "");
        const who = p.payload.body.botName + " #" + p.payload.body.itemNumber;
        const title = p.payload.label.split(" → ").slice(0,-1).join(" → ") || p.payload.label;
        const head = label("pending-meta", "");
        head.append(label("nav-name", who), label("nav-time", ""));
        info.append(head, label("nav-agent", title));
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = t("toast.undo");
        btn.setAttribute("aria-label", t("nav.undo", { label: p.payload.label }));
        btn.addEventListener("click", () => d.undo(p.id));
        row.append(avatarImg(p.payload.body.botName, "nav-av"), info, btn);
        container.append(row);
      }
      const seconds = row.querySelector(".nav-time")!;
      const left = t("toast.seconds", { n: Math.max(0, Math.ceil((p.deadline - Date.now()) / 1000)) });
      if (seconds.textContent !== left) seconds.textContent = left;
    }
  }
  function openPending() {
    if (isOpen() || d.blocked() || !d.pending.pendingCount()) return;
    showDialog(outbox);
    markBackdropOpened(outbox);
    timeHandle = window.setInterval(drawPending, 250);
    drawPending();
  }
  $("pendingMore").addEventListener("click", openPending);
  $("undoLabel").addEventListener("click", openPending);
  outbox.addEventListener("close", () => {
    window.clearInterval(timeHandle);
    $("pendingItems").replaceChildren();
  });
  return { mount, draw, drawPending, isOpen, close };
}
