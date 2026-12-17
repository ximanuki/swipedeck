// Item #406 polish: GFM task lists, the <details> fold, images as links, scroll frames, and a seeded
// fuzz over block syntax (no character lost, no unsafe element or attribute), on both render paths.
// SWIPEDECK_MD_FUZZ_N raises the fuzz count for a longer local run.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installMiniDom, MiniEvent, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

let dom: InstalledDom;
let md: typeof import("../../src/client/markdown");
let bubble: typeof import("../../src/client/agent-dialog").bubble;
beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  md = await import("../../src/client/markdown");
  ({ bubble } = await import("../../src/client/agent-dialog"));
});
afterAll(() => dom.restore());

function render(src: string, chat = true): MiniElement {
  const root = document.createElement("div");
  md.renderMarkdownBlock(root, src, { chat });
  return root as unknown as MiniElement;
}

describe("GFM task lists", () => {
  test("[x] and [ ] become checkbox looks without bullets or marker text", () => {
    for (const chat of [true, false]) {
      const root = render("- [x] 済んだ\n- [ ] まだ\n- [X] 大文字も\n* [ ] 星の箇条\n1. [x] 番号付き\n- 普通の項目", chat);
      const boxes = root.querySelectorAll(".md-task-box");
      expect(boxes.map(b => b.getAttribute("aria-checked"))).toEqual(["true", "false", "true", "false", "true"]);
      expect(boxes.every(b => b.getAttribute("role") === "checkbox" && b.getAttribute("aria-disabled") === "true")).toBe(true);
      expect(boxes.map(b => b.getAttribute("aria-label"))).toEqual(["済んだ", "まだ", "大文字も", "星の箇条", "番号付き"]);
      expect(root.querySelectorAll("li.md-task").map(li => li.textContent)).toEqual(["済んだ", "まだ", "大文字も", "星の箇条", "番号付き"]);
      expect(root.querySelectorAll("li").length).toBe(6);
      expect(root.querySelectorAll("li:not(.md-task)").map(li => li.textContent)).toEqual(["普通の項目"]);
      expect(root.querySelectorAll("input").length).toBe(0);
    }
  });

  test("inline Markdown in the label, nesting, and continuation lines", () => {
    const root = render("- [x] **太字**と `code`\n  続きの行\n  - [ ] 入れ子");
    const outer = root.querySelector("li.md-task")!;
    expect(outer.querySelector(".md-task-label strong")?.textContent).toBe("太字");
    expect(outer.querySelector(".md-task-label")?.textContent).toBe("太字と code\n続きの行");
    expect(outer.querySelector("ul li.md-task")?.dataset.checked).toBe("false");
  });

  test("not a task: no space, no text, other letters, or a link", () => {
    const root = render("- [x]詰めた\n- [ ]\n- [y] 別の字\n- [x](https://example.org) リンク\n- [ ] ");
    expect(root.querySelectorAll(".md-task-box").length).toBe(0);
    expect(root.querySelectorAll("li").map(li => li.textContent)).toEqual(["[x]詰めた", "[ ]", "[y] 別の字", "x リンク", "[ ]"]);
  });
});

