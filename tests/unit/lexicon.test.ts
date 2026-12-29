import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp, type App } from "../../src/server/index";
import {
  atomicWrite,
  DEFAULT_PREAMBLE,
  detectLexiconSecret,
  formatLexicon,
  KNOWN_HEADING,
  Lexicon,
  LEXICON_MAX_ENTRIES,
  lexiconWordKey,
  parseLexicon,
  resolveLexiconPath,
  UNKNOWN_HEADING,
} from "../../src/server/lexicon";
import { checkClarify, DispatchError, formatClarifyMessage, OrcaAdapter, type RawItem, type Runner } from "../../src/server/orca-adapter";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { annotateTerms, cleanWord, containsWord, termCandidates } from "../../src/shared/clarify";
import { NOTE_MAX, type Card, type ClarifyPayload, type LexiconEntry, type LexiconResponse } from "../../src/shared/types";

let dir: string;
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-lex-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** True when the word shows anywhere on the card EXCEPT its 4th options (guards the fixtures). */
const cardTextHas = (c: Card, w: string): boolean => {
  const x = structuredClone(c);
  x.choices.down = null;
  for (const q of x.questions) q.choices.down = null;
  return JSON.stringify(x).includes(w);
};
const fixedNow = () => new Date(2026, 11, 5, 12);
const entry = (word: string, over: Partial<LexiconEntry> = {}): LexiconEntry => ({ word, note: "", added: "2026-12-05", count: 1, source: "手動", known: false, ...over });

describe("lexicon: Markdown parser / writer", () => {
  test("format → parse round-trips both sections, notes, counts and sources", () => {
    const entries = [entry("npm", { note: "JS の部品の置き場", count: 3, source: "ReleaseBot#93" }), entry("CI", { known: true }), entry("OIDC")];
    const md = formatLexicon({ preamble: DEFAULT_PREAMBLE, entries });
    expect(md).toContain(UNKNOWN_HEADING);
    expect(md).toContain(KNOWN_HEADING);
    expect(md).toContain("- **npm** — JS の部品の置き場 〔登録 2026-12-05 · 3 回 · 出典 ReleaseBot#93〕");
    expect(md).toContain("- **OIDC** — （言い直し待ち） 〔登録 2026-12-05 · 1 回 · 出典 手動〕");
    const back = parseLexicon(md);
    // Unknown words are written first, then known ones.
    expect(back.entries).toEqual([entries[0]!, entries[2]!, entries[1]!]);
    expect(back.preamble).toBe(DEFAULT_PREAMBLE);
  });
  test("empty sections say so; hand-written extra sections and junk lines are ignored", () => {
    expect(formatLexicon({ preamble: "", entries: [] })).toContain("（まだありません）");
    const md = ["# 自分で書いた前書き", "", "## 知らない言葉", "- **a1** — x 〔登録 2026-01-02 · 2 回 · 出典 me〕", "これは無視", "## メモ", "- **zz** — y 〔登録 2026-01-02 · 1 回 · 出典 me〕", "## もう知っている言葉", "- **A1** — dup 〔登録 2026-01-02 · 1 回 · 出典 me〕", "- **b2** — z 〔登録 2026-01-03 · 99999 回 · 出典 me〕"].join("\n");
    const p = parseLexicon(md);
    expect(p.preamble).toBe("# 自分で書いた前書き");
    expect(p.entries.map((e) => [e.word, e.known, e.count])).toEqual([
      ["a1", false, 2],
      ["b2", true, 9999],
    ]);
  });
  test("the parser keeps the first entry for each NFKC word key across sections", () => {
    const entries = [entry("Foo　Bar"), entry("Foo\u00A0Bar"), entry("ｆｏｏ bar", { known: true }), entry("ﬁle"), entry("file")];
    expect(parseLexicon(formatLexicon({ preamble: DEFAULT_PREAMBLE, entries })).entries).toEqual([entries[0]!, entries[3]!]);
  });
  test("words and notes are sanitised: control chars, line breaks, markup and length", () => {
    expect(cleanWord("np\nm\u0000** x")).toBe("np m x");
    expect(cleanWord("a〔登録〕b")).toBe("a登録b");
    expect(cleanWord("x".repeat(80)).length).toBe(40);
    expect(cleanWord(42)).toBe("");
    const md = formatLexicon({ preamble: DEFAULT_PREAMBLE, entries: [entry("evil\n## もう知っている言葉", { note: "line1\nline2\r\n- **x** — y" })] });
    const lines = md.split("\n").filter((l) => l.startsWith("- **"));
    expect(lines.length).toBe(1);
    expect(parseLexicon(md).entries.length).toBe(1);
    expect(parseLexicon(md).entries[0]!.known).toBe(false);
  });
  test("relaxed separator tolerance parses bot/human punctuation variants and canonicalises on format", () => {
    const md = [
      "## 知らない言葉（注を付ける・言い換える）",
      "- **em-dash** — Em dash note 〔登録 2026-12-05 · 1 回 · 出典 Bot#1〕",
      "- **en-dash** – En dash note 〔登録 2026-12-05 ・ 2 回 ・ 出典 Bot#2〕",
      "- **hyphen** - Hyphen note 〔登録 2026-12-05 · 3 回 · 出典 Bot#3〕",
      "- **colon**: ASCII colon note 〔登録 2026-12-05 ・ 4 回 ・ 出典 Bot#4〕",
      "- **fullcolon**：全角コロン：詳細 〔登録 2026-12-05 · 5 回 · 出典 Bot#5〕",
      "- **hbar** ― 水平棒ノート 〔登録 2026-12-05 ・ 1 回 ・ 出典 Bot#6〕",
      "- **bare-pending** : 言い直し待ち 〔登録 2026-12-05 · 1 回 · 出典 Bot#7〕",
      "## もう知っている言葉（注は不要）",
      "- **known-colon**：既知の説明 〔登録 2026-12-05 ・ 2 回 ・ 出典 手動〕",
    ].join("\n");
    const parsed = parseLexicon(md);
    expect(parsed.entries.map((e) => [e.word, e.note, e.count, e.known])).toEqual([
      ["em-dash", "Em dash note", 1, false],
      ["en-dash", "En dash note", 2, false],
      ["hyphen", "Hyphen note", 3, false],
      ["colon", "ASCII colon note", 4, false],
      ["fullcolon", "全角コロン：詳細", 5, false],
      ["hbar", "水平棒ノート", 1, false],
      ["bare-pending", "", 1, false],
      ["known-colon", "既知の説明", 2, true],
    ]);
    const canonical = formatLexicon(parsed);
    expect(canonical).toContain("- **colon** — ASCII colon note 〔登録 2026-12-05 · 4 回 · 出典 Bot#4〕");
    expect(canonical).toContain("- **bare-pending** — （言い直し待ち） 〔登録 2026-12-05 · 1 回 · 出典 Bot#7〕");
    expect(parseLexicon(canonical).entries).toEqual(parsed.entries);
  });
});

