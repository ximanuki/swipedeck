// Item #408 polish: iPhone input zoom, Service Worker activation wait and
// the documentation promises that ship with Home Screen Web Push.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { activeRegistration, WORKER_READY_TIMEOUT_MS } from "../../src/client/iphone-push";
import { MAX_PUSH_DEVICES, PUSH_TTL_SECONDS } from "../../src/server/web-push";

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
    expect(PUSH_TTL_SECONDS).toBe(4 * 3600);
    expect(iphone).toContain("4時間");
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
    expect(readme).toContain("実験的機能（実機確認前）");
  });
  test("SECURITY.md discloses what Apple can observe", () => {
    expect(security).toMatch(/IP address/);
    expect(security).toMatch(/User-Agent/);
  });
});
