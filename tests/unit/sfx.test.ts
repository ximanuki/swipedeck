// Round 20: tactile sound bank — assets, precache, MIME, and Fx playback/fallback.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { Fx, HOLD_RELEASE_S, SFX_CUES, SFX_VERSION, sfxUrl } from "../../src/client/fx";
import { chimes, PREVIEW_SPACING } from "../../src/client/score";
import { timbres } from "../../src/client/sound-bank";
import { createApp } from "../../src/server/index";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { buildAllowedHosts } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const EXPECTED: string[] = ["tick", "slam", "reject", "thud", "undo", "clear", "hold-loop", "sheet"];

// MPEG-1 Layer III bitrate table (kbps) and sample rates.
const BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const RATES = [44100, 48000, 32000];

function parseMp3(buf: Uint8Array): { frames: number; sampleRate: number; mono: boolean; seconds: number } {
  let i = 0;
  let frames = 0;
  let sampleRate = 0;
  let mono = true;
  while (i + 4 <= buf.length) {
    const b1 = buf[i + 1]!;
    const b2 = buf[i + 2]!;
    const b3 = buf[i + 3]!;
    if (buf[i] !== 0xff || (b1 & 0xe0) !== 0xe0) throw new Error(`no frame sync at byte ${i}`);
    if (((b1 >> 3) & 3) !== 3 || ((b1 >> 1) & 3) !== 1) throw new Error(`not MPEG-1 Layer III at byte ${i}`);
    const kbps = BITRATES[(b2 >> 4) & 0xf] ?? 0;
    const rate = RATES[(b2 >> 2) & 3] ?? 0;
    if (!kbps || !rate) throw new Error(`bad header at byte ${i}`);
    const pad = (b2 >> 1) & 1;
    sampleRate = rate;
    mono = mono && (b3 >> 6) === 3;
    i += Math.floor((144000 * kbps) / rate) + pad;
    frames++;
  }
  if (i !== buf.length) throw new Error(`trailing ${buf.length - i} bytes after last frame`);
  return { frames, sampleRate, mono, seconds: (frames * 1152) / sampleRate };
}

