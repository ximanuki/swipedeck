import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { EN, JA } from "../../src/client/i18n";

test("the cached deck and Android settings use the installed app name", () => {
  for (const copy of [JA, EN]) {
    for (const key of [
      "queue.offlineBody", "webPush.androidManual", "androidNotify.deniedHint",
      "settings.versionApp", "settings.versionAppLegacy", "settings.versionAppUnknown",
    ] as const) {
      expect(copy[key]).toContain("SwipeDuck");
      expect(copy[key]).not.toMatch(/swipedeck/i);
    }
    expect(copy["queue.offline"]).not.toMatch(/swipedeck/i);
  }
});

for (const file of ["src/client/sw.template.js", "public/sw.js"]) {
  test(`${file} serves a branded offline document when the cached shell is missing`, async () => {
    const source = readFileSync(new URL("../../" + file, import.meta.url), "utf8");
    const worker = new Function("self", "caches", "fetch", "__FOLEY_ASSETS__", source + "\nreturn networkFirst;");
    for (const language of ["ja-JP", "en-US"]) {
      const self = { navigator: { language }, addEventListener() {} };
      const caches = { open: async () => ({ match: async () => undefined }) };
      const networkFirst = worker(self, caches, async () => { throw new TypeError("offline"); }, []);
      const response: Response = await networkFirst(new Request("https://example.org/"), "/");
      expect(response.status).toBe(503);
      expect(response.headers.get("content-type")).toContain("text/html");
      const html = await response.text();
      expect(html).toContain("<title>SwipeDuck</title>");
      expect(html).toMatch(/<h1>[^<]*SwipeDuck[^<]*<\/h1>/);
      expect(html).toContain(language === "ja-JP" ? JA["queue.offlineBody"] : EN["queue.offlineBody"]);
      expect(html).not.toMatch(/swipedeck/i);
    }
  });
}
