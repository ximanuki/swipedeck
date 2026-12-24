// Live events that arrive while nobody can see the page (#568). Reading the lists again then only pays
// off when the hidden page has something to show for it: an OS notification (also closing one that was
// answered elsewhere) or the number on the app icon. A page that can do neither, such as the one inside
// the Android app (the app itself notifies), leaves its lists alone and reads them once on return.
import type { NotifyPermission } from "./arrival";

export type RestingList = "cards" | "chats";

/** True when a hidden page cannot show an arrival in any way. */
export function nothingToShowHidden(env: { permission: NotifyPermission; appBadge: boolean }): boolean {
  return env.permission !== "granted" && !env.appBadge;
}

export interface HiddenRest {
  /** The page is hidden and has nothing to show: a live event need not be fetched now. */
  resting(): boolean;
  /** Like `resting`, and remembers that this list has changed since. */
  putOff(list: RestingList): boolean;
  /**
   * For a list requested at `asOf`: true once, when it brings what was put off. Those arrivals came
   * while the page was hidden, so they stay silent on return, as they did when they were fetched then.
   */
  catchesUp(list: RestingList, asOf: number): boolean;
}

export function createHiddenRest(deps: { hidden: () => boolean; nothingToShow: () => boolean; now?: () => number }): HiddenRest {
  const now = deps.now ?? Date.now;
  const since = new Map<RestingList, number>();
  const resting = () => deps.hidden() && deps.nothingToShow();
  return {
    resting,
    putOff(list) {
      if (!resting()) return false;
      since.set(list, now());
      return true;
    },
    catchesUp(list, asOf) {
      const at = since.get(list);
      if (at === undefined || asOf < at) return false;
      since.delete(list);
      return true;
    },
  };
}
