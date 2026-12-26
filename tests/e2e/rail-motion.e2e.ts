// Item #374 E2E verification: Proposal B (orthogonal solid ring + satellite dots)
// + Agent Chat top 2-state supplement bar + SSE live transitions + all 15 themes (16 variants)
// + prefers-reduced-motion + @2x visual evidence capture (.jade/rail-motion-impl-shots/).

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { surfaces } from "../../src/client/surfaces";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "rail-motion-impl-shots");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ];
  const found = candidates.find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

/** Strips ancillary PNG chunks so saved shots strictly contain IHDR, IDAT, IEND only. */
function stripPngToCoreChunks(buf: Buffer): { clean: Buffer; chunks: string[] } {
  const sig = buf.subarray(0, 8);
  expect(sig.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "valid PNG signature");
  const kept: Buffer[] = [sig];
  const chunks: string[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    const total = 12 + len;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") {
      kept.push(buf.subarray(off, off + total));
      chunks.push(type);
    }
    off += total;
    if (type === "IEND") break;
  }
  return { clean: Buffer.concat(kept), chunks };
}

function verifyCoreChunksOnly(path: string): string[] {
  const buf = readFileSync(path);
  const chunks: string[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    chunks.push(type);
    off += 12 + len;
    if (type === "IEND") break;
  }
  const forbidden = chunks.filter((c) => c !== "IHDR" && c !== "IDAT" && c !== "IEND");
  expect(forbidden.length === 0, `${path}: unexpected PNG chunks ${forbidden.join(", ")}`);
  expect(chunks[0] === "IHDR" && chunks[chunks.length - 1] === "IEND" && chunks.includes("IDAT"), `${path}: missing core PNG chunks`);
  return chunks;
}

async function signalRedShare(page: Page, path: string): Promise<number> {
  const b64 = readFileSync(path).toString("base64");
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i]!, gg = px[i + 1]!, b = px[i + 2]!;
      if (r >= 170 && r - gg >= 90 && r - b >= 90) red++;
    }
    return red / (px.length / 4);
  }, b64);
}

const shotReport: Array<{ file: string; width: number; height: number; chunks: string[]; signalRed: string }> = [];

async function captureShot(page: Page, name: string): Promise<void> {
  const path = join(SHOTS, name);
  await page.evaluate(() => document.fonts.ready);
  await sleep(160);
  const raw = await page.screenshot({ animations: "disabled" });
  const { clean } = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(path, clean);
  const chunks = verifyCoreChunksOnly(path);
  const view = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  const expectedWidth = (await page.evaluate(() => innerWidth)) * 2;
  expect(width === expectedWidth, `${name}: expected @2x width ${expectedWidth}, got ${width}`);
  const share = await signalRedShare(page, path);
  expect(share <= 0.005, `${name}: Signal-Red share ${(share * 100).toFixed(3)}% > 0.50%`);
  shotReport.push({
    file: name,
    width,
    height,
    chunks: [...new Set(chunks)],
    signalRed: `${(share * 100).toFixed(3)}%`,
  });
}

type ThemeVariant = { label: string; query: string };

const ALL_16_VARIANTS: ThemeVariant[] = [
  { label: "standard-light", query: "?demo=1&scheme=ink&mode=light" },
  { label: "standard-dark", query: "?demo=1&scheme=ink&mode=dark" },
  ...surfaces.map((s) => ({ label: s.id, query: `?demo=1&theme=${s.id}` })),
];

