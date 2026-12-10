// Live client runtime helpers: 1s expiry countdown ticker, PWA app badge, arrival notifications,
// SSE / background refresh scheduling, viewport refit observers, and page lifecycle wiring.

import type { Card, ChoiceOption } from "../shared/types";
import type { DensityMode, FontScale } from "../shared/themes";
import { fetchHealth, type HealthResponse } from "./api";
import { updateCountdownBadge } from "./card-view";
import { $ } from "./dom";
import { getNotificationPreference } from "./feature-utils";
import type { Fx } from "./fx";
import { t } from "./i18n";
import { LiveEventClient } from "./sse";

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

export function notifyArrival(fx: Pick<Fx, "tone">, added: Card[]): void {
  if (!added.length) return;
  fx.tone("tick");
  if (!getNotificationPreference() || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    new Notification(t("arrival.title"), { body: `${added[0]!.botName}: ${added[0]!.title}`, tag: `swipedeck-${added[0]!.id}` });
  } catch {
    /* notification APIs may be unavailable despite the global existing */
  }
}

export interface LiveSyncController {
  start(): void;
  schedule(delay?: number): void;
}

export function createLiveSync(opts: {
  onRefresh: () => void;
  onStatus: (status: "connected" | "connecting" | "offline") => void;
  isLoaded: () => boolean;
  onHealth?: (health: HealthResponse) => void;
  onSummaryEvent?: () => void;
  /** Server-advertised client bundle hash (health + SSE `connected`): a stale PWA reloads itself. */
  onAssetVersion?: (version: unknown) => void;
}): LiveSyncController {
  let refreshTimer: number | null = null;
  let automaticRefreshAllowed = false;

  const schedule = (delay = 350): void => {
    if (!automaticRefreshAllowed) return;
    if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      opts.onRefresh();
    }, delay);
  };

  const liveEvents = new LiveEventClient({
    onEvent: (ev) => {
      if (ev.type === "connected" && ev.data && typeof ev.data === "object") {
        opts.onAssetVersion?.((ev.data as { assetVersion?: unknown }).assetVersion);
      }
      if (ev.type === "queue_changed" || ev.type === "ask_created" || ev.type === "ask_resolved") {
        if (automaticRefreshAllowed) schedule();
        opts.onSummaryEvent?.();
      }
    },
    onStatus: opts.onStatus,
  });

  const start = (): void => {
    liveEvents.start();
    void fetchHealth()
      .then((health) => {
        opts.onHealth?.(health);
        opts.onAssetVersion?.(health.assetVersion);
        automaticRefreshAllowed = health.demoMode !== true;
        if (automaticRefreshAllowed && opts.isLoaded()) schedule(0);
      })
      .catch(() => {
        automaticRefreshAllowed = false;
      });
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
  void document.fonts?.ready.then(refit);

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
  onVisible: () => void;
  onHidden: () => void;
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
    const stripBtn = target.closest<HTMLElement>(".card-media-strip [data-tap], .cm-mode-toggle [data-tap], .cmp-expand-btn[data-tap]");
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

export function stampForChoice(c: ChoiceOption): { text: string; sub?: string } {
  if (c.kind === "go") return { text: t("main.stampGo") };
  if (c.kind === "reject") return { text: t("main.stampReject") };
  if (c.kind === "god") return { text: t("main.stampGod") };
  return { text: c.recommended ? t("main.stampRecommended") : t("main.stampDecision"), sub: c.label };
}

export function celebrateClear(fx: Pick<Fx, "tone" | "particles" | "vibrate">): void {
  fx.tone("clear");
  fx.particles("var(--ink-primary)", 28);
  fx.vibrate([20, 40, 20, 40, 60]);
}

export function bindDeckButtons(opts: {
  onFsComment: () => void;
  onDockComment: () => void;
  onUndo: () => void;
  onSendNow: () => void;
  onQzRefresh: () => void;
}): void {
  $("fsComment").addEventListener("click", (e) => {
    e.stopPropagation();
    opts.onFsComment();
  });
  $("openNoteDock").addEventListener("click", opts.onDockComment);
  $("dockUndo").addEventListener("click", opts.onUndo);
  $("undoBtn").addEventListener("click", opts.onUndo);
  $("sendNowBtn").addEventListener("click", opts.onSendNow);
  $("qzRefresh").addEventListener("click", opts.onQzRefresh);
}
