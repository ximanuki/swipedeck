// Kid Duckie 01 (01-yellow-duckie, left-facing F1 spec) icon regression tests:
//   - Web favicons (16/32 Light+Dark, favicon.ico 16+32), 18px header Light/Dark, PWA 192/512 + maskable + badge-96
//   - Crisp pixel-art invariants (softPixels === 0, zero white/light-gray dark halo, exact 2x 32px scaling)
//   - 2x2 OS x App dark-sync favicon logic in public/skin-init.js (Dark iff OS dark OR App dark)
//   - Android adaptive VectorDrawables (66dp/72dp safe zone, 76.6-82.7% scale) + mipmap mdpi..xxxhdpi legacy & round PNGs
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodePngRgba, encodeIco, renderAppleTouchIcon, renderBadge, renderIcon, renderMaskableIcon, scalePngNearest } from "../../scripts/build";
import { ASSET_VERSION } from "../../src/client/build-meta";

const ROOT = resolve(import.meta.dir, "../..");

const RIM_HEX = "f4f1eaff";
const PAPER_HEX = "f4f1eaff";
const DUCKIE_CORE_PALETTE = new Set(["24160fff", "f2ad28ff", "ff6f2cff", "ffe042ff"]);

function isLightNeutralHalo(r: number, g: number, b: number, a: number): boolean {
  if (a === 0) return false;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // White / light-gray / warm-paper halo range (high luminance, low saturation)
  return max >= 180 && min >= 160 && max - min <= 32;
}

function hexAt(rgba: Uint8Array, w: number, x: number, y: number): string {
  const o = (y * w + x) * 4;
  return Buffer.from(rgba.subarray(o, o + 4)).toString("hex");
}

