// Notification deep links (#411): `/?open=card&id=…` and `/?open=chat&agent=…&channel=…`.
// Opened either as the page URL (cold start) or handed to the running page by the service worker
// (a notification tap). The Android app's hand-over arrives in PR4. Opening never answers anything.
//
// Trust: only a notification tap may also change local state (wake a snoozed card, mark the chat
// read). A page URL can come from anywhere (a link on another site), so it only moves the view,
// unless the service worker recorded that very path as a tap a moment before opening the window.

import { NOTIFY_AGENT_MAX, isNotifyCardId, isNotifyChannel } from "../shared/notify";

export type OpenTarget =
  | { kind: "card"; cardId: string }
  | { kind: "chat"; agent: string; channel: string };

const HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Validated target of a query string (with or without the leading `?`), else null. */
export function parseOpenSearch(search: string): OpenTarget | null {
  if (search.length > 2048) return null;
  const q = new URLSearchParams(search);
  const one = (key: string): string | null => {
    const values = q.getAll(key);
    return values.length === 1 ? values[0]! : null;
  };
  switch (one("open")) {
    case "card": {
      const id = one("id");
      return isNotifyCardId(id) && !HAS_CONTROL.test(id) ? { kind: "card", cardId: id } : null;
    }
    case "chat": {
      const agent = one("agent");
      const channel = one("channel");
      if (!agent || !agent.trim() || agent.length > NOTIFY_AGENT_MAX || HAS_CONTROL.test(agent)) return null;
      return isNotifyChannel(channel) ? { kind: "chat", agent, channel } : null;
    }
    default:
      return null;
  }
}

/** Same as `parseOpenSearch`, for a same-origin path such as `/?open=card&id=…`. */
export function parseOpenPath(path: unknown): OpenTarget | null {
  if (typeof path !== "string" || !path.startsWith("/?")) return null;
  return parseOpenSearch(path.slice(1));
}

export type DeepLinkNotice = "deeplink.busy" | "deeplink.cardMissing" | "deeplink.chatMissing" | "deeplink.snoozed";

/** Query keys a deep link owns; only these leave the address bar (anything else stays). */
const OPEN_KEYS = ["open", "id", "agent", "channel"] as const;

/**
 * Where the service worker records a tap before it opens a window on the link (Cache Storage:
 * same-origin only, so another site cannot write it). Read once by the opened page.
 */
export const TAP_MARKER_CACHE = "swipedeck-tap";
export const TAP_MARKER_URL = "/__swipedeck-tap";
/**
 * A marker older than this does not vouch for a link. Covers a cold start of the app on a slow
 * phone (tap -> window -> first script); short enough that a later link is not mistaken for a tap.
 */
export const TAP_MARKER_MAX_AGE_MS = 60_000;

/** True when the service worker recorded `path` as a notification tap just now (consumes the marker). */
export async function consumeTapMarker(
  path: string,
  storage: Pick<CacheStorage, "open"> | undefined = typeof caches === "undefined" ? undefined : caches,
  now = Date.now(),
): Promise<boolean> {
  if (!storage) return false;
  try {
    const cache = await storage.open(TAP_MARKER_CACHE);
    const hit = await cache.match(TAP_MARKER_URL);
    if (!hit) return false;
    await cache.delete(TAP_MARKER_URL);
    const mark = await hit.json() as { path?: unknown; at?: unknown };
    return mark.path === path && typeof mark.at === "number" && now - mark.at >= 0 && now - mark.at <= TAP_MARKER_MAX_AGE_MS;
  } catch {
    return false;
  }
}

export interface DeepLinkDeps {
  /** True while navigating away would interrupt the owner (draft, sheet, press in progress…). */
  isBlocked(target?: OpenTarget): boolean;
  /** Optional stricter guard used when the owner explicitly taps a deferred-open action button. */
  isHardBlocked?(): boolean;
  /** Asks for a new queue load; `loadStarted` / `loadSucceeded` report it back. */
  refresh(): void;
  /**
   * Shows the card; false when it is not in the loaded queue. `trusted` (a notification tap) may
   * wake a snoozed card; otherwise a snoozed card answers "snoozed" and stays snoozed.
   */
  showCard(cardId: string, trusted: boolean): boolean | "snoozed";
  /** Opens the chat (`trusted`: may mark it read); false when unknown, `"busy"` if interrupted mid-flight. */
  openChat(agent: string, channel: string, trusted: boolean, forced?: boolean): Promise<boolean | "busy">;
  /** Shows a status notice. On `"deeplink.busy"`, `deferred.open()` lets the owner open it later. */
  notice(key: DeepLinkNotice, deferred?: { open: () => void }): void;
}