describe("SFX bank assets (public/sfx)", () => {
  test("SFX_CUES lists exactly the 8 active tactile cues and URLs carry ?v=<ASSET_VERSION>", () => {
    expect([...SFX_CUES] as string[]).toEqual(EXPECTED);
    expect(SFX_VERSION).toBe(ASSET_VERSION);
    expect(ASSET_VERSION).toMatch(/^[0-9a-f]{10}$/);
    expect(SFX_CUES as readonly string[]).not.toContain("defer");
    expect(sfxUrl("hold-loop")).toBe(`/sfx/hold-loop.mp3?v=${ASSET_VERSION}`);
  });

  test("each MP3 exists, is a clean MPEG-1 Layer III 44.1 kHz mono frame chain with no ID3 tag, < 32 KB; total < 150 KB", () => {
    let total = 0;
    for (const cue of EXPECTED) {
      const path = join(ROOT, "public", "sfx", `${cue}.mp3`);
      const size = statSync(path).size;
      expect(size, cue).toBeGreaterThan(400);
      expect(size, cue).toBeLessThan(32 * 1024);
      total += size;
      const bytes = new Uint8Array(readFileSync(path));
      expect(String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!), `${cue} has no ID3 metadata`).not.toBe("ID3");
      const info = parseMp3(bytes);
      expect(info.sampleRate, cue).toBe(44100);
      expect(info.mono, cue).toBe(true);
      expect(info.frames, cue).toBeGreaterThanOrEqual(2);
      expect(info.seconds, cue).toBeLessThan(1.2);
    }
    expect(total).toBeLessThan(150 * 1024);
  });

  test("service worker precaches exactly the 8 /sfx/<cue>.mp3?v=<ASSET_VERSION> URLs in SHELL; the retired defer cue is gone", () => {
    const sw = readFileSync(join(ROOT, "public", "sw.js"), "utf8");
    const shell = sw.slice(sw.indexOf("const SHELL = ["), sw.indexOf("];", sw.indexOf("const SHELL = [")));
    for (const cue of EXPECTED) expect(shell).toContain(`"/sfx/${cue}.mp3?v=${ASSET_VERSION}"`);
    expect(shell.match(/"\/sfx\//g)).toHaveLength(8);
    expect(sw).not.toContain("defer");
    expect(existsSync(join(ROOT, "public", "sfx", "defer.mp3"))).toBe(false);
    expect(readdirSync(join(ROOT, "public", "sfx")).sort()).toEqual(EXPECTED.map((c) => `${c}.mp3`).sort());
  });

  test("server serves /sfx/tick.mp3 as 200 audio/mpeg, and the page CSP allows same-origin fetch + media", async () => {
    const app = createApp({ publicDir: join(ROOT, "public"), allowedHosts: buildAllowedHosts(""), token: "t".repeat(43) });
    const r = await app.fetch(new Request(`http://127.0.0.1:4177/sfx/tick.mp3?v=${ASSET_VERSION}`, { headers: { host: "127.0.0.1:4177" } }));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("audio/mpeg");
    expect((await r.arrayBuffer()).byteLength).toBe(statSync(join(ROOT, "public", "sfx", "tick.mp3")).size);
    const page = await app.fetch(new Request("http://127.0.0.1:4177/", { headers: { host: "127.0.0.1:4177" } }));
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("media-src 'self' blob:");
    expect(csp).toContain("connect-src 'self'");
  });

  test("server source maps .mp3 / .wav / .ogg static types", () => {
    const src = readFileSync(join(ROOT, "src", "server", "index.ts"), "utf8");
    expect(src).toContain('".mp3": "audio/mpeg"');
    expect(src).toContain('".wav": "audio/wav"');
    expect(src).toContain('".ogg": "audio/ogg"');
  });
});

// ---------------------------------------------------------------------------
// Fx: audio-less safety + fake WebAudio graph
// ---------------------------------------------------------------------------

type Call = { kind: string; [k: string]: unknown };

class FakeParam {
  value: number;
  events: Call[] = [];
  constructor(v: number) {
    this.value = v;
  }
  setValueAtTime(v: number, t: number) {
    this.events.push({ kind: "set", v, t });
    this.value = v;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.events.push({ kind: "lin", v, t });
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.events.push({ kind: "exp", v, t });
  }
  cancelScheduledValues(t: number) {
    this.events.push({ kind: "cancel", t });
  }
}

class FakeNode {
  constructor(public ctx: FakeCtx) {}
  connect<T>(n: T): T {
    return n;
  }
}

class FakeSource extends FakeNode {
  buffer: unknown = null;
  playbackRate = new FakeParam(1);
  frequency = new FakeParam(440);
  type = "sine";
  kind: "buffer" | "osc" = "buffer";
  onended: (() => void) | null = null;
  started: number | null = null;
  stopped: number | null = null;
  start(t = 0) {
    this.started = t;
  }
  stop(t = 0) {
    this.stopped = t;
  }
}

class FakeCtx {
  static last: FakeCtx | null = null;
  currentTime = 1;
  sampleRate = 48000;
  state = "running";
  destination = {};
  sources: FakeSource[] = [];
  gains: { gain: FakeParam }[] = [];
  decoded = 0;
  constructor() {
    FakeCtx.last = this;
  }
  resume() {
    return Promise.resolve();
  }
  createBufferSource() {
    const s = new FakeSource(this);
    s.kind = "buffer";
    this.sources.push(s);
    return s;
  }
  createOscillator() {
    const s = new FakeSource(this);
    s.kind = "osc";
    this.sources.push(s);
    return s;
  }
  createGain() {
    const g = Object.assign(new FakeNode(this), { gain: new FakeParam(1) });
    this.gains.push(g);
    return g;
  }
  createBiquadFilter() {
    return Object.assign(new FakeNode(this), { type: "", frequency: new FakeParam(0) });
  }
  createBuffer(_c: number, len: number) {
    return { getChannelData: () => new Float32Array(len) };
  }
  decodeAudioData(ab: ArrayBuffer) {
    this.decoded++;
    return Promise.resolve({ duration: 0.2, bytes: ab.byteLength });
  }
}

function fakeEl(): Record<string, unknown> {
  const el: Record<string, unknown> = {
    className: "",
    textContent: "",
    offsetWidth: 0,
    style: { setProperty() {}, left: "", top: "" },
    classList: { add() {}, remove() {} },
    setAttribute() {},
    appendChild() {},
    remove() {},
  };
  return el;
}

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, document: g.document, fetch: g.fetch };
afterEach(() => {
  g.window = saved.window;
  g.document = saved.document;
  g.fetch = saved.fetch;
  FakeCtx.last = null;
});

function installDom(withAudio: boolean, fetchOk = true): string[] {
  const fetched: string[] = [];
  g.window = {
    ...(withAudio ? { AudioContext: FakeCtx } : {}),
    setTimeout: (fn: () => void) => (fn(), 0),
    innerWidth: 390,
    innerHeight: 844,
  };
  g.document = { createElement: () => fakeEl() };
  g.fetch = async (url: string) => {
    fetched.push(url);
    if (!fetchOk) throw new Error("offline");
    return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0xc4]));
  };
  return fetched;
}

const newFx = () => new Fx(fakeEl() as unknown as HTMLElement, fakeEl() as unknown as HTMLElement);

