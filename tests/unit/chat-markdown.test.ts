import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installMiniDom, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

let dom: InstalledDom;
let bubble: typeof import("../../src/client/agent-dialog").bubble;
beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  ({ bubble } = await import("../../src/client/agent-dialog"));
});
afterAll(() => dom.restore());

function copy(text: string, role: "agent" | "owner" = "agent") {
  const row = bubble(
    { text, role, at: 1, status: "demo", id: "sample" },
    { onOpenMedia() {}, onOpenText() {} },
  );
  return row.querySelector(".thread-copy")!;
}

describe("Agent chat Markdown", () => {
  test("all six heading levels, paragraphs and single line breaks", () => {
    const levels = [1, 2, 3, 4, 5, 6];
    const body = copy([...levels.map(n => "#".repeat(n) + " 見出し" + n), "上\n下", "", "次"].join("\n"));
    expect(body.classList.contains("is-md")).toBe(true);
    for (const n of levels) expect(body.querySelector("h" + n)?.textContent).toBe("見出し" + n);
    expect(body.querySelectorAll("p")).toHaveLength(2);
    expect(body.querySelector("p")?.textContent).toBe("上\n下");
  });

  test("Japanese punctuation, padded bold, nested code and literal math", () => {
    const body = copy([
      "**「流れて終わる進行管理（フロー）」**と**「終わってもずっと残る知恵（ストック）」**",
      "**進行連絡票**は**`task` 型**です。** 「メモ」 **",
      "*斜体*と~~打消し~~",
      "3 * 4 と **未閉鎖",
    ].join("\n"));
    expect(Array.from(body.querySelectorAll("strong"), el => el.textContent)).toEqual([
      "「流れて終わる進行管理（フロー）」", "「終わってもずっと残る知恵（ストック）」",
      "進行連絡票", "task 型", "「メモ」",
    ]);
    expect(body.querySelector("strong code")?.textContent).toBe("task");
    expect(body.querySelector("em")?.textContent).toBe("斜体");
    expect(body.querySelector("del")?.textContent).toBe("打消し");
    expect(body.textContent).toContain("3 * 4 と **未閉鎖");
    expect(body.querySelector("ul")).toBeNull();
  });

  test("bold and code span a soft line break in paragraphs and list items", () => {
    const body = copy("**最初の行と\n次の行**のあと\n普通の行\n\n- **項目の\n  続き**です\n- `コード\n  の続き`");
    expect(Array.from(body.querySelectorAll("strong"), el => el.textContent)).toEqual(["最初の行と\n次の行", "項目の\n続き"]);
    expect(body.querySelector("p")?.textContent).toBe("最初の行と\n次の行のあと\n普通の行");
    expect(body.querySelector("li code")?.textContent).toBe("コード\nの続き");
    expect(body.textContent).not.toContain("**");
  });

  test("a bare URL on every line of a paragraph or list item becomes a link", () => {
    const body = copy([
      "URL:", "https://example.org/a", "See https://example.org/b.", "See (https://example.org/c)", "最後 https://example.org/d",
      "", "- https://example.org/e", "  続き https://example.org/f", "- **確認 https://example.org/g", "  お願いします**",
    ].join("\n"));
    const hrefs = Array.from(body.querySelectorAll("a"), a => a.href);
    expect(hrefs).toEqual(["a", "b", "c", "d", "e", "f", "g"].map(k => "https://example.org/" + k));
    expect(body.querySelector("strong a")?.getAttribute("href")).toBe("https://example.org/g");
    expect(body.querySelector("p")?.textContent).toBe("URL:\nhttps://example.org/a\nSee https://example.org/b.\nSee (https://example.org/c)\n最後 https://example.org/d");
  });

  test("a control character right after a bare URL still blocks the link, line breaks or not", () => {
    for (const ctl of ["\u0001", "\u0085", "\t", "\u007f"]) {
      const body = copy("前 https://example.org/x" + ctl + "bad\n次の行 https://example.org/y" + ctl + "z");
      expect(Array.from(body.querySelectorAll("a"), a => a.href)).toEqual([]);
    }
    expect(copy("https://example.org/%0a\nhttps://example.org/%c2%80").querySelectorAll("a")).toHaveLength(0);
  });

  test("exponent operators never pair into bold, while padded and intraword bold still do", () => {
    const strongs = (raw: string) => Array.from(copy(raw).querySelectorAll("strong"), el => el.textContent);
    expect(strongs("2 ** 3 と 4 ** 5")).toEqual([]);
    expect(strongs("2**10 と 3**20、f(x)**(n)")).toEqual([]);
    expect(strongs("2 ** 3\n4 ** 5")).toEqual([]);
    expect(copy("2 ** 3\n4 ** 5").textContent).toBe("2 ** 3\n4 ** 5");
    expect(strongs("x ** 2 と **太字**、** 「要点」 **、the**bold**word、**3件**")).toEqual(["太字", "「要点」", "bold", "3件"]);
  });

  test("bold edge cases next to Japanese punctuation, emoji, full-width spaces and cells", () => {
    const body = copy([
      "結論は、**重要**。（**注意**）です", "✅**完了**🎉と**✅ 完了**", "結果　**成功**　です、**　余白　**も",
      "これは__太字__です", "**「括弧」**の後と「**括弧**」の中", "コロン：**採用**、本当？**はい**",
      "| 項目 | 状態 |", "|---|---|", "| **A** | `ok` **済** |",
    ].join("\n"));
    expect(Array.from(body.querySelectorAll("strong"), el => el.textContent)).toEqual([
      "重要", "注意", "完了", "✅ 完了", "成功", "余白", "太字", "「括弧」", "括弧", "採用", "はい", "A", "済",
    ]);
    expect(body.textContent).not.toContain("**");
    expect(body.textContent).not.toContain("__");
  });

  test("nested lists, quote, rule and literal fenced code", () => {
    const body = copy("1. 確認\n   * ** 「共有」 **\n   - 記録\n\n> 大切なこと\n---\n```js\nconst s = '**a**';\n```");
    expect(body.querySelectorAll("ol ul li")).toHaveLength(2);
    expect(body.querySelector("li strong")?.textContent).toBe("「共有」");
    expect(body.querySelector("blockquote")?.textContent).toBe("大切なこと");
    expect(body.querySelector("hr")).not.toBeNull();
    expect(body.querySelector("pre code")?.textContent).toBe("const s = '**a**';");
    expect(body.querySelector(".orig-md-code-lang")?.textContent).toBe("js");
  });

  test("four columns, safe links, inert item references", () => {
    const body = copy([
      "| 区分 | 型 | 資料 | 参照 |", "|---|---|---|---|",
      "| **連絡** | `task` | [手順](https://example.org/doc) | [タイトル](item:123) |",
      "", "関連はitem:456。https://example.org と http://example.net/。 `item:789`",
    ].join("\n"));
    expect(body.querySelectorAll(".md-table-wrap th")).toHaveLength(4);
    expect(body.querySelectorAll("td")).toHaveLength(4);
    expect(body.querySelector("td strong")?.textContent).toBe("連絡");
    expect(body.querySelector("td code")?.textContent).toBe("task");
    expect(body.querySelector("td a")?.textContent).toBe("手順");
    const links = Array.from(body.querySelectorAll("a"));
    expect(links.map(el => el.href)).toEqual(["https://example.org/doc", "https://example.org/", "http://example.net/"]);
    for (const a of links) {
      expect(a.target).toBe("_blank");
      expect(a.rel).toBe("noopener noreferrer");
    }
    expect(Array.from(body.querySelectorAll(".orig-md-item-id"), el => el.textContent)).toEqual(["#123", "#456"]);
    expect(body.querySelector(".orig-md-item-title")?.textContent).toBe("タイトル");
    expect(body.querySelector("p code")?.textContent).toBe("item:789");
  });

  test("owner input stays verbatim with no element children", () => {
    const raw = "# 見出し\na * b * c\n**資料** [参照](item:123) <img src=x onerror=alert(1)>";
    const body = copy(raw, "owner");
    expect(body.textContent).toBe(raw);
    expect(body.children).toHaveLength(0);
    expect(body.classList.contains("is-md")).toBe(false);
  });

  test("no active tags, event attributes, local targets or unsafe links in any context", () => {
    const body = copy([
      "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "<svg onload=alert(1)>",
      "## <img src=x onerror=alert(1)>", "**<svg onload=alert(1)>**",
      "| 例 | 注意 |", "|---|---|", "| <script>alert(1)</script> | [x](javascript:alert(1)) |", "",
      "https://example.org/\u0085bad", "https://example.org/%c2%80",
      "javascript:alert(1)", "https://example.org/\u0001bad", "https://example.org/%0d%0a",
      ...[
        "https://example.org/\u0085bad", "https://example.org/%c2%80",
        "javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)", "file:///tmp/hidden.txt", "/tmp/hidden.txt", "//example.org",
        "javas%63ript:alert(1)", "%6aavascript%3Aalert(1)", "java\tscript:alert(1)",
        "ftp://example.org", "broken:https://example.org", "https://example.org/\tbad",
        "\thttps://example.org", "https://example.org/%250a", "https://example.org@evil.example",
      ].map(target => "[click](" + target + ")"),
    ].join("\n"));
    expect(body.querySelector("h2")?.textContent).toContain("<img");
    expect(body.querySelector("strong")?.textContent).toContain("<svg");
    expect(body.querySelector("td")?.textContent).toContain("<script>");
    expect(body.textContent).not.toContain("hidden.txt");
    function check(node: MiniElement) {
      expect(node.tagName).toMatch(/^(DIV|P|BR|H2|STRONG|TABLE|THEAD|TBODY|TR|TH|TD)$/);
      for (const attr of node.attrs.keys()) expect(attr).not.toMatch(/^(on|href|src|style)/i);
      node.children.forEach(check);
    }
    check(body as unknown as MiniElement);
  });
});

