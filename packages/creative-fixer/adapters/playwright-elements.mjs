import { writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

const DEFAULT_SELECTORS = [
  "button",
  "a[href]",
  "input",
  "textarea",
  "select",
  "[role]",
  "[data-testid]",
  "h1",
  "h2",
  "h3",
  "img[alt]",
  "label",
];

function clamp(value, lower, upper) {
  return Math.max(lower, Math.min(upper, value));
}

export function clampFrame(frame, width, height) {
  if (
    !Array.isArray(frame) ||
    frame.length !== 4 ||
    !frame.every((value) => Number.isFinite(value)) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const [x, y, w, h] = frame;
  const left = clamp(x, 0, width);
  const top = clamp(y, 0, height);
  const right = clamp(x + w, left, width);
  const bottom = clamp(y + h, top, height);
  if (right <= left || bottom <= top) return null;
  return [left, top, right - left, bottom - top].map((value) => Math.round(value * 100) / 100);
}

export function mapDomElement(element, dims, options = {}) {
  const minSize = options.minSize ?? 2;
  const cssWidth = dims.cssWidth ?? dims.width;
  const cssHeight = dims.cssHeight ?? dims.height;
  if (
    !element ||
    !Array.isArray(element.rect) ||
    !Number.isFinite(cssWidth) ||
    !Number.isFinite(cssHeight) ||
    cssWidth <= 0 ||
    cssHeight <= 0
  ) {
    return null;
  }
  const scaleX = dims.width / cssWidth;
  const scaleY = dims.height / cssHeight;
  const frame = clampFrame(
    [
      element.rect[0] * scaleX,
      element.rect[1] * scaleY,
      element.rect[2] * scaleX,
      element.rect[3] * scaleY,
    ],
    dims.width,
    dims.height,
  );
  if (!frame || frame[2] < minSize || frame[3] < minSize) return null;
  const mapped = { frame };
  for (const key of ["id", "role", "subrole", "label", "title", "value", "identifier"]) {
    if (typeof element[key] === "string" && element[key].trim()) mapped[key] = element[key].trim();
  }
  if (!mapped.role) return null;
  if (!mapped.label && !mapped.title && !mapped.value && !mapped.identifier) return null;
  return mapped;
}

function screenshotDimensions(buffer, fallback) {
  if (buffer?.length >= 24 && buffer[0] === 0x89 && buffer.toString("ascii", 1, 4) === "PNG") {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  return fallback;
}

export async function extractDomElements(page, dims, options = {}) {
  const fullPage = Boolean(options.fullPage);
  const selectors = options.selectors ?? DEFAULT_SELECTORS;
  const extracted = await page.evaluate(
    ({ selectors, fullPage }) => {
      const cssWidth = fullPage ? document.documentElement.scrollWidth : window.innerWidth;
      const cssHeight = fullPage ? document.documentElement.scrollHeight : window.innerHeight;
      const selector = selectors.join(",");
      const nodes = Array.from(document.querySelectorAll(selector));
      const elements = nodes.map((element, index) => {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const tag = element.tagName.toLowerCase();
        const nativeRoles = {
          button: "button",
          a: "link",
          input: "input",
          textarea: "textbox",
          select: "combobox",
          h1: "heading",
          h2: "heading",
          h3: "heading",
          img: "img",
          label: "label",
        };
        const role = element.getAttribute("role") || nativeRoles[tag] || tag;
        const label =
          element.getAttribute("aria-label") ||
          element.getAttribute("alt") ||
          element.innerText ||
          element.textContent ||
          "";
        const value = "value" in element ? String(element.value || "") : "";
        return {
          visible:
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            Number(style.opacity) !== 0 &&
            rect.width > 0 &&
            rect.height > 0,
          id: element.getAttribute("data-testid") || element.id || `${role}-${index + 1}`,
          role,
          subrole: element.getAttribute("data-subrole") || "",
          label: String(label).trim().replace(/\s+/g, " ").slice(0, 500),
          title: element.getAttribute("title") || "",
          value: value.slice(0, 500),
          identifier: element.getAttribute("data-testid") || element.id || "",
          rect: [
            rect.left + (fullPage ? window.scrollX : 0),
            rect.top + (fullPage ? window.scrollY : 0),
            rect.width,
            rect.height,
          ],
        };
      });
      return { cssWidth, cssHeight, deviceScaleFactor: window.devicePixelRatio || 1, elements };
    },
    { selectors, fullPage },
  );
  const mappedDims = {
    width: dims.width,
    height: dims.height,
    cssWidth: dims.cssWidth ?? extracted.cssWidth,
    cssHeight: dims.cssHeight ?? extracted.cssHeight,
  };
  const elements = extracted.elements
    .filter((element) => element.visible)
    .map((element) => mapDomElement(element, mappedDims, options))
    .filter(Boolean);
  return {
    width: dims.width,
    height: dims.height,
    scale: Math.round((dims.width / mappedDims.cssWidth) * 10000) / 10000,
    elements,
  };
}

export async function captureWithElements(page, imagePath, options = {}) {
  const fullPage = Boolean(options.fullPage);
  const screenshotOptions = options.screenshotOptions || {};
  const image = await page.screenshot({
    ...screenshotOptions,
    path: imagePath,
    fullPage,
  });
  const metrics = await page.evaluate((isFullPage) => ({
    cssWidth: isFullPage ? document.documentElement.scrollWidth : window.innerWidth,
    cssHeight: isFullPage ? document.documentElement.scrollHeight : window.innerHeight,
    deviceScaleFactor: window.devicePixelRatio || 1,
  }), fullPage);
  const fallback = {
    width: Math.round(metrics.cssWidth * metrics.deviceScaleFactor),
    height: Math.round(metrics.cssHeight * metrics.deviceScaleFactor),
  };
  const dimensions = screenshotDimensions(image, fallback);
  const document = await extractDomElements(
    page,
    { ...dimensions, cssWidth: metrics.cssWidth, cssHeight: metrics.cssHeight },
    { ...options, fullPage },
  );
  const parsed = basename(imagePath, extname(imagePath));
  const elementsPath = join(dirname(imagePath), `${parsed}.elements.json`);
  const result = {
    version: 1,
    image: basename(imagePath),
    width: dimensions.width,
    height: dimensions.height,
    scale: document.scale,
    elements: document.elements,
  };
  await writeFile(elementsPath, `${JSON.stringify(result, null, 2)}\n`);
  return { imagePath, elementsPath, document: result };
}