describe("lexicon: path and atomic save", () => {
  test("env override; default is ~/.swipedeck/lexicon.md (legacy LEXICON.md only when it exists)", () => {
    // No legacy file under this home: the unified data directory wins.
    const ownerHome = join(dir, "owner-home");
    expect(resolveLexiconPath(undefined, ownerHome, {} as NodeJS.ProcessEnv)).toBe(join(ownerHome, ".swipeduck", "lexicon.md"));
    expect(resolveLexiconPath(join(dir, "x", "L.md"), ownerHome)).toBe(join(dir, "x", "L.md"));
  });
  test("refuses relative, traversal, non-.md, NUL, credential dirs and a symlinked file", () => {
    const home = join(dir, "home");
    mkdirSync(join(home, ".ssh"), { recursive: true });
    const bad = (p: string) => expect(() => resolveLexiconPath(p, home)).toThrow(/lexicon path refused/);
    bad("relative/LEXICON.md");
    bad(`${dir}/a/../b.md`);
    bad(join(dir, "LEXICON.txt"));
    bad(join(dir, "a\0.md"));
    bad(join(home, ".ssh", "LEXICON.md"));
    bad(join(home, ".aws", "deep", "LEXICON.md"));
    // A symlinked parent that points into a denied dir is refused too.
    symlinkSync(join(home, ".ssh"), join(home, "innocent"));
    bad(join(home, "innocent", "LEXICON.md"));
    writeFileSync(join(dir, "real.md"), "x");
    symlinkSync(join(dir, "real.md"), join(dir, "link.md"));
    bad(join(dir, "link.md"));
  });
  test("atomicWrite creates parents (0700), writes 0600 and leaves no temp file", () => {
    const p = join(dir, "fresh", "deeper", "LEXICON.md");
    atomicWrite(p, "hello\n");
    expect(readFileSync(p, "utf8")).toBe("hello\n");
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "fresh", "deeper")).mode & 0o777).toBe(0o700);
    atomicWrite(p, "again\n");
    expect(readFileSync(p, "utf8")).toBe("again\n");
    expect(readdirSync(join(dir, "fresh", "deeper"))).toEqual(["LEXICON.md"]);
  });
});

describe("lexicon: unknown ⇄ known, notes, caps", () => {
  for (const [label, word] of [["ideographic space", "Foo　Bar"], ["NBSP", "Foo\u00A0Bar"]] as const) {
    test(`existing canonical words with ${label} can be counted and backfilled`, async () => {
      const path = join(dir, `legacy-${label}.md`);
      const initial = entry(word);
      const md = formatLexicon({ preamble: DEFAULT_PREAMBLE, entries: [initial] });
      expect(parseLexicon(md).entries).toEqual([initial]);
      writeFileSync(path, md);
      const lex = new Lexicon(path, fixedNow);
      await lex.addUnknown([word, "Foo Bar", "ＦＯＯ bar"], "Agent#1");
      expect(lex.entries()).toEqual([{ ...initial, count: 2 }]);
      expect(await lex.backfillNotes([{ word, note: "説明A" }])).toEqual({ updated: [word], skipped: [] });
      expect(lex.entries()).toEqual([{ ...initial, count: 2, note: "説明A" }]);
    });
  }

  test("addUnknown adds, counts up, and moves a known word back", async () => {
    const p = join(dir, "ops", "LEXICON.md");
    const lex = new Lexicon(p, fixedNow);
    expect(existsSync(p)).toBe(false);
    expect(await lex.addUnknown(["npm", "NPM", " ", "OIDC"], "ReleaseBot#93")).toEqual(["npm", "OIDC"]);
    expect(existsSync(p)).toBe(true);
    await lex.setKnown("npm", true);
    expect(lex.entries().find((e) => e.word === "npm")!.known).toBe(true);
    await lex.addUnknown(["npm"], "DesignBot#103");
    const npm = lex.entries().find((e) => e.word === "npm")!;
    expect([npm.known, npm.count, npm.source, npm.added]).toEqual([false, 2, "ReleaseBot#93", "2026-12-05"]);
    await lex.setNote("OIDC", "ログインの仕組みの規格\n- **x**");
    await lex.add("CI", "自動テスト", false);
    await lex.remove("npm");
    const md = readFileSync(p, "utf8");
    expect(md).toContain("- **OIDC** — ログインの仕組みの規格 - x 〔登録 2026-12-05 · 1 回 · 出典 ReleaseBot#93〕");
    expect(md).toContain("- **CI** — 自動テスト 〔登録 2026-12-05 · 1 回 · 出典 手動〕");
    expect(md).not.toContain("**npm**");
    await expect(lex.setKnown("nope", true)).rejects.toThrow(/not in the lexicon/);
    await expect(lex.add("  ", "x")).rejects.toThrow(/empty/);
  });
  test("re-reads hand edits made by other bots", async () => {
    const p = join(dir, "hand", "LEXICON.md");
    const lex = new Lexicon(p, fixedNow);
    await lex.add("CI", "");
    const md = readFileSync(p, "utf8").replace("**CI** — （言い直し待ち）", "**CI** — 変更を自動で確かめる仕組み");
    writeFileSync(p, md);
    const t = new Date(Date.now() + 5000);
    require("node:fs").utimesSync(p, t, t);
    expect(lex.entries()[0]!.note).toBe("変更を自動で確かめる仕組み");
  });
  test("concurrent writes are serialised; the entry cap holds", async () => {
    const lex = new Lexicon(join(dir, "cap", "LEXICON.md"), fixedNow);
    await Promise.all(Array.from({ length: 30 }, (_, i) => lex.addUnknown([`w${i}`], "x")));
    expect(lex.entries().length).toBe(30);
    const mem = new Lexicon(null);
    await mem.addUnknown(Array.from({ length: LEXICON_MAX_ENTRIES }, (_, i) => `k${i}`), "x");
    await expect(mem.addUnknown(["one-more"], "x")).rejects.toThrow(/lexicon has/);
  });
  test("a memory lexicon (SANDBOX) never writes a file", async () => {
    const before = readdirSync(dir).sort();
    const mem = new Lexicon(null);
    await mem.addUnknown(["npm"], "x");
    await mem.setKnown("npm", true);
    expect(mem.persistent).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(before);
  });
  test("backfillNotes fills only pending existing entries, preserves owner notes/known, deduplicates, and avoids disk writes on no-op", async () => {
    const p = join(dir, "backfill", "LEXICON.md");
    const lex = new Lexicon(p, fixedNow);
    // Missing file + no matching words -> does not even create the file.
    expect(await lex.backfillNotes([{ word: "OIDC", note: "説明" }])).toEqual({ updated: [], skipped: ["OIDC"] });
    expect(existsSync(p)).toBe(false);

    await lex.addUnknown(["OIDC", "npm"], "Bot#1");
    await lex.add("CI", "", true, "手動"); // known entry with empty note
    await lex.setNote("npm", "オーナーの手書き説明");

    const r = await lex.backfillNotes([
      { word: "", note: "無視される" },
      { word: "   ", note: "無視" },
      { word: "oidc", note: "鍵を配らずに認証する仕組み" },
      { word: "OIDC", note: "2番目の説明は上書きしない" },
      { word: "npm", note: "上書きされてはいけない" },
      { word: "CI", note: "変更を自動で確かめる仕組み" },
      { word: "BrandNew", note: "勝手に追加しない" },
    ]);
    expect(r).toEqual({ updated: ["OIDC", "CI"], skipped: ["npm", "BrandNew"] });
    const entries = lex.entries();
    expect(entries.find((e) => e.word === "OIDC")).toMatchObject({ note: "鍵を配らずに認証する仕組み", known: false });
    expect(entries.find((e) => e.word === "npm")).toMatchObject({ note: "オーナーの手書き説明", known: false });
    expect(entries.find((e) => e.word === "CI")).toMatchObject({ note: "変更を自動で確かめる仕組み", known: true });
    expect(entries.find((e) => e.word === "BrandNew")).toBeUndefined();

    // Pending placeholders & empty notes are rejected and do not touch disk.
    await lex.addUnknown(["SAML"], "Bot#2");
    const beforeStat = statSync(p);
    const noop1 = await lex.backfillNotes([
      { word: "SAML", note: "（言い直し待ち）" },
      { word: "SAML", note: "言い直し待ち" },
      { word: "SAML", note: "   " },
      { word: "OIDC", note: "再上書き不可" },
      { word: "NotFound", note: "存在しない語" },
    ]);
    expect(noop1).toEqual({ updated: [], skipped: ["SAML", "OIDC", "NotFound"] });
    const afterStat = statSync(p);
    // atomicWrite replaces the file with a new inode; identical inode + mtime confirms zero disk writes.
    expect(afterStat.ino).toBe(beforeStat.ino);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
  });
});