describe("Agent chat latest preview", () => {
  let renderChatPreview: typeof import("../../src/client/markdown").renderChatPreview;
  beforeAll(async () => {
    ({ renderChatPreview } = await import("../../src/client/markdown"));
  });
  function preview(raw: string) {
    const el = document.createElement("div") as unknown as HTMLElement;
    renderChatPreview(el, raw);
    return el as unknown as MiniElement;
  }
  const strongs = (el: MiniElement) => Array.from(el.querySelectorAll("strong"), s => s.textContent);

  test("bold, code, safe links and inert item chips on one flattened line", () => {
    const el = preview("完了しました。 - **公開版**: `npm test` も通過。 - **手元**: [整理](item:12) と [手順](https://example.org/doc)");
    expect(strongs(el)).toEqual(["公開版", "手元"]);
    expect(el.querySelector("code")?.textContent).toBe("npm test");
    expect(el.querySelector(".orig-md-item-id")?.textContent).toBe("#12");
    expect(Array.from(el.querySelectorAll("a"), a => a.href)).toEqual(["https://example.org/doc"]);
    expect(el.textContent).toBe("完了しました。 - 公開版: npm test も通過。 - 手元: #12整理 と 手順");
  });

  test("a cut at the end drops the dangling link, bold opener and code opener", () => {
    expect(preview("次は **[共有の手順の見直し](item:14").textContent).toBe("次は 共有の手順の見直し");
    expect(preview("最後に [参考資").textContent).toBe("最後に 参考資");
    expect(preview("採用（2件） 1. **").textContent).toBe("採用（2件） 1. ");
    expect(preview("結果：**`12 件`（約 3 分）").textContent).toBe("結果：12 件（約 3 分）");
    expect(preview("実行: `npm te").textContent).toBe("実行: npm te");
    expect(preview("[注意] と [補足]").textContent).toBe("[注意] と [補足]");
  });

  test("a cut at the start drops the orphan closer instead of mis-pairing the rest", () => {
    const el = preview("**（約 3 件） 2. **下書きだけ整理**（約 2 件） 3. **様子を見る**（何もしない）");
    expect(strongs(el)).toEqual(["下書きだけ整理", "様子を見る"]);
    expect(el.textContent).not.toContain("**");
    expect(preview("の見直し](item:14) を進めます").textContent).toBe("の見直し を進めます");
  });

  test("mid-line heading markers go, while operators, code and plain text stay", () => {
    expect(preview("まとめ ### 補足 本文 `a # b` C# と #12").textContent).toBe("まとめ  補足 本文 a # b C# と #12");
    expect(preview("2 ** 3 と 2**10 は演算です").textContent).toBe("2 ** 3 と 2**10 は演算です");
    expect(strongs(preview("2 ** 3 と 4 ** 5、2**10 と 3**20"))).toEqual([]);
    expect(preview("2 ** 3 と 4 ** 5、2**10 と 3**20").textContent).toBe("2 ** 3 と 4 ** 5、2**10 と 3**20");
    expect(strongs(preview("x ** 2 と **太字**"))).toEqual(["太字"]);
  });

  test("padded bold survives whole, and loses only its markers when cut", () => {
    expect(strongs(preview("まとめ ** 「要点」 **"))).toEqual(["「要点」"]);
    expect(strongs(preview("** 「要点」 ** と **次** の手順"))).toEqual(["「要点」", "次"]);
    const cut = preview("まとめ ** 「要点」");
    expect(strongs(cut)).toEqual([]);
    expect(cut.textContent).not.toContain("**");
    expect(cut.textContent).toContain("「要点」");
  });

  test("link cuts never reach into code spans", () => {
    expect(preview('コマンド: `grep "[" file.txt` を実行').querySelector("code")?.textContent).toBe('grep "[" file.txt');
    expect(preview("文字 `[` です").querySelector("code")?.textContent).toBe("[");
    expect(preview("例: `[a](b`").querySelector("code")?.textContent).toBe("[a](b");
    expect(preview("`a]b` と [手順の見直し](item:14").textContent).toBe("a]b と 手順の見直し");
    expect(preview("[`npm` の手順](item:1").textContent).toBe("npm の手順");
    expect(preview("`x](item:1)` の後").querySelector("code")?.textContent).toBe("x](item:1)");
  });

  test("never creates active tags, event attributes or unsafe links", () => {
    const el = preview("<img src=x onerror=alert(1)> **<svg onload=alert(1)>** [x](javascript:alert(1)) [y](file:///tmp/a) <javascript:alert(1)>");
    expect(el.querySelectorAll("a")).toHaveLength(0);
    function check(node: MiniElement) {
      expect(node.tagName).toMatch(/^(DIV|STRONG)$/);
      for (const attr of node.attrs.keys()) expect(attr).not.toMatch(/^(on|href|src|style)/i);
      node.children.forEach(check);
    }
    check(el);
    expect(el.textContent).not.toContain("/tmp/a");
  });
});

