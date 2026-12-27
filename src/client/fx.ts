// Tactile FX: Web Audio synth, haptics, stamp slam, screen shake, particles.

import type { CueMap, Timbre } from "./sound-bank";
import { reduced } from "./motion";
import { StudioVoice, type Line, type VoiceOptions, type VoiceRole } from "./studio-voice";
import { HOLD_MS } from "../shared/answer";
import type { Direction } from "../shared/types";
import { ASSET_VERSION } from "./build-meta";
import { comboFrequency } from "./state";
import { chimes, type Chime, PREVIEW_CARDS, PREVIEW_SPACING } from "./score";
import { t } from "./i18n";

/** Direction colours as CSS custom properties, so every skin paints stamps and glows its own way. */
export const DIR_COLOR: Record<Direction, string> = {
  right: "var(--go)",
  left: "var(--red)",
  up: "var(--god)",
  down: "var(--dir-down)",
};

type Tone = "tick" | "slam" | "reject" | "thud" | "combo" | "clear" | "undo";

/** Mastered tactile SFX cues served from /sfx/<cue>.mp3 (precached by the service worker). */
export const SFX_CUES = ["tick", "slam", "reject", "thud", "undo", "clear", "hold-loop", "sheet"] as const;
export type SfxCue = (typeof SFX_CUES)[number];
/** Cache-busting tag shared with index.html / sw.js: the build's content hash (src/client/build-meta.ts). */
export const SFX_VERSION = ASSET_VERSION;
export const sfxUrl = (cue: SfxCue): string => `/sfx/${cue}.mp3?v=${SFX_VERSION}`;

/** Fade applied when a hold charge is released early, cancelled or completed (no click at the cut). */
export const HOLD_RELEASE_S = 0.025;

interface HoldVoice {
  src: AudioScheduledSourceNode;
  gain: GainNode;
}

/** A first touch drag may precede sticky user activation in Chromium. */
export function vibrateIfActive(pattern: number | number[]): void {
  try {
    if (typeof navigator === "undefined" || navigator.userActivation?.hasBeenActive === false) return;
    navigator.vibrate?.(pattern);
  } catch {
    /* unsupported */
  }
}

export class Fx {
  private sound = true;
  private readonly speaker = new StudioVoice();
  setVoice(role: VoiceRole): void { this.speaker.setRole(role); }
  silenceVoice(): void { this.speaker.cancel(); }
  sending(id: string | undefined): void {
    if (id) this.speaker.delivery.start(id, () => this.say("sending", {progressId: id}));
  }
  settled(id: string | undefined, result: "sent" | "failed" | "verifying"): void {
    const receipt = this.speaker.delivery.finish(id, result);
    if (receipt) this.say(receipt);
  }
  say(line: Line, options: VoiceOptions = {}): void {
    if (!this.speaker.enabled || !this.sound || !this.level) return;
    if (this.bank(line === "undo" ? "undo" : "slam") === "off" && options.preview === undefined) {
      this.silenceVoice();
      return;
    }
    const ctx = this.audio();
    if (ctx) void this.speaker.say(ctx, line, this.level, options);
  }

  /** Explicit sampler taps play a show prop regardless of the live MC preference. */
  auditionProp(line: Line, index: number): boolean {
    const ctx = this.audio();
    if (!ctx) return false;
    void this.speaker.say(ctx,line,this.level,{preview:index,previewRole:"se"});
    return true;
  }

  private timbre: Timbre = "original";
  private level = 1;
  private haptics = true;
  private variants: CueMap = {};
  private foley = new Map<string, AudioBuffer>();
  private loads = new Map<string, Promise<void>>();
  private previewId = 0;
  private voices = new Map<AudioScheduledSourceNode, GainNode>();

