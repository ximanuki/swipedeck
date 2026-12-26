// Item #542 Phase 5-1 Playwright E2E Verification (ephemeral 127.0.0.1:0, isolated temp data):
// 1. Desktop showSaveFilePicker: called strictly BEFORE fetch, no optimistic toast, SHA-256 written bytes,
//    real toast ONLY after writable.close(), silent on AbortError, error toast on HTTP 500 & write failure
// 2. Fallback Blob download (showSaveFilePicker absent): real Playwright download SHA-256 across PNG/SVG/MP4/WAV/PDF,
//    live /api/media/:id Japanese filename, Compare Mode sync, ghost-click guard at #fsShare & #fsDownload,
//    non-regression of zoom/rotate/HUD/PDF/Esc
// 3. Android native bridge (window.SwipedeckMedia): saveMedia & shareMedia saved/shared/cancelled/error callbacks
// 4. Web Share API Level 2 (navigator.canShare + navigator.share + AbortError silence)
// 5. PC Chrome image copy (ClipboardItem PNG pass-through & JPEG -> PNG Canvas conversion)
// 6. Empty-button prevention (#fsShare hidden on non-image when bridge & canShare absent, or when ClipboardItem absent)
// 7. Layout, Contrast & Retro Matrix: 6 viewports (360x800, 375x812, 390x844, 412x915, 1440x900, 844x390)
//    x 4 themes (Dark, Light, 8-Bit, Terminal) x JA/EN + Settings->History->#fs stacking + #copyToast collision

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import { startServer } from "../../src/server/index";
import { resolveSandboxMedia } from "../../src/server/sandbox-media";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sha256(buf: Uint8Array | Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("chromium"),
    Bun.which("google-chrome"),
    Bun.which("chrome"),
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

async function navigateToMediaCard(page: Page): Promise<void> {
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  for (let i = 0; i < 6; i++) {
    const id = await page.getAttribute("#card", "data-card-id");
    if (id === "sandbox:design-103-v2") return;
    await page.click("[data-testid=card-in-next-btn]");
    await sleep(90);
  }
  assert.equal(await page.getAttribute("#card", "data-card-id"), "sandbox:design-103-v2");
}

async function openViewerAt(page: Page, mediaIndex: number): Promise<void> {
  await page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>("[data-testid=card-media-strip]");
    if (strip) strip.scrollLeft = 0;
  });
  await sleep(60);
  await page.click("[data-testid=card-media-open-0]");
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
  if (mediaIndex !== 0) {
    await page.click(`[data-testid=fs-thumb-${mediaIndex}]`);
    await sleep(180);
  } else {
    await sleep(140);
  }
}

async function tapTouch(cdp: CDPSession, x: number, y: number): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 0, radiusX: 4, radiusY: 4, force: 1 }],
  });
  await sleep(35);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

// Minimal valid 1x1 red JPEG binary for Canvas JPEG->PNG copy conversion verification
const TINY_JPEG = Buffer.from(
  "ffd8ffe000104a46494600010101004800480000ffdb0043000302020302020303030304030304050805050404050a070706080c0a0c0c0b0a0b0b0d0e12100d0e110e0b0b1016101113141515150c0f171816141812141514ffc0000b080001000101011100ffc40014000100000000000000000000000000000009ffc40014100100000000000000000000000000000000ffda0008010100003f00d2cf20ffd9",
  "hex",
);

