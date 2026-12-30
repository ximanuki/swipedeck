// Unit tests for strictly isolated 30-minute LAN Guest Demo Share (DemoShareManager, detectLanIpv4,
// /api/demo-share/* live-server endpoints, isolation invariants, and `swipedeck demo-share` CLI).
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import { runDemoShare } from "../../src/cli";
import { fetchAgentTokens, type HealthResponse } from "../../src/client/api";
import { loadDemoShareStatus, reconcileWebPush, selectQrTab, setDemoModeForTests, syncLiveSettings, syncQrDemoVisibility } from "../../src/client/sheets/settings";
import {
  clampDemoShareMinutes,
  DemoShareManager,
  detectLanIpv4,
  type NetworkInterfaceMap,
} from "../../src/server/demo-share";
import { createApp } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";
import type { DemoShareStatusResponse } from "../../src/shared/types";
import { installMiniDom } from "./helpers/mini-dom";

function v4(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`,
  };
}

function v6(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: "ffff:ffff:ffff:ffff::",
    family: "IPv6",
    mac: "00:00:00:00:00:00",
    scopeid: 0,
    internal,
    cidr: `${address}/64`,
  };
}

const activeManagers: DemoShareManager[] = [];
function track(mgr: DemoShareManager): DemoShareManager {
  activeManagers.push(mgr);
  return mgr;
}

afterEach(() => {
  while (activeManagers.length) {
    activeManagers.pop()!.stop();
  }
});

describe("detectLanIpv4 & duration clamping", () => {
  test("prioritizes RFC1918 (192.168/16 > 10/8 > 172.16/12) and excludes loopback, link-local, and Tailscale CGNAT", () => {
    const mixed: NetworkInterfaceMap = {
      lo0: [v4("127.0.0.1", true), v6("::1", true)],
      utun3: [v4("100.64.12.34"), v4("100.127.255.254")],
      en2: [v4("169.254.10.20")],
      en1: [v4("172.16.4.5"), v4("10.0.2.15")],
      en0: [v6("fe80::1"), v4("192.168.1.42")],
    };
    expect(detectLanIpv4(mixed)).toBe("192.168.1.42");

    // 10/8 beats 172.16/12
    expect(detectLanIpv4({ en0: [v4("172.20.0.8")], en1: [v4("10.0.0.9")] })).toBe("10.0.0.9");

    // 172.16/12 valid range vs outside range (172.32.x.x is public, excluded)
    expect(detectLanIpv4({ en0: [v4("172.32.0.1"), v4("172.31.255.2")] })).toBe("172.31.255.2");

    // Physical Wi-Fi interface beats virtual bridge/docker RFC1918
    expect(detectLanIpv4({ bridge100: [v4("192.168.64.1")], en0: [v4("10.0.1.25")] })).toBe("10.0.1.25");

    // Only loopback, link-local, Tailscale CGNAT (100.64.0.0/10), and public IPs -> null
    expect(
      detectLanIpv4({
        lo0: [v4("127.0.0.1", true)],
        utun4: [v4("100.64.0.1"), v4("100.100.100.100"), v4("100.127.255.254")],
        en0: [v4("169.254.1.2"), v4("198.51.100.7")],
      }),
    ).toBeNull();
  });

  test("clampDemoShareMinutes clamps to 1..60 with default 30", () => {
    expect(clampDemoShareMinutes(undefined)).toBe(30);
    expect(clampDemoShareMinutes(Number.NaN)).toBe(30);
    expect(clampDemoShareMinutes(0)).toBe(1);
    expect(clampDemoShareMinutes(-15)).toBe(1);
    expect(clampDemoShareMinutes(1)).toBe(1);
    expect(clampDemoShareMinutes(30)).toBe(30);
    expect(clampDemoShareMinutes(60)).toBe(60);
    expect(clampDemoShareMinutes(180)).toBe(60);
  });
});

describe("DemoShareManager isolation & lifecycle", () => {
  for (const options of [{}, { loopbackOnly: false }]) {
    test(`guest sharing requests the default LAN listener with ${JSON.stringify(options)}`, () => {
      const serve = spyOn(Bun, "serve").mockReturnValue({ port: 4179, stop() {} } as ReturnType<typeof Bun.serve>);
      try {
        const mgr = track(new DemoShareManager({
          ...options, getInterfaces: () => ({ en0: [v4("192.168.10.24")] }), registerSignals: false,
        }));
        mgr.start();
        expect(serve).toHaveBeenCalledTimes(1);
        expect(serve.mock.calls[0]![0]).toMatchObject({ hostname: "0.0.0.0", port: 4179 });
      } finally {
        serve.mockRestore();
      }
    });
  }

  test("starts isolated listener with zero Orca/Inbox/Lexicon/Media/demo-share access, falls back if port occupied, and auto-stops on expiry", async () => {
    let fakeNow = 1_700_000_000_000;
    let scheduledFn: (() => void) | null = null;
    let scheduledMs = 0;
    let cleared = false;
    const stopReasons: string[] = [];

    const lanIfaces: NetworkInterfaceMap = {
      utun4: [v4("100.90.1.5")],
      en0: [v4("192.168.10.24")],
    };

    // Occupy an ephemeral port on loopback first to verify fallback to port 0
    const blocker = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("busy") });
    try {
      const mgr = track(
        new DemoShareManager({
          loopbackOnly: true,
          getInterfaces: () => lanIfaces,
          now: () => fakeNow,
          setTimer: (fn, ms) => {
            scheduledFn = fn;
            scheduledMs = ms;
            return 123 as unknown as ReturnType<typeof setTimeout>;
          },
          clearTimer: () => {
            cleared = true;
          },
          registerSignals: false,
          onStop: (r) => stopReasons.push(r),
        }),
      );

      expect(mgr.status()).toMatchObject({
        ok: true,
        active: false,
        url: null,
        svg: null,
        expiresAt: null,
        remainingSec: 0,
        lanAvailable: true,
      });

      const started = mgr.start({ port: blocker.port, minutes: 90 }); // clamped to 60
      expect(started.active).toBe(true);
      expect(started.url).toMatch(/^http:\/\/192\.168\.10\.24:\d+$/);
      expect(mgr.activePort).not.toBe(blocker.port);
      expect(started.svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"');
      expect(started.expiresAt).toBe(fakeNow + 60 * 60_000);
      expect(started.remainingSec).toBe(3600);
      expect(scheduledMs).toBe(60 * 60_000);

      // Starting again while active reuses the existing listener
      const reused = mgr.start({ minutes: 5 });
      expect(reused.url).toBe(started.url);
      expect(reused.expiresAt).toBe(started.expiresAt);

      // CRITICAL isolation invariants on the isolated demo listener
      const isolatedApp = mgr.activeApp!;
      expect(isolatedApp.demoMode).toBe(true);
      expect(isolatedApp.inbox).toBeNull();
      expect(isolatedApp.lexicon).toBeNull();
      expect(isolatedApp.demoShare).toBeNull();
      expect(isolatedApp.providers).toEqual({ orca: false, inbox: false });

      const demoBase = `http://127.0.0.1:${mgr.activePort}`;
      const healthRes = await fetch(`${demoBase}/api/health`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        ok: boolean;
        demoMode: boolean;
        liveEnabled: boolean;
        providers: { orca: boolean; inbox: boolean };
      };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.demoMode).toBe(true);
      expect(healthJson.liveEnabled).toBe(false);
      expect(healthJson.providers).toEqual({ orca: false, inbox: false });

      // Serves sample demo cards cleanly without touching Orca or Inbox
      const queueRes = await fetch(`${demoBase}/api/queue`);
      expect(queueRes.status).toBe(200);
      const queueJson = (await queueRes.json()) as { cards: unknown[] };
      expect(queueJson.cards.length).toBeGreaterThan(0);

      // Host allowlist accepts the LAN IP:port and rejects untrusted Host headers
      const lanHostRes = await isolatedApp.fetch(
        new Request(`http://192.168.10.24:${mgr.activePort}/api/health`, {
          headers: { host: `192.168.10.24:${mgr.activePort}` },
        }),
      );
      expect(lanHostRes.status).toBe(200);
      const badHostRes = await isolatedApp.fetch(
        new Request("http://evil.example/api/health", { headers: { host: "evil.example" } }),
      );
      expect(badHostRes.status).toBe(403);

      // Zero access to Inbox, MCP, host media, or /api/demo-share/* controls on demo listener
      const inboxRes = await fetch(`${demoBase}/api/inbox/asks`);
      expect(inboxRes.status).toBe(403);
      const mcpRes = await fetch(`${demoBase}/mcp`, { method: "POST" });
      expect(mcpRes.status).toBe(403);
      expect(isolatedApp.registry.register("/etc/hosts")).toBeNull();

      for (const [method, path] of [
        ["GET", "/api/demo-share/status"],
        ["POST", "/api/demo-share/start"],
        ["POST", "/api/demo-share/stop"],
      ] as const) {
        const ctrlRes = await isolatedApp.fetch(
          new Request(`http://127.0.0.1:${mgr.activePort}${path}`, {
            method,
            headers: {
              host: `127.0.0.1:${mgr.activePort}`,
              origin: `http://127.0.0.1:${mgr.activePort}`,
              "x-swipedeck-token": isolatedApp.token,
              "content-type": "application/json",
            },
            body: method === "POST" ? "{}" : undefined,
          }),
        );
        expect(ctrlRes.status).toBe(403);
        const ctrlJson = (await ctrlRes.json()) as { code: string };
        expect(ctrlJson.code).toBe("demo_share_disabled");
      }

      // Advance clock and fire auto-stop timer
      fakeNow += 60 * 60_000;
      expect(scheduledFn).not.toBeNull();
      scheduledFn!();
      expect(cleared).toBe(true);
      expect(stopReasons).toEqual(["expired"]);
      expect(mgr.status().active).toBe(false);
    } finally {
      blocker.stop(true);
    }
  });

  test("handles SIGINT/SIGTERM separately, detaches both listeners on signal, and re-signals only when no other listener remains", () => {
    const lanIfaces: NetworkInterfaceMap = { en0: [v4("192.168.10.24")] };
    const reSignaled: NodeJS.Signals[] = [];
    const stopReasons: string[] = [];

    // Case 1: no other SIGTERM listeners -> stopInternal("signal") detaches both and re-signals SIGTERM
    const existingSigterm = process.listeners("SIGTERM") as (() => void)[];
    const existingSigint = process.listeners("SIGINT") as (() => void)[];
    try {
      const mgr = track(
        new DemoShareManager({
          loopbackOnly: true,
          getInterfaces: () => lanIfaces,
          registerSignals: true,
          reSignal: (sig) => reSignaled.push(sig),
          onStop: (r) => stopReasons.push(r),
        }),
      );
      mgr.start({ port: 0, minutes: 5 });
      expect(process.listenerCount("SIGINT")).toBe(existingSigint.length + 1);
      expect(process.listenerCount("SIGTERM")).toBe(existingSigterm.length + 1);

      // Invoke the newly attached SIGTERM handler directly without sending a real OS signal
      const addedSigterm = (process.listeners("SIGTERM") as (() => void)[]).find((fn) => !existingSigterm.includes(fn));
      expect(addedSigterm).toBeDefined();
      addedSigterm!();

      expect(mgr.status().active).toBe(false);
      expect(stopReasons).toEqual(["signal"]);
      expect(process.listenerCount("SIGINT")).toBe(existingSigint.length);
      expect(process.listenerCount("SIGTERM")).toBe(existingSigterm.length);
      expect(reSignaled).toEqual(existingSigterm.length === 0 ? ["SIGTERM"] : []);

      // Case 2: another SIGINT listener is registered -> does NOT re-signal
      const otherListener = () => {};
      process.on("SIGINT", otherListener);
      try {
        reSignaled.length = 0;
        mgr.start({ port: 0, minutes: 5 });
        const addedSigint = (process.listeners("SIGINT") as (() => void)[]).find(
          (fn) => fn !== otherListener && !existingSigint.includes(fn),
        );
        expect(addedSigint).toBeDefined();
        addedSigint!();

        expect(mgr.status().active).toBe(false);
        expect(reSignaled).toEqual([]);
        expect(process.listenerCount("SIGINT")).toBe(existingSigint.length + 1);
        expect(process.listenerCount("SIGTERM")).toBe(existingSigterm.length);
      } finally {
        process.off("SIGINT", otherListener);
      }
    } finally {
      // Nothing to restore beyond afterEach stop()
    }
  });
});