  configure(timbre: Timbre, volume: number, haptics: boolean, overrides: CueMap = {}): void {
    const changed = this.timbre !== timbre || SFX_CUES.some((cue) => this.variants[cue] !== overrides[cue]);
    if (changed || volume === 0) this.stopPlaying();
    this.variants = { ...overrides };
    this.timbre = timbre;
    this.level = Math.min(1, Math.max(0, volume / 100)) ** 1.55;
    this.haptics = haptics;
    if (changed && this.ctx && this.sound && this.level > 0) void this.loadSounds(this.ctx);
  }

  private bank(cue: SfxCue) { return this.variants[cue] ?? this.timbre; }

  private loadSounds(ctx: BaseAudioContext, warm = false): Promise<void[]> {
    return Promise.all(SFX_CUES.map((cue) => {
      const bank = this.bank(cue);
      // Original retains its first-gesture timing. For personalized sounds
      // decode just the selected take of each action, never every bank.
      if (bank === "off" || this.sample(cue) || (warm && bank === "original")) return;
      const key = bank + "-" + cue;
      if (!this.loads.has(key)) {
        const path = bank === "original" ? sfxUrl(cue) : "/foley/" + key + ".wav?v=" + SFX_VERSION;
        const loading = fetch(path)
          .then(async (res) => {
            if (!res.ok) return;
            const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
            if (bank === "original") this.buffers.set(cue, buffer);
            else this.foley.set(key, buffer);
          })
          .catch(() => { /* missed gestures stay quiet, retry on the next input */ })
          .finally(() => { this.loads.delete(key); });
        this.loads.set(key, loading);
      }
      return this.loads.get(key);
    }));
  }

  private stopPlaying(): void {
    this.speaker.cancel();
    this.previewId++;
    this.holdStop();
    for (const [voice, gate] of this.voices) {
      try {
        const at = this.ctx!.currentTime;
        gate.gain.cancelScheduledValues(at);
        gate.gain.setValueAtTime(gate.gain.value, at);
        gate.gain.linearRampToValueAtTime(0, at + .012);
        voice.stop(at + .014);
      } catch { /* already finished */ }
    }
    this.voices.clear();
  }

  private sample(cue: SfxCue): AudioBuffer | undefined {
    const bank = this.bank(cue);
    return bank === "original" ? this.buffers.get(cue) : this.foley.get(bank + "-" + cue);
  }

  /** A local audition, independent of the live queue, undo timers and session count. */
  async previewRun(): Promise<boolean> {
    this.stopPlaying();
    const id = this.previewId;
    const ctx = this.audio();
    if (!ctx || this.bank("slam") === "off") return false;
    await this.preload();
    if (id !== this.previewId || !this.sound || !this.sample("slam")) return false;
    for (let i=0; i<PREVIEW_CARDS; i++) {
      const delay = i * PREVIEW_SPACING;
      this.play("slam", {delay});
      this.accent("slam", i+1, delay);
    }
    return true;
  }

  async preview(cue: SfxCue): Promise<void> {
    if (!this.sound || this.level === 0) return;
    this.stopPlaying();
    const play = this.previewId;
    const ctx = this.audio();
    if (!ctx) return;
    await this.preload();
    if (play !== this.previewId || !this.sound || this.bank(cue) === "off") return;
    if (cue === "hold-loop") this.holdStart();
    else if (cue === "sheet") this.sheetOpen();
    else this.tone(cue);
  }

  cancelPreview(): void { this.stopPlaying(); }

  /** Resolve the two parts of the 650 ms gesture against the same audio clock. */
  async previewPair(): Promise<void> {
    this.stopPlaying();
    const id = this.previewId;
    const ctx = this.audio();
    if (!ctx) return;
    await this.preload();
    if (id !== this.previewId || !this.sound) return;
    this.holdStart(HOLD_MS);
    const voice = this.hold;
    const end = ctx.currentTime + HOLD_MS / 1000;
    if (voice) {
      voice.gain.gain.setValueAtTime(voice.gain.gain.value, end);
      voice.gain.gain.linearRampToValueAtTime(0, end + HOLD_RELEASE_S);
      voice.src.stop(end + HOLD_RELEASE_S + .005);
    }
    this.play("slam", { delay: Math.max(0, end - ctx.currentTime) });
  }
  private ctx: AudioContext | null = null;
  private buffers = new Map<SfxCue, AudioBuffer>();
  private hold: HoldVoice | null = null;