describe("Kid Duckie 01 Web & PWA icons", () => {
  test("all shipped public/icons PNGs and public/favicon.ico exist with exact dimensions and no legacy favicon.svg", () => {
    expect(existsSync(join(ROOT, "public/favicon.svg"))).toBe(false);
    expect(existsSync(join(ROOT, "public/favicon.ico"))).toBe(true);

    const expected: ReadonlyArray<readonly [string, number]> = [
      ["01-yellow-duckie-favicon-16-light.png", 16],
      ["01-yellow-duckie-favicon-16-dark.png", 16],
      ["01-yellow-duckie-favicon-32-light.png", 32],
      ["01-yellow-duckie-favicon-32-dark.png", 32],
      ["01-yellow-duckie-header-18-light.png", 18],
      ["01-yellow-duckie-header-18-dark.png", 18],
      ["apple-touch-icon.png", 180],
      ["badge-96.png", 96],
      ["icon-192.png", 192],
      ["icon-maskable-192.png", 192],
      ["icon-512.png", 512],
      ["icon-maskable-512.png", 512],
    ];
    expect(readdirSync(join(ROOT, "public/icons")).sort()).toEqual(expected.map(([name]) => name).sort());

    for (const [name, size] of expected) {
      const { width, height } = decodePngRgba(readFileSync(join(ROOT, "public/icons", name)));
      expect([width, height], name).toEqual([size, size]);
    }
  });

  test("16px/32px favicons and 18px headers are crisp pixel art (softPixels=0), dark variants have zero white/gray rim, and 32px is exact 2x", () => {
    const pixelFiles: ReadonlyArray<readonly [string, number, boolean]> = [
      ["01-yellow-duckie-favicon-16-light.png", 16, false],
      ["01-yellow-duckie-favicon-16-dark.png", 16, true],
      ["01-yellow-duckie-favicon-32-light.png", 32, false],
      ["01-yellow-duckie-favicon-32-dark.png", 32, true],
      ["01-yellow-duckie-header-18-light.png", 18, false],
      ["01-yellow-duckie-header-18-dark.png", 18, true],
    ];

    for (const [name, size, isDark] of pixelFiles) {
      const { width, height, rgba } = decodePngRgba(readFileSync(join(ROOT, "public/icons", name)));
      expect([width, height], name).toEqual([size, size]);
      let soft = 0;
      let clear = 0;
      let haloPixels = 0;
      const seen = new Set<string>();
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const o = (y * size + x) * 4;
          const r = rgba[o]!;
          const g = rgba[o + 1]!;
          const b = rgba[o + 2]!;
          const a = rgba[o + 3]!;
          if (a === 0) clear++;
          else if (a < 255) soft++;
          else {
            seen.add(hexAt(rgba, size, x, y));
            if (isLightNeutralHalo(r, g, b, a)) haloPixels++;
          }
        }
      }
      expect(soft, `${name} softPixels`).toBe(0);
      expect(clear, `${name} must have transparent background`).toBeGreaterThan(0);
      expect(haloPixels, `${name} white/light-gray halo pixels`).toBe(0);
      for (const color of seen) expect(DUCKIE_CORE_PALETTE.has(color), `${name} off-palette ${color}`).toBe(true);
      expect(seen.has(RIM_HEX), `${name} must not contain #F4F1EA rim`).toBe(false);
      expect(seen.size, `${name} preserves all 4 Kid Duckie 01 colors`).toBe(4);
      if (isDark) {
        // Dark icon matches official light Kid Duckie 01 silhouette pixel-for-pixel without any outer rim.
        const lightPair = decodePngRgba(readFileSync(join(ROOT, "public/icons", name.replace("-dark.png", "-light.png"))));
        expect(Buffer.from(rgba).equals(Buffer.from(lightPair.rgba)), `${name} matches official rimless silhouette`).toBe(true);
      }
    }

    for (const tone of ["light", "dark"] as const) {
      const fav16 = readFileSync(join(ROOT, `public/icons/01-yellow-duckie-favicon-16-${tone}.png`));
      const fav32 = readFileSync(join(ROOT, `public/icons/01-yellow-duckie-favicon-32-${tone}.png`));
      expect(fav32.equals(scalePngNearest(fav16, 2)), `32px ${tone} exact 2x`).toBe(true);
    }

    // public/favicon.ico carries 2 PNG layers: 16x16 and 32x32
    const ico = readFileSync(join(ROOT, "public/favicon.ico"));
    const fav16L = readFileSync(join(ROOT, "public/icons/01-yellow-duckie-favicon-16-light.png"));
    const fav32L = readFileSync(join(ROOT, "public/icons/01-yellow-duckie-favicon-32-light.png"));
    expect(ico.equals(encodeIco([fav16L, fav32L]))).toBe(true);
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(2);
    expect([ico[6], ico[7]]).toEqual([16, 16]);
    expect([ico[22], ico[23]]).toEqual([32, 32]);
  });

  test("dark brand mark SVG, dark lockup duck region, and header/editor CSS carry zero white/gray halo", () => {
    const darkSvg = readFileSync(join(ROOT, "assets/brand/mark-on-dark.svg"), "utf8");
    const lightSvg = readFileSync(join(ROOT, "assets/brand/mark-on-light.svg"), "utf8");
    expect(darkSvg).not.toMatch(/#f4f1ea|#fff(?:fff)?|#e[0-9a-f]{5}|#d[0-9a-f]{5}/i);
    expect(darkSvg).toBe(lightSvg);

    const lockupDark = decodePngRgba(readFileSync(join(ROOT, "assets/brand/lockup-on-dark.png")));
    let lockupDuckHalo = 0;
    // Left duck region of 1160x244 lockup (x < 260) must have zero #F4F1EA / light-gray halo pixels
    for (let y = 0; y < lockupDark.height; y++) {
      for (let x = 0; x < 260; x++) {
        const o = (y * lockupDark.width + x) * 4;
        if (isLightNeutralHalo(lockupDark.rgba[o]!, lockupDark.rgba[o + 1]!, lockupDark.rgba[o + 2]!, lockupDark.rgba[o + 3]!)) {
          lockupDuckHalo++;
        }
      }
    }
    expect(lockupDuckHalo, "lockup-on-dark.png duck region halo pixels").toBe(0);

    // Header and Theme Editor symbol CSS must not apply drop-shadow, filter, box-shadow, or halo outline to duck marks.
    const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");
    for (const rule of css.matchAll(/([^{}]*(?:\.hdr-mark|\.hdr-duck-img|\.hdr-duck-dark|\.te-symbol-mark)[^{}]*)\{([^}]*)\}/g)) {
      const body = rule[2]!;
      expect(body, `CSS rule ${rule[1]!.trim()} must not add halo filter/shadow`).not.toMatch(/\b(?:filter|drop-shadow|box-shadow|outline)\s*:/i);
    }
  });

  test("PWA icons, apple-touch-icon.png (180x180 opaque #F4F1EA), and badge are byte-deterministic and match scripts/build.ts outputs", () => {
    const apple = readFileSync(join(ROOT, "public/icons/apple-touch-icon.png"));
    expect(apple.equals(renderAppleTouchIcon(180))).toBe(true);
    const decodedApple = decodePngRgba(apple);
    expect([decodedApple.width, decodedApple.height]).toEqual([180, 180]);
    // iOS paints transparent pixels black, so apple-touch-icon.png must have zero transparent pixels and #F4F1EA paper border.
    for (let y = 0; y < 180; y++) {
      for (let x = 0; x < 180; x++) {
        expect(decodedApple.rgba[(y * 180 + x) * 4 + 3], `apple-touch-icon opaque at ${x},${y}`).toBe(255);
      }
    }
    expect(hexAt(decodedApple.rgba, 180, 0, 0)).toBe(PAPER_HEX);
    expect(hexAt(decodedApple.rgba, 180, 179, 179)).toBe(PAPER_HEX);

    expect(readFileSync(join(ROOT, "public/icons/icon-192.png")).equals(renderIcon(192))).toBe(true);
    expect(readFileSync(join(ROOT, "public/icons/icon-512.png")).equals(renderIcon(512))).toBe(true);
    expect(readFileSync(join(ROOT, "public/icons/icon-maskable-192.png")).equals(renderMaskableIcon(192))).toBe(true);
    expect(readFileSync(join(ROOT, "public/icons/icon-maskable-512.png")).equals(renderMaskableIcon(512))).toBe(true);
    expect(readFileSync(join(ROOT, "public/icons/badge-96.png")).equals(renderBadge(96))).toBe(true);
  });
});

