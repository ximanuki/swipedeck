// Strict DOMParser-based SVG sanitizer for `/api/connect-qr`.
// Parses as `image/svg+xml`, verifies a root `<svg>` element without parser errors, rejects any
// forbidden elements (`<script>`, `<foreignObject>`, etc.), `on*` event attributes, or
// `javascript:`/`data:`/`vbscript:`/`url(` values, and rebuilds clean SVG namespace DOM nodes.

const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_SVG_CHARS = 200_000;

const ALLOWED_TAGS = new Set(["svg", "rect", "path", "g", "title", "desc"]);

const ALLOWED_ATTRS: Record<string, ReadonlySet<string>> = {
  svg: new Set(["viewbox", "width", "height", "role", "aria-label", "shape-rendering", "xmlns"]),
  rect: new Set(["x", "y", "width", "height", "fill", "rx", "ry", "shape-rendering"]),
  path: new Set(["d", "fill", "fill-rule", "shape-rendering"]),
  g: new Set(["fill", "transform", "shape-rendering"]),
  title: new Set([]),
  desc: new Set([]),
};

const DANGEROUS_URI_RE = /(?:javascript|vbscript|data)\s*:|url\s*\(/i;

function normalizeForUriCheck(value: string): string {
  return value.replace(/[\u0000-\u0020\u007f-\u009f]+/g, "");
}

function isSafeAttr(tag: string, name: string, value: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith("on")) return false;
  if (lower === "href" || lower === "xlink:href") return false;
  if (DANGEROUS_URI_RE.test(normalizeForUriCheck(value))) return false;
  const allow = ALLOWED_ATTRS[tag];
  if (!allow) return false;
  return allow.has(lower);
}

/** Preserves canonical SVG attribute casing (e.g. `viewBox`). */
function canonicalAttrName(name: string): string {
  return name.toLowerCase() === "viewbox" ? "viewBox" : name.toLowerCase();
}

export interface QrSanitizeDeps {
  parser?: Pick<DOMParser, "parseFromString">;
  doc?: Pick<Document, "createElementNS">;
}

/**
 * Validates and rebuilds a monochrome QR `<svg>` from `/api/connect-qr`.
 * Returns a clean `SVGSVGElement` or `null` if the payload is invalid or contains unsafe markup.
 */
export function sanitizeQrSvg(rawSvg: string, deps: QrSanitizeDeps = {}): SVGSVGElement | null {
  if (typeof rawSvg !== "string") return null;
  const trimmed = rawSvg.trim();
  if (!trimmed || trimmed.length > MAX_SVG_CHARS) return null;

  const parser = deps.parser ?? (typeof DOMParser !== "undefined" ? new DOMParser() : null);
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  if (!parser || !doc) return null;

  let parsed: Document;
  try {
    parsed = parser.parseFromString(trimmed, "image/svg+xml");
  } catch {
    return null;
  }

  const root = parsed.documentElement;
  if (!root) return null;
  const rootTag = (root.localName || root.tagName || "").toLowerCase();
  if (rootTag !== "svg") return null;
  if (typeof parsed.getElementsByTagName === "function" && parsed.getElementsByTagName("parsererror").length > 0) {
    return null;
  }

  const rebuild = (src: Element): SVGElement | null => {
    const tag = (src.localName || src.tagName || "").toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return null;

    const attrs = Array.from(src.attributes ?? []);
    for (const attr of attrs) {
      const nameLower = attr.name.toLowerCase();
      // Reject outright on any event handler or dangerous URI anywhere in the document.
      if (nameLower.startsWith("on")) return null;
      if (DANGEROUS_URI_RE.test(normalizeForUriCheck(attr.value))) return null;
    }

    const out = doc.createElementNS(SVG_NS, tag) as SVGElement;
    for (const attr of attrs) {
      if (!isSafeAttr(tag, attr.name, attr.value)) continue;
      if (attr.name.toLowerCase() === "xmlns") continue;
      out.setAttribute(canonicalAttrName(attr.name), attr.value);
    }

    if (tag === "title" || tag === "desc") {
      out.textContent = src.textContent ?? "";
      return out;
    }

    const children = Array.from(src.children ?? []);
    for (const child of children) {
      const cleanChild = rebuild(child);
      if (!cleanChild) return null;
      out.appendChild(cleanChild);
    }
    return out;
  };

  const cleanRoot = rebuild(root);
  if (!cleanRoot || cleanRoot.tagName.toLowerCase() !== "svg") return null;
  cleanRoot.setAttribute("class", "qr-svg");
  cleanRoot.setAttribute("aria-hidden", "true");
  return cleanRoot as SVGSVGElement;
}
