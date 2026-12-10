import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { HistoryRecord } from "../../src/shared/types";
import { classifyDiffLine, formatCountdown, getNotificationPreference, setNotificationPreference } from "../../src/client/feature-utils";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

let dom: InstalledDom;
let i18n: typeof import("../../src/client/i18n");
let cardView: typeof import("../../src/client/card-view");
let history: typeof import("../../src/client/sheets/history");

beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  i18n = await import("../../src/client/i18n");
  cardView = await import("../../src/client/card-view");
  history = await import("../../src/client/sheets/history");
});

afterAll(() => dom.restore());
afterEach(() => {
  i18n.resetLocaleForTests();
  localStorage.removeItem(i18n.LOCALE_STORAGE_KEY);
});

describe("Wave 3 helpers", () => {
  test("formatCountdown covers minutes, urgent seconds, expired, and both locales", () => {
    expect(formatCountdown(10_000_000 + 252_000, "ja", 10_000_000)).toBe("残り 4:12");
    expect(formatCountdown(10_000_000 + 45_000, "ja", 10_000_000)).toBe("残り 45 秒");
    expect(formatCountdown(10_000_000 + 45_000, "en", 10_000_000)).toBe("45s left");
    expect(formatCountdown(10_000_000 + 252_000, "en", 10_000_000)).toBe("4:12 left");
    expect(formatCountdown(10_000_000 + 3_720_000, "ja", 10_000_000)).toBe("残り 1時間 2分");
    expect(formatCountdown(10_000_000 + 3_720_000, "en", 10_000_000)).toBe("1h 2m left");
    expect(formatCountdown(10_000_000, "ja", 10_000_000)).toBe("待機期限超過");
    expect(formatCountdown(10_000_000, "en", 10_000_001)).toBe("Timed out");
  });

  test("classifyDiffLine recognizes additions, deletions, hunks and context", () => {
    expect(classifyDiffLine("+ added")).toBe("add");
    expect(classifyDiffLine("- removed")).toBe("del");
    expect(classifyDiffLine("@@ -1 +1 @@")).toBe("hunk");
    expect(classifyDiffLine(" unchanged")).toBe("plain");
  });

  test("notification preference reads and writes only the expected localStorage value", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    expect(getNotificationPreference(storage)).toBe(false);
    setNotificationPreference(true, storage);
    expect(values.get("swipedeck.notify")).toBe("1");
    expect(getNotificationPreference(storage)).toBe(true);
    setNotificationPreference(false, storage);
    expect(getNotificationPreference(storage)).toBe(false);
  });

  test("JA and EN dictionaries have identical keys and interpolation placeholders", () => {
    const jaKeys = Object.keys(i18n.JA).sort();
    const enKeys = Object.keys(i18n.EN).sort();
    expect(enKeys).toEqual(jaKeys);
    const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of jaKeys as Array<keyof typeof i18n.JA>) {
      expect(placeholders(i18n.EN[key])).toEqual(placeholders(i18n.JA[key]));
    }
  });

  test("code blocks render hostile payload as text nodes, default index 0 open, and classify diff rows", () => {
    i18n.setLocale("en", { persist: false });
    const payload = "+<script>window.pwned=1</script>\n-<img src=x onerror=alert(1)>\n@@ section";
    const details = cardView.renderCodeBlock({ label: "patch.diff", lang: "diff", content: payload });
    expect(details.getAttribute("data-testid")).toBe("card-code-block");
    expect(details.open).toBe(true);
    expect(details.dataset.codeIdx).toBe("0");
    expect(details.querySelector("script")).toBeNull();
    expect(details.querySelector("img")).toBeNull();
    expect(details.querySelectorAll(".code-line").length).toBe(3);
    expect(details.querySelector(".diff-add")?.textContent).toBe("+<script>window.pwned=1</script>");
    expect(details.querySelector(".diff-del")?.textContent).toBe("-<img src=x onerror=alert(1)>");
    expect(details.querySelector(".diff-hunk")?.textContent).toBe("@@ section");
    const second = cardView.renderCodeBlock({ label: "second.ts", lang: "ts", content: "const x = 1;" }, 1);
    expect(second.open).toBe(false);
    expect(second.dataset.codeIdx).toBe("1");
  });

  test("service worker template explicitly bypasses /api/ and /mcp traffic", async () => {
    const sw = await Bun.file(new URL("../../src/client/sw.template.js", import.meta.url)).text();
    expect(sw).toContain('url.pathname.startsWith("/api/") || url.pathname === "/mcp"');
  });

  test("history rows localize kind badges in Japanese and English", () => {
    const record: HistoryRecord = {
      id: "history-test",
      cardId: "inbox:1",
      source: "inbox",
      agent: "sample-agent",
      itemNumber: 7,
      title: "Test entry",
      kind: "decide",
      summary: "Selected option",
      answeredAt: 1_700_000_000_000,
    };
    const list = document.createElement("ul");
    i18n.setLocale("ja", { persist: false });
    history.renderHistoryList(list as unknown as HTMLElement, [record], 1_700_000_000_000);
    expect(list.querySelector(".hist-kind")?.textContent).toBe("決裁");
    i18n.setLocale("en", { persist: false });
    history.renderHistoryList(list as unknown as HTMLElement, [record], 1_700_000_000_000);
    expect(list.querySelector(".hist-kind")?.textContent).toBe("Decision");
    expect(list.querySelector(".bot-av-hist")).not.toBeNull();
  });

  test("history rows omit avatar image when agent name is empty or invalid (prevents 400 requests)", () => {
    for (const badAgent of ["", "   ", "-flag", "../passwd", "a<b"]) {
      const row = history.historyRow(
        {
          id: `hist-${badAgent}`,
          cardId: "inbox:99",
          source: "inbox",
          agent: badAgent,
          itemNumber: 1,
          title: "Invalid agent test",
          kind: "decide",
          summary: "Done",
          answeredAt: 1_700_000_000_000,
        },
        1_700_000_000_000,
      );
      expect(row.querySelector("img"), JSON.stringify(badAgent)).toBeNull();
    }
    const validRow = history.historyRow(
      {
        id: "hist-valid",
        cardId: "inbox:100",
        source: "inbox",
        agent: "Antigravity",
        itemNumber: 2,
        title: "Valid agent test",
        kind: "decide",
        summary: "Done",
        answeredAt: 1_700_000_000_000,
      },
      1_700_000_000_000,
    );
    expect(validRow.querySelector("img.bot-av-hist")).not.toBeNull();
  });

  test("history rows render official avatar + MCP askId copy pill for inbox items and NEVER copy pill for Orca items", () => {
    const askHex = "a1b2c3d4e5f60718293a4b5c";
    const inboxRow = history.historyRow(
      {
        id: "hist-inbox-coexist",
        cardId: `inbox:${askHex}`,
        source: "inbox",
        agent: "Google Antigravity",
        itemNumber: 12,
        title: "Approve production deploy",
        kind: "decide",
        summary: "Shipped",
        answeredAt: 1_700_000_000_000,
      },
      1_700_000_000_000,
    );
    const inboxAv = inboxRow.querySelector("img.bot-av-hist") as HTMLImageElement | null;
    expect(inboxAv).not.toBeNull();
    expect(inboxAv?.src).toContain("/api/bot-avatar/Google%20Antigravity?theme=");
    const copyBtn = inboxRow.querySelector(".hist-meta button");
    expect(copyBtn).not.toBeNull();
    expect(copyBtn?.getAttribute("data-testid")).toBe(`history-askid-copy-${askHex}`);

    const orcaRow = history.historyRow(
      {
        id: "hist-orca-no-copy",
        cardId: `inbox:${askHex}`,
        source: "orca",
        agent: "Orca",
        itemNumber: 42,
        title: "Orca orchestration decision",
        kind: "decide",
        summary: "Approved",
        answeredAt: 1_700_000_000_000,
      },
      1_700_000_000_000,
    );
    expect(orcaRow.querySelector("img.bot-av-hist")).not.toBeNull();
    expect(orcaRow.querySelector(".hist-meta")).toBeNull();
  });
});
