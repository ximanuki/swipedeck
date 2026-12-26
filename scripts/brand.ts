// Render repository marks/lockups (SwipeDuck Option C: Two-Tone / Weight Contrast).
// Never read a live queue or a personal browser profile. Run "bun run brand" with a local Chromium browser.
// NOTE: Current README hero banners (`assets/hero-banner-{light,dark}.png`) use custom
// SwipeDuck artwork and are preserved by default. Pass `--legacy` explicitly if you want
// to overwrite them with the legacy phone-stack composite banner.
import "../tests/isolate-data-dir";
import { envValue } from "../src/server/brand-env";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { decodePngRgba } from "./build";
import { startPreview } from "./demo";

const overwriteLegacyBanners = Bun.argv.includes("--legacy");
const root = resolve(import.meta.dir, "..");
const assets = resolve(root, "assets");
const brand = resolve(assets, "brand");
mkdirSync(brand, { recursive: true });
const executablePath = [envValue("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw Error("Chrome/Chromium not found. Pass --SWIPEDUCK_CHROME=/path/to/chrome after the script.");
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--force-color-profile=srgb", "--disable-lcd-text"],
});
const preview = overwriteLegacyBanners ? startPreview(0) : null;
const origin = preview ? "http://127.0.0.1:" + preview.server.port : "";
const font = (name: string) => "data:font/woff2;base64," + readFileSync(resolve(root, "public/brand", name + ".woff2")).toString("base64");

