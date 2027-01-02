// Buttons that show a glyph and no words (Item #817): the glyph and the name survive every path that rewrites a button.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { installMiniDom, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

const html = readFileSync(new URL("../../src/client/index.template.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../../src/client/styles/82-icon-only.css", import.meta.url), "utf8");
const tag = (id: string): string => html.match(new RegExp(`<(button|a)[^>]* id="${id}"[\\s\\S]*?</\\1>`))![0];

let dom: InstalledDom;
let i18n: typeof import("../../src/client/i18n");
let base: typeof import("../../src/client/sheets/base");
let icons: typeof import("../../src/client/icons");
const ja = (key: string): string | undefined => (i18n.JA as Record<string, string>)[key];
beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  i18n = await import("../../src/client/i18n");
  base = await import("../../src/client/sheets/base");
  icons = await import("../../src/client/icons");
  i18n.setLocale("ja", { persist: false });
});
afterAll(() => { i18n.resetLocaleForTests(); dom.restore(); });

describe("static markup", () => {
  const ids = ["drawerClose", "origClose", "clarifyClose", "historyClose", "lexClose", "chatTextDownload", "historyTextDownload", "fsRotate"];
  for (const id of ids) {
    test(`#${id}: one known glyph, no words, a title in both languages`, () => {
      const el = tag(id);
      expect(el.replace(/<[^>]+>/g, "").trim()).toBe("");
      expect(el).not.toMatch(/ data-i18n="/);
      const glyphs = [...el.matchAll(/data-icon="(\w+)"/g)];
      expect(glyphs.length).toBe(1);
      expect(Object.keys(icons.icons)).toContain(glyphs[0]![1]!);
      const title = el.match(/data-i18n-title="([^"]+)"/)![1]!;
      expect(ja(title)).toBe(el.match(/ title="([^"]+)"/)![1]!);
      const aria = el.match(/data-i18n-aria="([^"]+)"/)?.[1];
      if (aria) expect(ja(aria)).toBe(el.match(/ aria-label="([^"]+)"/)![1]!);
      else expect(el.startsWith("<a") || id === "fsRotate").toBe(true); // Set on opening: the file name, or which way up it is.
    });
  }
  test("the six copy buttons in settings: glyph, and a name that says what is copied", () => {
    const copies = [...html.matchAll(/<button[^>]* class="mcp-copy-btn icon-only"[\s\S]*?<\/button>/g)].map((m) => m[0]);
    expect(copies.length).toBe(6);
    for (const b of copies) {
      expect(b.replace(/<[^>]+>/g, "").trim()).toBe("");
      const name = ja(b.match(/data-copy-name="([^"]+)"/)![1]!)!;
      expect(name.length).toBeGreaterThan(0);
      expect(b).toContain(`aria-label="${i18n.JA["copy.named"].replace("{name}", name)}"`);
    }
  });
  test("わからん keeps its words", () => {
    expect(tag("openClarify")).toContain('data-i18n="dock.clarify"');
    expect(i18n.JA["dock.clarify"]).toBe("わからん");
    expect(i18n.EN["dock.clarify"]).toBe("Clarify");
  });
  test("each glyph is drawn from our own data, with the line of its own size", () => {
    const own: Record<string, string[]> = {
      ownClose: ["M5.5 5.5l13 13M18.5 5.5l-13 13"],
      ownExpand: ["M14 4.5h5.5V10M19.5 4.5l-6 6M10 19.5H4.5V14M4.5 19.5l6-6"],
      ownSave: ["M12 4v11M7.5 10.5L12 15l4.5-4.5", "M4.5 15.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2"],
      ownBack: ["M19.5 12H4.8M10.8 6l-6 6 6 6"],
      ownCopy: ["rect 9 9 10.5 10.5 2.5", "M5.6 15A2.2 2.2 0 0 1 4.5 13V6.7a2.2 2.2 0 0 1 2.2-2.2H13A2.2 2.2 0 0 1 15 5.6"],
      ownCheck: ["M5 12.5l4.6 4.6L19 7.4"],
      ownRotate: ["rect 3.5 3.5 7.5 12.5 2", "M14 13h4.5a2 2 0 0 1 2 2v3.5a2 2 0 0 1-2 2H9a2 2 0 0 1-1.7-1", "M14 4.5a4.5 4.5 0 0 1 4.3 4.7M16 7.3l2.3 2.2 2.2-2.3"],
    };
    expect(Object.keys(icons.icons).filter((k) => k.startsWith("own")).sort()).toEqual(Object.keys(own).sort());
    for (const [name, want] of Object.entries(own)) {
      const svg = icons.icon(name as keyof typeof icons.icons) as unknown as MiniElement;
      const parts = [...svg.querySelectorAll("path"), ...svg.querySelectorAll("rect")].map((e) => e.getAttribute("d") ?? `rect ${["x", "y", "width", "height", "rx"].map((a) => e.getAttribute(a)).join(" ")}`);
      expect(parts.sort()).toEqual([...want].sort());
      expect(["viewBox", "fill", "stroke", "aria-hidden"].map((a) => svg.getAttribute(a))).toEqual(["0 0 24 24", "none", "currentColor", "true"]);
    }
    expect(css).toMatch(/\.icon-only svg \{[^}]*width: 20px;[^}]*stroke-width: 1\.7;/);
    expect(css).toMatch(/\.icon-face svg \{ width: 18px; height: 18px; stroke-width: 1\.9; \}/);
    expect(css).toMatch(/#fs \.fs-pill\.icon-only svg \{ width: 22px; height: 22px; stroke-width: 1\.6; \}/);
  });
  test("the copy button beside a conversation's full title has no face of its own", () => {
    expect(css).toMatch(/#agentSessionSheet \.cs-pop-acts \.icon-only \{[^}]*background: none;/);
  });
  test("the buttons that were taken out left nothing behind", () => {
    for (const id of ["noteClear", "navRefresh", "editTheme"]) expect(html).not.toContain(`"${id}"`);
    for (const key of ["drawer.clearNote", "html.noteClear", "menu.edit", "media.compareExpand", "chat.clear", "chat.new", "dock.undo", "html.undo", "html.zoomReset"]) {
      expect(ja(key)).toBeUndefined();
      expect((i18n.EN as Record<string, string>)[key]).toBeUndefined();
    }
  });
  test("hover fills stay off touch screens", () => {
    expect(css.slice(0, css.indexOf("@media (hover: hover) and (pointer: fine)"))).not.toContain(":hover");
  });
});

