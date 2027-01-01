// #542: the version line at the bottom of settings, the notification switch that is left out where it
// cannot work, and the media routes / failure codes the page and the Android app must agree on.
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { detectAppVersion, isAndroidApp, notifyBatchWorks, notifySwitchWorks, pickerAccept, renderVersionLine } from "../../src/client/android-app";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { isServerAttachmentUrl } from "../../src/client/chat-attachments";
import { hasKey, resetLocaleForTests, setLocale } from "../../src/client/i18n";
import { androidFailReason } from "../../src/client/media-actions";
import { createApp } from "../../src/server/index";
import { ALLOWED_SERVER_MEDIA_PATHS, resolveDownloadTarget } from "../../src/shared/media-download";
import { CHAT_ATTACH_ACCEPT } from "../../src/shared/agent-chat";
import type { SummaryResponse } from "../../src/shared/types";
import { installMiniDom, MiniElement, type InstalledDom } from "./helpers/mini-dom";

const ROOT = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const media = { saveMedia() {}, shareMedia() {} };
const throwing = Object.defineProperty({}, "SwipedeckAndroid", { get() { throw new Error("Java object is gone"); } });

describe("app version", () => {
  let dom: InstalledDom | undefined;
  afterAll(() => {
    resetLocaleForTests();
    dom?.restore();
    delete (globalThis as Record<string, unknown>).window;
  });

  test("asks the app, and tells older apps apart by what they offer", () => {
    expect(detectAppVersion({ SwipedeckAndroid: { getAppVersion: () => "0.6.1" }, SwipedeckMedia: media })).toEqual({ kind: "exact", name: "0.6.1" });
    expect(detectAppVersion({ SwipedeckAndroid: { openSettings() {} }, SwipedeckMedia: media })).toEqual({ kind: "exact", name: "0.6.0" });
    expect(detectAppVersion({ SwipedeckAndroid: { openSettings() {} } })).toEqual({ kind: "legacy" });
    expect(detectAppVersion({})).toEqual({ kind: "browser" });
    expect(detectAppVersion(undefined)).toEqual({ kind: "browser" });
  });

  test("an app that does not answer is never mistaken for v0.6.0, and odd answers are not shown", () => {
    for (const getAppVersion of [() => "", () => null, () => "<b>1</b>", () => { throw new Error("gone"); }]) {
      expect(detectAppVersion({ SwipedeckAndroid: { getAppVersion }, SwipedeckMedia: media })).toEqual({ kind: "unknown" });
    }
  });

  test("the version method is called on the bridge itself (a WebView rejects a detached Java method)", () => {
    const bridge = { getAppVersion() { if (this !== bridge) throw new Error("Java bridge method can't be invoked on a non-injected object"); return "0.6.1"; } };
    expect(detectAppVersion({ SwipedeckAndroid: bridge })).toEqual({ kind: "exact", name: "0.6.1" });
  });

  test("an unanswered question is asked again; an answer is kept", () => {
    const answers = ["", "0.6.1"];
    let calls = 0;
    dom = installMiniDom();
    (globalThis as Record<string, unknown>).window = { SwipedeckAndroid: { getAppVersion: () => answers[calls++] ?? "9.9.9" } };
    const el = new MiniElement("p") as unknown as HTMLElement;
    setLocale("ja", { persist: false });
    renderVersionLine(el);
    expect(el.textContent).toBe(`SwipeDuck Androidアプリ（版数を確認中） · Web版 ${ASSET_VERSION}`);
    renderVersionLine(el);
    expect(el.textContent).toBe(`SwipeDuck Androidアプリ v0.6.1 · Web版 ${ASSET_VERSION}`);
    setLocale("en", { persist: false });
    renderVersionLine(el);
    expect(el.textContent).toBe(`SwipeDuck Android app v0.6.1 · Web ${ASSET_VERSION}`);
    expect(calls).toBe(2);
    // Two unbroken pieces: a narrow sheet can only break between the app and the page.
    expect(Array.from(el.children, (piece) => piece.textContent)).toEqual(["SwipeDuck Android app v0.6.1 ·", `Web ${ASSET_VERSION}`]);
  });

  test("the version is the last thing in the settings sheet, whatever sections are added", () => {
    const html = read("src/client/index.template.html");
    const from = html.indexOf('id="settingsSheet"');
    const sheet = html.slice(from, html.indexOf('id="drawerBackdrop"', from));
    const [, after] = sheet.split(/<p [^>]*id="settingsVersion"[^>]*><\/p>/);
    expect(after).toBeDefined();
    // Only closing tags may follow (then the next sheet's opening tag, cut at its id).
    expect(after!.replace(/<div class="sheet-backdrop" $/, "").replace(/<\/(?:div|section)>|\s/g, "")).toBe("");
  });
});

