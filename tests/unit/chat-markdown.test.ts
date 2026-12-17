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

  test("Japanese punctuation, nested code, literal math and space-padded markers", () => {
    const body = copy([
      "**「流れて終わる進行管理（フロー）」**と**「終わってもずっと残る知恵（ストック）」**",
      "**進行連絡票**は**`task` 型**です。** 「メモ」 **",
      "*斜体*と~~打消し~~",
      "3 * 4 と **未閉鎖",
    ].join("\n"));
    expect(Array.from(body.querySelectorAll("strong"), el => el.textContent)).toEqual([
      "「流れて終わる進行管理（フロー）」", "「終わってもずっと残る知恵（ストック）」",
      "進行連絡票", "task 型",
    ]);
    // A space just inside the markers is not bold (CommonMark); the markers stay as written.
    expect(body.textContent).toContain("** 「メモ」 **");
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

  test("exponents and space-padded `**` stay characters; `**` inside a word is bold", () => {
    const strongs = (raw: string) => Array.from(copy(raw).querySelectorAll("strong"), el => el.textContent);
    expect(strongs("2 ** 3 と 4 ** 5")).toEqual([]);
    expect(strongs("2**10 と 3**20、f(x)**(n)")).toEqual([]);
    expect(strongs("2 ** 3\n4 ** 5")).toEqual([]);
    expect(copy("2 ** 3\n4 ** 5").textContent).toBe("2 ** 3\n4 ** 5");
    expect(strongs("x ** 2 と **太字**、** 「要点」 **、**3件**")).toEqual(["太字", "3件"]);
    expect(copy("x ** 2 と **太字**、** 「要点」 **、**3件**").textContent)
      .toBe("x ** 2 と 太字、** 「要点」 **、3件");
    expect(strongs("x**2 と the**bold**word")).toEqual(["bold"]);
    expect(copy("x**2 と the**bold**word").textContent).toBe("x**2 と theboldword");
  });

  test("bold edge cases next to Japanese punctuation, emoji, full-width spaces and cells", () => {
    const body = copy([
      "結論は、**重要**。（**注意**）です", "✅**完了**🎉と**✅ 完了**", "結果　**成功**　です",
      "これは__太字__です", "**「括弧」**の後と「**括弧**」の中", "コロン：**採用**、本当？**はい**",
      "| 項目 | 状態 |", "|---|---|", "| **A** | `ok` **済** |",
    ].join("\n"));
    expect(Array.from(body.querySelectorAll("strong"), el => el.textContent)).toEqual([
      "重要", "注意", "完了", "✅ 完了", "成功", "太字", "「括弧」", "括弧", "採用", "はい", "A", "済",
    ]);
    expect(body.textContent).not.toContain("**");
    // Full-width spaces just inside the markers keep them as characters.
    const padded = copy("結果　**成功**　です、**　余白　**も");
    expect(Array.from(padded.querySelectorAll("strong"), el => el.textContent)).toEqual(["成功"]);
    expect(padded.textContent).toBe("結果　成功　です、**　余白　**も");
    expect(body.textContent).not.toContain("__");
  });

  test("nested lists, quote, rule and literal fenced code", () => {
    const body = copy("1. 確認\n   * ** 「共有」 **\n   - 記録\n\n> 大切なこと\n---\n```js\nconst s = '**a**';\n```");
    expect(body.querySelectorAll("ol ul li")).toHaveLength(2);
    expect(body.querySelector("li strong")).toBeNull();
    expect(body.querySelector("ol ul li")?.textContent).toBe("** 「共有」 **");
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
      // SPAN: a table cell's content box (class only).
      expect(node.tagName).toMatch(/^(DIV|P|BR|H2|STRONG|TABLE|THEAD|TBODY|TR|TH|TD|SPAN)$/);
      if (node.tagName === "SPAN") expect([...node.attrs.keys()]).toEqual(["class"]);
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

  test("bold, code, safe links and inert item chips on one flattened line; its list is a list again", () => {
    const el = preview("完了しました。 - **公開版**: `npm test` も通過。 - **手元**: [整理](item:12) と [手順](https://example.org/doc)");
    expect(strongs(el)).toEqual(["公開版", "手元"]);
    expect(el.querySelector("code")?.textContent).toBe("npm test");
    expect(el.querySelector(".orig-md-item-id")?.textContent).toBe("#12");
    expect(Array.from(el.querySelectorAll("a"), a => a.href)).toEqual(["https://example.org/doc"]);
    // Orca flattened the list into the line: its items are list items again, no "-" shows.
    expect(Array.from(el.querySelectorAll("li"), li => li.textContent)).toEqual(["公開版: npm test も通過。", "手元: #12整理 と 手順"]);
    expect(el.textContent).toBe("完了しました。公開版: npm test も通過。手元: #12整理 と 手順");
  });

  test("a cut at the end drops only a dangling link's syntax; a lone bold or code marker stays", () => {
    expect(preview("次は **[共有の手順の見直し](item:14").textContent).toBe("次は **共有の手順の見直し");
    expect(preview("最後に [参考資").textContent).toBe("最後に [参考資");
    // A list item made of a lone marker (whole, not cut) shows the marker, the "1." is a list again.
    expect(preview("採用（2件） 1. **").textContent).toBe("採用（2件）**");
    expect(preview("採用（2件） 1. **").querySelectorAll("ol li")).toHaveLength(1);
    expect(preview("結果：**`12 件`（約 3 分）").textContent).toBe("結果：**12 件（約 3 分）");
    expect(preview("実行: `npm te").textContent).toBe("実行: `npm te");
    expect(preview("[注意] と [補足]").textContent).toBe("[注意] と [補足]");
  });

  test("a cut at the start keeps the orphan closer as a character and pairs the rest", () => {
    const el = preview("**（約 3 件） 2. **下書きだけ整理**（約 2 件） 3. **様子を見る**（何もしない）");
    expect(strongs(el)).toEqual(["下書きだけ整理", "様子を見る"]);
    expect(el.textContent).toBe("**（約 3 件） 2. 下書きだけ整理（約 2 件） 3. 様子を見る（何もしない）");
    expect(preview("の見直し](item:14) を進めます").textContent).toBe("の見直し を進めます");
  });

  test("mid-line heading markers go, while operators, code and plain text stay", () => {
    // A mid-line heading starts its own line (its marker gone); a "#" in code or a word stays.
    const headed = preview("まとめ ### 補足 本文 `a # b` C# と #12");
    expect(headed.textContent).toBe("まとめ補足 本文 a # b C# と #12");
    expect(Array.from(headed.querySelectorAll("p"), p => p.textContent)).toEqual(["まとめ", "補足 本文 a # b C# と #12"]);
    expect(preview("2 ** 3 と 2**10 は演算です").textContent).toBe("2 ** 3 と 2**10 は演算です");
    expect(strongs(preview("2 ** 3 と 4 ** 5、2**10 と 3**20"))).toEqual([]);
    expect(preview("2 ** 3 と 4 ** 5、2**10 と 3**20").textContent).toBe("2 ** 3 と 4 ** 5、2**10 と 3**20");
    expect(strongs(preview("x ** 2 と **太字**"))).toEqual(["太字"]);
    expect(preview("記号 # はコメント、C# と #12").textContent).toBe("記号 # はコメント、C# と #12");
    expect(preview("コマンド `arr[0").textContent).toBe("コマンド `arr[0");
  });

  test("space-padded markers stay characters, whole or cut", () => {
    expect(strongs(preview("まとめ ** 「要点」 **"))).toEqual([]);
    expect(preview("まとめ ** 「要点」 **").textContent).toBe("まとめ ** 「要点」 **");
    expect(strongs(preview("** 「要点」 ** と **次** の手順"))).toEqual(["次"]);
    expect(preview("まとめ ** 「要点」").textContent).toBe("まとめ ** 「要点」");
  });

  test("a carriage return is a line break, so a URL before it still links", () => {
    const el = preview("https://example.org/a\rhttps://example.org/b");
    expect(Array.from(el.querySelectorAll("a"), a => a.getAttribute("href"))).toEqual(["https://example.org/a", "https://example.org/b"]);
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

describe("Bold rules shared by chat, card original and preview", () => {
  let renderMarkdownBlock: typeof import("../../src/client/markdown").renderMarkdownBlock;
  let renderChatPreview: typeof import("../../src/client/markdown").renderChatPreview;
  beforeAll(async () => {
    ({ renderMarkdownBlock, renderChatPreview } = await import("../../src/client/markdown"));
  });
  const strongs = (el: MiniElement) => Array.from(el.querySelectorAll("strong"), s => s.textContent);
  function card(raw: string) {
    const el = document.createElement("div") as unknown as HTMLElement;
    renderMarkdownBlock(el, raw, { chat: false });
    return el as unknown as MiniElement;
  }
  function preview(raw: string) {
    const el = document.createElement("div") as unknown as HTMLElement;
    renderChatPreview(el, raw);
    return el as unknown as MiniElement;
  }
  /** The chat bubble, the card original and the flattened one-line preview of `raw`. */
  function views(raw: string): [string, MiniElement][] {
    return [["chat", copy(raw) as unknown as MiniElement], ["card", card(raw)], ["preview", preview(raw.replace(/\n/g, " "))]];
  }

  // [source, bold texts, visible text]
  const boldCases: [string, string[], string][] = [
    // An exponent next to real bold on the same line (R3)
    ["2**10 と **太字**", ["太字"], "2**10 と 太字"],
    ["合計 2**10 = **1024** です", ["1024"], "合計 2**10 = 1024 です"],
    ["2**10は**重要**です", ["重要"], "2**10は重要です"],
    ["2**10です、**重要**", ["重要"], "2**10です、重要"],
    ["x**2 と **太字**", ["太字"], "x**2 と 太字"],
    ["10**-3 の精度で **完了**", ["完了"], "10**-3 の精度で 完了"],
    ["2**3**4 と **完了**", ["完了"], "2**3**4 と 完了"],
    ["2**10 + 3**20 = **結果**", ["結果"], "2**10 + 3**20 = 結果"],
    ["2**10 = 1024 (**重要**)", ["重要"], "2**10 = 1024 (重要)"],
    ["f(x)**(n) と **答え**", ["答え"], "f(x)**(n) と 答え"],
    ["(a+b)**2 と **展開**", ["展開"], "(a+b)**2 と 展開"],
    ["**重要** な値は 2**10 です", ["重要"], "重要 な値は 2**10 です"],
    ["**答え**は2**10です", ["答え"], "答えは2**10です"],
    ["**結果** = 2**10 + 3**20", ["結果"], "結果 = 2**10 + 3**20"],
    ["**重要** と x**2 です", ["重要"], "重要 と x**2 です"],
    ["**重要** と 10**-3 です", ["重要"], "重要 と 10**-3 です"],
    ["**手順** 1. **準備** 2. 2**10 確認", ["手順", "準備"], "手順 1. 準備 2. 2**10 確認"],
    ["**重要** と a**b です", ["重要"], "重要 と a**b です"],
    ["PI**(v2) の **次**", ["次"], "PI**(v2) の 次"],
    // Exponents followed by Japanese punctuation and brackets, with bold
    ["2**10、**重要**。", ["重要"], "2**10、重要。"],
    ["2**10（**1024**）", ["1024"], "2**10（1024）"],
    ["「2**10」と**確認**", ["確認"], "「2**10」と確認"],
    // Triple and quadruple stars follow CommonMark and never take the next bold
    ["**重要** と 前 *** 後", ["重要"], "重要 と 前 *** 後"],
    ["前 *** 後 **太字**", ["太字"], "前 *** 後 太字"],
    ["**** と **太字**", ["太字"], "**** と 太字"],
    ["***強調斜体*** と **太字**", ["強調斜体", "太字"], "強調斜体 と 太字"],
    ["***太字** と後", ["太字"], "*太字 と後"],
    // A marker whose partner is missing stays; the rest still pairs
    ["確認** 完了。 **要点** は **未完", ["要点"], "確認** 完了。 要点 は **未完"],
    ["未完** 前 **太字** 後 **未完2", ["太字"], "未完** 前 太字 後 **未完2"],
    ["確認** 完了。 **要点** は **2件** です。", ["要点", "2件"], "確認** 完了。 要点 は 2件 です。"],
    ["** 2. **下書き** 3. **確認**", ["下書き", "確認"], "** 2. 下書き 3. 確認"],
    ["**設定** は f(**kwargs) です", ["設定"], "設定 は f(**kwargs) です"],
    ["**対象** は src/**/*.ts です", ["対象"], "対象 は src/**/*.ts です"],
    // Bold closing right before a bracket, word or Japanese punctuation (R2 and earlier)
    ["**API**(v2) の変更点", ["API"], "API(v2) の変更点"],
    ["**PR #123**(draft) と **Issue #456**(open)", ["PR #123", "Issue #456"], "PR #123(draft) と Issue #456(open)"],
    ["**foo**(bar) and **baz**", ["foo", "baz"], "foo(bar) and baz"],
    ["**3件**を処理", ["3件"], "3件を処理"],
    ["**「要点」**と", ["「要点」"], "「要点」と"],
    ["これは**「重要」**です", ["「重要」"], "これは「重要」です"],
    ["**2件**、**3件**。", ["2件", "3件"], "2件、3件。"],
    ["**v2**（新版）と**v3**「次版」", ["v2", "v3"], "v2（新版）とv3「次版」"],
    ["x ** 2 と **太字**", ["太字"], "x ** 2 と 太字"],
    // Full-width punctuation or a bracket just inside the markers needs no boundary outside (R4 P1-1)
    ["**結論：**A案を推奨します", ["結論："], "結論：A案を推奨します"],
    ["**原因：**API のタイムアウト", ["原因："], "原因：API のタイムアウト"],
    ["**対応：**PR #123 で修正", ["対応："], "対応：PR #123 で修正"],
    ["**メリット：**Bun が速い", ["メリット："], "メリット：Bun が速い"],
    ["**「推奨」**A案", ["「推奨」"], "「推奨」A案"],
    ["**（注）**URL は後述", ["（注）"], "（注）URL は後述"],
    ["API**「推奨」**です", ["「推奨」"], "API「推奨」です"],
    ["**重要！**OK と **確認？**Yes", ["重要！", "確認？"], "重要！OK と 確認？Yes"],
    ["**手順：**https://example.org/a", ["手順："], "手順：https://example.org/a"],
    ["**注意、**v2 から", ["注意、"], "注意、v2 から"],
    // ...but such a run never wraps punctuation alone, so a stray space-padded pair before it is harmless
    ["** 要点 **、**3件**", ["3件"], "** 要点 **、3件"],
    ["** 要点 **：**A案**です", ["A案"], "** 要点 **：A案です"],
    // `**` inside an ASCII word is bold, as in CommonMark (R4 P2-1)
    ["**10**GB の容量", ["10"], "10GB の容量"],
    ["**API**s を追加", ["API"], "APIs を追加"],
    ["foo**bar**", ["bar"], "foobar"],
    ["**foo**bar と **100**ms 短縮", ["foo", "100"], "foobar と 100ms 短縮"],
    ["the**bold**word", ["bold"], "theboldword"],
    ["**a**b**c**", ["a", "c"], "abc"],
    // An exponent after a closing parenthesis stays a character; the bold after it still pairs (R4 P2-2)
    ["f(x)**2は**二乗**", ["二乗"], "f(x)**2は二乗"],
    ["(a+b)**2は**展開**です", ["展開"], "(a+b)**2は展開です"],
    ["a[1]**2 と **太字**", ["太字"], "a[1]**2 と 太字"],
    // `**` around punctuation alone right after an ASCII word is a separator: it never pairs with a
    // far-off run, so the bold later in the paragraph stays on its own words (R5 P1-1)
    ["Step**：** 説明します。**重要**", ["重要"], "Step**：** 説明します。重要"],
    ["A**：**B、**太字**", ["太字"], "A**：**B、太字"],
    ["Note**：**以下を確認。**必須**です", ["必須"], "Note**：**以下を確認。必須です"],
    ["テスト結果はOK**！**次は、**重要**な修正です。", ["重要"], "テスト結果はOK**！**次は、重要な修正です。"],
    ["Q**？**答えは、**はい**。", ["はい"], "Q**？**答えは、はい。"],
    ["**結論：**A案 と Key**：**Value と **重要**", ["結論：", "重要"], "結論：A案 と Key**：**Value と 重要"],
    // Digits wrapped whole in `**` right after a word are bold, not an exponent (R5 P2-1)
    ["Step**1**", ["1"], "Step1"],
    ["Phase**2**完了", ["2"], "Phase2完了"],
    ["Step**1**と**2**、x**2 は指数", ["1", "2"], "Step1と2、x**2 は指数"],
    ["**Step**1**", ["Step"], "Step1**"],
    // Between Japanese text or alone, `**：**` bolds the colon, as in CJK-friendly CommonMark (R5 P2-2, kept)
    ["項目**：**値", ["："], "項目：値"],
    ["**：**", ["："], "："],
  ];
  for (const [raw, bold, text] of boldCases) {
    test("bold: " + raw, () => {
      for (const [where, el] of views(raw)) {
        expect([where, strongs(el)]).toEqual([where, bold]);
        expect([where, el.textContent]).toEqual([where, text]);
      }
    });
  }

  // No pair at all: every character stays exactly as written.
  const literalCases = [
    "2**10、3**20、4**30", "2**10、3**20", "2**10（1024）と2**20（1048576）", "2**10と3**20は同じ形式",
    "10**-3 と 10**-6", "2**10、合計1024", "2**10です", "2**10（1024）", "2**3**4、完了", "2**10。次に3**20「指数」",
    "2 ** 3 と 4 ** 5", "2 ** 3 は ** 太字 **", "2**+3 と 2**+4", "v2**3**(詳細)", "v2**(重要)**(補足)",
    "v2**3つの改善**", "x**2**y", "f(x)**2**3", "**100%**OK", "まとめ ** API ** (2件)", "手順 ** foo ** 2件",
    "Result: ** foo ** and ** bar **", "前 *** 後", "前 ***太字", "**** と",
    // Exponents alone (R3, R4)
    "2**10", "x**2", "f(x)**2", "a[0]**2", "x**2 + y**2",
    // `**` around punctuation alone after an ASCII word, with no bold anywhere (R5 P1-1, P2-3)
    "A**：**B", "Key**：**Value", "**：**A案", "A**：**", "x**（）**y", "A**。**B", "A**：**B**",
    "A**：** 内容**", "x**、** これは本文**です", "対照：A**：**B / Key**：**Value / 2**10 / x**2 / f(x)**2",
    // An ASCII word or a bold word goes on after the digits, so these stay as written (R5 P2-1, kept)
    "a**10**b", "**x**2",
  ];
  for (const raw of literalCases) {
    test("kept as written: " + raw, () => {
      for (const [where, el] of views(raw)) {
        expect([where, strongs(el)]).toEqual([where, []]);
        expect([where, el.textContent]).toEqual([where, raw]);
      }
    });
  }

  test("full-width punctuation inside bold works in list items and table cells", () => {
    for (const el of [copy("- **結論：**A案\n- **原因：**API") as unknown as MiniElement, card("- **結論：**A案\n- **原因：**API")]) {
      expect(strongs(el)).toEqual(["結論：", "原因："]);
      expect(el.querySelectorAll("li strong")).toHaveLength(2);
    }
    const table = "| 項目 | 状態 |\n|---|---|\n| **状態：**OK | **（注）**URL |";
    for (const el of [copy(table) as unknown as MiniElement, card(table)]) {
      expect(strongs(el)).toEqual(["状態：", "（注）"]);
      expect(el.querySelectorAll("td strong")).toHaveLength(2);
    }
    expect(strongs(preview("- **結論：**A案 | **状態：**OK |"))).toEqual(["結論：", "状態："]);
  });

  test("1. **Step 1**(準備) list items bold in every view", () => {
    for (const [where, el] of views("1. **Step 1**(準備)\n2. **Step 2**(実行)")) {
      expect([where, strongs(el)]).toEqual([where, ["Step 1", "Step 2"]]);
    }
  });

  test("URLs are cut out before bold, so a `*` inside one is never touched", () => {
    const hrefs = (el: MiniElement) => Array.from(el.querySelectorAll("a"), a => [a.getAttribute("href"), a.textContent]);
    for (const [where, el] of views("**[link](https://example.org/a**b)**")) {
      expect([where, strongs(el), hrefs(el)]).toEqual([where, ["link"], [["https://example.org/a**b", "link"]]]);
    }
    for (const raw of [
      "**未閉鎖 https://example.org/a**b",
      "10**-3 以下を確認。 URL は https://example.org/x**y です",
      "See https://example.org/a**b",
      "See https://example.org/a**b**c",
    ]) {
      const url = raw.match(/https:\S+/)![0];
      for (const [where, el] of views(raw)) {
        expect([where, strongs(el), hrefs(el), el.textContent]).toEqual([where, [], [[url, url]], raw]);
      }
    }
    for (const [where, el] of views("See https://example.org/doc** **foo**")) {
      expect([where, strongs(el), hrefs(el), el.textContent])
        .toEqual([where, ["foo"], [["https://example.org/doc", "https://example.org/doc"]], "See https://example.org/doc** foo"]);
    }
    for (const [where, el] of views("**https://example.org/a** を見る")) {
      expect([where, el.querySelector("strong a")?.getAttribute("href")]).toEqual([where, "https://example.org/a"]);
    }
    for (const [where, el] of views("\\*\\*escaped\\*\\* と \\`tick\\` と ``foo ### bar ` baz``")) {
      expect([where, el.textContent]).toEqual([where, "**escaped** と `tick` と foo ### bar ` baz"]);
    }
  });

  test("bold spans line breaks inside a paragraph only, in chat and the card original alike", () => {
    expect(strongs(copy("**1行目\n2行目\n3行目**です") as unknown as MiniElement)).toEqual(["1行目\n2行目\n3行目"]);
    const original = card("**1行目\n2行目\n3行目**です");
    expect(strongs(original)).toEqual(["1行目2行目3行目"]);
    expect(original.querySelectorAll("strong br")).toHaveLength(2);
    expect(strongs(preview("**1行目 2行目 3行目**です"))).toEqual(["1行目 2行目 3行目"]);
    for (const el of [copy("**前の段落\n\n次の段落**") as unknown as MiniElement, card("**前の段落\n\n次の段落**")]) {
      expect(strongs(el)).toEqual([]);
      expect(el.textContent).toBe("**前の段落次の段落**");
    }
  });

  /** Depth of the deepest element below `el` (`el` itself is 0). */
  function elementDepth(el: MiniElement): number {
    let best = 0;
    const stack: [MiniElement, number][] = [[el, 0]];
    while (stack.length) {
      const [n, d] = stack.pop()!;
      best = Math.max(best, d);
      for (const c of Array.from(n.children ?? [])) stack.push([c as MiniElement, d + 1]);
    }
    return best;
  }
  /** No character but markers changes, and each element used exactly its markers. */
  function keepsEveryCharacter(raw: string, el: MiniElement): boolean {
    const text = el.textContent ?? "";
    const strip = (x: string) => x.replace(/[\s*_~]/g, "");
    const markers = (x: string) => (x.match(/[*_~]/g) ?? []).length;
    const used = 4 * el.querySelectorAll("strong").length + 2 * el.querySelectorAll("em").length
      + 4 * el.querySelectorAll("del").length;
    return strip(text) === strip(raw) && markers(raw) - markers(text) === used;
  }

  test("emphasis nests at most eight deep; deeper markers stay characters", () => {
    for (const [where, el] of views("~~a ".repeat(10) + "b" + " c~~".repeat(10))) {
      expect([where, el.querySelectorAll("del").length]).toEqual([where, 8]);
      expect([where, el.querySelector("del del del del del del del del")?.textContent]).toEqual([where, "a ~~a ~~a b c~~ c~~ c"]);
      expect([where, keepsEveryCharacter("~~a ".repeat(10) + "b" + " c~~".repeat(10), el)]).toEqual([where, true]);
    }
    for (const [where, el] of views("*".repeat(40) + "a" + "*".repeat(40))) {
      expect([where, el.querySelectorAll("strong").length, el.querySelector("strong")?.textContent])
        .toEqual([where, 8, "*".repeat(24) + "a" + "*".repeat(24)]);
    }
    for (const [where, el] of views("**一**二**三**")) expect([where, strongs(el)]).toEqual([where, ["一", "三"]]);
  });

  test("deeply nested emphasis (16–32 KB) renders fast, shallow and without losing a character", () => {
    const inputs = [
      "~~a ".repeat(2000) + " a~~".repeat(2000),
      "~~a ".repeat(2500) + " a~~".repeat(2500),
      "*".repeat(16000) + "a" + "*".repeat(16000),
      "*".repeat(10000) + "a" + "*".repeat(10000),
      "_".repeat(10000) + "a" + "_".repeat(10000),
      "**a ".repeat(2500) + "b" + " c**".repeat(2500),
      "*a ".repeat(3300) + " a*".repeat(3300),
    ];
    for (const raw of inputs) {
      const started = performance.now();
      const rendered = views(raw);
      const elapsed = performance.now() - started;
      // Unbounded nesting crashed Chrome (16 KB of "~~"), overflowed the stack (32 KB of "*") or took
      // ~200 ms (20 KB of "**"). A bounded depth renders all three views in a few ms.
      expect([raw.slice(0, 6), raw.length, elapsed < 150]).toEqual([raw.slice(0, 6), raw.length, true]);
      for (const [where, el] of rendered) {
        expect([where, raw.slice(0, 6), elementDepth(el) <= 10]).toEqual([where, raw.slice(0, 6), true]);
        expect([where, raw.slice(0, 6), keepsEveryCharacter(raw, el)]).toEqual([where, raw.slice(0, 6), true]);
      }
    }
  });

  test("long runs of unpaired markers render in linear time", () => {
    const inputs = [
      " **a".repeat(5000),
      (" **a".repeat(25) + "\n").repeat(200),
      " *a".repeat(6000),
      " ~~a".repeat(5000),
      " __a".repeat(5000),
      "[a".repeat(10000),
      "[a](b".repeat(4000),
      "` a".repeat(6000),
    ];
    for (const raw of inputs) {
      const started = performance.now();
      copy(raw);
      card(raw);
      preview(raw);
      // The old nested scans took 0.1–1 s on these 20 KB inputs; one linear pass takes a few ms.
      expect([raw.slice(0, 6), performance.now() - started < 300]).toEqual([raw.slice(0, 6), true]);
    }
  });
});
