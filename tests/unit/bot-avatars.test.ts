import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_ICON_KEYS,
  agentIconKey,
  agentIconSvg,
  AVATAR_SVG_CSP,
  BotAvatars,
  DEFAULT_AVATAR_BG,
  DEFAULT_ORCA_ASSETS_DIR,
  emojiSvg,
  fallbackSvg,
  isDarkColor,
  isSafeMascotSvg,
  isValidBotParam,
  MASCOT_CODES,
  normalizeAvatarTheme,
  renderMascot,
  validColor,
} from "../../src/server/bot-avatars";
import { createApp, type App } from "../../src/server/index";
import { isValidBotName } from "../../src/shared/bot-name";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy, PAGE_CSP } from "../../src/server/security";
import type { QueueResponse } from "../../src/shared/types";

const ORIGIN = "http://127.0.0.1:4177";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
let root: string;
let bots: string;
let assets: string;
let outside: string;
let app: App;

/** Same shape as Orca's art: a bg group that takes --avatar-bg and a rim group that takes --avatar-rim. */
function fakeMascot(code: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><filter id="${code}b"><feGaussianBlur stdDeviation="5"/></filter></defs>` +
    `<g id="bg"><rect width="128" height="128" style="fill:var(--avatar-bg,#b3dbf4)"/></g>` +
    `<g id="rim" style="opacity:var(--avatar-rim,0)"><path d="M10 10h20" filter="url(#${code}b)"/></g><path id="${code}" d="M40 40h48v48H40z"/></svg>`
  );
}

function bot(slug: string, json: Record<string, unknown> | string): string {
  const d = join(bots, slug);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "bot.json"), typeof json === "string" ? json : JSON.stringify(json));
  return d;
}

function svgOf(a: BotAvatars, name: string): string {
  return new TextDecoder().decode(a.asset(name).body);
}

const runner: Runner = async () => ({ code: 0, stdout: "{}", stderr: "" });

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sd-av-")));
  bots = join(root, "bots");
  assets = join(root, "assets");
  outside = join(root, "outside");
  mkdirSync(bots);
  mkdirSync(assets);
  mkdirSync(outside);
  for (const code of MASCOT_CODES) writeFileSync(join(assets, `${code}-Ab_c-${code.toLowerCase()}9.svg`), fakeMascot(code));
  // Not on the allowlist / wrong name shape / not an svg: never picked up.
  writeFileSync(join(assets, "Z9-abc.svg"), fakeMascot("Z9"));
  writeFileSync(join(assets, "index-T1.js"), "alert(1)");

  bot("releasebot", { id: "b1", name: "ReleaseBot", avatar: "mascot:T1", avatarColor: "#46aa79", token: "SECRET-TOKEN-123", members: [{ path: "/tmp/example/secret" }] });
  bot("editorialbot", { name: "EditorialBot", avatar: "mascot:Q1", avatarColor: "#6d859e" });
  bot("opsbot", { name: "OpsBot", avatar: "mascot:H2", avatarColor: "#ffffff" });
  bot("buildbot", { name: "BuildBot", avatar: "mascot:D1", avatarColor: "#d5d2c4" });
  bot("designbot", { name: "DesignBot", avatar: "mascot:E1", avatarColor: "#e6b4c9" });
  bot("night", { name: "Night", avatar: "mascot:A1", avatarColor: "#151320" });
  bot("badcolor", { name: "BadColor", avatar: "mascot:B1", avatarColor: "red; background:url(x)" });
  bot("unknowncode", { name: "Unknown", avatar: "mascot:Z9", avatarColor: "#123456" });
  bot("traverse", { name: "Traverse", avatar: "mascot:../../etc/passwd", avatarColor: "#123456" });
  bot("emoji", { name: "Emo", avatar: "emoji:🐳", avatarColor: "#ffe3d8" });
  bot("emojixss", { name: "EmoXss", avatar: "emoji:<script>", avatarColor: "#ffe3d8" });
  const up = bot("uploader", { name: "Uploader", avatar: "upload:avatar.png", avatarColor: "#abcdef" });
  writeFileSync(join(up, "avatar.png"), PNG);
  const upBad = bot("uploadfake", { name: "UploadFake", avatar: "upload:avatar.png", avatarColor: "#abcdef" });
  writeFileSync(join(upBad, "avatar.png"), "<svg onload=alert(1)>");
  const upLink = bot("uploadlink", { name: "UploadLink", avatar: "upload:avatar.png", avatarColor: "#abcdef" });
  writeFileSync(join(outside, "real.png"), PNG);
  symlinkSync(join(outside, "real.png"), join(upLink, "avatar.png"));
  const upBig = bot("uploadbig", { name: "UploadBig", avatar: "upload:avatar.png", avatarColor: "#abcdef" });
  const big = new Uint8Array(2 * 1024 * 1024 + 1);
  big.set(PNG);
  writeFileSync(join(upBig, "avatar.png"), big);
  bot("broken", "{ not json");
  bot("hugejson", JSON.stringify({ name: "Huge", avatar: "mascot:T1", avatarColor: "#46aa79", pad: "x".repeat(70 * 1024) }));
  // A symlinked bot directory and a symlinked bot.json are both ignored.
  mkdirSync(join(outside, "evilbot"));
  writeFileSync(join(outside, "evilbot", "bot.json"), JSON.stringify({ name: "Evil", avatar: "mascot:T1", avatarColor: "#000000" }));
  symlinkSync(join(outside, "evilbot"), join(bots, "evil"));
  mkdirSync(join(bots, "linkjson"));
  writeFileSync(join(outside, "lj.json"), JSON.stringify({ name: "LinkJson", avatar: "mascot:T1", avatarColor: "#000000" }));
  symlinkSync(join(outside, "lj.json"), join(bots, "linkjson", "bot.json"));

  app = createApp({
    publicDir: resolve(import.meta.dir, "../../public"),
    runner,
    mediaPolicy: buildMediaPolicy({ roots: [root] }),
    allowedHosts: buildAllowedHosts(""),
    token: "x".repeat(43),
    lexiconPath: join(root, "LEXICON.md"),
    liveEnabled: false,
    // Offline preview: the sample deck's bots, no Orca CLI.
    demoMode: true,
    botAvatars: new BotAvatars({ botsDir: bots, assetsDir: assets }),
  });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function get(path: string) {
  return app.fetch(new Request(`${ORIGIN}${path}`, { headers: { host: "127.0.0.1:4177" } }));
}

describe("bot avatars: Orca mascots", () => {
  test("all 20 allowlisted mascots load; other files in the assets dir are ignored", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    expect(a.availableMascots()).toEqual([...MASCOT_CODES].sort());
    expect(a.availableMascots()).not.toContain("Z9");
  });

  test("avatarColor replaces --avatar-bg; no CSS variable is left in the served SVG", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    const svg = svgOf(a, "ReleaseBot");
    expect(svg).toContain("fill:#46aa79");
    expect(svg).not.toContain("var(--avatar");
    expect(svg).toContain('id="T1"');
    expect(a.info("ReleaseBot")).toMatchObject({ avatarColor: "#46aa79", avatarKind: "mascot" });
    // Name matching is case-insensitive (the slug works too).
    expect(svgOf(a, "releasebot")).toBe(svg);
  });

  test("dark colours turn the white rim on (rim = 1); light and white keep it off", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    expect(isDarkColor("#6d859e")).toBe(true);
    expect(isDarkColor("#151320")).toBe(true);
    expect(isDarkColor("#46aa79")).toBe(false);
    expect(isDarkColor("#ffffff")).toBe(false);
    expect(svgOf(a, "EditorialBot")).toContain("opacity:1");
    expect(svgOf(a, "Night")).toContain("opacity:1");
    expect(svgOf(a, "ReleaseBot")).toContain("opacity:0");
    const white = svgOf(a, "OpsBot");
    expect(white).toContain("fill:#ffffff");
    expect(white).toContain("opacity:0");
  });

  test("an invalid avatarColor falls back to #b3dbf4 (never injected into the SVG)", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    expect(validColor("red; background:url(x)")).toBe(DEFAULT_AVATAR_BG);
    expect(validColor("#12345")).toBe(DEFAULT_AVATAR_BG);
    expect(validColor(undefined)).toBe(DEFAULT_AVATAR_BG);
    const svg = svgOf(a, "BadColor");
    expect(svg).toContain(`fill:${DEFAULT_AVATAR_BG}`);
    expect(svg).not.toContain("url(x)");
    expect(renderMascot(fakeMascot("A1"), "javascript:alert(1)")).not.toContain("javascript");
  });

  test("unknown mascot codes and path tricks in `avatar` fall back to the initial tile", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    expect(a.info("Unknown").avatarKind).toBe("fallback");
    expect(a.info("Traverse").avatarKind).toBe("fallback");
    expect(svgOf(a, "Traverse")).not.toContain("passwd");
  });

  test("emoji: a clean vector tile on avatarColor, text escaped", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    expect(a.info("Emo")).toMatchObject({ avatarKind: "emoji", avatarColor: "#ffe3d8" });
    expect(svgOf(a, "Emo")).toContain("🐳");
    const x = svgOf(a, "EmoXss");
    expect(x).not.toContain("<script");
    expect(x).toContain("&lt;script&gt;");
    expect(emojiSvg("🐳", "#000000")).toContain('fill="#000000"');
  });

  test("fallback: unknown bots get a pastel initial tile (escaped), never a broken image", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    const i = a.info("Nobody");
    expect(i.avatarKind).toBe("fallback");
    expect(svgOf(a, "Nobody")).toContain(">No<");
    expect(fallbackSvg("<b>")).not.toContain("<b>");
    expect(fallbackSvg("日本")).toContain(">日本<");
    // No Orca at all (CI): everything falls back, nothing throws.
    const none = new BotAvatars({ botsDir: join(root, "missing"), assetsDir: join(root, "missing2") });
    expect(none.availableMascots()).toEqual([]);
    expect(none.info("ReleaseBot").avatarKind).toBe("fallback");
    expect(none.asset("ReleaseBot").contentType).toBe("image/svg+xml; charset=utf-8");
  });

  test("upload: a real PNG in the bot's own dir is served; symlinks, fakes and >2 MB are refused", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    const up = a.asset("Uploader");
    expect(up.kind).toBe("upload");
    expect(up.contentType).toBe("image/png");
    expect([...up.body]).toEqual([...PNG]);
    expect(a.info("UploadLink").avatarKind).toBe("fallback");
    expect(a.info("UploadFake").avatarKind).toBe("fallback");
    expect(a.info("UploadBig").avatarKind).toBe("fallback");
  });

  test("symlinked bot dirs, symlinked bot.json, broken and oversized bot.json are skipped", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    expect(a.config("Evil")).toBeNull();
    expect(a.config("LinkJson")).toBeNull();
    expect(a.config("Huge")).toBeNull();
    expect(a.config("broken")).toBeNull();
    expect(a.config("ReleaseBot")).not.toBeNull();
  });

  test("mascot files: symlinks and files resolving outside the assets dir are refused", () => {
    const linked = join(root, "assets-linked");
    mkdirSync(linked);
    writeFileSync(join(outside, "T1-zzz.svg"), fakeMascot("T1"));
    symlinkSync(join(outside, "T1-zzz.svg"), join(linked, "T1-zzz.svg"));
    writeFileSync(join(linked, "D1-ok.svg"), fakeMascot("D1"));
    const a = new BotAvatars({ botsDir: bots, assetsDir: linked });
    expect(a.availableMascots()).toEqual(["D1"]);
    expect(a.info("ReleaseBot").avatarKind).toBe("fallback");
    expect(a.info("BuildBot").avatarKind).toBe("mascot");
  });

  test("an SVG that could script or fetch is refused even with an allowlisted name", () => {
    expect(isSafeMascotSvg(fakeMascot("T1"))).toBe(true);
    expect(isSafeMascotSvg(fakeMascot("T1").replace("</svg>", "<script>alert(1)</script></svg>"))).toBe(false);
    expect(isSafeMascotSvg(fakeMascot("T1").replace("<path ", '<path onclick="x()" '))).toBe(false);
    expect(isSafeMascotSvg(fakeMascot("T1").replace("<path ", '<image href="https://evil/x.png"/><path '))).toBe(false);
    expect(isSafeMascotSvg(fakeMascot("T1").replace("url(#T1b)", "url(https://evil/f)"))).toBe(false);
    const evil = join(root, "assets-evil");
    mkdirSync(evil);
    writeFileSync(join(evil, "T1-x.svg"), fakeMascot("T1").replace("</svg>", "<foreignObject/></svg>"));
    expect(new BotAvatars({ botsDir: bots, assetsDir: evil }).info("ReleaseBot").avatarKind).toBe("fallback");
  });

  test("?v= follows the look: a colour change gives a new hash after the cache refreshes", () => {
    let t = 0;
    const d = bot("chameleon", { name: "Chameleon", avatar: "mascot:G1", avatarColor: "#111111" });
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets, ttlMs: 1000, now: () => t });
    const v1 = a.info("Chameleon").avatarUrl;
    expect(v1).toMatch(/^\/api\/bot-avatar\/Chameleon\?v=[0-9a-f]{10}$/);
    writeFileSync(join(d, "bot.json"), JSON.stringify({ name: "Chameleon", avatar: "mascot:G1", avatarColor: "#eeeeee" }));
    expect(a.info("Chameleon").avatarUrl).toBe(v1);
    t = 2000;
    expect(a.info("Chameleon").avatarUrl).not.toBe(v1);
    rmSync(d, { recursive: true });
  });

  test("bot name parameter validation", () => {
    for (const ok of ["ReleaseBot", "VoiceBot", "日本語ボット", "a b", "x".repeat(64)]) expect(isValidBotParam(ok)).toBe(true);
    for (const bad of ["", "x".repeat(65), "a/b", "a\\b", "..", "a..b", "a\u0000b", "a\nb", "a\u007fb", "a\u0085b"]) expect(isValidBotParam(bad)).toBe(false);
     // Round 19b: same rule as BOT_NAME_RE / isValidBotName — Unicode names pass, flags / quotes / angle brackets do not.
    for (const ok of ["経理くん", "サンプル 2", "Bot_1.2-β", "Ｓａｍｐｌｅ", "研究員"]) {
      expect(isValidBotParam(ok), ok).toBe(true);
      expect(isValidBotParam(ok)).toBe(isValidBotName(ok));
    }
    for (const bad of ["-x", "--flag", "'q'", '"q"', "a'b", 'a"b', "<b>", "a<b", "a>b", " lead", "_x", ".x", "a;b", "a|b", "a$b", "a`b"]) {
      expect(isValidBotParam(bad), JSON.stringify(bad)).toBe(false);
      expect(isValidBotParam(bad)).toBe(isValidBotName(bad));
    }
  });

  test("Round 19b: /api/bot-avatar/:name serves Unicode names and rejects flags, quotes and angle brackets with 400", async () => {
    const get = (name: string) => app.fetch(new Request(`${ORIGIN}/api/bot-avatar/${encodeURIComponent(name)}`, { headers: { host: "127.0.0.1:4177" } }));
    for (const name of ["経理くん", "サンプル 2"]) {
      const res = await get(name);
      expect(res.status, name).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("image/svg+xml");
      const svg = await res.text();
      expect(svg.startsWith("<svg")).toBe(true);
      expect(svg).not.toContain("<script");
    }
    for (const name of ["-x", "--help", '"q"', "'q'", "<img>", "a<b"]) {
      const res = await get(name);
      expect(res.status, name).toBe(400);
      expect(await res.json()).toMatchObject({ code: "bad_bot" });
    }
  });

  test("the real Orca mascots, when installed, are all safe 128×128 SVGs with both variables", () => {
    if (!existsSync(DEFAULT_ORCA_ASSETS_DIR)) return;
    const files = readdirSync(DEFAULT_ORCA_ASSETS_DIR).filter((f) => /^[A-Z][0-9]-[A-Za-z0-9_-]+\.svg$/.test(f));
    const codes = new Set(files.map((f) => f.slice(0, 2)));
    for (const c of MASCOT_CODES) expect(codes.has(c)).toBe(true);
    for (const f of files.filter((f) => (MASCOT_CODES as readonly string[]).includes(f.slice(0, 2)))) {
      const svg = readFileSync(join(DEFAULT_ORCA_ASSETS_DIR, f), "utf8");
      expect(isSafeMascotSvg(svg)).toBe(true);
      expect(svg).toContain('viewBox="0 0 128 128"');
      expect(svg).toContain("var(--avatar-rim,0)");
    }
  });
});