describe("Kid Duckie 01 OS x App 2x2 favicon dark sync (skin-init.js)", () => {
  function runSkinInit(opts: { search?: string; osDark: boolean }) {
    const attrs = new Map<string, string>();
    const styles = new Map<string, string>();
    const makeLink = (sizes: string, tone: "light" | "dark") => {
      const a = new Map<string, string>([
        ["sizes", sizes],
        ["data-favicon", tone],
        ["href", `/icons/01-yellow-duckie-favicon-${sizes.split("x")[0]}-${tone}.png?v=${ASSET_VERSION}`],
      ]);
      return {
        getAttribute: (k: string) => a.get(k) ?? null,
        setAttribute: (k: string, v: string) => { a.set(k, String(v)); },
      };
    };
    const links = [
      makeLink("16x16", "light"),
      makeLink("16x16", "dark"),
      makeLink("32x32", "light"),
      makeLink("32x32", "dark"),
    ];
    let osMatches = opts.osDark;
    const osListeners: Array<() => void> = [];
    const mql = {
      get matches() { return osMatches; },
      addEventListener: (_ev: string, fn: () => void) => { osListeners.push(fn); },
    };
    const store = new Map<string, string>();
    const docEl = {
      setAttribute: (k: string, v: string) => { attrs.set(k, String(v)); },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      removeAttribute: (k: string) => { attrs.delete(k); },
      classList: { add: () => {}, remove: () => {} },
      style: {
        colorScheme: "",
        setProperty: (k: string, v: string) => { styles.set(k, v); },
        removeProperty: (k: string) => { styles.delete(k); },
      },
    };
    const win = {
      location: { search: opts.search ?? "" },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
      matchMedia: () => mql,
      setTimeout: () => 0,
      dispatchEvent: () => true,
      swipedeckPrefs: undefined as unknown as {
        set: (p: Record<string, unknown>, o?: { animate?: boolean }) => unknown;
      },
    };
    const doc = {
      documentElement: docEl,
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel === "link[data-favicon]" ? links : []),
    };
    const script = readFileSync(join(ROOT, "public/skin-init.js"), "utf8");
    new Function("window", "document", "CustomEvent", script)(win, doc, class { constructor(public type: string, public init?: unknown) {} });
    const hrefs = () => links.map((l) => l.getAttribute("href")!);
    const setOsDark = (next: boolean) => {
      osMatches = next;
      for (const fn of osListeners) fn();
    };
    return { win, hrefs, setOsDark };
  }

  test("2x2 matrix: Dark whenever OS dark OR App dark; Light only when both are light", () => {
    const cases: ReadonlyArray<readonly [string, boolean, "light" | "dark"]> = [
      ["?scheme=ink&mode=light", false, "light"],
      ["?scheme=ink&mode=light", true, "dark"],
      ["?scheme=ink&mode=dark", false, "dark"],
      ["?scheme=ink&mode=dark", true, "dark"],
      ["?theme=eight", false, "dark"],
      ["?theme=terminal", false, "dark"],
      ["?theme=daily", false, "light"],
      ["?theme=daily", true, "dark"],
    ];
    for (const [search, osDark, want] of cases) {
      const env = runSkinInit({ search, osDark });
      const hrefs = env.hrefs();
      expect(hrefs, `${search} osDark=${osDark}`).toEqual([
        `/icons/01-yellow-duckie-favicon-16-${want}.png?v=${ASSET_VERSION}`,
        `/icons/01-yellow-duckie-favicon-16-${want}.png?v=${ASSET_VERSION}`,
        `/icons/01-yellow-duckie-favicon-32-${want}.png?v=${ASSET_VERSION}`,
        `/icons/01-yellow-duckie-favicon-32-${want}.png?v=${ASSET_VERSION}`,
      ]);
    }
  });

  test("reacts live to OS prefers-color-scheme changes, app mode toggles, and Custom dark/light surfaces", () => {
    const env = runSkinInit({ search: "?scheme=ink&mode=light", osDark: false });
    expect(env.hrefs().every((h) => h.includes("-light.png"))).toBe(true);

    // OS switches dark -> dark favicon
    env.setOsDark(true);
    expect(env.hrefs().every((h) => h.includes("-dark.png"))).toBe(true);

    // OS back to light -> light favicon
    env.setOsDark(false);
    expect(env.hrefs().every((h) => h.includes("-light.png"))).toBe(true);

    // App switches dark -> dark favicon
    env.win.swipedeckPrefs.set({ mode: "dark" }, { animate: false });
    expect(env.hrefs().every((h) => h.includes("-dark.png"))).toBe(true);

    // Custom scheme with dark card in light mode -> dark favicon (follows data-surface)
    env.win.swipedeckPrefs.set({
      scheme: "custom",
      mode: "light",
      custom: { light: { canvas: "#111114", card: "#18181c" } },
    }, { animate: false });
    expect(env.hrefs().every((h) => h.includes("-dark.png"))).toBe(true);

    // Custom scheme back to light card -> light favicon
    env.win.swipedeckPrefs.set({
      scheme: "custom",
      mode: "light",
      custom: { light: { canvas: "#ffffff", card: "#ffffff" } },
    }, { animate: false });
    expect(env.hrefs().every((h) => h.includes("-light.png"))).toBe(true);
  });
});

