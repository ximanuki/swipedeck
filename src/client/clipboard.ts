// Clipboard utility + Smoked-Slate askId copy pill and floating copy toast (visible above sheets).
// Strictly textContent / SVG DOM nodes — never innerHTML.

import { modalDialogHost } from "./banner";
import { t } from "./i18n";

const INBOX_ASK_ID_RE = /^inbox:([0-9a-f]{24})$/;
const copyBtnTimers = new WeakMap<HTMLButtonElement, number>();
let copyToastTimer = 0;
let copyToastFollower: MutationObserver | undefined;

/** Extracts the 24-char hex askId from an inbox cardId (`inbox:<24-hex>`). Returns null for Orca / sandbox cards. */
export function extractInboxAskId(cardId: string | undefined | null): string | null {
  if (typeof cardId !== "string") return null;
  const m = INBOX_ASK_ID_RE.exec(cardId);
  return m ? m[1]! : null;
}

/** Formats an askId for compact display while keeping the full 24-char id in attributes / clipboard. */
export function formatShortAskId(askId: string, style: "compact" | "detail" = "compact"): string {
  if (style === "detail" && askId.length > 14) return `ID: ${askId.slice(0, 8)}…${askId.slice(-4)}`;
  return `ID: ${askId.slice(0, 8)}…`;
}

/** Copies plain text via navigator.clipboard.writeText with a safe hidden-textarea fallback. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall back to execCommand for Android WebView / restricted clipboard contexts */
  }
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    return typeof document.execCommand === "function" ? document.execCommand("copy") : false;
  } catch {
    return false;
  } finally {
    ta?.remove();
  }
}

/**
 * Keeps the visible toast above whatever is open: a modal dialog covers and silences everything outside
 * itself, and a native-fullscreen viewer covers everything that is not in the top layer.
 */
function placeCopyToast(toast: HTMLElement): void {
  if (typeof document === "undefined") return;
  const dialog = toast.hidden ? null : modalDialogHost();
  const parent = dialog ?? document.body;
  if (toast.parentElement !== parent) parent.appendChild(toast);
  if (!toast.hidden && (dialog || document.fullscreenElement) && typeof toast.showPopover === "function") {
    toast.popover = "manual";
    if (!toast.matches(":popover-open")) toast.showPopover();
  } else if (toast.hasAttribute("popover")) {
    toast.removeAttribute("popover");
  }
}

const NAME_TAIL = 4;

function part(className: string, text: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  return el;
}

/**
 * A file name (between `before` and `after`) that is cut in its middle when it is too long (CSS): its end, with the
 * extension, always stays. The text itself is whole, for screen readers.
 */
export function fileNameNodes(name: string, before = "", after = ""): HTMLElement[] {
  const dot = name.search(/\.\w{1,12}$/);
  const stem = Array.from(dot > 0 ? name.slice(0, dot) : name);
  let head = Math.max(0, stem.length - NAME_TAIL);
  // A letter keeps its marks (a name from a Mac has them apart).
  while (head > 0 && /^\p{M}/u.test(stem[head] ?? "")) head--;
  const cut = stem.slice(0, head).join("").length;
  return [part("ct-keep", before), part("ct-cut", name.slice(0, cut)), part("ct-keep", name.slice(cut) + after)];
}

/** Puts in a message with a file name: the name, with its bracket, is one piece that may go to a second line. */
function showNamedMessage(toast: HTMLElement, message: string, name: string): void {
  const at = message.lastIndexOf(name);
  const open = message.slice(0, at).search(/[（(]?$/);
  const [before, cut, end] = fileNameNodes(name, message.slice(open, at), message.slice(at + name.length)) as [HTMLElement, HTMLElement, HTMLElement];
  const piece = part("ct-name", "");
  piece.append(before, cut, end);
  toast.replaceChildren(part("ct-keep", message.slice(0, open)), piece);
  // It stays on the first line while the name cut down to three letters, "…" and its end fits there.
  const head = cut.textContent!;
  cut.textContent = `${Array.from(head).slice(0, 3).join("")}…`;
  piece.style.flexBasis = `${piece.offsetWidth + 1}px`;
  cut.textContent = head;
}

function warningIconSvg(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "ct-mark");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", "M12 3.5 22 20.5H2ZM12 10v4.6M12 17.6v.1");
  svg.append(path);
  return svg;
}

