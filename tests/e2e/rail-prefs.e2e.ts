// E2E verification for Item #373:
// - Permanent external agents at tail of top rail (#ledbar) in first-contact ascending order with official brand logos
// - Offline external agent read-only dialog (history readable, input disabled & clearly labelled)
// - Settings UI for Bot/Agent order & visibility (44px Pointer Events touch/mouse drag handle + keyboard ArrowUp/Down + ON/OFF + reset) persisted to server
// - Two-client / reload sync via GET/PUT /api/rail-prefs
// - Safety rule: hidden bot temporarily reappears with count badge while pending > 0, hides again at pending === 0
// - All 15 themes + Light/Dark WCAG AA >= 4.5:1 contrast (>= 5.0:1 offline rail label), 0px horizontal overflow, 44px tap targets, 8-Bit/Terminal sharp corners
// - 5 @2x PNG screenshots in .jade/rail-prefs-shots/ with strictly IHDR/IDAT/IEND chunks and zero PII.

import { chromium, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { designs } from "../../src/client/surfaces";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "rail-prefs-shots");

function findChrome(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ];
  const found = candidates.find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium executable not found; set SWIPEDECK_CHROME.");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

/** Strips ancillary PNG chunks keeping ONLY IHDR/IDAT/IEND. */
function stripPngToCoreChunks(buf: Buffer): { clean: Buffer; chunks: string[] } {
  const sig = buf.subarray(0, 8);
  expect(sig.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "valid PNG signature");
  const kept: Buffer[] = [sig];
  const names: string[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    const total = 12 + len;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") {
      kept.push(buf.subarray(off, off + total));
      names.push(type);
    }
    off += total;
    if (type === "IEND") break;
  }
  return { clean: Buffer.concat(kept), chunks: names };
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
  expect(
    chunks.every((c) => c === "IHDR" || c === "IDAT" || c === "IEND"),
    `${path} contains non-core PNG chunks: ${chunks.join(",")}`,
  );
  return chunks;
}

async function captureShot(page: Page, filename: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(260);
  const raw = await page.screenshot({ animations: "disabled" });
  const { clean } = stripPngToCoreChunks(Buffer.from(raw));
  const out = join(SHOTS, filename);
  writeFileSync(out, clean);
  verifyCoreChunksOnly(out);
}

/** Fake Orca CLI runner returning 2 OSS Orca bots (BotA, BotB) with 1 pending card on BotA. */
function makeFakeOrcaRunner(): Runner {
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "", timedOut: false });
  const bots = [
    { id: "bot-a", name: "BotA", paused: false, chats: { count: 1 } },
    { id: "bot-b", name: "BotB", paused: false, chats: { count: 1 } },
  ];
  return async (args: string[]) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({ bots });
    }
    if (args[0] === "bot" && args[1] === "chats") {
      return ok({ chats: [] });
    }
    if (args[0] === "orchestration") {
      return ok({});
    }
    if (args[2] === "list") {
      if (args.includes("in-progress") || args.includes("BotB")) return ok({ items: [], counts: {} });
      return ok({
        items: [{ number: 101, title: "リリースノートの見出し案", question: { eventId: "ev-a-101" } }],
        counts: { needs_you: 1, in_progress: 0 },
      });
    }
    if (args[2] === "show") {
      return ok({
        item: { number: 101, owner: { name: "BotA" }, title: "リリースノートの見出し案", status: "needs_you" },
        events: [
          {
            id: "ev-a-101",
            kind: "comment",
            actor: { kind: "bot" },
            data: {
              text: "リリースノートの見出し案",
              ask: {
                context: "決めること: リリースノート冒頭の見出しを選んでください\n止まっているもの: 公開前の最終確認",
                questions: [
                  {
                    prompt: "リリースノートの冒頭見出しはどちらにしますか？",
                    recommended: 0,
                    options: [
                      { label: "簡潔なサマリー型" },
                      { label: "変更点箇条書き型" },
                    ],
                  },
                ],
              },
            },
          },
        ],
      });
    }
    return ok({});
  };
}

