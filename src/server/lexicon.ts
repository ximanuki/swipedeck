// The owner's lexicon. Path, in priority order (resolveLexiconPath):
//   1. SWIPEDECK_LEXICON_PATH (validated)
//   2. the legacy ~/.agents/owner-lexicon/LEXICON.md, only when that file already exists
//      (existing setups keep working with zero migration)
//   3. <data dir>/lexicon.md, i.e. ~/.swipedeck/lexicon.md (SWIPEDECK_DATA_DIR moves it)
// Plain Markdown that people and other bots read as is:
//
//   ## 知らない言葉（注を付ける・言い換える）
//   - **npm** — JavaScript の部品を配る公開の置き場 〔登録 2026-12-05 · 2 回 · 出典 ReleaseBot#93〕
//   ## もう知っている言葉（注は不要）
//   - **CI** — （言い直し待ち） 〔登録 2026-12-05 · 1 回 · 出典 手動〕
//
// Writes are atomic (temp file in the same directory + rename, mode 0600). Every word and note
// is sanitised (cleanWord), the file size and entry count are capped, and the path is checked
// against the same credential denylist as media (security.ts). SANDBOX uses `path: null`
// (memory only) and never touches a file.

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { cleanNote, cleanWord, sameWord } from "../shared/clarify";
import type { LexiconEntry } from "../shared/types";
import { DENIED_HOME_DIRS, resolveDataDir } from "./security";

export const LEXICON_MAX_BYTES = 512 * 1024;
export const LEXICON_MAX_ENTRIES = 500;

export const UNKNOWN_HEADING = "## 知らない言葉（注を付ける・言い換える）";
export const KNOWN_HEADING = "## もう知っている言葉（注は不要）";
export const PENDING_NOTE = "（言い直し待ち）";

export function isPendingNote(note: string): boolean {
  return note === PENDING_NOTE || note === "言い直し待ち";
}

export const DEFAULT_PREAMBLE = [
  "# オーナーの用語辞書",
  "",
  "SWIPEDECK の「分からん」から育つ辞書です。Bot は問いを書く前にここを読みます。",
  "「知らない言葉」にある語を問いに使うときは、必ず注を付けるか平易に言い換えてください。",
  "書式: `- **言葉** — 説明 〔登録 YYYY-MM-DD · 回数 回 · 出典 Bot#番号〕`（説明が未定なら「（言い直し待ち）」）",
].join("\n");

export class LexiconError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** The pre-~/.swipedeck lexicon location, still used when the file is already there. */
export function legacyLexiconPath(home = homedir()): string {
  return join(home, ".agents", "owner-lexicon", "LEXICON.md");
}

/** Default lexicon in SWIPEDECK's own data directory. */
export function defaultLexiconPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return join(resolveDataDir(env, home), "lexicon.md");
}

/** `~/…` for a path under `home` (for display: the UI and doctor never hardcode a location). */
export function formatDisplayPath(fullPath: string, home = homedir()): string {
  const h = home.replace(/[\\/]+$/, "");
  if (h && (fullPath === h || fullPath.startsWith(h + sep))) return `~${fullPath.slice(h.length)}`;
  return fullPath;
}

/**
 * Lexicon path, validated. Throws LexiconError("bad_lexicon_path").
 * Explicit path (SWIPEDECK_LEXICON_PATH) -> legacy ~/.agents/owner-lexicon/LEXICON.md if it exists ->
 * <data dir>/lexicon.md (~/.swipedeck/lexicon.md).
 */
export function resolveLexiconPath(raw: string | undefined = process.env.SWIPEDECK_LEXICON_PATH, home = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  let p: string;
  if (raw && raw.trim()) p = raw.trim();
  else {
    const legacy = legacyLexiconPath(home);
    p = existsSync(legacy) ? legacy : defaultLexiconPath(env, home);
  }
  const bad = (why: string) => new LexiconError("bad_lexicon_path", `lexicon path refused (${why})`, 500);
  if (p.includes("\0")) throw bad("nul");
  if (!isAbsolute(p)) throw bad("not_absolute");
  if (p.split(/[\\/]/).includes("..")) throw bad("traversal");
  if (!/\.md$/i.test(p)) throw bad("not_md");
  const norm = normalize(p);
  const denied = DENIED_HOME_DIRS.map((d) => join(home, d));
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const inside = (child: string, parent: string) => {
    const c = caseInsensitive ? child.toLowerCase() : child;
    const par = (caseInsensitive ? parent.toLowerCase() : parent).replace(/[\\/]+$/, "");
    return c === par || c.startsWith(par + sep);
  };
  // Check the literal path and, for the part that exists, the canonical one (symlinked parents).
  let probe = dirname(norm);
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  let canonParent = probe;
  try {
    canonParent = realpathSync(probe);
  } catch {
    /* keep literal */
  }
  const canonDenied = denied.map((d) => {
    try {
      return realpathSync(d);
    } catch {
      return d;
    }
  });
  for (const d of [...denied, ...canonDenied]) {
    if (inside(norm, d) || inside(canonParent, d)) throw bad("denied_dir");
  }
  if (existsSync(norm) && lstatSync(norm).isSymbolicLink()) throw bad("symlink");
  return norm;
}