export interface DeepLinkRouter {
  /** False when `path` is not a valid deep link (the caller may fall back to a navigation). */
  open(path: unknown, opts?: { trusted?: boolean }): boolean;
  /**
   * Takes the deep-link keys out of the page URL, valid or not, and keeps a valid target for the
   * first load. `isTap` decides whether the URL came from a notification tap (default: no).
   */
  takeFromLocation(
    loc: { search: string; pathname: string; hash?: string },
    hist: { replaceState(data: unknown, unused: string, url: string): void },
    isTap?: (path: string) => Promise<boolean>,
  ): void;
  /** Call when a queue fetch starts; pass the token to `loadSucceeded`. */
  loadStarted(): number;
  loadSucceeded(token: number): void;
}

export function createDeepLinkRouter(deps: DeepLinkDeps): DeepLinkRouter {
  let pending: { target: OpenTarget; afterLoad: number; trusted: boolean; deciding: boolean; forced?: boolean } | null = null;
  let loads = 0;
  let loaded = false;

  const defer = (target: OpenTarget, trusted: boolean) => ({
    open: () => {
      pending = { target, afterLoad: loads, trusted, deciding: false, forced: true };
      if (loaded) run(null);
    },
  });

  function run(finishedLoad: number | null): void {
    const req = pending;
    if (!req || req.deciding) return;
    const blocked = req.forced ? (deps.isHardBlocked ? deps.isHardBlocked() : deps.isBlocked(req.target)) : deps.isBlocked(req.target);
    if (blocked) {
      pending = null;
      deps.notice("deeplink.busy", defer(req.target, req.trusted));
      return;
    }
    const target = req.target;
    if (target.kind === "chat") {
      pending = null;
      void deps.openChat(target.agent, target.channel, req.trusted, req.forced).then(
        (res) => {
          if (res === "busy") deps.notice("deeplink.busy", defer(target, req.trusted));
          else if (!res) deps.notice("deeplink.chatMissing");
        },
        () => deps.notice("deeplink.chatMissing"),
      );
      return;
    }
    const shown = deps.showCard(target.cardId, req.trusted);
    if (shown === "snoozed") {
      pending = null;
      deps.notice("deeplink.snoozed");
      return;
    }
    if (shown) {
      pending = null;
      return;
    }
    // Only a fetch that began after the tap can tell that the card is really gone.
    if (finishedLoad !== null && finishedLoad > req.afterLoad) {
      pending = null;
      deps.notice("deeplink.cardMissing");
      return;
    }
    deps.refresh();
  }

  return {
    open(path, opts) {
      const target = parseOpenPath(path);
      if (!target) return false;
      // Handed over by the service worker or the Android app after a notification tap.
      pending = { target, afterLoad: loads, trusted: opts?.trusted !== false, deciding: false };
      if (loaded) run(null);
      return true;
    },
    takeFromLocation(loc, hist, isTap) {
      const query = new URLSearchParams(loc.search);
      if (!query.has("open")) return;
      const target = parseOpenSearch(loc.search);
      const path = loc.pathname + loc.search;
      for (const key of OPEN_KEYS) query.delete(key);
      const rest = query.toString();
      hist.replaceState(null, "", loc.pathname + (rest ? "?" + rest : "") + (loc.hash ?? ""));
      if (!target) return;
      const req = { target, afterLoad: loads, trusted: false, deciding: !!isTap };
      pending = req;
      if (!isTap) return;
      void isTap(path).catch(() => false).then((tap) => {
        req.trusted = tap;
        req.deciding = false;
        if (pending === req && loaded) run(null);
      });
    },
    loadStarted: () => ++loads,
    loadSucceeded(token) {
      loaded = true;
      run(token);
    },
  };
}