async function getRailOrder(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#ledbar .led:not(.led-all)")).map((el) =>
      (el.getAttribute("data-testid") ?? "").replace(/^bot-led-/, ""),
    ),
  );
}

async function getSettingsOrder(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((el) => el.dataset.agent ?? ""),
  );
}

async function auditRailPrefsTheme(page: Page, label: string, expectSharp: boolean): Promise<void> {
  const res = await page.evaluate(() => {
    const parseColor = (raw: string): [number, number, number, number] => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = raw;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3];
      return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
    };
    const effectiveBg = (el: Element): [number, number, number] => {
      const chain: Element[] = [];
      let cur: Element | null = el;
      while (cur) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      let rgb: [number, number, number] = [255, 255, 255];
      // Start from root html/body background if opaque
      const rootBg = parseColor(getComputedStyle(document.documentElement).backgroundColor);
      if (rootBg[3] > 0.99) rgb = [rootBg[0], rootBg[1], rootBg[2]];
      for (let i = chain.length - 1; i >= 0; i--) {
        const c = parseColor(getComputedStyle(chain[i]!).backgroundColor);
        if (c[3] > 0) rgb = composite(c, rgb);
      }
      return rgb;
    };
    const lum = (rgb: [number, number, number]): number => {
      const [r, g, b] = rgb.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const effectiveOpacity = (el: Element): number => {
      let op = 1;
      let cur: Element | null = el;
      while (cur) {
        op *= Number(getComputedStyle(cur).opacity || "1");
        cur = cur.parentElement;
      }
      return op;
    };
    const ratio = (el: Element): number => {
      const bg = effectiveBg(el);
      const fgRaw = parseColor(getComputedStyle(el).color);
      const op = effectiveOpacity(el);
      const fg = composite([fgRaw[0], fgRaw[1], fgRaw[2], fgRaw[3] * op], bg);
      const l1 = Math.max(lum(fg), lum(bg));
      const l2 = Math.min(lum(fg), lum(bg));
      return (l1 + 0.05) / (l2 + 0.05);
    };

    const docOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
    const sec = document.getElementById("pref-rail")!;
    const secOverflow = Math.max(0, sec.scrollWidth - sec.clientWidth);

    const nameEl = sec.querySelector(".rp-name")!;
    const originEl = sec.querySelector(".rp-origin")!;
    const resetEl = document.getElementById("railPrefsReset")!;
    const tempEl = sec.querySelector(".rp-temp-badge");
    const handleEl = sec.querySelector<HTMLElement>(".rp-handle")!;
    const toggleEl = sec.querySelector<HTMLElement>(".rp-toggle-btn")!;
    const listEl = document.getElementById("railPrefsList")!;
    const ledEl = document.querySelector<HTMLElement>("#ledbar .led:not(.led-all)")!;
    const offlineLedNameEl = document.querySelector<HTMLElement>('#ledbar .led[data-offline="true"] .name');

    const handleRect = handleEl.getBoundingClientRect();
    const togRect = toggleEl.getBoundingClientRect();
    const resetRect = resetEl.getBoundingClientRect();
    const handleCs = getComputedStyle(handleEl);

    return {
      docOverflow,
      secOverflow,
      oldMoveBtns: sec.querySelectorAll(".rp-move-btn").length,
      nameContrast: ratio(nameEl),
      originContrast: ratio(originEl),
      handleContrast: ratio(handleEl),
      resetContrast: ratio(resetEl),
      tempContrast: tempEl ? ratio(tempEl) : null,
      offlineRailNameContrast: offlineLedNameEl ? ratio(offlineLedNameEl) : null,
      handleW: handleRect.width,
      handleH: handleRect.height,
      handleTouchAction: handleCs.touchAction,
      togW: togRect.width,
      togH: togRect.height,
      resetH: resetRect.height,
      handleRadius: handleCs.borderRadius,
      handleShape: handleCs.getPropertyValue("corner-shape").trim(),
      listRadius: getComputedStyle(listEl).borderRadius,
      ledRadius: getComputedStyle(ledEl).borderRadius,
      ledShape: getComputedStyle(ledEl).getPropertyValue("corner-shape").trim(),
    };
  });

  expect(res.oldMoveBtns === 0, `${label}: legacy up/down move buttons should be removed, found ${res.oldMoveBtns}`);
  expect(res.docOverflow === 0, `${label}: document horizontal overflow ${res.docOverflow}px`);
  expect(res.secOverflow === 0, `${label}: #pref-rail horizontal overflow ${res.secOverflow}px`);
  expect(res.handleW >= 44 && res.handleH >= 44, `${label}: drag handle tap target ${res.handleW}x${res.handleH} < 44x44`);
  expect(res.handleTouchAction === "none", `${label}: drag handle must have touch-action: none, got ${res.handleTouchAction}`);
  expect(res.togW >= 44 && res.togH >= 44, `${label}: toggle button tap target ${res.togW}x${res.togH} < 44x44`);
  expect(res.resetH >= 44, `${label}: reset button height ${res.resetH} < 44`);
  expect(res.nameContrast >= 4.5, `${label}: .rp-name contrast ${res.nameContrast.toFixed(2)} < 4.5`);
  expect(res.originContrast >= 4.5, `${label}: .rp-origin contrast ${res.originContrast.toFixed(2)} < 4.5`);
  expect(res.handleContrast >= 4.5, `${label}: .rp-handle contrast ${res.handleContrast.toFixed(2)} < 4.5`);
  expect(res.resetContrast >= 4.5, `${label}: .rp-reset-btn contrast ${res.resetContrast.toFixed(2)} < 4.5`);
  if (res.tempContrast !== null) {
    expect(res.tempContrast >= 4.5, `${label}: .rp-temp-badge contrast ${res.tempContrast.toFixed(2)} < 4.5`);
  }
  if (res.offlineRailNameContrast !== null) {
    expect(
      res.offlineRailNameContrast >= 5.0,
      `${label}: #ledbar offline external agent label contrast ${res.offlineRailNameContrast.toFixed(2)} < 5.0`,
    );
  }
  if (expectSharp) {
    const isRound = (s: string) => s === "round" || s === "superellipse(1)" || s === "";
    expect(res.handleRadius === "0px", `${label}: expected sharp 0px handle radius, got ${res.handleRadius}`);
    expect(res.listRadius === "0px", `${label}: expected sharp 0px list radius, got ${res.listRadius}`);
    expect(res.ledRadius === "0px", `${label}: expected sharp 0px rail pill radius, got ${res.ledRadius}`);
    expect(isRound(res.handleShape), `${label}: expected round corner-shape on handle, got ${res.handleShape}`);
    expect(isRound(res.ledShape), `${label}: expected round corner-shape on rail pill, got ${res.ledShape}`);
  }
}