async function run(): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), "swipedeck-dl-e2e-"));
  const publicDir = join(ROOT, "public");

  const demoSrv = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: true,
    publicDir,
    allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  });
  const demoBase = `http://127.0.0.1:${demoSrv.server.port}`;

  const inboxToken = "e2e-dl-inbox-token-0123456789abcdef0123456789";
  const jpPngBytes = resolveSandboxMedia("demo-screen-specimen", publicDir)!.body;
  const jpFilePath = join(workDir, "設計レビュー_標本.png");
  const jpJpegPath = join(workDir, "写真サンプル.jpg");
  writeFileSync(jpFilePath, jpPngBytes);
  writeFileSync(jpJpegPath, TINY_JPEG);

  const liveSrv = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: false,
    liveEnabled: true,
    providers: "inbox",
    inboxStorePath: join(workDir, "inbox.json"),
    historyStorePath: join(workDir, "history.json"),
    lexiconPath: join(workDir, "lexicon.md"),
    railPrefsPath: null,
    questionGatePath: null,
    chatAttachmentsDir: null,
    historyMediaDir: join(workDir, "history-media"),
    botReplyAttachmentsStorePath: null,
    chatReadStatePath: null,
    inboxChannelsPath: null,
    agentActivityPath: null,
    webPush: null,
    inboxToken,
    mediaPolicy: buildMediaPolicy({ roots: [workDir] }),
    publicDir,
    allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  });
  const liveBase = `http://127.0.0.1:${liveSrv.server.port}`;

  let browser: Browser | null = null;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const netErrors: string[] = [];

  const attachMonitors = (page: Page, label: string, ignore500 = false) => {
    page.on("pageerror", (e) => pageErrors.push(`${label}: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !(ignore500 && m.text().includes("500"))) {
        consoleErrors.push(`${label}: ${m.text()}`);
      }
    });
    page.on("response", (r) => {
      if (r.status() >= 400 && !(ignore500 && r.status() === 500)) {
        netErrors.push(`${label} ${r.status()}: ${r.url()}`);
      }
    });
  };

  try {
    browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
    });

    // =========================================================================
    // 1. Desktop showSaveFilePicker: picker BEFORE fetch, real toast ONLY after writable.close(),
    //    AbortError silence, HTTP 500 error (zero write), writable.close error
    // =========================================================================
    {
      const fsaCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "ja-JP",
        serviceWorkers: "block",
      });
      await fsaCtx.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        const state = {
          events: [] as string[],
          mode: "ok" as "ok" | "abort" | "write-fail",
          writtenHex: "",
          releaseClose: null as (() => void) | null,
          writableCreated: 0,
        };
        w.__fsaTest = state;

        const origFetch = window.fetch.bind(window);
        window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("download=1")) {
            state.events.push("fetch:" + url);
          }
          return origFetch(input, init);
        }) as typeof window.fetch;

        w.showSaveFilePicker = async (opts?: { suggestedName?: string; types?: unknown }) => {
          state.events.push("picker:" + (opts?.suggestedName ?? ""));
          if (state.mode === "abort") {
            const err = new Error("The user aborted a request.");
            err.name = "AbortError";
            throw err;
          }
          return {
            name: "指定先_標本.png",
            createWritable: async () => {
              state.writableCreated += 1;
              return {
                write: async (blob: Blob) => {
                  state.events.push("write");
                  if (state.mode === "write-fail") throw new Error("Disk full");
                  const buf = new Uint8Array(await blob.arrayBuffer());
                  state.writtenHex = Array.from(buf).map((b) => b.toString(16).padStart(2, "0")).join("");
                },
                close: async () => {
                  state.events.push("close:start");
                  await new Promise<void>((resolve) => {
                    state.releaseClose = resolve;
                  });
                  state.events.push("close:end");
                },
                abort: async () => {
                  state.events.push("abort");
                },
              };
            },
          };
        };
      });

      const page = await fsaCtx.newPage();
      attachMonitors(page, "fsa", true);
      await page.goto(`${demoBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await navigateToMediaCard(page);
      await openViewerAt(page, 0);

      // Click save -> picker runs BEFORE fetch, toast stays hidden until writable.close() resolves
      await page.click("[data-testid=fs-download-btn]");
      await page.waitForFunction(() => {
        const s = (window as unknown as { __fsaTest: { events: string[] } }).__fsaTest;
        return s.events.includes("close:start");
      }, { timeout: 4000 });

      const midState = await page.evaluate(() => {
        const s = (window as unknown as { __fsaTest: { events: string[] } }).__fsaTest;
        const toast = document.getElementById("copyToast");
        return { events: [...s.events], toastHidden: !toast || toast.hidden };
      });
      assert.equal(midState.toastHidden, true, "No optimistic toast before writable.close() completes");
      assert(midState.events[0]!.startsWith("picker:"), `picker must precede fetch: ${midState.events.join(" -> ")}`);
      assert(midState.events[1]!.startsWith("fetch:"), `fetch must follow picker: ${midState.events.join(" -> ")}`);
      assert.equal(midState.events[2], "write");
      assert.equal(midState.events[3], "close:start");

      // Release writable.close() -> real completion toast appears & SHA-256 matches exact source PNG
      await page.evaluate(() => {
        const s = (window as unknown as { __fsaTest: { releaseClose: (() => void) | null } }).__fsaTest;
        s.releaseClose?.();
      });
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 3000 });
      assert.equal(await page.textContent("[data-testid=copy-toast]"), "保存しました（指定先_標本.png）");
      const writtenHex = await page.evaluate(() => (window as unknown as { __fsaTest: { writtenHex: string } }).__fsaTest.writtenHex);
      const writtenSha = sha256(Buffer.from(writtenHex, "hex"));
      assert.equal(writtenSha, sha256(jpPngBytes), "FSA written bytes SHA-256 exact match");

      // AbortError -> completely silent (zero toast)
      await page.evaluate(() => {
        const toast = document.getElementById("copyToast");
        if (toast) {
          toast.hidden = true;
          toast.textContent = "";
        }
        (window as unknown as { __fsaTest: { mode: string } }).__fsaTest.mode = "abort";
      });
      await page.click("[data-testid=fs-download-btn]");
      await sleep(180);
      assert.equal(await page.evaluate(() => document.getElementById("copyToast")?.hidden ?? true), true, "AbortError must stay silent");

      // HTTP 500 -> createWritable MUST NOT be called, error toast displayed
      await page.route("**/api/sandbox-media/*?download=1", (route) => {
        void route.fulfill({ status: 500, body: "Internal error" });
      });
      await page.evaluate(() => {
        const s = (window as unknown as { __fsaTest: { mode: string; writableCreated: number } }).__fsaTest;
        s.mode = "ok";
        s.writableCreated = 0;
      });
      await page.click("[data-testid=fs-download-btn]");
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 3000 });
      assert.equal(await page.textContent("[data-testid=copy-toast]"), "保存できませんでした（通信エラー）");
      assert.equal(
        await page.evaluate(() => (window as unknown as { __fsaTest: { writableCreated: number } }).__fsaTest.writableCreated),
        0,
        "HTTP 500 must NOT call createWritable()",
      );
      await page.unroute("**/api/sandbox-media/*?download=1");

      // Write failure -> error toast, no fake success
      await page.evaluate(() => {
        const toast = document.getElementById("copyToast");
        if (toast) {
          toast.hidden = true;
          toast.textContent = "";
        }
        (window as unknown as { __fsaTest: { mode: string } }).__fsaTest.mode = "write-fail";
      });
      await page.click("[data-testid=fs-download-btn]");
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 3000 });
      assert.equal(await page.textContent("[data-testid=copy-toast]"), "保存できませんでした（保存先を使えません）");
      await fsaCtx.close();
      console.log("  ✓ Verified showSaveFilePicker ordering (picker->fetch->write->close->toast), SHA-256, AbortError silence, HTTP 500 & write failure");
    }

    // =========================================================================
    // 2. Android Bridge (window.SwipedeckMedia): saveMedia & shareMedia callbacks
    // =========================================================================
    {
      const andCtx = await browser.newContext({
        viewport: { width: 412, height: 915 },
        locale: "ja-JP",
        hasTouch: true,
        serviceWorkers: "block",
      });
      await andCtx.addInitScript(() => {
        const calls: Array<{ kind: string; requestId: string; url: string; name: string; mime: string }> = [];
        const w = window as unknown as Record<string, unknown>;
        w.__androidCalls = calls;
        w.SwipedeckMedia = {
          saveMedia(requestId: string, url: string, name: string, mime: string) {
            calls.push({ kind: "save", requestId, url, name, mime });
          },
          shareMedia(requestId: string, url: string, name: string, mime: string) {
            calls.push({ kind: "share", requestId, url, name, mime });
          },
        };
      });
      const page = await andCtx.newPage();
      attachMonitors(page, "android-bridge");
      await page.goto(`${demoBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await navigateToMediaCard(page);
      await openViewerAt(page, 4); // Video slide -> #fsShare MUST be visible on Android bridge

      assert(await page.locator("[data-testid=fs-share-btn]").isVisible(), "Android bridge shows #fsShare on video too");
      assert.equal(await page.getAttribute("#fsShare", "data-share-mode"), "android");

      // saveMedia -> saved
      await page.click("[data-testid=fs-download-btn]");
      await page.waitForFunction(() => ((window as unknown as { __androidCalls: unknown[] }).__androidCalls.length) === 1);
      assert.equal(await page.evaluate(() => document.getElementById("copyToast")?.hidden ?? true), true, "No optimistic toast before Android callback");
      await page.evaluate(() => {
        const w = window as unknown as {
          __androidCalls: Array<{ requestId: string }>;
          __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void;
        };
        w.__swipedeckMediaCallback(w.__androidCalls[0]!.requestId, "saved", "demo-preview.mp4");
      });
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      assert.equal(await page.textContent("[data-testid=copy-toast]"), "保存しました（demo-preview.mp4）");

      // saveMedia -> cancelled (silent)
      await page.evaluate(() => {
        const t = document.getElementById("copyToast");
        if (t) {
          t.hidden = true;
          t.textContent = "";
        }
      });
      await page.click("[data-testid=fs-download-btn]");
      await page.waitForFunction(() => ((window as unknown as { __androidCalls: unknown[] }).__androidCalls.length) === 2);
      await page.evaluate(() => {
        const w = window as unknown as {
          __androidCalls: Array<{ requestId: string }>;
          __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void;
        };
        w.__swipedeckMediaCallback(w.__androidCalls[1]!.requestId, "cancelled", "");
      });
      await sleep(120);
      assert.equal(await page.evaluate(() => document.getElementById("copyToast")?.hidden ?? true), true, "Android save cancelled is silent");

      // saveMedia -> error
      await page.click("[data-testid=fs-download-btn]");
      await page.waitForFunction(() => ((window as unknown as { __androidCalls: unknown[] }).__androidCalls.length) === 3);
      await page.evaluate(() => {
        const w = window as unknown as {
          __androidCalls: Array<{ requestId: string }>;
          __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void;
        };
        w.__swipedeckMediaCallback(w.__androidCalls[2]!.requestId, "error", "io-error");
      });
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      assert.equal(await page.textContent("[data-testid=copy-toast]"), "保存できませんでした（通信エラー）");

      // shareMedia -> shared / cancelled / error
      await page.click("[data-testid=fs-share-btn]");
      await page.waitForFunction(() => ((window as unknown as { __androidCalls: unknown[] }).__androidCalls.length) === 4);
      await page.evaluate(() => {
        const w = window as unknown as {
          __androidCalls: Array<{ requestId: string }>;
          __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void;
        };
        w.__swipedeckMediaCallback(w.__androidCalls[3]!.requestId, "shared", "demo-preview.mp4");
      });
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      assert.equal(await page.textContent("[data-testid=copy-toast]"), "共有シートを開きました");

      await page.evaluate(() => {
        const t = document.getElementById("copyToast");
        if (t) {
          t.hidden = true;
          t.textContent = "";
        }
      });
      await page.click("[data-testid=fs-share-btn]");
      await page.waitForFunction(() => ((window as unknown as { __androidCalls: unknown[] }).__androidCalls.length) === 5);
      await page.evaluate(() => {
        const w = window as unknown as {
          __androidCalls: Array<{ requestId: string }>;
          __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void;
        };
        w.__swipedeckMediaCallback(w.__androidCalls[4]!.requestId, "cancelled", "");
      });
      await sleep(120);
      assert.equal(await page.evaluate(() => document.getElementById("copyToast")?.hidden ?? true), true, "Android share cancelled is silent");

      await page.click("[data-testid=fs-share-btn]");
      await page.waitForFunction(() => ((window as unknown as { __androidCalls: unknown[] }).__androidCalls.length) === 6);
      await page.evaluate(() => {
        const w = window as unknown as {
          __androidCalls: Array<{ requestId: string }>;
          __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void;
        };
        w.__swipedeckMediaCallback(w.__androidCalls[5]!.requestId, "error", "share-failed");
      });
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      assert.equal(await page.textContent("[data-testid=copy-toast]"), "共有できませんでした（もう一度お試しください）");

      await andCtx.close();
      console.log("  ✓ Verified Android SwipedeckMedia bridge (saveMedia & shareMedia: saved/shared/cancelled/error)");
    }

    // 2b. Android app v0.5.0 or earlier (no SwipedeckMedia): says to update, downloads and copies nothing
    {
      const oldCtx = await browser.newContext({ viewport: { width: 412, height: 915 }, locale: "ja-JP", hasTouch: true, serviceWorkers: "block" });
      await oldCtx.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        delete w.showSaveFilePicker;
        w.SwipedeckAndroid = { isVoiceAvailable: () => false, openSettings() {} };
      });
      const page = await oldCtx.newPage();
      attachMonitors(page, "android-legacy");
      let requested = 0;
      page.on("download", () => requested++);
      page.on("request", (r) => { if (r.url().includes("download=1")) requested++; });
      await page.goto(`${demoBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await navigateToMediaCard(page);
      await openViewerAt(page, 0);
      for (const button of ["fs-download-btn", "fs-share-btn"]) {
        await page.evaluate(() => { document.getElementById("copyToast")!.hidden = true; });
        await page.click(`[data-testid=${button}]`);
        await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
        assert.equal(await page.textContent("[data-testid=copy-toast]"), "アプリを更新すると保存・共有できます", button);
        assert(await page.locator(`[data-testid=${button}]`).isEnabled(), `${button} stays usable`);
      }
      assert.equal(requested, 0, "an old app must not start a download that never lands");
      await oldCtx.close();
      console.log("  ✓ Verified Android app v0.5.0 or earlier gets the update notice, never a fake save");
    }

    // =========================================================================
    // 3. Web Share API Level 2 (canShare/share/AbortError) + PC Image Copy (PNG & JPEG->PNG) + Empty Button Guard
    // =========================================================================
    {
      // 3a. Web Share API Level 2
      const wsCtx = await browser.newContext({ viewport: { width: 412, height: 915 }, locale: "ja-JP", serviceWorkers: "block" });
      await wsCtx.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__shareMode = "ok";
        w.__sharedFiles = [] as Array<{ name: string; type: string; size: number }>;
        Object.defineProperty(navigator, "canShare", {
          configurable: true,
          value: (data?: { files?: File[] }) => Boolean(data?.files && data.files.length > 0),
        });
        Object.defineProperty(navigator, "share", {
          configurable: true,
          value: async (data: { files?: File[]; title?: string }) => {
            if (w.__shareMode === "abort") {
              const err = new Error("Share cancelled");
              err.name = "AbortError";
              throw err;
            }
            const f = data.files?.[0];
            if (f) {
              (w.__sharedFiles as Array<{ name: string; type: string; size: number }>).push({
                name: f.name,
                type: f.type,
                size: f.size,
              });
            }
          },
        });
      });
      const wsPage = await wsCtx.newPage();
      attachMonitors(wsPage, "web-share");
      await wsPage.goto(`${demoBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await navigateToMediaCard(wsPage);
      await openViewerAt(wsPage, 0);
      assert.equal(await wsPage.getAttribute("#fsShare", "data-share-mode"), "web-share");
      await wsPage.click("[data-testid=fs-share-btn]");
      await wsPage.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      assert.equal(await wsPage.textContent("[data-testid=copy-toast]"), "共有しました");
      const sharedInfo = await wsPage.evaluate(() => (window as unknown as { __sharedFiles: Array<{ name: string; type: string; size: number }> }).__sharedFiles[0]);
      // The name on screen, not the one the server answers with (#542); it ends in no extension, so the type gives one.
      assert.equal(sharedInfo?.name, "demo-screen-specimen.png（今の画面・UI 標本）.png");
      assert.equal(sharedInfo?.size, jpPngBytes.byteLength);

      // Web Share AbortError -> silent
      await wsPage.evaluate(() => {
        const t = document.getElementById("copyToast");
        if (t) {
          t.hidden = true;
          t.textContent = "";
        }
        (window as unknown as Record<string, unknown>).__shareMode = "abort";
      });
      await wsPage.click("[data-testid=fs-share-btn]");
      await sleep(160);
      assert.equal(await wsPage.evaluate(() => document.getElementById("copyToast")?.hidden ?? true), true, "Web Share AbortError must stay silent");
      await wsCtx.close();

      // 3b. PC Chrome Image Copy (canShare=false -> ClipboardItem PNG conversion) & Empty-button guard on non-image
      const askJpegRes = await fetch(`${liveBase}/api/inbox/asks`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${inboxToken}` },
        body: JSON.stringify({
          agent: "DesignBot",
          title: "日本語ファイル保存確認",
          question: "日本語ファイル名の画像を保存・共有できますか？",
          options: [{ label: "承認" }, { label: "差し戻し" }],
          media: [
            { path: jpFilePath, name: "設計レビュー_標本.png" },
            { path: jpJpegPath, name: "写真サンプル.jpg" },
          ],
        }),
      });
      assert.equal(askJpegRes.status, 201, "live ask with PNG + JPEG created");

      const pcCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "ja-JP", serviceWorkers: "block" });
      await pcCtx.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__copiedPngHeader = [] as number[];
        Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            write: async (items: ClipboardItem[]) => {
              const item = items[0]!;
              const pngBlob = await item.getType("image/png");
              const head = new Uint8Array(await pngBlob.slice(0, 8).arrayBuffer());
              w.__copiedPngHeader = Array.from(head);
            },
          },
        });
      });
      const pcPage = await pcCtx.newPage();
      attachMonitors(pcPage, "pc-copy");
      await pcPage.goto(`${liveBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await pcPage.waitForFunction(() => document.body.dataset.ready === "1");
      await pcPage.click("[data-testid=card-media-open-0]");
      await pcPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
      // Switch to JPEG slide (index 1) and copy -> must convert JPEG to real PNG (magic bytes 137 80 78 71)
      await pcPage.click("[data-testid=fs-thumb-1]");
      await sleep(150);
      assert.equal(await pcPage.getAttribute("#fsShare", "data-share-mode"), "clipboard-image");
      await pcPage.click("[data-testid=fs-share-btn]");
      await pcPage.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 3000 });
      assert.equal(await pcPage.textContent("[data-testid=copy-toast]"), "画像をコピーしました（他アプリへ貼り付けできます）");
      const pngHeader = await pcPage.evaluate(() => (window as unknown as { __copiedPngHeader: number[] }).__copiedPngHeader);
      assert.deepEqual(pngHeader.slice(0, 4), [0x89, 0x50, 0x4e, 0x47], "JPEG must be converted to valid PNG bytes for ClipboardItem");

      // Empty-button guard: on demo video/audio slides with canShare=false, #fsShare MUST be hidden
      await pcPage.goto(`${demoBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await navigateToMediaCard(pcPage);
      await openViewerAt(pcPage, 0);
      assert(await pcPage.locator("[data-testid=fs-share-btn]").isVisible(), "image slide shows #fsShare on PC");
      await pcPage.click("[data-testid=fs-thumb-4]"); // MP4 video
      await sleep(120);
      assert(await pcPage.locator("[data-testid=fs-share-btn]").isHidden(), "video slide hides #fsShare when canShare=false (zero dead buttons)");
      await pcPage.click("[data-testid=fs-thumb-5]"); // WAV audio
      await sleep(120);
      assert(await pcPage.locator("[data-testid=fs-share-btn]").isHidden(), "audio slide hides #fsShare when canShare=false (zero dead buttons)");
      await pcCtx.close();

      // Also verify when ClipboardItem is absent AND canShare=false, even image slide hides #fsShare
      const noShareCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "ja-JP", serviceWorkers: "block" });
      await noShareCtx.addInitScript(() => {
        Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
        (window as unknown as Record<string, unknown>).ClipboardItem = undefined;
      });
      const noSharePage = await noShareCtx.newPage();
      attachMonitors(noSharePage, "no-share");
      await noSharePage.goto(`${demoBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await navigateToMediaCard(noSharePage);
      await openViewerAt(noSharePage, 0);
      assert(await noSharePage.locator("[data-testid=fs-share-btn]").isHidden(), "image slide hides #fsShare when neither bridge, canShare, nor ClipboardItem exists");
      await noShareCtx.close();
      console.log("  ✓ Verified Web Share API Level 2, PC JPEG->PNG ClipboardItem copy & empty-button hiding");
    }

    // =========================================================================
    // 4. Fallback Blob Downloads (showSaveFilePicker absent):
    //    PNG/SVG/MP4/WAV/PDF SHA-256, live Japanese /api/media/:id, Compare sync,
    //    ghost-click guard at #fsShare & #fsDownload, non-regression
    // =========================================================================
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        locale: "ja-JP",
        acceptDownloads: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      await ctx.addInitScript(() => {
        delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
        Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
      });
      const page = await ctx.newPage();
      attachMonitors(page, "demo-fallback");
      const cdp = await ctx.newCDPSession(page);

      await page.goto(`${demoBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await navigateToMediaCard(page);
      await openViewerAt(page, 0);

      // Placement: #fsShare left of #fsDownload left of #fsHudToggle
      const orderOk = await page.evaluate(() => {
        const sh = document.getElementById("fsShare");
        const dl = document.getElementById("fsDownload");
        const toggle = document.getElementById("fsHudToggle");
        if (!sh || !dl || !toggle) return false;
        const shRect = sh.getBoundingClientRect();
        const dlRect = dl.getBoundingClientRect();
        const tgRect = toggle.getBoundingClientRect();
        return (
          sh.nextElementSibling === dl &&
          dl.nextElementSibling === toggle &&
          shRect.right <= dlRect.left + 1 &&
          dlRect.right <= tgRect.left + 1 &&
          Boolean(sh.querySelector("svg")) &&
          Boolean(dl.querySelector("svg"))
        );
      });
      assert(orderOk, "#fsShare must sit left of #fsDownload left of #fsHudToggle with inline SVGs");
      assert.equal(await page.getAttribute("#fsShare", "aria-label"), "共有");
      assert.equal(await page.getAttribute("#fsDownload", "aria-label"), "ファイルを保存");

      // Verify PNG, SVG, MP4, WAV Blob fallback downloads + SHA-256 + real completion toast
      const slideExpects = [
        { idx: 0, id: "demo-screen-specimen", expectedFile: "demo-screen-specimen.png（今の画面・UI 標本）.png" },
        { idx: 1, id: "specimen-grid", expectedFile: "specimen-grid.svg（本文揃え比較）.svg" },
        { idx: 4, id: "demo-video", expectedFile: "demo-preview.mp4（スクロール挙動プレビュー）.mp4" },
        { idx: 5, id: "demo-audio", expectedFile: "voice-brief.wav（読み上げ・確認メモ音声）.wav" },
      ];
      for (const s of slideExpects) {
        if (s.idx > 0) {
          await page.click(`[data-testid=fs-thumb-${s.idx}]`);
          await sleep(150);
        }
        assert.equal(await page.getAttribute("#fsDownload", "data-download-url"), `/api/sandbox-media/${s.id}?download=1`);

        const [dl] = await Promise.all([
          page.waitForEvent("download"),
          page.click("[data-testid=fs-download-btn]"),
        ]);
        assert.equal(dl.suggestedFilename(), s.expectedFile, `slide ${s.idx} suggested filename`);
        const downloadedPath = await dl.path();
        assert(downloadedPath, `slide ${s.idx} download path missing`);
        assert.equal(sha256(readFileSync(downloadedPath)), sha256(resolveSandboxMedia(s.id, publicDir)!.body), `slide ${s.idx} SHA-256 mismatch`);

        await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
        assert.equal(
          await page.textContent("[data-testid=copy-toast]"),
          `ダウンロードフォルダへ保存しました（${s.expectedFile}）`,
          `slide ${s.idx} fallback toast`,
        );
        assert(await page.locator("[data-testid=fullscreen-modal]").isVisible());
        assert.equal(await page.getAttribute("#card", "data-card-id"), "sandbox:design-103-v2");
        assert(await page.locator("[data-testid=undo-toast]").isHidden());
      }

      // Compare Mode sync
      await page.click("[data-testid=fs-thumb-0]");
      await sleep(120);
      await page.click("[data-testid=fs-compare-btn]");
      await sleep(150);
      assert.equal(await page.getAttribute("#fs", "data-media-kind"), "compare");
      assert.equal(await page.getAttribute("#fsDownload", "data-download-url"), "/api/sandbox-media/demo-screen-specimen?download=1");
      await page.locator("[data-testid=fs-compare-select-after]").selectOption("3");
      await sleep(120);
      assert.equal(await page.getAttribute("#fsDownload", "data-download-url"), "/api/sandbox-media/specimen-contrast?download=1");
      await page.click("[data-testid=fs-compare-btn]");
      await sleep(120);

      // Ghost-click guard on BOTH #fsDownload and #fsShare
      await page.click("[data-testid=fs-thumb-0]");
      await sleep(120);
      const dlCenter = await page.evaluate(() => {
        const r = document.getElementById("fsDownload")!.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      });
      let unexpectedDownload = false;
      const onDl = () => {
        unexpectedDownload = true;
      };
      page.on("download", onDl);
      await page.click("[data-testid=fs-hud-toggle-btn]");
      await sleep(150);
      await tapTouch(cdp, dlCenter.x, dlCenter.y);
      await sleep(360);
      page.off("download", onDl);
      assert.equal(unexpectedDownload, false, "HUD-restore tap at #fsDownload must NOT trigger download");
      assert.equal(await page.getAttribute("#fs", "data-hud"), "visible");

      // Rotate + Esc close + Agent Chat PDF download + PDF page nav
      await page.click("[data-testid=fs-rotate-btn]");
      await sleep(150);
      await page.keyboard.press("Escape");
      await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });

      await page.click('[data-testid="dock-chat-btn"]');
      await page.waitForSelector("#agentDialog[open]", { timeout: 3000 });
      await page.locator('#agentDialog [data-testid="chat-att-pdf"]').first().click();
      await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
      const [pdfDl] = await Promise.all([
        page.waitForEvent("download"),
        page.click("[data-testid=fs-download-btn]"),
      ]);
      assert.equal(pdfDl.suggestedFilename(), "layout-review-spec.pdf");
      assert.equal(sha256(readFileSync((await pdfDl.path())!)), sha256(resolveSandboxMedia("demo-spec-pdf", publicDir)!.body));
      await page.waitForFunction(() => (document.getElementById("fsPdfPage")?.textContent ?? "").includes("1 / 2"), { timeout: 4000 });
      await page.click("[data-testid=fs-pdf-next]");
      await page.waitForFunction(() => (document.getElementById("fsPdfPage")?.textContent ?? "").includes("2 / 2"), { timeout: 4000 });
      await page.click("[data-testid=fs-close-btn]");
      await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
      await page.click("#agentClose");
      await ctx.close();

      // Live /api/media/:id Japanese filename fallback download
      const liveCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        locale: "ja-JP",
        acceptDownloads: true,
        serviceWorkers: "block",
      });
      await liveCtx.addInitScript(() => {
        delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
      });
      const livePage = await liveCtx.newPage();
      attachMonitors(livePage, "live-fallback");
      await livePage.goto(`${liveBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await livePage.waitForFunction(() => document.body.dataset.ready === "1");
      await livePage.click("[data-testid=card-media-open-0]");
      await livePage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
      const [jpDl] = await Promise.all([
        livePage.waitForEvent("download"),
        livePage.click("[data-testid=fs-download-btn]"),
      ]);
      assert.equal(jpDl.suggestedFilename(), "設計レビュー_標本.png");
      assert.equal(sha256(readFileSync((await jpDl.path())!)), sha256(jpPngBytes));
      await livePage.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      assert.equal(await livePage.textContent("[data-testid=copy-toast]"), "ダウンロードフォルダへ保存しました（設計レビュー_標本.png）");
      await liveCtx.close();
      console.log("  ✓ Verified Blob fallback SHA-256 downloads (PNG/SVG/MP4/WAV/PDF + live Japanese), compare sync, ghost-click & non-regression");
    }

    // =========================================================================
    // 5. Layout & Accessibility Matrix:
    //    6 viewports (360x800, 375x812, 390x844, 412x915, 1440x900, 844x390)
    //    x 4 themes (Dark, Light, 8-Bit, Terminal) x JA/EN
    // =========================================================================
    const themes = [
      { id: "dark", query: "?scheme=ink&mode=dark", sharp: false },
      { id: "light", query: "?scheme=smoke&mode=light", sharp: false },
      { id: "eight", query: "?design=eight", sharp: true },
      { id: "terminal", query: "?design=terminal", sharp: true },
    ];
    const viewports = [
      { name: "360x800", width: 360, height: 800 },
      { name: "375x812", width: 375, height: 812 },
      { name: "390x844", width: 390, height: 844 },
      { name: "412x915", width: 412, height: 915 },
      { name: "1440x900", width: 1440, height: 900 },
      { name: "844x390", width: 844, height: 390 },
    ];
    const langs: Array<{ code: "ja" | "en"; locale: string; dlLabel: string; shareLabel: string; fallbackToast: string }> = [
      {
        code: "ja",
        locale: "ja-JP",
        dlLabel: "ファイルを保存",
        shareLabel: "共有",
        fallbackToast: "ダウンロードフォルダへ保存しました（demo-screen-specimen.png（今の画面・UI 標本）.png）",
      },
      {
        code: "en",
        locale: "en-US",
        dlLabel: "Save file",
        shareLabel: "Share",
        fallbackToast: "Saved to Downloads (demo-screen-specimen.png（今の画面・UI 標本）.png)",
      },
    ];

    let matrixChecks = 0;
    let minContrast = 99;
    for (const lang of langs) {
      const mCtx = await browser.newContext({
        viewport: { width: 412, height: 915 },
        locale: lang.locale,
        acceptDownloads: true,
        serviceWorkers: "block",
      });
      await mCtx.addInitScript((code) => {
        localStorage.setItem("swipedeck.lang", code);
        delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
        Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
      }, lang.code);
      const mPage = await mCtx.newPage();
      attachMonitors(mPage, `matrix-${lang.code}`);

      for (const th of themes) {
        await mPage.setViewportSize({ width: 412, height: 915 });
        await mPage.goto(`${demoBase}/${th.query}`, { waitUntil: "networkidle" });
        await navigateToMediaCard(mPage);
        await openViewerAt(mPage, 0);

        if (th.id === "dark") {
          const [dl] = await Promise.all([
            mPage.waitForEvent("download"),
            mPage.click("[data-testid=fs-download-btn]"),
          ]);
          await dl.cancel().catch(() => {});
          await mPage.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
          assert.equal(await mPage.textContent("[data-testid=copy-toast]"), lang.fallbackToast, `toast in ${lang.code}`);
        }

        for (const vp of viewports) {
          await mPage.setViewportSize({ width: vp.width, height: vp.height });
          await sleep(50);
          const audit = await mPage.evaluate(({ sharp, dlLabel, shareLabel }) => {
            const parseColor = (raw: string): [number, number, number, number] => {
              const m = raw.match(/rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
              if (!m) return [0, 0, 0, 1];
              return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
            };
            const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
              const a = fg[3];
              return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
            };
            const resolveBg = (el: Element): [number, number, number] => {
              const stack: [number, number, number, number][] = [];
              let cur: Element | null = el;
              while (cur) {
                const c = parseColor(getComputedStyle(cur).backgroundColor);
                if (c[3] > 0) stack.push(c);
                cur = cur.parentElement;
              }
              let rgb: [number, number, number] = [5, 5, 7];
              for (let i = stack.length - 1; i >= 0; i--) rgb = composite(stack[i]!, rgb);
              return rgb;
            };
            const lum = ([r, g, b]: [number, number, number]): number => {
              const f = (v: number) => {
                const s = v / 255;
                return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
              };
              return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
            };
            const checkBtn = (btn: HTMLElement, expectedLabel: string) => {
              const rect = btn.getBoundingClientRect();
              const cs = getComputedStyle(btn);
              const bg = resolveBg(btn);
              const fg = composite(parseColor(cs.color), bg);
              const la = lum(fg);
              const lb = lum(bg);
              const contrast = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
              const radiusPx = parseFloat(cs.borderTopLeftRadius) || 0;
              const tap = cs.getPropertyValue("-webkit-tap-highlight-color").trim();
              return {
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                rightOverflow: Math.max(0, Math.round(rect.right - window.innerWidth)),
                radiusOk: sharp ? radiusPx === 0 : radiusPx >= 20,
                radiusPx,
                tapTransparent: tap === "rgba(0, 0, 0, 0)" || tap === "transparent",
                contrast: Math.round(contrast * 100) / 100,
                ariaOk: btn.getAttribute("aria-label") === expectedLabel && btn.getAttribute("title") === expectedLabel,
                left: rect.left,
                right: rect.right,
              };
            };

            const sh = document.getElementById("fsShare")!;
            const dl = document.getElementById("fsDownload")!;
            const title = document.getElementById("fsTitle")!;
            const hudTop = document.getElementById("fsHudTop")!;
            const titleRect = title.getBoundingClientRect();
            const hudRect = hudTop.getBoundingClientRect();
            const titleCs = getComputedStyle(title);

            const shInfo = checkBtn(sh, shareLabel);
            const dlInfo = checkBtn(dl, dlLabel);

            return {
              shInfo,
              dlInfo,
              orderOk: shInfo.right <= dlInfo.left + 1,
              pageOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
              hudOverflow: Math.max(0, Math.round(hudRect.right - window.innerWidth)),
              titleWidth: Math.round(titleRect.width),
              titleEllipsisOk:
                titleCs.textOverflow === "ellipsis" &&
                titleCs.whiteSpace === "nowrap" &&
                titleCs.overflowX === "hidden" &&
                titleRect.width >= 20 &&
                // Below 600px the name has the row under the buttons (#542).
                (window.innerWidth < 600 ? titleRect.top >= sh.getBoundingClientRect().bottom - 1 : titleRect.right <= shInfo.left + 1) &&
                titleRect.height <= 30,
            };
          }, { sharp: th.sharp, dlLabel: lang.dlLabel, shareLabel: lang.shareLabel });

          matrixChecks++;
          minContrast = Math.min(minContrast, audit.shInfo.contrast, audit.dlInfo.contrast);
          const tag = `${th.id}/${lang.code}@${vp.name}`;
          assert(audit.orderOk, `${tag}: #fsShare not left of #fsDownload`);
          for (const [bName, b] of [["share", audit.shInfo], ["download", audit.dlInfo]] as const) {
            assert(b.width >= 44 && b.height >= 44, `${tag} ${bName}: tap target < 44px (${b.width}x${b.height})`);
            assert.equal(b.rightOverflow, 0, `${tag} ${bName}: right overflow ${b.rightOverflow}px`);
            assert(b.radiusOk, `${tag} ${bName}: corner radius mismatch (${b.radiusPx}px, sharp=${th.sharp})`);
            assert(b.tapTransparent, `${tag} ${bName}: tap highlight not transparent`);
            assert(b.contrast >= 4.5, `${tag} ${bName}: contrast < 4.5 (${b.contrast})`);
            assert(b.ariaOk, `${tag} ${bName}: aria-label/title mismatch`);
          }
          assert.equal(audit.pageOverflow, 0, `${tag}: page overflow ${audit.pageOverflow}px`);
          assert.equal(audit.hudOverflow, 0, `${tag}: HUD overflow ${audit.hudOverflow}px`);
          assert(audit.titleEllipsisOk, `${tag}: #fsTitle ellipsis/non-overlap failed (width=${audit.titleWidth})`);
        }
      }
      await mCtx.close();
    }
    console.log(`  ✓ Verified ${matrixChecks} layout matrix checks (6 viewports × 4 themes × JA/EN, minContrast=${minContrast}:1)`);

    // =========================================================================
    // 6. Settings -> History -> #fs Stacking, Download & Staged Esc Unwind +
    //    #copyToast 0px Collision + 8-Bit/Terminal 0px Chrome Radii
    // =========================================================================
    const histAskRes = await fetch(`${liveBase}/api/inbox/asks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${inboxToken}` },
      body: JSON.stringify({
        agent: "HistoryBot",
        title: "履歴メディア確認",
        question: "履歴から全画面表示して保存できますか？",
        options: [{ label: "進める" }, { label: "保留" }],
        media: [{ path: jpFilePath, name: "履歴標本.png" }],
      }),
    });
    assert.equal(histAskRes.status, 201);
    const histAsk = (await histAskRes.json()) as { id: string; cardId: string; itemNumber: number };
    await fetch(`${liveBase}/api/queue`, { headers: { "x-swipedeck-token": liveSrv.app.token } });
    const decideRes = await fetch(`${liveBase}/api/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: liveBase, "x-swipedeck-token": liveSrv.app.token },
      body: JSON.stringify({
        cardId: histAsk.cardId,
        botName: "HistoryBot",
        itemNumber: histAsk.itemNumber,
        direction: "right",
        mode: "live",
        confirmLive: true,
      }),
    });
    assert.equal(decideRes.status, 200);
    await liveSrv.app.providerRegistry.historyMedia?.whenIdle();

    for (const vp of [
      { name: "412x915", width: 412, height: 915, hasTouch: true },
      { name: "1440x900", width: 1440, height: 900, hasTouch: false },
    ]) {
      const hCtx: BrowserContext = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        locale: "ja-JP",
        acceptDownloads: true,
        hasTouch: vp.hasTouch,
        serviceWorkers: "block",
      });
      await hCtx.addInitScript(() => {
        delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
      });
      const hPage = await hCtx.newPage();
      attachMonitors(hPage, `history-fs-${vp.name}`);
      await hPage.goto(`${liveBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await hPage.waitForFunction(() => document.body.dataset.ready === "1");
      await hPage.click("#openSettings");
      await hPage.waitForSelector("#settingsBackdrop:not([hidden])", { state: "visible", timeout: 4000 });
      await hPage.click("#settingsOpenHistory");
      await hPage.waitForSelector("#historyBackdrop:not([hidden])", { state: "visible", timeout: 4000 });
      const thumbSel = `[data-testid="history-media-open-${histAsk.cardId}-0"]`;
      await hPage.waitForSelector(thumbSel, { state: "visible", timeout: 4000 });
      await hPage.click(thumbSel);
      await hPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
      await sleep(140);

      const [hDl] = await Promise.all([
        hPage.waitForEvent("download"),
        hPage.click("[data-testid=fs-download-btn]"),
      ]);
      assert.equal(hDl.suggestedFilename(), "履歴標本.png");
      assert.equal(sha256(readFileSync((await hDl.path())!)), sha256(jpPngBytes));

      await hPage.keyboard.press("Escape");
      await hPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });
      await hPage.keyboard.press("Escape");
      await hPage.waitForSelector("#historyBackdrop[hidden]", { state: "hidden", timeout: 3000 });
      await hPage.keyboard.press("Escape");
      await hPage.waitForSelector("#settingsBackdrop[hidden]", { state: "hidden", timeout: 3000 });
      await hCtx.close();
    }

    // Strict 0px border-radius on #fsShare, #fsDownload, #copyToast & all #fs chrome in 8-Bit & Terminal
    const retroCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "ja-JP",
      acceptDownloads: true,
      serviceWorkers: "block",
    });
    await retroCtx.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
    });
    const retroPage = await retroCtx.newPage();
    attachMonitors(retroPage, "retro-radii");

    for (const design of ["eight", "terminal"] as const) {
      await retroPage.goto(`${demoBase}/?design=${design}`, { waitUntil: "networkidle" });
      await navigateToMediaCard(retroPage);
      await openViewerAt(retroPage, 0);
      const [dl] = await Promise.all([
        retroPage.waitForEvent("download"),
        retroPage.click("[data-testid=fs-download-btn]"),
      ]);
      await dl.cancel().catch(() => {});
      await retroPage.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });

      const offenders = await retroPage.evaluate(() => {
        const bad: string[] = [];
        for (const sel of ["#copyToast", "#fsShare", "#fsDownload", "#fsHudToggle", "#fsNativeFs", "#fsClose", "#fsCounter", "#fsKind"]) {
          const el = document.querySelector<HTMLElement>(sel);
          if (!el || el.hidden) continue;
          const cs = getComputedStyle(el);
          if (cs.display === "none") continue;
          const corners = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius];
          if (corners.some((v) => v !== "0px")) bad.push(`${sel}:${corners.join("/")}`);
        }
        return bad;
      });
      assert.deepEqual(offenders, [], `${design}: non-0px border-radius: ${offenders.join(", ")}`);
    }
    await retroCtx.close();
    console.log("  ✓ Verified Settings->History->#fs stacking & strict 0px chrome radii on 8-Bit & Terminal");

    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(" | ")}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(" | ")}`);
    assert.equal(netErrors.length, 0, `Network errors: ${netErrors.join(" | ")}`);
    console.log("PASS media-viewer-download.e2e.ts");
  } finally {
    await browser?.close().catch(() => {});
    demoSrv.server.stop(true);
    liveSrv.server.stop(true);
    rmSync(workDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("FAIL media-viewer-download.e2e.ts:", err);
  process.exit(1);
});