const ENTRY_RE = /^\s*[-*]\s+\*\*(.+?)\*\*\s*[—–―\-:：]\s*(.*?)\s*〔登録\s*(\d{4}-\d{2}-\d{2})\s*[·・]\s*(\d+)\s*回\s*[·・]\s*出典\s*(.*?)〕\s*$/;

export interface ParsedLexicon {
  preamble: string;
  entries: LexiconEntry[];
}

export function parseLexicon(md: string): ParsedLexicon {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const pre: string[] = [];
  const entries: LexiconEntry[] = [];
  let section: "pre" | "unknown" | "known" | "other" = "pre";
  for (const line of lines) {
    if (/^##\s/.test(line)) {
      section = line.includes("知らない") ? "unknown" : line.includes("知っている") ? "known" : "other";
      continue;
    }
    if (section === "pre") {
      pre.push(line);
      continue;
    }
    if (section === "other") continue;
    const m = line.match(ENTRY_RE);
    if (!m) continue;
    const word = cleanWord(m[1]);
    if (!word || entries.some((e) => sameWord(e.word, word))) continue;
    const note = cleanNote(m[2]);
    entries.push({
      word,
      note: isPendingNote(note) ? "" : note,
      added: m[3]!,
      count: Math.max(1, Math.min(9999, Number(m[4]) || 1)),
      source: cleanWord(m[5]) || "不明",
      known: section === "known",
    });
    if (entries.length >= LEXICON_MAX_ENTRIES) break;
  }
  const preamble = pre.join("\n").trim();
  return { preamble: preamble || DEFAULT_PREAMBLE, entries };
}

function line(e: LexiconEntry): string {
  return `- **${cleanWord(e.word)}** — ${cleanNote(e.note) || PENDING_NOTE} 〔登録 ${e.added} · ${e.count} 回 · 出典 ${cleanWord(e.source) || "不明"}〕`;
}

export function formatLexicon(p: ParsedLexicon): string {
  const unknown = p.entries.filter((e) => !e.known);
  const known = p.entries.filter((e) => e.known);
  const out = [p.preamble.trim() || DEFAULT_PREAMBLE, "", UNKNOWN_HEADING, ""];
  out.push(...(unknown.length ? unknown.map(line) : ["（まだありません）"]), "", KNOWN_HEADING, "");
  out.push(...(known.length ? known.map(line) : ["（まだありません）"]));
  return out.join("\n") + "\n";
}

