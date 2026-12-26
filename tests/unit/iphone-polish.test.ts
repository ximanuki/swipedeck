// Item #408 polish: iPhone input zoom, Service Worker activation wait and
// the documentation promises that ship with Home Screen Web Push.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setToken } from "../../src/client/api";
import { activeRegistration, WebPushClient, WORKER_READY_TIMEOUT_MS } from "../../src/client/web-push-client";
import type { HealthResponse } from "../../src/client/api";
import { PUSH_TTL_SECONDS } from "../../src/server/notify/web-push/sender";
import { MAX_PUSH_SUBSCRIPTIONS as MAX_PUSH_DEVICES } from "../../src/server/notify/web-push/store";

const root = join(import.meta.dir, "../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const reg = (active: boolean) => ({ active: active ? {} : null }) as unknown as ServiceWorkerRegistration;

describe("Service Worker activation wait (P2-6)", () => {
  test("an already active worker is used without waiting", async () => {
    const r = reg(true);
    const ready = new Promise<ServiceWorkerRegistration>(() => {});
    expect(await activeRegistration({ getRegistration: async () => r, ready }, 10)).toBe(r);
  });

  test("an installing worker is awaited through `ready`", async () => {
    const late = reg(true);
    const ready = new Promise<ServiceWorkerRegistration>(resolve => setTimeout(() => resolve(late), 30));
    const started = Date.now();
    expect(await activeRegistration({ getRegistration: async () => reg(false), ready }, 2000)).toBe(late);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  test("no worker at all times out instead of hanging settings", async () => {
    const ready = new Promise<ServiceWorkerRegistration>(() => {});
    const started = Date.now();
    expect(await activeRegistration({ getRegistration: async () => undefined, ready }, 40)).toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
    expect(WORKER_READY_TIMEOUT_MS).toBeGreaterThanOrEqual(5000);
  });
});

describe("Web Push device limit (R3 P2-1)", () => {
  const names = ["navigator", "window", "location", "Notification", "localStorage", "fetch"] as const;
  const saved = names.map(n => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
  afterEach(() => {
    for (const [n, d] of saved) {
      if (d) Object.defineProperty(globalThis, n, d);
      else delete (globalThis as Record<string, unknown>)[n];
    }
    setToken("");
  });

  const health = { webPushKey: "AQID", liveEnabled: true, demoMode: false } as unknown as HealthResponse;
  function phone(opts: { enrolled: boolean; unsubscribe: () => Promise<boolean> }) {
    let unsubscribed = 0;
    const sub = {
      endpoint: "https://web.push.apple.com/unit",
      options: { userVisibleOnly: true, applicationServerKey: null },
      unsubscribe: () => { unsubscribed++; return opts.unsubscribe(); },
    };
    let current: typeof sub | null = opts.enrolled ? sub : null;
    const pushManager = {
      getSubscription: async () => current,
      subscribe: async () => (current = sub),
    };
    const answers: Response[] = [];
    const store = new Map<string, string>();
    const stub = (name: string, value: unknown) =>
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    stub("navigator", {
      standalone: true,
      serviceWorker: { getRegistration: async () => ({ active: {}, pushManager }) },
    });
    stub("window", { matchMedia: () => ({ matches: true }) });
    stub("location", { protocol: "https:" });
    stub("Notification", { permission: "granted" });
    stub("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    stub("fetch", async () => answers.shift() ?? Response.json({ ok: true }));
    setToken("unit");
    const alerts = new WebPushClient(() => {}, { apple: true });
    const view = () => {
      const attrs: Record<string, string> = {};
      const button = {
        disabled: false,
        dataset: {} as Record<string, string>,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
      };
      const label = { textContent: "" };
      alerts.sync(button as unknown as HTMLButtonElement, label as unknown as HTMLElement,
        { hidden: false, textContent: "" } as unknown as HTMLElement,
        { hidden: false, disabled: false } as unknown as HTMLButtonElement);
      // "disabled" = the switch cannot be turned on: inert while checking, or aria-disabled (a tap explains why).
      return { state: button.dataset.pushState, checked: attrs["aria-checked"], disabled: button.disabled || attrs["aria-disabled"] === "true", label: label.textContent };
    };
    const refuse = () => answers.push(Response.json({ ok: false, code: "too_many_devices" }, { status: 409 }));
    return { alerts, view, refuse, unsubscribed: () => unsubscribed };
  }

  const fullOff = { state: "full", checked: "false", disabled: true, label: "OFF" };

  test("a refused resync releases the grant, reads OFF and can enroll again later", async () => {
    const p = phone({ enrolled: true, unsubscribe: async () => true });
    p.refuse();
    await p.alerts.refresh(health);
    expect(p.unsubscribed()).toBe(1);
    expect(p.view()).toEqual(fullOff);
    // A slot was freed: the next probe offers the switch and a tap enrolls.
    (navigator.serviceWorker as unknown as { getRegistration: () => Promise<any> }).getRegistration = async () => ({
      active: {},
      pushManager: {
        getSubscription: async () => null,
        subscribe: async () => ({ endpoint: "https://web.push.apple.com/unit-2" }),
      },
    });
    await p.alerts.refresh(health);
    expect(p.view()).toMatchObject({ state: "ready", checked: "false", disabled: false });
    expect(await p.alerts.toggle()).toBe(true);
    expect(p.view()).toMatchObject({ state: "on", checked: "true", label: "ON" });
  });

  for (const [name, unsubscribe] of [
    ["returns false", async () => false],
    ["rejects", async () => { throw new Error("push service unavailable"); }],
  ] as const) {
    test(`a refused resync reads OFF even when unsubscribe ${name}`, async () => {
      const p = phone({ enrolled: true, unsubscribe });
      p.refuse();
      await p.alerts.refresh(health);
      expect(p.unsubscribed()).toBe(1);
      expect(p.view()).toEqual(fullOff);
    });

    test(`a refused tap reads OFF even when unsubscribe ${name}`, async () => {
      const p = phone({ enrolled: false, unsubscribe });
      await p.alerts.refresh(health);
      p.refuse();
      expect(await p.alerts.toggle()).toBe(false);
      expect(p.unsubscribed()).toBe(1);
      expect(p.view()).toEqual(fullOff);
    });
  }

  test("a resync that fails for another reason keeps the grant and stays ON", async () => {
    const p = phone({ enrolled: true, unsubscribe: async () => true });
    stubFailure();
    await p.alerts.refresh(health);
    expect(p.unsubscribed()).toBe(0);
    expect(p.view()).toEqual({ state: "syncError", checked: "true", disabled: false, label: "ON" });
  });

  function stubFailure() {
    Object.defineProperty(globalThis, "fetch", {
      value: async () => Response.json({ ok: false, code: "push_store" }, { status: 503 }),
      configurable: true, writable: true,
    });
  }
});

describe("iOS input zoom (P1-1)", () => {
  const css = read("src/client/styles/65-iphone-polish.css");
  test("phone widths raise every typed control to 16px without disabling pinch zoom", () => {
    expect(css).toMatch(/@media \(max-width: 899px\), \(pointer: coarse\)/);
    expect(css).toMatch(/font-size: max\(16px, 1em\) !important/);
    for (const tag of ["textarea", "select", "input:not("]) expect(css).toContain(tag);
    const viewport = read("src/client/index.template.html").match(/<meta name="viewport" content="([^"]+)"/)?.[1] ?? "";
    expect(viewport).toContain("width=device-width");
    expect(viewport).not.toMatch(/maximum-scale|user-scalable\s*=\s*(no|0)/);
  });
  test("the built stylesheet carries the rule", () => {
    expect(read("public/styles.css")).toContain("font-size: max(16px, 1em) !important");
  });
});

describe("Home Screen Web Push documentation (P2-3/4/7/8/11, G1)", () => {
  const iphone = read("docs/IPHONE.md");
  const security = read("SECURITY.md");
  const readme = read("README.md");
  test("TTL, device limit and Orca polling are stated with their real values", () => {
    // #411 PR3: a card waits until answered, so an undelivered alert is kept for a day.
    expect(PUSH_TTL_SECONDS).toBe(24 * 3600);
    expect(iphone).toContain("24時間");
    expect(iphone).toContain("破棄");
    expect(iphone).toContain(String(MAX_PUSH_DEVICES) + "台");
    expect(iphone).toContain("10秒");
  });
  test("the walkthrough names the actual button and the known layout limits", () => {
    const button = read("src/client/i18n.ts").match(/"settings\.testCard": "([^"]+)"/)?.[1];
    expect(button).toBe("テストカードを受け取る");
    expect(iphone).toContain("「" + button + "」");
    expect(iphone).toMatch(/横向き/);
    expect(iphone).toMatch(/SE/);
  });
  test("notifications are marked experimental until a physical device check", () => {
    expect(iphone).toContain("実験的機能（実機確認前）");
    expect(readme).toContain("Notifications are experimental and have not yet been verified on a physical iPhone");
    expect(read("README.ja.md")).toContain("実験的機能（実機確認前）");
  });
  test("SECURITY.md discloses what Apple can observe", () => {
    expect(security).toMatch(/IP address/);
    expect(security).toMatch(/User-Agent/);
  });
});
