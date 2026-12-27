// Media of recently answered questions (Item #445): the answer history keeps the pictures, videos,
// PDFs and audio of the newest answered questions (union of newest global N and newest per-bot M),
// so the owner can look at them again.
//
// - Card media is served from the bot's own file (MediaRegistry, in memory, lost on restart and
//   evicted after 1024 entries), and nothing of it was kept for the history. Here, when an answer is
//   recorded, each media file of the card is copied into `<data dir>/history-media/` (0700 dir,
//   0600 files) under a fresh 128-bit random name `<32 hex><ext>` — never the bot's file name.
// - Retention: an answered question with media keeps its files when it is in the newest
//   HISTORY_MEDIA_KEEP_GLOBAL across all bots (default 10, `SWIPEDECK_HISTORY_MEDIA_KEEP_GLOBAL`)
//   OR in the newest HISTORY_MEDIA_KEEP for its bot (default 3, `SWIPEDECK_HISTORY_MEDIA_KEEP`).
//   Entries outside both sets are deleted from disk at once and leave a small "expired" marker so
//   the history row can say the media is gone instead of showing a broken picture. Total stored
//   entries and markers are bounded like the history (500), and total bytes are capped at 200 MiB.
// - Serving re-validates the id (32 hex), then lstat (no symlink), realpath and isInside(<store dir>)
//   before streaming. SVG keeps the same sandbox CSP as card media; the file is only ever an <img>.
// - Memory mode (`dir: null`: tests, memory-only servers) keeps the copied bytes in memory with the
//   same retention. The demo deck's sample media is static and public, so it is referenced, not copied.

import { envValue } from "./brand-env";
import { randomBytes } from "node:crypto";
import { chmodSync, constants as fsc, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import type { MediaAsset, MediaKind } from "../shared/types";
import { contentDispositionAttachment, downloadLengthHeader, isDownloadRequested } from "../shared/media-download";
import type { PdfRenderer } from "./pdf-render";
import { checkStatePath, isInside, MAX_MEDIA_FILE_BYTES, MEDIA_TYPES, parseRange, SECURITY_HEADERS } from "./security";

// ---- Retention settings (all in one place) ---------------------------------
/** Default number of answered questions per bot whose media is kept (`SWIPEDECK_HISTORY_MEDIA_KEEP`). */
export const HISTORY_MEDIA_KEEP_DEFAULT = 3;
/** Default number of newest answered questions across all bots whose media is kept (`SWIPEDECK_HISTORY_MEDIA_KEEP_GLOBAL`). */
export const HISTORY_MEDIA_KEEP_GLOBAL_DEFAULT = 10;
/**
 * Total bytes the kept copies may use, across every bot (disk, or memory in memory mode). Same idea
 * and value as the chat attachments' budget (CHAT_ATTACH_TOTAL_MAX_BYTES, 200 MiB): SWIPEDECK's own
 * copies in the data dir get a fixed budget, and the oldest go first when it is exceeded. One media
 * file may be up to MAX_MEDIA_FILE_BYTES (100 MiB), so the budget always fits at least two of the
 * largest files. Overridable per server (AppOptions.historyMediaTotalMaxBytes), like the chat one.
 */
export const HISTORY_MEDIA_TOTAL_MAX_BYTES = 200 * 1024 * 1024;
/**
 * Upper bound of the setting: the history list never shows more than 100 rows (HISTORY_LIMIT_MAX),
 * so media of older rows could not be reached anyway.
 */
export const HISTORY_MEDIA_KEEP_MAX = 100;
export const HISTORY_MEDIA_DIR_NAME = "history-media";
export const HISTORY_MEDIA_URL_PREFIX = "/api/history-media/";
export const HISTORY_MEDIA_ID_RE = /^[0-9a-f]{32}$/;
export const HISTORY_MEDIA_NAME_MAX = 200;
/** Static sample media of the demo deck (referenced, never copied). */
const SANDBOX_REF_RE = /^\/api\/sandbox-media\/[a-z0-9-]+$/;
const HISTORY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STORED_FILE_RE = /^[0-9a-f]{32}\.[a-z0-9]{1,5}$/;
const TMP_FILE_RE = /^\.(?:[0-9a-f]{32}\.[0-9a-f]{8}|idx-[0-9a-f]{12}\.json)\.tmp$/;
const KINDS: readonly MediaKind[] = ["image", "video", "svg", "animated-svg", "audio", "pdf", "file"];
const COPY_CHUNK = 1024 * 1024;
/** Entries and expired markers kept: the same bound as the answer history itself (HISTORY_KEEP in history.ts). */
const EXPIRED_MARKERS_MAX = 500;

/**
 * Newest first by answeredAt; equal times by history id (descending). The history list
 * (ProviderRegistry.historyItems) uses the same order, so "the newest N" is the same set in both.
 */
export function compareHistoryNewestFirst(a: { answeredAt: number; id?: string; historyId?: string }, b: { answeredAt: number; id?: string; historyId?: string }): number {
  if (a.answeredAt !== b.answeredAt) return b.answeredAt - a.answeredAt;
  const x = a.id ?? a.historyId ?? "";
  const y = b.id ?? b.historyId ?? "";
  return x < y ? 1 : x > y ? -1 : 0;
}

/** Same mapping as card-core's mediaKind (kept local: this module has no server-graph imports). */
function kindOf(mime: string): MediaKind {
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "image/svg+xml") return "svg";
  if (mime.startsWith("image/")) return "image";
  return "file";
}