  constructor(
    private layer: HTMLElement,
    private shakeTarget: HTMLElement,
  ) {}

  get soundOn(): boolean {
    return this.sound;
  }
  set soundOn(on: boolean) {
    this.sound = on;
    if (!on) this.stopPlaying();
  }

  private audio(): AudioContext | null {
    if (!this.sound || this.level === 0) return null;
    try {
      if (!this.ctx) {
        if (typeof window === "undefined") return null;
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        this.ctx = new Ctor();
      }
      if (this.ctx.state === "suspended" || String(this.ctx.state) === "interrupted") void this.ctx.resume()?.catch(() => {});
      return this.ctx;
    } catch {
      return null;
    }
  }

  /** Prepare the selected timbres after first paint without opening an audio
   * output or starting playback. The live context still requires user input. */
  async warmTimbres(): Promise<void> {
    if (!this.sound || !this.level || typeof OfflineAudioContext === "undefined" ||
        typeof fetch !== "function" || !SFX_CUES.some((c) => this.bank(c) !== "original" && this.bank(c) !== "off" && !this.sample(c))) return;
    try {
      await this.loadSounds(new OfflineAudioContext(2, 1, 48000), true);
    } catch { /* Unsupported offline decoding: retry on the first gesture. */ }
  }

  /** Unlock playback in the user gesture. In-flight fetches are shared with
   * the warm-up and failed decodes can be retried by the next interaction. */
  async preload(): Promise<void> {
    if (!this.sound) return;
    const ctx = this.audio();
    if (ctx && typeof fetch === "function") {
      this.speaker.prime(ctx);
      await this.loadSounds(ctx);
    }
  }

  /** Decoded cue count (diagnostics / tests). */
  get loadedCues(): number {
    return this.buffers.size;
  }

  /** Plays a decoded cue; false when it is not decoded yet so the caller falls back to the synth. */
  private play(cue: SfxCue, opts: { rate?: number; gain?: number; delay?: number } = {}): boolean {
    if (this.bank(cue) === "off") return true;
    const buf = this.sample(cue);
    // Never play an unrelated electronic fallback while another voice is loading.
    if (!buf) return this.bank(cue) !== "original";
    const ctx = this.audio();
    if (!ctx) return true; // sound off / no context: nothing to play, and nothing to fall back to
    try {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = opts.rate ?? 1;
      const g = ctx.createGain();
      g.gain.value = (opts.gain ?? 1) * this.level;
      this.voices.set(src, g);
      src.onended = () => this.voices.delete(src);
      src.connect(g).connect(ctx.destination);
      src.start(ctx.currentTime + (opts.delay ?? 0));
      return true;
    } catch {
      return false;
    }
  }

