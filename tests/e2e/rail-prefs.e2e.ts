// E2E verification for Item #373 (Round 4):
// - Zero "外部" / "External" strings anywhere in visible UI (JA & EN)
// - Permanent inbox/MCP agents at tail of top rail (#ledbar) in first-contact ascending order with official brand logos
// - Per-agent custom display name (including XSS inertness) & custom avatar image upload (PNG/WebP/JPEG, SVG rejected inline)
//   reflected consistently across top rail, card header, offline/chat dialog, Settings, and history, persisted on reload,
//   preserved across order/visibility reset, and individually resettable
// - Minimal single-row Settings UI with 44x44px left-edge drag handle (touch & mouse drag, non-handle scroll safety,
//   pointercancel rollback, keyboard ArrowUp/Down), 44x44px edit button + inline editor, and 48x44px ON/OFF toggle
// - Safety rule: hidden bot temporarily reappears with count badge while pending > 0, hides again at pending === 0
// - All 15 design themes (16 variants incl. Standard Light/Dark) + 360px/393px/1440px: WCAG AA >= 4.5:1 (>= 5.0:1 offline rail),
//   0px horizontal overflow, >= 44px tap targets, sharp 0px corners on 8-Bit & Terminal (including custom avatars)
// - 5 @2x PNG screenshots in .jade/rail-prefs-shots/ with strictly IHDR/IDAT/IEND chunks and zero PII.