/** Convert a crisp Kid Duckie 01 pixel-art PNG into a self-contained crispEdges SVG (integer scale: 18 * 7 = 126). */
function pixelPngToSvg(pngPath: string, size = 126): string {
  const { width, height, rgba } = decodePngRgba(readFileSync(pngPath));
  const rects: string[] = [];
  for (let y = 0; y < height; y++) {
    let x = 0;
    while (x < width) {
      const o = (y * width + x) * 4;
      const a = rgba[o + 3]!;
      if (a === 0) { x++; continue; }
      const r = rgba[o]!, g = rgba[o + 1]!, b = rgba[o + 2]!;
      let run = 1;
      while (x + run < width) {
        const no = (y * width + x + run) * 4;
        if (rgba[no] === r && rgba[no + 1] === g && rgba[no + 2] === b && rgba[no + 3] === a) run++;
        else break;
      }
      const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
      rects.push(`<rect x="${x}" y="${y}" width="${run}" height="1" fill="${hex}"/>`);
      x += run;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges">${rects.join("")}</svg>\n`;
}

// Option C Display lockup: SD Inter Variable (w490 Swipe + w780 Duck with #C84B12 Light / #FF9248 Dark),
// paired with 90x90 CSS px Kid Duckie 01 (18 * 5; at 2x DPR = 180x180 = 18 * 10 exact integer scale).
const styles = `
  @font-face{font-family:"SD Inter";src:url("${font("inter")}") format("woff2");font-weight:100 900;font-style:normal}
  @font-face{font-family:Copy;src:url("${font("zen")}") format("woff2");font-weight:400}
  *{box-sizing:border-box}
  html,body{margin:0;overflow:hidden;background:transparent;-webkit-font-smoothing:antialiased}
  .logo-wrap{display:inline-flex;align-items:center;justify-content:center;width:580px;height:122px}
  .logo{color:var(--ink);display:inline-flex;align-items:center;gap:24px;font:490 80px/1 "SD Inter",sans-serif;letter-spacing:-.038em;font-synthesis:none;white-space:nowrap}
  .logo svg{display:block;width:90px;height:90px;flex:none;transform:translateY(-2px);shape-rendering:crispEdges}
  .logo .wm-text{display:inline-flex;align-items:baseline}
  .logo .wm-swipe{font-weight:490;letter-spacing:-.038em}
  .logo .wm-duck{font-weight:780;letter-spacing:-.044em;padding-left:.018em;color:var(--accent)}
`;

try {
  for (const tone of ["dark", "light"] as const) {
    const dark = tone === "dark";
    const ink = dark ? "#F4F1EA" : "#181614";
    const accent = dark ? "#FF9248" : "#C84B12";
    const mark = pixelPngToSvg(resolve(root, `public/icons/01-yellow-duckie-header-18-${tone}.png`), 126);
    const use = dark ? "on-dark" : "on-light";
    await Bun.write(resolve(brand, "mark-" + use + ".svg"), mark);

    let screen = "";
    if (overwriteLegacyBanners) {
      const p = await browser.newPage({ viewport: { width: 393, height: 852 }, hasTouch: true,
        isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce", locale: "ja-JP", serviceWorkers: "block" });
      await p.goto(origin + (dark ? "/?theme=mist&variant=Iris" : "/?theme=bloom"), { waitUntil: "domcontentloaded" });
      await p.waitForSelector("body[data-ready] #card .card-confirm-bar");
      await p.evaluate(() => document.fonts.ready);
      if (!(await p.locator("#sampleTag").isVisible())) throw Error("Only the synthetic deck may be captured.");
      screen = "data:image/png;base64," + (await p.screenshot()).toString("base64");
      await p.context().close();
    }

    const art = await browser.newPage({ viewport: { width: 1600, height: 800 }, deviceScaleFactor: 2, colorScheme: tone });
    const wordmark = `<div class="logo">${mark}<span class="wm-text"><span class="wm-swipe">Swipe</span><b class="wm-duck">Duck</b></span></div>`;
    await art.setContent(`<style>${styles}body{--ink:${ink};--accent:${accent}}</style><div class="logo-wrap">${wordmark}</div>`);
    await art.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await art.screenshot({
      path: resolve(brand, "lockup-" + use + ".png"),
      omitBackground: true,
      clip: { x: 0, y: 0, width: 580, height: 122 },
    });
    if (!overwriteLegacyBanners) {
      await art.context().close();
      console.log("Rendered", tone, "mark & lockup (preserved assets/hero-banner-" + tone + ".png; pass --legacy to overwrite)");
      continue;
    }
    const design = dark ? {
      base:"#0E0F15", aura:"#646C995E", glow:"#888CFF69", haze:"#57466E90",
      face:"#B9CBFF18", edge:"#DEDFFF57", rim:"#DDE7FF91", key:"#0B0D1655", trace:"#C6D0FF1F",
    } : {
      base:"#F5F5F6", aura:"#B3D3F099", glow:"#D2D1FABB", haze:"#FBD8CD99",
      face:"#FFFFFF66", edge:"#FFFFFFEF", rim:"#FFFFFF", key:"#35466016", trace:"#626B881F",
    };
    const glass = [0,1,2].map((i) => `<div class="layer l${i}"></div>`).join("");
    await art.setContent(`<!DOCTYPE html><html lang="ja"><meta charset="utf-8"><style>${styles}
      body{--ink:${ink};--accent:${accent};position:relative;color:var(--ink);width:1600px;height:800px;
        background:radial-gradient(ellipse 530px 680px at 83% 82%,${design.haze},transparent),
                   radial-gradient(ellipse 830px 790px at 76% 26%,${design.aura},transparent),${design.base}}
      .identity{position:absolute;left:111px;top:312px;z-index:4}
      p{margin:36px 0 0 114px;font:400 29px/1.6 Copy,sans-serif;letter-spacing:.03em;opacity:.84}
      .spectrum{position:absolute;top:102px;left:882px;width:520px;height:590px;transform:rotate(21deg);
        background:radial-gradient(ellipse closest-side,${design.glow},transparent)}
      .stack{position:absolute;top:61px;left:984px;height:678px;width:313px;isolation:isolate}
      .layer,.view{position:absolute;inset:0;border-radius:41px;corner-shape:superellipse(1.6)}
      .layer{background:linear-gradient(147deg,${design.face} 19%,transparent 70%,${design.face}),
              linear-gradient(12deg,transparent,${design.trace});border:1.5px solid ${design.edge};
        backdrop-filter:blur(16px);box-shadow:inset 1.5px 1px 1px ${design.rim}, 0 40px 60px -33px ${design.key};
        transform-origin:49% 70%;isolation:isolate}
      .layer::before{content:"";position:absolute;inset:0;border-radius:inherit;corner-shape:inherit;opacity:.9;
        background:linear-gradient(157deg,transparent 4%,${design.face} 20%,transparent 25%,transparent 60%,${design.face} 96%)}
      .l0{transform:translate(122px,27px) rotate(15deg) scale(.89)}
      .l1{transform:translate(84px,15px) rotate(9deg) scale(.93)}
      .l2{transform:translate(46px,6px) rotate(4deg) scale(.97)}
      .view{overflow:hidden;box-shadow:0 31px 64px ${design.key},0 5px 19px ${design.key},0 0 0 1.5px ${design.rim}}
      .view img{display:block;width:100%;height:100%}
      .view::after{content:"";position:absolute;inset:0;border:1px solid ${design.edge};border-radius:inherit;corner-shape:inherit}
    </style><main class="identity">${wordmark}<p>AIの問いに、ひとつずつ答える。</p></main>
    <div class="spectrum"></div><div class="stack">${glass}<div class="view"><img alt="" src="${screen}"></div></div></html>`);
    await art.evaluate(async () => { await document.fonts.ready; await document.images[0]!.decode(); });
    await art.screenshot({ path: resolve(assets,"hero-banner-" + tone + ".png") });
    await art.context().close();
    console.log("Rendered", tone, "from sample cards");
  }
} finally {
  await browser.close();
  preview?.server.stop(true);
}
