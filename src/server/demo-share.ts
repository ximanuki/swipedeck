// Strictly isolated 30-minute LAN Guest Demo Share listener.
//
// Security isolation invariants:
// - Binds a dedicated Bun.serve listener on 0.0.0.0 backed by an isolated demo-only App instance:
//     demoMode: true, liveEnabled: false, inboxStorePath: null, historyStorePath: null,
//     lexiconPath: null, mediaPolicy: { roots: [], denied: [] }, isolated empty BotAvatars,
//     disabled throwing Orca runner, publicUrl: null, demoShareEnabled: false.
// - ZERO access to Orca CLI, Inbox, Bearer token, real LEXICON.md, history.json, ~/.orca/bots,
//   or SWIPEDECK_MEDIA_ROOTS.
// - /api/demo-share/* returns 403 on the demo listener itself AND whenever a server runs with demoMode: true.
// - Auto-stops on timer expiry, explicit stop(), and SIGTERM / SIGINT.

import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type { DemoShareStatusResponse, DemoShareStopResponse } from "../shared/types";
import { renderQrSvg } from "../shared/qr";
import { BotAvatars } from "./bot-avatars";
import { createApp, type App } from "./index";
import type { Runner } from "./orca-adapter";
import { DispatchError } from "./orca-adapter";
import { isTailscaleCgnatIpv4, normalizeAllowedHosts, parseIpv4Octets } from "./security";

export const DEFAULT_DEMO_SHARE_PORT = 4179;
export const DEFAULT_DEMO_SHARE_MINUTES = 30;
export const MIN_DEMO_SHARE_MINUTES = 1;
export const MAX_DEMO_SHARE_MINUTES = 60;
export const DEMO_SHARE_NOTE = "Isolated guest demo only — no live bots, inbox, lexicon, or tokens";

export type NetworkInterfaceMap = NodeJS.Dict<NetworkInterfaceInfo[]>;

const VIRTUAL_IFACE_RE = /^(?:utun|tun|tap|tailscale|wg|awdl|llw|bridge|docker|br-|veth|vmnet|virbr|vboxnet|lo)/i;

/**
 * Classifies an IPv4 address into RFC1918 LAN priority tiers, or null if excluded/non-RFC1918.
 * Explicitly excludes loopback (127.*), link-local (169.254.*), and Tailscale CGNAT (100.64.0.0/10).
 */
function rfc1918Tier(address: string): number | null {
  const octets = parseIpv4Octets(address);
  if (!octets) return null;
  const [a, b] = octets;
  // Explicitly reject loopback, link-local, Tailscale CGNAT, unspecified, and multicast/reserved.
  if (a === 0 || a === 127 || a >= 224) return null;
  if (a === 169 && b === 254) return null;
  if (isTailscaleCgnatIpv4(address)) return null;
  // Prioritize RFC1918 private LAN IPv4 ranges.
  if (a === 192 && b === 168) return 0;
  if (a === 10) return 1;
  if (a === 172 && b >= 16 && b <= 31) return 2;
  return null;
}

/**
 * Detects the best private RFC1918 LAN IPv4 address reachable by phones on the same home Wi-Fi
 * without Tailscale. Excludes loopback (127.*), link-local (169.254.*), and Tailscale CGNAT (100.64.0.0/10).
 */