describe("GET /api/bot-avatar/:bot", () => {
  test("200 with image/svg+xml, nosniff, a locked-down CSP and a 5-minute cache", async () => {
    const r = await get("/api/bot-avatar/ReleaseBot");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(AVATAR_SVG_CSP).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(r.headers.get("content-security-policy")).toBe(AVATAR_SVG_CSP);
    expect(r.headers.get("cache-control")).toBe("public, max-age=300");
    const body = await r.text();
    expect(body).toContain("fill:#46aa79");
    expect(body).not.toContain("SECRET");
  });

  test("percent-encoded names, unknown bots (fallback) and uploads", async () => {
    const r = await get(`/api/bot-avatar/${encodeURIComponent("日本語ボット")}?v=abc`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain(">日本<");
    const up = await get("/api/bot-avatar/Uploader");
    expect(up.status).toBe(200);
    expect(up.headers.get("content-type")).toBe("image/png");
    expect(up.headers.get("x-content-type-options")).toBe("nosniff");
    expect(up.headers.get("content-security-policy")).toBe("default-src 'none'");
  });

  test("400 for empty, too long, traversal, separators, NUL, control chars and bad encoding", async () => {
    const bad = ["", "x".repeat(65), "..%2F..%2Fetc%2Fpasswd", "a%2Fb", "a%5Cb", "a%2E%2Eb", "a%00b", "a%0Ab", "a%7Fb", "%E0%A4%A", "a/b"];
    for (const b of bad) {
      const r = await get(`/api/bot-avatar/${b}`);
      expect([b, r.status]).toEqual([b, 400]);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    }
    // Bare dot segments are folded away by URL parsing before routing: never served.
    for (const b of ["..", "%2E%2E", "../../etc/passwd"]) expect((await get(`/api/bot-avatar/${b}`)).status).not.toBe(200);
  });

  test("the page CSP allows same-origin images without loosening script-src", () => {
    expect(PAGE_CSP).toContain("img-src 'self'");
    expect(PAGE_CSP).toContain("script-src 'self';");
    expect(PAGE_CSP).not.toContain("unsafe-eval");
  });
});

describe("demo preview queue carries the real faces (read only)", () => {
  test("bots get avatarUrl / avatarColor / avatarKind; card owners are in botAvatars; no paths or tokens leak", async () => {
    const r = await get("/api/queue");
    expect(r.status).toBe(200);
    const raw = await r.text();
    const q = JSON.parse(raw) as QueueResponse;
    expect(q.mode).toBe("live");
    const rel = q.bots.find((b) => b.name === "ReleaseBot")!;
    expect(rel.avatarUrl).toMatch(/^\/api\/bot-avatar\/ReleaseBot\?v=[0-9a-f]{10}$/);
    expect(rel.avatarColor).toBe("#46aa79");
    expect(rel.avatarKind).toBe("mascot");
    expect(q.bots.find((b) => b.name === "EditorialBot")!.avatarKind).toBe("mascot");
    for (const c of q.cards) expect(q.botAvatars?.[c.botName]?.avatarUrl).toStartWith(`/api/bot-avatar/${encodeURIComponent(c.botName)}?v=`);
    expect(raw).not.toContain(root);
    expect(raw).not.toContain("SECRET-TOKEN");
    expect(raw).not.toContain("bot.json");
    // The served image matches the advertised URL's hash target.
    const img = await get(rel.avatarUrl!);
    expect(img.status).toBe(200);
  });

  test("/api/bots (demo preview) is decorated too", async () => {
    const r = await get("/api/bots");
    const j = (await r.json()) as { bots: Array<{ name: string; avatarKind?: string }> };
    expect(j.bots.every((b) => typeof b.avatarKind === "string")).toBe(true);
    expect(j.bots.find((b) => b.name === "BuildBot")!.avatarKind).toBe("mascot");
  });
});

test("unrecognized non-official names stay outside the official agent roster and resolve to null", () => {
  for (const name of ["UI-Fixer", "Custom Helper", "LocalReviewBot"]) {
    expect(agentIconKey(name)).toBeNull();
  }
  expect(agentIconSvg("ui-fixer", "dark")).toBeNull();
  expect(agentIconSvg("ui-fixer", "light")).toBeNull();
});

describe("official AI agent brand icons & Light/Dark theme variants", () => {
  test("brand-family roster order has exact 26 official brand sets with Google Antigravity and Google Gemini adjacent at top", () => {
    expect(AGENT_ICON_KEYS).toHaveLength(26);
    expect(AGENT_ICON_KEYS).toEqual([
      // 1. Google
      "antigravity",
      "gemini",
      // 2. Anthropic
      "claude-code",
      "claude",
      // 3. OpenAI
      "codex",
      "openai",
      // 4. xAI / SpaceX
      "grok-build",
      "grok-bot",
      "grok",
      // 5. Personal / Cloud Autonomous Agents
      "muse",
      "hark",
      "devin",
      "openclaw",
      "hermes",
      // 6. Multi-Agent Orchestrators & Workspaces
      "orca",
      "t3-code",
      "conductor",
      // 7. Coding Agents & AI Editors
      "opencode",
      "copilot",
      "zed",
      "amp",
      "factory",
      "kiro",
      "goose",
      "windsurf",
      "cline",
    ]);
  });

  test("full alias coverage across all 27 supported tools (26 brand sets) and rejection of removed/unrelated names", () => {
    const cases: Array<[string, string]> = [
      ["Antigravity", "antigravity"],
      ["antigravity", "antigravity"],
      ["agy", "antigravity"],
      ["agy-cli", "antigravity"],
      ["Antigravity IDE", "antigravity"],
      ["Antigravity App", "antigravity"],
      ["Google Antigravity", "antigravity"],
      ["Gemini", "gemini"],
      ["Gemini CLI", "gemini"],
      ["gemini-cli", "gemini"],
      ["Google Gemini", "gemini"],
      ["Google Gemini CLI", "gemini"],
      ["Claude Code", "claude-code"],
      ["claudecode", "claude-code"],
      ["Claude", "claude"],
      ["claude", "claude"],
      ["Claude Desktop", "claude"],
      ["claude-desktop", "claude"],
      ["Anthropic", "claude"],
      ["Codex", "codex"],
      ["codex", "codex"],
      ["OpenAI Codex", "codex"],
      ["OpenAI", "openai"],
      ["OpenAI Dots", "openai"],
      ["openai-dots", "openai"],
      ["ChatGPT Dots", "openai"],
      ["chatgpt-dots", "openai"],
      ["Dots", "openai"],
      ["dots", "openai"],
      ["ChatGPT", "openai"],
      ["GPT", "openai"],
      ["GPT-5", "openai"],
      ["GPT-4o", "openai"],
      ["Grok Build", "grok-build"],
      ["grokbuild", "grok-build"],
      ["grok-build-tui", "grok-build"],
      ["Cursor", "grok-build"],
      ["cursor", "grok-build"],
      ["Grok Bot", "grok-bot"],
      ["grokbot", "grok-bot"],
      ["Grok", "grok"],
      ["xAI", "grok"],
      ["grok", "grok"],
      ["Muse", "muse"],
      ["Muse Code", "muse"],
      ["muse-code", "muse"],
      ["Meta Muse", "muse"],
      ["Meta Muse Code", "muse"],
      ["Hark", "hark"],
      ["Hark Pro", "hark"],
      ["hark", "hark"],
      ["hark-pro", "hark"],
      ["harkpro", "hark"],
      ["Hark Agent", "hark"],
      ["Hark AI", "hark"],
      ["Hark Pro Cloud", "hark"],
      ["Devin", "devin"],
      ["Devin Desktop", "devin"],
      ["devin-desktop", "devin"],
      ["Devin AI", "devin"],
      ["Cognition", "devin"],
      ["Cognition AI", "devin"],
      ["OpenClaw", "openclaw"],
      ["Hermes", "hermes"],
      ["Hermes Agent", "hermes"],
      ["Nous Hermes", "hermes"],
      ["Orca", "orca"],
      ["orca", "orca"],
      ["Orca CLI", "orca"],
      ["T3 Code", "t3-code"],
      ["t3-code", "t3-code"],
      ["t3code", "t3-code"],
      ["T3", "t3-code"],
      ["Conductor", "conductor"],
      ["conductor-build", "conductor"],
      ["OpenCode", "opencode"],
      ["OpenCode Go", "opencode"],
      ["opencode", "opencode"],
      ["opencode2", "opencode"],
      ["Copilot", "copilot"],
      ["Copilot CLI", "copilot"],
      ["Copilot Agent", "copilot"],
      ["GitHub Copilot", "copilot"],
      ["GitHub Copilot CLI", "copilot"],
      ["gh-copilot", "copilot"],
      ["Zed", "zed"],
      ["Zed IDE", "zed"],
      ["Zed Editor", "zed"],
      ["Amp", "amp"],
      ["Amp Code", "amp"],
      ["ampcode", "amp"],
      ["Sourcegraph Amp", "amp"],
      ["Factory", "factory"],
      ["Factory AI", "factory"],
      ["Factory Droid", "factory"],
      ["Droid", "factory"],
      ["droid", "factory"],
      ["Droid CLI", "factory"],
      ["Kiro", "kiro"],
      ["Kiro IDE", "kiro"],
      ["AWS Kiro", "kiro"],
      ["Goose", "goose"],
      ["Goose CLI", "goose"],
      ["Block Goose", "goose"],
      ["Windsurf", "windsurf"],
      ["Cline", "cline"],
    ];
    for (const [alias, expected] of cases) {
      expect(agentIconKey(alias), alias).toBe(expected);
    }
    // Removed brand IDs and aliases must NOT map to any built-in brand icon.
    for (const removed of ["herdr", "Herdr", "herdr-cli", "aider", "Aider", "claude-duet", "Claude Duet"]) {
      expect(agentIconKey(removed), `removed: ${removed}`).toBeNull();
    }
    for (const removedKey of ["herdr", "aider"]) {
      expect(agentIconSvg(removedKey, "light")).toBeNull();
      expect(agentIconSvg(removedKey, "dark")).toBeNull();
    }
    // Tightened short/generic/human-name/multi-vendor aliases must not accidentally prefix-match unrelated bots.
    for (const unrelated of [
      "Shark",
      "Harken",
      "Clark",
      "Copilot Studio",
      "Microsoft Copilot",
      "copilot-studio",
      "Devin Johnson",
      "Cognition-Lab",
      "Museum",
      "Muse-Music",
      "MuseBot",
      "Hermes-Shipping",
      "Hermes-Ops",
      "T3-Deploy",
      "T3-Billing",
      "Conductor-Bus",
      "Zed-Billing",
      "Amp-Audio",
      "Factory-Reset",
      "Android",
      "DroidCam",
      "Dots-Game",
      "Kiro-Test",
      "Goose-Game",
      "agy-custom",
      "Orca-Release",
      "GPT-Helper",
    ]) {
      expect(agentIconKey(unrelated), unrelated).toBeNull();
    }
    expect(normalizeAvatarTheme("light")).toBe("light");
    expect(normalizeAvatarTheme("dark")).toBe("dark");
    expect(normalizeAvatarTheme(null)).toBe("dark");
    expect(normalizeAvatarTheme("invalid")).toBe("dark");
  });

  test("all 52 official SVGs (26 brands × Light/Dark) pass strict security checks (no scripts, event handlers, foreignObject, or external URLs)", () => {
    let renderedCount = 0;
    for (const key of AGENT_ICON_KEYS) {
      for (const theme of ["light", "dark"] as const) {
        const svg = agentIconSvg(key, theme)!;
        renderedCount++;
        expect(svg.length, `${key}:${theme}`).toBeGreaterThan(200);
        expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">');
        expect(svg).toEndWith("</svg>");
        expect(svg).not.toMatch(/<script|<foreignObject|<iframe|<object|<embed|<image|<use\b|\son[a-z]+\s*=|href=|javascript:|@import/i);
        const withoutXmlns = svg.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, "");
        expect(withoutXmlns, `${key}:${theme} external URL`).not.toMatch(/https?:\/\//i);
        expect(isSafeMascotSvg(svg.replace("<rect", '<rect style="fill:var(--avatar-bg,#000)"'))).toBe(true);
      }
    }
    expect(renderedCount).toBe(52);
  });

  test("GET /api/bot-avatar/:bot?theme=light|dark serves crisp contrast-safe Light and Dark variants", async () => {
    // Monochrome brand marks invert cleanly between Light (#FFFFFF plate + dark glyph) and Dark (dark plate + light glyph).
    for (const name of ["OpenAI", "OpenAI Dots", "Grok Build", "Cursor", "Grok", "Hark", "Hark Pro", "GitHub Copilot", "Cline", "Devin", "Conductor", "Goose"]) {
      const lightRes = await get(`/api/bot-avatar/${encodeURIComponent(name)}?theme=light`);
      const darkRes = await get(`/api/bot-avatar/${encodeURIComponent(name)}?theme=dark`);
      expect(lightRes.status, `${name} light`).toBe(200);
      expect(darkRes.status, `${name} dark`).toBe(200);
      expect(lightRes.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
      expect(darkRes.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
      expect(lightRes.headers.get("content-security-policy")).toBe(AVATAR_SVG_CSP);
      const lightSvg = await lightRes.text();
      const darkSvg = await darkRes.text();
      expect(lightSvg).toContain('fill="#FFFFFF"');
      expect(lightSvg).toContain('fill="#111114"');
      expect(darkSvg).toContain('fill="#F5F5F7"');
      expect(lightSvg).not.toBe(darkSvg);
    }

    // Hermes Dark mode uses warm muted silver/ivory medallion plate (#D8D6D0) + dark ink (#18181B), never a photo-negative inversion.
    const hermesDark = await (await get("/api/bot-avatar/Hermes?theme=dark")).text();
    expect(hermesDark).toContain('fill="#D8D6D0"');
    expect(hermesDark).toContain('fill="#18181B"');

    // Grok Bot serves its own official dome+eyes mark distinct from xAI Grok.
    const grokBotSvg = await (await get("/api/bot-avatar/Grok%20Bot?theme=dark")).text();
    const xaiGrokSvg = await (await get("/api/bot-avatar/Grok?theme=dark")).text();
    expect(grokBotSvg).toContain('fill="#0B0B0D"');
    expect(grokBotSvg).not.toBe(xaiGrokSvg);

    // Multicolor Google Antigravity adapts backdrop plate cleanly while preserving Google 4-color gradient.
    const agLight = await (await get("/api/bot-avatar/Antigravity?theme=light")).text();
    const agDark = await (await get("/api/bot-avatar/agy?theme=dark")).text();
    expect(agLight).toContain('fill="#FFFFFF"');
    expect(agLight).toContain("#3186FF");
    expect(agLight).toContain("#FC413D");
    expect(agLight).toContain("#00B95C");
    expect(agDark).toContain('fill="#14151A"');
    expect(agDark).toContain("#3186FF");
    expect(agLight).not.toBe(agDark);
  });

  test("?v= content hash for built-in agent icons covers BOTH Light and Dark SVG payloads", () => {
    const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
    for (const [label, key] of [
      ["Antigravity", "antigravity"],
      ["Hark", "hark"],
    ] as const) {
      const light = a.asset(label, "light");
      const dark = a.asset(label, "dark");
      expect(light.hash).toBe(dark.hash);
      const expectedHash = createHash("sha256")
        .update(`${agentIconSvg(key, "light")!}\0${agentIconSvg(key, "dark")!}`)
        .digest("hex")
        .slice(0, 10);
      expect(light.hash).toBe(expectedHash);
      expect(a.info(label).avatarUrl).toBe(`/api/bot-avatar/${label}?v=${expectedHash}`);
    }
  });

  test("Orca custom bot avatars (mascot / emoji / upload) take precedence over built-in brand icons", () => {
    const d = bot("antigravity-custom", { name: "Antigravity", avatar: "mascot:A1", avatarColor: "#46aa79" });
    try {
      const a = new BotAvatars({ botsDir: bots, assetsDir: assets });
      const info = a.info("Antigravity");
      expect(info.avatarKind).toBe("mascot");
      expect(info.avatarColor).toBe("#46aa79");
      expect(svgOf(a, "Antigravity")).toContain('id="A1"');
      // Another agent without an Orca bot.json still gets the official brand icon.
      expect(a.info("Gemini CLI").avatarKind).toBe("agent");
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe("an Orca upload deleted from the bot's folder (#439: a bot lost its picture to `cd <dir>; rm -f *.png`)", () => {
  // A PNG whose sha256 prefix is what Orca writes into bot.json as `upload:<hash>`.
  const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7, 7, 4, 3, 9]);
  const HASH = createHash("sha256").update(PICTURE).digest("hex").slice(0, 16);

  function setup(name: string): { botsDir: string; botDir: string; copiesDir: string } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-av-keep-")));
    const botsDir = join(base, "bots");
    const botDir = join(botsDir, name.toLowerCase());
    mkdirSync(botDir, { recursive: true });
    writeFileSync(join(botDir, "bot.json"), JSON.stringify({ name, avatar: `upload:${HASH}` }));
    writeFileSync(join(botDir, "avatar.png"), PICTURE);
    return { botsDir, botDir, copiesDir: join(base, "data", "orca-avatar-copies") };
  }

  test("the picture keeps showing from the kept copy after the file is gone, and the gap is logged once", () => {
    const { botsDir, botDir, copiesDir } = setup("Keeper");
    const logs: string[] = [];
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, log: (m) => logs.push(m) } as ConstructorParameters<typeof BotAvatars>[0]);
    const before = a.asset("Keeper");
    expect(before.kind).toBe("upload");
    expect(readdirSync(copiesDir)).toEqual([`${HASH}.png`]);

    rmSync(join(botDir, "avatar.png"));
    a.refresh(true);
    const after = a.asset("Keeper");
    expect(after.kind).toBe("upload");
    expect(after.contentType).toBe("image/png");
    expect([...after.body]).toEqual([...PICTURE]);
    expect(after.hash).toBe(before.hash);
    a.refresh(true);
    a.asset("Keeper", "light");
    expect(logs.filter((m) => m.includes("Keeper"))).toEqual([
      `[bot-avatars] Keeper: the uploaded picture is missing from the Orca bot folder; showing the kept copy (upload:${HASH})`,
    ]);
  });

  test("without kept copies the bot falls back to its initial tile and the server log says why", () => {
    const { botsDir, botDir } = setup("Plain");
    const logs: string[] = [];
    const a = new BotAvatars({ botsDir, assetsDir: "", log: (m) => logs.push(m) } as ConstructorParameters<typeof BotAvatars>[0]);
    expect(a.asset("Plain").kind).toBe("upload");
    rmSync(join(botDir, "avatar.png"));
    a.refresh(true);
    expect(a.asset("Plain").kind).toBe("fallback");
    expect(logs).toEqual([`[bot-avatars] Plain: the uploaded picture is missing from the Orca bot folder and no copy was kept; showing the fallback (upload:${HASH})`]);
  });

  test("a copy whose bytes no longer match its hash is never served; unchecked values (upload:avatar.png) are never copied", () => {
    const { botsDir, botDir, copiesDir } = setup("Tamper");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Tamper");
    writeFileSync(join(copiesDir, `${HASH}.png`), PNG);
    rmSync(join(botDir, "avatar.png"));
    a.refresh(true);
    expect(a.asset("Tamper").kind).toBe("fallback");

    // A picture whose bytes do not match bot.json's hash is still shown (as before) but not kept.
    writeFileSync(join(botDir, "avatar.png"), PNG);
    rmSync(join(copiesDir, `${HASH}.png`));
    a.refresh(true);
    expect(a.asset("Tamper").kind).toBe("upload");
    expect(readdirSync(copiesDir)).toEqual([]);

    const legacy = new BotAvatars({ botsDir: bots, assetsDir: assets, copiesDir } as ConstructorParameters<typeof BotAvatars>[0]);
    expect(legacy.asset("Uploader").kind).toBe("upload");
    expect(readdirSync(copiesDir)).toEqual([]);
  });

  test("copies no bot refers to any more are removed after the grace period; symlinked copies are not followed", () => {
    let now = Date.now();
    const { botsDir, botDir, copiesDir } = setup("Changer");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, now: () => now } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Changer");
    expect(readdirSync(copiesDir)).toEqual([`${HASH}.png`]);
    writeFileSync(join(copiesDir, "notes.txt"), "kept: not a copy name");
    writeFileSync(join(botDir, "bot.json"), JSON.stringify({ name: "Changer", avatar: "mascot:T1" }));
    now += 31 * 24 * 3600_000;
    a.refresh(true);
    expect(readdirSync(copiesDir).sort()).toEqual(["notes.txt"]);

    writeFileSync(join(botDir, "bot.json"), JSON.stringify({ name: "Changer", avatar: `upload:${HASH}` }));
    rmSync(join(botDir, "avatar.png"));
    writeFileSync(join(outside, "copy.png"), PICTURE);
    symlinkSync(join(outside, "copy.png"), join(copiesDir, `${HASH}.png`));
    a.refresh(true);
    expect(a.asset("Changer").kind).toBe("fallback");
    expect(existsSync(join(outside, "copy.png"))).toBe(true);
  });

  test("P1: `rm -f *` in the bot folder, then only bot.json comes back: the kept copy survives and is shown", () => {
    const { botsDir, botDir, copiesDir } = setup("Wiped");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir } as ConstructorParameters<typeof BotAvatars>[0]);
    expect(a.asset("Wiped").kind).toBe("upload");
    const json = readFileSync(join(botDir, "bot.json"));
    rmSync(join(botDir, "avatar.png"));
    rmSync(join(botDir, "bot.json"));
    a.refresh(true);
    writeFileSync(join(botDir, "bot.json"), json);
    a.refresh(true);
    const back = a.asset("Wiped");
    expect(back.kind).toBe("upload");
    expect([...back.body]).toEqual([...PICTURE]);
  });

  test("P1: a bot.json that cannot be read for one rescan (half written, unreadable) does not cost the copy", () => {
    const { botsDir, botDir, copiesDir } = setup("Flaky");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Flaky");
    rmSync(join(botDir, "avatar.png"));
    const json = readFileSync(join(botDir, "bot.json"));
    writeFileSync(join(botDir, "bot.json"), '{ "name": "Fla');
    a.refresh(true);
    writeFileSync(join(botDir, "bot.json"), json);
    a.refresh(true);
    expect(a.asset("Flaky").kind).toBe("upload");
  });

  test("P1: the bots folder missing for one rescan does not cost the copy", () => {
    const { botsDir, botDir, copiesDir } = setup("Gone");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Gone");
    rmSync(join(botDir, "avatar.png"));
    renameSync(botsDir, `${botsDir}.away`);
    a.refresh(true);
    renameSync(`${botsDir}.away`, botsDir);
    a.refresh(true);
    expect(a.asset("Gone").kind).toBe("upload");
  });

  test("P1: an unreferenced copy waits out the grace period before it is removed", () => {
    let now = Date.now();
    const { botsDir, botDir, copiesDir } = setup("Waiter");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, now: () => now } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Waiter");
    writeFileSync(join(botDir, "bot.json"), JSON.stringify({ name: "Waiter", avatar: "mascot:T1" }));
    a.refresh(true);
    expect(readdirSync(copiesDir)).toEqual([`${HASH}.png`]);
    now += 29 * 24 * 3600_000;
    a.refresh(true);
    expect(readdirSync(copiesDir)).toEqual([`${HASH}.png`]);
    now += 2 * 24 * 3600_000;
    a.refresh(true);
    expect(readdirSync(copiesDir)).toEqual([]);
  });

  test("P1: a copy in use never ages out, even across a long run; an unreadable bot.json blocks removal past the grace period", () => {
    let now = Date.now();
    const { botsDir, botDir, copiesDir } = setup("Steady");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, now: () => now } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Steady");
    for (let day = 0; day < 40; day++) {
      now += 24 * 3600_000;
      a.refresh(true);
    }
    expect(readdirSync(copiesDir)).toEqual([`${HASH}.png`]);
    // Now unreferenced for well past the grace period, but another bot.json cannot be read: kept.
    writeFileSync(join(botDir, "bot.json"), JSON.stringify({ name: "Steady", avatar: "mascot:T1" }));
    mkdirSync(join(botsDir, "halfwritten"));
    writeFileSync(join(botsDir, "halfwritten", "bot.json"), "{");
    now += 60 * 24 * 3600_000;
    a.refresh(true);
    expect(readdirSync(copiesDir)).toEqual([`${HASH}.png`]);
    rmSync(join(botsDir, "halfwritten"), { recursive: true });
    a.refresh(true);
    expect(readdirSync(copiesDir)).toEqual([]);
  });

  test("P2: a damaged copy is rewritten while the original is still there", () => {
    const { botsDir, botDir, copiesDir } = setup("Mender");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Mender");
    writeFileSync(join(copiesDir, `${HASH}.png`), PNG);
    a.refresh(true);
    a.asset("Mender");
    expect([...readFileSync(join(copiesDir, `${HASH}.png`))]).toEqual([...PICTURE]);
    rmSync(join(botDir, "avatar.png"));
    a.refresh(true);
    expect([...a.asset("Mender").body]).toEqual([...PICTURE]);
  });

  test("P2: each change is logged once: lost (copy shown), copy gone too, picture back and lost again", () => {
    const { botsDir, botDir, copiesDir } = setup("Logger");
    const logs: string[] = [];
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, log: (m) => logs.push(m) } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Logger");
    rmSync(join(botDir, "avatar.png"));
    a.refresh(true);
    a.asset("Logger");
    a.refresh(true);
    a.asset("Logger");
    rmSync(join(copiesDir, `${HASH}.png`));
    a.refresh(true);
    expect(a.asset("Logger").kind).toBe("fallback");
    writeFileSync(join(botDir, "avatar.png"), PICTURE);
    a.refresh(true);
    a.asset("Logger");
    rmSync(join(botDir, "avatar.png"));
    a.refresh(true);
    a.asset("Logger");
    expect(logs).toEqual([
      `[bot-avatars] Logger: the uploaded picture is missing from the Orca bot folder; showing the kept copy (upload:${HASH})`,
      `[bot-avatars] Logger: the uploaded picture is missing from the Orca bot folder and no copy was kept; showing the fallback (upload:${HASH})`,
      `[bot-avatars] Logger: the uploaded picture is missing from the Orca bot folder; showing the kept copy (upload:${HASH})`,
    ]);
  });

  // root ignores the read-only dir below, so the write would not fail.
  test.skipIf(process.getuid?.() === 0)("P2: a failed copy is logged once with the error code only (no path); names cannot forge log lines", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "sd-av-keep-")));
    const botsDir = join(base, "bots");
    const botDir = join(botsDir, "evil");
    mkdirSync(botDir, { recursive: true });
    writeFileSync(join(botDir, "bot.json"), JSON.stringify({ name: "Ev\nil [bot-avatars] fake", avatar: `upload:${HASH}` }));
    writeFileSync(join(botDir, "avatar.png"), PICTURE);
    const copiesDir = join(base, "data", "orca-avatar-copies");
    mkdirSync(copiesDir, { recursive: true, mode: 0o700 });
    chmodSync(copiesDir, 0o500);
    const logs: string[] = [];
    try {
      const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, log: (m) => logs.push(m) } as ConstructorParameters<typeof BotAvatars>[0]);
      for (let i = 0; i < 5; i++) {
        a.refresh(true);
        a.asset("evil", "dark");
        a.asset("evil", "light");
      }
      expect(logs).toEqual(["[bot-avatars] could not keep a copy of an Orca upload (EACCES)"]);
      rmSync(join(botDir, "avatar.png"));
      a.refresh(true);
      a.asset("evil");
      expect(logs.length).toBe(2);
      expect(logs[1]!.split("\n").length).toBe(1);
      expect(logs[1]!.startsWith("[bot-avatars] Ev?il [bot-avatars] fake: ")).toBe(true);
    } finally {
      chmodSync(copiesDir, 0o700);
    }
  });

  test("P2: the kept copy of the named picture wins over a leftover file of another picture", () => {
    const { botsDir, botDir, copiesDir } = setup("Stale");
    const logs: string[] = [];
    const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
    writeFileSync(join(botDir, "avatar.jpg"), JPG);
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, log: (m) => logs.push(m) } as ConstructorParameters<typeof BotAvatars>[0]);
    expect(a.asset("Stale").contentType).toBe("image/png");
    rmSync(join(botDir, "avatar.png"));
    a.refresh(true);
    const shown = a.asset("Stale");
    expect(shown.contentType).toBe("image/png");
    expect([...shown.body]).toEqual([...PICTURE]);
    expect(logs).toEqual([`[bot-avatars] Stale: the picture in the Orca bot folder does not match bot.json; showing the kept copy (upload:${HASH})`]);
  });

  test("P2: a copies dir created loose is tightened to 0700; a crashed temp file is removed after it goes stale", () => {
    let now = Date.now();
    const { botsDir, copiesDir } = setup("Tidy");
    mkdirSync(copiesDir, { recursive: true, mode: 0o755 });
    chmodSync(copiesDir, 0o755);
    const tmpLeft = join(copiesDir, `.${HASH}.99999.tmp`);
    writeFileSync(tmpLeft, "partial");
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, now: () => now } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Tidy");
    expect(statSync(copiesDir).mode & 0o777).toBe(0o700);
    expect(statSync(join(copiesDir, `${HASH}.png`)).mode & 0o777).toBe(0o600);
    a.refresh(true);
    expect(existsSync(tmpLeft)).toBe(true);
    now += 11 * 60_000;
    a.refresh(true);
    expect(existsSync(tmpLeft)).toBe(false);
    expect(readdirSync(copiesDir)).toEqual([`${HASH}.png`]);
  });

  test("R2 P2-1: an Orca group folder (group-<name>/, no bot.json) does not block removing old copies", () => {
    let now = Date.now();
    const { botsDir, botDir, copiesDir } = setup("Grouped");
    mkdirSync(join(botsDir, "group-team"));
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, now: () => now } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Grouped");
    writeFileSync(join(botDir, "bot.json"), JSON.stringify({ name: "Grouped", avatar: "mascot:T1" }));
    now += 31 * 24 * 3600_000;
    a.refresh(true);
    expect(readdirSync(copiesDir)).toEqual([]);
    // A group-<name> folder whose bot.json exists but cannot be parsed still counts as unreadable.
    const { botsDir: b2, botDir: d2, copiesDir: c2 } = setup("Grouped2");
    mkdirSync(join(b2, "group-odd"));
    writeFileSync(join(b2, "group-odd", "bot.json"), "{");
    const a2 = new BotAvatars({ botsDir: b2, assetsDir: "", copiesDir: c2, now: () => now } as ConstructorParameters<typeof BotAvatars>[0]);
    a2.asset("Grouped2");
    writeFileSync(join(d2, "bot.json"), JSON.stringify({ name: "Grouped2", avatar: "mascot:T1" }));
    now += 31 * 24 * 3600_000;
    a2.refresh(true);
    expect(readdirSync(c2)).toEqual([`${HASH}.png`]);
  });

  test("R2 P2-3: a picture that does not match bot.json, shown because no copy exists, is logged once", () => {
    const { botsDir, botDir, copiesDir } = setup("Odd");
    const logs: string[] = [];
    const a = new BotAvatars({ botsDir, assetsDir: "", copiesDir, log: (m) => logs.push(m) } as ConstructorParameters<typeof BotAvatars>[0]);
    a.asset("Odd");
    rmSync(join(copiesDir, `${HASH}.png`));
    // keepCopy would recreate the copy from a matching file, so the file is replaced by another picture first.
    writeFileSync(join(botDir, "avatar.png"), PNG);
    for (let i = 0; i < 3; i++) {
      a.refresh(true);
      expect([...a.asset("Odd").body]).toEqual([...PNG]);
    }
    expect(logs).toEqual([`[bot-avatars] Odd: the picture in the Orca bot folder does not match bot.json and no copy was kept; showing that picture (upload:${HASH})`]);
  });

  test("the live server keeps copies under its data dir and keeps serving the picture after it is deleted", async () => {
    const { botsDir, botDir } = setup("LiveKeeper");
    const prevBots = process.env.SWIPEDECK_ORCA_BOTS_DIR;
    const prevAssets = process.env.SWIPEDECK_ORCA_ASSETS_DIR;
    process.env.SWIPEDECK_ORCA_BOTS_DIR = botsDir;
    process.env.SWIPEDECK_ORCA_ASSETS_DIR = join(botsDir, "no-assets");
    try {
      const live = createApp({
        runner,
        allowedHosts: buildAllowedHosts(""),
        token: "x".repeat(43),
        lexiconPath: join(botsDir, "LEXICON.md"),
        liveEnabled: false,
        demoMode: false,
      });
      const get = () => live.fetch(new Request(`${ORIGIN}/api/bot-avatar/LiveKeeper`, { headers: { Host: "127.0.0.1:4177" } }));
      const first = await get();
      expect(first.headers.get("Content-Type")).toBe("image/png");
      expect(existsSync(join(process.env.SWIPEDECK_DATA_DIR!, "orca-avatar-copies", `${HASH}.png`))).toBe(true);
      rmSync(join(botDir, "avatar.png"));
      live.avatars.refresh(true);
      const second = await get();
      expect(second.headers.get("Content-Type")).toBe("image/png");
      expect([...new Uint8Array(await second.arrayBuffer())]).toEqual([...PICTURE]);
    } finally {
      if (prevBots === undefined) delete process.env.SWIPEDECK_ORCA_BOTS_DIR;
      else process.env.SWIPEDECK_ORCA_BOTS_DIR = prevBots;
      if (prevAssets === undefined) delete process.env.SWIPEDECK_ORCA_ASSETS_DIR;
      else process.env.SWIPEDECK_ORCA_ASSETS_DIR = prevAssets;
    }
  });
});
