/*
 * UI Fixer: shared bilingual formatting for browser exports and the CLI.
 * Loaded as a classic script in the browser (window.UIFixerFormat) and with require() from Node or Bun
 * (public/package.json keeps this directory CommonJS inside the ESM package).
 */
(function (root) {
  "use strict";

  var KIND_LABELS = {
    en: { element: "Element", pin: "Pin", rect: "Area", square: "Square" },
    ja: { element: "要素", pin: "ピン", rect: "範囲選択", square: "正方形" },
  };
  var KIND_LABEL = KIND_LABELS.ja;
  var TAGS_BY_LANG = {
    en: ["Layout / Spacing", "Size", "Color / Style", "Copy / Text", "Visual Asset", "Remove", "Motion / Timing"],
    ja: ["位置・余白", "サイズ", "色・質感", "文言変更", "画像・素材", "削除", "動き・モーション"],
  };
  var TAGS = TAGS_BY_LANG.ja;

  function getTags(lang) {
    return TAGS_BY_LANG[lang === "ja" ? "ja" : "en"].slice();
  }

  function pct(value, total) {
    if (!total) return 0;
    return Math.round((value / total) * 10000) / 100;
  }

  function pctRect(rect, width, height) {
    return [pct(rect[0], width), pct(rect[1], height), pct(rect[2], width), pct(rect[3], height)];
  }

  function elementName(element) {
    if (!element) return "";
    return element.label || element.title || element.identifier || "";
  }

  function heading(annotation, lang) {
    var labels = KIND_LABELS[lang];
    var kind = labels[annotation.kind] || annotation.kind;
    var text = "#" + annotation.n + " " + kind;
    if (annotation.kind === "element" && annotation.element) {
      var name = elementName(annotation.element);
      text += " — " + (annotation.element.role || "element") + (name ? (lang === "ja" ? "「" + name + "」" : " \"" + name + "\"") : "");
    }
    return text;
  }

  function quote(text, lang) {
    var body = String(text || "").trim();
    if (!body) return lang === "ja" ? "  > （コメントなし）" : "  > (no note)";
    return body
      .split(/\r?\n/)
      .map(function (line) {
        return "  > " + line;
      })
      .join("\n");
  }

  /*
   * input: { title, createdAt, lang, screens: [{id, name, width, height}], annotations: [...],
   *          round?: number, paths?: { annotated: {screenId: path}, crops: {annotationId: path} } }
   */
  function buildMarkdown(input) {
    var lang = input.lang === "ja" ? "ja" : "en";
    var japanese = lang === "ja";
    var screens = input.screens || [];
    var annotations = (input.annotations || []).slice().sort(function (a, b) {
      return a.n - b.n;
    });
    var paths = input.paths || { annotated: {}, crops: {} };
    var hasRound = typeof input.round === "number" && isFinite(input.round) && input.round > 0;
    var byScreen = {};
    annotations.forEach(function (annotation) {
      (byScreen[annotation.screenId] = byScreen[annotation.screenId] || []).push(annotation);
    });
    var used = screens.filter(function (screen) {
      return byScreen[screen.id];
    });
    var lines = [];
    if (japanese) {
      lines.push("【UI Fixer 修正指示】");
      lines.push("対象: " + (input.title || "UI Fixer"));
      lines.push("作成: " + (input.createdAt || new Date().toISOString()));
      if (hasRound) lines.push("ラウンド: " + input.round);
      lines.push("注釈: " + annotations.length + " 件 / 画面 " + used.length + " 枚");
      lines.push("座標: 画像の左上を原点とする実ピクセル [x, y, w, h] と、画像サイズに対する % [x, y, w, h]");
    } else {
      lines.push("# UI Fixer Instructions");
      lines.push("Target: " + (input.title || "UI Fixer"));
      lines.push("Created: " + (input.createdAt || new Date().toISOString()));
      if (hasRound) lines.push("Round: " + input.round);
      lines.push("Annotations: " + annotations.length + " across " + used.length + " screen(s)");
      lines.push("Coordinates: top-left image pixels [x, y, w, h] and % [x, y, w, h]");
    }
    used.forEach(function (screen) {
      lines.push("");
      var screenKind = screen.kind === "html"
        ? (japanese ? " — インタラクティブ HTML" : " — Interactive HTML")
        : screen.kind === "url"
          ? (japanese ? " — ライブ URL" : " — Live URL")
          : "";
      lines.push("## " + screen.name + screenKind + " (" + screen.width + " × " + screen.height + " px)");
      if (paths.annotated && paths.annotated[screen.id]) {
        lines.push((japanese ? "焼き込み画像: " : "Annotated image: ") + paths.annotated[screen.id]);
      }
      byScreen[screen.id].forEach(function (annotation) {
        var rect = annotation.rect;
        var p = pctRect(rect, screen.width, screen.height);
        lines.push("");
        lines.push("### " + heading(annotation, lang));
        if (annotation.kind === "pin") {
          lines.push(
            (japanese ? "- 座標: " : "- Point: ") +
              "(" + rect[0] + ", " + rect[1] + ") px / (" + p[0] + "%, " + p[1] + "%)"
          );
        } else {
          lines.push(
            (japanese ? "- 座標: " : "- Bounds: ") +
              "[" + rect.join(", ") + "] px / [" + p.map(function (v) { return v + "%"; }).join(", ") + "]"
          );
        }
        if (annotation.element) {
          var meta = [];
          ["role", "subrole", "tag", "label", "title", "identifier"].forEach(function (key) {
            if (annotation.element[key]) meta.push(key + "=" + annotation.element[key]);
          });
          if (meta.length) lines.push((japanese ? "- 要素: " : "- Element: ") + meta.join(" / "));
          if (annotation.element.selector) {
            lines.push((japanese ? "- セレクタ: " : "- Selector: ") + "`" + annotation.element.selector + "`");
          }
        }
        if (annotation.route) lines.push((japanese ? "- ルート: " : "- Route: ") + annotation.route);
        if (annotation.viewport) lines.push((japanese ? "- ビューポート: " : "- Viewport: ") + annotation.viewport);
        if (annotation.motion) lines.push((japanese ? "- モーション: " : "- Motion: ") + annotation.motion);
        if (annotation.tags && annotation.tags.length) {
          lines.push((japanese ? "- 意図: " : "- Intent: ") + annotation.tags.join(", "));
        }
        if (paths.crops && paths.crops[annotation.id]) {
          lines.push((japanese ? "- クロップ: " : "- Crop: ") + paths.crops[annotation.id]);
        }
        lines.push(japanese ? "- コメント:" : "- Note:");
        lines.push(quote(annotation.comment, lang));
      });
    });
    if (!annotations.length) {
      lines.push("");
      lines.push(japanese ? "（注釈はまだありません）" : "(No annotations yet)");
    }
    return lines.join("\n") + "\n";
  }

  var api = {
    buildMarkdown: buildMarkdown,
    pctRect: pctRect,
    KIND_LABEL: KIND_LABEL,
    KIND_LABELS: KIND_LABELS,
    TAGS: TAGS,
    getTags: getTags,
    elementName: elementName,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.UIFixerFormat = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
