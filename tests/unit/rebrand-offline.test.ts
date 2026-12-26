import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

for (const file of ["src/client/sw.template.js", "public/sw.js"]) {
  const source = readFileSync(file, "utf8");
  const ver = /const CACHE = "swipedeck-([^"]+)"/.exec(source)![1];
  const script = '<script src="/dist/app.js?v=' + ver + '"></script>';
  const worker = new Function("self", "fetch", "__FOLEY_ASSETS__", source + "\nreturn cacheOfflinePage;");
  const token = "synthetic-test-value";
  const legacy = '<meta name="swipedeck-token" content="' + token + '" />';
  const next = "<META\n content='>" + token + "' name = 'SWIPEDUCK-token'>";
  const bare = "<meta name=SwipeDuck-token content=" + token + ">";
  function cache(html: string, type = "text/html", status = 200) {
    const writes: Response[] = [];
    const save = worker({ addEventListener() {} }, async () => {
      if (!status) throw new Error("offline");
      return new Response(html, { status, headers: { "Content-Type": type, "Content-Security-Policy": "default-src 'self'", "X-Secret": token } });
    }, []);
    return { writes, run: () => save({ put: (_: string, res: Response) => writes.push(res) }) };
  }

  test(file + " strips every recognized spelling and preserves the shell", async () => {
    for (const tags of [legacy, next, bare, next + legacy + bare + legacy]) {
      const { writes, run } = cache(tags + script);
      await run();
      expect(writes).toHaveLength(1);
      expect(await writes[0]!.text()).toBe(script);
      expect(writes[0]!.headers.get("Cache-Control")).toBe("no-store");
      expect(writes[0]!.headers.get("Content-Security-Policy")).toBe("default-src 'self'");
      expect(writes[0]!.headers.has("X-Secret")).toBe(false);
    }
  });
  test(file + " preserves the previous cache on failure", async () => {
    for (const entry of [cache(legacy), cache(next + script, "application/json"), cache(script, "text/html", 404),
      cache(script, "text/html", 0), cache(legacy.slice(0, -1) + script), cache(next.replace("'>", ">") + script),
      cache(script + "__SWIPEDUCK_TOKEN__"), cache(script + "__SWIPEDECK_TOKEN__"), cache(script + "swipedeck-token")]) {
      await expect(entry.run()).rejects.toThrow();
      expect(entry.writes).toHaveLength(0);
    }
  });
}
test("the old worker can still sanitize the only token meta in the network shell", () => {
  const html = readFileSync("public/index.html", "utf8");
  expect(html.match(/swipe(?:deck|duck)-token/gi)).toEqual(["swipedeck-token"]);
  expect(html.replace(/<meta name="swipedeck-token"[^>]*>/gi, "")).not.toContain("__SWIPEDECK_TOKEN__");
});