/** Temp file + rename in the same directory, 0600 (like inbox.ts writeFileAtomic). */
function writeIndexAtomic(path: string, dir: string, data: string): void {
  const tmp = join(dir, `.idx-${randomBytes(6).toString("hex")}.json.tmp`);
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function parseHistoryMediaKeep(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isInteger(raw) && raw >= 0 && raw <= HISTORY_MEDIA_KEEP_MAX ? raw : null;
  if (typeof raw !== "string" || !/^\d{1,3}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n <= HISTORY_MEDIA_KEEP_MAX ? n : null;
}

/**
 * `SWIPEDECK_HISTORY_MEDIA_KEEP`: how many answered questions per bot keep their media (0 = none).
 * Anything that is not an integer in 0..HISTORY_MEDIA_KEEP_MAX is the default (3).
 */
export function resolveHistoryMediaKeep(raw: unknown = envValue("HISTORY_MEDIA_KEEP")): number {
  return parseHistoryMediaKeep(raw) ?? HISTORY_MEDIA_KEEP_DEFAULT;
}

/**
 * `SWIPEDECK_HISTORY_MEDIA_KEEP_GLOBAL`: how many newest answered questions across all bots keep
 * their media (0 = per-bot rule only). Kept entries are the union of newest `keepGlobal` overall
 * and newest `keep` per bot.
 * Backward compatibility: when `SWIPEDECK_HISTORY_MEDIA_KEEP=0` (or `keep: 0`) is set and
 * `SWIPEDECK_HISTORY_MEDIA_KEEP_GLOBAL` is unset, global retention resolves to 0 so media capture
 * stays completely disabled.
 */
export function resolveHistoryMediaKeepGlobal(
  raw: unknown = envValue("HISTORY_MEDIA_KEEP_GLOBAL"),
  perBotKeep?: number,
): number {
  const parsed = parseHistoryMediaKeep(raw);
  if (parsed !== null) return parsed;
  const botKeep = perBotKeep === undefined ? resolveHistoryMediaKeep() : perBotKeep;
  return botKeep === 0 ? 0 : HISTORY_MEDIA_KEEP_GLOBAL_DEFAULT;
}

/** Display-only name: one line, no control characters, bounded. Never used in a filesystem path. */
export function cleanMediaName(raw: unknown): string {
  const s = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "media";
  return s.length > HISTORY_MEDIA_NAME_MAX ? `${s.slice(0, HISTORY_MEDIA_NAME_MAX - 1)}…` : s;
}

/** Where one card media item can be read from at answer time. */
export type HistoryMediaSource =
  | { type: "file"; realPath: string; mime: string; size: number }
  | { type: "ref"; url: string };

interface StoredItem {
  id: string;
  name: string;
  mime: string;
  kind: MediaKind;
  /** Extension of the stored copy ("" for refs). */
  ext: string;
  size: number;
  aspect: number;
  /** Static demo url when the item is referenced instead of copied. */
  ref?: string;
}

interface StoredEntry {
  historyId: string;
  agent: string;
  answeredAt: number;
  items: StoredItem[];
}

interface ExpiredMarker {
  historyId: string;
  agent: string;
  answeredAt: number;
  count: number;
}

export interface HistoryMediaResolved {
  id: string;
  name: string;
  mime: string;
  kind: MediaKind;
  size: number;
  realPath: string | null;
  memoryBytes?: Uint8Array;
}

export interface HistoryMediaStoreOptions {
  /** Store directory; null = memory only. */
  dir: string | null;
  /** Answered questions per bot that keep media (default: resolveHistoryMediaKeep()). */
  keep?: number;
  /** Newest answered questions across all bots that keep media (default: resolveHistoryMediaKeepGlobal()). */
  keepGlobal?: number;
  /** Total bytes of kept copies across all bots (default HISTORY_MEDIA_TOTAL_MAX_BYTES). */
  totalMaxBytes?: number;
  maxBytes?: number;
  log?: (msg: string) => void;
}

/** What `GET /api/history` adds to a row. */
export interface HistoryMediaView {
  media?: MediaAsset[];
  mediaExpired?: number;
}

function validItem(r: unknown): r is StoredItem {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  if (typeof x.id !== "string" || !HISTORY_MEDIA_ID_RE.test(x.id)) return false;
  if (typeof x.name !== "string" || typeof x.mime !== "string" || !KINDS.includes(x.kind as MediaKind)) return false;
  if (typeof x.size !== "number" || !Number.isInteger(x.size) || x.size < 0) return false;
  if (typeof x.aspect !== "number" || !Number.isFinite(x.aspect) || x.aspect <= 0) return false;
  if (typeof x.ext !== "string") return false;
  if (x.ref !== undefined) return typeof x.ref === "string" && SANDBOX_REF_RE.test(x.ref) && x.ext === "";
  return /^\.[a-z0-9]{1,5}$/.test(x.ext) && MEDIA_TYPES[x.ext] === x.mime;
}

function validEntry(r: unknown): r is StoredEntry {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return (
    typeof x.historyId === "string" &&
    HISTORY_ID_RE.test(x.historyId) &&
    typeof x.agent === "string" &&
    typeof x.answeredAt === "number" &&
    Number.isFinite(x.answeredAt) &&
    Array.isArray(x.items)
  );
}

function validMarker(r: unknown): r is ExpiredMarker {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return (
    typeof x.historyId === "string" &&
    HISTORY_ID_RE.test(x.historyId) &&
    typeof x.agent === "string" &&
    typeof x.answeredAt === "number" &&
    Number.isFinite(x.answeredAt) &&
    typeof x.count === "number" &&
    Number.isInteger(x.count) &&
    x.count > 0
  );
}

export class HistoryMediaStore {
  readonly dir: string | null;
  readonly keep: number;
  readonly keepGlobal: number;
  readonly totalMaxBytes: number;
  private realDir: string | null = null;
  private readonly maxBytes: number;
  private readonly log: (msg: string) => void;
  /** historyId -> entry (only answers that still keep media). */
  private entries = new Map<string, StoredEntry>();
  /** historyId -> marker (answers whose media was removed by retention). Newest EXPIRED_MARKERS_MAX. */
  private expired = new Map<string, ExpiredMarker>();
  private memoryBytes = new Map<string, Uint8Array>();
  private inflight = new Set<Promise<void>>();

  constructor(opts: HistoryMediaStoreOptions) {
    this.keep = opts.keep === undefined ? resolveHistoryMediaKeep() : resolveHistoryMediaKeep(opts.keep);
    this.keepGlobal =
      opts.keepGlobal === undefined
        ? resolveHistoryMediaKeepGlobal(envValue("HISTORY_MEDIA_KEEP_GLOBAL"), this.keep)
        : resolveHistoryMediaKeepGlobal(opts.keepGlobal, this.keep);
    this.maxBytes = Math.max(1, Math.floor(opts.maxBytes ?? MAX_MEDIA_FILE_BYTES));
    this.totalMaxBytes = Math.max(1, Math.floor(opts.totalMaxBytes ?? HISTORY_MEDIA_TOTAL_MAX_BYTES));
    this.log = opts.log ?? (() => {});
    this.dir = opts.dir === null ? null : checkStatePath(opts.dir, "history media");
    if (this.dir) {
      this.ensureDir();
      this.load();
      this.sweepOrphans();
      // A lower keep setting (or budget) since the last run applies on start.
      this.enforceRetention(false);
      this.enforceBudget();
      this.persist();
    }
  }

  private ensureDir(): string {
    if (!this.dir) throw new Error("memory-only history media store");
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(this.dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error("history media directory is invalid");
    if ((st.mode & 0o077) !== 0) chmodSync(this.dir, 0o700);
    this.realDir = realpathSync(this.dir);
    return this.realDir;
  }

  /** Canonical path of a stored copy, or null when it is missing, a symlink or outside the store. */
  private safeStoredPath(item: StoredItem): string | null {
    if (item.ref || !this.realDir) return null;
    const candidate = join(this.realDir, `${item.id}${item.ext}`);
    try {
      const lst = lstatSync(candidate);
      if (lst.isSymbolicLink() || !lst.isFile()) return null;
      const real = realpathSync(candidate);
      if (!isInside(real, this.realDir)) return null;
      return real;
    } catch {
      return null;
    }
  }

  private load(): void {
    const idx = join(this.realDir!, "index.json");
    if (!existsSync(idx)) return;
    try {
      const st = lstatSync(idx);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error("index is not a regular file");
      const data = JSON.parse(readFileSync(idx, "utf8")) as { v?: unknown; entries?: unknown; expired?: unknown };
      if (data.v !== 1) throw new Error("unknown index version");
      for (const raw of Array.isArray(data.entries) ? data.entries : []) {
        if (!validEntry(raw)) continue;
        const valid = (raw.items as unknown[]).filter(validItem);
        const items = valid.filter((it) => it.ref || this.safeStoredPath(it) !== null);
        if (!items.length) {
          // Every copy is gone (deleted from outside): the row reads "expired", never silently empty.
          if (valid.length) this.expired.set(raw.historyId, { historyId: raw.historyId, agent: raw.agent, answeredAt: raw.answeredAt, count: valid.length });
          continue;
        }
        this.entries.set(raw.historyId, { historyId: raw.historyId, agent: raw.agent, answeredAt: raw.answeredAt, items: items.map((it) => ({ ...it, name: cleanMediaName(it.name) })) });
      }
      const markers = (Array.isArray(data.expired) ? data.expired : []).filter(validMarker).sort(compareHistoryNewestFirst).slice(0, EXPIRED_MARKERS_MAX);
      for (const m of markers) if (!this.entries.has(m.historyId) && !this.expired.has(m.historyId)) this.expired.set(m.historyId, { historyId: m.historyId, agent: m.agent, answeredAt: m.answeredAt, count: m.count });
    } catch (e) {
      this.log(`[history-media] index unreadable (${(e as Error).message.slice(0, 120)}); starting empty`);
      this.entries.clear();
      this.expired.clear();
    }
  }

  /** Deletes stored copies and temp files that no entry references (e.g. after a crash). Only our own names. */
  private sweepOrphans(): void {
    if (!this.realDir) return;
    const known = new Set<string>();
    for (const e of this.entries.values()) for (const it of e.items) if (!it.ref) known.add(`${it.id}${it.ext}`);
    let names: string[] = [];
    try {
      names = readdirSync(this.realDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!(STORED_FILE_RE.test(name) && !known.has(name)) && !TMP_FILE_RE.test(name)) continue;
      const p = join(this.realDir, name);
      try {
        const lst = lstatSync(p);
        if (lst.isSymbolicLink() || lst.isFile()) rmSync(p, { force: true });
      } catch {
        /* already gone */
      }
    }
  }

  private persist(): void {
    if (!this.realDir) return;
    try {
      const body = {
        v: 1,
        entries: [...this.entries.values()].sort(compareHistoryNewestFirst),
        expired: [...this.expired.values()].sort(compareHistoryNewestFirst),
      };
      writeIndexAtomic(join(this.realDir, "index.json"), this.realDir, JSON.stringify(body) + "\n");
    } catch (e) {
      this.log(`[history-media] index write failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  private removeItemFiles(entry: StoredEntry): void {
    for (const it of entry.items) {
      this.memoryBytes.delete(it.id);
      const real = this.safeStoredPath(it);
      if (real) {
        try {
          rmSync(real, { force: true });
        } catch {
          /* already gone */
        }
      }
    }
  }

  /**
   * Keeps the union of the newest `keepGlobal` entries overall and the newest `keep` entries per bot;
   * entries outside both sets lose their files and become markers. Across all bots, no more entries
   * than the history itself keeps rows (500) are ever stored.
   */
  private enforceRetention(save = true): void {
    const all = [...this.entries.values()].sort(compareHistoryNewestFirst);
    const keepIds = new Set<string>();
    for (let i = 0; i < Math.min(this.keepGlobal, all.length); i++) keepIds.add(all[i]!.historyId);
    if (this.keep > 0) {
      const perBot = new Map<string, number>();
      for (const e of all) {
        const seen = perBot.get(e.agent) ?? 0;
        if (seen < this.keep) {
          keepIds.add(e.historyId);
          perBot.set(e.agent, seen + 1);
        }
      }
    }
    const drop: StoredEntry[] = [];
    let keptCount = 0;
    for (const e of all) {
      if (keepIds.has(e.historyId) && keptCount < EXPIRED_MARKERS_MAX) {
        keptCount++;
      } else {
        drop.push(e);
      }
    }
    if (!drop.length) return;
    this.expire(drop);
    if (save) this.persist();
  }

  /** Deletes the copies of these entries and leaves an "expired" marker for each. */
  private expire(drop: readonly StoredEntry[], count?: (e: StoredEntry) => number): void {
    for (const e of drop) {
      this.removeItemFiles(e);
      this.entries.delete(e.historyId);
      this.expired.set(e.historyId, { historyId: e.historyId, agent: e.agent, answeredAt: e.answeredAt, count: count ? count(e) : e.items.length });
    }
    if (this.expired.size > EXPIRED_MARKERS_MAX) {
      const keepIds = new Set([...this.expired.values()].sort(compareHistoryNewestFirst).slice(0, EXPIRED_MARKERS_MAX).map((m) => m.historyId));
      for (const id of [...this.expired.keys()]) if (!keepIds.has(id)) this.expired.delete(id);
    }
  }

  /** Bytes the stored copies use (demo refs are not copies and count 0). */
  get totalBytes(): number {
    let sum = 0;
    for (const e of this.entries.values()) for (const it of e.items) if (!it.ref) sum += it.size;
    return sum;
  }

  /** Over the total budget: the oldest answers (across all bots) expire until the copies fit. */
  private enforceBudget(): void {
    let total = this.totalBytes;
    if (total <= this.totalMaxBytes) return;
    const oldestFirst = [...this.entries.values()].sort(compareHistoryNewestFirst).reverse();
    const drop: StoredEntry[] = [];
    for (const e of oldestFirst) {
      if (total <= this.totalMaxBytes) break;
      const bytes = e.items.reduce((n, it) => n + (it.ref ? 0 : it.size), 0);
      if (!bytes) continue;
      drop.push(e);
      total -= bytes;
    }
    this.expire(drop);
  }

  /** Copies one file into the store under a fresh random name. Returns the stored item, or null. */
  private async copyIn(src: { realPath: string; mime: string }, name: string, aspect: number): Promise<StoredItem | null> {
    const ext = extname(src.realPath).toLowerCase();
    const mime = MEDIA_TYPES[ext];
    if (!mime) return null;
    const id = randomBytes(16).toString("hex");
    const kind = kindOf(mime);
    // O_NOFOLLOW: a file swapped for a symlink after validation is refused.
    const fh = await open(src.realPath, fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0));
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > this.maxBytes) return null;
      if (!this.realDir) {
        const bytes = new Uint8Array(await fh.readFile());
        if (bytes.byteLength > this.maxBytes) return null;
        this.memoryBytes.set(id, bytes);
        return { id, name, mime, kind, ext, size: bytes.byteLength, aspect };
      }
      const realDir = this.ensureDir();
      const tmp = join(realDir, `.${id}.${randomBytes(4).toString("hex")}.tmp`);
      const target = join(realDir, `${id}${ext}`);
      const out = await open(tmp, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | (fsc.O_NOFOLLOW ?? 0), 0o600);
      let written = 0;
      try {
        const buf = Buffer.allocUnsafe(COPY_CHUNK);
        for (;;) {
          const { bytesRead } = await fh.read(buf, 0, COPY_CHUNK, null);
          if (bytesRead === 0) break;
          written += bytesRead;
          if (written > this.maxBytes) throw new Error("file grew past the media size limit");
          await out.write(buf, 0, bytesRead);
        }
        await out.chmod(0o600);
      } catch (e) {
        await out.close().catch(() => {});
        await rm(tmp, { force: true });
        throw e;
      }
      await out.close();
      await rename(tmp, target);
      return { id, name, mime, kind, ext, size: written, aspect };
    } finally {
      await fh.close().catch(() => {});
    }
  }

  /**
   * Keeps the media of one answered question (runs in the background; the answer never waits).
   * `sourceOf` maps a card media item to a validated file (or a static demo url); others are skipped.
   */
  capture(rec: { historyId: string; agent: string; answeredAt: number; media: readonly MediaAsset[] }, sourceOf: (asset: MediaAsset) => HistoryMediaSource | null): Promise<void> {
    if ((this.keep <= 0 && this.keepGlobal <= 0) || !rec.media.length || !HISTORY_ID_RE.test(rec.historyId) || this.entries.has(rec.historyId)) return Promise.resolve();
    const job = (async () => {
      const items: StoredItem[] = [];
      let entryBytes = 0;
      for (const asset of rec.media) {
        try {
          const src = sourceOf(asset);
          if (!src) continue;
          const name = cleanMediaName(asset.name);
          const aspect = typeof asset.aspect === "number" && Number.isFinite(asset.aspect) && asset.aspect > 0 ? asset.aspect : 16 / 9;
          if (src.type === "ref") {
            if (!SANDBOX_REF_RE.test(src.url)) continue;
            const mime = typeof asset.mime === "string" ? asset.mime.slice(0, 100) : "";
            items.push({ id: randomBytes(16).toString("hex"), name, mime, kind: KINDS.includes(asset.kind) ? asset.kind : "file", ext: "", size: Number.isInteger(asset.bytes) ? asset.bytes! : 0, aspect, ref: src.url });
            continue;
          }
          // One answer never takes more than the whole budget on its own.
          if (entryBytes + src.size > this.totalMaxBytes) continue;
          const stored = await this.copyIn(src, name, aspect);
          if (stored) {
            items.push(stored);
            entryBytes += stored.size;
          }
        } catch (e) {
          this.log(`[history-media] could not keep a media file: ${(e as Error).message.slice(0, 120)}`);
        }
      }
      if (!items.length) return;
      if (this.entries.has(rec.historyId)) {
        // A concurrent duplicate already stored this answer: drop our copies.
        this.removeItemFiles({ ...rec, items });
        return;
      }
      this.entries.set(rec.historyId, { historyId: rec.historyId, agent: rec.agent, answeredAt: rec.answeredAt, items });
      this.expired.delete(rec.historyId);
      this.enforceRetention(false);
      this.enforceBudget();
      this.persist();
    })();
    const tracked = job.catch((e) => this.log(`[history-media] capture failed: ${(e as Error).message.slice(0, 120)}`));
    this.inflight.add(tracked);
    void tracked.finally(() => this.inflight.delete(tracked));
    return tracked;
  }

  /** Resolves once every background capture started so far has finished (tests, shutdown). */
  async whenIdle(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  private publicAsset(it: StoredItem): MediaAsset {
    return {
      id: it.id,
      kind: it.kind,
      name: it.name,
      aspect: it.aspect,
      ...(it.mime ? { mime: it.mime } : {}),
      url: it.ref ?? `${HISTORY_MEDIA_URL_PREFIX}${it.id}`,
      ...(it.size > 0 ? { bytes: it.size } : {}),
    };
  }

  /** The kept media (or the expired count) of one history row. */
  view(historyId: string): HistoryMediaView {
    const e = this.entries.get(historyId);
    if (e) {
      // A copy deleted from outside while running is dropped here, so the row never offers a file
      // that would 404; when none is left the row reads "expired", like after a restart.
      const present = e.items.filter((it) => this.isPresent(it));
      if (present.length !== e.items.length) {
        const before = e.items.length;
        if (present.length) e.items = present;
        else this.expire([e], () => before);
        this.persist();
      }
      const kept = this.entries.get(historyId);
      if (kept) return { media: kept.items.map((it) => this.publicAsset(it)) };
    }
    const m = this.expired.get(historyId);
    return m ? { mediaExpired: m.count } : {};
  }

  private isPresent(it: StoredItem): boolean {
    if (it.ref) return true;
    if (!this.realDir) return this.memoryBytes.has(it.id);
    return this.safeStoredPath(it) !== null;
  }

  /** Adds `media` / `mediaExpired` to a history row (unchanged when there is nothing to add). */
  decorate<T extends { id: string }>(row: T): T & HistoryMediaView {
    const v = this.view(row.id);
    return v.media || v.mediaExpired ? { ...row, ...v } : row;
  }

  /** Re-validates the id and the stored copy before it is served. Refs are not served here. */
  resolve(id: string): HistoryMediaResolved | null {
    if (!HISTORY_MEDIA_ID_RE.test(id)) return null;
    for (const e of this.entries.values()) {
      const it = e.items.find((x) => x.id === id);
      if (!it || it.ref) continue;
      if (!this.realDir) {
        const bytes = this.memoryBytes.get(id);
        return bytes ? { id, name: it.name, mime: it.mime, kind: it.kind, size: bytes.byteLength, realPath: null, memoryBytes: bytes } : null;
      }
      const real = this.safeStoredPath(it);
      if (!real) return null;
      try {
        const st = statSync(real);
        if (!st.isFile()) return null;
        return { id, name: it.name, mime: it.mime, kind: it.kind, size: st.size, realPath: real };
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Number of answers that currently keep media (tests). */
  get size(): number {
    return this.entries.size;
  }
}

// ---------------------------------------------------------------------------
// HTTP: GET/HEAD /api/history-media/:id, /:id/pdf, /:id/pdf/page/:n
// ---------------------------------------------------------------------------

function failJson(status: number, code: string, error: string): Response {
  return new Response(JSON.stringify({ ok: false, code, error }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS },
  });
}

/** Routes one `/api/history-media/<rest>` request (same non-executing headers as card media). */
export async function serveHistoryMedia(rest: string, req: Request, url: URL, store: HistoryMediaStore, pdfRenderer: PdfRenderer): Promise<Response> {
  const pdfInfo = /^([0-9a-f]{32})\/pdf$/.exec(rest);
  const pdfPage = /^([0-9a-f]{32})\/pdf\/page\/([^/]+)$/.exec(rest);
  const id = pdfInfo?.[1] ?? pdfPage?.[1] ?? rest;
  const entry = store.resolve(id);
  if (!entry) return failJson(404, "not_found", "unknown or expired history media id");

  if (pdfInfo || pdfPage) {
    if (entry.kind !== "pdf") return failJson(404, "not_found", "not a pdf");
    if (pdfInfo) {
      const info = entry.realPath
        ? await pdfRenderer.getInfo(entry.realPath)
        : { ok: true as const, pages: 0, totalPages: 0, truncated: false, renderer: "none" as const };
      const body = JSON.stringify(info);
      const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=300", "Content-Length": String(Buffer.byteLength(body)), ...SECURITY_HEADERS };
      return new Response(req.method === "HEAD" ? null : body, { status: 200, headers });
    }
    const pageParam = pdfPage![2]!;
    if (!/^[1-9]\d{0,4}$/.test(pageParam)) return failJson(404, "not_found", "invalid pdf page number");
    if (!entry.realPath) return failJson(503, "none", "PDF renderer unavailable");
    const res = await pdfRenderer.renderPage(entry.realPath, Number(pageParam), url.searchParams.get("thumb") === "1" ? "thumb" : "full");
    if (!res.ok) return failJson(res.status, res.code, res.message);
    const headers = {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=600",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": "inline",
      "Content-Length": String(res.png.byteLength),
      ...SECURITY_HEADERS,
    };
    return new Response(req.method === "HEAD" ? null : res.png, { status: 200, headers });
  }

  const isPdf = entry.mime === "application/pdf";
  const download = isDownloadRequested(url);
  const headers: Record<string, string> = {
    "Content-Type": entry.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=600",
    "Content-Security-Policy": isPdf ? "default-src 'none'; object-src 'self'; frame-ancestors 'none'" : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    "Content-Disposition": download ? contentDispositionAttachment(entry.name, entry.mime) : "inline",
    ...SECURITY_HEADERS,
  };
  const range = parseRange(req.headers.get("range"), entry.size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${entry.size}` } });
  if (range) {
    const len = range.end - range.start + 1;
    const rangeHeaders = { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${entry.size}`, "Content-Length": String(len) };
    if (req.method === "HEAD") return new Response(null, { status: 206, headers: rangeHeaders });
    const body = entry.realPath ? Bun.file(entry.realPath).slice(range.start, range.end + 1) : (entry.memoryBytes ?? new Uint8Array(0)).slice(range.start, range.end + 1);
    return new Response(body, { status: 206, headers: rangeHeaders });
  }
  const fullHeaders = { ...headers, "Content-Length": String(entry.size), ...downloadLengthHeader(download, entry.size) };
  if (req.method === "HEAD") return new Response(null, { status: 200, headers: fullHeaders });
  if (entry.realPath) return new Response(Bun.file(entry.realPath), { headers: fullHeaders });
  return new Response(new Uint8Array(entry.memoryBytes ?? new Uint8Array(0)), { headers: fullHeaders });
}
