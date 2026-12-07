// Tactile FX: Web Audio synth, haptics, stamp slam, screen shake, shredder, particles.

import type { Direction } from "../shared/types";
import { ASSET_VERSION } from "./build-meta";
import { comboFrequency } from "./state";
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

export class Fx {
  private sound = true;
  private ctx: AudioContext | null = null;
  private buffers = new Map<SfxCue, AudioBuffer>();
  private preloading: Promise<void> | null = null;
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
    if (!on) this.holdStop();
  }

  private audio(): AudioContext | null {
    if (!this.sound) return null;
    try {
      if (!this.ctx) {
        if (typeof window === "undefined") return null;
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        this.ctx = new Ctor();
      }
      if (this.ctx.state === "suspended") void this.ctx.resume();
      return this.ctx;
    } catch {
      return null;
    }
  }

  /**
   * Fetch + decode every cue once (idempotent). Only while sound is on; silently does nothing without
   * AudioContext / fetch (tests, old browsers) or when offline and uncached — the synth covers those.
   */
  preload(): Promise<void> {
    if (!this.sound) return Promise.resolve();
    if (this.preloading) return this.preloading;
    const ctx = this.audio();
    if (!ctx || typeof fetch !== "function") return Promise.resolve();
    this.preloading = Promise.all(
      SFX_CUES.map(async (cue) => {
        if (this.buffers.has(cue)) return;
        try {
          const res = await fetch(sfxUrl(cue));
          if (!res.ok) return;
          const buf = await ctx.decodeAudioData(await res.arrayBuffer());
          this.buffers.set(cue, buf);
        } catch {
          /* offline / undecodable: synth fallback stays in charge for this cue */
        }
      }),
    ).then(() => {
      // Let a later interaction retry whatever failed (e.g. first load while offline).
      if (this.buffers.size < SFX_CUES.length) this.preloading = null;
    });
    return this.preloading;
  }

  /** Decoded cue count (diagnostics / tests). */
  get loadedCues(): number {
    return this.buffers.size;
  }

  /** Plays a decoded cue; false when it is not decoded yet so the caller falls back to the synth. */
  private play(cue: SfxCue, opts: { rate?: number; gain?: number; delay?: number } = {}): boolean {
    const buf = this.buffers.get(cue);
    if (!buf) return false;
    const ctx = this.audio();
    if (!ctx) return true; // sound off / no context: nothing to play, and nothing to fall back to
    try {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = opts.rate ?? 1;
      const g = ctx.createGain();
      g.gain.value = opts.gain ?? 1;
      src.connect(g).connect(ctx.destination);
      src.start(ctx.currentTime + (opts.delay ?? 0));
      return true;
    } catch {
      return false;
    }
  }

  private osc(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0, ramp: "exp" | "lin" = "exp"): void {
    const ctx = this.audio();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, now);
    if (ramp === "exp") o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), now + dur * 0.8);
    else o.frequency.linearRampToValueAtTime(f1, now + dur * 0.8);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + dur);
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
    g.gain.value = vol;
    src.connect(f).connect(g).connect(ctx.destination);
    src.start();
  }

  tone(t: Tone, combo = 0): void {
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
        const f = comboFrequency(combo);
        if (this.buffers.has("slam")) {
          // Sample bank live: the decision punch carries the moment; from a 2-streak on, a delicate
          // ascending two-note glass chime lands after the punch's attack, its pitch climbing per step.
          if (combo < 2) break;
          this.osc("sine", f * 2, f * 2, 0.14, 0.035, 0.12);
          this.osc("sine", f * 2 * Math.pow(2, 4 / 12), f * 2 * Math.pow(2, 4 / 12), 0.18, 0.03, 0.18);
          break;
        }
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
    const ctx = this.audio();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const gain = ctx.createGain();
      gain.connect(ctx.destination);
      const buf = this.buffers.get("hold-loop");
      let src: AudioScheduledSourceNode;
      if (buf) {
        const b = ctx.createBufferSource();
        b.buffer = buf;
        gain.gain.setValueAtTime(1, now);
        b.connect(gain);
        src = b;
      } else {
        const dur = Math.max(0.2, durationMs / 1000);
        const o = ctx.createOscillator();
        o.type = "sine";
        o.frequency.setValueAtTime(180, now);
        o.frequency.exponentialRampToValueAtTime(420, now + dur);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.045, now + 0.04);
        o.connect(gain);
        src = o;
      }
      src.start(now);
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
    try {
      navigator.vibrate?.(pattern);
    } catch {
      /* unsupported */
    }
  }

  lockTick(): void {
    this.tone("tick");
    this.vibrate(12);
  }

  wallThud(): void {
    this.tone("thud");
    this.vibrate([8, 30, 8]);
  }

  shake(): void {
    this.shakeTarget.classList.remove("shake");
    void this.shakeTarget.offsetWidth;
    this.shakeTarget.classList.add("shake");
    window.setTimeout(() => this.shakeTarget.classList.remove("shake"), 300);
  }

  stamp(text: string, color: string, sub?: string): void {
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

  /** Vertical-strip shredder: clones the card into N clipped strips that fall and twist. */
  shred(source: HTMLElement, strips = 12): void {
    const r = source.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return;
    const wrap = document.createElement("div");
    wrap.className = "shred";
    wrap.setAttribute("aria-hidden", "true");
    wrap.style.left = `${r.left}px`;
    wrap.style.top = `${r.top}px`;
    wrap.style.width = `${r.width}px`;
    wrap.style.height = `${r.height}px`;
    for (let i = 0; i < strips; i++) {
      const clone = source.cloneNode(true) as HTMLElement;
      clone.removeAttribute("data-testid");
      clone.querySelectorAll("[data-testid]").forEach((n) => n.removeAttribute("data-testid"));
      clone.querySelectorAll("[role]").forEach((n) => n.removeAttribute("role"));
      clone.removeAttribute("role");
      clone.classList.add("shred-strip");
      clone.style.transform = "none";
      clone.style.width = `${r.width}px`;
      clone.style.height = `${r.height}px`;
      const l = (i / strips) * 100;
      const rr = 100 - ((i + 1) / strips) * 100;
      clone.style.clipPath = `inset(0 ${rr}% 0 ${l}%)`;
      clone.style.setProperty("--fall", `${260 + Math.random() * 260}px`);
      clone.style.setProperty("--drift", `${(i - strips / 2) * 6 + (Math.random() - 0.5) * 20}px`);
      clone.style.setProperty("--twist", `${(Math.random() - 0.5) * 34}deg`);
      clone.style.animationDelay = `${Math.abs(i - strips / 2) * 12}ms`;
      wrap.appendChild(clone);
    }
    this.layer.appendChild(wrap);
    window.setTimeout(() => wrap.remove(), 900);
  }

  /** Full decision FX bundle. Every edge is a real answer: left shreds, the others slam. */
  decision(dir: Direction, stampText: string, opts: { combo: number; source?: HTMLElement | null; sub?: string }): void {
    const color = DIR_COLOR[dir];
    this.stamp(stampText, color, opts.sub);
    this.shake();
    if (dir === "left") {
      if (opts.source) this.shred(opts.source);
      this.tone("reject");
      this.vibrate([30, 40, 30]);
    } else {
      this.tone("slam");
      this.vibrate(dir === "up" ? [20, 30, 60] : 28);
      this.particles(color, dir === "up" ? 30 : 20);
    }
    this.tone("combo", opts.combo);
  }
}
