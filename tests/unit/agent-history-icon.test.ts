import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

const ROOT = resolve(import.meta.dir, "../..");

describe("Item #382: Agent Chat header history icon structure & i18n", () => {
  let dom: InstalledDom;
  let i18n: typeof import("../../src/client/i18n");

  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    i18n = await import("../../src/client/i18n");
  });

  afterAll(() => dom.restore());

  test("index.template.html removes .thread-tabs and places #agentHistory left of #agentClose inside .thread-top", () => {
    const html = readFileSync(resolve(ROOT, "src/client/index.template.html"), "utf8");
    const start = html.indexOf('<dialog id="agentDialog"');
    const end = html.indexOf("</dialog>", start);
    expect(start).toBeGreaterThan(-1);
    const dialogHtml = html.slice(start, end);

    expect(dialogHtml).not.toContain("thread-tabs");
    expect(dialogHtml).not.toContain('id="agentMessages"');
    expect(dialogHtml).not.toContain('id="agentHistoryN"');
    expect(dialogHtml).not.toContain('id="agentRefresh"');

    const topStart = dialogHtml.indexOf('<div class="thread-top">');
    const topEnd = dialogHtml.indexOf("</div>\n  <div class=\"thread-history-bar\"", topStart);
    expect(topStart).toBeGreaterThan(-1);
    expect(topEnd).toBeGreaterThan(topStart);
    const topHtml = dialogHtml.slice(topStart, topEnd);

    const queueIdx = topHtml.indexOf('id="agentQueue"');
    const historyIdx = topHtml.indexOf('id="agentHistory"');
    const closeIdx = topHtml.indexOf('id="agentClose"');
    expect(queueIdx).toBeGreaterThan(-1);
    expect(historyIdx).toBeGreaterThan(queueIdx);
    expect(closeIdx).toBeGreaterThan(historyIdx);
    expect(topHtml).toContain('data-icon="history"');
    expect(topHtml).toContain('aria-pressed="false"');
    expect(dialogHtml).toContain('data-view="messages"');
    expect(dialogHtml).toContain('id="agentHistoryBar"');
    expect(dialogHtml).toContain('id="agentHistoryBack"');
  });

  test("58-agent-history-icon.css enforces 44x44px hit target and 8-Bit/Terminal sharp 0px corners, and 47-agent.css removes dead tab rules", () => {
    const css = readFileSync(resolve(ROOT, "src/client/styles/58-agent-history-icon.css"), "utf8");
    const agentCss = readFileSync(resolve(ROOT, "src/client/styles/47-agent.css"), "utf8");
    expect(css).toContain("#agentDialog .thread-history-btn");
    expect(css).toContain("width: 44px");
    expect(css).toContain("height: 44px");
    expect(css).toContain("min-width: 44px");
    expect(css).toContain("min-height: 44px");
    expect(css).toContain('html:is([data-design="eight"], [data-design="terminal"])');
    expect(css).toContain(".thread-close");
    expect(css).toContain("border-radius: 0");
    expect(css).toContain("min(94dvh");
    expect(css).toContain("min(86dvh");
    expect(css).toContain("touch-action: none");
    expect(agentCss).not.toContain(".thread-tabs");
    expect(agentCss).not.toContain(".thread-update");
  });

  test("sheet-header-pull pure helpers enforce slop, direction ratio, clamp, and distance/flick dismiss rules", async () => {
    const pull = await import("../../src/client/sheet-header-pull");
    // Slop & direction classification
    expect(pull.classifyHeaderPullMove(0, 0)).toBe("pending");
    expect(pull.classifyHeaderPullMove(4, 9)).toBe("pending");
    expect(pull.classifyHeaderPullMove(0, 11)).toBe("drag");
    expect(pull.classifyHeaderPullMove(10, 20)).toBe("drag");
    expect(pull.classifyHeaderPullMove(20, 12)).toBe("cancel"); // horizontal wins
    expect(pull.classifyHeaderPullMove(0, -15)).toBe("cancel"); // upward

    // Upward clamping
    expect(pull.clampHeaderPullOffset(-20)).toBe(0);
    expect(pull.clampHeaderPullOffset(0)).toBe(0);
    expect(pull.clampHeaderPullOffset(42.46)).toBe(42.5);

    // Distance & velocity dismiss thresholds
    expect(pull.shouldDismissHeaderPull({ distance: 0, elapsedMs: 100, dialogHeight: 800 })).toBe(false);
    expect(pull.shouldDismissHeaderPull({ distance: 30, elapsedMs: 260, dialogHeight: 800, velocityPxPerMs: 0.12 })).toBe(false);
    expect(pull.shouldDismissHeaderPull({ distance: 87, elapsedMs: 400, dialogHeight: 800, velocityPxPerMs: 0.2 })).toBe(false);
    expect(pull.shouldDismissHeaderPull({ distance: 88, elapsedMs: 500, dialogHeight: 800, velocityPxPerMs: 0.17 })).toBe(true);
    expect(pull.shouldDismissHeaderPull({ distance: 140, elapsedMs: 300, dialogHeight: 800 })).toBe(true);
    // Compact keyboard viewport (height=360 -> 18% = 64.8px)
    expect(pull.shouldDismissHeaderPull({ distance: 66, elapsedMs: 400, dialogHeight: 360, velocityPxPerMs: 0.15 })).toBe(true);
    // Fast downward flick >= 36px & >= 0.45 px/ms
    expect(pull.shouldDismissHeaderPull({ distance: 40, elapsedMs: 80, dialogHeight: 800, velocityPxPerMs: 0.5 })).toBe(true);
    expect(pull.shouldDismissHeaderPull({ distance: 35, elapsedMs: 50, dialogHeight: 800, velocityPxPerMs: 0.7 })).toBe(false);

    // Structural guards for P0 (child lostpointercapture) & P1 (window cleanup + unpressed mouse guard)
    const pullSrc = readFileSync(resolve(ROOT, "src/client/sheet-header-pull.ts"), "utf8");
    expect(pullSrc).toContain("if (event.target !== header) return;");
    expect(pullSrc).toContain('event.pointerType === "mouse" && (event.buttons & 1) === 0');
    expect(pullSrc).toContain('window.addEventListener("pointerup"');
    expect(pullSrc).toContain('window.addEventListener("blur"');
    expect(pullSrc).toContain("event.detail !== 0");
  });

  test("JA and EN i18n keys for agent history icon are present and balanced", () => {
    const keys = [
      "chat.historyOpen",
      "chat.historyClose",
      "chat.historyTitle",
      "chat.historyCount",
      "chat.backToMessages",
      "chat.retry",
    ] as const;
    for (const k of keys) {
      expect(i18n.JA[k]).toBeTruthy();
      expect(i18n.EN[k]).toBeTruthy();
    }
    expect(Object.keys(i18n.EN).sort()).toEqual(Object.keys(i18n.JA).sort());
    i18n.setLocale("ja", { persist: false });
    expect(i18n.t("chat.historyCount", { n: 4 })).toBe("回答履歴 · 4件");
    i18n.setLocale("en", { persist: false });
    expect(i18n.t("chat.historyCount", { n: 4 })).toBe("History · 4");
  });
});
