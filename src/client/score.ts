import type { Timbre } from "./sound-bank";
import { comboFrequency } from "./state";

export interface Chime {
  hz: number;
  delay: number;
  seconds: number;
  level: number;
  shape: "sine" | "triangle";
  partials?: readonly number[];
  attack?: number;
}

// Spectral colour and attack of the short answering voice. The first
// component is the fundamental; its pitch is driven by the card count.
const instruments: Record<Exclude<Timbre, "original">, { partials:readonly number[]; attack:number }> = {
  nocturne: { partials:[1,.29,.065,.032,.018,.009], attack:.012 },
  pearl:  { partials:[1,.07,.015,.13,.02,.052], attack:.0033 },
  touch:  { partials:[1,.21,.045], attack:.0055 },
  relay:  { partials:[1,.055,.30,.072,.15], attack:.0016 },
  keys:   { partials:[1,.24,.11,.05], attack:.0019 },
  snap:   { partials:[1,.06,.13,.05,.076,.012,.1], attack:.0011 },
  velvet: { partials:[1,.067,.02], attack:.013 },
  chord:  { partials:[1,.31,.055,.17,.01,.03], attack:.0068 },
  phase:  { partials:[1,.12,.32,.01,.06,.013,.07], attack:.0087 },
  pixel:  { partials:[1,.67,.31,0,.165,.14,.08], attack:.0014 },
};

// Fundamental, upper interval, onset, spacing, release and peak.
// Onset follows the material's attack. The existing climb stays the same.
const accents = {
  original: [880, 4, .120, .060, .18, .035],
  nocturne: [329.627557, 7, .149, .071, .215, .023],
  pearl:    [825, 4, .132, .063, .19, .035],
  touch:    [932, 5, .107, .046, .10, .025],
  relay:    [659, 7, .149, .049, .145,.033],
  keys:     [739.99, 4, .120, .044, .14, .032],
  snap:     [987.77, 3, .100, .048, .115, .031],
  velvet:   [622.25, 5, .141, .074, .185, .034],
  chord:    [698.46, 4, .156, .068, .211, .033],
  phase:    [783.99, 7, .122, .082, .201, .032],
  pixel:    [659.25, 7, .126, .059, .128, .032],
} as const satisfies Record<Timbre, readonly number[]>;

export const PREVIEW_CARDS = 6;
export const PREVIEW_SPACING = .615;

export function chimes(voice: Timbre | "off", count: number): Chime[] {
  if (voice === "off" || count < 2 || !Number.isFinite(count)) return [];
  const [base, interval, onset, gap, duration, peak] = accents[voice];
  // Match the existing climb, including its two-octave ceiling. Brightness
  // changes through harmony and attack spacing, never a staircase of volume.
  const hz = comboFrequency(count, base);
  const legacy = voice === "original";
  const shape = voice === "pixel" ? "triangle" : "sine";
  const resolve = count % 4 === 0;
  const notes: Chime[] = [
    { hz, delay: onset, seconds: legacy ? .14 : duration * .76, level: peak, shape },
    { hz: hz * 2 ** (interval/12), delay: legacy ? .18 : onset + gap,
      seconds: duration, level: legacy ? .03 : peak * .84, shape },
  ];
  // A quiet, lower response rounds out each fourth gesture. The original
  // voice stays exactly as it shipped, with two notes and no additional layer.
  if (!legacy && resolve) notes.push({
    hz: hz * (count % 8 === 0 ? .75 : .5),
    delay: onset + gap * 1.7, seconds: duration * 1.05, level: .0135, shape: "sine",
  });
  if (voice === "nocturne") {
    // A low answering string and one higher harmonic, with a gentler
    // attack and less top end as a chain climbs. Never raise the volume.
    const shade = Math.min(1, Math.max(0, (count - 2) / 16));
    const upper = notes[1]!;
    upper.hz = hz * 2 ** ((resolve ? 12 : count % 2 ? 5 : interval) / 12);
    upper.delay = onset + (resolve ? .094 : count % 2 ? .055 : gap);
    upper.level = peak * (resolve ? .56 : .68);
    if (resolve) notes[2]!.level = .009;
    return notes.map((note, i) => ({
      ...note,
      attack: instruments.nocturne.attack + (i ? .006 : 0),
      partials: i ? [1, .087, .024, .019] : instruments.nocturne.partials,
      level: note.level * (1 - shade * (i ? .48 : .26)),
    }));
  }
  return voice === "original" ? notes : notes.map(note => ({ ...note, ...instruments[voice] }));
}
