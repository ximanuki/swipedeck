// #542: the version line at the bottom of settings, the notification switch that is left out where it
// cannot work, and the media routes / failure codes the page and the Android app must agree on.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { detectAppVersion, isAndroidApp, notifySwitchWorks, renderVersionLine } from "../../src/client/android-app";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { hasKey, resetLocaleForTests, setLocale } from "../../src/client/i18n";
import { androidFailReason } from "../../src/client/media-actions";
import { ALLOWED_SERVER_MEDIA_PATHS, resolveDownloadTarget } from "../../src/shared/media-download";

const ROOT = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const media = { saveMedia() {}, shareMedia() {} };
const throwing = Object.defineProperty({}, "SwipedeckAndroid", { get() { throw new Error("Java object is gone"); } });

describe("app version", () => {
  afterAll(() => {
    resetLocaleForTests();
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
    (globalThis as Record<string, unknown>).window = { SwipedeckAndroid: { getAppVersion: () => answers[calls++] ?? "9.9.9" } };
    const el = { textContent: "" } as unknown as HTMLElement;
    setLocale("ja", { persist: false });
    renderVersionLine(el);
    expect(el.textContent).toBe(`SwipeDeck Androidアプリ（版数を確認中） · Web版 ${ASSET_VERSION}`);
    renderVersionLine(el);
    expect(el.textContent).toBe(`SwipeDeck Androidアプリ v0.6.1 · Web版 ${ASSET_VERSION}`);
    setLocale("en", { persist: false });
    renderVersionLine(el);
    expect(el.textContent).toBe(`SwipeDeck Android app v0.6.1 · Web ${ASSET_VERSION}`);
    expect(calls).toBe(2);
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

describe("notification switch", () => {
  const three = { getNotificationState() {}, setNotificationsEnabled() {}, setLiveMonitorEnabled() {} };

  test("a browser keeps its switch; the Android app has none while nothing connects it", () => {
    expect(notifySwitchWorks({})).toBe(true);
    expect(notifySwitchWorks(undefined)).toBe(true);
    expect(notifySwitchWorks({ SwipedeckAndroid: { openSettings() {} } })).toBe(false);
    expect(notifySwitchWorks({ SwipedeckAndroid: three })).toBe(false);
    expect(notifySwitchWorks(throwing)).toBe(false);
    expect(isAndroidApp(throwing)).toBe(false);
  });

  test("once connected (PR #13) it takes all three native methods", () => {
    expect(notifySwitchWorks({ SwipedeckAndroid: three }, true)).toBe(true);
    for (const missing of Object.keys(three)) {
      expect(notifySwitchWorks({ SwipedeckAndroid: { ...three, [missing]: undefined } }, true), missing).toBe(false);
    }
  });

  test("the text about a switch that cannot be used is gone in both languages", () => {
    expect(hasKey("webPush.android")).toBe(false);
    expect(read("src/client/i18n.ts")).not.toMatch(/スイッチは使えません|switch does not work in the app/);
  });
});

describe("the page and the Android app agree", () => {
  const kotlin = read("android/app/src/main/java/com/ximanuki/swipedeck/AndroidMediaBridge.kt");

  test("both allow the same media routes", () => {
    const block = /val ALLOWED_MEDIA_PREFIXES = listOf\(([\s\S]*?)\n\s*\)/.exec(kotlin)?.[1];
    const android = [...(block ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const web = ALLOWED_SERVER_MEDIA_PATHS.map((re) => re.source.replace(/\\\//g, "/").replace(/^\^/, "").replace(/\[.*$/, ""));
    expect(web.length).toBeGreaterThan(0);
    expect([...android].sort()).toEqual([...web].sort());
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
    expect(androidFailReason("origin-mismatch")).toBe("other");
    expect(androidFailReason("https://deck.example/api/media/x")).toBe("other");
  });

  test("the default build is v0.6.1 (7)", () => {
    const gradle = read("android/app/build.gradle.kts");
    expect(gradle).toMatch(/versionCode = .*\?: 7\n/);
    expect(gradle).toMatch(/versionName = .*\?: "0\.6\.1"\n/);
  });
});
