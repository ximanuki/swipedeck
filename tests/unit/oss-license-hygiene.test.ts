// Regression guards for OSS licensing, SIL OFL 1.1 Reserved Font Name (RFN) compliance,
// and removal of customer/internal identifiers from tracked source & test files.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

describe("SIL OFL 1.1 & third-party licensing hygiene", () => {
  test("public/brand font filenames never expose Reserved Font Names (plex)", () => {
    const brandDir = join(ROOT, "public", "brand");
    const woff2 = readdirSync(brandDir).filter((f) => f.endsWith(".woff2")).sort();
    expect(woff2.length).toBe(31);
    for (const file of woff2) {
      expect(file.toLowerCase(), file).not.toContain("plex");
      expect(file.toLowerCase(), file).not.toContain("press-start");
    }
    expect(woff2).toContain("neo-sans-jp.woff2");
    expect(woff2).toContain("neo-sans-jp-strong.woff2");
    expect(woff2).toContain("pixel.woff2");
    expect(woff2).toContain("genryu.woff2");
  });

  test("type-options.ts and 00-families.css never expose forbidden Reserved Font Names", () => {
    const typeOptions = readFileSync(join(ROOT, "src/client/type-options.ts"), "utf8");
    const familiesCss = readFileSync(join(ROOT, "src/client/styles/00-families.css"), "utf8");
    for (const [label, src] of [
      ["src/client/type-options.ts", typeOptions],
      ["src/client/styles/00-families.css", familiesCss],
    ] as const) {
      expect(src, `${label}: Press Start 2P`).not.toMatch(/Press Start 2P/i);
      expect(src, `${label}: IBM Plex`).not.toMatch(/IBM\s*Plex/i);
      expect(src, `${label}: SD plex`).not.toMatch(/SD\s*plex/i);
      expect(src, `${label}: plex.woff2`).not.toMatch(/plex(?:-strong)?\.woff2/i);
    }
  });

  test("public/brand/LICENSES.txt catalogs all 31 .woff2 files and includes SIL OFL 1.1 once", () => {
    const brandDir = join(ROOT, "public", "brand");
    const woff2 = readdirSync(brandDir).filter((f) => f.endsWith(".woff2")).sort();
    const licenses = readFileSync(join(brandDir, "LICENSES.txt"), "utf8");
    for (const file of woff2) {
      expect(licenses, `LICENSES.txt lists ${file}`).toContain(file);
    }
    const oflHeaders = licenses.match(/SIL OPEN FONT LICENSE Version 1\.1 - 26 February 2007/g) ?? [];
    expect(oflHeaders).toHaveLength(1);
    expect(licenses).toContain("Adobe");
    expect(licenses).toContain("GenRyuMin2");
    expect(licenses).toContain("jp-editorial-engine");
    expect(licenses).toContain('Reserved Font Name "Plex"');
    expect(licenses).toContain('Reserved Font Name "Press Start 2P"');
  });

  test("LICENSE and THIRD_PARTY_NOTICES.md document OFL, trademark, and audio carve-outs", () => {
    const rootLicense = readFileSync(join(ROOT, "LICENSE"), "utf8");
    const noticesPath = join(ROOT, "THIRD_PARTY_NOTICES.md");
    expect(existsSync(noticesPath)).toBe(true);
    const notices = readFileSync(noticesPath, "utf8");

    expect(rootLicense).toContain("MIT License");
    expect(rootLicense).toContain("SIL Open Font");
    expect(rootLicense).toContain("THIRD_PARTY_NOTICES.md");

    expect(notices).toContain("SIL Open Font License, Version 1.1");
    expect(notices).toContain("src/server/agent-icons.ts");
    expect(notices).toContain("public/sfx/");
    expect(notices).toContain("public/foley/");
    expect(notices).toContain("public/voice/");
  });
});

describe("Customer & internal identifier hygiene", () => {
  const CHECKED_FILES = [
    "src/mcp/protocol.ts",
    "src/server/agent-icons.ts",
    "tests/unit/lexicon.test.ts",
    "tests/unit/bot-avatars.test.ts",
    "README.md",
    "README.ja.md",
    "docs/INTEGRATIONS.md",
    "docs/REFERENCE.md",
  ];

  test("tracked key files contain zero customer/internal identifiers (including NFKC normalized)", () => {
    const joinParts = (...parts: string[]) => parts.join("");
    const forbidden = [
      joinParts("au", "nn"),
      joinParts("aza", "ra"),
      joinParts("ジェ", "イド"),
      joinParts("swipedeck", "-private"),
      joinParts("orca", "-wiki"),
      joinParts("/users/", "niz", "om"),
      joinParts("tail", "74bc2a"),
      joinParts("macbook", "-pro-2"),
      joinParts("creative", "-fixer"),
    ];
    for (const rel of CHECKED_FILES) {
      const normalized = readFileSync(join(ROOT, rel), "utf8").normalize("NFKC").toLowerCase();
      for (const needle of forbidden) {
        expect(normalized, `${rel} must not contain redacted identifier`).not.toContain(needle);
      }
    }
  });

  test("src/client TypeScript files contain zero innerHTML assignments", () => {
    const walkTs = (dir: string, acc: string[] = []): string[] => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walkTs(full, acc);
        else if (entry.name.endsWith(".ts")) acc.push(full);
      }
      return acc;
    };
    const files = walkTs(join(ROOT, "src/client"));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toMatch(/\.innerHTML\s*=/);
    }
  });
});
