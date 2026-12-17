// Item #406 (owner's showcase on an Android phone): full-width punctuation side by side loses one
// blank half, and table cells get a content box that keeps short headings on one line.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installMiniDom, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

let dom: InstalledDom;
let md: typeof import("../../src/client/markdown");
beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  md = await import("../../src/client/markdown");
});
afterAll(() => dom.restore());

function render(src: string, chat = true): MiniElement {
  const root = document.createElement("div");
  md.renderMarkdownBlock(root, src, { chat });
  return root as unknown as MiniElement;
}
const marks = (root: MiniElement) =>
  root.querySelectorAll(".md-yaku-end, .md-yaku-start").map(s => [s.className, s.textContent]);

describe("full-width punctuation side by side", () => {
  test("a closing mark before a closing or middle mark loses its end half", () => {
    for (const chat of [true, false]) {
      const root = render("幅の広い表（横にスクロールします）：\n\n読みました」。", chat);
      // Before a comma or full stop (drawn at its box's left edge) the trim is the softer one.
      expect(marks(root)).toEqual([["md-yaku-end", "）"], ["md-yaku-end md-yaku-soft", "」"]]);
      expect(root.textContent).toBe("幅の広い表（横にスクロールします）：読みました」。");
    }
  });

  test("an opening mark after punctuation loses its start half, across bold", () => {
    const root = render("A 案で進めます。**（注）**本番は夜に反映します。**ポイント：**【結論】です。「（例）」");
    // "。「（例）」": each opening after a mark loses its start half, the inner closing its end half.
    expect(marks(root)).toEqual([
      ["md-yaku-start", "（"], ["md-yaku-start", "【"], ["md-yaku-start", "「"], ["md-yaku-start", "（"], ["md-yaku-end", "）"],
    ]);
    expect(root.querySelector("strong .md-yaku-start")?.textContent).toBe("（");
    expect(root.textContent).toBe("A 案で進めます。（注）本番は夜に反映します。ポイント：【結論】です。「（例）」");
  });

  test("single marks, code, separate blocks and half-width text are left alone", () => {
    expect(marks(render("括弧（だけ）の文。読点、句点。"))).toEqual([]);
    expect(marks(render("`）：` と\n\n```\n。（\n```"))).toEqual([]);
    expect(marks(render("- 一つ目。\n- （二つ目）"))).toEqual([]);
    expect(marks(render("(half): width"))).toEqual([]);
    // A line break inside a paragraph ends the run.
    expect(marks(render("終わり。  \n（次の行）"))).toEqual([]);
  });

  test("headings and table cells are trimmed too", () => {
    const root = render("## 見出し（例）：説明\n\n| 列 |\n|---|\n| 値（単位）： |");
    // In the heading the opening bracket after a letter loses its outer half as well (set tight,
    // as headings are with palt); in the cell only the pair "）：" is trimmed.
    expect(marks(root)).toEqual([["md-yaku-start", "（"], ["md-yaku-end", "）"], ["md-yaku-end", "）"]]);
  });

  test("a heading's brackets lose their outer half next to letters, never at its ends or by a space", () => {
    const root = render("# 装飾ショーケース（原文の表示テスト）\n\n### 1-1. 小見出し（H3）と「例」の話\n\n#### （始まり） 終わり");
    expect(marks(root)).toEqual([
      ["md-yaku-start", "（"],
      ["md-yaku-start", "（"], ["md-yaku-end", "）"], ["md-yaku-start", "「"], ["md-yaku-end", "」"],
    ]);
    // Body text keeps the full blank halves around a single bracket.
    expect(marks(render("装飾ショーケース（原文の表示テスト）です。"))).toEqual([]);
  });

  test("angle and curly brackets are left alone (their glyphs sit mid-box in some faces)", () => {
    expect(marks(render("〔角〕〈山〉《二重山》｛波｝。"))).toEqual([]);
  });
});

describe("table cells", () => {
  test("every header and body cell holds one content box; the text is unchanged", () => {
    const root = render("| 環境 | 備考 |\n|---|--:|\n| Android アプリ | Nothing Phone (2a) で確認予定 |");
    const cells = root.querySelectorAll("th, td");
    expect(cells.length).toBe(4);
    for (const cell of cells) {
      expect(cell.children.length).toBe(1);
      expect(cell.children[0]!.className).toBe("md-cell");
    }
    expect(cells.map(c => c.textContent)).toEqual(["環境", "備考", "Android アプリ", "Nothing Phone (2a) で確認予定"]);
    // Alignment stays on the cell; the box inherits it.
    expect((cells[3] as unknown as HTMLElement).style.textAlign).toBe("right");
  });
});

describe("the owner's showcase", () => {
  test("renders with no character lost and the punctuation pairs marked", () => {
    const src = readFileSync(join(import.meta.dir, "../e2e/fixtures/406-showcase.md"), "utf8");
    for (const chat of [true, false]) {
      const root = render(src, chat);
      const text = root.textContent ?? "";
      for (const piece of ["幅の広い表（横にスクロールします）：", "A 案で進めます。（注）本番は夜に反映します。", "Android アプリ", "iPhone ホーム画面"]) {
        expect(text).toContain(piece);
      }
      expect(marks(root)).toContainEqual(["md-yaku-end", "）"]);
      expect(marks(root)).toContainEqual(["md-yaku-start", "（"]);
    }
  });
});