describe("file inputs (#567)", () => {
  const v050 = { SwipedeckAndroid: { openSettings() {} } };
  const v060 = { SwipedeckAndroid: { openSettings() {} }, SwipedeckMedia: media };

  test("an app older than v0.6.1 is only given types its picker takes", () => {
    // One type the picker in v0.5.0 / v0.6.0 does not know, and it opens nothing.
    for (const old of [v050, v060]) {
      expect(pickerAccept(CHAT_ATTACH_ACCEPT, old).split(",")).toEqual([
        "image/png", "image/jpeg", "image/webp", ".png", ".jpg", ".jpeg", ".webp",
        "application/pdf", ".pdf", "text/plain", ".txt", ".md", ".json",
      ]);
      const photos = "image/png,image/jpeg,image/webp,image/avif";
      expect(pickerAccept(photos, old)).toBe(photos);
    }
  });

  test("a browser and v0.6.1 or later get the whole list, even while the version does not answer", () => {
    const unanswered = { SwipedeckAndroid: { getAppVersion() { throw new Error("gone"); } }, SwipedeckMedia: media };
    for (const w of [{}, undefined, throwing, { SwipedeckAndroid: { getAppVersion: () => "0.6.1" }, SwipedeckMedia: media }, unanswered]) {
      expect(pickerAccept(CHAT_ATTACH_ACCEPT, w)).toBe(CHAT_ATTACH_ACCEPT);
    }
  });

  test("every place that sets the types of a file input goes through pickerAccept", () => {
    const files = (readdirSync(join(ROOT, "src/client"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
    const lines = files.flatMap((f) => read(`src/client/${f}`).split("\n")
      .filter((line) => /\.accept\s*=[^=]/.test(line)).map((line) => `${f}: ${line.trim()}`));
    expect(lines.length).toBe(4); // chat, card comment (also per question), background photo, agent icon
    expect(lines.filter((line) => !line.includes("= pickerAccept("))).toEqual([]);
  });
});

describe("notification switch", () => {
  const three = { getNotificationState() {}, setNotificationsEnabled() {}, setLiveMonitorEnabled() {} };

  test("a browser keeps its switch; legacy Android APKs hide it and new APKs enable it with all three methods", () => {
    expect(notifySwitchWorks({})).toBe(true);
    expect(notifySwitchWorks(undefined)).toBe(true);
    expect(notifySwitchWorks({ SwipedeckAndroid: { openSettings() {} } })).toBe(false);
    expect(notifySwitchWorks({ SwipedeckAndroid: three })).toBe(true);
    expect(notifySwitchWorks({ SwipedeckAndroid: three }, false)).toBe(false);
    expect(notifySwitchWorks(throwing)).toBe(false);
    expect(isAndroidApp(throwing)).toBe(false);
  });

  test("requires all three native methods; missing any one keeps the switch hidden", () => {
    for (const missing of Object.keys(three)) {
      expect(notifySwitchWorks({ SwipedeckAndroid: { ...three, [missing]: undefined } }), missing).toBe(false);
    }
  });

  test("the text about a switch that cannot be used is gone in both languages", () => {
    expect(hasKey("webPush.android")).toBe(false);
    expect(read("src/client/i18n.ts")).not.toMatch(/スイッチは使えません|switch does not work in the app/);
  });
});

describe("other notification rows in the Android app", () => {
  test("only the batch row is left out, and only there", () => {
    expect(notifyBatchWorks({})).toBe(true);
    expect(notifyBatchWorks(undefined)).toBe(true);
    expect(notifyBatchWorks({ SwipedeckAndroid: { openSettings() {} } })).toBe(false);
    expect(notifyBatchWorks(throwing)).toBe(false);
    expect(notifyBatchWorks({ SwipedeckAndroid: {} }, true)).toBe(true);
  });

  test("the summary the app builds notifications from follows the preview and the muted agents, not the batch size", async () => {
    const app = createApp({
      providers: "inbox", liveEnabled: true, demoMode: false, inboxToken: "a".repeat(40), inboxStorePath: null,
      historyStorePath: null, chatReadStatePath: null, lexiconPath: null, notifySettingsPath: null, railPrefsPath: null,
      questionGatePath: null, questionGateEnabled: false, allowedHosts: ["127.0.0.1"], mediaPolicy: { roots: [], denied: [] }, log: () => {},
    });
    app.inbox!.create({ agent: "Forge", title: "配色の確認", question: "進めますか？", options: [{ label: "進める" }] });
    app.inbox!.create({ agent: "Nova", title: "文言の確認", question: "進めますか？", options: [{ label: "進める" }] });
    const summary = async () => {
      const res = await app.fetch(new Request("http://127.0.0.1:4177/api/summary", { headers: { host: "127.0.0.1:4177" } }));
      const { serverTime: _serverTime, ...rest } = (await res.json()) as SummaryResponse;
      return rest;
    };
    try {
      const atOnce = await summary();
      expect(atOnce.pendingCount).toBe(2);
      app.notifySettings.update({ batchThreshold: 5, batchMaxWaitMin: 60 });
      expect(await summary()).toEqual(atOnce);

      expect(atOnce.topCards.map((c) => c.title)).toEqual(["", ""]);
      app.notifySettings.update({ showPreview: true });
      expect((await summary()).topCards.map((c) => c.title).sort()).toEqual(["文言の確認", "配色の確認"]);
      app.notifySettings.update({ mutedAgents: ["Nova"] });
      expect((await summary()).topCards.map((c) => c.bot)).toEqual(["Forge"]);
    } finally {
      app.inbox?.dispose();
    }
  });

  test("the app itself knows no batch setting (once it does, set APP_BATCHES_NOTIFICATIONS)", () => {
    const dir = "android/app/src/main/java/com/ximanuki/swipedeck";
    const sources = readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".kt"));
    expect(sources).toContain("NotificationDeduper.kt");
    for (const file of sources) expect(read(`${dir}/${file}`), file).not.toMatch(/batch(?:Threshold|MaxWait)|notify\/settings/i);
  });
});

describe("the page and the Android app agree", () => {
  const kotlin = read("android/app/src/main/java/com/ximanuki/swipedeck/AndroidMediaBridge.kt");

  // Android leaves out the agents' download route: it takes a token the app does not have, and no screen links to it.
  const AGENTS_ONLY = "/api/inbox/attachments/";

  test("both allow the same media routes, but for the agents' own", () => {
    const block = /val ALLOWED_MEDIA_PREFIXES = listOf\(([\s\S]*?)\n\s*\)/.exec(kotlin)?.[1];
    const android = [...(block ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const web = ALLOWED_SERVER_MEDIA_PATHS.map((re) => re.source.replace(/\\\//g, "/").replace(/^\^/, "").replace(/\[.*$/, ""));
    expect(web.length).toBeGreaterThan(0);
    expect(web).toContain(AGENTS_ONLY);
    expect([...android].sort()).toEqual(web.filter((route) => route !== AGENTS_ONLY).sort());
    expect(isServerAttachmentUrl(AGENTS_ONLY + "0".repeat(32))).toBe(false);
    for (const prefix of android) {
      expect(resolveDownloadTarget(prefix + "0".repeat(32), "a.png", "image/png", "https://deck.example"), prefix).not.toBeNull();
    }
  });

  test("every code a download can fail with has its own reason, and unknown codes stay generic", () => {
    const codes = [...kotlin.matchAll(/FetchMediaResult\.Error\("([a-z-]+)"\)/g)].map((m) => m[1]!);
    expect(codes).toContain("too-large");
    for (const code of [...codes, "io-error", "destination-error", "picker-unavailable"]) {
      expect(androidFailReason(code), code).not.toBe("other");
    }
    expect(androidFailReason("http-404")).toBe("missing");
    expect(androidFailReason("http-500")).toBe("network");
    expect(androidFailReason("no-space")).toBe("noSpace");
    expect(androidFailReason("origin-mismatch")).toBe("other");
    expect(androidFailReason("https://deck.example/api/media/x")).toBe("other");
  });

  test("the default build is v0.6.4 (10)", () => {
    const gradle = read("android/app/build.gradle.kts");
    expect(gradle).toMatch(/versionCode = .*\?: 10\n/);
    expect(gradle).toMatch(/versionName = .*\?: "0\.6\.4"\n/);
  });
});