  private osc(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0, ramp: "exp" | "lin" = "exp", note?: Chime): void {
    const ctx = this.audio();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    if (note?.partials && ctx.createPeriodicWave) {
      const partials = new Float32Array([0, ...note.partials]);
      o.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(partials.length), partials));
    } else o.type = type;
    o.frequency.setValueAtTime(f0, now);
    if (ramp === "exp") o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), now + dur * 0.8);
    else o.frequency.linearRampToValueAtTime(f1, now + dur * 0.8);
    if (note?.attack) {
      g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(vol * this.level, now + note.attack);
    } else g.gain.setValueAtTime(vol * this.level, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + dur);
    this.voices.set(o,g);
    o.onended = () => this.voices.delete(o);
    o.connect(g).connect(ctx.destination);
    o.start(now);
    o.stop(now + dur + 0.02);
  }

  private noise(dur: number, vol: number, lowpass: number): void {
    const ctx = this.audio();
    if (!ctx) return;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = lowpass;
    const g = ctx.createGain();
    g.gain.value = vol * this.level;
    src.connect(f).connect(g).connect(ctx.destination);
    src.start();
  }

  private accent(cue: "slam" | "reject", count: number, delay = 0): void {
    for (const note of chimes(this.bank(cue),count)) {
      this.osc(note.shape, note.hz, note.hz, note.seconds, note.level, delay + note.delay, "exp", note);
    }
  }

  tone(t: Tone, combo = 0, cue: "slam" | "reject" = "slam"): void {
    if (!this.sound) return;
    switch (t) {
      case "tick":
        // Organic micro-pitch drift so rapid consecutive ticks feel physical, not machine-gunned.
        if (!this.play("tick", { rate: 0.97 + Math.random() * 0.06 })) this.osc("triangle", 1250, 1900, 0.035, 0.07);
        break;
      case "slam":
        if (!this.play("slam")) {
          this.osc("sine", 150, 40, 0.24, 0.42);
          this.noise(0.08, 0.25, 900);
        }
        break;
      case "reject":
        if (!this.play("reject")) {
          this.osc("sawtooth", 240, 70, 0.3, 0.12, 0, "lin");
          this.noise(0.32, 0.18, 3200);
        }
        break;
      case "thud":
        if (!this.play("thud")) this.osc("sine", 95, 55, 0.12, 0.22);
        break;
      case "combo": {
        if (this.bank(cue) === "off") return;
        if (this.bank(cue) !== "original" || this.buffers.has(cue)) {
          this.accent(cue,combo);
          break;
        }
        // Existing lightweight fallback only when the original samples are unavailable.
        const f = comboFrequency(combo);
        this.osc("triangle", f, f, 0.12, 0.16, 0.05);
        this.osc("triangle", f * Math.pow(2, 4 / 12), f * Math.pow(2, 4 / 12), 0.16, 0.12, 0.11);
        if (combo >= 3) this.osc("square", f * 2, f * 2, 0.12, 0.04, 0.17);
        break;
      }
      case "clear":
        if (!this.play("clear")) [0, 4, 7, 12].forEach((s, i) => this.osc("triangle", 523.25 * Math.pow(2, s / 12), 523.25 * Math.pow(2, s / 12), 0.22, 0.14, i * 0.09));
        break;
      case "undo":
        if (!this.play("undo")) this.osc("sine", 700, 980, 0.1, 0.1);
        break;
    }
  }

  /** Soft drawer/sheet slide when a sheet or drawer opens. */
  sheetOpen(): void {
    if (!this.sound) return;
    if (this.play("sheet")) return;
    this.osc("sine", 340, 520, 0.09, 0.035);
    this.noise(0.07, 0.04, 2400);
  }

  /** Starts the hold-to-confirm charge (sample, or a rising synth swell until it is decoded). */
  holdStart(durationMs = 650): void {
    this.holdStop();
    if (this.bank("hold-loop") === "off") return;
    const ctx = this.audio();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const gain = ctx.createGain();
      gain.connect(ctx.destination);
      const buf = this.sample("hold-loop");
      if (!buf && this.bank("hold-loop") !== "original") return;
      let src: AudioScheduledSourceNode;
      if (buf) {
        const b = ctx.createBufferSource();
        b.buffer = buf;
        gain.gain.setValueAtTime(this.level, now);
        b.connect(gain);
        src = b;
      } else {
        const dur = Math.max(0.2, durationMs / 1000);
        const o = ctx.createOscillator();
        o.type = "sine";
        o.frequency.setValueAtTime(180, now);
        o.frequency.exponentialRampToValueAtTime(420, now + dur);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.045 * this.level, now + 0.04);
        o.connect(gain);
        src = o;
      }
      src.start(now);
      if (!buf) src.stop(now + durationMs / 1000 + .06);
      const voice: HoldVoice = { src, gain };
      src.onended = () => {
        if (this.hold === voice) this.hold = null;
      };
      this.hold = voice;
    } catch {
      this.hold = null;
    }
  }

  /** Releases the hold charge with a 25 ms gain ramp before stopping, so there is never a pop. */
  holdStop(): void {
    const voice = this.hold;
    if (!voice) return;
    this.hold = null;
    const ctx = this.ctx;
    try {
      if (!ctx) {
        voice.src.stop();
        return;
      }
      const t = ctx.currentTime;
      const g = voice.gain.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(0, t + HOLD_RELEASE_S);
      voice.src.stop(t + HOLD_RELEASE_S + 0.005);
    } catch {
      /* already stopped */
    }
  }

  vibrate(pattern: number | number[]): void {
    if (this.haptics) vibrateIfActive(pattern);
  }

  lockTick(): void {
    this.tone("tick");
    this.vibrate(12);
  }

  /** Browsing moves the paper, with no implication that a decision has been made. */
  page(delta: -1 | 1): void {
    if (this.sound) this.play("sheet", { rate: delta < 0 ? 1.15 : 1.04, gain: .5 });
  }

  shelve(): void {
    if (this.sound) this.play("sheet", { rate: .79, gain: .88 });
  }

  wallThud(): void {
    this.tone("thud");
    this.vibrate([8, 30, 8]);
  }

  shake(): void {
    if (reduced() || document.documentElement?.dataset?.scheme === "ink") return;
    this.shakeTarget.classList.remove("shake");
    void this.shakeTarget.offsetWidth;
    this.shakeTarget.classList.add("shake");
    window.setTimeout(() => this.shakeTarget.classList.remove("shake"), 300);
  }

  stamp(text: string, color: string, sub?: string): void {
    // The compact material views give feedback in the undo bar itself.
    if (document.documentElement?.hasAttribute?.("data-design")) return;
    const el = document.createElement("div");
    el.className = "stamp";
    el.setAttribute("data-testid", "decision-stamp");
    el.setAttribute("role", "status");
    el.setAttribute("aria-label", t("fx.stampAria", { text }));
    el.style.setProperty("--ink", color);
    const main = document.createElement("span");
    main.className = "stamp-main";
    main.textContent = text;
    el.appendChild(main);
    if (sub) {
      const s = document.createElement("span");
      s.className = "stamp-sub";
      s.textContent = sub;
      el.appendChild(s);
    }
    this.layer.appendChild(el);
    window.setTimeout(() => el.remove(), 900);
  }

  particles(color: string, count = 22, origin?: { x: number; y: number }): void {
    if (reduced() || document.documentElement?.dataset?.scheme === "ink") return;
    const ox = origin?.x ?? window.innerWidth / 2;
    const oy = origin?.y ?? window.innerHeight / 2;
    for (let i = 0; i < count; i++) {
      const p = document.createElement("i");
      p.className = i % 3 === 0 ? "particle ink" : "particle";
      p.style.left = `${ox}px`;
      p.style.top = `${oy}px`;
      p.style.background = i % 2 === 0 ? color : i % 3 === 0 ? "var(--ink)" : "var(--paper)";
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const d = 70 + Math.random() * 140;
      p.style.setProperty("--tx", `${Math.cos(a) * d}px`);
      p.style.setProperty("--ty", `${Math.sin(a) * d}px`);
      p.style.setProperty("--rot", `${Math.round(Math.random() * 540)}deg`);
      this.layer.appendChild(p);
      window.setTimeout(() => p.remove(), 750);
    }
  }

  /** The live card carries its own exit; never create copies of actionable controls. */
  decision(dir: Direction, stampText: string, opts: { combo: number; sub?: string }): void {
    const color = DIR_COLOR[dir];
    if (dir === "left") {
      this.tone("reject");
      this.vibrate([30, 40, 30]);
    } else {
      this.stamp(stampText, color, opts.sub);
      this.shake();
      this.tone("slam");
      this.vibrate(dir === "up" ? [20, 30, 60] : 28);
      this.particles(color, dir === "up" ? 30 : 20);
    }
    this.tone("combo", opts.combo, dir === "left" ? "reject" : "slam");
  }
}
