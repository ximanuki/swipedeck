// Unit tests for src/client/markdown.ts and renderOriginal Markdown integration.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Card } from "../../src/shared/types";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

let dom: InstalledDom;
let md: typeof import("../../src/client/markdown");
let cardView: typeof import("../../src/client/card-view");

beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  md = await import("../../src/client/markdown");
  cardView = await import("../../src/client/card-view");
});

afterAll(() => dom.restore());

function renderBlock(src: string): HTMLElement {
  const root = document.createElement("div");
  md.renderMarkdownBlock(root, src);
  return root;
}

function renderInline(src: string): HTMLElement {
  const root = document.createElement("span");
  md.renderMarkdownInline(root, src);
  return root;
}

describe("Markdown renderer — security invariants", () => {
  test("source never uses innerHTML, outerHTML, or insertAdjacentHTML", () => {
    const src = readFileSync(resolve(import.meta.dir, "../../src/client/markdown.ts"), "utf8");
    const stripped = src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(stripped).not.toMatch(/\binnerHTML\b/);
    expect(stripped).not.toMatch(/\bouterHTML\b/);
    expect(stripped).not.toMatch(/\binsertAdjacentHTML\b/);
  });

  test("XSS payloads render strictly as inert text nodes with zero injected elements", () => {
    const payloads = [
      '<script>alert("xss")</script>',
      '<img src=x onerror="alert(1)">',
      '<svg onload="alert(1)"><a href="javascript:alert(1)">x</a></svg>',
      "[click me](javascript:alert(1))",
      "[payload](data:text/html,<script>alert(1)</script>)",
      "[vb](vbscript:msgbox(1))",
      "[local](file:///etc/passwd)",
      "<javascript:alert(1)>",
    ].join("\n\n");
    const root = renderBlock(payloads);
    expect(root.querySelectorAll("script").length).toBe(0);
    expect(root.querySelectorAll("img").length).toBe(0);
    expect(root.querySelectorAll("svg").length).toBe(0);
    expect(root.querySelectorAll("a").length).toBe(0);
    expect(root.textContent).toContain('<script>alert("xss")</script>');
    expect(root.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(root.textContent).toContain("click me");
    expect(root.textContent).toContain("payload");
    expect(root.textContent).toContain("local");
  });
});

describe("Markdown renderer — block elements", () => {
  test("headings H1-H4 (and H5/H6 clamped to h4) with inline formatting", () => {
    const root = renderBlock("# タイトル **重要**\n\n## セクション\n\n### サブ\n\n#### 詳細 `CFG`\n\n##### 深層");
    const h1 = root.querySelector("h1.orig-md-h1")!;
    const h2 = root.querySelector("h2.orig-md-h2")!;
    const h3 = root.querySelector("h3.orig-md-h3")!;
    const h4s = root.querySelectorAll("h4.orig-md-h4");
    expect(h1).not.toBeNull();
    expect(h1.textContent).toBe("タイトル 重要");
    expect(h1.querySelector("strong")?.textContent).toBe("重要");
    expect(h2.textContent).toBe("セクション");
    expect(h3.textContent).toBe("サブ");
    expect(h4s.length).toBe(2);
    expect(h4s[0]!.querySelector("code.orig-md-code")?.textContent).toBe("CFG");
    expect(h4s[1]!.textContent).toBe("深層");
    expect(root.textContent).not.toContain("##");
  });

  test("nested lists: ordered list with 2-4 space indented unordered sub-items", () => {
    const src = [
      "1. **公開予定日**",
      "   - ステージング確認: `2026-05-01`",
      "   - 本番切替: [リリース手順](item:310)",
      "2. **環境変数**",
      "  - `CONTACT_HOSTS=example.com,www.example.com`",
      "    - サブ項目A",
      "    - サブ項目B",
    ].join("\n");
    const root = renderBlock(src);
    const ol = root.querySelector("ol.orig-md-ol")!;
    expect(ol).not.toBeNull();
    const topItems = ol.children;
    expect(topItems.length).toBe(2);
    expect(topItems[0]!.querySelector("strong")?.textContent).toBe("公開予定日");

    const subUl1 = topItems[0]!.querySelector("ul.orig-md-ul")!;
    expect(subUl1).not.toBeNull();
    expect(subUl1.children.length).toBe(2);
    expect(subUl1.children[0]!.querySelector("code.orig-md-code")?.textContent).toBe("2026-05-01");
    const ref = subUl1.children[1]!.querySelector(".orig-md-item-ref")!;
    expect(ref.querySelector(".orig-md-item-id")?.textContent).toBe("#310");
    expect(ref.querySelector(".orig-md-item-title")?.textContent).toBe("リリース手順");

    const subUl2 = topItems[1]!.querySelector("ul.orig-md-ul")!;
    expect(subUl2.children.length).toBe(1);
    const deepUl = subUl2.children[0]!.querySelector("ul.orig-md-ul")!;
    expect(deepUl.children.length).toBe(2);
    expect(deepUl.children[0]!.textContent).toBe("サブ項目A");
    expect(deepUl.children[1]!.textContent).toBe("サブ項目B");
  });

  test("ordered list preserves custom start number", () => {
    const root = renderBlock("3. 三番目\n4. 四番目");
    const ol = root.querySelector("ol.orig-md-ol")!;
    expect(ol.getAttribute("start")).toBe("3");
    expect(ol.children.length).toBe(2);
  });

  test("GFM table with alignments, inline code, and escaped pipes", () => {
    const src = [
      "| 項目 | 設定値 | 件数 |",
      "| :--- | :---: | ---: |",
      "| **KV** | `CONTACT_KV` | 12 |",
      "| パイプ | `a \\| b` と c\\|d | 3 |",
    ].join("\n");
    const root = renderBlock(src);
    const wrap = root.querySelector(".orig-md-table-wrap")!;
    expect(wrap).not.toBeNull();
    const ths = wrap.querySelectorAll<HTMLElement>("thead th");
    expect(ths.length).toBe(3);
    expect(ths[0]!.textContent).toBe("項目");
    expect(ths[1]!.style.textAlign).toBe("center");
    expect(ths[2]!.style.textAlign).toBe("right");
    const rows = wrap.querySelectorAll("tbody tr");
    expect(rows.length).toBe(2);
    expect(rows[0]!.querySelector("strong")?.textContent).toBe("KV");
    expect(rows[0]!.querySelector("code.orig-md-code")?.textContent).toBe("CONTACT_KV");
    expect(rows[1]!.querySelectorAll("td")[1]!.textContent).toContain("c|d");
  });

  test("fenced code blocks with and without language tag preserve raw text", () => {
    const src = [
      "```sql",
      "SELECT * FROM leads WHERE status = 'open';",
      "-- **not bold** <script>x</script>",
      "```",
      "",
      "~~~",
      "plain fence",
      "~~~",
    ].join("\n");
    const root = renderBlock(src);
    const langBadge = root.querySelector(".orig-md-code-lang")!;
    expect(langBadge.textContent).toBe("sql");
    const pres = root.querySelectorAll(".orig-md-pre");
    expect(pres.length).toBe(2);
    expect(pres[0]!.querySelector("code")?.textContent).toBe(
      "SELECT * FROM leads WHERE status = 'open';\n-- **not bold** <script>x</script>",
    );
    expect(pres[0]!.querySelectorAll("strong").length).toBe(0);
    expect(pres[0]!.querySelectorAll("script").length).toBe(0);
    expect(pres[1]!.querySelector("code")?.textContent).toBe("plain fence");
  });

  test("multi-line blockquotes merge cleanly and support inner formatting", () => {
    const src = [
      "> 注意: **本番反映**の前にステージングで再確認してください。",
      "> 参考: [チェックリスト](item:42)",
    ].join("\n");
    const root = renderBlock(src);
    const bq = root.querySelector("blockquote.orig-md-quote")!;
    expect(bq).not.toBeNull();
    expect(bq.querySelector("strong")?.textContent).toBe("本番反映");
    expect(bq.querySelector(".orig-md-item-id")?.textContent).toBe("#42");
  });

  test("horizontal rules render as <hr> and are not mistaken for lists", () => {
    const root = renderBlock("上\n\n---\n\n***\n\n___\n\n下");
    expect(root.querySelectorAll("hr.orig-md-hr").length).toBe(3);
    expect(root.querySelectorAll("ul").length).toBe(0);
  });

  test("empty, whitespace-only, and plain text inputs", () => {
    expect(renderBlock("").childNodes.length).toBe(0);
    expect(renderBlock("   \n\n  ").childNodes.length).toBe(0);

    const plain = renderBlock("通常の日本語テキストです。\n2行目もそのまま表示されます。\n\n別段落です。");
    const ps = plain.querySelectorAll("p.orig-md-p");
    expect(ps.length).toBe(2);
    expect(ps[0]!.querySelectorAll("br").length).toBe(1);
    expect(ps[0]!.textContent).toBe("通常の日本語テキストです。2行目もそのまま表示されます。");
    expect(ps[1]!.textContent).toBe("別段落です。");
  });
});

describe("Markdown renderer — inline edge cases", () => {
  test("inline code protects ** and _ and URLs inside backticks", () => {
    const el = renderInline("設定 `**RAW** _KEEP_ CONTACT_HOSTS=example.com,www.example.com` を確認");
    const code = el.querySelector("code.orig-md-code")!;
    expect(code.textContent).toBe("**RAW** _KEEP_ CONTACT_HOSTS=example.com,www.example.com");
    expect(el.querySelectorAll("strong").length).toBe(0);
    expect(el.querySelectorAll("em").length).toBe(0);
    expect(el.querySelectorAll("a").length).toBe(0);
  });

  test("intraword underscores and paths/globs/math are NEVER converted to <em>", () => {
    const samples = [
      "CONTACT_KV と OMISE_KV と 0001_leads.sql を確認",
      "CLARITY_ON=False および DEV_ALLOW_LOCAL=1 を設定",
      "パス /for/* と /api/* と *.ts と *.js を許可",
      "計算式 2 * 3 * 4 と 2*3*4 と単発の * はそのまま",
      "_private_helper_ は識別子なので変換しない",
    ];
    for (const s of samples) {
      const el = renderInline(s);
      expect(el.querySelectorAll("em").length).toBe(0);
      expect(el.textContent).toBe(s);
    }
  });

  test("valid bold, italic, strikethrough, and backslash escapes", () => {
    const el = renderInline("**太字** と *斜体* と _emphasis_ と ~~取消線~~ と \\*エスケープ\\* \\_生\\_ \\`tick\\`");
    expect(el.querySelector("strong")?.textContent).toBe("太字");
    const ems = el.querySelectorAll("em");
    expect(ems.length).toBe(2);
    expect(ems[0]!.textContent).toBe("斜体");
    expect(ems[1]!.textContent).toBe("emphasis");
    expect(el.querySelector("del.orig-md-del")?.textContent).toBe("取消線");
    expect(el.textContent).toContain("*エスケープ* _生_ `tick`");
  });

  test("Orca item link [タイトル](item:42) renders chip without raw syntax", () => {
    const el = renderInline("関連: [デプロイ確認](item:42) と [#99](item:99)");
    const refs = el.querySelectorAll(".orig-md-item-ref");
    expect(refs.length).toBe(2);
    expect(refs[0]!.getAttribute("data-item-id")).toBe("42");
    expect(refs[0]!.querySelector(".orig-md-item-id")?.textContent).toBe("#42");
    expect(refs[0]!.querySelector(".orig-md-item-title")?.textContent).toBe("デプロイ確認");
    expect(refs[1]!.querySelector(".orig-md-item-id")?.textContent).toBe("#99");
    expect(refs[1]!.querySelector(".orig-md-item-title")).toBeNull();
    expect(el.textContent).not.toContain("](item:");
  });

  test("Web links and bare URLs exclude trailing Japanese and ASCII punctuation", () => {
    const el = renderInline(
      "[仕様書](https://example.com/spec)（https://example.com/a）と https://example.com/b、確認は https://example.com/c。詳細(https://example.com/d)",
    );
    const links = el.querySelectorAll<HTMLAnchorElement>("a.orig-md-link");
    expect(links.length).toBe(5);
    expect(links[0]!.href).toBe("https://example.com/spec");
    expect(links[0]!.textContent).toBe("仕様書");
    expect(links[0]!.classList.contains("inline-link")).toBe(true);
    expect(links[0]!.target).toBe("_blank");
    expect(links[0]!.rel).toBe("noopener noreferrer");

    expect(links[1]!.href).toBe("https://example.com/a");
    expect(links[1]!.textContent).toBe("https://example.com/a");
    expect(links[2]!.href).toBe("https://example.com/b");
    expect(links[3]!.href).toBe("https://example.com/c");
    expect(links[4]!.href).toBe("https://example.com/d");
    expect(el.textContent).toContain("（https://example.com/a）");
    expect(el.textContent).toContain("https://example.com/b、");
    expect(el.textContent).toContain("https://example.com/c。");
    expect(el.textContent).toContain("(https://example.com/d)");
  });
});

describe("renderOriginal integration", () => {
  test("renders structured Markdown in Bot original text, doneMeans, and inline options", () => {
    const card: Card = {
      id: "orca:ReleaseBot:42",
      source: "live",
      botName: "ReleaseBot",
      itemNumber: 42,
      title: "リリース構成の確認",
      gist: "リリース構成",
      body: "",
      doneMeans: "- `0001_leads.sql` 適用済み\n- [疎通確認](item:43) 完了",
      mode: "dynamic",
      question: "`CONTACT_KV` の設定方針を選んでください",
      choices: {
        right: {
          kind: "reply",
          label: "**推奨案**: `CONTACT_KV` を本番へ反映",
          detail: "前提タスク [事前準備](item:41) の完了後に適用",
          recommended: true,
          replyIndex: 0,
        },
        left: {
          kind: "reply",
          label: "ステージングのみで保留",
          detail: "`DEV_ALLOW_LOCAL=1` のまま検証継続",
          recommended: false,
          replyIndex: 1,
        },
        up: null,
        down: null,
      },
      media: [],
      links: [],
      status: "needs_you",
      kind: "confirm",
      layers: {
        plain: true,
        decide: "`CONTACT_KV` の設定方針を選んでください",
        terms: [{ word: "CONTACT_KV", note: "**Key-Value** ストア（`0001_leads.sql` と連携）" }],
        original: [
          "## 変更サマリー",
          "",
          "1. **公開設定**",
          "   - 対象パス: `/for/*`",
          "   - 参照: [設計メモ](item:41)",
          "",
          "> `CLARITY_ON=False` のまま展開します。",
        ].join("\n"),
      },
      questions: [],
      risk: { irreversible: false, suspected: false },
    };

    const body = document.createElement("div");
    cardView.renderOriginal(body, card);

    const origText = body.querySelector('[data-testid="orig-text"]')!;
    expect(origText.classList.contains("orig-md")).toBe(true);
    expect(origText.querySelector("h2.orig-md-h2")?.textContent).toBe("変更サマリー");
    expect(origText.querySelector("ol.orig-md-ol ul.orig-md-ul")).not.toBeNull();
    expect(origText.querySelector(".orig-md-item-id")?.textContent).toBe("#41");
    expect(origText.querySelector("blockquote.orig-md-quote code.orig-md-code")?.textContent).toBe("CLARITY_ON=False");
    expect(origText.textContent).not.toContain("## ");
    expect(origText.textContent).not.toContain("**");
    expect(origText.textContent).not.toContain("](item:");

    const doneEl = body.querySelector('[data-testid="orig-done-means"]')!;
    expect(doneEl.querySelectorAll("ul.orig-md-ul li").length).toBe(2);
    expect(doneEl.querySelector("code.orig-md-code")?.textContent).toBe("0001_leads.sql");
    expect(doneEl.querySelector(".orig-md-item-id")?.textContent).toBe("#43");

    const optLabels = body.querySelectorAll(".or-opts .opt-label");
    expect(optLabels[0]!.querySelector("strong")?.textContent).toBe("推奨案");
    expect(optLabels[0]!.querySelector("code.orig-md-code")?.textContent).toBe("CONTACT_KV");
    expect(body.querySelector(".or-opts .orig-md-item-id")?.textContent).toBe("#41");
  });
});