async function measureContrastAndRail(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;

    const toRgba = (color: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };

    const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3];
      return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
      ];
    };

    const effectiveBg = (el: Element | null): [number, number, number] => {
      const chain: Element[] = [];
      let cur: Element | null = el;
      while (cur) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      chain.reverse();
      let rgb: [number, number, number] = [255, 255, 255];
      const rootCanvas = getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim();
      if (rootCanvas) {
        const c = toRgba(rootCanvas);
        if (c[3] > 0.9) rgb = [c[0], c[1], c[2]];
      }
      for (const node of chain) {
        const bg = getComputedStyle(node).backgroundColor;
        if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") continue;
        rgb = composite(toRgba(bg), rgb);
      }
      return rgb;
    };

    const relLum = ([r, g, b]: [number, number, number]) => {
      const f = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };

    const contrast = (fgColor: string, bgRgb: [number, number, number]): number => {
      const fg = composite(toRgba(fgColor), bgRgb);
      const l1 = relLum(fg);
      const l2 = relLum(bgRgb);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const inspectBot = (name: string) => {
      const btn = document.querySelector<HTMLElement>(`[data-testid="bot-led-${name}"]`);
      if (!btn) return null;
      const bg = effectiveBg(btn);
      const arcCircle = btn.querySelector<SVGElement>(".orbit-arc-rot circle");
      const satDots = [...btn.querySelectorAll<SVGElement>(".orbit-sat-dot")];
      const arcRot = btn.querySelector<SVGElement>(".orbit-arc-rot");
      const satRot = btn.querySelector<SVGElement>(".orbit-sat-rot");
      const arcStroke = arcCircle ? getComputedStyle(arcCircle).stroke : null;
      const satFill = satDots[0] ? getComputedStyle(satDots[0]).fill : null;
      const arcAnim = arcRot ? getComputedStyle(arcRot).animationName : null;
      const satAnim = satRot ? getComputedStyle(satRot).animationName : null;
      const arcDur = arcRot ? getComputedStyle(arcRot).animationDuration : null;
      const satDur = satRot ? getComputedStyle(satRot).animationDuration : null;
      return {
        motion: btn.dataset.motion ?? null,
        workers: btn.dataset.workers ?? null,
        working: btn.dataset.working ?? null,
        ariaLabel: btn.getAttribute("aria-label") ?? "",
        hasSolidArc: !!arcCircle,
        satDotCount: satDots.length,
        arcAnim,
        satAnim,
        arcDur,
        satDur,
        arcContrast: arcStroke ? Number(contrast(arcStroke, bg).toFixed(2)) : null,
        satContrast: satFill ? Number(contrast(satFill, bg).toFixed(2)) : null,
      };
    };

    const overflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
    const ledbar = document.getElementById("ledbar");
    const ledbarRect = ledbar?.getBoundingClientRect();

    return {
      overflow,
      ledbarHeight: ledbarRect ? Math.round(ledbarRect.height) : 0,
      release: inspectBot("ReleaseBot"),
      design: inspectBot("DesignBot"),
      ops: inspectBot("OpsBot"),
      editorial: inspectBot("EditorialBot"),
    };
  });
}

async function measureChatBarContrast(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const toRgba = (color: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3];
      return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
      ];
    };
    const effectiveBg = (el: Element | null): [number, number, number] => {
      const chain: Element[] = [];
      let cur: Element | null = el;
      while (cur) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      chain.reverse();
      let rgb: [number, number, number] = [255, 255, 255];
      for (const node of chain) {
        const bg = getComputedStyle(node).backgroundColor;
        if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") continue;
        rgb = composite(toRgba(bg), rgb);
      }
      return rgb;
    };
    const relLum = ([r, g, b]: [number, number, number]) => {
      const f = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrastOf = (el: Element | null) => {
      if (!el) return null;
      const bg = effectiveBg(el);
      const fg = composite(toRgba(getComputedStyle(el).color), bg);
      const l1 = relLum(fg);
      const l2 = relLum(bg);
      return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
    };

    const bar = document.getElementById("agentWorkerBar");
    const dialog = document.getElementById("agentDialog");
    const overflow = dialog ? Math.max(0, dialog.scrollWidth - dialog.clientWidth) : 0;
    return {
      hidden: bar?.hidden ?? true,
      motion: bar?.dataset.motion ?? null,
      dialogOverflow: overflow,
      mainContrast: contrastOf(document.getElementById("agentWorkerMain")),
      subContrast: contrastOf(document.getElementById("agentWorkerSub")),
      pillContrast: contrastOf(document.getElementById("agentWorkerPill")),
      toggleContrast: contrastOf(document.getElementById("agentWorkerToggle")),
    };
  });
}

