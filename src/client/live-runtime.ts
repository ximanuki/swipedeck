// Live client runtime helpers: 1s expiry countdown ticker, PWA app badge,
// SSE / background refresh scheduling, viewport refit observers, and page lifecycle wiring.

import type { Card, ChoiceOption } from "../shared/types";
import type { DensityMode, FontScale } from "../shared/themes";
import { fetchHealth, type HealthResponse } from "./api";
import { updateCountdownBadge } from "./card-view";
import { $ } from "./dom";
import { bindDoublePress, guardDoublePress, shortenDoublePress } from "./double-press";
import type { Fx } from "./fx";
import { t } from "./i18n";
import { backoffDelay, LiveEventClient } from "./sse";

export interface CountdownTicker {
  start(card: Card | undefined): void;
  stop(): void;
}

export function createCountdownTicker(opts: { cardEl: HTMLElement; currentCardId: () => string | undefined }): CountdownTicker {
  let timer: number | null = null;
  const stop = (): void => {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  };
  const start = (card: Card | undefined): void => {
    stop();
    if (!card || !Number.isFinite(card.expiresAt) || document.visibilityState !== "visible") return;
    const expiresAt = card.expiresAt!;
    const tick = () => {
      const badge = opts.cardEl.querySelector<HTMLElement>("[data-testid=card-countdown]");
      if (document.visibilityState !== "visible" || opts.currentCardId() !== card.id || !badge) {
        stop();
        return;
      }
      updateCountdownBadge(badge, expiresAt);
    };
    tick();
    timer = window.setInterval(tick, 1000);
  };
  return { start, stop };
}

export function updateAppBadge(count: number): void {
  try {
    const appBadge = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (count > 0) void appBadge.setAppBadge?.(count).catch(() => {});
    else void appBadge.clearAppBadge?.().catch(() => {});
  } catch {
    /* optional browser API */
  }
}

export interface LiveSyncController {
  start(): void;
  schedule(delay?: number): void;
}

/** News from the server's own look at Orca, which has just read the lists this page is about to ask for. */
function fromPoll(ev: { type: string; data?: unknown }): boolean {
  const data = ev.data as { source?: unknown; reason?: unknown } | null | undefined;
  return ev.type === "queue_changed" && data?.source === "orca" && data.reason === "poll";
}

export function createLiveSync(opts: {
  /** `polled`: nothing but polls asked for this refresh, so the poll's own read may answer it. */
  onRefresh: (polled: boolean) => void;
  onStatus: (status: "connected" | "connecting" | "offline") => void;
  isLoaded: () => boolean;
  onHealth?: (health: HealthResponse) => void;
  onSummaryEvent?: () => void;
  onChatUnreadEvent?: (reason?: string) => void;
  /** The quick replies were saved on some device, or the stream was away long enough to have missed it. */
  onQuickRepliesEvent?: () => void;
  /** Fired on SSE `ask_renotify` (U2 onTimeout:"renotify" reminder for in-page notifications). */
  onRenotifyEvent?: (data: unknown) => void;
  /** Server-advertised client bundle hash (health + SSE `connected`): a stale PWA reloads itself. */
  onAssetVersion?: (version: unknown) => void;
}): LiveSyncController {
  let refreshTimer: number | null = null;
  /** Of the refresh that is waiting: whether every request for it so far came from a poll. */
  let polledOnly = false;
  let automaticRefreshAllowed = false;
  let healthRetry: number | undefined;
  let healthAttempt = 0;
  let probing = false;
  let hadStream = false;
  const probe = async () => {
    if (probing) return;
    probing = true;
    window.clearTimeout(healthRetry);
    try {
      const health = await fetchHealth();
      automaticRefreshAllowed = health.demoMode !== true;
      opts.onHealth?.(health);
      opts.onAssetVersion?.(health.assetVersion);
      const recovering = healthAttempt > 0;
      healthAttempt = 0;
      if (automaticRefreshAllowed && (opts.isLoaded() || recovering)) schedule(0);
    } catch {
      healthRetry = window.setTimeout(() => void probe(), backoffDelay(healthAttempt++));
    } finally {
      probing = false;
    }
  };

  const plan = (delay: number, polled: boolean): void => {
    if (!automaticRefreshAllowed) return;
    polledOnly = polled && (refreshTimer === null || polledOnly);
    if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      opts.onRefresh(polledOnly);
    }, delay);
  };
  const schedule = (delay = 350): void => plan(delay, false);

  const liveEvents = new LiveEventClient({
    onEvent: (ev) => {
      if (ev.type === "connected" && ev.data && typeof ev.data === "object") {
        opts.onAssetVersion?.((ev.data as { assetVersion?: unknown }).assetVersion);
        // The event stream has no replay log. A fresh snapshot closes the gap.
        if (hadStream) {
          void probe();
          opts.onChatUnreadEvent?.();
          opts.onQuickRepliesEvent?.();
        }
        hadStream = true;
      }
      if (ev.type === "chat_unread_changed") {
        opts.onChatUnreadEvent?.((ev.data as { reason?: string } | null)?.reason);
      }
      if (ev.type === "quick_replies_changed") opts.onQuickRepliesEvent?.();
      if (ev.type === "ask_renotify") {
        opts.onRenotifyEvent?.(ev.data);
        if (automaticRefreshAllowed) schedule();
        opts.onSummaryEvent?.();
      }
      if (ev.type === "queue_changed" || ev.type === "ask_created" || ev.type === "ask_resolved") {
        plan(350, fromPoll(ev));
        opts.onSummaryEvent?.();
      }
    },
    onStatus: opts.onStatus,
  });

  const start = (): void => {
    liveEvents.start();
    void probe();
    window.addEventListener("online", () => void probe());
    window.addEventListener("swipedeck:queue-refresh", () => schedule(0));
  };

  return { start, schedule };
}

