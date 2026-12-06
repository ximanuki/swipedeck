import { describe, expect, test } from "bun:test";
import { CARD_LINKS_MAX, extractCardUrls, parseLinkSegments, sanitizeHttpUrl, trimUrlTail } from "../../src/shared/links";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import type { Card } from "../../src/shared/types";

const links = (s: string) => parseLinkSegments(s).filter((x) => x.kind === "link").map((x) => (x.kind === "link" ? x.href : ""));

describe("sanitizeHttpUrl", () => {
  test("allows only http: and https:", () => {
    expect(sanitizeHttpUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
    expect(sanitizeHttpUrl("http://example.com")).toBe("http://example.com/");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "ftp://example.com", "//example.com", "example.com", "vbscript:x", "JaVaScRiPt:alert(1)"]) {
      expect(sanitizeHttpUrl(bad), bad).toBeNull();
    }
  });
  test("refuses credentials, whitespace, control characters, non-strings and huge URLs", () => {
    expect(sanitizeHttpUrl("https://trusted.example@evil.example/")).toBeNull();
    expect(sanitizeHttpUrl("https://u:p@example.com/")).toBeNull();
    expect(sanitizeHttpUrl("https://exa mple.com/")).toBeNull();
    expect(sanitizeHttpUrl("https://example.com/\u0000x")).toBeNull();
    expect(sanitizeHttpUrl(42)).toBeNull();
    expect(sanitizeHttpUrl(undefined)).toBeNull();
    expect(sanitizeHttpUrl(`https://example.com/${"a".repeat(3000)}`)).toBeNull();
  });
  test("trims Japanese delimiters and sentence punctuation from the tail", () => {
    expect(sanitizeHttpUrl("https://example.com/a。")).toBe("https://example.com/a");
    expect(sanitizeHttpUrl("https://example.com/a」、")).toBe("https://example.com/a");
    expect(trimUrlTail("https://example.com/a).")).toBe("https://example.com/a");
    expect(trimUrlTail("https://en.wikipedia.org/wiki/Foo_(bar)")).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
    expect(trimUrlTail("https://en.wikipedia.org/wiki/Foo_(bar))")).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
  });
});

describe("parseLinkSegments", () => {
  test("bare URLs inside Japanese text stop at the Japanese characters", () => {
    const segs = parseLinkSegments("詳細はhttps://example.com/pr/12を見てください。");
    expect(segs).toEqual([
      { kind: "text", text: "詳細は" },
      { kind: "link", text: "https://example.com/pr/12", href: "https://example.com/pr/12" },
      { kind: "text", text: "を見てください。" },
    ]);
  });
  test("trailing ASCII punctuation and unmatched parens stay in the text", () => {
    const segs = parseLinkSegments("(see https://example.com/x), then https://example.com/y.");
    expect(links("(see https://example.com/x), then https://example.com/y.")).toEqual(["https://example.com/x", "https://example.com/y"]);
    expect(segs.map((s) => s.text).join("")).toBe("(see https://example.com/x), then https://example.com/y.");
  });
  test("balanced parentheses stay in the URL", () => {
    expect(links("参考: https://en.wikipedia.org/wiki/Foo_(bar) です")).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
  });
  test("Markdown links keep their label; nested parens inside the URL work", () => {
    const segs = parseLinkSegments("[PR #12](https://example.com/pr/12) と [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) を確認");
    expect(segs).toEqual([
      { kind: "link", text: "PR #12", href: "https://example.com/pr/12" },
      { kind: "text", text: " と " },
      { kind: "link", text: "Foo", href: "https://en.wikipedia.org/wiki/Foo_(bar)" },
      { kind: "text", text: " を確認" },
    ]);
  });
  test("unsafe schemes are never links, in Markdown or bare", () => {
    const raw = "[click](javascript:alert(1)) data:text/html,<b>x</b> file:///etc/passwd";
    const segs = parseLinkSegments(raw);
    expect(segs.every((s) => s.kind === "text")).toBe(true);
    expect(segs.map((s) => s.text).join("")).toBe(raw);
  });
  test("plain text round-trips unchanged and empty input gives no segments", () => {
    expect(parseLinkSegments("リンクなしの文")).toEqual([{ kind: "text", text: "リンクなしの文" }]);
    expect(parseLinkSegments("")).toEqual([]);
  });
});

