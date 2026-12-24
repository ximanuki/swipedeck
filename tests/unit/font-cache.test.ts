// #568: fonts live in their own worker cache, keyed by content, so a new release does not fetch the
// unchanged ones again. The worker template runs here against in-memory caches and a fake server.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fontHashes } from "../../scripts/build";

const ROOT = join(import.meta.dir, "../..");
const ORIGIN = "https://deck.test";
const template = readFileSync(join(ROOT, "src/client/sw.template.js"), "utf8");
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const font = (body: string) => new Response(body, { headers: { "content-type": "font/woff2" } });

class FakeCache {
  items = new Map<string, { body: ArrayBuffer; status: number; type: string }>();
  private url = (r: string | Request) => new URL(typeof r === "string" ? r : r.url, ORIGIN).href;
  async put(r: string | Request, res: Response) {
    this.items.set(this.url(r), { body: await res.arrayBuffer(), status: res.status, type: res.headers.get("content-type") ?? "" });
  }
  async match(r: string | Request) {
    const e = this.items.get(this.url(r));
    return e && new Response(e.body, { status: e.status, headers: { "content-type": e.type } });
  }
  async keys() {
    return [...this.items.keys()].map((u) => new Request(u));
  }
  async delete(r: string | Request) {
    return this.items.delete(this.url(r));
  }
}

/** One browser profile: its caches stay while versions of the app come and go. */
function browser() {
  const stores = new Map<string, FakeCache>();
  const server = new Map<string, string>();
  /** What the browser's own HTTP cache answers instead of the server, until it is told to reload. */
  const httpCache = new Map<string, string>();
  const net: string[] = [];
  let offline = false;
  const caches = {
    async open(k: string) {
      if (!stores.has(k)) stores.set(k, new FakeCache());
      return stores.get(k)!;
    },
    keys: async () => [...stores.keys()],
    delete: async (k: string) => stores.delete(k),
  };
  const fetchFake = async (r: Request) => {
    const path = new URL(r.url).pathname;
    if (offline) throw new TypeError("offline");
    net.push(path);
    const body = (r.cache !== "reload" ? httpCache.get(path) : undefined) ?? server.get(path);
    return body === undefined ? new Response("no", { status: 404 }) : font(body);
  };
  /** Activates a version whose build saw `fonts`; returns a font request through it. */
  async function release(version: string, fonts: Record<string, string>) {
    for (const [k, v] of Object.entries(fonts)) server.set(k, v);
    const src = template
      .replace("__FOLEY_ASSETS__", "[]")
      .replace("__FONT_HASHES__", Object.entries(fonts).map(([k, v]) => `${k}=${hash(v)}`).join(" "))
      .split("__ASSET_VER__").join(version);
    const handlers = new Map<string, (e: any) => void>();
    const self = {
      location: { origin: ORIGIN },
      navigator: {},
      clients: { claim: async () => {} },
      addEventListener: (k: string, fn: (e: any) => void) => handlers.set(k, fn),
    };
    new Function("self", "caches", "fetch", src)(self, caches, fetchFake);
    let done: Promise<unknown> = Promise.resolve();
    handlers.get("activate")!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    return async (path: string): Promise<string> => {
      let answer: Promise<Response> | undefined;
      handlers.get("fetch")!({ request: new Request(ORIGIN + path), respondWith: (p: Promise<Response>) => (answer = p) });
      return (await answer!).text();
    };
  }
  return { stores, net, httpCache, release, caches, goOffline: () => (offline = true) };
}

const V1 = "a".repeat(10);
const V2 = "b".repeat(10);
const A = "/brand/inter.woff2";
const B = "/brand/mono.woff2";

describe("font cache across releases (#568)", () => {
  test("a new release does not fetch unchanged fonts again, online or offline", async () => {
    const b = browser();
    const one = await b.release(V1, { [A]: "inter-1", [B]: "mono-1" });
    expect(await one(A)).toBe("inter-1");
    expect(await one(B)).toBe("mono-1");
    expect(b.net).toEqual([A, B]);
    const two = await b.release(V2, { [A]: "inter-1", [B]: "mono-1" });
    b.goOffline();
    expect(await two(A)).toBe("inter-1");
    expect(await two(B)).toBe("mono-1");
    expect(b.net).toEqual([A, B]);
  });

  test("a replaced font is fetched again under the same file name, and its old copy goes", async () => {
    const b = browser();
    const one = await b.release(V1, { [A]: "inter-1", [B]: "mono-1" });
    await one(A);
    await one(B);
    const two = await b.release(V2, { [A]: "inter-2", [B]: "mono-1" });
    expect(await two(A)).toBe("inter-2");
    expect(await two(B)).toBe("mono-1");
    expect(b.net).toEqual([A, B, A]);
    expect([...b.stores.get("swipedeck-fonts")!.items.keys()].sort())
      .toEqual([`${ORIGIN}${A}?h=${hash("inter-2")}`, `${ORIGIN}${B}?h=${hash("mono-1")}`].sort());
  });

  test("fonts in the release cache of an older version are taken over, and that cache is deleted", async () => {
    const b = browser();
    const old = await b.caches.open("swipedeck-" + V1);
    await old.put(ORIGIN + A, font("inter-1"));
    await old.put(ORIGIN + B, font("mono-0"));
    await b.caches.open("swipedeck-tap");
    const two = await b.release(V2, { [A]: "inter-1", [B]: "mono-1" });
    expect([...b.stores.keys()].sort()).toEqual(["swipedeck-fonts", "swipedeck-tap"]);
    expect(await two(A)).toBe("inter-1");
    expect(b.net).toEqual([]);
    // The old copy of B was not the file this version was built with.
    expect(await two(B)).toBe("mono-1");
    expect(b.net).toEqual([B]);
  });

  test("a stale copy from the browser's HTTP cache is neither shown nor kept", async () => {
    const b = browser();
    b.httpCache.set(A, "inter-1");
    const go = await b.release(V2, { [A]: "inter-2" });
    expect(await go(A)).toBe("inter-2");
    expect(await go(A)).toBe("inter-2");
    expect(b.net).toEqual([A, A]);
  });

  test("the built worker knows every font by the hash of its bytes", () => {
    const sw = readFileSync(join(ROOT, "public/sw.js"), "utf8");
    const files = readdirSync(join(ROOT, "public/brand")).filter((f) => f.endsWith(".woff2"));
    expect(files.length).toBeGreaterThan(0);
    expect(sw).toContain(`"${fontHashes()}"`);
    for (const f of files) {
      const h = createHash("sha256").update(readFileSync(join(ROOT, "public/brand", f))).digest("hex").slice(0, 16);
      expect(sw).toContain(`/brand/${f}=${h}`);
    }
  });
});