/** Real touch drag via CDP Input.dispatchTouchEvent (exercises Android touch pointer events + touch-action: none). */
async function touchDragHandle(page: Page, fromAgent: string, toAgent: string): Promise<{ draggingObserved: boolean }> {
  const fromBox = await page.locator(`[data-testid="rail-pref-handle-${fromAgent}"]`).boundingBox();
  const toRowBox = await page.locator(`[data-testid="rail-pref-row-${toAgent}"]`).boundingBox();
  expect(fromBox && toRowBox, `Missing bounding boxes for touch drag ${fromAgent} -> ${toAgent}`);
  const x = Math.round(fromBox.x + fromBox.width / 2);
  const startY = Math.round(fromBox.y + fromBox.height / 2);
  const goingUp = toRowBox.y < fromBox.y;
  const endY = Math.round(goingUp ? toRowBox.y + 8 : toRowBox.y + toRowBox.height - 8);
  const cdp = await page.context().newCDPSession(page);
  let draggingObserved = false;
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: startY, id: 1 }] });
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const y = Math.round(startY + ((endY - startY) * i) / steps);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y, id: 1 }] });
      if (i === 5) {
        draggingObserved = await page.locator(`[data-testid="rail-pref-row-${fromAgent}"].is-dragging`).count() === 1;
      }
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdp.detach();
  }
  return { draggingObserved };
}