export interface CopyToastOptions {
  /** A failure or a warning: the product's failure colour and a mark, announced at once. */
  tone?: "error";
  /** A file name inside the message: on a line of its own when it needs one, cut in its middle when that is too short. */
  name?: string;
  /** At the top of the screen, where the fullscreen viewer shows it too: clear of the buttons below. */
  top?: boolean;
}

/** Shows a brief floating Smoked-Slate toast above any open sheet or dialog. */
export function showCopyToast(message: string, durationMs = 2200, opts: CopyToastOptions = {}): void {
  if (typeof document === "undefined") return;
  let toast = document.getElementById("copyToast");
  if (!toast && document.body) {
    toast = document.createElement("div");
    toast.id = "copyToast";
    toast.className = "copy-toast";
    toast.setAttribute("data-testid", "copy-toast");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);
  }
  if (!toast) return;
  if (copyToastTimer) {
    clearTimeout(copyToastTimer);
    copyToastTimer = 0;
  }
  const failed = opts.tone === "error";
  toast.setAttribute("role", failed ? "alert" : "status");
  toast.setAttribute("aria-live", failed ? "assertive" : "polite");
  toast.toggleAttribute("data-top", opts.top === true);
  toast.toggleAttribute("data-row", failed || !!opts.name);
  if (failed) toast.setAttribute("data-tone", "error");
  else toast.removeAttribute("data-tone");
  toast.hidden = false;
  placeCopyToast(toast);
  if (failed) toast.replaceChildren(warningIconSvg(), document.createTextNode(message));
  else if (opts.name && message.includes(opts.name)) showNamedMessage(toast, message, opts.name);
  else toast.textContent = message;
  // A dialog can open or close while the toast is up: follow it.
  if (!copyToastFollower && typeof MutationObserver === "function") {
    copyToastFollower = new MutationObserver(() => placeCopyToast(toast));
    copyToastFollower.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
  }
  copyToastTimer = setTimeout(() => {
    copyToastTimer = 0;
    toast.hidden = true;
    copyToastFollower?.disconnect();
    copyToastFollower = undefined;
    placeCopyToast(toast);
  }, durationMs) as unknown as number;
}

function copyIconSvg(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "askid-copy-ico");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const rect = document.createElementNS(NS, "rect");
  rect.setAttribute("x", "9");
  rect.setAttribute("y", "9");
  rect.setAttribute("width", "13");
  rect.setAttribute("height", "13");
  rect.setAttribute("rx", "2");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1");
  svg.append(rect, path);
  return svg;
}

/** Builds a Smoked-Slate monospace pill button that copies the full 24-char askId and shows an i18n toast. */
export function createAskIdCopyButton(
  askId: string,
  opts: { testid: string; style?: "compact" | "detail" },
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "askid-copy-btn";
  btn.dataset.askId = askId;
  btn.dataset.copied = "false";
  btn.setAttribute("data-testid", opts.testid);
  btn.setAttribute("aria-label", t("askId.copyAria", { id: askId }));
  btn.title = t("askId.copyTitle", { id: askId });

  const label = document.createElement("span");
  label.className = "askid-copy-text";
  label.textContent = formatShortAskId(askId, opts.style ?? "compact");

  btn.append(copyIconSvg(), label);
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    void copyText(askId).then((ok) => {
      if (!ok) {
        showCopyToast(t("askId.copyFailed"));
        return;
      }
      const prev = copyBtnTimers.get(btn);
      if (prev !== undefined) clearTimeout(prev);
      btn.dataset.copied = "true";
      showCopyToast(t("askId.copied"));
      const timer = setTimeout(() => {
        btn.dataset.copied = "false";
        copyBtnTimers.delete(btn);
      }, 1800) as unknown as number;
      copyBtnTimers.set(btn, timer);
    });
  });
  return btn;
}
