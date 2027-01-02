// A deliberately small, dependency-free DOM for unit tests of client renderers (media card, card
// view, voice drawer, i18n). Supports element trees, attributes / dataset / classList / style,
// textContent, events and a selector engine for compound selectors joined by descendant (" ") or
// child (">") combinators, comma lists, and :not(<compound>). Layout numbers are plain writable fields.

import { resetLocaleForTests } from "../../../src/client/i18n";

type Listener = (ev: MiniEvent) => void;

export class MiniEvent {
  defaultPrevented = false;
  propagationStopped = false;
  target: MiniNode | null = null;
  detail: unknown;
  key?: string;
  constructor(
    readonly type: string,
    init: { bubbles?: boolean; detail?: unknown; key?: string } = {},
  ) {
    this.bubbles = init.bubbles ?? false;
    this.detail = init.detail;
    if (init.key !== undefined) this.key = init.key;
  }
  readonly bubbles: boolean;
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

export class MiniNode {
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  private listeners = new Map<string, Listener[]>();
  ownerDocument: MiniDocument | null = null;

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v !== "" && v !== null && v !== undefined) (this as unknown as MiniElement).appendChild(new MiniText(String(v)));
  }
  addEventListener(type: string, fn: Listener): void {
    const l = this.listeners.get(type) ?? [];
    l.push(fn);
    this.listeners.set(type, l);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((f) => f !== fn),
    );
  }
  dispatchEvent(ev: MiniEvent): boolean {
    if (!ev.target) ev.target = this;
    let node: MiniNode | null = this;
    while (node) {
      for (const fn of [...(node.listeners.get(ev.type) ?? [])]) fn(ev);
      if (!ev.bubbles || ev.propagationStopped) break;
      node = node.parentNode;
    }
    return !ev.defaultPrevented;
  }
  get nodeType(): number {
    return this instanceof MiniText ? 3 : this instanceof MiniElement ? 1 : 9;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get isConnected(): boolean {
    let n: MiniNode | null = this;
    while (n.parentNode) n = n.parentNode;
    return n instanceof MiniElement && n.tagName === "HTML";
  }
}

export class MiniText extends MiniNode {
  constructor(public data: string) {
    super();
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = v;
  }
}