describe("a sheet opened from settings", () => {
  function sheet(): { backdrop: HTMLElement; close: MiniElement } {
    const backdrop = document.createElement("div");
    const head = document.createElement("div");
    head.className = "dr-head";
    const close = document.createElement("button");
    close.id = "lexClose";
    close.dataset.i18nAria = "lex.close";
    close.dataset.i18nTitle = "drawer.close";
    close.append(icons.icon("ownClose"));
    head.append(close);
    backdrop.append(head);
    backdrop.hidden = true;
    document.body.append(backdrop);
    return { backdrop, close: close as unknown as MiniElement };
  }
  test("says 'Back to settings', then shows its glyph and its name again, even when opened twice", () => {
    const settings = document.createElement("div");
    document.body.append(settings);
    base.initSheets({ fx: { sheetOpen() {} } as never, drawerOpen: () => false });
    base.registerSheet(settings, "settings");
    const { backdrop, close } = sheet();
    base.showSheet(backdrop);
    base.showSheet(backdrop);
    expect(close.textContent).toBe("設定に戻る");
    expect(close.querySelectorAll("svg").length).toBe(1);
    expect(close.getAttribute("aria-label")).toBe("設定に戻る");
    base.hideSheet(backdrop);
    expect(close.querySelectorAll("svg").length).toBe(1);
    expect(close.textContent).toBe("");
    expect(close.getAttribute("aria-label")).toBe("辞書を閉じる");
    expect(close.title).toBe("閉じる");
    settings.hidden = true;
    base.showSheet(backdrop);
    expect(close.querySelectorAll("svg").length).toBe(1);
    expect(close.textContent).toBe("");
    base.hideSheet(backdrop);
  });
});

describe("a file shown as text", () => {
  test("the save link keeps its glyph and takes the name and address of the file now open, in the language now on", async () => {
    const { PlainTextPreviewController } = await import("../../src/client/chat-attachments");
    const mk = (name = "div") => { const el = document.createElement(name); document.body.append(el); return el; };
    const link = mk("a");
    link.append(icons.icon("ownSave"));
    const previewEl = mk();
    previewEl.hidden = true;
    const preview = new PlainTextPreviewController({
      previewEl, badgeEl: mk(), titleEl: mk(), bodyEl: mk(), downloadEl: link as HTMLAnchorElement, closeEl: mk("button"), getDemoText: () => "text",
    } as unknown as ConstructorParameters<typeof PlainTextPreviewController>[0]);
    const seen = () => [link.getAttribute("aria-label"), link.getAttribute("title"), link.getAttribute("download"), (link as unknown as MiniElement).querySelectorAll("svg").length, link.textContent];
    const open = (id: string, name: string) => preview.open({ id, name, kind: "text", mime: "text/plain", size: 4 } as Parameters<typeof preview.open>[0]);
    open("1".repeat(32), "a.txt");
    const first = link.getAttribute("href");
    expect(seen()).toEqual(["a.txt をダウンロード", "ダウンロード", "a.txt", 1, ""]);
    open("2".repeat(32), "b.md");
    expect(link.getAttribute("href")).not.toBe(first);
    expect(seen()).toEqual(["b.md をダウンロード", "ダウンロード", "b.md", 1, ""]);
    i18n.setLocale("en", { persist: false });
    document.dispatchEvent(new CustomEvent("swipedeck:locale"));
    expect(seen()).toEqual(["Download b.md", "Download", "b.md", 1, ""]);
    i18n.setLocale("ja", { persist: false });
    preview.close();
  });
});