describe("Bold beside brackets and exponents (chat, card original and preview alike)", () => {
  let renderMarkdownBlock: typeof import("../../src/client/markdown").renderMarkdownBlock;
  let renderChatPreview: typeof import("../../src/client/markdown").renderChatPreview;
  beforeAll(async () => {
    ({ renderMarkdownBlock, renderChatPreview } = await import("../../src/client/markdown"));
  });
  const strongs = (el: MiniElement) => Array.from(el.querySelectorAll("strong"), s => s.textContent);
  function views(raw: string): [string, MiniElement][] {
    const card = document.createElement("div") as unknown as HTMLElement;
    renderMarkdownBlock(card, raw, { chat: false });
    const flat = document.createElement("div") as unknown as HTMLElement;
    renderChatPreview(flat, raw.replace(/\n/g, " "));
    return [
      ["chat", copy(raw) as unknown as MiniElement],
      ["card", card as unknown as MiniElement],
      ["preview", flat as unknown as MiniElement],
    ];
  }

  const boldCases: [string, string[], string][] = [
    ["**API**(v2) の変更点", ["API"], "API(v2) の変更点"],
    ["**URL**(https://example.org/doc) を確認", ["URL"], "URL(https://example.org/doc) を確認"],
    ["**PR #123**(draft) と **Issue #456**(open)", ["PR #123", "Issue #456"], "PR #123(draft) と Issue #456(open)"],
    ["**foo**(bar) and **baz**", ["foo", "baz"], "foo(bar) and baz"],
    ["まとめ ** API ** (2件)", ["API"], "まとめ API (2件)"],
    ["手順 ** foo ** 2件", ["foo"], "手順 foo 2件"],
    ["Result: ** foo ** done", ["foo"], "Result: foo done"],
    ["Result: ** foo ** and ** bar **", ["foo", "bar"], "Result: foo and bar"],
    ["**2件**、**3件**。", ["2件", "3件"], "2件、3件。"],
    ["**v2**（新版）と**v3**「次版」", ["v2", "v3"], "v2（新版）とv3「次版」"],
    ["v2**3つの改善**", ["3つの改善"], "v23つの改善"],
    ["x ** 2 と **太字**", ["太字"], "x ** 2 と 太字"],
  ];
  for (const [raw, bold, text] of boldCases) {
    test("bold closes before a bracket or word: " + raw, () => {
      for (const [where, el] of views(raw)) {
        expect([where, strongs(el)]).toEqual([where, bold]);
        expect([where, el.textContent]).toEqual([where, text]);
      }
    });
  }

  test("numbered steps with a bracket right after the bold", () => {
    for (const [where, el] of views("1. **Step 1**(準備)\n2. **Step 2**(実行)")) {
      expect([where, strongs(el)]).toEqual([where, ["Step 1", "Step 2"]]);
      expect([where, el.textContent?.includes("Step 1(準備)") && el.textContent?.includes("Step 2(実行)")]).toEqual([where, true]);
    }
  });

  const literalCases = [
    "2**10、3**20、4**30",
    "2**10（1024）と2**20（1048576）",
    "2**10と3**20は同じ形式",
    "10**-3 と 10**-6",
    "2**10、合計1024",
    "2**10です",
    "2**10（1024）",
    "2**3**4、完了",
    "2**10。次に3**20「指数」",
    "2 ** 3 と 4 ** 5",
  ];
  for (const raw of literalCases) {
    test("exponents keep every character: " + raw, () => {
      for (const [where, el] of views(raw)) {
        expect([where, strongs(el)]).toEqual([where, []]);
        expect([where, el.textContent]).toEqual([where, raw]);
      }
    });
  }

  test("a cut preview drops the orphan at the right end, never a real pair", () => {
    const p = (raw: string) => {
      const el = document.createElement("div") as unknown as HTMLElement;
      renderChatPreview(el, raw);
      return el as unknown as MiniElement;
    };
    expect(strongs(p("確認** 完了。 **要点** は **2件** です。"))).toEqual(["要点", "2件"]);
    expect(strongs(p("** 2. **下書き** 3. **確認**"))).toEqual(["下書き", "確認"]);
    expect(p("確認** 完了。 **要点** は **2件** です。").textContent).toBe("確認 完了。 要点 は 2件 です。");
    expect(p("2**10です **太字").textContent).toBe("2**10です 太字");
    expect(p("API**(v2) の変更点").textContent).toBe("API**(v2) の変更点");
  });

  test("preview leaves code, URLs, escapes and triple stars as written", () => {
    const p = (raw: string) => {
      const el = document.createElement("div") as unknown as HTMLElement;
      renderChatPreview(el, raw);
      return el as unknown as MiniElement;
    };
    expect(p("``foo ### bar ` baz``").querySelector("code")?.textContent).toBe("foo ### bar ` baz");
    const one = p("See https://example.org/a**b").querySelector("a")!;
    expect([one.getAttribute("href"), one.textContent]).toEqual(["https://example.org/a**b", "https://example.org/a**b"]);
    const two = p("See https://example.org/a**b**c").querySelector("a")!;
    expect([two.getAttribute("href"), two.textContent]).toEqual(["https://example.org/a**b**c", "https://example.org/a**b**c"]);
    expect(p("\\*\\*escaped\\*\\* と \\`tick\\`").textContent).toBe("**escaped** と `tick`");
    expect(p("前 *** 後").textContent).toBe("前 *** 後");
    expect(p("前 ***太字").textContent).toBe("前 ***太字");
  });
});
