import { designs } from "./surfaces";

const PLAYFUL_LOGOS = new Set(["eight", "terminal", "onair"]);

export function resolveLogo(design: string, logo?: string): string {
  if (logo && logo !== "symbol") return logo;
  return PLAYFUL_LOGOS.has(design) ? design : "standard";
}

/** Only these identifiers may reach computed CSS or persisted appearance data. */
export const faces = {
  dot: ["DotGothic16", '"SD dot", "SD Text", sans-serif', 400],
  pixel: ["SD Pixel", '"SD pixel", "SD dot", "SD Text", monospace', 400],
  terminal: ["JetBrains Mono", '"SD terminal", "SD mono", monospace', 500],
  system: ["System", "system-ui, sans-serif", 500],
  higure: ["Higure Gothic", '"SD Text", sans-serif', 400],
  zen: ["Zen Kaku Gothic New", '"SD zen", "SD Text", sans-serif', 500],
  bold: ["Zen Kaku Black", '"SD bold", "SD Text", sans-serif', 900],
  round: ["Murecho", '"SD round", "SD Text", sans-serif', 550],
  neosans: ["Neo Sans JP", '"SD Neo Sans", "SD Text", sans-serif', 400],
  strong: ["Neo Sans Bold", '"SD Neo Sans Bold", "SD Text", sans-serif', 600],
  mono: ["M PLUS 1 Code", '"SD mono", "SD Text", monospace', 510],
  plus: ["M PLUS 2 Bold", '"SD plus", "SD Text", sans-serif', 720],
  mincho: ["GenRyuMin2", '"SD Mincho", serif', 500],
  book: ["Zen Old Mincho", '"SD book", "SD Mincho", serif', 500],
  shippori: ["Shippori Mincho B1", '"SD shippori", "SD Mincho", serif', 500],
} as const;

export const settings = {
  heading: Object.fromEntries(Object.entries(faces).map(([key, [name]]) => [key, name])),
  copy: Object.fromEntries(Object.entries(faces).map(([key, [name]]) => [key, name])),
  logo: { symbol: ["シンボルのみ", "Symbol only"], ...Object.fromEntries(designs.map(({ id, name }) => [id, name])) },
  size: { xsmall: ["極小", "Extra small"], small: ["小さめ", "Small"], normal: ["標準", "Normal"], large: ["大きめ", "Large"], xlarge: ["特大", "Extra large"] },
  gap: { compact: ["コンパクト", "Compact"], relaxed: ["ゆったり", "Spacious"] },
  tempo: { slow: ["ゆったり", "Leisurely"], quick: ["軽快", "Brisk"] },
  motion: { fade: ["フェード", "Fade"], depth: ["奥行き", "Depth"], quiet: ["控えめ", "Subtle"], off: ["動きなし", "Off"] },
};

export type TypeOption = keyof typeof settings;
export type TypeOptions = Partial<Record<TypeOption, string>>;
export const fields = Object.keys(settings) as TypeOption[];

export function parseTypeOptions(data: Record<string, unknown>): TypeOptions {
  const clean: TypeOptions = {};
  for (const field of fields) {
    const value = data[field];
    if (typeof value === "string" && Object.hasOwn(settings[field], value)) clean[field] = value;
  }
  return clean;
}

export function applyTypeOptions(input: TypeOptions): void {
  const body = document.body;
  body.style.setProperty("--tempo",input.tempo === "slow" ? "1.4" : input.tempo === "quick" ? ".72" : "1");
  for (const name of ["heading", "copy"] as const) {
    const entry = faces[input[name] as keyof typeof faces];
    for (const [suffix, index] of [["", 1], ["-weight", 2]] as const) {
      const key = "--own-" + name + suffix;
      if (entry) body.style.setProperty(key, String(entry[index]));
      else body.style.removeProperty(key);
    }
  }
  for (const field of fields) {
    const attr = "data-user-" + field;
    if (input[field]) body.setAttribute(attr, input[field]);
    else body.removeAttribute(attr);
  }
  const logo = resolveLogo(document.documentElement.dataset.design ?? "standard", input.logo);
  const header = document.getElementById("headerWordmark");
  if (header) header.dataset.logo = logo;
  document.getElementById("showDesign")!.dataset.logo = logo;
  const sample = document.getElementById("logoPreview");
  if (sample) sample.dataset.logo = logo;
}