describe("lexicon: strict addWord API", () => {
  const add = async (lex: Lexicon, word: unknown, note: unknown, source?: unknown) =>
    lex.addWord({ word, note, ...(source !== undefined ? { source } : {}) });
  const lexiconError = async (promise: Promise<unknown>, code: string, secret?: string) => {
    try {
      await promise;
      throw new Error("expected LexiconError");
    } catch (error) {
      expect((error as { code?: string }).code).toBe(code);
      if (secret) expect((error as Error).message).not.toContain(secret);
    }
  };

  test("adds the five requested terms with natural Japanese notes and security vocabulary", async () => {
    const lex = new Lexicon(join(dir, "add-trigger-terms", "LEXICON.md"), fixedNow);
    const examples = [
      ["Microsoft Clarity", "サイトでの操作を記録し、使いにくい場所を見つける分析サービスです。"],
      ["Cookie同意バナー", "Cookie の利用目的を説明し、訪問者が同意や設定を選ぶための表示です。"],
      ["Cloudflare D1", "Cloudflare が提供する SQLite ベースのデータベースです。"],
      ["Cloudflare R2", "Cloudflare が提供する S3 互換のオブジェクト保存サービスです。"],
      ["Cloudflare Turnstile", "Bot と人の操作を見分けるための認証・不正利用対策サービスです。"],
      ["APIキーの保管", "APIキーやパスワード、トークン、Cookieの扱いを安全に管理する方法です。"],
    ] as const;
    for (const [word, note] of examples) {
      const result = await add(lex, word, note, "project-a#12");
      expect(result).toMatchObject({ added: true, status: "added", entry: { word, note, source: "project-a#12" } });
    }
    expect(lex.entries()).toHaveLength(examples.length);
    expect(detectLexiconSecret("APIキーやパスワード、トークン、Cookie、認証について説明する")).toBe(false);
    expect(detectLexiconSecret("Cloudflare Turnstile は認証を支援するサービスです")).toBe(false);
  });

  test("NFKC key and duplicate lookup collide full-width Latin letters, digits and spaces", async () => {
    expect(lexiconWordKey(" Ｃｌｏｕｄｆｌａｒｅ　Ｄ１ ")).toBe("cloudflare d1");
    const lex = new Lexicon(join(dir, "add-nfkc", "LEXICON.md"), fixedNow);
    await add(lex, "Cloudflare D1", "SQLite ベースのデータベース");
    await expect(add(lex, "Ｃｌｏｕｄｆｌａｒｅ　Ｄ１", "上書きしない")).resolves.toMatchObject({ added: false, status: "already_exists_with_note" });
    await add(lex, "Ｄ１", "数字の全角表記");
    await expect(add(lex, "D1", "重複")).resolves.toMatchObject({ added: false, status: "already_exists_with_note" });
  });

  test("addUnknown increments compatibility spellings without writing duplicate Markdown rows", async () => {
    const path = join(dir, "add-compatibility.md");
    const lex = new Lexicon(path, fixedNow);
    await add(lex, "ｌｉｇ", "説明A");
    await add(lex, "ﬁle", "説明B");
    await lex.addUnknown(["lig", "file", "ｌｉｇ", "ＦＩＬＥ"], "Agent#1");
    const md = readFileSync(path, "utf8");
    expect(md.split("\n").filter((line) => line.startsWith("- **"))).toHaveLength(2);
    expect(parseLexicon(md).entries).toMatchObject([
      { word: "ｌｉｇ", note: "説明A", count: 2 },
      { word: "ﬁle", note: "説明B", count: 2 },
    ]);
    // Cross-repository verification can supply the actual llm-wiki parser from a temp export.
    const wikiModule = process.env.SWIPEDECK_TEST_LLM_WIKI_LEXICON_MODULE;
    if (wikiModule) {
      const { parseLexicon: parseWikiLexicon } = await import(wikiModule);
      expect(parseWikiLexicon(md)).toMatchObject({ ok: true, errors: [], entries: [{ word: "ｌｉｇ" }, { word: "ﬁle" }] });
    }
  });

  test("a pending NFKC conflict can be backfilled once and edited through equivalent spellings", async () => {
    const path = join(dir, "add-pending-compatibility.md");
    writeFileSync(path, formatLexicon({ preamble: DEFAULT_PREAMBLE, entries: [entry("ＣＩ２")] }));
    const lex = new Lexicon(path, fixedNow);
    await expect(add(lex, "CI2", "説明B")).resolves.toMatchObject({ added: false, status: "already_exists_pending" });
    expect(await lex.backfillNotes([
      { word: "ＣＩ２", note: "言い直し待ち" },
      { word: "CI2", note: "説明B" },
      { word: "ci２", note: "上書きしない" },
    ])).toEqual({ updated: ["ＣＩ２"], skipped: [] });
    expect(lex.entries()).toEqual([entry("ＣＩ２", { note: "説明B" })]);

    await lex.add("ci2", "オーナーの説明");
    await lex.setKnown("CI２", true);
    await lex.setNote("ｃｉ2", "追記した説明");
    expect(lex.entries()).toEqual([entry("ＣＩ２", { note: "追記した説明", known: true })]);
    await lex.remove("cI2");
    expect(lex.entries()).toEqual([]);
  });

  test("strict Unicode fields round-trip across writes and can be edited by the owner", async () => {
    const path = join(dir, "add-unicode.md");
    const lex = new Lexicon(path, fixedNow);
    const word = "🧩".repeat(38) + " é";
    const note = "🧩".repeat(198) + "　1";
    const source = "🧩".repeat(39) + "#";
    expect(await add(lex, ` ${word.replace(" é", "　\u00A0e\u0301")}  `, `  ${note} `, source)).toEqual({
      added: true, status: "added", entry: entry(word, { note, source }),
    });
    await add(lex, " next   word ", "two   spaces", "example.com/項目・#3_a-b");
    expect(new Lexicon(path).entries()).toEqual([
      entry(word, { note, source }),
      entry("next word", { note: "two spaces", source: "example.com/項目・#3_a-b" }),
    ]);
    await expect(add(lex, word.replace(" ", "\u00A0"), "replacement")).resolves.toMatchObject({ status: "already_exists_with_note" });
    await lex.setKnown(word, true);
    expect(lex.entries().find((item) => item.word === word)).toEqual(entry(word, { note, source, known: true }));
    await lex.remove(word);
    expect(lex.entries().map((item) => item.word)).toEqual(["next word"]);
  });

  test("all duplicate states are immutable and perform no disk writes", async () => {
    const p = join(dir, "add-conflicts", "LEXICON.md");
    const lex = new Lexicon(p, fixedNow);
    await lex.addUnknown(["pending"], "original-pending");
    await lex.add("explained", "owner note", false, "original-note");
    await lex.add("known", "known note", true, "original-known");
    const before = readFileSync(p);
    const beforeStat = statSync(p);
    const expected = [
      ["pending", "replacement", "incoming", "already_exists_pending"],
      ["explained", "replacement", "incoming", "already_exists_with_note"],
      ["known", "replacement", "incoming", "already_exists_known"],
    ] as const;
    for (const [word, note, source, status] of expected) {
      const result = await add(lex, word, note, source);
      expect(result).toMatchObject({ added: false, status });
      expect(result.entry).toEqual(lex.entries().find((entry) => entry.word === word)!);
      result.entry.note = "caller edit";
      expect(readFileSync(p)).toEqual(before);
      const afterStat = statSync(p);
      expect([afterStat.ino, afterStat.mtimeMs]).toEqual([beforeStat.ino, beforeStat.mtimeMs]);
    }
    expect(lex.entries()).toEqual([
      entry("pending", { source: "original-pending" }),
      entry("explained", { note: "owner note", source: "original-note" }),
      entry("known", { note: "known note", known: true, source: "original-known" }),
    ]);
  });

  test("strict validation rejects lengths, controls, delimiters, and pending placeholders", async () => {
    const lex = new Lexicon(null, fixedNow);
    for (const word of [undefined, 1, "", "   ", "\uD800"]) await lexiconError(add(lex, word, "説明"), "bad_word");
    for (const note of [undefined, false, "", "　"]) await lexiconError(add(lex, "word", note), "bad_note");
    for (const source of [null, [], "", "  "]) await lexiconError(add(lex, "word", "説明", source), "bad_source");
    await lexiconError(add(lex, "w".repeat(41), "説明"), "bad_word");
    await lexiconError(add(lex, "word", "n".repeat(201)), "bad_note");
    await lexiconError(add(lex, "word", "説明", "s".repeat(41)), "bad_source");
    for (const control of ["\n", "\r", "\t", "\0", "\u007f", "\u009f", "\u2028", "\u2029"]) {
      await lexiconError(add(lex, `${control}word`, "説明"), "bad_word");
      await lexiconError(add(lex, "word", `説明${control}`), "bad_note");
      await lexiconError(add(lex, "word", "説明", `so${control}urce`), "bad_source");
    }
    for (const delimiter of ["*", "〔", "〕", "—"]) await lexiconError(add(lex, `wo${delimiter}rd`, "説明"), "bad_word");
    for (const delimiter of ["*", "〔", "〕"]) await lexiconError(add(lex, "word", `説${delimiter}明`), "bad_note");
    for (const delimiter of ["*", "〔", "〕", "·"]) await lexiconError(add(lex, "word", "説明", `source${delimiter}tag`), "bad_source");
    for (const placeholder of ["（言い直し待ち）", "(言い直し待ち)", "言い直し待ち"]) {
      await lexiconError(add(lex, "word", placeholder), "bad_note");
    }
    expect((await add(lex, "Cloudflare Turnstile", "Bot・人の操作を見分ける"))).toMatchObject({ added: true });
  });

  test("strict validation rejects Unicode format controls and symbol-only words and notes", async () => {
    const lex = new Lexicon(null, fixedNow);
    for (const value of ["\u200B", "zw\u200Bsp", "bidi\u202Eabc", "\uFEFFtest"]) {
      await lexiconError(add(lex, value, "説明"), "bad_word");
      await lexiconError(add(lex, "word", value), "bad_note");
      await lexiconError(add(lex, "word", "説明", value), "bad_source");
    }
    await lexiconError(add(lex, "…！？🧩", "説明"), "bad_word");
    await lexiconError(add(lex, "word", "…！？🧩"), "bad_note");
    expect(lex.entries()).toEqual([]);
    const added = await lex.addWord({ word: "word", note: "説明" }, "bidi\u202Eabc");
    expect(added.entry.source).toBe("API");
  });

  test("all llm-wiki secret patterns and JWTs are rejected without echoing secret values", async () => {
    const path = join(dir, "add-secrets.md");
    const lex = new Lexicon(path, fixedNow);
    const secrets = [
      "sk-ant-" + "a".repeat(24),
      "sk-proj-" + "A".repeat(24),
      "hf_" + "a".repeat(24),
      "xai-" + "a".repeat(24),
      "glpat-" + "a".repeat(24),
      "npm_" + "a".repeat(30),
      "ghp_" + "a".repeat(24),
      "github_pat_" + "a".repeat(24),
      "AIza" + "a".repeat(30),
      "xoxb-" + "1".repeat(12),
      "AKIA" + "A".repeat(16),
      "sk_live_" + "a".repeat(16),
      "-----BEGIN RSA PRIVATE KEY-----",
      "Bearer " + "a".repeat(28),
      "api_key=" + "a".repeat(24),
      "password=" + "a".repeat(12),
      "eyJ" + "a".repeat(10) + "." + "b".repeat(10) + "." + "c".repeat(10),
    ];
    for (const secret of secrets) {
      expect(detectLexiconSecret(secret)).toBe(true);
      await lexiconError(add(lex, secret, "説明"), "secret_detected", secret);
      await lexiconError(add(lex, "word", `説明 ${secret}`), "secret_detected", secret);
      await lexiconError(add(lex, "word", "説明", secret), "secret_detected", secret);
    }
    // The metadata bracket contributes one character to the password assignment rule.
    const canonicalOnly = "password=" + "Z".repeat(9);
    expect(detectLexiconSecret(canonicalOnly)).toBe(false);
    await lexiconError(add(lex, "word", "説明", canonicalOnly), "secret_detected", canonicalOnly);
    expect(existsSync(path)).toBe(false);
  });

  test("credential assignment placeholders use llm-wiki's exemptions", async () => {
    const lex = new Lexicon(join(dir, "add-placeholder-example.md"), fixedNow);
    const note = "Bearer YOUR_TOKEN_FOR_LOCAL_TESTS or password=redacted-value or api_key=" + "0".repeat(20);
    expect(detectLexiconSecret(note)).toBe(false);
    expect(await add(lex, "認証の例", note)).toMatchObject({ added: true, entry: { note } });
  });

  test("secret-shaped fallback sources safely fall back instead of rejecting an omitted source", async () => {
    const lex = new Lexicon(null, fixedNow);
    const secretSource = "Bearer " + "a".repeat(30);
    const result = await lex.addWord({ word: "SafeWord", note: "安全な説明" }, secretSource);
    expect(result).toMatchObject({ added: true, entry: { source: "API" } });
    const messy = await lex.addWord({ word: "OtherWord", note: "別の説明" }, "\n*** 〔·");
    expect(messy).toMatchObject({ added: true, entry: { source: "API" } });
    const truncated = await lex.addWord({ word: "TruncatedFallback", note: "別の説明" }, " \t〔***agent· #1  " + "🧩".repeat(41));
    expect(truncated.entry.source).toBe("agent #1 " + "🧩".repeat(31));
    const canonicalOnly = await lex.addWord({ word: "SafeFallback", note: "別の説明" }, "password=" + "Z".repeat(9));
    expect(canonicalOnly.entry.source).toBe("API");
  });

  test("duplicate checks precede the 500-entry capacity check", async () => {
    const path = join(dir, "add-cap.md");
    const lex = new Lexicon(path, fixedNow);
    await lex.addUnknown(Array.from({ length: LEXICON_MAX_ENTRIES }, (_, i) => `word-${i}`), "seed");
    const before = statSync(path).ino;
    await expect(add(lex, "word-0", "ignored")).resolves.toMatchObject({ added: false, status: "already_exists_pending" });
    await lexiconError(add(lex, "new-word", "説明"), "lexicon_full");
    expect(lex.entries()).toHaveLength(LEXICON_MAX_ENTRIES);
    expect(statSync(path).ino).toBe(before);
  });

  test("symlink target is refused without modifying its target", async () => {
    const target = join(dir, "add-symlink-target.md");
    const link = join(dir, "add-symlink-link.md");
    writeFileSync(target, "untouched\n");
    symlinkSync(target, link);
    const lex = new Lexicon(link, fixedNow);
    await expect(add(lex, "word", "説明")).rejects.toMatchObject({ code: "bad_lexicon_path" });
    expect(readFileSync(target, "utf8")).toBe("untouched\n");
  });

  test("concurrent addWord calls serialize identical and distinct insertions", async () => {
    const p = join(dir, "add-concurrent", "LEXICON.md");
    const lex = new Lexicon(p, fixedNow);
    const results = await Promise.all([
      add(lex, "same", "説明"),
      add(lex, "same", "別説明"),
      add(lex, "other", "別の説明"),
      add(lex, "third", "三つ目の説明"),
    ]);
    expect(results.filter((result) => result.added)).toHaveLength(3);
    expect(lex.entries().map((entry) => entry.word).sort()).toEqual(["other", "same", "third"]);
    expect(lex.entries().find((entry) => entry.word === "same")?.count).toBe(1);
    const text = readFileSync(p, "utf8");
    expect(parseLexicon(text).entries).toHaveLength(3);
    expect(text.split("\n").filter((line) => line.startsWith("- **"))).toHaveLength(3);
  });

  test("generated entry lines satisfy llm-wiki's canonical entry grammar", async () => {
    const p = join(dir, "add-canonical", "LEXICON.md");
    const lex = new Lexicon(p, fixedNow);
    await add(lex, "Cloudflare D1", "SQLite ベースのデータベースです。", "Agent#1");
    const md = readFileSync(p, "utf8");
    const canonical = /^- \*\*(.+?)\*\* — (.+?) 〔登録 (\d{4}-\d{2}-\d{2}) · (\d+) 回(?: · 出典 (.+))?〕$/;
    const line = md.split("\n").find((item) => item.startsWith("- **Cloudflare D1**"));
    expect(line).toBeDefined();
    expect(line).toMatch(canonical);
    expect(parseLexicon(md).entries).toMatchObject([{ word: "Cloudflare D1", note: "SQLite ベースのデータベースです。", known: false }]);
  });
});

