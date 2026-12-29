type Layer = { close: () => void; active: () => boolean };

/** Opening order, independent of document order. A cancelled dismissal stays on the stack. */
export class OverlayStack<T> {
  private layers = new Map<T, Layer>();

  constructor(private changed?: (open: boolean) => void) {}

  open(key: T, close: () => void, active = () => true): void {
    this.layers.delete(key);
    this.layers.set(key, { close, active });
    this.changed?.(true);
  }

  remove(key: T): void {
    if (this.layers.delete(key)) this.changed?.(this.hasLayer());
  }

  private top(): Layer | undefined {
    // Native dialog.close() changes open synchronously but queues its close event.
    for (const [key, layer] of Array.from(this.layers).reverse()) {
      if (layer.active()) return layer;
      this.layers.delete(key);
    }
  }

  hasLayer(): boolean {
    return !!this.top();
  }

  back(): boolean {
    const layer = this.top();
    if (!layer) return false;
    layer.close();
    this.changed?.(this.hasLayer());
    return true;
  }
}

function notifyAndroid(open: boolean): void {
  if (typeof window === "undefined") return;
  const bridge = (window as Window & { SwipedeckAndroid?: { setOverlayOpen?(open: boolean): void } }).SwipedeckAndroid;
  try { bridge?.setOverlayOpen?.(open); } catch { /* Previous app versions have no back listener. */ }
}

export const overlays = new OverlayStack<HTMLElement>(notifyAndroid);

const observed = new WeakSet<HTMLDialogElement>();
export function showDialog(dialog: HTMLDialogElement): void {
  if (!observed.has(dialog)) {
    observed.add(dialog);
    dialog.addEventListener("close", () => {
      if (!dialog.open) overlays.remove(dialog);
    });
  }
  dialog.showModal();
  document.dispatchEvent(new CustomEvent("swipedeck:layer-open"));
  overlays.open(dialog, () => {
    // Preserve the dialog's cancel handlers (nested menus, history, busy confirmations).
    if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
  }, () => dialog.open);
}

// Modal dialogs make the rest of the document inert. When a sheet covers one,
// temporarily promote it to the browser's top layer, restoring its exact DOM slot on close.
const hosts = new WeakMap<HTMLElement, { host: HTMLDialogElement; slot: Comment }>();
export function showLayer(node: HTMLElement, close: () => void): void {
  if (!hosts.has(node) && node.isConnected && document.querySelector?.("dialog[open]") && !node.closest("dialog[open]")) {
    const host = document.createElement("dialog");
    const slot = document.createComment("overlay");
    host.className = "overlay-host";
    node.replaceWith(slot);
    host.append(node);
    document.body.append(host);
    hosts.set(node, { host, slot });
    host.addEventListener("cancel", (e) => {
      e.preventDefault();
      overlays.back();
    });
    host.showModal();
  }
  // History and settings may be temporarily hidden under a media viewer.
  // They remain on the stack until hideLayer actually dismisses them.
  overlays.open(node, close);
  document.dispatchEvent(new CustomEvent("swipedeck:layer-open"));
}

export function hideLayer(node: HTMLElement): void {
  overlays.remove(node);
  const mounted = hosts.get(node);
  if (!mounted) return;
  hosts.delete(node);
  mounted.host.close();
  mounted.slot.replaceWith(node);
  mounted.host.remove();
}

export function installOverlayBack(): void {
  Object.defineProperties(window, {
    __swipedeckAndroidCanClose: { value: () => overlays.hasLayer() },
    __swipedeckAndroidBack: { value: () => overlays.back() },
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || !overlays.hasLayer()) return;
    event.preventDefault();
    if (!event.repeat) overlays.back();
  });
  notifyAndroid(overlays.hasLayer());
}