/** Writes `text` to `path` atomically: temp file (0600) in the same directory, then rename. */
export function atomicWrite(path: string, text: string): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new LexiconError("bad_lexicon_path", "lexicon is a symlink", 500);
  const tmp = join(dir, `.${randomBytes(6).toString("hex")}.lexicon.tmp`);
  try {
    writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const today = (now: Date) => {
  const z = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}`;
};

/** File-backed (path) or memory-only (path null) lexicon. All mutations are serialised. */
export class Lexicon {
  private data: ParsedLexicon = { preamble: DEFAULT_PREAMBLE, entries: [] };
  private loadedMtime = -1;
  private chain: Promise<unknown> = Promise.resolve();
  private pendingMutations = 0;

  constructor(
    readonly path: string | null,
    private now: () => Date = () => new Date(),
  ) {}

  get persistent(): boolean {
    return this.path !== null;
  }

  /** Re-reads the file when it changed on disk (other bots may edit it by hand). */
  private refresh(): void {
    if (!this.path) return;
    if (!existsSync(this.path)) {
      this.data = { preamble: DEFAULT_PREAMBLE, entries: [] };
      this.loadedMtime = -1;
      return;
    }
    const st = statSync(this.path);
    if (!st.isFile()) throw new LexiconError("bad_lexicon_path", "lexicon is not a file", 500);
    if (st.size > LEXICON_MAX_BYTES) throw new LexiconError("lexicon_too_large", "lexicon file is too large", 500);
    if (st.mtimeMs === this.loadedMtime) return;
    this.data = parseLexicon(readFileSync(this.path, "utf8"));
    this.loadedMtime = st.mtimeMs;
  }

  entries(): LexiconEntry[] {
    this.refresh();
    return this.data.entries.map((e) => ({ ...e }));
  }

  private find(word: string): LexiconEntry | undefined {
    return this.data.entries.find((e) => sameWord(e.word, word));
  }

  private mutate<T>(fn: () => T, shouldWrite: (out: T) => boolean = () => true): Promise<T> {
    this.pendingMutations++;
    const run = this.chain.then(() => {
      try {
        this.refresh();
        const out = fn();
        if (this.path && shouldWrite(out)) {
          const text = formatLexicon(this.data);
          if (Buffer.byteLength(text) > LEXICON_MAX_BYTES) throw new LexiconError("lexicon_too_large", "lexicon would exceed the size limit");
          atomicWrite(this.path, text);
          this.loadedMtime = statSync(this.path).mtimeMs;
        }
        return out;
      } finally {
        this.pendingMutations--;
      }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  private word(raw: unknown): string {
    const w = cleanWord(raw);
    if (!w) throw new LexiconError("bad_word", "word is empty");
    return w;
  }

  /** "分からん" words: new ones are added as 知らない, known ones move back, counts go up. */
  addUnknown(words: string[], source: string): Promise<string[]> {
    const clean: string[] = [];
    for (const w of words.map((x) => cleanWord(x))) if (w && !clean.some((c) => sameWord(c, w))) clean.push(w);
    return this.mutate(() => {
      const touched: string[] = [];
      for (const w of clean) {
        const e = this.find(w);
        if (e) {
          e.count = Math.min(9999, e.count + 1);
          e.known = false;
        } else {
          if (this.data.entries.length >= LEXICON_MAX_ENTRIES) throw new LexiconError("lexicon_full", `lexicon has ${LEXICON_MAX_ENTRIES} words`);
          this.data.entries.push({ word: w, note: "", added: today(this.now()), count: 1, source: cleanWord(source) || "不明", known: false });
        }
        touched.push(w);
      }
      return touched;
    });
  }

  add(raw: string, note: string | undefined, known = false, source = "手動"): Promise<LexiconEntry> {
    return this.mutate(() => {
      const w = this.word(raw);
      const e = this.find(w);
      if (e) {
        e.known = known;
        if (note !== undefined && cleanNote(note)) e.note = cleanNote(note);
        return { ...e };
      }
      if (this.data.entries.length >= LEXICON_MAX_ENTRIES) throw new LexiconError("lexicon_full", `lexicon has ${LEXICON_MAX_ENTRIES} words`);
      const n: LexiconEntry = { word: w, note: cleanNote(note ?? ""), added: today(this.now()), count: 1, source: cleanWord(source) || "手動", known };
      this.data.entries.push(n);
      return { ...n };
    });
  }

  private edit(raw: string, fn: (e: LexiconEntry) => void): Promise<void> {
    return this.mutate(() => {
      const e = this.find(this.word(raw));
      if (!e) throw new LexiconError("unknown_word", "word is not in the lexicon", 404);
      fn(e);
    });
  }

  setKnown(word: string, known: boolean): Promise<void> {
    return this.edit(word, (e) => (e.known = known));
  }

  setNote(word: string, note: string): Promise<void> {
    return this.edit(word, (e) => (e.note = cleanNote(note)));
  }

  /**
   * Fills pending (empty) notes on existing entries only.
   * Never adds new words, never overwrites non-empty notes, and never alters `known`.
   * Avoids touching disk whenever no entry would change.
   */
  backfillNotes(terms: ReadonlyArray<{ word: string; note: string }>): Promise<{ updated: string[]; skipped: string[] }> {
    const batch: Array<{ word: string; note: string }> = [];
    for (const t of terms) {
      const w = cleanWord(t?.word);
      if (!w) continue;
      const cleaned = cleanNote(t?.note);
      const n = cleaned && !isPendingNote(cleaned) ? cleaned : "";
      const prev = batch.find((b) => sameWord(b.word, w));
      if (!prev) batch.push({ word: w, note: n });
      else if (!prev.note && n) prev.note = n;
    }
    if (batch.length === 0) return Promise.resolve({ updated: [], skipped: [] });

    const plan = () => {
      const updated: Array<{ entry: LexiconEntry; note: string }> = [];
      const skipped: string[] = [];
      for (const item of batch) {
        const e = this.find(item.word);
        if (!item.note || !e || e.note) {
          skipped.push(e ? e.word : item.word);
          continue;
        }
        updated.push({ entry: e, note: item.note });
      }
      return { updated, skipped };
    };

    if (this.pendingMutations === 0) {
      this.refresh();
      const preview = plan();
      if (preview.updated.length === 0) return Promise.resolve({ updated: [], skipped: preview.skipped });
    }

    return this.mutate(
      () => {
        const applied = plan();
        const updatedWords: string[] = [];
        for (const { entry, note } of applied.updated) {
          entry.note = note;
          updatedWords.push(entry.word);
        }
        return { updated: updatedWords, skipped: applied.skipped };
      },
      (r) => r.updated.length > 0,
    );
  }

  remove(raw: string): Promise<void> {
    return this.mutate(() => {
      const w = this.word(raw);
      const i = this.data.entries.findIndex((e) => sameWord(e.word, w));
      if (i < 0) throw new LexiconError("unknown_word", "word is not in the lexicon", 404);
      this.data.entries.splice(i, 1);
    });
  }
}