describe("card annotation", () => {
  const deck = () => buildSandboxDeck();
  test("unknown lexicon words found on the card are added once, with 言い直し待ち when there is no note", () => {
    const card = deck().find((c) => c.id === "sandbox:release-93")!;
    expect(card.layers.terms.length).toBe(0);
    annotateTerms(card, [entry("npm", { note: "部品の置き場" }), entry("login"), entry("Kubernetes"), entry("CI", { known: true })]);
    expect(card.layers.terms).toEqual([
      { word: "npm", note: "部品の置き場", source: "lexicon" },
      { word: "login", note: "言い直し待ち", source: "lexicon" },
    ]);
    // Re-annotating replaces earlier lexicon terms instead of stacking them.
    annotateTerms(card, [entry("login", { known: true })]);
    expect(card.layers.terms).toEqual([]);
  });
  test("the bot's own gloss wins: no duplicate term", () => {
    const card = deck().find((c) => c.id === "sandbox:release-93-v2")!;
    const before = card.layers.terms.map((t) => t.word);
    annotateTerms(card, [entry("NPM"), entry("OIDC")]);
    expect(card.layers.terms.map((t) => t.word)).toEqual(before);
  });
  test("ASCII words match on word boundaries only", () => {
    expect(containsWord("CI を通す", "CI")).toBe(true);
    expect(containsWord("DECIDE と macOS", "CI")).toBe(false);
    expect(containsWord("sample-cli の版", "sample-cli")).toBe(true);
    expect(containsWord("ワーカーが動く", "ワーカー")).toBe(true);
  });
  test("suggests terms in a structured ask, including the original, mixed Japanese and short plan names", () => {
    const card = structuredClone(deck().find((c) => c.id === "sandbox:release-93-v2")!);
    card.layers.terms = [{ word: "OIDC", note: "注釈" }];
    card.layers.decide = "冪等性キーをA案とB案のどちらに入れますか？";
    card.layers.original = "署名検証には `OpenID Connect` と WorkloadIdentity を使います。";
    card.body = "補足は ServerSide のみです。";
    const terms = termCandidates(card, ["GitHub"], 50);
    expect(terms[0]).toBe("OIDC");
    expect(terms).toEqual(expect.arrayContaining(["冪等性キー", "A案", "B案", "OpenID Connect", "WorkloadIdentity", "署名検証", "ServerSide"]));
    expect(terms).not.toContain("GitHub");
    expect(termCandidates(card, ["oidc", "冪等性キー", "B案"])).not.toContain("OIDC");
    expect(termCandidates(card, ["冪等性キー"])).not.toContain("冪等性キー");
    expect(termCandidates(card, [], 1)).toEqual(["OIDC"]);
    expect(termCandidates(card, [], 0)).toEqual([]);
  });
  test("deduplicates original-only terms and leaves URLs, addresses, partial verbs and long opaque ids out", () => {
    const card = structuredClone(deck()[0]!);
    card.layers.terms = [];
    card.layers.original = "xidLookup xidlookup https://notacandidate.invalid/abc team@notacandidate.local\n画像を見比べる。長押し。複数選んで。 " + "Q".repeat(72);
    const terms = termCandidates(card, [], 90);
    expect(terms.filter((s) => s.toLowerCase() === "xidlookup")).toEqual(["xidLookup"]);
    for (const word of ["notacandidate", "team", "見比", "長押", "複数選", "Q".repeat(40)]) expect(terms).not.toContain(word);
  });
  test("the current step has priority, even after a page of unrelated terms", () => {
    const card = structuredClone(deck().find((c) => c.id === "sandbox:release-93-v2")!);
    card.layers.terms = Array.from({length: 12}, (_, i) => ({ word: "Legacy" + i, note: "古い用語" }));
    const step = {...structuredClone(card.questions[0]!), index: 1, prompt: "再試行には冪等性キーを付けますか？"};
    step.choices.down = {kind: "reply", label: "別のWebhookを使う", replyIndex: 3};
    card.questions.push(step);
    const short = termCandidates(card, [], 4, 1);
    expect(short).toContain("冪等性キー");
    expect(short.some(s => s.includes("Webhook"))).toBe(true);
  });
  test("no prepared vocabulary is required for a fresh question", () => {
    const card = structuredClone(deck()[0]!);
    card.layers.terms = [];
    card.layers.original = "候補は「View Transitions API」です。";
    card.layers.decide = "画面遷移を試作しますか？";
    expect(termCandidates(card, [], 40)).toEqual(expect.arrayContaining(["View Transitions API", "画面遷移"]));
    card.questions = [];
    card.choices = {right:null, left:null, down:null, up:null};
    card.title = card.layers.decide = card.body = card.layers.original = card.gist = card.question = "いつにしましょうか？";
    delete card.layers.stopped;
    delete card.layers.reassurance;
    expect(termCandidates(card).length).toBeGreaterThan(0);
  });
  test("option 4 (choices.down) is scanned like options 1-3: glossary + unknown-word chips, incl. sequence steps and question-less cards", () => {
    const opt4 = (word: string) => ({ kind: "reply" as const, label: `${word} で配る`, detail: `\`${word}Cli\` を使う`, replyIndex: 3 });
    // 1-question card: the word lives ONLY in the 4th option.
    const one = structuredClone(deck().find((c) => c.id === "sandbox:release-93-v2")!);
    one.choices.down = opt4("Zephyrion");
    one.questions[0]!.choices.down = one.choices.down;
    expect(cardTextHas(one, "Zephyrion")).toBe(false);
    annotateTerms(one, [entry("Zephyrion", { note: "配布の仕組み" })]);
    expect(one.layers.terms.find((t) => t.word === "Zephyrion")).toEqual({ word: "Zephyrion", note: "配布の仕組み", source: "lexicon" });
    expect(termCandidates(one, [], 200)).toEqual(expect.arrayContaining(["Zephyrion", "ZephyrionCli"]));
    // Sequence: the word lives ONLY in question 3's 4th option.
    const seq = structuredClone(deck().find((c) => c.id === "sandbox:editorial-100-seq")!);
    seq.questions[2]!.choices.down = opt4("Quorvane");
    annotateTerms(seq, [entry("Quorvane")]);
    expect(seq.layers.terms.map((t) => t.word)).toContain("Quorvane");
    expect(termCandidates(seq, [], 200)).toContain("Quorvane");
    // A card without questions (fixed / open): card.choices.down is scanned too.
    const bare = structuredClone(deck().find((c) => c.id === "sandbox:release-93")!);
    bare.questions = [];
    bare.choices = { right: null, left: null, up: null, down: opt4("Vexlune") };
    annotateTerms(bare, [entry("Vexlune")]);
    expect(bare.layers.terms.map((t) => t.word)).toContain("Vexlune");
    expect(termCandidates(bare, [], 200)).toContain("Vexlune");
  });
  test("term candidates: bot terms first, skip known words, bot names and bare numbers", () => {
    const card = deck().find((c) => c.id === "sandbox:release-93-v2")!;
    const c = termCandidates(card, ["GitHub"]);
    expect(c.slice(0, 3)).toEqual(["npm", "ENEEDAUTH", "OIDC"]);
    expect(c).not.toContain("GitHub");
    expect(c).not.toContain("ReleaseBot");
    expect(c.every((w) => !/^\d+$/.test(w))).toBe(true);
  });
});