/** Real mouse drag on a handle (desktop interaction). */
async function mouseDragHandle(page: Page, fromAgent: string, toAgent: string): Promise<{ draggingObserved: boolean }> {
  const fromBox = await page.locator(`[data-testid="rail-pref-handle-${fromAgent}"]`).boundingBox();
  const toRowBox = await page.locator(`[data-testid="rail-pref-row-${toAgent}"]`).boundingBox();
  expect(fromBox && toRowBox, `Missing bounding boxes for mouse drag ${fromAgent} -> ${toAgent}`);
  const x = fromBox.x + fromBox.width / 2;
  const startY = fromBox.y + fromBox.height / 2;
  const goingUp = toRowBox.y < fromBox.y;
  const endY = goingUp ? toRowBox.y + 8 : toRowBox.y + toRowBox.height - 8;
  await page.mouse.move(x, startY);
  await page.mouse.down();
  await page.mouse.move(x, (startY + endY) / 2, { steps: 5 });
  const draggingObserved = (await page.locator(`[data-testid="rail-pref-row-${fromAgent}"].is-dragging`).count()) === 1;
  await page.mouse.move(x, endY, { steps: 5 });
  await page.mouse.up();
  return { draggingObserved };
}

const tmpDir = mkdtempSync(join(tmpdir(), "swipedeck-e2e-rail-prefs-"));
const botsDir = join(tmpDir, "bots");
mkdirSync(join(botsDir, "bota"), { recursive: true });
mkdirSync(join(botsDir, "botb"), { recursive: true });
writeFileSync(join(botsDir, "bota", "bot.json"), JSON.stringify({ name: "BotA", avatar: "emoji:🤖", avatarColor: "#DDF0FA" }));
writeFileSync(join(botsDir, "botb", "bot.json"), JSON.stringify({ name: "BotB", avatar: "emoji:🛠️", avatarColor: "#DDF3EA" }));
const railPrefsPath = join(tmpDir, "rail-prefs.json");

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "all",
  runner: makeFakeOrcaRunner(),
  liveEnabled: true,
  demoMode: false,
  demoShareEnabled: false,
  inboxStorePath: null,
  historyStorePath: null,
  railPrefsPath,
  inboxToken: "e2e-rail-prefs-token-0123456789abcdef",
  lexiconPath: null,
  allowedHosts: ["127.0.0.1"],
  botAvatars: new BotAvatars({ botsDir, assetsDir: "" }),
  log: () => {},
});

// Seed 2 external agents in history (Claude Code earlier than Cursor -> first-contact ascending order!)
app.history.add({
  source: "inbox",
  agent: "Claude Code",
  cardId: "inbox:hist-claude-1",
  itemNumber: 1,
  title: "CI ワークフローのキャッシュ設定",
  kind: "decide",
  summary: "キャッシュを有効化する",
  answeredAt: 1_700_000_001_000,
});
app.history.add({
  source: "inbox",
  agent: "Cursor",
  cardId: "inbox:hist-cursor-1",
  itemNumber: 2,
  title: "エディタ設定ファイルの整形ルール",
  kind: "decide",
  summary: "既存ルールを維持する",
  answeredAt: 1_700_000_002_000,
});

const baseUrl = server.url.origin;
const browser = await chromium.launch({ executablePath: findChrome(), headless: true });