class ClassList {
  constructor(private el: MiniElement) {}
  private get list(): string[] {
    return (this.el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  }
  private set list(v: string[]) {
    this.el.setAttribute("class", v.join(" "));
  }
  contains(c: string): boolean {
    return this.list.includes(c);
  }
  add(...cs: string[]): void {
    const l = this.list;
    for (const c of cs) if (!l.includes(c)) l.push(c);
    this.list = l;
  }
  remove(...cs: string[]): void {
    this.list = this.list.filter((c) => !cs.includes(c));
  }
  toggle(c: string, force?: boolean): boolean {
    const on = force ?? !this.contains(c);
    if (on) this.add(c);
    else this.remove(c);
    return on;
  }
}

const camelToData = (k: string) => "data-" + k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
const dataToCamel = (k: string) => k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

export class MiniElement extends MiniNode {
  readonly tagName: string;
  attrs = new Map<string, string>();
  readonly classList = new ClassList(this);
  readonly style: Record<string, string> & { setProperty(k: string, v: string): void; getPropertyValue(k: string): string };
  readonly dataset: Record<string, string>;
  // Layout fields (tests set them to drive fitCard and friends).
  scrollHeight = 0;
  clientHeight = 0;
  scrollWidth = 0;
  clientWidth = 0;
  scrollTop = 0;
  scrollLeft = 0;
  offsetWidth = 0;
  // Form / media fields.
  value = "";
  disabled = false;
  type = "";
  src = "";
  alt = "";
  preload = "";
  decoding = "";
  draggable = false;
  muted = false;
  paused = true;
  ended = false;
  currentTime = 0;
  duration = NaN;
  playCalls = 0;
  focused = false;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    const styleStore: Record<string, string> = {};
    this.style = Object.assign(styleStore, {
      setProperty: (k: string, v: string) => {
        styleStore[k] = v;
      },
      getPropertyValue: (k: string) => styleStore[k] ?? "",
    }) as MiniElement["style"];
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, k) => (typeof k === "string" ? this.attrs.get(camelToData(k)) : undefined),
      set: (_t, k, v) => {
        this.attrs.set(camelToData(String(k)), String(v));
        return true;
      },
      deleteProperty: (_t, k) => {
        this.attrs.delete(camelToData(String(k)));
        return true;
      },
      has: (_t, k) => this.attrs.has(camelToData(String(k))),
      ownKeys: () => [...this.attrs.keys()].filter((a) => a.startsWith("data-")).map(dataToCamel),
      getOwnPropertyDescriptor: (_t, k) => {
        const v = this.attrs.get(camelToData(String(k)));
        return v === undefined ? undefined : { value: v, enumerable: true, configurable: true, writable: true };
      },
    });
  }

  get className(): string {
    return this.getAttribute("class") ?? "";
  }
  set className(v: string) {
    this.setAttribute("class", v);
  }
  get id(): string {
    return this.getAttribute("id") ?? "";
  }
  set id(v: string) {
    this.setAttribute("id", v);
  }
  get hidden(): boolean {
    return this.attrs.has("hidden");
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set("hidden", "");
    else this.attrs.delete("hidden");
  }
  get tabIndex(): number {
    return Number(this.getAttribute("tabindex") ?? "-1");
  }
  set tabIndex(v: number) {
    this.setAttribute("tabindex", String(v));
  }
  get title(): string {
    return this.getAttribute("title") ?? "";
  }
  set title(v: string) {
    this.setAttribute("title", v);
  }
  get href(): string {
    return this.getAttribute("href") ?? "";
  }
  set href(v: string) {
    this.setAttribute("href", v);
  }
  get target(): string {
    return this.getAttribute("target") ?? "";
  }
  set target(v: string) {
    this.setAttribute("target", v);
  }
  get rel(): string {
    return this.getAttribute("rel") ?? "";
  }
  set rel(v: string) {
    this.setAttribute("rel", v);
  }
  get placeholder(): string {
    return this.getAttribute("placeholder") ?? "";
  }
  set placeholder(v: string) {
    this.setAttribute("placeholder", v);
  }
  get maxLength(): number {
    return Number(this.getAttribute("maxlength") ?? "-1");
  }
  set maxLength(v: number) {
    this.setAttribute("maxlength", String(v));
  }
  get lang(): string {
    return this.getAttribute("lang") ?? "";
  }
  set lang(v: string) {
    this.setAttribute("lang", v);
  }
  get children(): MiniElement[] {
    return this.childNodes.filter((c): c is MiniElement => c instanceof MiniElement);
  }
  get childElementCount(): number {
    return this.children.length;
  }
  get firstElementChild(): MiniElement | null {
    return this.children[0] ?? null;
  }
  get parentElement(): MiniElement | null {
    return this.parentNode;
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k.toLowerCase(), String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k.toLowerCase()) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k.toLowerCase());
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k.toLowerCase());
  }
  toggleAttribute(name: string, force = !this.hasAttribute(name)): boolean {
    if (force) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return force;
  }

  private adopt(n: MiniNode | string): MiniNode {
    const node = typeof n === "string" ? new MiniText(n) : n;
    if (node.parentNode) {
      const idx = node.parentNode.childNodes.indexOf(node);
      if (idx >= 0) node.parentNode.childNodes.splice(idx, 1);
    }
    node.parentNode = this;
    return node;
  }
  appendChild<T extends MiniNode>(n: T): T {
    this.childNodes.push(this.adopt(n));
    return n;
  }
  insertBefore<T extends MiniNode>(n: T, ref: MiniNode | null): T {
    const node = this.adopt(n);
    const at = ref ? this.childNodes.indexOf(ref) : -1;
    if (at < 0) this.childNodes.push(node);
    else this.childNodes.splice(at, 0, node);
    return n;
  }
  removeChild<T extends MiniNode>(n: T): T {
    this.childNodes = this.childNodes.filter((c) => c !== n);
    n.parentNode = null;
    return n;
  }
  append(...ns: Array<MiniNode | string>): void {
    for (const n of ns) this.childNodes.push(this.adopt(n));
  }
  prepend(...ns: Array<MiniNode | string>): void {
    this.childNodes.unshift(...ns.map((n) => this.adopt(n)));
  }
  replaceChildren(...ns: Array<MiniNode | string>): void {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...ns);
  }
  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
    this.parentNode = null;
  }
  replaceWith(...ns: Array<MiniNode | string>): void {
    const parent = this.parentNode;
    if (!parent) return;
    for (const n of ns) parent.insertBefore(typeof n === "string" ? new MiniText(n) : n, this);
    this.remove();
  }
  contains(n: MiniNode | null): boolean {
    for (let c: MiniNode | null = n; c; c = c.parentNode) if (c === this) return true;
    return false;
  }
  descendants(): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (e: MiniElement) => {
      for (const c of e.children) {
        out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  matches(sel: string): boolean {
    return parseSelectorList(sel).some((s) => matchComplex(this, s));
  }
  closest(sel: string): MiniElement | null {
    for (let e: MiniElement | null = this; e; e = e.parentNode) if (e.matches(sel)) return e;
    return null;
  }
  querySelectorAll(sel: string): MiniElement[] {
    const list = parseSelectorList(sel);
    return this.descendants().filter((d) => list.some((s) => matchComplex(d, s, this)));
  }
  querySelector(sel: string): MiniElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  }
  focus(): void {
    this.focused = true;
  }
  blur(): void {
    this.focused = false;
  }
  click(): void {
    this.dispatchEvent(new MiniEvent("click", { bubbles: true, detail: 1 }));
  }
  play(): Promise<void> {
    this.playCalls++;
    this.paused = false;
    this.dispatchEvent(new MiniEvent("play"));
    return Promise.resolve();
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new MiniEvent("pause"));
  }
  setPointerCapture(): void {}
}