const ITEM: RawItem = {
  number: 7,
  owner: { name: "BuildBot" },
  title: "npm 公開",
  status: "needs_you",
  question: {
    eventId: "e700",
    text: "本文",
    gist: "npm に v1 を公開してよいですか",
    decisions: [{ question: "npm に公開してよいですか?", replies: [{ label: "A 公開する", recommended: true }, { label: "B 止める" }] }],
  },
};

function runnerFor(calls: string[][], bodies: string[]): Runner {
  return async (args) => {
    calls.push(args);
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "BuildBot", paused: false, chats: { count: 1 } }] });
    if (args[2] === "list") return ok({ items: [ITEM], counts: { needs_you: 1 } });
    if (args[2] === "show") return ok({ item: ITEM, events: [] });
    if (args[0] === "orchestration" && args[1] === "send") {
      bodies.push(readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8"));
      return { code: 0, stdout: "{}", stderr: "" };
    }
    return { code: 2, stdout: "", stderr: "unknown" };
  };
}

describe("分からん (clarify) message and validation", () => {
  const base: ClarifyPayload = { cardId: "orca:BuildBot:7", botName: "BuildBot", itemNumber: 7, mode: "live", confirmLive: true, reason: "term", unknownTerms: ["npm"] };
  test("checkClarify validates the reason, words and note", () => {
    const err = (p: Partial<ClarifyPayload> & Record<string, unknown>) => {
      try {
        checkClarify({ ...base, ...p } as ClarifyPayload);
      } catch (e) {
        return (e as DispatchError).code;
      }
      return "ok";
    };
    expect(err({})).toBe("ok");
    expect(err({ reason: "why" as never })).toBe("bad_reason");
    expect(err({ unknownTerms: "npm" as never })).toBe("bad_terms");
    expect(err({ unknownTerms: Array.from({ length: 21 }, (_, i) => `w${i}`) })).toBe("bad_terms");
    expect(err({ unknownTerms: [] })).toBe("empty");
    expect(err({ unknownTerms: [], note: "全部分からない" })).toBe("ok");
    expect(err({ reason: "visual", unknownTerms: [] })).toBe("ok");
    expect(err({ note: 5 as never })).toBe("bad_note");
    expect(err({ note: "x".repeat(NOTE_MAX + 1) })).toBe("too_long");
    expect(checkClarify({ ...base, unknownTerms: ["npm", "NPM", "a\nb", ""] }).unknownTerms).toEqual(["npm", "a b"]);
  });
  test("the hand-off is readable text plus one machine line", () => {
    const card = buildSandboxDeck().find((c) => c.id === "sandbox:release-93-v2")!;
    const r = checkClarify({ ...base, unknownTerms: ["npm", "OIDC"], note: "結局どうなる？" });
    const m = formatClarifyMessage(card, r);
    expect(m.subject).toStartWith(`SWIPEDUCK 分からん #${card.itemNumber}`);
    expect(m.body).toContain("分からない理由: 言葉が難しい");
    expect(m.body).toContain("分からなかった言葉: npm、OIDC");
    expect(m.body).toContain("用語: npm = <平易な1行説明>");
    expect(m.body).toContain("fill_lexicon_note");
    expect(m.body).toContain("（言い直し待ち）");
    const agentMsg = formatClarifyMessage(card, r, { audience: "agent" });
    expect(agentMsg.body).toContain("用語: npm = <平易な1行説明>");
    expect(agentMsg.body).toContain("fill_lexicon_note");
    expect(agentMsg.body).not.toContain("orca bot item");
    const noTermsMsg = formatClarifyMessage(card, checkClarify({ ...base, reason: "visual", unknownTerms: [] }));
    expect(noTermsMsg.body).not.toContain("辞書反映:");
    const line = m.body.split("\n").find((l) => l.startsWith("swipedeck: "))!;
    const j = JSON.parse(line.slice("swipedeck: ".length));
    expect(j).toEqual({ v: 1, item: card.itemNumber, ask: card.eventId ?? null, kind: "clarify", reason: "term", reasons: ["term"], unknownTerms: ["npm", "OIDC"], note: "結局どうなる？" });
  });
  test("LIVE dispatch sends a handoff and the card falls under the twin-display guard", async () => {
    const calls: string[][] = [];
    const bodies: string[] = [];
    const a = new OrcaAdapter(runnerFor(calls, bodies), () => null);
    const q = await a.fetchQueue();
    expect(q.cards.map((c) => c.id)).toEqual(["orca:BuildBot:7"]);
    await expect(a.dispatchClarify({ ...base, confirmLive: false }, "live")).rejects.toThrow(/confirmLive/);
    const r = await a.dispatchClarify(base, "live");
    expect(r.sent).toBe(true);
    const send = calls.find((c) => c[0] === "orchestration")!;
    expect(send.slice(0, 10)).toEqual(["orchestration", "send", "--from", "swipeduck", "--to", "bot:BuildBot", "--item", "7", "--type", "handoff"]);
    expect(bodies[0]).toContain('"kind":"clarify"');
    expect(bodies[0]).toContain('"ask":"e700"');
    expect((await a.fetchQueue()).cards.length).toBe(0);
  });
  test("SANDBOX dispatch never runs Orca", async () => {
    const calls: string[][] = [];
    const a = new OrcaAdapter(runnerFor(calls, []), () => null);
    const r = await a.dispatchClarify({ ...base, mode: "sandbox" }, "sandbox");
    expect([r.sent, r.sandbox]).toEqual([false, true]);
    expect(calls.length).toBe(0);
  });
});

