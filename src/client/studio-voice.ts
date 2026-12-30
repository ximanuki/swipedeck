import { ASSET_VERSION } from "./build-meta";
import { recordings, type Line } from "./voice-lines";

export { recordings, type Line };
export const voiceRoles = ["off", "mc", "host", "se"] as const;
export type VoiceRole = (typeof voiceRoles)[number];

export function defaultVoice(design?: string): VoiceRole {
  return design === "onair" || design === "carbon" ? "mc" : "off";
}

type Take = (typeof recordings)[Line][number];

export function takesFor(role: VoiceRole, line: Line): readonly Take[] {
  const all: readonly Take[] = recordings[line];
  if (role === "off") return [];
  if (role === "mc") return all;
  return all.filter(take => take.effect === (role === "se"));
}
export interface VoiceOptions {
  /** Auditions are in catalogue order and never consume the next live take. */
  preview?: number;
  previewRole?: VoiceRole;
  /** For a slow request, discard an unloaded progress call that has already settled. */
  progressId?: string;
  decision?: { id: string; approval: boolean };
}

/** A separate shuffle bag per action, including a guard across the refill. */
export class TakeRotation {
  private remaining = new Map<Line, Take[]>();
  private previous = new Map<Line, Take>();
  constructor(private readonly role: Exclude<VoiceRole, "off">, private readonly random: () => number = Math.random) {}

  private shuffle(bag: Take[]): Take[] {
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [bag[i], bag[j]] = [bag[j]!, bag[i]!];
    }
    return bag;
  }

  peek(line: Line): Take {
    let bag = this.remaining.get(line);
    if (!bag?.length) {
      const all = takesFor(this.role, line);
      if (this.role === "mc") {
        // A jingle breaks up every 1–2 spoken takes. Independent shuffles preserve
        // the performer's range and avoid a run of long lines on a small screen.
        const voices = this.shuffle(all.filter(t => !t.effect));
        const props = this.shuffle(all.filter(t => t.effect));
        const count = props.length;
        const offset = Math.floor(this.random() * count);
        bag = [];
        for (let i = 0; i < count; i++) {
          const begin = Math.floor((i * all.length + offset) / count);
          const end = Math.floor(((i + 1) * all.length + offset) / count);
          bag.push(...voices.splice(0, end - begin - 1), props[i]!);
        }
      } else {
        bag = this.shuffle([...all]);
      }
      if (bag.length > 1 && bag[0] === this.previous.get(line)) {
        const j = 1 + Math.floor(this.random() * (bag.length - 1));
        [bag[0], bag[j]] = [bag[j]!, bag[0]!];
      }
      this.remaining.set(line, bag);
    }
    return bag[0]!;
  }

  draw(line: Line): Take {
    const take = this.peek(line);
    this.remaining.get(line)!.shift();
    this.previous.set(line, take);
    return take;
  }
}

type Receipt = { id: string; line: "approved" | "sent"; announced?: boolean; timer?: ReturnType<typeof setTimeout> };

/** Only the latest decision can speak on delivery. The undo window is never "sending". */
export class DeliveryVoice {
  private current?: Receipt;
  constructor(private readonly delayMs = 1800) {}

  inProgress(id: string): boolean {
    return this.current?.id === id && this.current.announced === true;
  }

  arm(id: string, line: Receipt["line"]): void {
    this.clear();
    this.current = { id, line };
  }

  start(id: string | undefined, progress: () => void): void {
    const receipt = this.current;
    if (!receipt || receipt.id !== id || receipt.line === "approved" || receipt.timer !== undefined) return;
    receipt.timer = setTimeout(() => {
      if (receipt !== this.current) return;
      // A slow transfer gets a progress line in place of a second announcement.
      receipt.announced = true;
      progress();
    }, this.delayMs);
  }

  finish(id: string | undefined, state: "sent" | "failed" | "verifying"): Receipt["line"] | undefined {
    const receipt = this.current;
    if (!receipt || receipt.id !== id) return;
    clearTimeout(receipt.timer);
    if (state !== "verifying" || receipt.announced) this.current = undefined;
    return state === "sent" && !receipt.announced ? receipt.line : undefined;
  }

  clear(): void {
    clearTimeout(this.current?.timer);
    this.current = undefined;
  }
}