describe("<details> fold", () => {
  test("multi-line form: summary and body through the Markdown renderer, closed, no attributes", () => {
    for (const chat of [true, false]) {
      const root = render([
        "前の段落",
        "<details open onclick=\"alert(1)\" style=\"color:red\">",
        "<summary class=x onmouseover=alert(1)>🎁 **開けたら** <b>成功</b></summary>",
        "",
        "中身は **Markdown** です",
        "",
        "- [x] リスト",
        "</details>",
        "後の段落",
      ].join("\n"), chat);
      const details = root.querySelectorAll("details");
      expect(details.length).toBe(1);
      const d = details[0]!;
      expect([...d.attrs.keys()]).toEqual(["class"]);
      expect(d.hasAttribute("open")).toBe(false);
      const summary = d.querySelector("summary")!;
      expect([...summary.attrs.keys()]).toEqual(["class"]);
      expect(summary.textContent).toBe("🎁 開けたら <b>成功</b>");
      expect(summary.querySelector("strong")?.textContent).toBe("開けたら");
      expect(summary.querySelector(".md-details-mark")?.getAttribute("aria-hidden")).toBe("true");
      const body = d.querySelector(".md-details-body")!;
      expect(body.querySelector("p strong")?.textContent).toBe("Markdown");
      expect(body.querySelector(".md-task-box")?.getAttribute("aria-checked")).toBe("true");
      expect(root.querySelectorAll("p").map(p => p.textContent)).toEqual(["前の段落", "中身は Markdown です", "後の段落"]);
      expect(root.querySelectorAll("b, script, img").length).toBe(0);
      expect(root.querySelectorAll("*").filter(el => [...el.attrs.keys()].some(k => k.startsWith("on") || k === "style")).length).toBe(0);
    }
  });

  test("one-line and same-line forms", () => {
    const one = render("<details><summary>題</summary>本文 **太字**</details>");
    expect(one.querySelector("summary")?.textContent).toBe("題");
    expect(one.querySelector(".md-details-body")?.textContent).toBe("本文 太字");
    const mixed = render("<details><summary>題</summary>\n\n本文\n\n</details>");
    expect(mixed.querySelector(".md-details-body p")?.textContent).toBe("本文");
    const tail = render("<details>\n<summary>題</summary>\n本文の最後</details>");
    expect(tail.querySelector(".md-details-body")?.textContent).toBe("本文の最後");
  });

  test("malformed forms stay text, character for character", () => {
    const cases = [
      "<details>\n<summary>閉じタグなし</summary>\n本文",
      "<details>\n本文だけ\n</details>",
      "<details>\n<summary></summary>\n空の題\n</details>",
      "<details>\n<summary>閉じない題\n</details>",
      "<detailsx>\n<summary>別のタグ</summary>\n</detailsx>",
      "<section>\n<summary>別のタグ</summary>\n</section>",
      "`<details><summary>コード</summary></details>`",
      "    <details><summary>字下げ 4</summary></details>",
    ];
    for (const src of cases) {
      const root = render(src);
      expect(root.querySelectorAll("details").length).toBe(0);
      expect(root.textContent.replace(/\s+/g, "")).toBe(src.replace(/`/g, "").replace(/\s+/g, ""));
    }
  });

  test("inside a fenced code block it is code; inside a quote it folds", () => {
    const fenced = render("```html\n<details>\n<summary>コード</summary>\n</details>\n```");
    expect(fenced.querySelectorAll("details").length).toBe(0);
    expect(fenced.querySelector("pre code")?.textContent).toBe("<details>\n<summary>コード</summary>\n</details>");
    const quoted = render("> <details>\n> <summary>引用の中</summary>\n> 本文\n> </details>");
    expect(quoted.querySelector("blockquote details summary")?.textContent).toBe("引用の中");
  });

  test("a fence inside the body does not steal the closing tag", () => {
    const root = render("<details>\n<summary>題</summary>\n\n```\n</details>\n```\n\n</details>");
    expect(root.querySelectorAll("details").length).toBe(1);
    expect(root.querySelector("details pre code")?.textContent).toBe("</details>");
  });

  test("nesting is shallow: two levels fold, the third stays text", () => {
    const src = [
      "<details><summary>一</summary>",
      "<details><summary>二</summary>",
      "<details><summary>三</summary>",
      "最深部",
      "</details>",
      "</details>",
      "</details>",
    ].join("\n");
    const root = render(src);
    expect(root.querySelectorAll("details").length).toBe(2);
    expect(root.querySelectorAll("summary").map(s => s.textContent)).toEqual(["一", "二"]);
    const inner = root.querySelectorAll("details")[1]!.querySelector(".md-details-body")!;
    expect(inner.textContent).toContain("<details><summary>三</summary>");
    expect(inner.textContent).toContain("最深部");
    expect(inner.textContent).toContain("</details>");
  });

  test("other HTML stays text", () => {
    const root = render("<div>箱</div>\n\n<b>太</b> <sup>2</sup> <sub>2</sub> <kbd>K</kbd>\n\n<summary>単独</summary>");
    expect(root.querySelectorAll("div, b, sup, sub, kbd, summary, details").length).toBe(0);
    expect(root.textContent).toBe("<div>箱</div><b>太</b> <sup>2</sup> <sub>2</sub> <kbd>K</kbd><summary>単独</summary>");
  });

  test("an unclosed opener costs O(n): many stray openers render fast", () => {
    const src = Array.from({ length: 4000 }, (_, i) => (i % 2 ? "<summary>題</summary>" : "<details>")).join("\n\n");
    const t0 = performance.now();
    const root = render(src);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(root.querySelectorAll("details").length).toBe(0);
  });
});

describe("images, footnotes and other syntax", () => {
  test("images never load: a safe target is a link, anything else is text", () => {
    for (const chat of [true, false]) {
      const root = render("![図](https://example.org/a.png) ![](https://example.org/b.png) ![悪](javascript:alert(1)) ![項目](item:3)", chat);
      expect(root.querySelectorAll("img").length).toBe(0);
      const links = root.querySelectorAll("a");
      expect(links.map(a => [a.textContent, a.getAttribute("href"), a.classList.contains("md-image-link")])).toEqual([
        ["図", "https://example.org/a.png", true],
        ["https://example.org/b.png", "https://example.org/b.png", true],
      ]);
      // A rejected target keeps only its label, as for any link; "!" before an item chip stays.
      expect(root.textContent).toBe("図 https://example.org/b.png !悪 !#3項目");
      expect(root.querySelector(".orig-md-item-ref")?.textContent).toBe("#3項目");
    }
  });

  test("an image link carries a picture mark named for screen readers, and no '!'", () => {
    const a = render("画像: ![ロゴ](https://example.org/logo.png)").querySelector("a.md-image-link")!;
    const mark = a.querySelector(".md-image-mark")!;
    expect(mark.className).toBe("md-image-mark");
    expect(mark.getAttribute("role")).toBe("img");
    expect(mark.getAttribute("aria-label")).toBe("画像");
    expect(a.textContent).toBe("ロゴ");
    expect(a.parentElement!.textContent).toBe("画像: ロゴ");
  });

  test("the picture mark and the label's first word sit in one span that never wraps apart", () => {
    for (const chat of [true, false]) {
      const root = render("見本 ![画面の例](https://example.org/a.png) と ![](https://example.org/b.png) と ![**太字**の図](https://example.org/c.png)", chat);
      const [first, bare, bold] = root.querySelectorAll("a.md-image-link");
      const lead = first!.firstElementChild!;
      expect(lead.className).toBe("md-image-lead");
      expect(lead.firstElementChild!.className).toBe("md-image-mark");
      expect(lead.textContent).toBe("画面");
      expect(first!.textContent).toBe("画面の例");
      // A bare URL label keeps its first word with the mark; the text stays whole.
      expect(bare!.firstElementChild!.className).toBe("md-image-lead");
      expect(bare!.textContent).toBe("https://example.org/b.png");
      // A label that starts with formatting keeps the mark as before.
      expect(bold!.firstElementChild!.className).toBe("md-image-mark");
      expect(bold!.textContent).toBe("太字の図");
    }
  });

  test("footnotes: superscript numbers in order of use, definitions listed at the end", () => {
    for (const chat of [true, false]) {
      const root = render([
        "先[^b]と後[^a]、もう一度[^b]。定義なし[^9]と[^注記]。",
        "",
        "[^a]: エー の **説明**",
        "[^b]: ビー の説明",
        "    続きの行",
        "[^c]: 参照されない定義",
        "[^a]: 二度目の定義は文字のまま",
        "",
        "```",
        "[^a]: コードの中はそのまま",
        "```",
      ].join("\n"), chat);
      const refs = root.querySelectorAll("sup.md-fn-ref");
      expect(refs.map(r => r.textContent)).toEqual(["1", "2", "1"]);
      expect(refs[0]!.getAttribute("aria-label")).toBe("脚注 1");
      expect(root.querySelector("p")!.textContent).toBe("先1と後2、もう一度1。定義なし[^9]と[^注記]。");
      const notes = root.querySelector(".md-footnotes")!;
      expect(root.children[root.children.length - 1]).toBe(notes);
      expect(notes.querySelectorAll("li").map(li => li.textContent)).toEqual([
        chat ? "ビー の説明\n続きの行" : "ビー の説明続きの行", "エー の 説明", "参照されない定義",
      ]);
      expect(notes.querySelector("li strong")?.textContent).toBe("説明");
      expect(root.textContent).toContain("[^a]: 二度目の定義は文字のまま");
      expect(root.querySelector("pre code")?.textContent).toBe("[^a]: コードの中はそのまま");
      // Labels never reach an attribute.
      expect(root.querySelectorAll("*").some(el => [...el.attrs.values()].some(v => /注記|\ba\b|\bb\b/.test(v)))).toBe(false);
    }
  });

  test("without definitions every reference stays as written; regex-like text stays", () => {
    const root = render("参照[^1]と [^a-z] と `[^2]` と \\[^3]");
    expect(root.textContent).toBe("参照[^1]と [^a-z] と [^2] と [^3]");
    expect(root.querySelectorAll("sup, .md-footnotes").length).toBe(0);
    const inline = document.createElement("span");
    md.renderMarkdownInline(inline, "選択肢[^1]");
    expect(inline.textContent).toBe("選択肢[^1]");
  });

  test("superscript and subscript stay as written; a lone ~ never pairs as strikethrough", () => {
    const root = render("10^2^ と H~2~O と ~単独~ と a~b と ~~本物~~");
    expect(root.textContent).toBe("10^2^ と H~2~O と ~単独~ と a~b と 本物");
    expect(root.querySelectorAll("del").map(d => d.textContent)).toEqual(["本物"]);
    expect(root.querySelectorAll("sup, sub").length).toBe(0);
  });

  test("an ordered list keeps its start number", () => {
    const ol = render("3. 三\n4. 四").querySelector("ol")!;
    expect(ol.getAttribute("start")).toBe("3");
  });
});