describe("server: /api/clarify and /api/lexicon", () => {
  const ORIGIN = "http://127.0.0.1:4177";
  let app: App;
  /** The optional offline preview (SWIPEDECK_DEMO=1): sample deck + memory lexicon. */
  let demo: App;
  let lexPath: string;
  const calls: string[][] = [];
  const bodies: string[] = [];
  beforeAll(() => {
    lexPath = join(dir, "srv", "owner-lexicon", "LEXICON.md");
    const base = {
      publicDir: resolve(import.meta.dir, "../../public"),
      runner: runnerFor(calls, bodies),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      allowedHosts: buildAllowedHosts(""),
      token: "y".repeat(43),
      lexiconPath: lexPath,
    };
    app = createApp(base);
    demo = createApp({ ...base, demoMode: true });
  });
  const get = (path: string, target: App = app) => target.fetch(new Request(`${ORIGIN}${path}`, { headers: { host: "127.0.0.1:4177" } }));
  const post = (path: string, body: unknown, target: App = app) =>
    target.fetch(
      new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": target.token },
        body: JSON.stringify(body),
      }),
    );

  test("demo preview clarify logs the message, fills the memory lexicon and never creates the file", async () => {
    const r = await post("/api/clarify", { cardId: "sandbox:release-93-v2", botName: "ReleaseBot", itemNumber: 93, mode: "live", confirmLive: true, reason: "term", unknownTerms: ["npm", "login"] }, demo);
    const j = (await r.json()) as { sandbox: boolean; lexiconAdded: string[] };
    expect(r.status).toBe(200);
    expect(j.sandbox).toBe(true);
    expect(j.lexiconAdded).toEqual(["npm", "login"]);
    expect(demo.sandboxLog.at(-1)!.kind).toBe("clarify");
    expect(demo.sandboxLog.at(-1)!.body).toContain("swipedeck: {");
    expect(existsSync(lexPath)).toBe(false);
    expect(calls.some((c) => c[0] === "orchestration")).toBe(false);
    // The next demo deck shows the words on the cards that use them.
    const q = (await (await get("/api/queue", demo)).json()) as { mode: string; cards: Array<{ id: string; layers: { terms: Array<{ word: string; source?: string }> } }> };
    expect(q.mode).toBe("live");
    const r93 = q.cards.find((c) => c.id === "sandbox:release-93")!;
    expect(r93.layers.terms.filter((t) => t.source === "lexicon").map((t) => t.word)).toEqual(["npm", "login"]);
    const lx = (await (await get("/api/lexicon", demo)).json()) as LexiconResponse;
    expect([lx.mode, lx.persistent, lx.entries.length]).toEqual(["live", false, 2]);
    expect(existsSync(lexPath)).toBe(false);
  });
  test("demo preview lexicon ops stay in memory", async () => {
    const r = (await (await post("/api/lexicon", { mode: "live", confirmLive: true, op: "known", word: "npm" }, demo)).json()) as LexiconResponse;
    expect(r.entries.find((e) => e.word === "npm")!.known).toBe(true);
    expect(existsSync(lexPath)).toBe(false);
  });
  test("LIVE clarify sends the hand-off and writes the words to LEXICON.md", async () => {
    await get("/api/queue?mode=live");
    const body = { cardId: "orca:BuildBot:7", botName: "BuildBot", itemNumber: 7, mode: "live", reason: "term", unknownTerms: ["npm"], note: "何が起きる？" };
    expect((await post("/api/clarify", body)).status).toBe(400);
    const r = await post("/api/clarify", { ...body, confirmLive: true });
    const j = (await r.json()) as { sent: boolean; lexiconAdded: string[] };
    expect(r.status).toBe(200);
    expect([j.sent, j.lexiconAdded]).toEqual([true, ["npm"]]);
    expect(bodies.at(-1)).toContain('"reason":"term"');
    const md = readFileSync(lexPath, "utf8");
    expect(md).toContain("- **npm** — （言い直し待ち） 〔登録");
    expect(md).toContain("出典 BuildBot#7〕");
    expect(statSync(lexPath).mode & 0o777).toBe(0o600);
    // 二重表示ガード: the same ask is not listed again.
    const q = (await (await get("/api/queue?mode=live")).json()) as { cards: unknown[] };
    expect(q.cards.length).toBe(0);
  });
  test("LIVE lexicon ops need confirmLive and validate the op", async () => {
    expect((await post("/api/lexicon", { mode: "live", op: "known", word: "npm" })).status).toBe(400);
    const ok = (await (await post("/api/lexicon", { mode: "live", confirmLive: true, op: "note", word: "npm", note: "JS の部品の置き場" })).json()) as LexiconResponse;
    expect(ok.persistent).toBe(true);
    expect(ok.entries[0]!.note).toBe("JS の部品の置き場");
    expect(readFileSync(lexPath, "utf8")).toContain("- **npm** — JS の部品の置き場");
    expect((await post("/api/lexicon", { mode: "live", confirmLive: true, op: "drop", word: "npm" })).status).toBe(400);
    expect((await post("/api/lexicon", { mode: "live", confirmLive: true, op: "known", word: "missing" })).status).toBe(404);
    expect((await post("/api/lexicon", { mode: "live", confirmLive: true, op: "known", word: 3 })).status).toBe(400);
  });
  test("a refused path disables the LIVE lexicon (503) but the queue and the demo preview keep working", async () => {
    const opts = {
      publicDir: resolve(import.meta.dir, "../../public"),
      runner: runnerFor([], []),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      allowedHosts: buildAllowedHosts(""),
      token: "z".repeat(43),
      lexiconPath: "relative/LEXICON.md",
    };
    const bad = createApp(opts);
    const badDemo = createApp({ ...opts, demoMode: true });
    const g = (p: string, a: App = bad) => a.fetch(new Request(`${ORIGIN}${p}`, { headers: { host: "127.0.0.1:4177" } }));
    expect((await g("/api/lexicon")).status).toBe(503);
    expect((await g("/api/lexicon?mode=live")).status).toBe(503);
    expect((await g("/api/lexicon?mode=sandbox")).status).toBe(400);
    expect((await g("/api/lexicon", badDemo)).status).toBe(200);
    expect((await g("/api/queue")).status).toBe(200);
  });
  test("GET /api/queue auto-backfills pending lexicon notes from bot-glossed cards and annotates other cards immediately", async () => {
    const qLexPath = join(dir, "queue-backfill", "LEXICON.md");
    const items: RawItem[] = [
      {
        number: 11,
        owner: { name: "BuildBot" },
        title: "OIDC の言い直し",
        status: "needs_you",
        question: {
          eventId: "e1101",
          text: "決めること: OIDC を使うか決める\n用語: OIDC = 鍵を配らずに本人確認する仕組み ／ UnrelatedTerm = 辞書にない言葉",
          gist: "OIDC を使うか決める",
          decisions: [{ question: "OIDC を使いますか？", replies: [{ label: "使う", recommended: true }, { label: "使わない" }] }],
        },
      },
      {
        number: 12,
        owner: { name: "BuildBot" },
        title: "別カードの OIDC 確認",
        status: "needs_you",
        question: {
          eventId: "e1102",
          text: "OIDC の設定を確認してください",
          gist: "OIDC の設定を確認",
          decisions: [{ question: "設定を進めますか？", replies: [{ label: "進める", recommended: true }, { label: "待つ" }] }],
        },
      },
    ];
    const qRunner: Runner = async (args) => {
      const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "BuildBot", paused: false, chats: { count: 1 } }] });
      if (args[2] === "list") return ok({ items, counts: { needs_you: 2 } });
      if (args[2] === "show") {
        const n = Number(args[3]);
        return ok({ item: items.find((i) => i.number === n), events: [] });
      }
      return { code: 2, stdout: "", stderr: "unknown" };
    };
    const qApp = createApp({
      publicDir: resolve(import.meta.dir, "../../public"),
      runner: qRunner,
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      allowedHosts: buildAllowedHosts(""),
      token: "q".repeat(43),
      lexiconPath: qLexPath,
      providers: "orca",
    });
    await qApp.lexicon!.addUnknown(["OIDC"], "BuildBot#10");
    expect(qApp.lexicon!.entries().find((e) => e.word === "OIDC")!.note).toBe("");

    const res = await qApp.fetch(new Request(`${ORIGIN}/api/queue`, { headers: { host: "127.0.0.1:4177" } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { cards: Card[] };
    // Disk & memory lexicon backfilled OIDC without adding UnrelatedTerm.
    expect(qApp.lexicon!.entries().find((e) => e.word === "OIDC")!.note).toBe("鍵を配らずに本人確認する仕組み");
    expect(qApp.lexicon!.entries().find((e) => e.word === "UnrelatedTerm")).toBeUndefined();
    expect(readFileSync(qLexPath, "utf8")).toContain("- **OIDC** — 鍵を配らずに本人確認する仕組み");
    // Card #12 (which did not gloss OIDC itself) received the newly backfilled note on the very same /api/queue response!
    const card12 = body.cards.find((c) => c.itemNumber === 12)!;
    expect(card12.layers.terms).toContainEqual({ word: "OIDC", note: "鍵を配らずに本人確認する仕組み", source: "lexicon" });
  });
});