/** One interruptible track over the original, independently mixed UI sounds. */
export class StudioVoice {
  private role: VoiceRole = "off";
  private readonly decoded = new Map<string, Promise<AudioBuffer | null>>();
  private rotation = new TakeRotation("mc");
  readonly delivery = new DeliveryVoice();
  private active?: { player: AudioBufferSourceNode; gain: GainNode };
  private generation = 0;
  private lastCard = -Infinity;
  private lastVoice = -Infinity;

  setRole(role: VoiceRole): void {
    if (this.role === role) return;
    this.cancel();
    this.role = role;
    if (role !== "off") this.rotation = new TakeRotation(role);
  }

  get enabled(): boolean { return this.role !== "off"; }

  private sample(ctx: BaseAudioContext, file: string): Promise<AudioBuffer | null> {
    const cached = this.decoded.get(file);
    if (cached) return cached;
    const p = fetch("/voice/" + file + ".wav?v=" + ASSET_VERSION)
      .then(async r => {
        if (!r.ok) throw new Error("Voice clip unavailable");
        return ctx.decodeAudioData(await r.arrayBuffer());
      })
      .catch(() => { this.decoded.delete(file); return null; });
    this.decoded.set(file, p);
    return p;
  }

  prime(ctx: BaseAudioContext): void {
    if (!this.enabled || typeof fetch !== "function") return;
    // Warm only the next takes, not the whole catalogue.
    for (const line of ["card", "undo", "swipe"] as const) void this.sample(ctx, this.rotation.peek(line).file);
  }

  private stop(): void {
    this.generation++;
    if (!this.active) return;
    const {player, gain} = this.active;
    this.active = undefined;
    const now = gain.context.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + .014);
      player.stop(now + .016);
    } catch { /* The tab may already have been suspended. */ }
  }

  cancel(): void {
    this.delivery.clear();
    this.lastCard = this.lastVoice = -Infinity;
    this.stop();
  }

  async say(ctx: AudioContext, requested: Line, level: number, options: VoiceOptions = {}): Promise<void> {
    const role = options.preview === undefined ? this.role : options.previewRole ?? this.role;
    if (role === "off" || typeof fetch !== "function" || level <= 0) return;
    const { preview, decision, progressId } = options;
    const now = performance.now();
    const card = requested === "card" && preview === undefined;
    const quick = card && now - this.lastCard < 3600;
    this.lastCard = card ? now : -Infinity;
    if (progressId === undefined) this.delivery.clear();
    // Even faster than the shortest read: leave room for the rising impact tones.
    if (quick && now - this.lastVoice < 420) {
      if (decision?.approval) this.delivery.arm(decision.id, "approved");
      return;
    }
    this.stop();
    // An approval gets a short hit up front and its actual verdict after a receipt.
    const line = quick || decision?.approval ? "swipe" : requested;
    const take = preview === undefined ? this.rotation.draw(line) : takesFor(role, line)[preview];
    if (!take) return;
    if (decision?.approval) this.delivery.arm(decision.id, "approved");
    else if (decision && !quick && (take.file === "mc-shupa" || take.file === "mc-shushu" || take.file === "se-launch")) {
      // Only a few non-verbal cues get a separate status when the action leaves the queue.
      this.delivery.arm(decision.id, "sent");
    }
    const generation = this.generation;
    this.lastVoice = now;
    const buffer = await this.sample(ctx, take.file);
    if (!buffer || generation !== this.generation || document.hidden || ctx.state === "closed") return;
    if (progressId !== undefined && !this.delivery.inProgress(progressId)) return;
    if (preview === undefined && performance.now() - now > 850) return;
    try {
      const gain = ctx.createGain();
      const player = ctx.createBufferSource();
      gain.gain.value = level * .77;
      player.buffer = buffer;
      player.connect(gain);
      gain.connect(ctx.destination);
      this.active = { player, gain };
      player.onended = () => {
        player.disconnect();
        gain.disconnect();
        if (this.active?.player === player) this.active = undefined;
      };
      player.start(ctx.currentTime + (line === "swipe" ? .012 : progressId ? 0 : .062));
      if (preview === undefined) void this.sample(ctx, this.rotation.peek(line).file);
    } catch { /* Playback should not affect delivery. */ }
  }
}