try {
  const pageErrors: string[] = [];

  // -------------------------------------------------------------------------
  // 1. Mobile context (393x852 @2x, Standard Light)
  // -------------------------------------------------------------------------
  const mobileCtx = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const page = await mobileCtx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => pageErrors.push(e.message));

  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    window.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    document.documentElement.removeAttribute("data-design");
  });
  await page.waitForSelector("body[data-ready] #ledbar .led[data-testid='bot-led-Cursor']");

  // Check 1: Default order = Orca (BotA, BotB) -> External first-contact ascending (Claude Code, Cursor)
  const defaultRail = await getRailOrder(page);
  expect(JSON.stringify(defaultRail) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), `Unexpected default rail order: ${defaultRail.join(", ")}`);

  // Verify official brand logos & offline attributes on external agents
  for (const ext of ["Claude Code", "Cursor"]) {
    const info = await page.locator(`[data-testid="bot-led-${ext}"]`).evaluate((el) => {
      const img = el.querySelector("img.bot-av-rail") as HTMLImageElement | null;
      return {
        origin: el.getAttribute("data-origin"),
        offline: el.getAttribute("data-offline"),
        kind: img?.dataset.kind ?? "",
        loaded: !!img && img.complete && img.naturalWidth > 0,
      };
    });
    expect(info.origin === "external" && info.offline === "true", `${ext} should be offline external: ${JSON.stringify(info)}`);
    expect(info.kind === "agent" && info.loaded, `${ext} should render official brand logo: ${JSON.stringify(info)}`);
  }
  console.log("  ✓ External agents appear at tail in first-contact ascending order with official brand logos");

  // Check 2: Tap offline external agent -> read-only dialog opens with history & disabled composer
  await page.locator('[data-testid="bot-led-Claude Code"]').tap();
  await page.waitForSelector("#agentDialog[open][data-offline-external='true']");
  await page.getByText("CI ワークフローのキャッシュ設定", { exact: true }).waitFor();
  const offlineCheck = await page.evaluate(() => {
    const draft = document.getElementById("agentDraft") as HTMLTextAreaElement;
    const send = document.getElementById("agentSend") as HTMLButtonElement;
    const status = document.getElementById("agentStatus")?.textContent ?? "";
    const title = document.getElementById("agentChannelTitle")?.textContent ?? "";
    const inputWrap = document.getElementById("agentInput")!;
    return {
      draftDisabled: draft.disabled,
      draftReadOnly: draft.readOnly,
      sendDisabled: send.disabled,
      inputVisible: !inputWrap.hidden,
      status,
      title,
    };
  });
  expect(offlineCheck.draftDisabled && offlineCheck.draftReadOnly && offlineCheck.sendDisabled, `Offline input must be disabled: ${JSON.stringify(offlineCheck)}`);
  expect(offlineCheck.inputVisible, "Offline read-only composer should be visibly shown in disabled state");
  expect(offlineCheck.status.includes("オフライン") && offlineCheck.status.includes("閲覧専用"), `Unexpected offline status: ${offlineCheck.status}`);
  await captureShot(page, "rp05-offline-external-readonly-mobile.png");
  await page.locator("#agentClose").tap();
  await page.waitForSelector("#agentDialog", { state: "hidden" });
  console.log("  ✓ Offline external agent opens read-only history view with disabled composer");

  // Check 3: Open Settings, touch-drag Cursor above Claude Code, verify cancel rollback, keyboard reorder, & hide -> server persisted
  await page.locator("[data-testid='open-settings-btn']").tap();
  await page.waitForSelector("#settingsBackdrop:not([hidden])");
  await page.locator("#pref-rail").scrollIntoViewIfNeeded();
  expect(JSON.stringify(await getSettingsOrder(page)) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), "Settings initial order mismatch");

  // Track PUT /api/rail-prefs requests to prove pointercancel & non-handle drags send zero unnecessary PUTs
  let railPrefsPutCount = 0;
  page.on("request", (req) => {
    if (req.method() === "PUT" && new URL(req.url()).pathname === "/api/rail-prefs") railPrefsPutCount++;
  });

  // 3a. Non-handle touch drag on BotA's name area must NOT reorder (preserves native vertical scroll)
  const infoBox = await page.locator('[data-testid="rail-pref-row-BotA"] .rp-info').boundingBox();
  expect(!!infoBox, "Missing BotA .rp-info box");
  const cdpScroll = await page.context().newCDPSession(page);
  try {
    const sx = Math.round(infoBox.x + infoBox.width / 2);
    const sy = Math.round(infoBox.y + infoBox.height / 2);
    await cdpScroll.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: sx, y: sy, id: 9 }] });
    await cdpScroll.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: sx, y: sy + 90, id: 9 }] });
    await cdpScroll.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdpScroll.detach();
  }
  await page.waitForTimeout(100);
  expect(JSON.stringify(await getSettingsOrder(page)) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), "Non-handle drag must not reorder rows");
  expect(railPrefsPutCount === 0, `Non-handle drag should trigger 0 PUTs, got ${railPrefsPutCount}`);

  // 3b. Pointer cancel mid-drag must safely roll back without sending PUT
  const botAHandleBox = await page.locator('[data-testid="rail-pref-handle-BotA"]').boundingBox();
  expect(!!botAHandleBox, "Missing BotA handle box");
  await page.evaluate(
    ({ x, y }) => {
      const handle = document.querySelector<HTMLElement>('[data-testid="rail-pref-handle-BotA"]')!;
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, isPrimary: true, pointerId: 77, pointerType: "touch", clientX: x, clientY: y }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, isPrimary: true, pointerId: 77, pointerType: "touch", clientX: x, clientY: y + 120 }));
      window.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, cancelable: true, isPrimary: true, pointerId: 77, pointerType: "touch", clientX: x, clientY: y + 120 }));
    },
    { x: botAHandleBox.x + botAHandleBox.width / 2, y: botAHandleBox.y + botAHandleBox.height / 2 },
  );
  await page.waitForTimeout(80);
  expect(JSON.stringify(await getSettingsOrder(page)) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), "pointercancel must roll back order");
  expect(railPrefsPutCount === 0, `pointercancel must trigger 0 PUTs, got ${railPrefsPutCount}`);

  // 3c. Real touch drag on Cursor's handle up above Claude Code
  await page.locator("#pref-rail").scrollIntoViewIfNeeded();
  const touchRes = await touchDragHandle(page, "Cursor", "Claude Code");
  expect(touchRes.draggingObserved, "Expected .is-dragging visual state during mobile touch drag");
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent);
    return rows.join(",") === "BotA,BotB,Cursor,Claude Code";
  });

  // 3d. Keyboard ArrowUp / ArrowDown on focused handle
  await page.locator('[data-testid="rail-pref-handle-Claude Code"]').focus();
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent);
    return rows.join(",") === "BotA,BotB,Claude Code,Cursor";
  });
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent);
    return rows.join(",") === "BotA,BotB,Cursor,Claude Code";
  });

  // Hide BotB and Cursor (1 tap each)
  await page.locator('[data-testid="rail-pref-toggle-BotB"]').tap();
  await page.locator('[data-testid="rail-pref-toggle-Cursor"]').tap();
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="rail-pref-toggle-BotB"]')?.getAttribute("aria-checked");
    const c = document.querySelector('[data-testid="rail-pref-toggle-Cursor"]')?.getAttribute("aria-checked");
    return b === "false" && c === "false";
  });
  // Wait for PUT /api/rail-prefs persistence on disk
  await page.waitForTimeout(250);
  expect(existsSync(railPrefsPath), "rail-prefs.json should be persisted on server");
  expect((statSync(railPrefsPath).mode & 0o777) === 0o600, "rail-prefs.json should have 0o600 permissions");

  // Verify top rail hides BotB & Cursor (both pending === 0)
  const afterHideRail = await getRailOrder(page);
  expect(JSON.stringify(afterHideRail) === JSON.stringify(["BotA", "Claude Code"]), `Expected [BotA, Claude Code], got ${afterHideRail.join(", ")}`);

  // Second client (reload/phone-PC sync check)
  const syncPage = await mobileCtx.newPage();
  await syncPage.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await syncPage.waitForSelector("body[data-ready] #ledbar");
  const syncedRail = await getRailOrder(syncPage);
  expect(JSON.stringify(syncedRail) === JSON.stringify(["BotA", "Claude Code"]), `Second client did not sync rail prefs: ${syncedRail.join(", ")}`);
  await syncPage.close();
  console.log("  ✓ Mobile touch drag, pointercancel rollback, keyboard ArrowUp/Down & hide persisted (0o600) and synced");

  // Check 4: Hidden bot safety rule — new pending ask for hidden Cursor temporarily re-shows Cursor with count badge!
  const pendingAsk = app.inbox!.create({
    agent: "Cursor",
    title: "フォーマット設定の確認",
    decide: "新規ファイルに自動フォーマットを適用しますか？",
    options: [
      { label: "適用する", reversible: true },
      { label: "手動のままにする", reversible: true },
    ],
    recommended: 0,
  });
  // Close Settings first so we can capture the top rail with the temporarily-visible badge
  await page.locator("[data-testid='settings-close-btn']").tap();
  await page.waitForSelector("#settingsBackdrop", { state: "hidden" });
  await page.locator("#refreshQueue").tap();
  await page.waitForSelector('#ledbar .led[data-testid="bot-led-Cursor"][data-temp-visible="true"]');
  const tempRail = await getRailOrder(page);
  expect(JSON.stringify(tempRail) === JSON.stringify(["BotA", "Cursor", "Claude Code"]), `Expected Cursor temporarily re-shown in saved slot: ${tempRail.join(", ")}`);
  const cursorBadge = await page.locator('[data-testid="bot-led-Cursor"] .cnt').textContent();
  expect(cursorBadge?.trim() === "1", `Expected Cursor count badge '1', got '${cursorBadge}'`);
  // Capture rp01: Standard Light mobile top rail with external agents + temporarily-visible badge
  await captureShot(page, "rp01-rail-external-mobile-light.png");

  // Open Settings -> Cursor stays toggled OFF with "未回答あり・一時表示中" badge!
  await page.locator("[data-testid='open-settings-btn']").tap();
  await page.waitForSelector("#settingsBackdrop:not([hidden])");
  await page.locator("#pref-rail").scrollIntoViewIfNeeded();
  const tempLabel = await page.locator('[data-testid="rail-pref-temp-Cursor"]').textContent();
  expect(!!tempLabel && tempLabel.includes("一時表示中"), `Expected temp visible label in Settings, got: ${tempLabel}`);
  expect(await page.locator('[data-testid="rail-pref-toggle-Cursor"]').getAttribute("aria-checked") === "false", "Hidden toggle must stay OFF while temporarily visible");

  // Capture rp02: Standard Light mobile Settings rail prefs UI
  await captureShot(page, "rp02-settings-rail-prefs-mobile-light.png");

  // Audit Standard Light & Dark before switching to Dark for rp03
  await auditRailPrefsTheme(page, "Standard Light", false);
  await page.evaluate(() => window.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" }));
  await page.waitForTimeout(160);
  await auditRailPrefsTheme(page, "Standard Dark", false);
  // Capture rp03: Standard Dark mobile Settings rail prefs UI
  await captureShot(page, "rp03-settings-rail-prefs-mobile-dark.png");

  // Audit ALL 15 design themes (contrast >= 4.5:1, 0px overflow, 44px targets, sharp corners on 8-Bit & Terminal)
  for (const d of designs) {
    await page.evaluate((designId) => {
      document.documentElement.dataset.design = designId;
      document.documentElement.dataset.surface = designId === "night" || designId === "halo" || designId === "carbon" || designId === "eight" || designId === "terminal" ? "dark" : "light";
      window.swipedeckPrefs?.set({
        scheme: "ink",
        mode: designId === "night" || designId === "halo" || designId === "carbon" || designId === "eight" || designId === "terminal" ? "dark" : "light",
      });
    }, d.id);
    await page.waitForTimeout(80);
    await auditRailPrefsTheme(page, `design:${d.id}`, d.id === "eight" || d.id === "terminal");
  }
  console.log(`  ✓ Audited Standard Light/Dark + all ${designs.length} design themes (WCAG AA >= 4.5:1, 0px overflow, 44px targets, sharp 8-Bit/Terminal)`);

  // Restore Standard Light for desktop capture
  await page.evaluate(() => {
    document.documentElement.removeAttribute("data-design");
    window.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
  });

  // -------------------------------------------------------------------------
  // 2. Desktop context (1440x900 @2x, Standard Light) -> rp04
  // -------------------------------------------------------------------------
  const desktopCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const dPage = await desktopCtx.newPage();
  dPage.setDefaultTimeout(8000);
  dPage.on("pageerror", (e) => pageErrors.push(e.message));
  await dPage.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await dPage.evaluate(() => {
    document.documentElement.removeAttribute("data-design");
    window.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
  });
  await dPage.waitForSelector("body[data-ready] #ledbar .led[data-testid='bot-led-Cursor'][data-temp-visible='true']");
  await dPage.locator("[data-testid='open-settings-btn']").click();
  await dPage.waitForSelector("#settingsBackdrop:not([hidden])");
  await dPage.locator('.st-sections [data-section="rail"]').click();
  await dPage.waitForTimeout(200);
  await auditRailPrefsTheme(dPage, "Desktop Standard Light", false);
  await captureShot(dPage, "rp04-settings-rail-prefs-desktop-light.png");

  // Verify real PC mouse drag-and-drop reorder & persistence on desktop (1440x900)
  const mouseRes = await mouseDragHandle(dPage, "Claude Code", "Cursor");
  expect(mouseRes.draggingObserved, "Expected .is-dragging visual state during desktop mouse drag");
  await dPage.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent);
    return rows.join(",") === "BotA,BotB,Claude Code,Cursor";
  });
  // Drag back to restore [BotA, BotB, Cursor, Claude Code] before continuing mobile assertions
  await mouseDragHandle(dPage, "Cursor", "Claude Code");
  await dPage.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent);
    return rows.join(",") === "BotA,BotB,Cursor,Claude Code";
  });
  await dPage.waitForTimeout(180);
  console.log("  ✓ Desktop mouse drag-and-drop reorder verified & persisted");
  await desktopCtx.close();

  // -------------------------------------------------------------------------
  // 3. Settle Cursor's pending ask -> Cursor automatically hides again; Reset restores default!
  // -------------------------------------------------------------------------
  app.inbox!.decide({
    cardId: pendingAsk.ask.cardId,
    botName: "Cursor",
    itemNumber: pendingAsk.ask.itemNumber,
    direction: "right",
    mode: "live",
    confirmLive: true,
  });
  await page.locator("[data-testid='settings-close-btn']").tap();
  await page.waitForSelector("#settingsBackdrop", { state: "hidden" });
  await page.locator("#refreshQueue").tap();
  await page.waitForFunction(() => !document.querySelector('[data-testid="bot-led-Cursor"]'));
  const reHiddenRail = await getRailOrder(page);
  expect(JSON.stringify(reHiddenRail) === JSON.stringify(["BotA", "Claude Code"]), `Cursor should hide again after pending cleared: ${reHiddenRail.join(", ")}`);
  console.log("  ✓ Hidden bot temporarily reappeared for pending card and automatically hid again once cleared");

  // Reset to default order in Settings
  await page.locator("[data-testid='open-settings-btn']").tap();
  await page.waitForSelector("#settingsBackdrop:not([hidden])");
  await page.locator("#pref-rail").scrollIntoViewIfNeeded();
  await page.locator('[data-testid="rail-prefs-reset"]').tap();
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent);
    return rows.join(",") === "BotA,BotB,Claude Code,Cursor";
  });
  const resetRail = await getRailOrder(page);
  expect(JSON.stringify(resetRail) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), `Expected default rail after reset, got ${resetRail.join(", ")}`);
  console.log("  ✓ Reset to default order restored [BotA, BotB, Claude Code, Cursor] with all visible ON");

  expect(pageErrors.length === 0, `Unexpected page errors: ${pageErrors.join("; ")}`);

  // Verify all 5 required screenshots exist with core chunks only
  for (const name of [
    "rp01-rail-external-mobile-light.png",
    "rp02-settings-rail-prefs-mobile-light.png",
    "rp03-settings-rail-prefs-mobile-dark.png",
    "rp04-settings-rail-prefs-desktop-light.png",
    "rp05-offline-external-readonly-mobile.png",
  ]) {
    const full = join(SHOTS, name);
    expect(existsSync(full), `Missing screenshot: ${name}`);
    verifyCoreChunksOnly(full);
  }
  console.log("PASS: rail-prefs E2E (all assertions + 5 @2x PNG screenshots verified)");
  await mobileCtx.close();
} finally {
  await browser.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmpDir, { recursive: true, force: true });
}