describe("extractCardUrls", () => {
  const base = (): Card => {
    const c = structuredClone(buildSandboxDeck()[0]!);
    c.links = [];
    c.layers = { ...c.layers, decide: "決めること", stopped: undefined, reassurance: undefined, terms: [], original: "" };
    c.body = "";
    c.gist = "";
    c.questions = [];
    c.question = "";
    return c;
  };
  test("merges active-ask text URLs with card.links, deduplicated, ask text first", () => {
    const c = base();
    c.layers.decide = "[デザイン案](https://example.com/design) を見て決めてください";
    c.layers.original = "原文: https://example.com/design と https://example.com/spec。";
    c.links = [
      { kind: "url", title: "spec", url: "https://example.com/spec" },
      { kind: "pr", title: "PR", url: "https://example.com/pr/1" },
      { kind: "file", title: "local only" },
      { kind: "bad", title: "js", url: "javascript:alert(1)" },
    ];
    expect(extractCardUrls(c)).toEqual([
      { href: "https://example.com/design", label: "デザイン案" },
      { href: "https://example.com/spec", label: "example.com/spec" },
      { href: "https://example.com/pr/1", label: "PR" },
    ]);
  });
  test("reads option details and every question prompt; caps the strip", () => {
    const c = base();
    c.questions = [
      { index: 0, prompt: "Q1 https://example.com/q1", choices: { right: { label: "A", detail: "https://example.com/a", kind: "custom" } as never, left: null, up: null, down: null }, more: [] },
      { index: 1, prompt: "Q2 https://example.com/q2", choices: { right: null, left: null, up: null, down: null }, more: [] },
    ];
    expect(extractCardUrls(c).map((u) => u.href)).toEqual(["https://example.com/q1", "https://example.com/a", "https://example.com/q2"]);
    c.links = Array.from({ length: 30 }, (_, i) => ({ kind: "url", title: `L${i}`, url: `https://example.com/${i}` }));
    expect(extractCardUrls(c)).toHaveLength(CARD_LINKS_MAX);
  });
  test("URLs that appear ONLY in option 4 (choices.down) become pills, incl. sequence steps and question-less cards", () => {
    const deck = buildSandboxDeck();
    const opt4 = (url: string) => ({ kind: "reply" as const, label: "4 つ目", detail: `手順: ${url}`, replyIndex: 3 });
    const one = structuredClone(deck.find((c) => c.id === "sandbox:release-93-v2")!);
    one.choices.down = opt4("https://example.com/only-in-down");
    one.questions[0]!.choices.down = one.choices.down;
    expect(extractCardUrls(one).map((l) => l.href)).toContain("https://example.com/only-in-down");
    const seq = structuredClone(deck.find((c) => c.questions.length > 2)!);
    seq.questions[2]!.choices.down = opt4("https://example.com/seq-q3-down");
    expect(extractCardUrls(seq).map((l) => l.href)).toContain("https://example.com/seq-q3-down");
    const bare = base();
    bare.choices = { right: null, left: null, up: null, down: opt4("https://example.com/fixed-down") };
    expect(bare.questions.length).toBe(0);
    expect(extractCardUrls(bare).map((l) => l.href)).toEqual(["https://example.com/fixed-down"]);
  });
  test("a card without URLs has none", () => {
    expect(extractCardUrls(base())).toEqual([]);
  });
});

describe("userinfo URLs are never links", () => {
  const traps = ["https://user:pass@example.com/path", "https://trusted.example@evil.example/steal"];
  test("sanitizeHttpUrl rejects them", () => {
    for (const t of traps) expect(sanitizeHttpUrl(t), t).toBeNull();
  });
  test("parseLinkSegments keeps them as plain text, bare or as Markdown links", () => {
    for (const t of traps) {
      for (const text of [`見て ${t} です`, `[ここ](${t}) を見て`]) {
        const segs = parseLinkSegments(text);
        expect(segs.every((x) => x.kind === "text"), text).toBe(true);
        expect(segs.map((x) => x.text).join("")).toContain(t);
      }
    }
  });
});