export function bindViewportSync(opts: {
  ledbar: HTMLElement;
  cardEl: HTMLElement;
  updateRailFade: () => void;
  fitCard: (el: HTMLElement) => void;
  onPrefs: () => void;
}): void {
  const refit = (): void => {
    opts.updateRailFade();
    if (!opts.cardEl.hidden) opts.fitCard(opts.cardEl);
  };
  opts.ledbar.addEventListener("scroll", opts.updateRailFade, { passive: true });
  window.addEventListener("resize", refit);
  // The safe-area, iOS browser bars and async media can change the available
  // card height after the initial fit, without a window resize.
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(refit);
    observer.observe(opts.cardEl);
  }
  opts.cardEl.addEventListener("load", (event) => {
    if (event.target instanceof HTMLImageElement && event.target.closest(".card-scroll")) refit();
  }, true);
  void document.fonts?.ready.then(refit);
  document.fonts?.addEventListener?.("loadingdone", refit);

  // Only density / fontScale changes re-fit the card; color-only prefs (picker / tint drag) skip forced layout.
  let lastDensity: DensityMode | null = window.swipedeckPrefs?.get().density ?? null;
  let lastFontScale: FontScale | null = window.swipedeckPrefs?.get().fontScale ?? null;
  window.addEventListener("swipedeck:prefs", () => {
    opts.onPrefs();
    const prefs = window.swipedeckPrefs?.get();
    const density = prefs?.density ?? null;
    const fontScale = prefs?.fontScale ?? null;
    const layoutChanged = density !== lastDensity || fontScale !== lastFontScale;
    lastDensity = density;
    lastFontScale = fontScale;
    if (layoutChanged && !opts.cardEl.hidden) {
      opts.fitCard(opts.cardEl);
      requestAnimationFrame(() => {
        if (!opts.cardEl.hidden) opts.fitCard(opts.cardEl);
      });
    }
  });
}

export function bindLifecycle(opts: {
  onPageHide: () => void;
  onOpenInbox: () => void;
  /** A tapped notification asks for one card or chat. `path` is untrusted until the router parses it. */
  onOpenPath: (path: unknown) => void;
  onVisible: () => void;
  onHidden: () => void;
  /** A Web Push arrived while this window was focused: the worker left the sound and refresh to the page. */
  onArrival?: () => void;
}): void {
  // A real tab close / unload delivers what is still pending. Switching apps (hidden) must NOT bypass the
  // 8 s undo window; when the page is visible again, timers throttled in the background are re-synced.
  window.addEventListener("pagehide", opts.onPageHide);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") opts.onVisible();
    else opts.onHidden();
  });
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.origin !== location.origin) return;
      if (event.data?.type === "swipedeck:open-inbox") {
        opts.onOpenInbox();
        opts.onVisible();
      } else if (event.data?.type === "swipedeck:open" && typeof ServiceWorker !== "undefined" && event.source instanceof ServiceWorker) {
        opts.onOpenPath(event.data.path);
        opts.onVisible();
      } else if (event.data?.type === "swipedeck:arrival" && typeof ServiceWorker !== "undefined" && event.source instanceof ServiceWorker) {
        opts.onArrival?.();
      }
    });
  }
}

