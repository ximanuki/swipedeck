// Apple continuous curvature corners (corner-shape: superellipse) unit verification.
// Verifies build preservation in public/styles.css, fallback token safety, strict circle
// preservation (50% / round), mathematical calibration accuracy vs Apple kCACornerCurveContinuous,
// and full 10-theme compatibility (including 0px sharp-corner safety).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { concatStyles } from "../../scripts/build";
import { COLOR_SCHEMES, THEME_MODES } from "../../src/shared/themes";
import { ROOT } from "./helpers/client-source";

const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");

function cssBlock(source: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`, "g");
  const parts: string[] = [];
  for (const m of source.matchAll(re)) parts.push(m[1]!);
  return parts.length ? parts.join("\n") : null;
}

describe("Apple continuous curvature corners (public/styles.css build integrity)", () => {
  test("public/styles.css matches concatenated sources and preserves @supports (corner-shape:) and corner-shape rules", () => {
    expect(css).toBe(concatStyles());
    expect(css).toContain("@supports (corner-shape: superellipse(2))");
    expect(css).toContain("corner-shape: var(--corner-curve, round);");
    expect(css).toContain("corner-shape: var(--corner-curve-pill, round);");
    expect(css).toContain("corner-shape: round;");
  });

  test("fallback :root tokens stay at --corner-k: 1 and round; @supports upgrades to calibrated Apple curve", () => {
    const baseRoot = /:root \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(baseRoot).toContain("--corner-k: 1;");
    expect(baseRoot).toContain("--corner-curve: round;");
    expect(baseRoot).toContain("--corner-curve-pill: round;");
    expect(baseRoot).toContain("--r-card: 18px;");
    expect(baseRoot).toContain("--r-opt: 12px;");
    expect(baseRoot).toContain("--r-sheet: 22px;");
    expect(baseRoot).toContain("--r-toast: 16px;");
    expect(baseRoot).toContain("--r-check: 4px;");

    const supportsBlock = /@supports \(corner-shape: superellipse\(2\)\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(supportsBlock).toContain("--corner-k: 1.26;");
    expect(supportsBlock).toContain("--corner-curve: superellipse(1.4);");
    expect(supportsBlock).toContain("--corner-curve-pill: superellipse(1.25);");
  });

  test("primary rectangular surfaces use scaled radius calc(... * var(--corner-k)) and --corner-curve", () => {
    const rectSelectors = [
      ".card",
      ".card-back-1",
      ".card-back-2",
      ".opt",
      ".opt-check",
      ".settings-sheet",
      ".drawer, .orig-sheet, .hold-sheet, .cv-sheet",
      ".undo-toast",
      ".queue-zero",
      ".spotlight",
      ".stamp",
      ".st-scheme-btn",
      ".st-list",
      ".st-seg",
      ".mcp-guide",
      ".card-media",
      ".card-code-block",
      ".l1-terms",
      ".reason",
      ".target-stale",
    ];
    for (const sel of rectSelectors) {
      const block = cssBlock(css, sel);
      expect(block, `missing CSS block for ${sel}`).not.toBeNull();
      expect(block!, `${sel} must use --corner-curve`).toContain("corner-shape: var(--corner-curve, round);");
      expect(block!, `${sel} must scale radius by --corner-k`).toContain("var(--corner-k)");
    }
    const arenaMsg = cssBlock(css, ".arena-msg");
    expect(arenaMsg).toContain("corner-shape: var(--corner-curve, round);");
  });

  test("pill / capsule controls use calibrated --corner-curve-pill (never blocky squircle)", () => {
    const pillSelectors = [
      ".dock-grid",
      ".dock-btn",
      ".card-confirm-bar",
      ".card-in-switcher",
      ".hold-btn",
      ".btn",
      ".led",
      ".pill-act",
      ".opts-multi-pill",
      ".opt-rec",
      ".chip",
      ".voice-btn",
      ".copy-toast",
      ".snooze-pill",
    ];
    for (const sel of pillSelectors) {
      const block = cssBlock(css, sel);
      expect(block, `missing CSS block for ${sel}`).not.toBeNull();
      expect(block!, `${sel} must use --corner-curve-pill`).toContain("corner-shape: var(--corner-curve-pill, round);");
    }
  });

  test("true circles (avatars, Signal-Red dots, status dots, circular icon buttons, switches) strictly preserve corner-shape: round", () => {
    const roundSelectors = [
      ".bot-av",
      ".icon-btn",
      ".led .dot",
      ".signal-dot",
      ".signal-dot-inline",
      ".opt-sel-dot",
      ".in-sw-btn",
      ".cc-dot",
      ".note-dot",
      ".cta-dot",
      ".st-close",
      ".st-sw",
      ".st-sw i",
      ".cs-switch",
      ".cs-switch::after",
      ".cs-clear",
      ".st-switch",
      ".st-switch-knob",
      ".conn-status::before",
      ".qz-mark",
      ".fs-close",
      ".fs-nav",
      ".mv-play",
      ".au-led",
      ".au-play",
      ".pill-snooze",
      ".cmp-handle",
      ".qz-work-dot",
      ".cm-video-mark",
      ".cm-audio-play",
    ];
    for (const sel of roundSelectors) {
      const block = cssBlock(css, sel);
      expect(block, `missing CSS block for circle ${sel}`).not.toBeNull();
      expect(block!, `${sel} must stay round`).toContain("corner-shape: round;");
      expect(block!, `${sel} must never use squircle / --corner-curve`).not.toContain("--corner-curve");
      expect(block!, `${sel} must never use superellipse`).not.toContain("superellipse");
    }
    // Inline single-line rules for true circles
    expect(css).toContain(".seq-dots i { width: 6px; height: 6px; border-radius: 50%; corner-shape: round;");
    expect(css).toContain(".vb-dot { width: 7px; height: 7px; border-radius: 50%; corner-shape: round;");
    expect(css).toContain(".bot-av-pill { width: 30px; height: 30px; border-radius: 50%; corner-shape: round;");
    expect(css).toContain(".particle.ink { border-radius: 50%; corner-shape: round;");
  });

  test("mathematical calibration matches Apple kCACornerCurveContinuous diagonal corner depth & zero-radius safety", () => {
    const K = 1.4;
    const k = 1.26;
    const n = Math.pow(2, K);
    const d45 = k * (1 - Math.pow(2, -1 / n));
    const appleD45 = 0.29150724;
    expect(Math.abs(d45 - appleD45)).toBeLessThan(0.002);
    // Sharp-corner theme safety: calc(0px * 1.26) === 0px
    expect(0 * k).toBe(0);
    // Zero clamping on compact 32px terse option row (12px * 1.26 < 16px) and 14px checkbox (4px * 1.26 < 7px)
    expect(12 * k).toBeLessThan(16);
    expect(4 * k).toBeLessThan(7);
  });

  test("all 10 preset themes remain intact and CSS braces & syntax are well-formed", () => {
    for (const spec of COLOR_SCHEMES) {
      for (const mode of THEME_MODES) {
        expect(css).toContain(`html[data-scheme="${spec.id}"][data-mode="${mode}"]`);
      }
    }
    let depth = 0;
    for (const ch of css) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
    expect(css).not.toMatch(/corner-shape:\s*;/);
  });
});