import "../isolate-data-dir";
import { chromium, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../scripts/build";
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
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

/** Synthesizes a clean geometric 96x96 PNG avatar (zero external assets, zero PII). */
function makeSyntheticAvatarPng(bg: [number, number, number], fg: [number, number, number]): Buffer {
  const size = 96;
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = x - size / 2;
      const dy = y - size / 2;
      const dist = Math.hypot(dx, dy);
      const isMark = dist < 24 && dist > 11;
      const c = isMark ? fg : bg;
      rgba[i] = c[0];
      rgba[i + 1] = c[1];
      rgba[i + 2] = c[2];
      rgba[i + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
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

/** Verifies ZERO occurrences of "外部" or "External" in visible text, aria-labels, and titles. */
async function assertZeroExternalLabels(page: Page, contextLabel: string): Promise<void> {
  const hits = await page.evaluate(() => {
    const found: string[] = [];
    const check = (label: string, val: string | null | undefined) => {
      if (!val) return;
      if (/外部|\bExternal\b/i.test(val)) found.push(`${label}: ${val.slice(0, 80)}`);
    };
    for (const sel of ["#ledbar", "#card", "#pref-rail", "#agentDialog", "#historyBackdrop"]) {
      const root = document.querySelector<HTMLElement>(sel);
      if (!root) continue;
      if (!root.hidden && getComputedStyle(root).display !== "none") {
        check(`${sel}.innerText`, root.innerText);
      }
      for (const el of root.querySelectorAll<HTMLElement>("[aria-label], [title]")) {
        check(`${sel}[aria-label]`, el.getAttribute("aria-label"));
        check(`${sel}[title]`, el.getAttribute("title"));
      }
    }
    return found;
  });
  expect(hits.length === 0, `${contextLabel}: forbidden 外部/External label found: ${hits.join(" | ")}`);
}

/** Fake Orca CLI runner returning 2 OSS bots (BotA, BotB) with 1 pending card on BotA. */
function makeFakeOrcaRunner(): Runner {
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "", timedOut: false });
  const bots = [
    { id: "bot-a", name: "BotA", paused: false, chats: { count: 1 } },
    { id: "bot-b", name: "BotB", paused: false, chats: { count: 1 } },
  ];
  return async (args: string[]) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots });
    if (args[0] === "bot" && args[1] === "chats") return ok({ chats: [] });
    if (args[0] === "orchestration") return ok({});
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
                    options: [{ label: "簡潔なサマリー型" }, { label: "変更点箇条書き型" }],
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
    const resetEl = document.getElementById("railPrefsReset")!;
    const tempEl = sec.querySelector(".rp-temp-badge");
    const handleEl = sec.querySelector<HTMLElement>(".rp-handle")!;
    const editEl = sec.querySelector<HTMLElement>(".rp-edit-trigger")!;
    const toggleEl = sec.querySelector<HTMLElement>(".rp-toggle-btn")!;
    const editorEl = sec.querySelector<HTMLElement>(".rp-editor");
    const editorSaveEl = sec.querySelector<HTMLElement>(".rp-edit-save");
    const customAvEl = document.querySelector<HTMLElement>('img.bot-av[data-kind="custom"]');
    const listEl = document.getElementById("railPrefsList")!;
    const ledEl = document.querySelector<HTMLElement>("#ledbar .led:not(.led-all)")!;
    const offlineLedEl = document.querySelector<HTMLElement>('#ledbar .led[data-offline="true"]');
    const offlineLedNameEl = offlineLedEl?.querySelector<HTMLElement>(".name") ?? null;

    const handleRect = handleEl.getBoundingClientRect();
    const editRect = editEl.getBoundingClientRect();
    const togRect = toggleEl.getBoundingClientRect();
    const resetRect = resetEl.getBoundingClientRect();
    const handleCs = getComputedStyle(handleEl);
    const offlineCs = offlineLedEl ? getComputedStyle(offlineLedEl) : null;
    const supportsCornerShape = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("corner-shape", "superellipse(2)");

    return {
      docOverflow,
      secOverflow,
      oldMoveBtns: sec.querySelectorAll(".rp-move-btn").length,
      originPills: sec.querySelectorAll(".rp-origin").length,
      nameContrast: ratio(nameEl),
      handleContrast: ratio(handleEl),
      editContrast: ratio(editEl),
      resetContrast: ratio(resetEl),
      tempContrast: tempEl ? ratio(tempEl) : null,
      editorSaveContrast: editorSaveEl ? ratio(editorSaveEl) : null,
      offlineRailNameContrast: offlineLedNameEl ? ratio(offlineLedNameEl) : null,
      offlineRadius: offlineCs ? offlineCs.borderRadius : null,
      offlineShape: offlineCs ? offlineCs.getPropertyValue("corner-shape").trim() : null,
      offlineBorderStyle: offlineCs ? offlineCs.borderStyle : null,
      supportsCornerShape,
      handleW: handleRect.width,
      handleH: handleRect.height,
      handleTouchAction: handleCs.touchAction,
      editW: editRect.width,
      editH: editRect.height,
      togW: togRect.width,
      togH: togRect.height,
      resetH: resetRect.height,
      handleRadius: handleCs.borderRadius,
      handleShape: handleCs.getPropertyValue("corner-shape").trim(),
      listRadius: getComputedStyle(listEl).borderRadius,
      ledRadius: getComputedStyle(ledEl).borderRadius,
      ledShape: getComputedStyle(ledEl).getPropertyValue("corner-shape").trim(),
      editorRadius: editorEl ? getComputedStyle(editorEl).borderRadius : null,
      customAvRadius: customAvEl ? getComputedStyle(customAvEl).borderRadius : null,
    };
  });

  expect(res.oldMoveBtns === 0, `${label}: legacy up/down move buttons should be removed, found ${res.oldMoveBtns}`);
  expect(res.originPills === 0, `${label}: origin pills (Orca/外部) should be removed, found ${res.originPills}`);
  expect(res.docOverflow === 0, `${label}: document horizontal overflow ${res.docOverflow}px`);
  expect(res.secOverflow === 0, `${label}: #pref-rail horizontal overflow ${res.secOverflow}px`);
  expect(res.handleW >= 44 && res.handleH >= 44, `${label}: drag handle tap target ${res.handleW}x${res.handleH} < 44x44`);
  expect(res.editW >= 44 && res.editH >= 44, `${label}: edit button tap target ${res.editW}x${res.editH} < 44x44`);
  expect(res.handleTouchAction === "none", `${label}: drag handle must have touch-action: none, got ${res.handleTouchAction}`);
  expect(res.togW >= 44 && res.togH >= 44, `${label}: toggle button tap target ${res.togW}x${res.togH} < 44x44`);
  expect(res.resetH >= 44, `${label}: reset button height ${res.resetH} < 44`);
  expect(res.nameContrast >= 4.5, `${label}: .rp-name contrast ${res.nameContrast.toFixed(2)} < 4.5`);
  expect(res.handleContrast >= 4.5, `${label}: .rp-handle contrast ${res.handleContrast.toFixed(2)} < 4.5`);
  expect(res.editContrast >= 4.5, `${label}: .rp-edit-trigger contrast ${res.editContrast.toFixed(2)} < 4.5`);
  expect(res.resetContrast >= 4.5, `${label}: .rp-reset-btn contrast ${res.resetContrast.toFixed(2)} < 4.5`);
  if (res.tempContrast !== null) {
    expect(res.tempContrast >= 4.5, `${label}: .rp-temp-badge contrast ${res.tempContrast.toFixed(2)} < 4.5`);
  }
  if (res.editorSaveContrast !== null) {
    expect(res.editorSaveContrast >= 4.5, `${label}: .rp-edit-save contrast ${res.editorSaveContrast.toFixed(2)} < 4.5`);
  }
  if (res.offlineRailNameContrast !== null) {
    expect(
      res.offlineRailNameContrast >= 5.0,
      `${label}: #ledbar offline agent label contrast ${res.offlineRailNameContrast.toFixed(2)} < 5.0`,
    );
  }
  if (expectSharp) {
    const isRound = (s: string) => s === "round" || s === "superellipse(1)" || s === "";
    expect(res.handleRadius === "0px", `${label}: expected sharp 0px handle radius, got ${res.handleRadius}`);
    expect(res.listRadius === "0px", `${label}: expected sharp 0px list radius, got ${res.listRadius}`);
    expect(res.ledRadius === "0px", `${label}: expected sharp 0px rail pill radius, got ${res.ledRadius}`);
    if (res.offlineRadius !== null) {
      expect(res.offlineRadius === "0px", `${label}: expected sharp 0px offline rail radius, got ${res.offlineRadius}`);
      expect(isRound(res.offlineShape ?? ""), `${label}: expected round corner-shape on offline rail item, got ${res.offlineShape}`);
    }
    if (res.editorRadius !== null) expect(res.editorRadius === "0px", `${label}: expected sharp 0px editor radius, got ${res.editorRadius}`);
    if (res.customAvRadius !== null) expect(res.customAvRadius === "0px", `${label}: expected sharp 0px custom avatar radius, got ${res.customAvRadius}`);
    expect(isRound(res.handleShape), `${label}: expected round corner-shape on handle, got ${res.handleShape}`);
    expect(isRound(res.ledShape), `${label}: expected round corner-shape on rail pill, got ${res.ledShape}`);
  } else if (res.offlineRadius !== null) {
    expect(
      parseFloat(res.offlineRadius) >= 999,
      `${label}: expected pill border-radius >= 999px on offline rail item, got ${res.offlineRadius}`,
    );
    expect(
      res.offlineBorderStyle === "dashed",
      `${label}: expected dashed border on offline rail item, got ${res.offlineBorderStyle}`,
    );
    if (res.supportsCornerShape) {
      expect(
        res.offlineShape === "superellipse(1.25)",
        `${label}: expected corner-shape superellipse(1.25) on offline rail pill, got ${res.offlineShape}`,
      );
    }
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
        draggingObserved = (await page.locator(`[data-testid="rail-pref-row-${fromAgent}"].is-dragging`).count()) === 1;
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

// Clear stale shot names from earlier rounds so .jade/rail-prefs-shots/ has strictly the 5 current shots.
if (existsSync(SHOTS)) {
  for (const f of readdirSync(SHOTS)) {
    if (f.endsWith(".png")) rmSync(join(SHOTS, f), { force: true });
  }
}

const tmpDir = mkdtempSync(join(tmpdir(), "swipedeck-e2e-rail-prefs-"));
const botsDir = join(tmpDir, "bots");
mkdirSync(join(botsDir, "bota"), { recursive: true });
mkdirSync(join(botsDir, "botb"), { recursive: true });
writeFileSync(join(botsDir, "bota", "bot.json"), JSON.stringify({ name: "BotA", avatar: "emoji:🤖", avatarColor: "#DDF0FA" }));
writeFileSync(join(botsDir, "botb", "bot.json"), JSON.stringify({ name: "BotB", avatar: "emoji:🛠️", avatarColor: "#DDF3EA" }));
const railPrefsPath = join(tmpDir, "rail-prefs.json");
const customAvatarFileA = join(tmpDir, "custom-bota.png");
const customAvatarFileClaude = join(tmpDir, "custom-claude.png");
const badSvgFile = join(tmpDir, "bad.svg");
writeFileSync(customAvatarFileA, makeSyntheticAvatarPng([32, 92, 168], [240, 246, 255]));
writeFileSync(customAvatarFileClaude, makeSyntheticAvatarPng([46, 125, 92], [244, 250, 246]));
writeFileSync(badSvgFile, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8");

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

// Seed 2 agents in history (Claude Code earlier than Cursor -> first-contact ascending order!)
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
  const dialogs: string[] = [];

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
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });

  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    window.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    document.documentElement.removeAttribute("data-design");
  });
  await page.waitForSelector("body[data-ready] #ledbar .led[data-testid='bot-led-Cursor']");

  // Check 1: Default order + official logos + zero "外部"/"External" labels
  const defaultRail = await getRailOrder(page);
  expect(JSON.stringify(defaultRail) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), `Unexpected default rail order: ${defaultRail.join(", ")}`);
  for (const agent of ["Claude Code", "Cursor"]) {
    const info = await page.locator(`[data-testid="bot-led-${agent}"]`).evaluate((el) => {
      const img = el.querySelector("img.bot-av-rail") as HTMLImageElement | null;
      return {
        offline: el.getAttribute("data-offline"),
        kind: img?.dataset.kind ?? "",
        loaded: !!img && img.complete && img.naturalWidth > 0,
      };
    });
    expect(info.offline === "true" && info.kind === "agent" && info.loaded, `${agent} default logo check failed: ${JSON.stringify(info)}`);
  }
  await assertZeroExternalLabels(page, "initial mobile view");
  console.log("  ✓ Default rail order, official brand logos, and zero 外部/External labels verified");

  // Check 2: Settings drag-and-drop (non-handle scroll safety, pointercancel rollback, mobile touch drag, keyboard ArrowUp/Down, hide)
  await page.locator("[data-testid='open-settings-btn']").tap();
  await page.waitForSelector("#settingsBackdrop:not([hidden])");
  await page.locator("#pref-rail").scrollIntoViewIfNeeded();
  await assertZeroExternalLabels(page, "settings initial");
  expect(JSON.stringify(await getSettingsOrder(page)) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), "Settings initial order mismatch");

  let railPrefsPutCount = 0;
  page.on("request", (req) => {
    if (req.method() === "PUT" && new URL(req.url()).pathname === "/api/rail-prefs") railPrefsPutCount++;
  });

  // 2a. Non-handle drag must not reorder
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
  await page.waitForTimeout(80);
  expect(JSON.stringify(await getSettingsOrder(page)) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), "Non-handle drag must not reorder");
  expect(railPrefsPutCount === 0, `Non-handle drag triggered ${railPrefsPutCount} PUTs`);

  // 2b. pointercancel rolls back cleanly with 0 PUTs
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
  expect(JSON.stringify(await getSettingsOrder(page)) === JSON.stringify(["BotA", "BotB", "Claude Code", "Cursor"]), "pointercancel must roll back");
  expect(railPrefsPutCount === 0, `pointercancel triggered ${railPrefsPutCount} PUTs`);

  // 2c. Real mobile touch drag Cursor above Claude Code + keyboard ArrowUp/Down
  await page.locator('[data-testid="rail-pref-row-Cursor"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(80);
  const touchRes = await touchDragHandle(page, "Cursor", "Claude Code");
  expect(touchRes.draggingObserved, "Expected .is-dragging state during touch drag");
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent).join(",") === "BotA,BotB,Cursor,Claude Code",
  );
  await page.locator('[data-testid="rail-pref-handle-Claude Code"]').focus();
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent).join(",") === "BotA,BotB,Claude Code,Cursor",
  );
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent).join(",") === "BotA,BotB,Cursor,Claude Code",
  );

  // Hide BotB & Cursor
  await page.locator('[data-testid="rail-pref-toggle-BotB"]').tap();
  await page.locator('[data-testid="rail-pref-toggle-Cursor"]').tap();
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="rail-pref-toggle-BotB"]')?.getAttribute("aria-checked");
    const c = document.querySelector('[data-testid="rail-pref-toggle-Cursor"]')?.getAttribute("aria-checked");
    return b === "false" && c === "false";
  });
  console.log("  ✓ Settings drag-and-drop (non-handle scroll, pointercancel, mobile touch drag, ArrowUp/Down) & hide verified");

  // Check 3: Custom Display Name (including XSS inertness) + Custom Avatar Upload & SVG rejection
  await page.locator('[data-testid="rail-pref-edit-Claude Code"]').tap();
  await page.waitForSelector('[data-testid="rail-pref-editor-Claude Code"]');

  // 3a. SVG upload rejected with inline error (no alert)
  await page.locator('[data-testid="rail-pref-avatar-input-Claude Code"]').setInputFiles(badSvgFile);
  await page.waitForSelector('[data-testid="rail-pref-edit-error-Claude Code"]');
  expect(dialogs.length === 0, "SVG rejection must show inline error, not alert()");

  // 3b. XSS display name rendered inertly as plain text (0 injected img elements, 0 alerts)
  const xssName = "<img src=x onerror=alert(1)>";
  await page.locator('[data-testid="rail-pref-name-input-Claude Code"]').fill(xssName);
  await page.locator('[data-testid="rail-pref-edit-save-Claude Code"]').tap();
  await page.waitForFunction((expected) => document.querySelector('[data-testid="bot-led-Claude Code"] .name')?.textContent === expected, xssName);
  const injectedImgs = await page.evaluate(() => document.querySelectorAll('#ledbar img[src="x"], #railPrefsList img[src="x"]').length);
  expect(injectedImgs === 0 && dialogs.length === 0, "XSS display name must render strictly as inert text");
  console.log("  ✓ SVG inline error & XSS display-name inertness verified");

  // 3c. Set clean OSS custom display name + real PNG custom avatar on Claude Code AND BotA
  await page.locator('[data-testid="rail-pref-edit-Claude Code"]').tap();
  await page.waitForSelector('[data-testid="rail-pref-editor-Claude Code"]');
  await page.locator('[data-testid="rail-pref-avatar-input-Claude Code"]').setInputFiles(customAvatarFileClaude);
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>('[data-testid="rail-pref-avatar-preview-Claude Code"]')?.dataset.kind === "custom",
  );
  await page.locator('[data-testid="rail-pref-name-input-Claude Code"]').fill("Code Reviewer");
  await page.locator('[data-testid="rail-pref-edit-save-Claude Code"]').tap();
  await page.waitForFunction(() => document.querySelector('[data-testid="bot-led-Claude Code"] .name')?.textContent === "Code Reviewer");

  await page.locator('[data-testid="rail-pref-edit-BotA"]').tap();
  await page.waitForSelector('[data-testid="rail-pref-editor-BotA"]');
  // By the button, as a person does it: the field itself is out of sight and out of the Tab order.
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator('[data-testid="rail-pref-avatar-pick-BotA"]').tap()]);
  await chooser.setFiles(customAvatarFileA);
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>('[data-testid="rail-pref-avatar-preview-BotA"]')?.dataset.kind === "custom",
  );
  await page.locator('[data-testid="rail-pref-name-input-BotA"]').fill("Release Desk");
  await page.locator('[data-testid="rail-pref-edit-save-BotA"]').tap();
  await page.waitForFunction(() => document.querySelector('[data-testid="bot-led-BotA"] .name')?.textContent === "Release Desk");

  await page.waitForTimeout(250);
  expect(existsSync(railPrefsPath), "rail-prefs.json should be persisted on server");
  expect((statSync(railPrefsPath).mode & 0o777) === 0o600, "rail-prefs.json should have 0o600 permissions");

  // Second client reload check: custom names, custom avatars, order, and hidden state all sync!
  const syncPage = await mobileCtx.newPage();
  await syncPage.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await syncPage.waitForSelector("body[data-ready] #ledbar");
  expect(JSON.stringify(await getRailOrder(syncPage)) === JSON.stringify(["BotA", "Claude Code"]), "Second client order/hidden sync failed");
  const syncedDisplay = await syncPage.evaluate(() => ({
    railBotA: document.querySelector('[data-testid="bot-led-BotA"] .name')?.textContent,
    railClaude: document.querySelector('[data-testid="bot-led-Claude Code"] .name')?.textContent,
    cardAgent: document.querySelector("#card .agent-name")?.textContent,
    cardAvatarKind: (document.querySelector("#card .bot-av-card") as HTMLImageElement | null)?.dataset.kind,
    railAvatarKind: (document.querySelector('[data-testid="bot-led-Claude Code"] img') as HTMLImageElement | null)?.dataset.kind,
  }));
  expect(
    syncedDisplay.railBotA === "Release Desk" &&
      syncedDisplay.railClaude === "Code Reviewer" &&
      syncedDisplay.cardAgent === "Release Desk" &&
      syncedDisplay.cardAvatarKind === "custom" &&
      syncedDisplay.railAvatarKind === "custom",
    `Second client display/avatar sync mismatch: ${JSON.stringify(syncedDisplay)}`,
  );
  await syncPage.close();
  console.log("  ✓ Custom display names (incl. XSS inertness) & custom PNG avatars reflected & synced across reload");

  // Check 4: Safety rule — pending ask for hidden Cursor temporarily reappears in rail & Settings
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
  await page.locator("[data-testid='settings-close-btn']").tap();
  await page.waitForSelector("#settingsBackdrop", { state: "hidden" });
  await page.locator("#refreshQueue").tap();
  await page.waitForSelector('#ledbar .led[data-testid="bot-led-Cursor"][data-temp-visible="true"]');
  expect(JSON.stringify(await getRailOrder(page)) === JSON.stringify(["BotA", "Cursor", "Claude Code"]), "Cursor should temporarily reappear");
  expect((await page.locator("#card .agent-name").textContent()) === "Release Desk", "Card header must display custom name 'Release Desk'");
  await assertZeroExternalLabels(page, "mobile rail + card");

  // Capture rp01: Mobile Light top rail & card with custom names & custom avatars + pill-shaped offline item fully in frame
  await page.evaluate(() => {
    const lb = document.getElementById("ledbar");
    if (lb) lb.scrollLeft = lb.scrollWidth;
  });
  await page.waitForTimeout(80);
  await captureShot(page, "rp01-rail-mobile-light.png");

  // Check 5: Tap offline customized Claude Code ("Code Reviewer") -> offline read-only dialog reflects custom name & custom avatar, zero "外部"
  await page.locator('[data-testid="bot-led-Claude Code"]').tap();
  await page.waitForSelector("#agentDialog[open][data-offline-external='true']");
  await page.getByText("CI ワークフローのキャッシュ設定", { exact: true }).waitFor();
  const offlineCheck = await page.evaluate(() => ({
    name: document.getElementById("agentName")?.textContent ?? "",
    avatarKind: (document.querySelector("#agentFace img") as HTMLImageElement | null)?.dataset.kind ?? "",
    draftDisabled: (document.getElementById("agentDraft") as HTMLTextAreaElement).disabled,
    sendDisabled: (document.getElementById("agentSend") as HTMLButtonElement).disabled,
    status: document.getElementById("agentStatus")?.textContent ?? "",
    queue: document.getElementById("agentQueue")?.textContent ?? "",
  }));
  expect(offlineCheck.name === "Code Reviewer" && offlineCheck.avatarKind === "custom", `Offline dialog must show custom name & avatar: ${JSON.stringify(offlineCheck)}`);
  expect(offlineCheck.draftDisabled && offlineCheck.sendDisabled, `Offline dialog composer must be disabled: ${JSON.stringify(offlineCheck)}`);
  expect(offlineCheck.queue.includes("オフライン") && offlineCheck.status.includes("オフライン"), `Unexpected offline text: ${JSON.stringify(offlineCheck)}`);
  await assertZeroExternalLabels(page, "offline dialog JA");
  await captureShot(page, "rp05-offline-dialog-light.png");
  await page.locator("#agentClose").tap();
  await page.waitForSelector("#agentDialog", { state: "hidden" });

  // Check 6: Open Settings + expand inline editor for Claude Code -> capture rp02 (Light), rp03 (Dark), and audit 360px + all 15 themes!
  await page.locator("[data-testid='open-settings-btn']").tap();
  await page.waitForSelector("#settingsBackdrop:not([hidden])");
  await page.locator("#pref-rail").scrollIntoViewIfNeeded();
  await page.locator('[data-testid="rail-pref-edit-Claude Code"]').tap();
  await page.waitForSelector('[data-testid="rail-pref-editor-Claude Code"]');
  await page.locator('[data-testid="rail-pref-editor-Claude Code"]').scrollIntoViewIfNeeded();
  await assertZeroExternalLabels(page, "settings expanded editor JA");

  // Capture rp02: Mobile Light Settings with expanded inline edit panel
  await captureShot(page, "rp02-settings-mobile-light.png");

  // Verify English locale also has zero "External" strings!
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('[data-lang-opt="en"]')?.click();
  });
  await page.waitForTimeout(100);
  await assertZeroExternalLabels(page, "settings expanded editor EN");
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('[data-lang-opt="ja"]')?.click();
  });
  await page.waitForTimeout(100);

  // Audit Standard Light at 393px and narrow 360px (with inline editor open!)
  await auditRailPrefsTheme(page, "Standard Light 393px", false);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.waitForTimeout(80);
  await auditRailPrefsTheme(page, "Standard Light 360px", false);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(80);

  // Switch to Standard Dark -> capture rp03
  await page.evaluate(() => window.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" }));
  await page.waitForTimeout(160);
  await auditRailPrefsTheme(page, "Standard Dark", false);
  await captureShot(page, "rp03-settings-mobile-dark.png");

  // Audit ALL 15 design themes using each theme's real mode (d.mode === "dark" covers mist, marine, sky, etc.)
  for (const d of designs) {
    const dark = d.mode === "dark";
    await page.evaluate(
      ({ designId, isDark }) => {
        if (designId === "standard") document.documentElement.removeAttribute("data-design");
        else document.documentElement.dataset.design = designId;
        document.documentElement.dataset.surface = isDark ? "dark" : "light";
        window.swipedeckPrefs?.set({ scheme: "ink", mode: isDark ? "dark" : "light" });
      },
      { designId: d.id, isDark: dark },
    );
    await page.waitForTimeout(80);
    await auditRailPrefsTheme(page, `design:${d.id}(${d.mode})`, d.id === "eight" || d.id === "terminal");
  }
  console.log(`  ✓ Audited 360px/393px + Standard Light/Dark + all ${designs.length} design themes in real light/dark modes (WCAG AA >= 5.0:1 offline rail, 0px overflow, 44px targets, pill & sharp 8-Bit/Terminal)`);

  // Restore Standard Light & verify mobile #queueDialog (#navAgents #ledbar) preserves offline pill geometry
  await page.evaluate(() => {
    document.documentElement.removeAttribute("data-design");
    window.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
  });
  await page.locator("[data-testid='settings-close-btn']").tap();
  await page.waitForSelector("#settingsBackdrop", { state: "hidden" });
  await page.locator("#openQueue").tap();
  await page.waitForSelector("#queueDialog[open] #navAgents #ledbar");
  const navAgentsPill = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('#navAgents #ledbar .led[data-offline="true"]');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      radius: cs.borderRadius,
      shape: cs.getPropertyValue("corner-shape").trim(),
      borderStyle: cs.borderStyle,
    };
  });
  expect(
    navAgentsPill && parseFloat(navAgentsPill.radius) >= 999 && navAgentsPill.borderStyle === "dashed",
    `#navAgents #ledbar offline pill lost styling in mobile queue modal: ${JSON.stringify(navAgentsPill)}`,
  );
  await page.locator("#queueClose").tap();
  await page.waitForSelector("#queueDialog", { state: "hidden" });
  await page.locator("[data-testid='open-settings-btn']").tap();
  await page.waitForSelector("#settingsBackdrop:not([hidden])");
  await page.locator("#pref-rail").scrollIntoViewIfNeeded();

  // -------------------------------------------------------------------------
  // 2. Desktop context (1440x900 @2x, Standard Light) -> rp04 + mouse drag + history check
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

  // Verify history sheet reflects custom display name & custom avatar
  await dPage.locator("#desktopHistory").click();
  await dPage.waitForSelector("#historyBackdrop:not([hidden])");
  await dPage.waitForSelector('#historyList img[data-bot="Claude Code"][data-kind="custom"]');
  const histCheck = await dPage.evaluate(() => ({
    text: document.getElementById("historyList")?.innerText ?? "",
    hasCustomImg: !!document.querySelector('#historyList img[data-bot="Claude Code"][data-kind="custom"]'),
  }));
  expect(histCheck.text.includes("Code Reviewer") && histCheck.hasCustomImg, `History sheet must reflect custom name & avatar: ${JSON.stringify(histCheck)}`);
  await dPage.locator("#historyClose").click();
  await dPage.waitForSelector("#historyBackdrop", { state: "hidden" });

  await dPage.locator("[data-testid='open-settings-btn']").click();
  await dPage.waitForSelector("#settingsBackdrop:not([hidden])");
  await dPage.locator('.st-sections [data-section="rail"]').click();
  await dPage.waitForTimeout(200);
  await auditRailPrefsTheme(dPage, "Desktop Standard Light", false);
  await assertZeroExternalLabels(dPage, "desktop settings");
  await captureShot(dPage, "rp04-settings-desktop-light.png");

  // Desktop mouse drag reorder & restore
  const mouseRes = await mouseDragHandle(dPage, "Claude Code", "Cursor");
  expect(mouseRes.draggingObserved, "Expected .is-dragging visual state during desktop mouse drag");
  await dPage.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent).join(",") === "BotA,BotB,Claude Code,Cursor",
  );
  await mouseDragHandle(dPage, "Cursor", "Claude Code");
  await dPage.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent).join(",") === "BotA,BotB,Cursor,Claude Code",
  );
  await dPage.waitForTimeout(180);
  console.log("  ✓ Desktop history reflection, settings audit, and mouse drag-and-drop verified");
  await desktopCtx.close();

  // -------------------------------------------------------------------------
  // 3. Settle Cursor pending -> hides again; order/visibility reset PRESERVES overrides; individual reset clears override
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

  // Order & visibility reset must restore [BotA, BotB, Claude Code, Cursor] while KEEPING custom names & avatars!
  await page.locator("[data-testid='open-settings-btn']").tap();
  await page.waitForSelector("#settingsBackdrop:not([hidden])");
  await page.locator("#pref-rail").scrollIntoViewIfNeeded();
  await page.locator('[data-testid="rail-prefs-reset"]').tap();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#railPrefsList .rp-row")).map((r) => r.dataset.agent).join(",") === "BotA,BotB,Claude Code,Cursor",
  );
  expect((await page.locator('[data-testid="bot-led-Claude Code"] .name').textContent()) === "Code Reviewer", "Order/visibility reset must preserve custom display name");
  expect(
    await page.locator('[data-testid="bot-led-Claude Code"] img').evaluate((el) => (el as HTMLImageElement).dataset.kind === "custom"),
    "Order/visibility reset must preserve custom avatar",
  );

  // Per-agent reset ("元に戻す") restores Claude Code back to original name & built-in brand logo
  await page.locator('[data-testid="rail-pref-edit-reset-Claude Code"]').tap();
  await page.waitForFunction(() => document.querySelector('[data-testid="bot-led-Claude Code"] .name')?.textContent === "Claude Code");
  expect(
    await page.locator('[data-testid="bot-led-Claude Code"] img').evaluate((el) => (el as HTMLImageElement).dataset.kind === "agent"),
    "Per-agent reset should restore built-in brand logo",
  );
  console.log("  ✓ Order/visibility reset preserves custom overrides; per-agent reset restores defaults cleanly");

  expect(pageErrors.length === 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
  expect(dialogs.length === 0, `Unexpected browser alert/confirm dialogs: ${dialogs.join("; ")}`);

  for (const name of [
    "rp01-rail-mobile-light.png",
    "rp02-settings-mobile-light.png",
    "rp03-settings-mobile-dark.png",
    "rp04-settings-desktop-light.png",
    "rp05-offline-dialog-light.png",
  ]) {
    const full = join(SHOTS, name);
    expect(existsSync(full), `Missing screenshot: ${name}`);
    verifyCoreChunksOnly(full);
  }
  console.log("PASS: rail-prefs Round 4 E2E (all assertions + 5 @2x PNG screenshots verified)");
  await mobileCtx.close();
} finally {
  await browser.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmpDir, { recursive: true, force: true });
}
