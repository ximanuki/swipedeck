// #568: which hidden pages may put live updates off, and what stays silent when they catch up.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decideArrival } from "../../src/client/arrival";
import { createHiddenRest, nothingToShowHidden } from "../../src/client/hidden-rest";

describe("hidden pages that may rest (#568)", () => {
  test("only a page that can neither notify nor set the app badge rests", () => {
    // Inside the Android app, and a phone tab where notifications were never allowed.
    expect(nothingToShowHidden({ permission: "unsupported", appBadge: false })).toBe(true);
    expect(nothingToShowHidden({ permission: "default", appBadge: false })).toBe(true);
    expect(nothingToShowHidden({ permission: "denied", appBadge: false })).toBe(true);
    // Home screen or tab with notifications allowed; a desktop browser that keeps the icon's number.
    expect(nothingToShowHidden({ permission: "granted", appBadge: false })).toBe(false);
    expect(nothingToShowHidden({ permission: "default", appBadge: true })).toBe(false);
    expect(nothingToShowHidden({ permission: "granted", appBadge: true })).toBe(false);
  });

  test("a page that rests had no sound and no notification to lose", () => {
    for (const permission of ["unsupported", "default", "denied"] as const) {
      for (const push of ["none", "active", "unconfigured", "inactive"] as const) {
        expect(decideArrival({ visible: false, enabled: true, permission, push })).toEqual({ sound: false, osNotification: false });
      }
    }
  });

  test("a list is put off only while hidden, and its catch-up is told apart once", () => {
    let hidden = false;
    let quiet = true;
    let now = 1000;
    const rest = createHiddenRest({ hidden: () => hidden, nothingToShow: () => quiet, now: () => now });
    expect(rest.putOff("cards")).toBe(false);
    expect(rest.catchesUp("cards", 5000)).toBe(false);
    hidden = true;
    quiet = false;
    expect(rest.putOff("cards")).toBe(false);
    quiet = true;
    expect(rest.putOff("cards")).toBe(true);
    now = 2000;
    expect(rest.putOff("cards")).toBe(true);
    hidden = false;
    // A request that left before the last change does not bring it.
    expect(rest.catchesUp("cards", 1500)).toBe(false);
    // The other list was never put off: its arrivals sound as usual.
    expect(rest.catchesUp("chats", 3000)).toBe(false);
    expect(rest.catchesUp("cards", 3000)).toBe(true);
    // What arrives after the catch-up sounds as usual.
    expect(rest.catchesUp("cards", 4000)).toBe(false);
  });

  test("every live event of the page goes through the rest, and coming back always reads the list", () => {
    const main = readFileSync(join(import.meta.dir, "../../src/client/main.ts"), "utf8");
    const live = main.slice(main.indexOf("createLiveSync({"), main.indexOf("onRenotifyEvent:"));
    expect(live).toContain('onRefresh: (polled) => { if (!hiddenRest.putOff("cards")) void load({ background: true, polled }); }');
    expect(live).toContain('if (!hiddenRest.putOff("chats")) void chatUnread.refresh({ sync: false });');
    const visible = main.slice(main.indexOf("  onVisible: () => {"), main.indexOf("  onHidden: () => {"));
    expect(visible).toContain("void load({ background: true })");
    expect(visible).toContain("void chatUnread.refresh();");
  });
});
