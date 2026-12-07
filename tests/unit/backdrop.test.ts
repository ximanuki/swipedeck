// Round 19c: scrim ghost-click guard (src/client/backdrop.ts).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BACKDROP_OPEN_GUARD_MS, shouldDismissBackdrop } from "../../src/client/backdrop";
import { clientSource } from "./helpers/client-source";

const ROOT = resolve(import.meta.dir, "../..");

describe("Round 19c backdrop dismissal guard", () => {
  test("dismisses only for a press that started on the scrim, landed on the scrim, >= 250 ms after opening", () => {
    expect(BACKDROP_OPEN_GUARD_MS).toBe(250);
    expect(shouldDismissBackdrop({ targetIsBackdrop: true, pressStartedOnBackdrop: true, sinceOpenMs: 260 })).toBe(true);
    expect(shouldDismissBackdrop({ targetIsBackdrop: true, pressStartedOnBackdrop: true, sinceOpenMs: 250 })).toBe(true);
    // Mobile ghost click right after the 原文 pill opened the sheet: no pointerdown on the scrim, < 250 ms.
    expect(shouldDismissBackdrop({ targetIsBackdrop: true, pressStartedOnBackdrop: false, sinceOpenMs: 40 })).toBe(false);
    expect(shouldDismissBackdrop({ targetIsBackdrop: true, pressStartedOnBackdrop: true, sinceOpenMs: 120 })).toBe(false);
    // A press that began on the scrim but was released on the sheet (or the reverse) never closes.
    expect(shouldDismissBackdrop({ targetIsBackdrop: false, pressStartedOnBackdrop: true, sinceOpenMs: 900 })).toBe(false);
    expect(shouldDismissBackdrop({ targetIsBackdrop: true, pressStartedOnBackdrop: false, sinceOpenMs: 900 })).toBe(false);
  });

  test("every sheet / drawer scrim goes through the one shared helper (no duplicated click->close logic)", () => {
    // Sheets live in src/client/sheets/* after the Wave 2 split; the scrim rule covers every client module.
    const main = clientSource();
    const drawer = readFileSync(join(ROOT, "src/client/voice-drawer.ts"), "utf8");
    for (const b of ["settingsBackdrop", "origBackdrop", "holdBackdrop", "clarifyBackdrop", "lexBackdrop"]) {
      expect(main, b).toContain(`bindBackdropDismiss(${b},`);
      expect(main.includes(`${b}.addEventListener("click"`), b).toBe(false);
    }
    expect(main).toMatch(/function showSheet\(b: HTMLElement\): void \{\n  const wasHidden = b\.hidden;\n  b\.hidden = false;\n  if \(wasHidden\) fx\.sheetOpen\(\);\n  markBackdropOpened\(b\);/);
    expect(drawer).toContain("bindBackdropDismiss(els.backdrop, () => this.close());");
    expect(drawer).toContain("markBackdropOpened(this.els.backdrop);");
    expect(drawer.includes('backdrop.addEventListener("click"')).toBe(false);
  });

  test("DEFAULT_GESTURE_CONFIG keeps the strict 8 px / 350 ms tap rule; recovery limits live in main.ts", async () => {
    const { DEFAULT_GESTURE_CONFIG } = await import("../../src/client/gestures");
    expect(DEFAULT_GESTURE_CONFIG).toMatchObject({ tapTravel: 8, tapMaxMs: 350, commitDistance: 80, flickMinDistance: 48, wallMax: 28 });
    const main = readFileSync(join(ROOT, "src/client/main.ts"), "utf8");
    expect(main).toContain("const TAP_RECOVER_TRAVEL = 16;");
    expect(main).toContain("const TAP_RECOVER_MS = 800;");
    expect(main).toContain("const TAP_RECOVER_PAD = 8;");
  });
});