async function openContext(browser: Browser, opts: { width: number; height: number; mobile: boolean; reducedMotion?: "reduce" | "no-preference"; locale?: string }): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: opts.width, height: opts.height },
    screen: { width: opts.width, height: opts.height },
    deviceScaleFactor: 2,
    isMobile: opts.mobile,
    hasTouch: opts.mobile,
    locale: opts.locale ?? "ja-JP",
    serviceWorkers: "block",
    reducedMotion: opts.reducedMotion ?? "no-preference",
  });
}

function createMutableLiveOrca() {
  const state = {
    phase: "worker" as "idle" | "self" | "worker" | "both",
    xssWorker: false,
  };
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = {
    number: 374,
    owner: { name: "Forge" },
    title: "Rail motion status confirmation",
    status: "needs_you",
    question: {
      eventId: "evt-374",
      text: "Verify live SSE state transitions for Proposal B.",
      decisions: [
        {
          question: "Proceed with Proposal B rollout?",
          replies: [
            { label: "Approve", recommended: true },
            { label: "Hold", recommended: false },
          ],
        },
      ],
    },
  };
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({
        bots: [
          { id: "1", name: "Forge", paused: false, chats: { count: 1 } },
          { id: "2", name: "Scout", paused: false, chats: { count: 1 } },
        ],
      });
    }
    if (args[0] === "bot" && args[1] === "chats") {
      return ok({ chats: [{ id: "chat-home-1", title: "Home", home: true, closed: false, self: false }] });
    }
    if (args[0] === "agent" && args[1] === "read") {
      return ok({ state: state.phase === "self" || state.phase === "both" ? "working" : "done", entries: [] });
    }
    if (args[0] === "bot" && args[1] === "item" && args[2] === "list") {
      const bot = args[args.indexOf("--bot") + 1];
      if (bot === "Forge") return ok({ items: [item], counts: { needs_you: 1, in_progress: 0 } });
      return ok({ items: [], counts: { needs_you: 0, in_progress: 0 } });
    }
    if (args[0] === "bot" && args[1] === "item" && args[2] === "show") {
      return ok({ item, events: [] });
    }
    if (args[0] === "worktree" && args[1] === "ps") {
      const worktrees: unknown[] = [
        {
          worktreeId: "wt-forge-home",
          displayName: "Forge",
          bot: "Forge",
          botHome: true,
          isArchived: false,
          agents: [{ orcaSessionId: "s-home", state: state.phase === "self" || state.phase === "both" ? "working" : "done" }],
        },
      ];
      if (state.phase === "worker" || state.phase === "both") {
        worktrees.push(
          {
            worktreeId: "wt-forge-1",
            displayName: "qa-pass-1",
            bot: "Forge",
            botHome: false,
            isArchived: false,
            agents: [{ orcaSessionId: "s-w1", state: "working", taskTitle: state.xssWorker ? "<img src=x onerror=alert(1)> Audit #11" : "Run visual audit #11" }],
          },
          {
            worktreeId: "wt-forge-2",
            displayName: "qa-pass-2",
            bot: "Forge",
            botHome: false,
            isArchived: false,
            agents: [{ orcaSessionId: "s-w2", state: "working", taskTitle: "Verify contrast #12" }],
          },
        );
      }
      return ok({ worktrees });
    }
    if (args[0] === "bot" && args[1] === "work" && args[2] === "list") {
      return ok({ items: [] });
    }
    return { code: 2, stdout: "", stderr: "unknown" };
  };
  return { state, runner };
}

const tmp = mkdtempSync(join(tmpdir(), "swipedeck-rm-e2e-"));
mkdirSync(SHOTS, { recursive: true });