export function bindSfxWarmup(fx: Pick<Fx, "soundOn" | "preload">): void {
  // Decode the tactile SFX bank lazily on the first gesture (AudioContext needs one anyway); idempotent.
  const warm = (): void => {
    if (fx.soundOn) void fx.preload();
  };
  window.addEventListener("pointerdown", warm, { capture: true, passive: true });
  window.addEventListener("keydown", warm, { capture: true });
}

export function bindCardDelegates(opts: {
  cardEl: HTMLElement;
  onAction: (btn: HTMLElement) => void;
  onCodeToggle: (index: number, open: boolean) => void;
  fitCard: (el: HTMLElement) => void;
}): void {
  const { cardEl } = opts;
  cardEl.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("a[href]")) return;
    const stripBtn = target.closest<HTMLElement>(".card-media-strip [data-tap]");
    if (stripBtn) {
      opts.onAction(stripBtn);
      return;
    }
    if (e.detail !== 0) return;
    const btn = target.closest<HTMLElement>("[data-tap]");
    if (btn) opts.onAction(btn);
  });
  cardEl.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement;
    if ((e.key !== "Enter" && e.key !== " ") || target.tagName === "BUTTON" || !target.matches("[data-tap]")) return;
    e.preventDefault();
    opts.onAction(target);
  });
  cardEl.addEventListener(
    "toggle",
    (e) => {
      const target = e.target as HTMLElement;
      if (!target.matches(".card-code-block")) return;
      const idx = Number(target.dataset.codeIdx ?? "0");
      if (Number.isFinite(idx)) opts.onCodeToggle(idx, (target as HTMLDetailsElement).open);
      requestAnimationFrame(() => {
        if (!cardEl.hidden) opts.fitCard(cardEl);
      });
    },
    true,
  );
}

/**
 * The stamp for what was chosen last. Several questions sent together are one answer: it is "the
 * recommended one" only when every choice in it is (`all`), whichever question was answered last.
 */
export function stampForChoice(c: ChoiceOption, all: ReadonlyArray<ChoiceOption | null> = [c]): { text: string; sub?: string } {
  if (c.kind === "go") return { text: t("main.stampGo") };
  if (c.kind === "reject") return { text: t("main.stampReject") };
  if (c.kind === "god") return { text: t("main.stampGod") };
  return { text: all.every((x) => x?.recommended) ? t("main.stampRecommended") : t("main.stampDecision"), sub: c.label };
}

export function celebrateClear(fx: Pick<Fx, "tone" | "particles" | "vibrate">): void {
  fx.tone("clear");
  fx.particles("var(--ink-primary)", 28);
  fx.vibrate([20, 40, 20, 40, 60]);
}

export function bindDeckButtons(opts: {
  onFsComment: () => void;
  onDockChat: () => void;
  onDockComment: () => void;
  onUndo: (id: number) => void;
  onSendNow: (id: number) => void;
  onQzRefresh: () => void;
}): void {
  bindDoublePress();
  $("fsComment").addEventListener("click", (e) => {
    e.stopPropagation();
    opts.onFsComment();
  });
  $("dockChat").addEventListener("click", opts.onDockChat);
  $("openNoteDock").addEventListener("click", opts.onDockComment);
  // Bind press and release to the same immutable undo entry. A second finger,
  // an expiring timer or a keyboard repeat must never act on its neighbour.
  function pendingButton(name: string, action: (id: number) => void, repeat = false) {
    const button = $(name);
    const current = () => Number($("undoToast").dataset.pendingId);
    let armed: number | undefined;
    button.addEventListener("pointerdown", (event) => {
      armed = event.isPrimary && event.button === 0 ? current() : NaN;
    });
    button.addEventListener("pointercancel", () => { armed = undefined; });
    button.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.repeat) { event.preventDefault(); return; }
      armed = current();
    });
    button.addEventListener("click", (event) => {
      const target = armed ?? current();
      armed = undefined;
      if (target !== current() || !Number.isSafeInteger(target)) return;
      // The bar closes under the finger: a second press must not decide the card that takes its place.
      guardDoublePress(event, button, repeat ? button : null);
      if (repeat && event instanceof PointerEvent && event.pointerType === "touch") shortenDoublePress(280);
      action(target);
    });
  }
  // Pressed again, 取り消す takes back the answer before it; 今すぐ送る never sends a second one.
  pendingButton("undoBtn", opts.onUndo, true);
  pendingButton("sendNowBtn", opts.onSendNow);
  $("qzRefresh").addEventListener("click", opts.onQzRefresh);
}
