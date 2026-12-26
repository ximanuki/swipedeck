/** Keep focus inside the active legacy sheet. Native dialogs already
 * manage focus and inertness. Restore focus without scrolling the card. */
export function bindModalFocus(): void {
  const roots = Array.from(document.querySelectorAll<HTMLElement>("body > .sheet-backdrop, body > #fs"));
  const focusable = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]';
  const open: HTMLElement[] = [];
  const restore = new Map<HTMLElement, HTMLElement>();
  const first = (node: HTMLElement) => Array.from(node.querySelectorAll<HTMLElement>(focusable))
    .filter((el) => el.tabIndex >= 0 && !el.closest("[inert]") && el.getClientRects().length);
  const observer = new MutationObserver((changes) => {
    let previous: HTMLElement | undefined;
    for (const c of changes) {
      const node = c.target as HTMLElement;
      const idx = open.indexOf(node);
      if (idx === -1 && !node.hidden) {
        if (document.activeElement instanceof HTMLElement) restore.set(node, previous ?? document.activeElement);
        open.push(node);
      } else if (idx >= 0 && node.hidden) {
        open.splice(idx, 1);
        previous = restore.get(node);
        restore.delete(node);
      }
    }
    const top = open.at(-1);
    for (const node of roots) node.inert = !!top && node !== top && !node.hidden;
    for (const id of ["app", "undoToast"]) {
      const node = document.getElementById(id);
      if (node) node.inert = !!top;
    }
    if (top && !top.contains(document.activeElement)) {
      if (previous && top.contains(previous)) previous.focus({ preventScroll: true });
      else {
        const dialog = top.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? top;
        dialog.tabIndex = -1;
        dialog.focus({ preventScroll: true });
      }
    } else if (!top && previous && previous !== document.body) {
      const dest = previous.isConnected && previous.getClientRects().length ? previous : document.getElementById("card");
      dest?.focus({ preventScroll: true });
    }
  });
  for (const root of roots) observer.observe(root, { attributes: true, attributeFilter: ["hidden"] });
  document.addEventListener("keydown", (e) => {
    const top = open.at(-1);
    if (!top || e.key !== "Tab" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
    const targets = first(top);
    const firstEl = targets[0], last = targets.at(-1);
    if (!firstEl || !last) return;
    // Wrap only when nothing is left in this direction. The focus may also rest on something Tab itself
    // never stops at (a message or heading focused by script): the next control after it comes next.
    const at = document.activeElement;
    const ahead = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
    if (at && top.contains(at) && targets.some((el) => at.compareDocumentPosition(el) & ahead)) return;
    e.preventDefault();
    (e.shiftKey ? last : firstEl).focus();
  });
}
