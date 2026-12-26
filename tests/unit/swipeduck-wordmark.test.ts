// Regression guards for Item #618: SwipeDuck Option C (Two-Tone / Weight Contrast)
// wordmark, manifest, README, brand assets, WCAG contrast, and compatibility boundaries.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { contrastRatio } from "../../src/shared/color-engine";
import { decodePngRgba } from "../../scripts/build";

const ROOT = resolve(import.meta.dir, "../..");

describe("SwipeDuck Option C wordmark & brand assets (Item #618)", () => {
  test("index.template.html uses continuous 2-element SwipeDuck wordmark and SwipeDuck title", () => {
    const html = readFileSync(join(ROOT, "src/client/index.template.html"), "utf8");
    expect(html).toContain("<title>SwipeDuck</title>");
    expect(html).toContain('aria-label="SwipeDuck · テーマを変更"');
    expect(html).toContain(
      '<span class="wordmark" id="headerWordmark" aria-hidden="true"><span class="wm-swipe">Swipe</span><b class="wm-duck">Duck</b></span>',
    );
    expect(html).toContain(
      '<span class="wordmark-preview" id="logoPreview"><span class="wm-swipe">Swipe</span><b class="wm-duck">Duck</b></span>',
    );
  });

  test("i18n brand.change uses SwipeDuck in both JA and EN", () => {
    const i18n = readFileSync(join(ROOT, "src/client/i18n.ts"), "utf8");
    expect(i18n).toContain('"brand.change": "SwipeDuck · テーマを変更"');
    expect(i18n).toContain('"brand.change": "SwipeDuck · Change theme"');
  });

  test("Option C accent tokens meet WCAG AA thresholds for Display and small preview text", () => {
    // Display bold large text (>= 3.0:1 AA)
    expect(contrastRatio("#C84B12", "#F4F1EA")).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio("#C84B12", "#FFF8E1")).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio("#FF9248", "#0D0E12")).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio("#FF9248", "#262944")).toBeGreaterThanOrEqual(4.5);

    // Small preview text (< 18px Bold) must meet >= 4.5:1 AA normal text on all 6 Standard schemes
    for (const lightBg of ["#F4F4F4", "#F0F6F3", "#F0F4FB", "#F7F4EE", "#F5F3FA", "#EAE8F4"]) {
      expect(contrastRatio("#B8420E", lightBg), `light ${lightBg}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const darkBg of ["#3B3B3B", "#383C3B", "#383B41", "#3C3B39", "#3C3A40", "#242434"]) {
      expect(contrastRatio("#FF9248", darkBg), `dark ${darkBg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("manifest.webmanifest displays SwipeDuck while keeping PWA compatibility fields", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "public/manifest.webmanifest"), "utf8")) as {
      name: string;
      short_name: string;
      id: string;
      start_url: string;
      scope: string;
      display: string;
      icons: Array<{ src: string; sizes: string; purpose: string }>;
    };
    expect(manifest.name).toBe("SwipeDuck");
    expect(manifest.short_name).toBe("SwipeDuck");
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.map((i) => i.src)).toEqual([
      "/icons/icon-192.png",
      "/icons/icon-512.png",
      "/icons/icon-maskable-192.png",
      "/icons/icon-maskable-512.png",
    ]);
  });

  test("README updates brand headings to SwipeDuck while preserving repo URL, CLI, and config paths", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(readme).toContain("# SwipeDuck");
    expect(readme).toContain('alt="SwipeDuck｜複数のAIからの質問を、ひとつの窓口に。On Airのデモを開く"');
    expect(readme).toContain("SwipeDuck brings approval prompts and questions");
    // Compatibility boundaries preserved verbatim
    expect(readme).toContain("https://github.com/ximanuki/swipedeck.git");
    expect(readme).toContain("swipedeck hook claude");
    expect(readme).toContain("swipedeck mcp");
    expect(readme).toContain("~/.swipedeck/");
    expect(readme).toContain("claude mcp add swipedeck");
  });

  test("brand marks, lockups, and hero banners exist with integer-scaled geometry and Option C colors", () => {
    for (const tone of ["light", "dark"] as const) {
      const svg = readFileSync(join(ROOT, `assets/brand/mark-on-${tone}.svg`), "utf8");
      expect(svg).toContain('width="126" height="126" viewBox="0 0 18 18" shape-rendering="crispEdges"');

      const lockupPath = join(ROOT, `assets/brand/lockup-on-${tone}.png`);
      expect(existsSync(lockupPath)).toBe(true);
      const lockup = decodePngRgba(readFileSync(lockupPath));
      expect(lockup.width).toBe(1160);
      expect(lockup.height).toBe(244);
      // Confirm Option C accent pixels exist on the right half ("Duck")
      const target = tone === "light" ? [0xc8, 0x4b, 0x12] : [0xff, 0x92, 0x48];
      let accentHits = 0;
      for (let y = 0; y < lockup.height; y++) {
        for (let x = Math.floor(lockup.width * 0.55); x < lockup.width; x++) {
          const o = (y * lockup.width + x) * 4;
          if (
            lockup.rgba[o + 3]! > 220 &&
            Math.abs(lockup.rgba[o]! - target[0]!) <= 6 &&
            Math.abs(lockup.rgba[o + 1]! - target[1]!) <= 6 &&
            Math.abs(lockup.rgba[o + 2]! - target[2]!) <= 6
          ) {
            accentHits++;
          }
        }
      }
      expect(accentHits, `Option C accent pixels in lockup-on-${tone}.png`).toBeGreaterThan(2000);

      const hero = decodePngRgba(readFileSync(join(ROOT, `assets/hero-banner-${tone}.png`)));
      expect(hero.width).toBe(2160);
      expect(hero.height).toBe(1080);
    }
  });

  test("zero new fonts bundled and technical compatibility identifiers remain untouched", () => {
    const woff2 = readdirSync(join(ROOT, "public/brand")).filter((f) => f.endsWith(".woff2"));
    expect(woff2.length).toBe(31);
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      name: string;
      bin: Record<string, string>;
    };
    expect(pkg.name).toBe("swipedeck");
    expect(pkg.bin.swipedeck).toBe("./src/cli.ts");
  });
});
