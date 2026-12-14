# `.elements.json` schema

UI Fixer optionally reads a JSON file beside each screenshot. For `dashboard.png`, the
companion file is `dashboard.elements.json`. It supplies semantic element bounds so the
studio can snap annotations to controls and identify them in exported instructions.

## Version 1 document

```json
{
  "version": 1,
  "image": "dashboard.png",
  "width": 1440,
  "height": 900,
  "scale": 1,
  "elements": [
    {
      "id": "button-1",
      "role": "button",
      "subrole": "primary",
      "label": "Save changes",
      "title": "Save",
      "value": "Save changes",
      "identifier": "save-button",
      "frame": [1180, 24, 132, 40]
    }
  ]
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | number | Schema version; currently `1`. |
| `image` | string | Screenshot filename this document describes. |
| `width`, `height` | numbers | Screenshot dimensions in pixels. |
| `scale` | number | Pixel-to-source coordinate scale when known (commonly device pixel ratio). |
| `elements` | array | Semantic or interactive controls with screenshot-pixel bounds. |
| `id` | string | Optional stable element identifier. |
| `role` | string | Accessible or platform role, such as `button`, `link`, or `AXButton`. |
| `subrole` | string | Optional more specific role. |
| `label`, `title`, `value`, `identifier` | strings | Optional accessible name, title, current value, and stable identifier. |
| `frame` | `[x, y, width, height]` | Element rectangle in screenshot pixels. |

Fields marked optional may be omitted. `frame` is required. Extra fields are ignored by
the current reader.

## Coordinate system

- The origin `(0, 0)` is the top-left corner of the actual screenshot image.
- Frames use `[x, y, width, height]` in screenshot pixels, not browser CSS pixels.
- For high-DPI screenshots, multiply CSS coordinates by the measured screenshot-to-CSS
  scale. Do not assume the scale is always `2`.
- Clamp the rectangle to `[0, imageWidth] × [0, imageHeight]`; its width and height must
  be positive and it must not extend past the image.
- For a full-page browser screenshot, include each element's document scroll offset before
  scaling. For a viewport screenshot, use viewport-relative coordinates.

## Authoring from common design sources

### Web DOM

Use the zero-dependency helper `adapters/playwright-elements.mjs` with Playwright:

```js
import { captureWithElements } from "./adapters/playwright-elements.mjs";

await captureWithElements(page, "dashboard.png", { fullPage: true });
```

The helper records visible buttons, links, form controls, ARIA-role elements, test IDs,
headings, images with alternative text, and labels. A similar Puppeteer adapter can map
`getBoundingClientRect()` and accessible attributes to this schema. Convert CSS bounds
to screenshot pixels using the actual screenshot dimensions.

### macOS and SwiftUI Accessibility

Walk the accessibility tree with `AXUIElement` or SwiftUI accessibility snapshots. Map
the accessibility role to `role`, the help text to `subrole` or `title`, the label to
`label`, and the identifier to `identifier`. Convert the screen-space frame to
screenshot-relative coordinates by subtracting the screenshot's top-left origin, then
clamp to the image.

### iOS UIKit and SwiftUI

Traverse visible accessibility elements. Map `accessibilityTraits` to `role`,
`accessibilityLabel` to `label`, `accessibilityHint` to `title`, and
`accessibilityIdentifier` to `identifier`. Convert point-based frames to screenshot pixels
using the captured image's measured pixel-to-point scale, then subtract any crop origin.

### Flutter

Read the semantics tree and map each node's semantics role, label, value, and rect to
`role`, `label`, `value`, and `frame`. Use the actual screenshot dimensions to scale the
Flutter logical-pixel bounds.

### Figma

Export the relevant frame as a PNG, then map node IDs, types, names, and absolute bounds
to `id`, `role`, `label`, and `frame`. Scale the absolute Figma bounds to the exported PNG
dimensions and clamp them to the image edges.