const demoSrv = startServer({
  host: "127.0.0.1",
  port: 0,
  demoMode: true,
  liveEnabled: false,
  allowedHosts: buildAllowedHosts(""),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  lexiconPath: null,
  historyStorePath: null,
  inboxStorePath: null,
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});

const liveOrca = createMutableLiveOrca();
const liveSrv = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "orca",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 300,
  runner: liveOrca.runner,
  allowedHosts: buildAllowedHosts(""),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  lexiconPath: join(tmp, "LEXICON.md"),
  historyStorePath: null,
  inboxStorePath: null,
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});

const browser = await chromium.launch({ executablePath: chromePath(), headless: true });

try {
  const demoOrigin = demoSrv.server.url.origin;
  const liveOrigin = liveSrv.server.url.origin;

  // 1. All 15 themes (16 variants): 3 states, WCAG AA >= 4.5:1 contrast, 0px overflow (393px)
  console.log("1/5 Checking all 15 themes (16 variants) for Proposal B states, WCAG AA contrast, and 0px overflow...");
  const mobileCtx = await openContext(browser, { width: 393, height: 852, mobile: true });
  const page = await mobileCtx.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  const themeMetrics: Array<{ variant: string; minRailContrast: number; minBarContrast: number; overflow: number }> = [];

  for (const variant of ALL_16_VARIANTS) {
    await page.goto(demoOrigin + variant.query, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] [data-testid=bot-led-ReleaseBot]");
    await sleep(120);

    const rail = await measureContrastAndRail(page);
    expect(rail.overflow === 0, `${variant.label}: horizontal overflow ${rail.overflow}px`);

    // ③ both: ReleaseBot
    expect(rail.release?.motion === "both", `${variant.label}: ReleaseBot should be both, got ${JSON.stringify(rail.release)}`);
    expect(rail.release?.hasSolidArc && rail.release?.satDotCount === 2, `${variant.label}: ReleaseBot needs solid arc + 2 satellites`);
    expect(rail.release?.arcDur === "2.4s" && rail.release?.satDur === "6s", `${variant.label}: ReleaseBot timing 2.4s/6s`);
    expect((rail.release?.arcContrast ?? 0) >= 4.5, `${variant.label}: ReleaseBot arc contrast ${rail.release?.arcContrast} < 4.5`);
    expect((rail.release?.satContrast ?? 0) >= 4.5, `${variant.label}: ReleaseBot sat contrast ${rail.release?.satContrast} < 4.5`);

    // ② worker-only: DesignBot
    expect(rail.design?.motion === "worker", `${variant.label}: DesignBot should be worker`);
    expect(!rail.design?.hasSolidArc && rail.design?.satDotCount === 2, `${variant.label}: DesignBot must have NO solid arc and 2 satellites`);
    expect(rail.design?.satDur === "6s", `${variant.label}: DesignBot sat timing 6s`);
    expect((rail.design?.satContrast ?? 0) >= 4.5, `${variant.label}: DesignBot sat contrast ${rail.design?.satContrast} < 4.5`);

    // ① self-only: OpsBot
    expect(rail.ops?.motion === "self", `${variant.label}: OpsBot should be self`);
    expect(rail.ops?.hasSolidArc && rail.ops?.satDotCount === 0, `${variant.label}: OpsBot must have solid arc only`);
    expect(rail.ops?.arcDur === "2.4s", `${variant.label}: OpsBot arc timing 2.4s`);
    expect((rail.ops?.arcContrast ?? 0) >= 4.5, `${variant.label}: OpsBot arc contrast ${rail.ops?.arcContrast} < 4.5`);

    // idle: EditorialBot
    expect(rail.editorial?.motion === "idle", `${variant.label}: EditorialBot should be idle`);
    expect(!rail.editorial?.hasSolidArc && rail.editorial?.satDotCount === 0, `${variant.label}: EditorialBot must have no ring`);

    // Capture Standard Light & Standard Dark mobile shots right here
    if (variant.label === "standard-light") {
      await captureShot(page, "rm01-rail-3states-mobile-light.png");
    } else if (variant.label === "standard-dark") {
      await captureShot(page, "rm02-rail-3states-mobile-dark.png");
    }

    // Check Agent Chat bar contrast on worker-only (DesignBot) + capture shot on standard-light
    await page.locator('[data-testid="bot-led-DesignBot"]').click();
    await page.waitForSelector('#agentDialog[open] [data-testid="agent-worker-bar"]:not([hidden])');
    const workerBar = await measureChatBarContrast(page);
    expect(workerBar.motion === "worker", `${variant.label}: DesignBot chat bar should be worker`);
    expect(workerBar.dialogOverflow === 0, `${variant.label}: DesignBot chat dialog overflow ${workerBar.dialogOverflow}`);
    expect((workerBar.mainContrast ?? 0) >= 4.5, `${variant.label}: worker bar main contrast ${workerBar.mainContrast} < 4.5`);
    expect((workerBar.subContrast ?? 0) >= 4.5, `${variant.label}: worker bar sub contrast ${workerBar.subContrast} < 4.5`);
    expect((workerBar.pillContrast ?? 0) >= 4.5, `${variant.label}: worker bar pill contrast ${workerBar.pillContrast} < 4.5`);
    expect((workerBar.toggleContrast ?? 0) >= 4.5, `${variant.label}: worker bar toggle contrast ${workerBar.toggleContrast} < 4.5`);

    if (variant.label === "standard-light") {
      expect((await page.locator("#agentWorkerMain").textContent())?.includes("裏でワーカー 2 件が作業中"), "worker main copy");
      expect((await page.locator("#agentWorkerSub").textContent())?.includes("Bot 本人へはすぐ話しかけられます"), "worker sub copy");
      expect((await page.locator("#agentWorkerPill").textContent()) === "すぐ会話可", "worker pill copy");
      await page.locator("#agentWorkerToggle").click();
      await page.waitForSelector('#agentWorkerList:not([hidden])');
      expect((await page.locator("#agentWorkerToggle").getAttribute("aria-expanded")) === "true", "toggle aria-expanded=true");
      expect((await page.locator("#agentWorkerList li").count()) === 2, "2 worker items shown");
      await captureShot(page, "rm03-chat-bar-worker-only-light.png");
      await page.locator("#agentWorkerToggle").click();
      await page.waitForSelector("#agentWorkerList", { state: "hidden" });
    }
    await page.locator("#agentClose").click();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // Check Agent Chat bar on both-working (ReleaseBot) + capture shot on standard-dark
    await page.locator('[data-testid="bot-led-ReleaseBot"]').click();
    await page.waitForSelector('#agentDialog[open] [data-testid="agent-worker-bar"]:not([hidden])');
    const bothBar = await measureChatBarContrast(page);
    expect(bothBar.motion === "both", `${variant.label}: ReleaseBot chat bar should be both`);
    expect(bothBar.dialogOverflow === 0, `${variant.label}: ReleaseBot chat dialog overflow ${bothBar.dialogOverflow}`);
    expect((bothBar.mainContrast ?? 0) >= 4.5, `${variant.label}: both bar main contrast ${bothBar.mainContrast} < 4.5`);
    expect((bothBar.subContrast ?? 0) >= 4.5, `${variant.label}: both bar sub contrast ${bothBar.subContrast} < 4.5`);
    expect((bothBar.pillContrast ?? 0) >= 4.5, `${variant.label}: both bar pill contrast ${bothBar.pillContrast} < 4.5`);

    if (variant.label === "standard-dark") {
      expect((await page.locator("#agentWorkerMain").textContent())?.includes("Bot 本人が応答中・裏でワーカー 2 件も作業中"), "both main copy");
      expect((await page.locator("#agentWorkerSub").textContent())?.includes("続けて送った指示は応答完了後に処理されます"), "both sub copy");
      expect((await page.locator("#agentWorkerPill").textContent()) === "応答中", "both pill copy");
      await captureShot(page, "rm04-chat-bar-both-working-dark.png");
    }
    await page.locator("#agentClose").click();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // Check hidden supplement bar for self-only (OpsBot) and idle (EditorialBot) on Standard Light
    if (variant.label === "standard-light") {
      for (const hiddenBot of ["OpsBot", "EditorialBot"]) {
        await page.locator(`[data-testid="bot-led-${hiddenBot}"]`).click();
        await page.waitForSelector("#agentDialog[open]");
        expect(await page.locator("#agentWorkerBar").isHidden(), `${hiddenBot}: supplement bar must be hidden`);
        await page.locator("#agentClose").click();
        await page.waitForSelector("#agentDialog", { state: "hidden" });
      }
    }

    const minRailContrast = Math.min(
      rail.release?.arcContrast ?? 99,
      rail.release?.satContrast ?? 99,
      rail.design?.satContrast ?? 99,
      rail.ops?.arcContrast ?? 99,
    );
    const minBarContrast = Math.min(
      workerBar.mainContrast ?? 99,
      workerBar.subContrast ?? 99,
      workerBar.pillContrast ?? 99,
      bothBar.mainContrast ?? 99,
      bothBar.subContrast ?? 99,
      bothBar.pillContrast ?? 99,
    );
    themeMetrics.push({ variant: variant.label, minRailContrast, minBarContrast, overflow: rail.overflow });
  }
  await mobileCtx.close();

  // 2. Compact 360px phone overflow check
  console.log("2/5 Checking 360px compact viewport overflow...");
  const compactCtx = await openContext(browser, { width: 360, height: 740, mobile: true });
  const compactPage = await compactCtx.newPage();
  await compactPage.goto(demoOrigin + "/?demo=1&scheme=ink&mode=light", { waitUntil: "domcontentloaded" });
  await compactPage.waitForSelector("body[data-ready] [data-testid=bot-led-ReleaseBot]");
  expect((await compactPage.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth))) === 0, "360px main overflow === 0");
  await compactPage.locator('[data-testid="bot-led-DesignBot"]').click();
  await compactPage.waitForSelector('#agentDialog[open] [data-testid="agent-worker-bar"]:not([hidden])');
  expect((await compactPage.evaluate(() => {
    const dlg = document.getElementById("agentDialog")!;
    return Math.max(0, dlg.scrollWidth - dlg.clientWidth);
  })) === 0, "360px agentDialog worker bar overflow === 0");
  await compactCtx.close();

  // 3. Desktop 1440x900 Light verification + shot rm05
  console.log("3/5 Checking Desktop 1440x900 Light and capturing rm05...");
  const deskCtx = await openContext(browser, { width: 1440, height: 900, mobile: false });
  const deskPage = await deskCtx.newPage();
  await deskPage.goto(demoOrigin + "/?demo=1&scheme=ink&mode=light", { waitUntil: "domcontentloaded" });
  await deskPage.waitForSelector("body[data-ready] [data-testid=bot-led-ReleaseBot]");
  const deskRail = await measureContrastAndRail(deskPage);
  expect(deskRail.overflow === 0, `1440px overflow ${deskRail.overflow}`);
  expect(deskRail.release?.motion === "both" && deskRail.design?.motion === "worker" && deskRail.ops?.motion === "self", "Desktop 3 states intact");
  const deskFaceWidths = await deskPage.evaluate(() =>
    ["ReleaseBot", "DesignBot", "OpsBot", "BuildBot"].map((n) => {
      const f = document.querySelector(`[data-testid="bot-led-${n}"] .led-face`);
      return f ? Math.round(f.getBoundingClientRect().width) : 0;
    }),
  );
  expect(deskFaceWidths.every((w) => w >= 20), `Desktop working bot rings must be visible: ${JSON.stringify(deskFaceWidths)}`);
  await captureShot(deskPage, "rm05-rail-desktop-light.png");
  await deskCtx.close();

  // 4. prefers-reduced-motion: reduce static distinguishability check
  console.log("4/5 Checking prefers-reduced-motion: reduce static distinguishability...");
  const reducedCtx = await openContext(browser, { width: 393, height: 852, mobile: true, reducedMotion: "reduce" });
  const reducedPage = await reducedCtx.newPage();
  await reducedPage.goto(demoOrigin + "/?demo=1&scheme=ink&mode=light", { waitUntil: "domcontentloaded" });
  await reducedPage.waitForSelector("body[data-ready] [data-testid=bot-led-ReleaseBot]");
  const reducedRail = await measureContrastAndRail(reducedPage);
  expect(reducedRail.release?.arcAnim === "none" && reducedRail.release?.satAnim === "none", "reduced-motion stops both animations");
  expect(reducedRail.design?.satAnim === "none" && reducedRail.design?.satDotCount === 2 && !reducedRail.design?.hasSolidArc, "reduced-motion keeps worker 2 static dots without solid ring");
  expect(reducedRail.ops?.arcAnim === "none" && reducedRail.ops?.hasSolidArc && reducedRail.ops?.satDotCount === 0, "reduced-motion keeps self static solid arc only");
  await reducedCtx.close();

  // 5. LIVE SSE real-time state transition & XSS defense while Agent Chat stays open
  console.log("5/5 Checking LIVE SSE real-time transitions & XSS safety while #agentDialog stays open...");
  const liveCtx = await openContext(browser, { width: 393, height: 852, mobile: true });
  const livePage = await liveCtx.newPage();
  liveOrca.state.phase = "worker";
  liveOrca.state.xssWorker = true;
  await livePage.goto(liveOrigin + "/?scheme=ink&mode=light", { waitUntil: "domcontentloaded" });
  await livePage.waitForSelector('body[data-ready] [data-testid="bot-led-Forge"][data-motion="worker"]');
  await livePage.locator('[data-testid="bot-led-Forge"]').click();
  await livePage.waitForSelector('#agentDialog[open] [data-testid="agent-worker-bar"][data-motion="worker"]:not([hidden])');
  // Verify XSS string rendered as inert textContent only
  await livePage.locator("#agentWorkerToggle").click();
  await livePage.waitForSelector("#agentWorkerList:not([hidden])");
  expect((await livePage.locator("#agentWorkerList img").count()) === 0, "XSS <img> must never be injected as HTML");
  expect((await livePage.locator("#agentWorkerList").textContent())?.includes("<img src=x onerror=alert(1)>"), "XSS payload rendered safely as literal text");

  // Transition worker -> both live over SSE with dialog remaining open
  liveOrca.state.phase = "both";
  await livePage.waitForSelector('[data-testid="bot-led-Forge"][data-motion="both"]', { timeout: 6000 });
  await livePage.waitForSelector('#agentDialog[open] [data-testid="agent-worker-bar"][data-motion="both"]:not([hidden])', { timeout: 6000 });
  expect((await livePage.locator("#agentWorkerPill").textContent()) === "応答中", "SSE live update switched pill to 応答中");

  // Transition both -> self live over SSE (bar hides, rail becomes self)
  liveOrca.state.phase = "self";
  await livePage.waitForSelector('[data-testid="bot-led-Forge"][data-motion="self"]', { timeout: 6000 });
  await livePage.waitForSelector('#agentDialog[open] [data-testid="agent-worker-bar"]', { state: "hidden", timeout: 6000 });

  // Transition self -> idle live over SSE
  liveOrca.state.phase = "idle";
  await livePage.waitForSelector('[data-testid="bot-led-Forge"][data-motion="idle"]', { timeout: 6000 });
  await liveCtx.close();

  expect(pageErrors.length === 0, `page errors: ${pageErrors.join("; ")}`);

  console.log("ALL 16 VARIANTS PASS:", JSON.stringify(themeMetrics));
  console.log("SHOTS PASS:", JSON.stringify(shotReport, null, 2));
} finally {
  await browser.close();
  demoSrv.server.stop(true);
  liveSrv.server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
