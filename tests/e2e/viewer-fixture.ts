// One card with every kind of attachment (photo, SVG, PDF, video, audio, a second photo, a long name and a
// PDF that cannot be shown), for the checks that go through the fullscreen viewer. Made-up data only.

import "../isolate-data-dir";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { resolveSandboxMedia } from "../../src/server/sandbox-media";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const PUBLIC = resolve(import.meta.dir, "../../public");
export const FILES = {
  photo: "現場の写真.png",
  svg: "検査の図面.svg",
  pdf: "設備の説明書.pdf",
  video: "現場の動き.mp4",
  audio: "担当の声メモ.wav",
  photo2: "直した後の写真.png",
  long: "とても長い名前の設計レビュー用の標本ファイルでどうやっても一行には収まらないもの_最終版.jpeg",
  longEn: "a-very-long-file-name-for-the-design-review-that-cannot-fit-on-one-line-of-a-phone_final-v2.png",
  badPdf: "開けない資料.pdf",
} as const;
export type FileKey = keyof typeof FILES;
export const indexOf = (key: FileKey): number => Object.keys(FILES).indexOf(key);

function twoPagePdf(): string {
  const page = (n: number) => `BT /F1 40 Tf 60 700 Td (PAGE ${n}) Tj ET 0.2 0.4 0.7 rg 60 200 400 300 re f`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    ...[5, 6].map((c) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${c} 0 R /Resources << /Font << /F1 7 0 R >> >> >>`),
    ...[1, 2].map((n) => `<< /Length ${page(n).length} >>\nstream\n${page(n)}\nendstream`),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const at = objects.map((o, i) => {
    const start = body.length;
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return start;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return `${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

/** `names`: other files on the card, all of them the same picture. */
export function startViewerServer(publicDir = PUBLIC, names: Record<string, string> = FILES): { base: string; stop: () => void } {
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-viewer-"));
  const sample = (key: string) => resolveSandboxMedia(key, PUBLIC)!.body;
  const bytes: Record<FileKey, string | Uint8Array> = {
    photo: sample("demo-screen-specimen"),
    svg: sample("specimen-grid"),
    pdf: twoPagePdf(),
    video: sample("demo-video"),
    audio: sample("demo-audio"),
    photo2: sample("specimen-contrast"),
    long: sample("specimen-contrast"),
    longEn: sample("specimen-contrast"),
    badPdf: "%PDF-1.4\nnothing in here\n%%EOF\n",
  };
  const files = Object.entries(names).map(([key, name], i) => {
    const path = join(tmp, `file-${i}.${/\.([a-z]\w+)$/i.exec(name)?.[1] ?? "png"}`);
    writeFileSync(path, bytes[key as FileKey] ?? bytes.photo);
    return { path, name };
  });
  const text = "点検で撮った写真と資料です。";
  const ask = { context: text, questions: [{ prompt: "この内容で進めてよいですか？", recommended: 0, options: [{ label: "進める" }, { label: "直してから" }] }] };
  const item = { number: 7, owner: { name: "点検係" }, title: "点検の写真と資料", status: "needs_you" };
  const runner: Runner = async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "b1", name: "点検係", paused: false, chats: { count: 1 } }] });
    if (args[0] === "bot" && args[1] === "chats") return ok({ chats: [] });
    if (args[2] === "list") return ok(args.includes("in-progress") ? { items: [], counts: {} } : { items: [{ ...item, question: { eventId: "e7" } }], counts: { needs_you: 1 } });
    if (args[2] === "show") return ok({ item, events: [{ id: "e7", kind: "comment", actor: { kind: "bot" }, data: { text, files, ask } }] });
    return ok({});
  };
  const { server } = startServer({
    host: "127.0.0.1", port: 0, providers: "orca", runner, liveEnabled: true, demoMode: false, ssePollMs: 30_000,
    historyStorePath: null, inboxStorePath: null, chatAttachmentsDir: null, lexiconPath: join(tmp, "LEXICON.md"), publicUrl: null,
    railPrefsPath: null, publicDir, allowedHosts: buildAllowedHosts(""), mediaPolicy: buildMediaPolicy({ roots: [tmp] }), log: () => {},
  });
  return {
    base: `http://127.0.0.1:${server.port}`,
    stop: () => {
      void server.stop(true);
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}

/** Opens the viewer on the card's first file, then goes to `key` by its thumbnail. */
export async function openViewerAt(page: Page, key: FileKey = "photo"): Promise<void> {
  await page.waitForSelector("[data-testid=card-media-open-0]", { state: "attached" });
  await page.locator("[data-testid=card-media-open-0]").evaluate((b) => (b as HTMLElement).click());
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible" });
  await goTo(page, key);
}

export async function goTo(page: Page, key: FileKey): Promise<void> {
  await page.locator(`[data-testid=fs-thumb-${indexOf(key)}]`).evaluate((b) => (b as HTMLElement).click());
  if (key === "pdf") await page.waitForFunction(() => /1\D+2/.test(document.getElementById("fsPdfPage")!.textContent ?? ""));
  if (key === "badPdf") await page.waitForSelector(".fs-pdf-fallback");
  await page.waitForTimeout(150);
}