test("a cold drag skips vibration until activation, with a fallback for older browsers", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const calls: (number | number[])[] = [];
  const nav = { vibrate: (pattern: number | number[]) => calls.push(pattern), userActivation: { hasBeenActive: false } };
  try {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: nav });
    const fx = newFx();
    fx.vibrate(8);
    expect(calls).toEqual([]);
    nav.userActivation.hasBeenActive = true;
    fx.vibrate([8, 30, 8]);
    expect(calls).toEqual([[8, 30, 8]]);
    Reflect.deleteProperty(nav, "userActivation");
    fx.vibrate(12);
    expect(calls).toEqual([[8, 30, 8], 12]);
    fx.configure("original", 100, false);
    fx.vibrate(8);
    expect(calls).toHaveLength(2);
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

describe("Fx sound bank", () => {
  test("audio-less environment: preload resolves and every cue method is a safe no-op", async () => {
    installDom(false);
    const fx = newFx();
    await fx.preload();
    expect(fx.loadedCues).toBe(0);
    expect(() => {
      fx.lockTick();
      fx.wallThud();
      fx.sheetOpen();
      fx.holdStart(650);
      fx.holdStop();
      for (const t of ["tick", "slam", "reject", "thud", "combo", "clear", "undo"] as const) fx.tone(t, 3);
      fx.decision("right", "承認", { combo: 2 });
      fx.decision("left", "却下", { combo: 0 });
      fx.decision("down", "決裁", { combo: 0, sub: "4 つ目" });
    }).not.toThrow();
  });

  test("bare Bun (no window at all): cue methods never throw", async () => {
    g.window = undefined;
    const fx = newFx();
    await fx.preload();
    expect(() => {
      fx.lockTick();
      fx.sheetOpen();
      fx.holdStart();
      fx.holdStop();
      fx.tone("combo", 4);
    }).not.toThrow();
  });

  test("preload is idempotent, fetches the 8 ?v=<ASSET_VERSION> URLs once and decodes them; skipped while sound is off", async () => {
    const fetched = installDom(true);
    const fx = newFx();
    fx.soundOn = false;
    await fx.preload();
    expect(fetched.length).toBe(0);
    fx.soundOn = true;
    await Promise.all([fx.preload(), fx.preload()]);
    await fx.preload();
    expect(fetched.sort()).toEqual(EXPECTED.map((c) => `/sfx/${c}.mp3?v=${ASSET_VERSION}`).sort());
    expect(fx.loadedCues).toBe(8);
    expect(FakeCtx.last!.decoded).toBe(8);
  });

  test("offline preload falls back to the synth and retries on a later call", async () => {
    installDom(true, false);
    const fx = newFx();
    await fx.preload();
    expect(fx.loadedCues).toBe(0);
    const ctx = FakeCtx.last!;
    fx.lockTick();
    expect(ctx.sources.some((s) => s.kind === "osc")).toBe(true); // synth tick
    expect(ctx.sources.some((s) => s.kind === "buffer" && s.buffer && (s.buffer as { bytes?: number }).bytes)).toBe(false);
    installDom(true, true);
    g.window = { ...(g.window as object), AudioContext: FakeCtx };
    await fx.preload();
    expect(fx.loadedCues).toBe(8);
  });

  test("decoded cues play through BufferSource → Gain; tick pitch drifts within 0.97..1.03", async () => {
    installDom(true);
    const fx = newFx();
    await fx.preload();
    const ctx = FakeCtx.last!;
    const before = ctx.sources.length;
    const rates: number[] = [];
    for (let i = 0; i < 40; i++) {
      fx.tone("tick");
      rates.push(ctx.sources[ctx.sources.length - 1]!.playbackRate.value);
    }
    expect(ctx.sources.length - before).toBe(40);
    expect(ctx.sources.slice(before).every((s) => s.kind === "buffer" && s.buffer)).toBe(true);
    expect(Math.min(...rates)).toBeGreaterThanOrEqual(0.97);
    expect(Math.max(...rates)).toBeLessThanOrEqual(1.03);
    expect(new Set(rates.map((r) => r.toFixed(4))).size).toBeGreaterThan(5);
  });

  test("combo with samples: silent below 2, a delicate delayed chime from 2 on (never on top of the punch attack)", async () => {
    installDom(true);
    const fx = newFx();
    await fx.preload();
    const ctx = FakeCtx.last!;
    let n = ctx.sources.length;
    fx.tone("combo", 1);
    expect(ctx.sources.length).toBe(n);
    fx.tone("combo", 3);
    const chime = ctx.sources.slice(n);
    expect(chime.length).toBe(2);
    expect(chime.every((s) => s.kind === "osc" && (s.started ?? 0) >= ctx.currentTime + 0.1)).toBe(true);
    n = ctx.sources.length;
    fx.decision("right", "承認", { combo: 0 });
    expect(ctx.sources.slice(n).map((s) => s.kind)).toEqual(["buffer"]); // slam sample only
    n = ctx.sources.length;
    fx.decision("down", "決裁", { combo: 0 });
    expect(ctx.sources.slice(n).map((s) => (s.buffer as { bytes?: number } | null)?.bytes !== undefined ? "buffer" : s.kind)).toEqual(["buffer"]); // down = slam punch, not a muffled defer
  });

  test("all voices retain the rising response and stop preview cancels scheduled notes", async () => {
    installDom(true);
    const fx = newFx();
    await fx.preload();
    const ctx = FakeCtx.last!;
    for (const name of timbres) {
      fx.configure(name, 100, false);
      const start = ctx.sources.length;
      expect(await fx.previewRun()).toBe(true);
      const played = ctx.sources.slice(start);
      const hits = played.filter(s => s.kind === "buffer");
      const notes = played.filter(s => s.kind === "osc");
      expect(hits.length).toBe(6);
      expect(notes.length).toBe(name === "original" ? 10 : 11);
      const pitch = (n: number) => chimes(name, n)[0]!.hz;
      expect(chimes(name, 1)).toEqual([]);
      expect(pitch(3) / pitch(2)).toBeCloseTo(2 ** (1/12), 8);
      expect(pitch(24)).toBe(pitch(25));
      for (let n = 0; n < hits.length; n++) {
        const at = hits[n]!.started!;
        expect(at).toBeCloseTo(ctx.currentTime + PREVIEW_SPACING*n, 5);
        const after = notes.filter(o => o.started! >= at && o.started! < at + PREVIEW_SPACING);
        expect(after.length).toBe(chimes(name,n+1).length);
        if (n) {
          expect(after[0]!.started! - at).toBeGreaterThanOrEqual(.099);
          expect(after[0]!.frequency.value).toBeCloseTo(pitch(n+1),5);
        }
      }
      fx.cancelPreview();
      expect(played.every(s => s.stopped !== null && s.stopped < ctx.currentTime + .1)).toBe(true);
    }
    expect(chimes("original",2).map(n=>n.delay)).toEqual([.12,.18]);
    expect(chimes("original",2)[0]!.hz).toBeCloseTo(987.767,2);
    expect(chimes("original",2)[1]!.hz).toBeCloseTo(1244.508,2);
  });

  test("a muted choice never leaks a chime, including an individually muted left swipe", async () => {
    installDom(true);
    const fx = newFx();
    await fx.preload();
    const ctx = FakeCtx.last!;
    fx.configure("pearl", 100, false, { slam: "off" });
    const before = ctx.sources.length;
    expect(await fx.previewRun()).toBe(false);
    fx.decision("right", "right", { combo: 5 });
    expect(ctx.sources.length).toBe(before);
    fx.configure("original", 100, false, { reject: "off" });
    fx.decision("left", "left", { combo: 6 });
    expect(ctx.sources.length).toBe(before);
    fx.decision("up", "yes", { combo: 3 });
    expect(ctx.sources.length).toBe(before + 3);
  });

  test("sheetOpen plays the sheet cue; holdStart plays hold-loop and holdStop ramps gain to 0 over 25 ms before stop()", async () => {
    installDom(true);
    const fx = newFx();
    await fx.preload();
    const ctx = FakeCtx.last!;
    fx.sheetOpen();
    expect(ctx.sources[ctx.sources.length - 1]!.kind).toBe("buffer");
    fx.holdStart(650);
    const src = ctx.sources[ctx.sources.length - 1]!;
    const gain = ctx.gains[ctx.gains.length - 1]!.gain;
    expect(src.kind).toBe("buffer");
    expect(src.stopped).toBeNull();
    ctx.currentTime = 1.3;
    fx.holdStop();
    const ramp = gain.events.find((e) => e.kind === "lin")!;
    expect(ramp).toEqual({ kind: "lin", v: 0, t: 1.3 + HOLD_RELEASE_S });
    expect(HOLD_RELEASE_S).toBe(0.025);
    expect(src.stopped!).toBeGreaterThanOrEqual(1.3 + HOLD_RELEASE_S);
    fx.holdStop(); // idempotent
    expect(gain.events.filter((e) => e.kind === "lin").length).toBe(1);
  });

  test("hold before decode uses a rising synth swell; turning sound off releases a running hold", () => {
    installDom(true);
    const fx = newFx();
    fx.holdStart(650);
    const ctx = FakeCtx.last!;
    const src = ctx.sources[ctx.sources.length - 1]!;
    expect(src.kind).toBe("osc");
    expect(src.frequency.events.some((e) => e.kind === "exp" && (e.v as number) > 300)).toBe(true);
    fx.soundOn = false;
    expect(src.stopped).not.toBeNull();
    const n = ctx.sources.length;
    fx.holdStart(650);
    fx.sheetOpen();
    fx.lockTick();
    expect(ctx.sources.length).toBe(n);
  });
});