describe("scroll frames and wide replies", () => {
  test("code blocks and tables sit in a frame that reports overflow; a short first column is marked", () => {
    const root = render("```\nplain\n```\n\n```ts\nconst a = 1;\n```\n\n| 状態 | 説明 |\n|---|---|\n| 🟡 確認待ち | 長い説明 |");
    const frames = root.querySelectorAll(".md-scroll-frame");
    expect(frames.map(f => f.className)).toEqual([
      "orig-md-codeblock md-scroll-frame", "orig-md-codeblock md-scroll-frame", "md-scroll-frame md-table-frame",
    ]);
    expect(frames.every(f => f.dataset.overflow === "none")).toBe(true);
    expect(frames.map(f => f.querySelector(".md-scroll")?.tagName)).toEqual(["PRE", "PRE", "DIV"]);
    expect(frames[0]!.querySelector(".orig-md-code-lang")).toBeNull();
    expect(frames[1]!.querySelector(".orig-md-code-lang")?.textContent).toBe("ts");
    expect(root.querySelector("table")!.classList.contains("md-table-short-first")).toBe(true);
    const long = render("| 長い一列目の説明文がここに入ります | 値 |\n|---|---|\n| 短 | 1 |");
    expect(long.querySelector("table")!.classList.contains("md-table-short-first")).toBe(false);
  });

  test("every short column (a number, a status) is marked to fit its content; long ones keep their room", () => {
    for (const chat of [true, false]) {
      const root = render("| | 気づいた点 | どうするか | 件数 |\n|---|---|---|--:|\n| 1 | オーナー向けプッシュ通知の作り直し | 3 環境で同じ仕組みにします | 12 |\n| 5 | 同じ心臓部を 5 つの作業が同時にさわる | 順番に入れます | 3 |", chat);
      const short = root.querySelectorAll("tr").map(tr => tr.querySelectorAll("th,td").map(c => c.classList.contains("md-col-short")));
      expect(short).toEqual([[true, false, false, true], [true, false, false, true], [true, false, false, true]]);
      expect(root.querySelector("table")!.classList.contains("md-table-short-first")).toBe(true);
    }
    // One column has nothing to give room to.
    expect(render("| 値 |\n|---|\n| 1 |").querySelectorAll(".md-col-short").length).toBe(0);
  });

  test("the frame follows the scroller's position", () => {
    const root = render("```\n" + "x".repeat(400) + "\n```");
    const frame = root.querySelector(".md-scroll-frame")!;
    const pre = frame.querySelector("pre")!;
    pre.scrollWidth = 900;
    pre.clientWidth = 300;
    for (const [left, state] of [[0, "end"], [250, "both"], [600, "start"]] as const) {
      pre.scrollLeft = left;
      pre.dispatchEvent(new MiniEvent("scroll"));
      expect(frame.dataset.overflow).toBe(state);
    }
  });

  test("an agent reply with a table or code takes the full width; a fold alone and others keep their shape", () => {
    const row = (text: string) => bubble({ text, role: "agent", at: 1, status: "demo", id: "x" }, { onOpenMedia() {}, onOpenText() {} });
    expect(row("短い返事").classList.contains("is-wide")).toBe(false);
    expect(row("- [x] 済み").classList.contains("is-wide")).toBe(false);
    expect(row("```\ncode\n```").classList.contains("is-wide")).toBe(true);
    expect(row("| a | b |\n|---|---|\n| 1 | 2 |").classList.contains("is-wide")).toBe(true);
    expect(row("<details><summary>題</summary>本文</details>").classList.contains("is-wide")).toBe(false);
    expect(row("<details><summary>題</summary>\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n</details>").classList.contains("is-wide")).toBe(true);
    expect(bubble({ text: "```\ncode\n```", role: "owner", at: 1, status: "demo", id: "y" }, { onOpenMedia() {}, onOpenText() {} })
      .classList.contains("is-wide")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Seeded fuzz over block syntax
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Content characters are Japanese only and every markup token is ASCII, so the Japanese characters
// of the input must come out exactly, in order. Parentheses only appear inside whole link targets
// (a chat link drops a rejected target by design) and tables only whole (GFM drops excess cells).
const CONTENT = ["あ", "い", "う", "漢", "字", "、", "。", "「", "」", "（", "）", "：", "！", "【", "】"];
const MARKUP = [
  "\n", "\n", "\n\n", "\n\n", " ", " ", "  ", "- ", "* ", "1. ", "3. ", "# ", "## ", "#### ", "> ", "> > ",
  "- [x] ", "- [ ] ", "- [X] ", "[x] ", "[ ]", "```", "```ts", "~~~", "---", "***",
  "<details>", "<details open onclick=\"alert(1)\">", "</details>", "<summary>", "</summary>", "<summary x=1>",
  "<b>", "</b>", "<img src=x onerror=alert(1)>", "<script>alert(1)</script>", "<details><summary>",
  "**", "*", "_", "__", "~~", "~", "`", "``", "[", "]", "![", "[^1]", "[^1]: ", "\n[^1]: ", "\n[^a]: ", "[^a]", "[^x y]", "^", "\\",
  "(https://e.example/a)", "(javascript:alert(1))", "(item:7)", "(file:///tmp/x)", "https://e.example/b",
  "\n| あ | い |\n|---|---|\n| う | 漢 |\n", "\n| 左 | 右 |\n|:--|--:|\n| あ | い |\n",
];
const CONTENT_RE = /[あいう漢字、。「」（）：！【】]/g;
const TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "SPAN", "STRONG", "EM", "DEL", "CODE",
  "PRE", "DIV", "BLOCKQUOTE", "HR", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "A", "BR", "DETAILS", "SUMMARY", "SUP"]);
const ATTRS = /^(class|data-[a-z-]+|role|aria-(checked|disabled|label|hidden)|start|href|target|rel|title|style)$/;

function fuzzRun(rand: () => number, max: number): string {
  const n = 1 + Math.floor(rand() * max);
  let s = "";
  for (let k = 0; k < n; k++) {
    const pool = rand() < .45 ? CONTENT : MARKUP;
    s += pool[Math.floor(rand() * pool.length)]!;
  }
  return s;
}

/** Random runs, a third of them wrapped in a (possibly nested) fold so <details> is reached. */
function fuzzInput(rand: () => number): string {
  let s = fuzzRun(rand, 40);
  for (let depth = 0; depth < 3 && rand() < .35; depth++) {
    const sep = rand() < .5 ? "\n" : "";
    s = `${fuzzRun(rand, 6)}\n<details>${sep}<summary>${fuzzRun(rand, 6)}</summary>${sep}\n${s}\n</details>${sep}${fuzzRun(rand, 6)}`;
  }
  return s;
}

function audit(root: MiniElement, src: string): string | null {
  // Footnote definitions move to the end by design: then only the multiset must match.
  const moved = !!root.querySelector(".md-footnotes");
  const chars = (s: string) => (s.match(CONTENT_RE) ?? []);
  const want = chars(src);
  const got = chars(root.textContent);
  const same = moved ? [...want].sort().join("") === [...got].sort().join("") : want.join("") === got.join("");
  if (!same) return `text ${JSON.stringify(want.join(""))} -> ${JSON.stringify(got.join(""))}`;
  for (const el of root.querySelectorAll("*")) {
    if (!TAGS.has(el.tagName)) return "tag " + el.tagName;
    for (const [name, value] of el.attrs) {
      if (!ATTRS.test(name)) return "attr " + name;
      if (name === "href" && !value.startsWith("https://e.example/")) return "href " + value;
      if (name === "style" && !/^(left|center|right)$/.test(el.style.textAlign ?? "")) return "style";
    }
    if (el.tagName === "DETAILS" || el.tagName === "SUMMARY") {
      if ([...el.attrs.keys()].some(k => k !== "class")) return "details attrs";
    }
  }
  let deepest = 0;
  for (const d of root.querySelectorAll("details")) {
    let n = 0;
    for (let e: MiniElement | null = d; e; e = e.parentElement) if (e.tagName === "DETAILS") n++;
    deepest = Math.max(deepest, n);
  }
  if (deepest > 2) return "details depth " + deepest;
  return null;
}

describe("seeded fuzz: no character lost, nothing unsafe", () => {
  test("block Markdown with tasks, folds, images and tables on both render paths", () => {
    const perSeed = Number(process.env.SWIPEDECK_MD_FUZZ_N || 1500);
    let runs = 0, folds = 0, boxes = 0, trims = 0, slowest = 0;
    for (const seed of [406, 2026, 12_17]) {
      const rand = mulberry32(seed);
      for (let k = 0; k < perSeed; k++) {
        const src = fuzzInput(rand);
        for (const chat of [true, false]) {
          const t0 = performance.now();
          const root = render(src, chat);
          slowest = Math.max(slowest, performance.now() - t0);
          const problem = audit(root, src);
          if (problem) throw new Error(`${problem} (chat=${chat}) for ${JSON.stringify(src)}`);
          folds += root.querySelectorAll("details").length;
          boxes += root.querySelectorAll(".md-task-box").length;
          trims += root.querySelectorAll(".md-yaku-end, .md-yaku-start").length;
          runs++;
        }
        // A preview Orca cut anywhere: it ends with the ellipsis and its marks never trail it.
        const cutAt = Math.floor(rand() * (src.length + 1));
        const preview = document.createElement("div") as unknown as MiniElement;
        md.renderChatPreview(preview as unknown as HTMLElement, src.slice(0, cutAt).replace(/\n/g, " "), { cut: true });
        const shown = preview.textContent ?? "";
        if (shown && !/\u2026$/.test(shown)) throw new Error(`cut preview ${JSON.stringify(shown)} for ${JSON.stringify(src.slice(0, cutAt))}`);
        if (preview.querySelectorAll("script, img, iframe").length) throw new Error("cut preview element");
      }
    }
    // The fuzz must actually reach the new syntax, not only plain text.
    expect(folds).toBeGreaterThan(0);
    expect(boxes).toBeGreaterThan(0);
    expect(trims).toBeGreaterThan(0);
    console.log(`md fuzz: ${runs} renders, ${folds} folds, ${boxes} task boxes, ${trims} trimmed marks, slowest ${slowest.toFixed(1)}ms, 0 problems`);
  });
});