describe("Kid Duckie 01 Android adaptive & mipmap launcher icons", () => {
  test("adaptive VectorDrawables fit inside Android 66dp/72dp safe zone (76.6-82.7% scale) on #F4F1EA paper", () => {
    const bgXml = readFileSync(join(ROOT, "android/app/src/main/res/drawable/ic_launcher_background.xml"), "utf8");
    const fgXml = readFileSync(join(ROOT, "android/app/src/main/res/drawable/ic_launcher_foreground.xml"), "utf8");
    const monoXml = readFileSync(join(ROOT, "android/app/src/main/res/drawable/ic_launcher_monochrome.xml"), "utf8");
    const adaptive = readFileSync(join(ROOT, "android/app/src/main/res/mipmap-anydpi/ic_launcher.xml"), "utf8");
    const adaptiveRound = readFileSync(join(ROOT, "android/app/src/main/res/mipmap-anydpi/ic_launcher_round.xml"), "utf8");

    expect(bgXml).toContain('android:fillColor="#F4F1EA"');
    expect(fgXml).not.toContain("#F4F1EA");
    expect(fgXml).not.toContain("#FAF7F0");
    expect(fgXml).toContain('android:viewportWidth="288"');
    expect(fgXml).toContain('android:viewportHeight="288"');
    for (const hex of ["#24160F", "#FFE042", "#F2AD28", "#FF6F2C"]) expect(fgXml).toContain(`android:fillColor="${hex}"`);
    expect(monoXml).toContain('android:fillColor="#FFFFFF"');
    for (const xml of [adaptive, adaptiveRound]) {
      expect(xml).toContain("@drawable/ic_launcher_background");
      expect(xml).toContain("@drawable/ic_launcher_foreground");
      expect(xml).toContain("@drawable/ic_launcher_monochrome");
    }

    // Parse all path vertices in ic_launcher_foreground.xml and verify max distance from center (144, 144)
    // stays strictly inside Android's 66dp safe zone (88 units radius in 288 viewport) and within 76.6-82.7% of 72dp (96 units).
    let maxR = 0;
    for (const match of fgXml.matchAll(/android:pathData="([^"]+)"/g)) {
      const d = match[1]!;
      let cx = 0;
      let cy = 0;
      for (const tok of d.matchAll(/([MHVLZ])([^MHVLZ]*)/g)) {
        const cmd = tok[1]!;
        const nums = tok[2]!.split(/[,\s]+/).filter(Boolean).map(Number);
        if (cmd === "M" || cmd === "L") {
          cx = nums[0]!;
          cy = nums[1]!;
        } else if (cmd === "H") {
          cx = nums[0]!;
        } else if (cmd === "V") {
          cy = nums[0]!;
        } else {
          continue;
        }
        const r = Math.hypot(cx - 144, cy - 144);
        if (r > maxR) maxR = r;
      }
    }
    const visiblePct = (maxR / 96) * 100;
    expect(maxR, `safe zone radius ${maxR.toFixed(2)} <= 88 (66dp)`).toBeLessThanOrEqual(88);
    expect(visiblePct, `Kid Duckie Android scale=${visiblePct.toFixed(2)}%`).toBeGreaterThanOrEqual(76.6);
    expect(visiblePct, `Kid Duckie Android scale=${visiblePct.toFixed(2)}%`).toBeLessThanOrEqual(82.7);
  });

  test("mipmap-mdpi..xxxhdpi ic_launcher.png and ic_launcher_round.png exist at exact sizes inside safe circle", () => {
    const densities: ReadonlyArray<readonly [string, number]> = [
      ["mipmap-mdpi", 48],
      ["mipmap-hdpi", 72],
      ["mipmap-xhdpi", 96],
      ["mipmap-xxhdpi", 144],
      ["mipmap-xxxhdpi", 192],
    ];
    for (const [dir, size] of densities) {
      const sq = decodePngRgba(readFileSync(join(ROOT, "android/app/src/main/res", dir, "ic_launcher.png")));
      const rd = decodePngRgba(readFileSync(join(ROOT, "android/app/src/main/res", dir, "ic_launcher_round.png")));
      expect([sq.width, sq.height], `${dir}/ic_launcher.png`).toEqual([size, size]);
      expect([rd.width, rd.height], `${dir}/ic_launcher_round.png`).toEqual([size, size]);

      // Square mipmap corner is #F4F1EA warm paper; round mipmap corner is transparent
      expect(hexAt(sq.rgba, size, 0, 0), `${dir} square corner`).toBe(PAPER_HEX);
      expect(rd.rgba[3], `${dir} round corner alpha`).toBe(0);

      // Duck content radius stays inside 82.7% of visible half-width (safe zone 91.67%)
      const cx = size / 2;
      const cy = size / 2;
      let maxR = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (hexAt(sq.rgba, size, x, y) !== PAPER_HEX) {
            for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
              const r = Math.hypot(x + dx - cx, y + dy - cy);
              if (r > maxR) maxR = r;
            }
          }
        }
      }
      const pct = (maxR / (size / 2)) * 100;
      expect(pct, `${dir} duck radius=${pct.toFixed(2)}%`).toBeLessThanOrEqual(82.7);
    }
  });

  test("Android preserves the application ID and namespace and defaults to v0.6.4 (10)", () => {
    const gradle = readFileSync(join(ROOT, "android/app/build.gradle.kts"), "utf8");
    expect(gradle).toContain('namespace = "com.ximanuki.swipedeck"');
    expect(gradle).toContain('applicationId = "com.ximanuki.swipedeck"');
    expect(gradle).toContain('?: 10');
    expect(gradle).toContain('?: "0.6.4"');
  });
});
