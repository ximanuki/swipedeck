// Regression guards for Item #618: SwipeDuck Option C (Two-Tone / Weight Contrast)
// wordmark, manifest, README, brand assets, WCAG contrast, and compatibility boundaries.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseTypeOptions, resolveLogo } from "../../src/client/type-options";
import { contrastRatio } from "../../src/shared/color-engine";
import { decodePngRgba } from "../../scripts/build";

const ROOT = resolve(import.meta.dir, "../..");

describe("SwipeDuck Option C wordmark & brand assets (Item #618)", () => {
  test("automatic and symbol-only appearances share the default logo while explicit faces win", () => {
    const normal = ["standard", "carbon", "daily", "mist", "dawn", "marine", "night", "sky", "bloom", "stack", "porcelain", "halo"];
    const playful = ["eight", "terminal", "onair"];
    for (const design of [...normal, ...playful]) {
      const expected = playful.includes(design) ? design : "standard";
      expect(resolveLogo(design), design).toBe(expected);
      expect(resolveLogo(design, "symbol"), design).toBe(expected);
      for (const logo of [...normal, ...playful]) {
        expect(resolveLogo(design, parseTypeOptions({ logo }).logo), design).toBe(logo);
      }
    }
  });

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

  test("public documentation and package metadata contain no retired repository or demo URLs", () => {
    const docs = readdirSync(join(ROOT, "docs")).filter(name => name.endsWith(".md")).map(name => join("docs", name));
    for (const file of ["README.md", "README.ja.md", "SECURITY.md", "package.json", ...docs]) {
      const text = readFileSync(join(ROOT, file), "utf8");
      expect(text, file).not.toMatch(/swipedeck-demo\.ximanuki-qota\.workers\.dev/i);
      expect(text, file).not.toMatch(/github\.com\/ximanuki\/swipedeck(?![\w-])/i);
    }
  });

  for (const [file, suffix, switcher] of [
    ["README.md", "", "**English** | [日本語](README.ja.md)"],
    ["README.ja.md", "-ja", "[English](README.md) | **日本語**"],
  ] as const) {
    test(`${file} links to the public demo and uses localized SwipeDuck artwork`, () => {
      const readme = readFileSync(join(ROOT, file), "utf8");
      const demo = "https://swipeduck-demo.ximanuki-qota.workers.dev/";
      expect(readme.startsWith(`${switcher}\n\n<a href="${demo}"><picture>`)).toBe(true);
      expect(readme).toContain("# SwipeDuck");
      expect(readme).not.toMatch(/SwipeDeck|#english/);
      // Loopback examples belong in code spans, never in clickable demo links.
      expect(readme).not.toMatch(/(?:href="|\]\()https?:\/\/(?:localhost|127\.0\.0\.1)\b/i);
      const banner = readme.split("</picture>")[0]!;
      expect(banner).toContain(`media="(prefers-color-scheme: dark)" srcset="assets/hero-banner-dark${suffix}.png"`);
      expect(banner).toContain(`src="assets/hero-banner-light${suffix}.png" width="100%" alt="SwipeDuck`);
      expect(readme).toContain(`](assets/theme-gallery${suffix}.png)`);

      // Compatibility boundaries preserved verbatim
      expect(readme).toContain("https://github.com/ximanuki/swipeduck.git");
      expect(readme).toContain("swipeduck hook claude");
      expect(readme).toContain("swipeduck mcp");
      expect(readme).toContain("~/.swipedeck/");
      expect(readme).toContain("claude mcp add swipeduck");
    });

    test(`${file} artwork has the expected dimensions and attribution`, () => {
      const licenses = readFileSync(join(ROOT, "public/brand/LICENSES.txt"), "utf8");
      for (const [name, width, height] of [
        ["hero-banner-light", 2160, 1080],
        ["hero-banner-dark", 2160, 1080],
        ["theme-gallery", 2400, 1120],
      ] as const) {
        const asset = `assets/${name}${suffix}.png`;
        // Read the PNG signature and IHDR without expanding millions of pixels.
        const png = readFileSync(join(ROOT, asset));
        expect(png.toString("hex", 0, 16), asset).toBe("89504e470d0a1a0a0000000d49484452");
        expect([png.readUInt32BE(16), png.readUInt32BE(20)], asset).toEqual([width, height]);
        expect(png.toString("ascii", png.length - 8, png.length - 4), asset).toBe("IEND");
        expect(licenses).toContain(asset);
      }
    });
  }

  for (const file of [
    "README.md",
    "README.ja.md",
    "docs/IPHONE.md",
    "docs/RELEASE.md",
    "docs/SOUND.md",
    "scripts/demo.ts",
  ] as const) {
    test(`${file} contains no default ?theme=onair demo links`, () => {
      const text = readFileSync(join(ROOT, file), "utf8");
      expect(text, file).not.toContain("?theme=onair");
    });
  }

  test("docs/THEMES.md preserves the On Air showcase link", () => {
    const text = readFileSync(join(ROOT, "docs/THEMES.md"), "utf8");
    expect(text).toContain("https://swipeduck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1");
  });

  test("English Themes includes a collapsed preview of the Japanese UI", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    const themes = readme.split("## Themes")[1]?.split("\n## ")[0] ?? "";
    expect(themes).toMatch(/\]\(assets\/theme-gallery\.png\)\s*<details>\s*<summary>Preview the Japanese UI/);
    const preview = themes.split("<details>")[1]?.split("</details>")[0] ?? "";
    expect(preview).toContain('srcset="assets/hero-banner-dark-ja.png"');
    expect(preview).toContain('src="assets/hero-banner-light-ja.png"');
    expect(preview).toContain("](assets/theme-gallery-ja.png)");
  });

  test("brand marks and lockups exist with integer-scaled geometry and Option C colors", () => {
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
    }
  });

  test("zero new fonts bundled and technical compatibility identifiers remain untouched", () => {
    const woff2 = readdirSync(join(ROOT, "public/brand")).filter((f) => f.endsWith(".woff2"));
    expect(woff2.length).toBe(31);
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      name: string;
      bin: Record<string, string>;
    };
    expect(pkg.name).toBe("swipeduck");
    expect(pkg.bin.swipeduck).toBe("./src/cli.ts");
    expect(pkg.bin.swipedeck).toBe("./src/cli.ts");
  });
});