describe("Live server /api/demo-share/* endpoints & swipedeck demo-share CLI", () => {
  test("live server enforces guardRequest (Host/Origin/CSRF) and runs start/status/stop cleanly; demoMode returns 403", async () => {
    const lanIfaces: NetworkInterfaceMap = { en0: [v4("192.168.50.12")] };
    const liveApp = createApp({
      providers: "inbox",
      inboxStorePath: null,
      historyStorePath: null,
      lexiconPath: null,
      allowedHosts: buildAllowedHosts(""),
      demoShareOptions: { loopbackOnly: true, getInterfaces: () => lanIfaces, registerSignals: false },
    });

    try {
      const base = "http://127.0.0.1:4177";
      const csrfHeaders = {
        host: "127.0.0.1:4177",
        origin: base,
        "x-swipedeck-token": liveApp.token,
        "content-type": "application/json",
      };

      // POST without CSRF token -> 403 csrf
      const noCsrf = await liveApp.fetch(
        new Request(`${base}/api/demo-share/start`, {
          method: "POST",
          headers: { host: "127.0.0.1:4177", origin: base, "content-type": "application/json" },
          body: "{}",
        }),
      );
      expect(noCsrf.status).toBe(403);
      expect(((await noCsrf.json()) as { code: string }).code).toBe("csrf");

      // Cross-origin POST -> 403 bad_origin
      const badOrigin = await liveApp.fetch(
        new Request(`${base}/api/demo-share/start`, {
          method: "POST",
          headers: { ...csrfHeaders, origin: "https://evil.example" },
          body: "{}",
        }),
      );
      expect(badOrigin.status).toBe(403);
      expect(((await badOrigin.json()) as { code: string }).code).toBe("bad_origin");

      // GET status initially inactive
      const st0 = await liveApp.fetch(new Request(`${base}/api/demo-share/status`, { headers: { host: "127.0.0.1:4177" } }));
      expect(st0.status).toBe(200);
      expect((await st0.json()) as DemoShareStatusResponse).toMatchObject({ ok: true, active: false, lanAvailable: true });

      // POST start -> active with LAN URL & SVG
      const startRes = await liveApp.fetch(
        new Request(`${base}/api/demo-share/start`, {
          method: "POST",
          headers: csrfHeaders,
          body: JSON.stringify({ minutes: 15 }),
        }),
      );
      expect(startRes.status).toBe(200);
      const startJson = (await startRes.json()) as DemoShareStatusResponse;
      expect(startJson.ok).toBe(true);
      expect(startJson.active).toBe(true);
      expect(startJson.url).toMatch(/^http:\/\/192\.168\.50\.12:\d+$/);
      expect(startJson.svg).toContain("<svg");
      expect(startJson.remainingSec).toBeGreaterThan(800);
      expect(startJson.remainingSec).toBeLessThanOrEqual(900);

      // POST stop -> inactive
      const stopRes = await liveApp.fetch(
        new Request(`${base}/api/demo-share/stop`, {
          method: "POST",
          headers: csrfHeaders,
          body: "{}",
        }),
      );
      expect(stopRes.status).toBe(200);
      expect(await stopRes.json()).toEqual({ ok: true, active: false });
    } finally {
      liveApp.demoShare?.stop();
    }

    // Main server in demoMode: true MUST return 403 on all /api/demo-share/* endpoints
    const demoMain = createApp({ demoMode: true, allowedHosts: buildAllowedHosts("") });
    for (const [method, path] of [
      ["GET", "/api/demo-share/status"],
      ["POST", "/api/demo-share/start"],
      ["POST", "/api/demo-share/stop"],
    ] as const) {
      const r = await demoMain.fetch(
        new Request(`http://127.0.0.1:4177${path}`, {
          method,
          headers: {
            host: "127.0.0.1:4177",
            origin: "http://127.0.0.1:4177",
            "x-swipedeck-token": demoMain.token,
            "content-type": "application/json",
          },
          body: method === "POST" ? "{}" : undefined,
        }),
      );
      expect(r.status).toBe(403);
      expect(((await r.json()) as { code: string }).code).toBe("demo_share_disabled");
    }

    // Live server without RFC1918 LAN IP returns lanAvailable: false and 503 lan_unavailable on start
    const noLanApp = createApp({
      providers: "inbox",
      inboxStorePath: null,
      historyStorePath: null,
      lexiconPath: null,
      allowedHosts: buildAllowedHosts(""),
      demoShareOptions: { loopbackOnly: true, getInterfaces: () => ({ lo0: [v4("127.0.0.1", true)], utun0: [v4("100.64.1.2")] }), registerSignals: false },
    });
    const noLanStatus = await noLanApp.fetch(
      new Request("http://127.0.0.1:4177/api/demo-share/status", { headers: { host: "127.0.0.1:4177" } }),
    );
    expect(noLanStatus.status).toBe(200);
    expect(((await noLanStatus.json()) as DemoShareStatusResponse).lanAvailable).toBe(false);
    const noLanStart = await noLanApp.fetch(
      new Request("http://127.0.0.1:4177/api/demo-share/start", {
        method: "POST",
        headers: {
          host: "127.0.0.1:4177",
          origin: "http://127.0.0.1:4177",
          "x-swipedeck-token": noLanApp.token,
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );
    expect(noLanStart.status).toBe(503);
    expect(((await noLanStart.json()) as { code: string }).code).toBe("lan_unavailable");
  });

  test("swipedeck demo-share CLI prints origin URL, isolation note, timer, terminal QR and stops cleanly", async () => {
    const out: string[] = [];
    const errs: string[] = [];
    const code = await runDemoShare(
      { port: "0", minutes: "15" },
      (l) => out.push(l),
      (l) => errs.push(l),
      {
        managerOptions: {
          loopbackOnly: true,
          getInterfaces: () => ({ en0: [v4("192.168.10.24")] }),
          registerSignals: false,
        },
        onStarted: (mgr) => {
          setTimeout(() => mgr.stop(), 10);
        },
      },
    );
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    const text = out.join("\n");
    expect(text).toMatch(/http:\/\/192\.168\.10\.24:\d+/);
    expect(text).toContain("Isolated guest demo");
    expect(text).toContain("Auto-stops in 15 min");
    expect(text).toContain("█");
    expect(text).toContain("Guest demo share stopped.");

    // Invalid flags return exit code 2
    const badErrs: string[] = [];
    expect(await runDemoShare({ port: "99999" }, () => {}, (l) => badErrs.push(l))).toBe(2);
    expect(badErrs.join("\n")).toContain("--port");
  });
});

describe("Settings QR guest demo tab visibility & request guard (#542 / #658)", () => {
  afterEach(() => {
    setDemoModeForTests(undefined);
  });

  function mountQrDom() {
    const dom = installMiniDom();
    const doc = dom.document;
    const mk = (tag: string, id: string, attrs: Record<string, string> = {}) => {
      const el = doc.createElement(tag);
      el.id = id;
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      return el;
    };
    const root = mk("div", "qrGuideBody");
    const tabs = mk("div", "qrTabs", { role: "tablist" });
    const tabLive = mk("button", "qrTabLive", { role: "tab", "aria-selected": "true", "data-qr-tab": "live" });
    const tabDemo = mk("button", "qrTabDemo", { role: "tab", "aria-selected": "false", "data-qr-tab": "demo" });
    tabs.appendChild(tabLive);
    tabs.appendChild(tabDemo);

    const panelLive = mk("div", "qrPanelLive", { role: "tabpanel" });
    panelLive.appendChild(mk("div", "settingsQrSvg"));
    panelLive.appendChild(mk("code", "settingsQrUrl"));

    const panelDemo = mk("div", "qrPanelDemo", { role: "tabpanel" });
    panelDemo.hidden = true;
    const demoIdle = mk("div", "qrDemoIdle");
    demoIdle.appendChild(mk("button", "qrDemoStartBtn"));
    demoIdle.appendChild(mk("p", "qrDemoError"));
    const demoActive = mk("div", "qrDemoActive");
    demoActive.hidden = true;
    demoActive.appendChild(mk("div", "qrDemoSvg"));
    demoActive.appendChild(mk("code", "qrDemoUrl"));
    demoActive.appendChild(mk("span", "qrDemoRemaining"));
    demoActive.appendChild(mk("button", "qrDemoStopBtn"));
    panelDemo.appendChild(demoIdle);
    panelDemo.appendChild(demoActive);

    root.appendChild(tabs);
    root.appendChild(panelLive);
    root.appendChild(panelDemo);
    doc.body.appendChild(root);
    return { dom, tabs, tabLive, tabDemo, panelLive, panelDemo };
  }

  test("demoMode=true hides guest demo tab and switcher and never calls /api/demo-share/status", async () => {
    const { dom, tabs, tabDemo, panelLive, panelDemo } = mountQrDom();
    const demoApp = createApp({ demoMode: true, allowedHosts: buildAllowedHosts("") });
    const calls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return demoApp.fetch(new Request(`http://127.0.0.1:4177${url}`, { ...init, headers: { host: "127.0.0.1:4177" } }));
    }) as typeof fetch;

    try {
      syncQrDemoVisibility(true);
      expect(tabs.hidden).toBe(true);
      expect(tabDemo.hidden).toBe(true);
      expect(panelDemo.hidden).toBe(true);
      expect(panelLive.hidden).toBe(false);

      // Even if a caller asks for the "demo" tab, demoMode forces "live" and skips /api/demo-share/*
      selectQrTab("demo", { fetchData: true, demoMode: true });
      await new Promise((r) => setTimeout(r, 20));
      expect(tabs.hidden).toBe(true);
      expect(tabDemo.hidden).toBe(true);
      expect(panelDemo.hidden).toBe(true);
      expect(panelLive.hidden).toBe(false);
      expect(calls.filter((u) => u.includes("/api/demo-share"))).toEqual([]);
      expect(calls.some((u) => u.includes("/api/connect-qr"))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      dom.restore();
    }
  });

  test("demoMode=false keeps both tabs visible and fetches /api/demo-share/status with HTTP 200", async () => {
    const { dom, tabs, tabDemo, panelLive, panelDemo } = mountQrDom();
    const lanIfaces: NetworkInterfaceMap = { en0: [v4("192.168.50.12")] };
    const liveApp = createApp({
      providers: "inbox",
      inboxStorePath: null,
      historyStorePath: null,
      lexiconPath: null,
      allowedHosts: buildAllowedHosts(""),
      demoShareOptions: { loopbackOnly: true, getInterfaces: () => lanIfaces, registerSignals: false },
    });
    const responses: Array<{ url: string; status: number }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const res = await liveApp.fetch(new Request(`http://127.0.0.1:4177${url}`, { ...init, headers: { host: "127.0.0.1:4177" } }));
      responses.push({ url, status: res.status });
      return res;
    }) as typeof fetch;

    try {
      syncQrDemoVisibility(false);
      expect(tabs.hidden).toBe(false);
      expect(tabDemo.hidden).toBe(false);
      expect(panelLive.hidden).toBe(false);
      expect(panelDemo.hidden).toBe(true);

      selectQrTab("demo", { fetchData: true, demoMode: false });
      await new Promise((r) => setTimeout(r, 20));
      expect(tabs.hidden).toBe(false);
      expect(tabDemo.hidden).toBe(false);
      expect(panelLive.hidden).toBe(true);
      expect(panelDemo.hidden).toBe(false);
      expect(responses.some((r) => r.url === "/api/demo-share/status" && r.status === 200)).toBe(true);
    } finally {
      liveApp.demoShare?.stop();
      globalThis.fetch = origFetch;
      dom.restore();
    }
  });

  test("unconfirmed startup mode hides guest demo tab and switcher until live health confirms demoMode=false", async () => {
    const { dom, tabs, tabDemo, panelLive, panelDemo } = mountQrDom();
    const calls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return new Response(JSON.stringify({ ok: true, url: "http://127.0.0.1:4177", svg: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>", reachability: "local_only" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    try {
      setDemoModeForTests(() => null);
      syncQrDemoVisibility();
      expect(tabs.hidden).toBe(true);
      expect(tabDemo.hidden).toBe(true);
      expect(panelDemo.hidden).toBe(true);
      expect(panelLive.hidden).toBe(false);

      // Before /api/health confirms live mode, requesting the demo tab stays fail-closed
      selectQrTab("demo", { fetchData: true });
      await new Promise((r) => setTimeout(r, 20));
      expect(tabs.hidden).toBe(true);
      expect(tabDemo.hidden).toBe(true);
      expect(panelDemo.hidden).toBe(true);
      expect(panelLive.hidden).toBe(false);
      expect(calls.filter((u) => u.includes("/api/demo-share"))).toEqual([]);

      // Once /api/health confirms demoMode=false, the 2-tab switcher becomes visible
      reconcileWebPush({ ok: true, demoMode: false } as HealthResponse);
      expect(tabs.hidden).toBe(false);
      expect(tabDemo.hidden).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
      dom.restore();
    }
  });

  for (const health of [{ ok: true }, { ok: true, demoMode: null }, { ok: true, demoMode: "false" }]) {
    test(`invalid health ${JSON.stringify(health)} blocks QR sharing even after live mode`, async () => {
      const { dom, tabs, tabDemo } = mountQrDom();
      const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
      try {
        reconcileWebPush({ ok: true, demoMode: false });
        expect(tabs.hidden).toBe(false);
        reconcileWebPush(health);
        await loadDemoShareStatus();
        expect(tabs.hidden).toBe(true);
        expect(tabDemo.hidden).toBe(true);
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        fetch.mockRestore();
        dom.restore();
      }
    });
  }

  for (const [scenario, mode, openBeforeHealth, expected] of [
    ["unconfirmed", null, true, 0],
    ["demo confirmed while open", true, true, 0],
    ["opened in demo", true, false, 0],
    ["live confirmed while open", false, true, 1],
    ["opened after live confirmation", false, false, 1],
  ] as const) {
    test(`settings token list: ${scenario}`, async () => {
      const { dom } = mountQrDom();
      const sheet = dom.document.createElement("div");
      sheet.id = "settingsBackdrop";
      sheet.hidden = !openBeforeHealth;
      dom.document.body.appendChild(sheet);
      const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true, tokens: [] }));
      const opened: Promise<unknown>[] = [];
      try {
        setDemoModeForTests(() => null, () => opened.push(fetchAgentTokens()));
        if (openBeforeHealth) syncLiveSettings();
        expect(opened).toHaveLength(0);
        reconcileWebPush({ ok: true, demoMode: mode });
        if (!openBeforeHealth) {
          expect(opened).toHaveLength(0);
          sheet.hidden = false;
          syncLiveSettings();
        }
        reconcileWebPush({ ok: true, demoMode: mode });
        await Promise.all(opened);
        expect(opened).toHaveLength(expected);
        expect(fetch).toHaveBeenCalledTimes(expected);
        if (expected) expect(fetch).toHaveBeenCalledWith("/api/agent-tokens", expect.objectContaining({ method: "GET" }));
      } finally {
        fetch.mockRestore();
        dom.restore();
      }
    });
  }

  test("loadDemoShareStatus skips fetch when isDemo returns true", async () => {
    const { dom } = mountQrDom();
    const calls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    try {
      setDemoModeForTests(() => true);
      await loadDemoShareStatus();
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = origFetch;
      dom.restore();
    }
  });

  test("loadDemoShareStatus skips fetch before initial health confirms server mode", async () => {
    const { dom } = mountQrDom();
    const calls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    try {
      setDemoModeForTests(() => null);
      await loadDemoShareStatus();
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = origFetch;
      dom.restore();
    }
  });

  test("loadDemoShareStatus fetches /api/demo-share/status when live mode (demoMode=false) is confirmed", async () => {
    const { dom } = mountQrDom();
    const calls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      const body: DemoShareStatusResponse = {
        ok: true,
        active: false,
        url: null,
        svg: null,
        expiresAt: null,
        remainingSec: 0,
        lanAvailable: true,
        note: "",
      };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    try {
      setDemoModeForTests(() => null);
      reconcileWebPush({ ok: true, demoMode: false } as HealthResponse);
      await loadDemoShareStatus();
      expect(calls).toEqual(["/api/demo-share/status"]);
    } finally {
      globalThis.fetch = origFetch;
      dom.restore();
    }
  });

  test("server-side GET /api/demo-share/status in demoMode=true still returns HTTP 403 demo_share_disabled", async () => {
    const demoApp = createApp({ demoMode: true, allowedHosts: buildAllowedHosts("") });
    const res = await demoApp.fetch(
      new Request("http://127.0.0.1:4177/api/demo-share/status", { headers: { host: "127.0.0.1:4177" } }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()) as { code: string }).toMatchObject({ code: "demo_share_disabled" });
  });
});
