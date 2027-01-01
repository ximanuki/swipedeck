// A tap leaves :hover stuck on a touch screen, so every hover fill in the chat dialog stays behind
// a pointer media query (the "+" button kept its round background after the file picker closed).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { concatStyles } from "../../scripts/build";
import { ROOT } from "./helpers/client-source";

type Rule = { selector: string; body: string; media: string };

function rules(css: string): Rule[] {
  const out: Rule[] = [];
  const open: string[] = [];
  let buf = "";
  for (const c of css.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (c === "{") {
      open.push(buf.trim().replace(/\s+/g, " "));
      buf = "";
    } else if (c === "}") {
      const selector = open.pop()!;
      if (!selector.startsWith("@")) out.push({ selector, body: buf, media: open.filter((s) => s.startsWith("@media")).join(" ") });
      buf = "";
    } else buf += c;
  }
  return out;
}

const FINE_HOVER = "@media (hover: hover) and (pointer: fine)";
const sheets = {
  "source CSS": rules(concatStyles()),
  "public/styles.css": rules(readFileSync(join(ROOT, "public/styles.css"), "utf8")),
};

for (const [name, all] of Object.entries(sheets)) {
  describe(`chat dialog hover guard (${name})`, () => {
    for (const control of ["thread-attach", "chat-att-chip", "worker-banner-toggle"]) {
      test(`.${control}:hover only applies to a fine pointer that can hover`, () => {
        const hover = all.filter((r) => r.selector.includes("#agentDialog") && r.selector.includes(`.${control}:hover`));
        expect(hover.length).toBeGreaterThan(0);
        expect(hover.filter((r) => r.media !== FINE_HOVER).map((r) => r.selector)).toEqual([]);
      });
    }

    test("no #agentDialog :hover rule sits outside a hover media query", () => {
      const bare = all.filter((r) => r.selector.includes("#agentDialog") && r.selector.includes(":hover") && !/\(hover: ?hover\)/.test(r.media));
      expect(bare.map((r) => r.selector)).toEqual([]);
    });

    test('"+" has no fill or ring that outlives a touch (no focus style beyond :focus-visible)', () => {
      const stuck = all.filter((r) =>
        /\.thread-attach(?![\w])(?!-(?!input))/.test(r.selector)
        && /:focus(?!-visible)/.test(r.selector)
        && /(^|;)\s*(background(-color)?|box-shadow|outline|border(-color)?)\s*:(?!\s*(none|transparent|0)\s*(;|$))/.test(r.body));
      expect(stuck.map((r) => r.selector)).toEqual([]);
    });

    test('"+" paints no tap highlight', () => {
      const own = all.filter((r) => r.selector === "#agentDialog .thread-attach");
      expect(own.map((r) => r.body).join("")).toMatch(/-webkit-tap-highlight-color:\s*transparent/);
    });
  });
}
