// Notification deep links (#411): `/?open=card&id=…` and `/?open=chat&agent=…&channel=…`.
// Opened either as the page URL (cold start) or handed to the running page through
// `window.__swipedeckOpen(path)` (Android app). Opening only moves the view; it never answers anything.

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

export type DeepLinkNotice = "deeplink.busy" | "deeplink.cardMissing" | "deeplink.chatMissing";

export interface DeepLinkDeps {
  /** True while navigating away would interrupt the owner (draft, sheet, press in progress…). */
  isBlocked(): boolean;
  /** Asks for a new queue load; `loadStarted` / `loadSucceeded` report it back. */
  refresh(): void;
  /** Shows the card; false when it is not in the loaded queue. */
  showCard(cardId: string): boolean;
  /** Opens the chat; false when the agent is not known to this deck. */
  openChat(agent: string, channel: string): Promise<boolean>;
  notice(key: DeepLinkNotice): void;
}

export interface DeepLinkRouter {
  /** False when `path` is not a valid deep link (the caller may fall back to a navigation). */
  open(path: unknown): boolean;
  /** Takes `?open=…` out of the page URL, valid or not, and keeps a valid target for the first load. */
  takeFromLocation(
    loc: { search: string; pathname: string },
    hist: { replaceState(data: unknown, unused: string, url: string): void },
  ): void;
  /** Call when a queue fetch starts; pass the token to `loadSucceeded`. */
  loadStarted(): number;
  loadSucceeded(token: number): void;
}

export function createDeepLinkRouter(deps: DeepLinkDeps): DeepLinkRouter {
  let pending: { target: OpenTarget; afterLoad: number } | null = null;
  let loads = 0;
  let loaded = false;

  function run(finishedLoad: number | null): void {
    const req = pending;
    if (!req) return;
    if (deps.isBlocked()) {
      pending = null;
      deps.notice("deeplink.busy");
      return;
    }
    const target = req.target;
    if (target.kind === "chat") {
      pending = null;
      void deps.openChat(target.agent, target.channel).then(
        (ok) => { if (!ok) deps.notice("deeplink.chatMissing"); },
        () => deps.notice("deeplink.chatMissing"),
      );
      return;
    }
    if (deps.showCard(target.cardId)) {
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
    open(path) {
      const target = parseOpenPath(path);
      if (!target) return false;
      pending = { target, afterLoad: loads };
      if (loaded) run(null);
      return true;
    },
    takeFromLocation(loc, hist) {
      if (!new URLSearchParams(loc.search).has("open")) return;
      const target = parseOpenSearch(loc.search);
      hist.replaceState(null, "", loc.pathname);
      if (target) pending = { target, afterLoad: loads };
    },
    loadStarted: () => ++loads,
    loadSucceeded(token) {
      loaded = true;
      run(token);
    },
  };
}