// ---------------------------------------------------------------------------
// Selector engine
// ---------------------------------------------------------------------------
interface Compound {
  tag?: string;
  id?: string;
  classes: string[];
  attrs: Array<{ name: string; value?: string; ends?: boolean }>;
  nots: Compound[];
  scope?: boolean;
  onlyChild?: boolean;
}
type Complex = Array<{ comb: " " | ">"; c: Compound }>;

function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function parseCompound(src: string): Compound {
  const c: Compound = { classes: [], attrs: [], nots: [] };
  let i = 0;
  const ident = () => {
    const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i));
    i += m ? m[0].length : 0;
    return m ? m[0] : "";
  };
  if (src[i] === "*") i++;
  else if (/[A-Za-z]/.test(src[i] ?? "")) c.tag = ident().toUpperCase();
  while (i < src.length) {
    const ch = src[i];
    if (ch === ".") {
      i++;
      c.classes.push(ident());
    } else if (ch === "#") {
      i++;
      c.id = ident();
    } else if (ch === "[") {
      const end = src.indexOf("]", i);
      const body = src.slice(i + 1, end);
      i = end + 1;
      const eq = body.indexOf("=");
      if (eq < 0) c.attrs.push({ name: body.trim().toLowerCase() });
      else c.attrs.push({ name: body.slice(0, eq).replace(/\$$/, "").trim().toLowerCase(), ends: body[eq - 1] === "$", value: body.slice(eq + 1).trim().replace(/^["']|["']$/g, "") });
    } else if (src.startsWith(":not(", i)) {
      let depth = 0;
      let j = i + 4;
      for (; j < src.length; j++) {
        if (src[j] === "(") depth++;
        if (src[j] === ")" && --depth === 0) break;
      }
      c.nots.push(parseCompound(src.slice(i + 5, j)));
      i = j + 1;
    } else if (src.startsWith(":scope", i)) {
      c.scope = true;
      i += 6;
    } else if (src.startsWith(":only-child", i)) {
      c.onlyChild = true;
      i += 11;
    } else {
      throw new Error(`mini-dom: unsupported selector "${src}"`);
    }
  }
  return c;
}

function parseComplex(src: string): Complex {
  const tokens = src.trim().replace(/\s*>\s*/g, " > ").split(/\s+/);
  const out: Complex = [];
  let comb: " " | ">" = " ";
  for (const t of tokens) {
    if (t === ">") {
      comb = ">";
      continue;
    }
    out.push({ comb, c: parseCompound(t) });
    comb = " ";
  }
  return out;
}

const cache = new Map<string, Complex[]>();
function parseSelectorList(sel: string): Complex[] {
  let v = cache.get(sel);
  if (!v) {
    v = splitTop(sel, ",").map(parseComplex);
    cache.set(sel, v);
  }
  return v;
}

function matchCompound(el: MiniElement, c: Compound, scope?: MiniElement): boolean {
  if (c.scope && el !== scope) return false;
  if (c.onlyChild && (!el.parentNode || el.parentNode.children.length !== 1)) return false;
  if (c.tag && el.tagName !== c.tag) return false;
  if (c.id && el.id !== c.id) return false;
  for (const k of c.classes) if (!el.classList.contains(k)) return false;
  for (const a of c.attrs) {
    const v = el.getAttribute(a.name);
    if (v === null) return false;
    if (a.value !== undefined && !(a.ends && v?.endsWith(a.value)) && v !== a.value) return false;
  }
  for (const n of c.nots) if (matchCompound(el, n, scope)) return false;
  return true;
}

function matchComplex(el: MiniElement, parts: Complex, scope?: MiniElement): boolean {
  const match = (node: MiniElement | null, idx: number): boolean => {
    if (!node) return false;
    const part = parts[idx]!;
    if (!matchCompound(node, part.c, scope)) return false;
    if (idx === 0) return true;
    if (part.comb === ">") return match(node.parentNode, idx - 1);
    for (let p = node.parentNode; p; p = p.parentNode) if (match(p, idx - 1)) return true;
    return false;
  };
  return match(el, parts.length - 1);
}

// ---------------------------------------------------------------------------
// Document + install
// ---------------------------------------------------------------------------
export class MiniDocument extends MiniNode {
  readonly documentElement = new MiniElement("html");
  readonly head = new MiniElement("head");
  readonly body = new MiniElement("body");
  constructor() {
    super();
    this.documentElement.append(this.head, this.body);
  }
  createElement(tag: string): MiniElement {
    const e = new MiniElement(tag);
    e.ownerDocument = this;
    return e;
  }
  createElementNS(_ns: string, tag: string): MiniElement {
    return this.createElement(tag);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text);
  }
  getElementById(id: string): MiniElement | null {
    return this.documentElement.querySelector(`#${id}`);
  }
  querySelector(sel: string): MiniElement | null {
    return this.documentElement.querySelector(sel);
  }
  querySelectorAll(sel: string): MiniElement[] {
    return this.documentElement.querySelectorAll(sel);
  }
}

export interface InstalledDom {
  document: MiniDocument;
  restore: () => void;
}

/** Installs a fresh MiniDocument (plus CustomEvent / localStorage / navigator) on globalThis. */
export function installMiniDom(opts: { language?: string; storage?: Record<string, string> } = {}): InstalledDom {
  const g = globalThis as Record<string, unknown>;
  const keys = ["document", "window", "CustomEvent", "localStorage", "navigator", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>(keys.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)]));
  const doc = new MiniDocument();
  const store = new Map(Object.entries(opts.storage ?? {}));
  const define = (k: string, v: unknown) => Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
  define("document", doc);
  define("CustomEvent", class extends MiniEvent {
    constructor(type: string, init: { detail?: unknown } = {}) {
      super(type, init);
    }
  });
  define("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  });
  define("navigator", { language: opts.language ?? "ja-JP" });
  define("window", g);
  define("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 0));
  define("cancelAnimationFrame", (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  return {
    document: doc,
    restore: () => {
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(g, k, d);
        else delete g[k];
      }
      // The language was read from this navigator and storage: the next file in the process reads its own.
      resetLocaleForTests();
    },
  };
}
