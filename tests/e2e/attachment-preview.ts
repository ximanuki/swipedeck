import { strict as assert } from "node:assert";
import type { Page } from "playwright-core";

export async function assertSharpPreview(page: Page, selector: "#historyTextPreview" | "#chatTextPreview") {
  const viewport = page.viewportSize()!;
  const original = await page.evaluate(() => document.documentElement.dataset.design);
  for (const [width, height] of [[1440, 900], [412, 915], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const design of ["eight", "terminal"]) {
      await page.evaluate(value => { document.documentElement.dataset.design = value; }, design);
      const preview = page.locator(selector);
      assert(await preview.isVisible(), `${selector} hidden at ${width}×${height}`);
      const radii = await preview.evaluate(el => [el, el.querySelector(".chat-text-card")!, el.querySelector(".chat-text-close")!]
        .map(node => getComputedStyle(node).borderRadius));
      assert.deepEqual(radii, ["0px", "0px", "0px"], `${selector} ${design} ${width}×${height}`);
      console.log(selector, design, width, height, radii);
    }
  }
  await page.setViewportSize(viewport);
  await page.evaluate(value => {
    if (value) document.documentElement.dataset.design = value;
    else delete document.documentElement.dataset.design;
  }, original);
}