export function detectLanIpv4(interfaces: NetworkInterfaceMap = networkInterfaces()): string | null {
  let best: { address: string; score: number } | null = null;
  for (const [ifName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const isVirtual = VIRTUAL_IFACE_RE.test(ifName);
    for (const info of entries) {
      if (!info || info.internal) continue;
      if (info.family !== "IPv4" && (info.family as unknown) !== 4) continue;
      const tier = rfc1918Tier(info.address);
      if (tier === null) continue;
      const score = (isVirtual ? 10 : 0) + tier;
      if (!best || score < best.score) {
        best = { address: info.address, score };
      }
    }
  }
  return best?.address ?? null;
}

/** Clamps demo-share duration in minutes to [1, 60], defaulting to 30 for missing/non-finite input. */
export function clampDemoShareMinutes(minutes?: number): number {
  if (minutes === undefined || !Number.isFinite(minutes)) return DEFAULT_DEMO_SHARE_MINUTES;
  return Math.min(MAX_DEMO_SHARE_MINUTES, Math.max(MIN_DEMO_SHARE_MINUTES, Math.round(minutes)));
}

export interface DemoShareStartOptions {
  minutes?: number;
  port?: number;
}

export interface DemoShareManagerOptions {
  /** Exercise guest sharing locally without opening the LAN listener. */
  loopbackOnly?: boolean;
  getInterfaces?: () => NetworkInterfaceMap;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
  publicDir?: string;
  log?: (msg: string) => void;
  registerSignals?: boolean;
  reSignal?: (sig: NodeJS.Signals) => void;
  onStop?: (reason: "manual" | "expired" | "signal") => void;
}

const DISABLED_DEMO_RUNNER: Runner = async () => {
  throw new Error("Orca CLI is disabled in guest demo mode");
};

export class DemoShareManager {
  private readonly loopbackOnly: boolean;
  private readonly getInterfaces: () => NetworkInterfaceMap;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (id: ReturnType<typeof setTimeout>) => void;
  private readonly publicDir?: string;
  private readonly log: (msg: string) => void;
  private readonly registerSignals: boolean;
  private readonly reSignal: (sig: NodeJS.Signals) => void;
  private readonly onStop?: (reason: "manual" | "expired" | "signal") => void;

  private server: ReturnType<typeof Bun.serve> | null = null;
  private app: App | null = null;
  private url: string | null = null;
  private svg: string | null = null;
  private expiresAt: number | null = null;
  private port: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private signalHandlers: Partial<Record<"SIGINT" | "SIGTERM", () => void>> | null = null;

  constructor(opts: DemoShareManagerOptions = {}) {
    this.loopbackOnly = opts.loopbackOnly ?? false;
    this.getInterfaces = opts.getInterfaces ?? (() => networkInterfaces());
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id));
    this.publicDir = opts.publicDir;
    this.log = opts.log ?? (() => {});
    this.registerSignals = opts.registerSignals ?? true;
    this.reSignal = opts.reSignal ?? ((sig) => process.kill(process.pid, sig));
    this.onStop = opts.onStop;
  }

  /** Exposed for unit tests to inspect the isolated demo App directly. */
  get activeApp(): App | null {
    return this.app;
  }

  /** Exposed for tests / CLI to inspect the bound listener port. */
  get activePort(): number | null {
    return this.port;
  }

  private detachSignals(): void {
    if (!this.signalHandlers) return;
    if (this.signalHandlers.SIGINT) process.off("SIGINT", this.signalHandlers.SIGINT);
    if (this.signalHandlers.SIGTERM) process.off("SIGTERM", this.signalHandlers.SIGTERM);
    this.signalHandlers = null;
  }

  private attachSignals(): void {
    if (!this.registerSignals || this.signalHandlers) return;
    const makeHandler = (sig: "SIGINT" | "SIGTERM") => () => {
      this.stopInternal("signal");
      if (process.listenerCount(sig) === 0) {
        this.reSignal(sig);
      }
    };
    const onSigint = makeHandler("SIGINT");
    const onSigterm = makeHandler("SIGTERM");
    this.signalHandlers = { SIGINT: onSigint, SIGTERM: onSigterm };
    process.once("SIGINT", onSigint);
    process.once("SIGTERM", onSigterm);
  }

  private stopInternal(reason: "manual" | "expired" | "signal"): DemoShareStopResponse {
    const wasActive = this.server !== null;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.detachSignals();
    if (this.server) {
      try {
        this.server.stop(true);
      } catch {
        /* ignore stop errors */
      }
      this.server = null;
    }
    this.app = null;
    this.url = null;
    this.svg = null;
    this.expiresAt = null;
    this.port = null;
    if (wasActive) {
      this.log(`[demo-share] stopped (${reason})`);
      this.onStop?.(reason);
    }
    return { ok: true, active: false };
  }

  status(): DemoShareStatusResponse {
    if (this.server && this.expiresAt !== null && this.now() >= this.expiresAt) {
      this.stopInternal("expired");
    }
    if (this.server && this.url && this.svg && this.expiresAt !== null) {
      const remainingSec = Math.max(0, Math.ceil((this.expiresAt - this.now()) / 1000));
      return {
        ok: true,
        active: true,
        url: this.url,
        svg: this.svg,
        expiresAt: this.expiresAt,
        remainingSec,
        lanAvailable: true,
        note: DEMO_SHARE_NOTE,
      };
    }
    return {
      ok: true,
      active: false,
      url: null,
      svg: null,
      expiresAt: null,
      remainingSec: 0,
      lanAvailable: detectLanIpv4(this.getInterfaces()) !== null,
      note: DEMO_SHARE_NOTE,
    };
  }

  start(opts: DemoShareStartOptions = {}): DemoShareStatusResponse {
    const current = this.status();
    if (current.active) return current;

    const minutes = clampDemoShareMinutes(opts.minutes);
    const requestedPort =
      opts.port !== undefined && Number.isInteger(opts.port) && opts.port >= 0 && opts.port <= 65535
        ? opts.port
        : this.loopbackOnly ? 0 : DEFAULT_DEMO_SHARE_PORT;

    const lanIp = detectLanIpv4(this.getInterfaces());
    if (!lanIp) {
      throw new DispatchError(
        "lan_unavailable",
        "No private LAN IPv4 address (Wi-Fi / Ethernet) was detected on this machine",
        503,
      );
    }

    // Build an isolated, non-live demo App with zero access to Orca, Inbox, real LEXICON.md,
    // history.json, ~/.orca/bots, SWIPEDECK_MEDIA_ROOTS, or /api/demo-share/* controls.
    let demoApp: App | null = null;
    const bindListener = (port: number) =>
      Bun.serve({
        hostname: this.loopbackOnly ? "127.0.0.1" : "0.0.0.0",
        port,
        fetch: (req) => {
          if (!demoApp) return new Response("Service starting", { status: 503 });
          return demoApp.fetch(req);
        },
      });

    let server: ReturnType<typeof Bun.serve>;
    try {
      server = bindListener(requestedPort);
    } catch {
      if (requestedPort === 0) throw new DispatchError("demo_share_bind_failed", "Could not bind guest demo listener", 500);
      server = bindListener(0);
    }

    const actualPort = server.port;
    if (typeof actualPort !== "number" || actualPort <= 0) {
      server.stop(true);
      throw new DispatchError("demo_share_bind_failed", "Could not determine guest demo listener port", 500);
    }
    const allowedHosts = normalizeAllowedHosts([lanIp, `${lanIp}:${actualPort}`, "127.0.0.1", "localhost"]);
    try {
      demoApp = createApp({
        publicDir: this.publicDir,
        demoMode: true,
        liveEnabled: false,
        inboxStorePath: null,
        historyStorePath: null,
        lexiconPath: null,
        mediaPolicy: { roots: [], denied: [] },
        botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
        runner: DISABLED_DEMO_RUNNER,
        allowedHosts,
        publicUrl: null,
        demoShareEnabled: false,
        log: this.log,
      });
    } catch (e) {
      server.stop(true);
      throw e;
    }

    const url = `http://${lanIp}:${actualPort}`;
    const svg = renderQrSvg(url);
    const durationMs = minutes * 60_000;
    const expiresAt = this.now() + durationMs;

    this.server = server;
    this.app = demoApp;
    this.url = url;
    this.svg = svg;
    this.expiresAt = expiresAt;
    this.port = actualPort;

    this.timer = this.setTimer(() => {
      this.stopInternal("expired");
    }, durationMs);
    (this.timer as { unref?: () => void }).unref?.();
    this.attachSignals();

    this.log(`[demo-share] started isolated guest demo on ${url} (${minutes} min)`);
    return this.status();
  }

  stop(): DemoShareStopResponse {
    return this.stopInternal("manual");
  }
}
