/* UI Fixer: browser app. Plain JS, no dependencies. */
(function () {
  "use strict";

  var CONFIG = window.__UI_FIXER__ || { mode: "static", title: "UI Fixer", screens: [] };
  var TOKEN = CONFIG.token || null; try { delete CONFIG.token; } catch (e) {}
  var cfgScript = document.getElementById("ui-fixer-config");
  if (cfgScript && cfgScript.parentNode) cfgScript.parentNode.removeChild(cfgScript);
  var Format = window.UIFixerFormat;
  var STATIC = CONFIG.mode === "static";
  // Live prototypes and --url apps run on a separate loopback origin (PreviewPort). The Studio
  // never reads that document: it only exchanges origin-pinned postMessage with the preview bridge.
  var PREVIEW_ORIGIN = !STATIC && typeof CONFIG.previewOrigin === "string" && /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(CONFIG.previewOrigin)
    ? CONFIG.previewOrigin
    : null;
  var BRIDGE_SOURCE = STATIC && typeof CONFIG.bridgeSource === "string" ? CONFIG.bridgeSource : "";
  var SANDBOX_LIVE = "allow-scripts allow-same-origin allow-forms allow-popups";
  var SANDBOX_STATIC = "allow-scripts";
  var CHANNEL_OUT = "ui-fixer-studio";
  var CHANNEL_IN = "ui-fixer-bridge";
  var IS_MAC = /Mac|iPhone|iPad|iPod/i.test(
    (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent || ""
  );
  var MOD_EN = IS_MAC ? "Cmd" : "Ctrl";
  var MOD_JA = IS_MAC ? "⌘" : "Ctrl+";
  var REDO_EN = IS_MAC ? "Cmd+Shift+Z" : "Ctrl+Shift+Z";
  var REDO_JA = IS_MAC ? "⌘⇧Z" : "Ctrl+Shift+Z";
  var KBD_PASTE = IS_MAC ? "⌘V" : "Ctrl+V";
  var KBD_SAVE = IS_MAC ? "⌘↵" : "Ctrl+↵";
  var ZOOM_SCROLL_EN = MOD_EN + "+scroll";
  var ZOOM_SCROLL_JA = IS_MAC ? "⌘+スクロール" : "Ctrl+スクロール";
  var DRAG_THRESHOLD = 6;
  // Full-page live height: never taller than this (Chrome's practical canvas / texture limit).
  var MAX_DOC_HEIGHT = 16384;
  // A same-origin preview can forge doc-size { rebase: true }: restart the measurement at most this often.
  var REBASE_INTERVAL_MS = 1500;
  var PANELS_KEY = "ui-fixer:panels";
  var SVG_NS = "http://www.w3.org/2000/svg";
  var COLORS = { element: "#A4DAC6", pin: "#F87171", rect: "#F87171", square: "#FCD34D" };
  var INKS = { element: "#0D1110", pin: "#1B0D0D", rect: "#1B0D0D", square: "#241C02" };
  var STRINGS = {
    en: {
      tools: "Tools", history: "History", zoom: "Zoom", language: "Language", screens: "Screens",
      notes: "Notes", close: "Close", annotations: "Annotations", toolSmart: "Smart", toolPin: "Element / Pin", toolRect: "Area",
      toolSmartTitle: "Smart (V): click to auto-select an element or place a pin; drag to mark an area; hold Shift to lock 1:1 square",
      toolPinTitle: "Element / Pin (P)", toolRectTitle: "Area (R): drag to mark an area; hold Shift to lock 1:1 square",
      toolPan: "Pan", toolPanTitle: "Pan (H): drag to move the canvas", dockPin: "Pin", dockRect: "Area", dockExport: "Export",
      undoTitle: "Undo (" + MOD_EN + "+Z)", redoTitle: "Redo (" + REDO_EN + ")", zoomOutTitle: "Zoom out (-)",
      toggleOverlayHideTitle: "Hide annotations on canvas (O)", toggleOverlayShowTitle: "Show annotations on canvas (O)",
      zoomInTitle: "Zoom in (+)", zoomFitTitle: "Fit (0)", zoom100Title: "Actual size (1)",
      fit: "Fit", dropImages: "Drop images", pasteToAdd: "to paste",
      dropzoneTitle: "Drop images, paste with " + MOD_EN + "+V, or click to choose", emptyTitle: "No images loaded.",
      emptyHint: "Drop images into the left panel or paste with", toolHintSmart: "Click to auto-select an element or place a pin; drag to mark an area (hold Shift for 1:1 square) · 2-finger swipe / hold Space to pan · pinch / " + ZOOM_SCROLL_EN + " to zoom",
      toolHintPin: "Click to auto-select an element, or place a pin if no element is found",
      toolHintRect: "Drag to mark an area; hold Shift to lock 1:1 square",
      toolHintPan: "Drag to pan · H",
      touchHintSmart: "Tap to auto-select an element or place a pin; drag to mark an area · two-finger pinch to zoom and pan",
      touchHintPin: "Tap to auto-select an element or place a pin",
      touchHintRect: "Drag to mark an area",
      touchHintPan: "Drag to pan · use two fingers to zoom and pan",
      element: "Element", pin: "Pin", rectangle: "Area", square: "Square",
      commentPlaceholder: "Describe the UI change you want...", delete: "Delete", cancel: "Cancel",
      save: "Save", thisScreen: "This screen", allScreens: "All screens",
      exportInstructions: "Export & Copy Fix Prompt", fixInstructions: "Fix Instructions",
      closeTitle: "Close (Esc)", copyClipboard: "Copy to clipboard", added: "Added",
      emptyAnnotationsAll: "No annotations yet.", emptyAnnotationsScreen: "No annotations on this screen yet. Click or drag on the image to add one.",
      edit: "Edit", deleteTitle: "Delete", noName: "(unnamed)", noComment: "No note",
      imageLoadError: "Unable to load image", imageTypeError: "Only PNG, JPEG, and WebP images can be added",
      tooLarge: " exceeds 20 MB", addedToast: " added", addFailed: "Could not add image: ",
      imageReadError: "Unable to read image", noAnnotations: "There are no annotations yet",
      exporting: "Exporting images...", cropCount: " crop(s): ", copyFailed: "Select and copy from the text field",
      copiedInstructions: "Fix instructions copied", copyInstructionsFallback: "Select and copy from the text field",
      savedTo: "Saved to: ", savedInBrowser: "Saved in this browser. Use the buttons below to download the files.",
      exportFailed: "Could not export: ", saved: "Saved", browserSaved: "Saved in this browser",
      bakedPng: "Annotated PNG", cropPng: "Crop PNG", copied: "Copied",
      copyFailedShort: "Could not copy. Select the text and press " + MOD_EN + "+C to copy",
      browserDraft: "Browser draft", savedSession: "Saved session", roundLabel: "Round", modeServer: "Server",
      modeStatic: "Static", restoredFrom: "Restored ", restoredCount: " annotation(s) from ",
      loadFailed: "Could not load screens: ", uploadInvalid: "Could not add file: ",
      hintPan: "2-finger swipe / hold Space to pan", hintZoom: "pinch / " + ZOOM_SCROLL_EN + " to zoom",
      interact: "Interact", annotate: "Annotate", viewport: "Viewport", route: "Route", reload: "Reload",
      speed: "Speed", freeze: "Freeze", resume: "Resume",
      presetDesktop: "Desktop 1440×900", presetTablet: "Tablet 820×1180", presetMobile: "Mobile 390×844",
      heightMode: "Height", fullHeight: "Full", fixedHeight: "Fixed",
      fullHeightTitle: "Full page: the frame grows to the whole document height at the preset width",
      fixedHeightTitle: "Fixed viewport: the frame keeps the preset height (test 100vh, sticky and inner scrolling)",
      collapseLeftTitle: "Hide the screens panel ([) · \\ hides both panels",
      collapseRightTitle: "Hide the notes panel (]) · \\ hides both panels",
      expandLeftTitle: "Show the screens panel ([)", expandRightTitle: "Show the notes panel (])",
      quickExport: "Export", quickExportTitle: "Export & Copy Fix Prompt",
    },
    ja: {
      tools: "ツール", history: "履歴", zoom: "ズーム", language: "言語", screens: "画面",
      notes: "注釈", close: "閉じる", annotations: "注釈一覧", toolSmart: "スマート", toolPin: "要素・ピン", toolRect: "範囲選択",
      toolSmartTitle: "スマート (V)：クリックで要素を自動選択またはピンを配置、ドラッグで範囲選択、Shift で 1:1 正方形に固定",
      toolPinTitle: "要素・ピン (P)", toolRectTitle: "範囲選択 (R)：ドラッグで範囲を指定、Shift で 1:1 正方形に固定",
      toolPan: "移動", toolPanTitle: "移動 (H)：ドラッグでキャンバスを移動", dockPin: "ピン", dockRect: "範囲選択", dockExport: "出力",
      undoTitle: "元に戻す (" + MOD_JA + "Z)", redoTitle: "やり直す (" + REDO_JA + ")", zoomOutTitle: "縮小 (-)",
      toggleOverlayHideTitle: "キャンバス上の修正指示を隠す (O)", toggleOverlayShowTitle: "キャンバス上の修正指示を表示 (O)",
      zoomInTitle: "拡大 (+)", zoomFitTitle: "画面に合わせる (0)", zoom100Title: "等倍 (1)",
      fit: "フィット", dropImages: "画像をドロップ", pasteToAdd: "で貼り付け",
      dropzoneTitle: "画像をドロップ、" + KBD_PASTE + " で貼り付け、またはクリックで選択", emptyTitle: "画像がありません。",
      emptyHint: "左の枠へドロップするか", toolHintSmart: "クリックで要素を自動選択、またはピンを配置／ドラッグで範囲選択（Shift で 1:1 正方形）／2本指スワイプ・Space 長押しでパン／ピンチ・" + ZOOM_SCROLL_JA + "でズーム",
      toolHintPin: "クリックで要素を自動選択して注釈を追加。要素がなければピンを配置",
      toolHintRect: "ドラッグで範囲選択（Shift で 1:1 正方形に固定）",
      toolHintPan: "ドラッグで移動 · H",
      touchHintSmart: "タップで要素を自動選択またはピンを配置、ドラッグで範囲選択 · 2本指でズームと移動",
      touchHintPin: "タップで要素を自動選択、要素がなければピンを配置",
      touchHintRect: "ドラッグで範囲選択",
      touchHintPan: "ドラッグで移動 · 2本指でズームと移動",
      element: "要素", pin: "ピン", rectangle: "範囲選択", square: "正方形",
      commentPlaceholder: "変更したい内容を入力してください", delete: "削除", cancel: "キャンセル",
      save: "保存", thisScreen: "この画面", allScreens: "全画面",
      exportInstructions: "修正指示を保存・コピー", fixInstructions: "修正指示",
      closeTitle: "閉じる (Esc)", copyClipboard: "クリップボードへコピー", added: "追加",
      emptyAnnotationsAll: "まだ注釈がありません。", emptyAnnotationsScreen: "この画面にはまだ注釈がありません。画像をクリックするかドラッグして追加します。",
      edit: "編集", deleteTitle: "削除", noName: "(名前なし)", noComment: "コメント未入力",
      imageLoadError: "画像を読み込めません", imageTypeError: "PNG / JPEG / WebP の画像だけ追加できます",
      tooLarge: " は 20 MB を超えています", addedToast: " を追加しました", addFailed: "追加できませんでした: ",
      imageReadError: "画像を読み込めません", noAnnotations: "まだ注釈がありません",
      exporting: "画像を書き出しています…", cropCount: " 件のクロップ: ", copyFailed: "下の欄から選択してコピーしてください",
      copiedInstructions: "修正指示をコピーしました", copyInstructionsFallback: "下の欄から選択してコピーしてください",
      savedTo: "保存先: ", savedInBrowser: "ブラウザに自動保存しました。ファイルは下のボタンから保存できます。",
      exportFailed: "書き出せませんでした: ", saved: "保存しました", browserSaved: "ブラウザに保存しました",
      bakedPng: "焼き込み PNG", cropPng: "クロップ PNG", copied: "コピーしました",
      copyFailedShort: "コピーできませんでした。選択して " + MOD_JA + "C でコピーしてください",
      browserDraft: "ブラウザの下書き", savedSession: "保存済みセッション", roundLabel: "ラウンド", modeServer: "ローカル",
      modeStatic: "静的HTML", restoredFrom: "から ", restoredCount: " 件の注釈を復元しました",
      loadFailed: "画面を読み込めませんでした: ", uploadInvalid: "追加できませんでした: ",
      hintPan: "2本指スワイプ・Space 長押しでパン", hintZoom: "ピンチ・" + ZOOM_SCROLL_JA + "でズーム",
      interact: "操作", annotate: "注釈", viewport: "画面サイズ", route: "ルート", reload: "再読み込み",
      speed: "速度", freeze: "一時停止", resume: "再開",
      presetDesktop: "デスクトップ 1440×900", presetTablet: "タブレット 820×1180", presetMobile: "モバイル 390×844",
      heightMode: "高さ", fullHeight: "フルページ", fixedHeight: "固定",
      fullHeightTitle: "フルページ：プリセットの幅のまま、ページ全体の高さまで枠を広げます",
      fixedHeightTitle: "固定：枠をプリセットの高さに保ちます（100vh・sticky・内部スクロールの確認用）",
      collapseLeftTitle: "画面パネルを隠す ([) · \\ で左右とも隠す",
      collapseRightTitle: "注釈パネルを隠す (]) · \\ で左右とも隠す",
      expandLeftTitle: "画面パネルを表示 ([)", expandRightTitle: "注釈パネルを表示 (])",
      quickExport: "出力", quickExportTitle: "修正指示を保存・コピー",
    },
  };
  var TAG_TRANSLATIONS = {
    "Layout / Spacing": "位置・余白", "Size": "サイズ", "Color / Style": "色・質感",
    "Copy / Text": "文言変更", "Visual Asset": "画像・素材", "Remove": "削除",
    "Motion / Timing": "動き・モーション",
  };
  var TOOL_HINTS = {};
  var activeStrings = STRINGS.en;

  function t(key) {
    return activeStrings[key] || STRINGS.en[key] || key;
  }

  function translatedTag(tag, lang) {
    var en = Object.keys(TAG_TRANSLATIONS).find(function (key) {
      return key === tag || TAG_TRANSLATIONS[key] === tag;
    });
    if (!en) return tag;
    return lang === "ja" ? TAG_TRANSLATIONS[en] : en;
  }

  function toolHintsFor(lang) {
    var strings = STRINGS[lang];
    return {
      smart: strings.toolHintSmart,
      pin: strings.toolHintPin,
      rect: strings.toolHintRect,
      pan: strings.toolHintPan,
    };
  }

  function hintForTool(tool) {
    var strings = STRINGS[state.lang];
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) {
      return strings["touchHint" + tool.charAt(0).toUpperCase() + tool.slice(1)] || TOOL_HINTS[tool] || "";
    }
    return TOOL_HINTS[tool] || "";
  }
  var ICONS = {
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19l1-4 9.5-9.5 3 3L9 18z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  // Monochrome canvas-annotation visibility icons (#toggleOverlayBtn): open eye = shown, struck eye = hidden.
  var EYE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
  var EYE_OFF_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.8 5.8A9.6 9.6 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a16.4 16.4 0 01-2.9 3.7M6.5 7.2C3.9 9 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.6 0 3-.4 4.3-1.1M10 10a2.8 2.8 0 004 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

  // ------------------------------------------------------------------ state

  var state = {
    screens: [],
    currentId: null,
    annotations: [],
    selectedId: null,
    tool: "smart",
    filter: "screen",
    zoom: 1,
    panX: 0,
    panY: 0,
    undo: [],
    redo: [],
    popover: null, // { id, isNew }
    hoverElement: null,
    space: false,
    hideAnnotations: false, // session-only: canvas markers hidden, Notes / counts / export untouched
    peekAnnotationId: null, // session-only: the one Notes card shown while markers are hidden
    seq: 1,
    nextN: 1, // display numbers are immutable: deleting #1 never turns #2 into #1
    round: 0, // last exported round (server mode)
    lang: "en",
    liveMode: "interact",
    motionSpeed: 1,
    motionPaused: false,
    liveRoute: "",
    bridgeReady: false,
    docSeq: 0, // bumped whenever the live frame is reset to its preset size for a fresh measurement
    panels: { left: false, right: false }, // desktop (>= 1025px) collapsed side panels
  };
  var bridgeSeq = 0;
  // True until the user zooms or pans: late doc-size updates (images, fonts) may re-fit the view.
  var autoFitPending = true;
  var lastViewportBox = null;
  var bridgePending = {};
  var hoverRequest = null;
  var gesture = null;
  // Space-hold glide: the last pointer position while Space is held with no button down (null = re-anchor on next move).
  var spacePan = null;
  var activeTouches = new Map();
  var pinchEndedCooldown = false;
  var openDrawer = null;
  var layoutBreakpoint = null;
  var isLandscape = window.innerWidth > window.innerHeight;
  var imageCache = {};
  var activeToastRenderer = null;
  var statusMessage = null;

  var $ = function (id) {
    return document.getElementById(id);
  };
  var el = {
    title: $("title"),
    modeBadge: $("modeBadge"),
    thumbs: $("thumbs"),
    screenCount: $("screenCount"),
    dropzone: $("dropzone"),
    fileInput: $("fileInput"),
    stage: $("stage"),
    viewport: $("viewport"),
    world: $("world"),
    shot: $("shot"),
    liveFrame: $("liveFrame"),
    liveBar: $("liveBar"),
    liveHeightMode: $("liveHeightMode"),
    collapseLeftBtn: $("collapseLeftBtn"),
    collapseRightBtn: $("collapseRightBtn"),
    expandLeftBtn: $("expandLeftBtn"),
    expandRightBtn: $("expandRightBtn"),
    stageRightPills: $("stageRightPills"),
    stageScreenCount: $("stageScreenCount"),
    stageAnnCount: $("stageAnnCount"),
    stageQuickExport: $("stageQuickExport"),
    liveReload: $("liveReload"),
    routeInput: $("routeInput"),
    viewportPreset: $("viewportPreset"),
    motionSpeed: $("motionSpeed"),
    motionFreeze: $("motionFreeze"),
    overlay: $("overlay"),
    hoverTag: $("hoverTag"),
    dims: $("dims"),
    hint: $("hint"),
    empty: $("empty"),
    popover: $("popover"),
    popBadge: $("popBadge"),
    popKind: $("popKind"),
    popMeta: $("popMeta"),
    popMotion: $("popMotion"),
    popTags: $("popTags"),
    popText: $("popText"),
    popDelete: $("popDelete"),
    popCancel: $("popCancel"),
    cards: $("cards"),
    annCount: $("annCount"),
    exportBtn: $("exportBtn"),
    status: $("status"),
    undoBtn: $("undoBtn"),
    redoBtn: $("redoBtn"),
    toggleOverlayBtn: $("toggleOverlayBtn"),
    zoomLabel: $("zoomLabel"),
    modal: $("modal"),
    modalTitle: $("modalTitle"),
    modalSub: $("modalSub"),
    modalText: $("modalText"),
    modalFiles: $("modalFiles"),
    modalActions: $("modalActions"),
    modalCopy: $("modalCopy"),
    modalClose: $("modalClose"),
    toast: $("toast"),
    langToggle: document.querySelector(".lang-toggle"),
    drawerScrim: $("drawerScrim"),
  };

  // ------------------------------------------------------------------ helpers

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function normalizeWheelDelta(e) {
    var dx = e.deltaX;
    var dy = e.deltaY;
    if (e.deltaMode === 1) {
      dx *= 16;
      dy *= 16;
    } else if (e.deltaMode === 2) {
      var vh = el.viewport.clientHeight || 600;
      dx *= vh;
      dy *= vh;
    }
    return { dx: dx, dy: dy };
  }

  function panCanvasByWheel(dx, dy, shiftKey) {
    autoFitPending = false;
    if (dx === 0 && shiftKey) {
      dx = dy;
      dy = 0;
    }
    state.panX -= dx;
    state.panY -= dy;
    state.hoverElement = null;
    el.hoverTag.hidden = true;
    applyTransform();
  }

  function setLocalizedText(element, text) {
    if (!element) return;
    (element.querySelector(".i18n-label") || element).textContent = text;
  }

  function setStableLabel(element, enText, jaText, initialText) {
    if (!element) return;
    var stable = element.querySelector(".i18n-stable");
    if (stable) {
      setLocalizedText(stable, initialText);
      return;
    }
    stable = node("span", "i18n-stable");
    stable.setAttribute("data-en", enText);
    stable.setAttribute("data-ja", jaText);
    var label = node("span", "i18n-label", initialText);
    stable.appendChild(label);
    element.textContent = "";
    element.appendChild(stable);
  }

  function stabilizeCompoundButton(button, variants) {
    if (!button || button.classList.contains("has-stable-btn")) return;
    var content = node("span", "btn-content");
    while (button.firstChild) content.appendChild(button.firstChild);
    button.appendChild(content);
    variants.forEach(function (variant) {
      var sizer = node("span", "btn-sizer");
      sizer.setAttribute("aria-hidden", "true");
      if (variant.icon) sizer.appendChild(node("span", "sizer-icon"));
      var text = node("span", "sizer-text");
      text.setAttribute("data-text", variant.text);
      sizer.appendChild(text);
      if (variant.kbd) {
        var kbd = node("kbd", "sizer-kbd");
        kbd.setAttribute("data-text", variant.kbd);
        sizer.appendChild(kbd);
      }
      if (variant.count) {
        var count = node("span", "count sizer-count");
        count.setAttribute("data-text", variant.count);
        sizer.appendChild(count);
      }
      button.appendChild(sizer);
    });
    button.classList.add("has-stable-btn");
  }

  function initStableI18nWidths() {
    document.querySelectorAll(".topbar .tool").forEach(function (button) {
      var label = button.querySelector("[data-i18n]");
      var key = label && label.getAttribute("data-i18n");
      if (!key) return;
      var kbd = button.querySelector("kbd");
      stabilizeCompoundButton(button, [
        { icon: true, text: STRINGS.en[key] || label.textContent, kbd: kbd ? kbd.textContent : "" },
        { icon: true, text: STRINGS.ja[key] || label.textContent, kbd: kbd ? kbd.textContent : "" },
      ]);
    });
    document.querySelectorAll(".live-mode-button").forEach(function (button) {
      var label = button.querySelector("[data-i18n]");
      var key = label && label.getAttribute("data-i18n");
      if (!key) return;
      var kbd = button.querySelector("kbd");
      stabilizeCompoundButton(button, [
        { text: STRINGS.en[key] || label.textContent, kbd: kbd ? kbd.textContent : "" },
        { text: STRINGS.ja[key] || label.textContent, kbd: kbd ? kbd.textContent : "" },
      ]);
    });
    if (el.motionFreeze) {
      stabilizeCompoundButton(el.motionFreeze, [
        { text: STRINGS.en.resume, kbd: "F" },
        { text: STRINGS.ja.freeze, kbd: "F" },
      ]);
    }
    document.querySelectorAll(".drawer-toggle").forEach(function (button) {
      var label = button.querySelector("[data-i18n]");
      var key = label && label.getAttribute("data-i18n");
      if (!key) return;
      stabilizeCompoundButton(button, [
        { text: STRINGS.en[key] || label.textContent, count: "99" },
        { text: STRINGS.ja[key] || label.textContent, count: "99" },
      ]);
    });

    // Floating re-expand pills (desktop, collapsed panels): icon + label (+ count) sized for EN and JA.
    [[el.expandLeftBtn, "screens", true], [el.expandRightBtn, "notes", true], [el.stageQuickExport, "quickExport", false]].forEach(function (entry) {
      if (!entry[0]) return;
      stabilizeCompoundButton(entry[0], [
        { icon: true, text: STRINGS.en[entry[1]], count: entry[2] ? "99" : "" },
        { icon: true, text: STRINGS.ja[entry[1]], count: entry[2] ? "99" : "" },
      ]);
    });

    ["#zoomFit", "#liveReload", ".panel .seg button", ".live-control > span", ".filmstrip .pane-head > span", "#liveHeightMode button"].forEach(function (selector) {
      document.querySelectorAll(selector).forEach(function (element) {
        if (!element.hasAttribute("data-i18n")) return;
        var key = element.getAttribute("data-i18n");
        setStableLabel(element, STRINGS.en[key] || element.textContent, STRINGS.ja[key] || element.textContent, STRINGS.en[key] || element.textContent);
      });
    });
    setStableLabel(
      el.modeBadge,
      STATIC ? STRINGS.en.modeStatic : STRINGS.en.modeServer,
      STATIC ? STRINGS.ja.modeStatic : STRINGS.ja.modeServer,
      STATIC ? STRINGS.en.modeStatic : STRINGS.en.modeServer
    );
  }

  function currentScreen() {
    for (var i = 0; i < state.screens.length; i++) if (state.screens[i].id === state.currentId) return state.screens[i];
    return null;
  }

  function screenById(id) {
    for (var i = 0; i < state.screens.length; i++) if (state.screens[i].id === id) return state.screens[i];
    return null;
  }

  function annotationById(id) {
    for (var i = 0; i < state.annotations.length; i++) if (state.annotations[i].id === id) return state.annotations[i];
    return null;
  }

  function newId() {
    var id;
    do {
      id = "a" + state.seq++;
    } while (annotationById(id));
    return id;
  }

  /**
   * Keeps display numbers stable: an annotation keeps its `n` for life, new ones take state.nextN,
   * and only missing or duplicated numbers (legacy data) are filled in.
   */
  function ensureNumbers() {
    var seen = {};
    var highest = 0;
    state.annotations.forEach(function (a) {
      var n = Number(a.n);
      if (Number.isInteger(n) && n > 0 && !seen[n]) {
        seen[n] = true;
        if (n > highest) highest = n;
      } else {
        a.n = 0;
      }
    });
    if (state.nextN <= highest) state.nextN = highest + 1;
    state.annotations.forEach(function (a) {
      if (!a.n) a.n = state.nextN++;
    });
  }

  function node(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  function svg(tag, attrs, parent) {
    var n = document.createElementNS(SVG_NS, tag);
    for (var key in attrs) if (attrs[key] != null) n.setAttribute(key, String(attrs[key]));
    if (parent) parent.appendChild(n);
    return n;
  }

  var toastTimer = 0;
  function toast(message, isError, renderer) {
    activeToastRenderer = renderer || null;
    el.toast.textContent = message;
    el.toast.classList.toggle("error", !!isError);
    el.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.classList.remove("show");
      activeToastRenderer = null;
    }, 2600);
  }

  function setStatus(key, value) {
    statusMessage = key ? { key: key, value: value } : null;
    if (!statusMessage) {
      el.status.textContent = "";
      return;
    }
    if (key === "exporting" || key === "savedInBrowser") {
      el.status.textContent = t(key);
    } else if (key === "savedTo" || key === "exportFailed") {
      el.status.textContent = t(key) + (value || "");
    } else if (key === "restored") {
      el.status.textContent =
        state.lang === "ja"
          ? t(value.source) + "から " + value.count + " 件の注釈を復元しました"
          : "Restored " + value.count + " annotation(s) from " + t(value.source);
    }
  }

  function storageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  function kindLabel(kind) {
    return Format.KIND_LABELS[state.lang][kind] || kind;
  }

  function renderPopoverTags() {
    if (!state.popover) return;
    el.popTags.textContent = "";
    Format.getTags(state.lang).forEach(function (tag) {
      var selected = state.popover.tags.some(function (value) {
        return translatedTag(value, state.lang) === tag;
      });
      var b = node("button", "tag" + (selected ? " on" : ""), tag);
      b.type = "button";
      b.addEventListener("click", function () {
        var index = state.popover.tags.findIndex(function (value) {
          return translatedTag(value, state.lang) === tag;
        });
        if (index >= 0) state.popover.tags.splice(index, 1);
        else state.popover.tags.push(tag);
        b.classList.toggle("on", index < 0);
      });
      el.popTags.appendChild(b);
    });
  }

  function applyLanguage(lang, persist) {
    state.lang = lang === "ja" ? "ja" : "en";
    activeStrings = STRINGS[state.lang];
    TOOL_HINTS = toolHintsFor(state.lang);
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach(function (element) {
      setLocalizedText(element, t(element.getAttribute("data-i18n")));
    });
    document.querySelectorAll("[data-i18n-title]").forEach(function (element) {
      element.title = t(element.getAttribute("data-i18n-title"));
    });
    document.querySelectorAll("[data-i18n-aria-label]").forEach(function (element) {
      element.setAttribute("aria-label", t(element.getAttribute("data-i18n-aria-label")));
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach(function (element) {
      element.setAttribute("placeholder", t(element.getAttribute("data-i18n-placeholder")));
    });
    document.querySelectorAll("[data-kbd]").forEach(function (element) {
      var kind = element.getAttribute("data-kbd");
      element.textContent = kind === "paste" ? KBD_PASTE : kind === "save" ? KBD_SAVE : element.textContent;
    });
    setLocalizedText(el.modeBadge, STATIC ? t("modeStatic") : t("modeServer"));
    if (el.langToggle) {
      el.langToggle.querySelectorAll("[data-lang]").forEach(function (button) {
        var active = button.getAttribute("data-lang") === state.lang;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
    }
    state.annotations.forEach(function (annotation) {
      annotation.tags = (annotation.tags || []).map(function (tag) {
        return translatedTag(tag, state.lang);
      });
    });
    if (state.popover) {
      state.popover.tags = state.popover.tags.map(function (tag) {
        return translatedTag(tag, state.lang);
      });
      var current = annotationById(state.popover.id);
      if (current) el.popKind.textContent = kindLabel(current.kind);
      renderPopoverTags();
    }
    el.modalTitle.textContent = t("fixInstructions");
    el.modalCopy.textContent = t("copyClipboard");
    if (el.viewportPreset) {
      el.viewportPreset.options[0].textContent = t("presetDesktop");
      el.viewportPreset.options[1].textContent = t("presetTablet");
      el.viewportPreset.options[2].textContent = t("presetMobile");
    }
    if (activeToastRenderer && el.toast.classList.contains("show")) el.toast.textContent = activeToastRenderer();
    document.querySelectorAll(".dl[data-download-key]").forEach(function (button) {
      button.lastChild.textContent = t(button.getAttribute("data-download-key"));
    });
    renderTools();
    renderMotionControls();
    renderAll();
    if (statusMessage) setStatus(statusMessage.key, statusMessage.value);
    if (persist) storageSet("ui-fixer:lang", state.lang);
  }

  function api(path, body) {
    var init = { headers: {} };
    if (body !== undefined) {
      init.method = "POST";
      init.headers["content-type"] = "application/json";
      init.headers["x-ui-fixer-token"] = TOKEN;
      init.body = JSON.stringify(body);
    }
    return fetch((CONFIG.apiBase || "") + path, init).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) throw new Error(data && data.error ? data.error : "HTTP " + res.status);
        return data;
      });
    });
  }

  function elementsOf(screen) {
    if (!screen || !screen.elements || !screen.elements.elements) return [];
    if (screen._elements) return screen._elements;
    var doc = screen.elements;
    var sx = doc.width ? screen.width / doc.width : 1;
    var sy = doc.height ? screen.height / doc.height : 1;
    var limit = screen.width * screen.height * 0.9;
    screen._elements = doc.elements
      .map(function (e) {
        var f = e.frame;
        return {
          role: e.role,
          subrole: e.subrole,
          label: e.label || e.value,
          title: e.title,
          identifier: e.identifier,
          rect: [Math.round(f[0] * sx), Math.round(f[1] * sy), Math.round(f[2] * sx), Math.round(f[3] * sy)],
        };
      })
      .filter(function (e) {
        return e.rect[2] > 0 && e.rect[3] > 0 && e.rect[2] * e.rect[3] < limit;
      })
      .sort(function (a, b) {
        return a.rect[2] * a.rect[3] - b.rect[2] * b.rect[3];
      });
    return screen._elements;
  }

  // ------------------------------------------------------------------ preview bridge (postMessage)

  function frameWindow() {
    return el.liveFrame ? el.liveFrame.contentWindow : null;
  }

  /** Sends one message to the preview bridge, pinned to PreviewPort (or "*" for the opaque static srcdoc). */
  function sendToBridge(message) {
    var target = frameWindow();
    if (!target || !isLiveScreen(currentScreen())) return false;
    if (!STATIC && !PREVIEW_ORIGIN) return false;
    // Until the bridge answers "ready" the frame may still be about:blank or mid-navigation;
    // only the handshake goes out then (state is re-sent on "ready").
    if (message.type !== "hello" && !state.bridgeReady) return false;
    message.channel = CHANNEL_OUT;
    try {
      target.postMessage(message, STATIC ? "*" : PREVIEW_ORIGIN);
      return true;
    } catch (e) {
      return false;
    }
  }

  function sendMotionState() {
    sendToBridge({ type: "motion", speed: state.motionSpeed, paused: state.motionPaused });
  }

  function sendModeState() {
    sendToBridge({ type: "mode", mode: state.liveMode, pan: !!(state.space || state.tool === "pan") });
  }

  /** Asks the bridge which element sits at (x, y) in preview CSS pixels; resolves null on timeout. */
  function queryLiveElement(x, y) {
    return new Promise(function (resolve) {
      if (!state.bridgeReady) {
        resolve(null);
        return;
      }
      var id = "h" + ++bridgeSeq;
      var timer = setTimeout(function () {
        delete bridgePending[id];
        resolve(null);
      }, 600);
      bridgePending[id] = function (element) {
        clearTimeout(timer);
        delete bridgePending[id];
        resolve(element);
      };
      if (!sendToBridge({ type: "hitTest", id: id, x: x, y: y })) bridgePending[id](null);
    });
  }

  function validLiveElement(element, screen) {
    if (!element || typeof element !== "object" || !Array.isArray(element.rect) || element.rect.length !== 4) return null;
    var rect = element.rect.map(Number);
    if (!rect.every(function (v) { return isFinite(v); })) return null;
    var text = function (value, max) {
      return typeof value === "string" ? value.slice(0, max) : "";
    };
    var x = clamp(Math.round(rect[0]), 0, screen.width);
    var y = clamp(Math.round(rect[1]), 0, screen.height);
    return {
      role: text(element.role, 80),
      tag: text(element.tag, 40),
      label: text(element.label, 200),
      title: text(element.title, 200),
      identifier: text(element.identifier, 200),
      selector: text(element.selector, 500),
      rect: [x, y, clamp(Math.round(rect[2]), 0, screen.width - x), clamp(Math.round(rect[3]), 0, screen.height - y)],
      route: text(element.route, 500),
      viewport: viewportLabel(screen),
      motion: text(element.motion, 500),
    };
  }

  function handleBridgeMessage(event) {
    var frame = frameWindow();
    if (!frame || event.source !== frame) return;
    if (STATIC) {
      if (event.origin !== "null") return;
    } else if (!PREVIEW_ORIGIN || event.origin !== PREVIEW_ORIGIN) {
      return;
    }
    var data = event.data;
    if (!data || typeof data !== "object" || data.channel !== CHANNEL_IN) return;
    var screen = currentScreen();
    if (!isLiveScreen(screen)) return;
    switch (data.type) {
      case "ready":
        setBridgeReady(true);
        if (typeof data.route === "string") setLiveRoute(data.route);
        sendMotionState();
        sendModeState();
        break;
      case "route":
        if (typeof data.route === "string") setLiveRoute(data.route);
        break;
      case "hit":
        if (typeof data.id === "string" && bridgePending[data.id]) bridgePending[data.id](validLiveElement(data.element, screen));
        break;
      case "doc-size":
        applyDocSize(data, screen);
        break;
      case "space":
        if (!data.down) {
          setSpacePan(false);
          break;
        }
        if (!el.modal.hidden || state.popover || openDrawer || isTyping(document.activeElement)) return;
        setSpacePan(true);
        break;
      case "key":
        if (state.popover || !el.modal.hidden) return;
        if (data.key === "[" || data.key === "]" || data.key === "\\") {
          panelShortcut(data.key);
        } else if (data.key === "o") {
          if (openDrawer || isTyping(document.activeElement)) return;
          toggleAnnotationsVisible();
        } else if (data.key === "f") {
          toggleMotionFreeze();
        } else if (data.key === "i" || data.key === "a") {
          state.liveMode = data.key === "i" ? "interact" : "annotate";
          if (data.key === "i") state.peekAnnotationId = null;
          renderTools();
          renderOverlay();
        }
        break;
      case "wheel":
        if (data.action === "zoom") {
          var frameRect = el.liveFrame.getBoundingClientRect();
          var viewportRect = el.viewport.getBoundingClientRect();
          var amount = clamp(Number(data.deltaY) || 0, -100, 100);
          var factor = Math.exp(-amount * (data.ctrlKey ? 0.01 : 0.004));
          zoomTo(
            state.zoom * factor,
            frameRect.left - viewportRect.left + (Number(data.clientX) || 0) * state.zoom,
            frameRect.top - viewportRect.top + (Number(data.clientY) || 0) * state.zoom
          );
        } else if (data.action === "pan") {
          panCanvasByWheel(Number(data.dx) || 0, Number(data.dy) || 0, !!data.shiftKey);
        }
        break;
      default:
        break;
    }
  }

  window.addEventListener("message", handleBridgeMessage);

  /** Mirrors the handshake on the frame element (data-bridge="ready|pending") for tests and styling. */
  function setBridgeReady(ready) {
    state.bridgeReady = !!ready;
    if (el.liveFrame) el.liveFrame.setAttribute("data-bridge", ready ? "ready" : "pending");
  }

  function setLiveRoute(route) {
    state.liveRoute = String(route).slice(0, 2000);
    var screen = currentScreen();
    if (screen && screen.kind === "url") {
      screen.url = state.liveRoute || screen.url;
      syncLiveControls(screen);
    }
  }

  /** Static image screens resolve synchronously; live screens go through queryLiveElement(). */
  function elementAt(screen, x, y) {
    if (isLiveScreen(screen)) return null;
    var list = elementsOf(screen);
    for (var i = 0; i < list.length; i++) {
      var r = list[i].rect;
      if (x >= r[0] && y >= r[1] && x <= r[0] + r[2] && y <= r[1] + r[3]) return list[i];
    }
    return null;
  }

  function elementMeta(e) {
    if (!e) return null;
    var meta = {};
    ["role", "subrole", "tag", "label", "title", "identifier", "selector"].forEach(function (k) {
      if (e[k]) meta[k] = String(e[k]);
    });
    return meta;
  }

  function shortRole(role) {
    return role ? String(role).replace(/^AX/, "") : "element";
  }

  function pctText(a, screen) {
    var p = Format.pctRect(a.rect, screen.width, screen.height);
    if (a.kind === "pin") return "(" + a.rect[0] + ", " + a.rect[1] + ") px · " + p[0] + "%, " + p[1] + "%";
    return "[" + a.rect.join(", ") + "] px · " + p.map(function (v) {
      return v + "%";
    }).join(", ");
  }

  // ------------------------------------------------------------------ history & persistence

  function snapshot() {
    return JSON.stringify(state.annotations);
  }

  function pushHistory() {
    state.undo.push(snapshot());
    if (state.undo.length > 200) state.undo.shift();
    state.redo = [];
  }

  function restore(json) {
    state.annotations = JSON.parse(json);
    if (state.selectedId && !annotationById(state.selectedId)) state.selectedId = null;
    ensureNumbers();
  }

  function undo() {
    if (!state.undo.length) return;
    closePopover(false);
    state.peekAnnotationId = null;
    state.redo.push(snapshot());
    restore(state.undo.pop());
    changed();
  }

  function redo() {
    if (!state.redo.length) return;
    closePopover(false);
    state.peekAnnotationId = null;
    state.undo.push(snapshot());
    restore(state.redo.pop());
    changed();
  }

  function draftKey() {
    return (CONFIG.storageKey || "ui-fixer") + ":draft";
  }

  var saveTimer = 0;
  function saveDraftNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    storageSet(draftKey(), JSON.stringify({ savedAt: new Date().toISOString(), nextN: state.nextN, annotations: state.annotations }));
  }
  function scheduleDraftSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraftNow, 250);
  }
  // A reload or tab close inside the debounce window must not drop the last edit (e.g. a delete),
  // otherwise the older exported session would win on the next load.
  window.addEventListener("pagehide", function () {
    if (saveTimer) saveDraftNow();
  });

  function changed() {
    ensureNumbers();
    scheduleDraftSave();
    renderAll();
  }

  // ------------------------------------------------------------------ view transform

  function viewportSize() {
    return { w: el.viewport.clientWidth, h: el.viewport.clientHeight };
  }

  function applyTransform() {
    el.world.style.transform = "translate(" + state.panX + "px," + state.panY + "px) scale(" + state.zoom + ")";
    el.world.classList.toggle("pixelated", state.zoom >= 2);
    el.zoomLabel.textContent = Math.round(state.zoom * 100) + "%";
    renderOverlay();
    positionPopover();
  }

  /**
   * Pure: zoom and pan that fit a width x height screen into a vw x vh viewport. Tall pages
   * (height / width > 1.8, e.g. a Full-page document) fit the width instead and start at the top,
   * so the text stays readable; everything else is contained and centered.
   */
  function fitPlacement(width, height, vw, vh) {
    var pad = Math.min(48, Math.max(12, Math.round(Math.min(vw, vh) * 0.06)));
    var zoom;
    var panY;
    if (height / width > 1.8) {
      zoom = Math.max(0.05, Math.min(1, (vw - pad * 2) / width));
      panY = height * zoom > vh - pad * 2 ? pad : Math.round((vh - height * zoom) / 2);
    } else {
      zoom = Math.max(0.05, Math.min(2, Math.min((vw - pad * 2) / width, (vh - pad * 2) / height)));
      panY = Math.round((vh - height * zoom) / 2);
    }
    return { zoom: zoom, panX: Math.round((vw - width * zoom) / 2), panY: panY };
  }

  function fit() {
    var s = currentScreen();
    if (!s) return;
    var v = viewportSize();
    if (!v.w || !v.h) return;
    var placement = fitPlacement(s.width, s.height, v.w, v.h);
    state.zoom = placement.zoom;
    state.panX = placement.panX;
    state.panY = placement.panY;
    applyTransform();
  }

  /** Fit button / 0: fit now and keep following the live document height until the user moves. */
  function fitAndFollow() {
    autoFitPending = true;
    fit();
  }

  function zoomTo(z, cx, cy) {
    autoFitPending = false;
    var v = viewportSize();
    if (cx == null) cx = v.w / 2;
    if (cy == null) cy = v.h / 2;
    var nz = clamp(z, 0.05, 8);
    var ix = (cx - state.panX) / state.zoom;
    var iy = (cy - state.panY) / state.zoom;
    state.zoom = nz;
    state.panX = cx - ix * nz;
    state.panY = cy - iy * nz;
    applyTransform();
  }

  function toImage(clientX, clientY) {
    var r = el.viewport.getBoundingClientRect();
    return { x: (clientX - r.left - state.panX) / state.zoom, y: (clientY - r.top - state.panY) / state.zoom };
  }

  function toView(x, y) {
    return { x: x * state.zoom + state.panX, y: y * state.zoom + state.panY };
  }

  function centerOn(a) {
    autoFitPending = false;
    var v = viewportSize();
    var cx = a.rect[0] + a.rect[2] / 2;
    var cy = a.rect[1] + a.rect[3] / 2;
    state.panX = v.w / 2 - cx * state.zoom;
    state.panY = v.h / 2 - cy * state.zoom;
    applyTransform();
  }

  // ------------------------------------------------------------------ rendering

  function renderAll() {
    renderThumbs();
    renderStage();
    renderCards();
    el.undoBtn.disabled = !state.undo.length;
    el.redoBtn.disabled = !state.redo.length;
  }

  function countFor(screenId) {
    var n = 0;
    state.annotations.forEach(function (a) {
      if (a.screenId === screenId) n++;
    });
    return n;
  }

  function renderThumbs() {
    el.screenCount.textContent = String(state.screens.length);
    $("mobileScreenCount").textContent = String(state.screens.length);
    if (el.stageScreenCount) el.stageScreenCount.textContent = String(state.screens.length);
    el.thumbs.textContent = "";
    state.screens.forEach(function (s) {
      var b = node("button", "thumb" + (s.id === state.currentId ? " active" : ""));
      b.type = "button";
      b.title = s.name + " (" + (isLiveScreen(s) ? viewportLabel(s).replace("x", " × ") : s.width + " × " + s.height) + ")";
      if (s.kind === "image" || !s.kind) {
        var img = node("img");
        img.src = s.url;
        img.alt = "";
        img.loading = "lazy";
        img.draggable = false;
        b.appendChild(img);
      } else {
        b.appendChild(node("div", "thumb-live", s.kind === "url" ? "LIVE" : "HTML"));
      }
      b.appendChild(node("span", "thumb-name", s.name));
      if (s.source !== "dir") b.appendChild(node("span", "thumb-source", t("added")));
      var n = countFor(s.id);
      if (n) b.appendChild(node("span", "thumb-count", String(n)));
      b.addEventListener("click", function () {
        selectScreen(s.id);
        closeDrawers();
      });
      el.thumbs.appendChild(b);
    });
  }

  var shownScreenId = null;
  /** The preview's current route, as last reported by the bridge (popstate / hashchange / history). */
  function liveRoute() {
    return state.liveRoute || "";
  }

  function isLiveScreen(screen) {
    return !!screen && (screen.kind === "html" || screen.kind === "url");
  }

  // ------------------------------------------------------------------ live frame size (Full-page / Fixed)
  //
  // A live screen keeps its viewport preset (presetWidth x presetHeight, e.g. 1440 x 900) apart from
  // the size it is shown at: in "full" mode screen.height follows the document height reported by
  // the bridge (doc-size), in "fixed" mode it stays at presetHeight. Every measurement starts from
  // the preset size so 100vh resolves against the real viewport, never against an expanded frame.

  function ensureLiveSize(screen) {
    if (!isLiveScreen(screen)) return;
    if (!(screen.presetWidth > 0)) screen.presetWidth = screen.width;
    if (!(screen.presetHeight > 0)) screen.presetHeight = screen.height;
    if (screen.heightMode !== "full" && screen.heightMode !== "fixed") screen.heightMode = "full";
  }

  /** The device viewport an annotation was made in ("1440x900"), whatever the document height. */
  function viewportLabel(screen) {
    if (!isLiveScreen(screen)) return screen.width + "x" + screen.height;
    ensureLiveSize(screen);
    return screen.presetWidth + "x" + screen.presetHeight;
  }

  /**
   * Pure: the document height to show for a doc-size message, or null when it must be ignored
   * (Fixed mode, a stale measurement cycle, a frame of another width, non-finite or empty values).
   * Heights are integers in [presetHeight, maxHeight].
   */
  function validDocSize(data, screen, seq, maxHeight) {
    if (!data || typeof data !== "object" || !screen || screen.heightMode !== "full") return null;
    if (Number(data.seq) !== seq) return null;
    var width = Number(data.width);
    var height = Number(data.height);
    if (!isFinite(width) || !isFinite(height) || width <= 0 || height <= 0) return null;
    if (Math.abs(width - screen.presetWidth) > 2) return null;
    return Math.max(screen.presetHeight, Math.min(maxHeight, Math.round(height)));
  }

  /** Puts the frame back to the preset size and asks the bridge for a fresh measurement. */
  function beginLiveMeasure(screen, refit) {
    if (!isLiveScreen(screen) || screen !== currentScreen()) return;
    ensureLiveSize(screen);
    state.docSeq++;
    var resized = screen.width !== screen.presetWidth || screen.height !== screen.presetHeight;
    screen.width = screen.presetWidth;
    screen.height = screen.presetHeight;
    el.liveFrame.style.width = screen.width + "px";
    el.liveFrame.style.height = screen.height + "px";
    el.liveFrame.setAttribute("data-height-mode", screen.heightMode);
    if (refit) autoFitPending = true;
    if (autoFitPending) fit();
    else applyTransform();
    if (resized) renderLiveSize();
    sendToBridge(measureMessage("measureDoc", screen));
  }

  /**
   * The card percentages and the screen tooltips are computed from screen.width x screen.height:
   * redraw them whenever a live screen changes size, keeping both panels at their scroll position.
   */
  function renderLiveSize() {
    var cardsScroll = el.cards.scrollTop;
    var thumbsScroll = el.thumbs.scrollTop;
    renderThumbs();
    renderCards();
    el.cards.scrollTop = cardsScroll;
    el.thumbs.scrollTop = thumbsScroll;
  }

  var lastRebaseAt = -Infinity;
  var rebaseTimer = 0;

  /** Re-measures from the preset size on a bridge rebase, at most once every REBASE_INTERVAL_MS. */
  function requestRebase(screen) {
    var wait = lastRebaseAt + REBASE_INTERVAL_MS - nowMs();
    if (wait <= 0) {
      lastRebaseAt = nowMs();
      beginLiveMeasure(screen, false);
      return;
    }
    if (rebaseTimer) return;
    // Throttled, not dropped: one trailing re-measure, if nothing restarted the measurement since.
    var seq = state.docSeq;
    rebaseTimer = setTimeout(function () {
      rebaseTimer = 0;
      if (screen !== currentScreen() || screen.heightMode !== "full" || state.docSeq !== seq) return;
      lastRebaseAt = nowMs();
      beginLiveMeasure(screen, false);
    }, wait);
  }

  function nowMs() {
    return window.performance && performance.now ? performance.now() : Date.now();
  }

  function measureMessage(type, screen) {
    return { type: type, baseWidth: screen.presetWidth, baseHeight: screen.presetHeight, heightMode: screen.heightMode, seq: state.docSeq };
  }

  function applyDocSize(data, screen) {
    if (data && data.rebase === true) {
      // The page shrank: re-measure from the preset size (only the bridge can tell, and only then).
      if (screen.heightMode === "full" && Number(data.seq) === state.docSeq) requestRebase(screen);
      return;
    }
    var height = validDocSize(data, screen, state.docSeq, MAX_DOC_HEIGHT);
    if (height == null || height === screen.height) return;
    screen.height = height;
    el.liveFrame.style.height = height + "px";
    if (autoFitPending) fit();
    else applyTransform();
    renderLiveSize();
  }

  function renderHeightMode() {
    var screen = currentScreen();
    if (!el.liveHeightMode) return;
    var mode = isLiveScreen(screen) ? (ensureLiveSize(screen), screen.heightMode) : "full";
    el.liveHeightMode.setAttribute("data-mode", mode);
    el.liveHeightMode.querySelectorAll("[data-height-mode]").forEach(function (button) {
      var active = button.getAttribute("data-height-mode") === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function setHeightMode(mode) {
    var screen = currentScreen();
    if (!isLiveScreen(screen) || (mode !== "full" && mode !== "fixed")) return;
    ensureLiveSize(screen);
    if (screen.heightMode === mode) return;
    screen.heightMode = mode;
    renderHeightMode();
    beginLiveMeasure(screen, true);
  }

  function renderMotionControls() {
    if (el.motionSpeed) el.motionSpeed.value = String(state.motionSpeed);
    if (el.motionFreeze) {
      el.motionFreeze.classList.toggle("frozen", state.motionPaused);
      el.motionFreeze.setAttribute("aria-pressed", String(state.motionPaused));
      var label = el.motionFreeze.querySelector("[data-i18n]");
      if (label) {
        var key = state.motionPaused ? "resume" : "freeze";
        label.setAttribute("data-i18n", key);
        setLocalizedText(label, t(key));
      }
    }
    el.stage.classList.toggle("frozen", state.motionPaused && isLiveScreen(currentScreen()));
  }

  /** The bridge keeps WAAPI playbackRate / pause in sync inside the preview; this just pushes state. */
  function syncMotionLoop() {
    sendMotionState();
  }

  function applyMotionControl() {
    sendMotionState();
  }

  function toggleMotionFreeze() {
    if (!isLiveScreen(currentScreen())) return;
    state.motionPaused = !state.motionPaused;
    state.liveMode = state.motionPaused ? "annotate" : "interact";
    applyMotionControl();
    renderMotionControls();
    renderTools();
    renderOverlay();
    syncMotionLoop();
  }

  function resetMotionFreeze() {
    if (!state.motionPaused) return;
    state.motionPaused = false;
    state.liveMode = "interact";
    applyMotionControl();
    renderMotionControls();
    renderTools();
    syncMotionLoop();
  }

  function syncLiveControls(screen) {
    if (!screen || (screen.kind !== "html" && screen.kind !== "url")) return;
    el.routeInput.readOnly = screen.kind === "html";
    el.routeInput.value = screen.kind === "url" ? (liveRoute() || screen.url || "/") : screen.name;
    el.routeInput.setAttribute("aria-label", screen.kind === "url" ? t("route") : screen.name);
    ensureLiveSize(screen);
    // Bound to the preset, never to the (Full-page) document height.
    el.viewportPreset.value = screen.presetWidth + "x" + screen.presetHeight;
    renderHeightMode();
  }

  var liveFrameLoaded = false;

  function clearLiveFrame() {
    liveFrameLoaded = false;
    setBridgeReady(false);
    state.liveRoute = "";
    el.liveFrame.removeAttribute("srcdoc");
    el.liveFrame.src = "about:blank";
  }

  function setLiveFrameSource(url) {
    // Sandbox flags apply at navigation time, so they are set before src. PREVIEW_ORIGIN is a
    // different port from the Studio, so allow-same-origin only grants the preview its own origin.
    el.liveFrame.setAttribute("sandbox", SANDBOX_LIVE);
    el.liveFrame.removeAttribute("srcdoc");
    liveFrameLoaded = true;
    setBridgeReady(false);
    el.liveFrame.src = url;
  }

  /** Static exports inline the bridge into the prototype; the srcdoc stays opaque (allow-scripts only). */
  function staticSrcdoc(html) {
    if (!BRIDGE_SOURCE) return html;
    var origin = String(window.location.origin || "null").replace(/[^A-Za-z0-9:/._-]/g, "");
    // "<" + "script" keeps this file free of a literal tag opener when it is inlined into --build-static.
    var open = "<" + "script";
    var tag = open + ' data-static-mode="1" data-studio-origin="' + origin + '">' + BRIDGE_SOURCE.replace(/<\/script/gi, "<\\/script") + "</" + "script>";
    var patterns = [/<head(?:\s[^>]*)?>/i, /<html(?:\s[^>]*)?>/i, /<!doctype[^>]*>/i];
    for (var i = 0; i < patterns.length; i++) {
      var match = patterns[i].exec(html);
      if (match) {
        var at = match.index + match[0].length;
        return html.slice(0, at) + tag + html.slice(at);
      }
    }
    return tag + html;
  }

  function showLiveScreen(s, reload) {
    state.liveRoute = "";
    if (s.kind === "html" && s.html != null) {
      el.liveFrame.setAttribute("sandbox", SANDBOX_STATIC);
      el.liveFrame.removeAttribute("src");
      liveFrameLoaded = true;
      setBridgeReady(false);
      el.liveFrame.srcdoc = staticSrcdoc(s.html) + (reload ? "<!-- reload " + Date.now() + " -->" : "");
      return;
    }
    if (!PREVIEW_ORIGIN) {
      clearLiveFrame();
      return;
    }
    var path = String(s.url || "/");
    if (path.charAt(0) !== "/" || path.startsWith("//")) path = "/";
    setLiveFrameSource(PREVIEW_ORIGIN + path);
  }

  function renderStage() {
    var s = currentScreen();
    el.empty.hidden = !!s;
    el.viewport.hidden = !s;
    var live = !!s && (s.kind === "html" || s.kind === "url");
    el.liveBar.hidden = !live;
    el.stage.classList.toggle("has-live", live);
    renderMotionControls();
    el.viewport.classList.toggle("live-interact", live && state.liveMode === "interact");
    el.viewport.classList.toggle("live-annotate", live && state.liveMode === "annotate");
    el.overlay.style.pointerEvents = live && state.liveMode === "interact" ? "none" : "";
    if (!s) {
      el.hint.textContent = "";
      return;
    }
    if (shownScreenId !== s.id) {
      shownScreenId = s.id;
      autoFitPending = true;
      if (live) {
        // A fresh document always starts at the preset size; doc-size grows it in Full-page mode.
        ensureLiveSize(s);
        state.docSeq++;
        s.width = s.presetWidth;
        s.height = s.presetHeight;
        el.liveFrame.setAttribute("data-height-mode", s.heightMode);
      }
      el.shot.width = s.width;
      el.shot.height = s.height;
      el.shot.hidden = live;
      el.liveFrame.hidden = !live;
      el.liveFrame.style.width = s.width + "px";
      el.liveFrame.style.height = s.height + "px";
      if (live) {
        showLiveScreen(s, false);
      } else {
        el.shot.src = s.url;
        clearLiveFrame();
      }
      syncLiveControls(s);
      fit();
    }
    syncMotionLoop();
    el.hint.textContent = hintForTool(state.tool);
    renderOverlay();
    updateStagePills();
  }

  el.liveFrame.addEventListener("load", function () {
    // Each navigation of the preview frame gets a fresh bridge; greet it so it pins our origin.
    setBridgeReady(false);
    Object.keys(bridgePending).forEach(function (id) {
      bridgePending[id](null);
    });
    var screen = currentScreen();
    if (!isLiveScreen(screen) || !liveFrameLoaded) return;
    // Every navigation (reload, link, route) is measured from the preset size again; hello carries
    // the preset so the bridge can wait for it before reading the document height.
    beginLiveMeasure(screen, false);
    sendToBridge(measureMessage("hello", screen));
  });

  el.motionSpeed.addEventListener("change", function () {
    var speed = Number(el.motionSpeed.value);
    if (![1, 0.5, 0.25, 0.1].includes(speed)) return;
    state.motionSpeed = speed;
    applyMotionControl();
    syncMotionLoop();
  });
  el.motionFreeze.addEventListener("click", toggleMotionFreeze);
  document.querySelectorAll("[data-live-mode]").forEach(function (button) {
    button.addEventListener("click", function () {
      state.liveMode = button.getAttribute("data-live-mode");
      if (state.liveMode === "interact") state.peekAnnotationId = null;
      renderTools();
      renderOverlay();
    });
  });
  el.viewportPreset.addEventListener("change", function () {
    var screen = currentScreen();
    var dimensions = /^(\d+)x(\d+)$/.exec(el.viewportPreset.value);
    if (!isLiveScreen(screen) || !dimensions) return;
    ensureLiveSize(screen);
    screen.presetWidth = Number(dimensions[1]);
    screen.presetHeight = Number(dimensions[2]);
    beginLiveMeasure(screen, true);
    renderAll();
  });
  if (el.liveHeightMode) {
    el.liveHeightMode.querySelectorAll("[data-height-mode]").forEach(function (button) {
      button.addEventListener("click", function () {
        setHeightMode(button.getAttribute("data-height-mode"));
      });
    });
  }
  function navigateLiveRoute() {
    var screen = currentScreen();
    if (!screen || screen.kind !== "url") return;
    var raw = el.routeInput.value.trim();
    if (!PREVIEW_ORIGIN || raw.startsWith("//") || raw.startsWith("/\\")) return;
    try {
      var parsed = /^https?:\/\//i.test(raw) ? new URL(raw) : new URL(raw.charAt(0) === "/" ? raw : "/" + raw, PREVIEW_ORIGIN);
      if (parsed.pathname.startsWith("//") || parsed.pathname.startsWith("/\\")) return;
      resetMotionFreeze();
      beginLiveMeasure(screen, false);
      setLiveFrameSource(PREVIEW_ORIGIN + parsed.pathname + parsed.search + parsed.hash);
    } catch (e) {
      return;
    }
  }
  el.routeInput.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      event.preventDefault();
      navigateLiveRoute();
    }
  });
  el.liveReload.addEventListener("click", function () {
    resetMotionFreeze();
    var screen = currentScreen();
    if (isLiveScreen(screen)) beginLiveMeasure(screen, false);
    if (state.bridgeReady && sendToBridge({ type: "reload" })) return;
    if (screen) showLiveScreen(screen, true);
  });

  function renderOverlay() {
    var s = currentScreen();
    var o = el.overlay;
    while (o.firstChild) o.removeChild(o.firstChild);
    if (!s) return;

    // Hover highlight of an element.
    if (state.hoverElement && !gesture) {
      var r = state.hoverElement.rect;
      var p = toView(r[0], r[1]);
      svg("rect", {
        x: p.x, y: p.y, width: r[2] * state.zoom, height: r[3] * state.zoom, rx: 3,
        fill: "rgba(164,218,198,0.10)", stroke: "#A4DAC6", "stroke-width": 1.5, "stroke-dasharray": "5 3",
      }, o);
    }

    // Hidden annotations stay off the canvas except for the single one currently being edited or peeked from Notes.
    var focusId = state.hideAnnotations ? ((state.popover && state.popover.id) || state.peekAnnotationId) : null;
    state.annotations.forEach(function (a) {
      if (a.screenId !== s.id) return;
      if (state.hideAnnotations && a.id !== focusId) return;
      drawAnnotation(o, a, a.id === state.selectedId);
    });

    // Drag preview.
    if (gesture && gesture.type === "create" && gesture.moved && gesture.preview) {
      var pr = gesture.preview;
      var q = toView(pr.rect[0], pr.rect[1]);
      var color = COLORS[pr.kind];
      svg("rect", {
        x: q.x, y: q.y, width: pr.rect[2] * state.zoom, height: pr.rect[3] * state.zoom,
        fill: pr.kind === "square" ? "rgba(252,211,77,0.10)" : "rgba(248,113,113,0.10)",
        stroke: color, "stroke-width": 2, "stroke-dasharray": "6 4",
      }, o);
    }
  }

  function drawAnnotation(o, a, selected) {
    var color = COLORS[a.kind];
    var g = svg("g", { class: "ann", "data-ann": a.id }, o);
    if (a.kind === "pin") {
      var c = toView(a.rect[0], a.rect[1]);
      svg("path", {
        d: "M" + c.x + " " + c.y + " l-9 -14 a11 11 0 1 1 18 0 z",
        fill: color, stroke: selected ? "#E4EBE8" : "#0D1110", "stroke-width": selected ? 2 : 1.2,
      }, g);
      var t = svg("text", { x: c.x, y: c.y - 19, "text-anchor": "middle", "dominant-baseline": "central", fill: INKS.pin }, g);
      t.textContent = String(a.n);
      return;
    }
    var p = toView(a.rect[0], a.rect[1]);
    var w = Math.max(1, a.rect[2] * state.zoom);
    var h = Math.max(1, a.rect[3] * state.zoom);
    // A transparent band makes the outline easy to grab.
    svg("rect", { x: p.x, y: p.y, width: w, height: h, fill: hexA(color, selected ? 0.16 : 0.08), stroke: "none" }, g);
    svg("rect", { x: p.x, y: p.y, width: w, height: h, fill: "none", stroke: "transparent", "stroke-width": 10 }, g);
    svg("rect", {
      x: p.x, y: p.y, width: w, height: h, rx: a.kind === "element" ? 3 : 1,
      fill: "none", stroke: color, "stroke-width": selected ? 2.5 : 2,
    }, g);
    var label = String(a.n);
    var bw = 12 + label.length * 7;
    var bx = p.x - 1;
    // Above the box; below it when the box touches the top edge, so the number never covers the target.
    var by = p.y - 22;
    var topEdge = toView(0, 0).y;
    if (by < topEdge) by = p.y + h + 2;
    svg("rect", { x: bx, y: by, width: bw, height: 20, rx: 10, fill: color }, g);
    var t2 = svg("text", { x: bx + bw / 2, y: by + 10.5, "text-anchor": "middle", "dominant-baseline": "central", fill: INKS[a.kind] }, g);
    t2.textContent = label;
    if (selected) {
      [["nw", p.x, p.y], ["ne", p.x + w, p.y], ["sw", p.x, p.y + h], ["se", p.x + w, p.y + h]].forEach(function (hd) {
        svg("rect", {
          class: "handle-hit " + hd[0], "data-handle": hd[0], "data-ann": a.id,
          x: hd[1] - 14, y: hd[2] - 14, width: 28, height: 28, rx: 14,
          fill: "transparent", stroke: "none",
        }, o);
        svg("rect", {
          class: "handle " + hd[0], "data-handle": hd[0], "data-ann": a.id,
          x: hd[1] - 5, y: hd[2] - 5, width: 10, height: 10, rx: 2,
          fill: "#0D1110", stroke: color, "stroke-width": 2,
        }, o);
      });
    }
  }

  function hexA(hex, alpha) {
    var n = parseInt(hex.slice(1), 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + alpha + ")";
  }

  function renderCards() {
    var s = currentScreen();
    var list = state.annotations.filter(function (a) {
      return state.filter === "all" || (s && a.screenId === s.id);
    });
    el.annCount.textContent = String(list.length);
    $("mobileAnnCount").textContent = String(list.length);
    if (el.stageAnnCount) el.stageAnnCount.textContent = String(list.length);
    document.querySelectorAll(".seg button").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-filter") === state.filter);
      b.setAttribute("aria-selected", String(b.getAttribute("data-filter") === state.filter));
    });
    el.cards.textContent = "";
    if (!list.length) {
      el.cards.appendChild(
        node(
          "div",
          "cards-empty",
          state.filter === "all" ? t("emptyAnnotationsAll") : t("emptyAnnotationsScreen")
        )
      );
    }
    list.forEach(function (a) {
      var screen = screenById(a.screenId);
      var card = node("div", "card" + (a.id === state.selectedId ? " selected" : ""));
      var head = node("div", "card-head");
      head.appendChild(node("span", "badge k-" + a.kind, "#" + a.n));
      head.appendChild(node("span", "card-kind", kindLabel(a.kind)));
      if (state.filter === "all" && screen) head.appendChild(node("span", "card-screen", screen.name));
      var actions = node("span", "card-actions");
      var edit = node("button", "icon-btn");
      edit.type = "button";
      edit.title = t("edit");
      edit.innerHTML = ICONS.edit;
      edit.addEventListener("click", function (e) {
        e.stopPropagation();
        focusAnnotation(a.id, true);
      });
      var del = node("button", "icon-btn danger");
      del.type = "button";
      del.title = t("deleteTitle");
      del.innerHTML = ICONS.trash;
      del.addEventListener("click", function (e) {
        e.stopPropagation();
        removeAnnotation(a.id);
      });
      actions.appendChild(edit);
      actions.appendChild(del);
      head.appendChild(actions);
      card.appendChild(head);
      if (screen) card.appendChild(node("div", "card-coords", pctText(a, screen)));
      if (a.element) {
        var row = node("div", "card-element");
        row.appendChild(node("span", "role-badge", shortRole(a.element.role)));
        row.appendChild(node("span", null, Format.elementName(a.element) || t("noName")));
        card.appendChild(row);
      }
      if (a.motion) card.appendChild(node("div", "card-motion", a.motion));
      if (a.tags && a.tags.length) {
        var tags = node("div", "card-tags");
        a.tags.forEach(function (t) {
          tags.appendChild(node("span", null, t));
        });
        card.appendChild(tags);
      }
      card.appendChild(node("div", "card-comment" + (a.comment ? "" : " missing"), a.comment || t("noComment")));
      card.addEventListener("click", function () {
        focusAnnotation(a.id, false);
      });
      card.addEventListener("dblclick", function () {
        focusAnnotation(a.id, true);
      });
      el.cards.appendChild(card);
    });
  }

  function renderTools() {
    // While Space is held the Pan button shows the grip; state.tool itself never changes.
    var shownTool = state.space ? "pan" : state.tool;
    document.querySelectorAll(".tool").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-tool") === shownTool);
    });
    var live = currentScreen() && (currentScreen().kind === "html" || currentScreen().kind === "url");
    var panning = gesture && (gesture.type === "pan" || gesture.type === "pinch");
    el.viewport.className = "viewport tool-" + state.tool + (state.space ? " space" : "") +
      (panning ? " panning" : "") + (state.hideAnnotations ? " overlay-hidden" : "") +
      (live ? " live-" + state.liveMode : "");
    document.querySelectorAll("[data-live-mode]").forEach(function (button) {
      button.classList.toggle("active", button.getAttribute("data-live-mode") === state.liveMode);
    });
    el.hint.textContent = currentScreen() ? hintForTool(state.tool) : "";
    if (live) sendModeState();
  }

  /** Space hand grip: no initial position is guessed, so the first pointer move only anchors (no jump). */
  function setSpacePan(down) {
    if (down) {
      if (state.space) return;
      state.space = true;
      spacePan = null;
      state.hoverElement = null;
      hoverRequest = null;
      el.hoverTag.hidden = true;
      renderTools();
      renderOverlay();
      return;
    }
    if (!state.space) return;
    state.space = false;
    spacePan = null;
    renderTools();
  }

  function syncOverlayToggle() {
    var button = el.toggleOverlayBtn;
    el.viewport.classList.toggle("overlay-hidden", state.hideAnnotations);
    if (!button) return;
    var key = state.hideAnnotations ? "toggleOverlayShowTitle" : "toggleOverlayHideTitle";
    button.setAttribute("aria-pressed", String(state.hideAnnotations));
    button.innerHTML = state.hideAnnotations ? EYE_OFF_ICON : EYE_ICON;
    button.setAttribute("data-i18n-title", key);
    button.setAttribute("data-i18n-aria-label", key);
    button.title = t(key);
    button.setAttribute("aria-label", t(key));
  }

  /** Hides or shows canvas markers only; annotations, the Notes list, counts and exports stay as they are. */
  function setAnnotationsHidden(hidden) {
    var next = !!hidden;
    if (next && state.popover) {
      // An open editor would point at an invisible marker: keep a typed draft, drop an untouched new pin.
      closePopover(!(state.popover.isNew && !el.popText.value.trim()));
    }
    var peeked = state.peekAnnotationId !== null;
    state.peekAnnotationId = null;
    if (next === state.hideAnnotations) {
      if (peeked) renderOverlay();
      return;
    }
    state.hideAnnotations = next;
    syncOverlayToggle();
    renderOverlay();
  }

  function toggleAnnotationsVisible() {
    setAnnotationsHidden(!state.hideAnnotations);
  }

  // ------------------------------------------------------------------ actions

  function selectScreen(id) {
    if (id === state.currentId) return;
    closePopover(true);
    if (state.motionPaused) {
      state.motionPaused = false;
      applyMotionControl();
    }
    state.currentId = id;
    state.liveMode = "interact";
    state.selectedId = null;
    state.peekAnnotationId = null;
    state.hoverElement = null;
    syncMotionLoop();
    renderAll();
  }

  function setTool(tool) {
    state.tool = tool;
    var screen = currentScreen();
    if (screen && (screen.kind === "html" || screen.kind === "url") && tool !== "pan") state.liveMode = "annotate";
    state.hoverElement = null;
    renderTools();
    renderOverlay();
  }

  function closeDrawers() {
    document.body.classList.remove("drawer-screens-open", "drawer-notes-open");
    document.querySelectorAll("[data-drawer-open]").forEach(function (button) {
      button.setAttribute("aria-expanded", "false");
    });
    el.drawerScrim.hidden = true;
    openDrawer = null;
  }

  function toggleDrawer(name) {
    if (openDrawer === name) {
      closeDrawers();
      return;
    }
    if (state.popover) closePopover(true);
    closeDrawers();
    openDrawer = name;
    document.body.classList.add(name === "screens" ? "drawer-screens-open" : "drawer-notes-open");
    el.drawerScrim.hidden = false;
    document.querySelector('[data-drawer-open="' + name + '"]').setAttribute("aria-expanded", "true");
  }

  function focusAnnotation(id, edit) {
    var a = annotationById(id);
    if (!a) return;
    closeDrawers();
    if (a.screenId !== state.currentId) {
      closePopover(true);
      state.currentId = a.screenId;
      renderAll();
    }
    // While markers are hidden, only the picked card peeks out; the eye button stays the only way to show all.
    state.peekAnnotationId = state.hideAnnotations ? id : null;
    state.selectedId = id;
    centerOn(a);
    renderAll();
    if (edit) openPopover(id, false);
  }

  function removeAnnotation(id) {
    if (!annotationById(id)) return;
    if (state.popover && state.popover.id === id) closePopover(false);
    pushHistory();
    state.annotations = state.annotations.filter(function (a) {
      return a.id !== id;
    });
    if (state.selectedId === id) state.selectedId = null;
    if (state.peekAnnotationId === id) state.peekAnnotationId = null;
    changed();
  }

  function addAnnotation(a) {
    // Hidden mode survives a new note: the open popover alone decides what the canvas shows.
    state.peekAnnotationId = null;
    pushHistory();
    a.id = newId();
    ensureNumbers();
    a.n = state.nextN++;
    a.tags = a.tags || [];
    a.comment = a.comment || "";
    a.motion = typeof a.motion === "string" ? a.motion.trim().slice(0, 500) : "";
    if (a.motion && !a.tags.some(function (tag) { return translatedTag(tag, "en") === "Motion / Timing"; })) {
      a.tags.push(translatedTag("Motion / Timing", state.lang));
    }
    var screen = screenById(a.screenId);
    if (screen && (screen.kind === "html" || screen.kind === "url")) {
      a.route = screen.kind === "url" ? liveRoute() : undefined;
      a.viewport = viewportLabel(screen);
    }
    state.annotations.push(a);
    state.selectedId = a.id;
    changed();
    openPopover(a.id, true);
  }

  // ------------------------------------------------------------------ popover

  function openPopover(id, isNew) {
    var a = annotationById(id);
    if (!a) return;
    setSpacePan(false);
    state.popover = { id: id, isNew: isNew, tags: (a.tags || []).slice() };
    if (state.hideAnnotations) renderOverlay();
    el.popBadge.textContent = "#" + a.n;
    el.popBadge.className = "badge k-" + a.kind;
    el.popKind.textContent = kindLabel(a.kind);
    var meta = "";
    if (a.element) meta = shortRole(a.element.role) + " " + (Format.elementName(a.element) || "");
    else if (a.kind === "pin") meta = "(" + a.rect[0] + ", " + a.rect[1] + ")";
    else meta = a.rect[2] + " × " + a.rect[3] + " px";
    el.popMeta.textContent = meta;
    el.popMeta.title = meta;
    el.popMotion.textContent = a.motion || "";
    el.popMotion.hidden = !a.motion;
    renderPopoverTags();
    el.popText.value = a.comment || "";
    el.popover.hidden = false;
    positionPopover();
    setTimeout(function () {
      el.popText.focus();
    }, 0);
  }

  function positionPopover() {
    if (!state.popover) return;
    var a = annotationById(state.popover.id);
    if (!a) return;
    var stageW = el.stage.clientWidth;
    var stageH = el.stage.clientHeight;
    var pw = el.popover.offsetWidth || 320;
    var ph = el.popover.offsetHeight || 220;
    var vOff = el.viewport.offsetTop || 0;
    var tl = toView(a.rect[0], a.rect[1]);
    var br = toView(a.rect[0] + a.rect[2], a.rect[1] + a.rect[3]);
    if (a.kind === "pin") {
      tl = { x: tl.x - 12, y: tl.y - 32 };
      br = { x: br.x + 12, y: br.y };
    }
    tl.y += vOff;
    br.y += vOff;
    var gap = 14;
    var x = br.x + gap;
    if (x + pw > stageW - 8) x = tl.x - gap - pw;
    if (x < 8) x = clamp(br.x - pw, 8, stageW - pw - 8);
    var minY = vOff + 8;
    var y = clamp(tl.y, minY, Math.max(minY, stageH - ph - 8));
    el.popover.style.left = Math.round(x) + "px";
    el.popover.style.top = Math.round(y) + "px";
  }

  function savePopover() {
    if (!state.popover) return;
    var a = annotationById(state.popover.id);
    if (a) {
      var comment = el.popText.value.trim();
      var tags = state.popover.tags.slice();
      var same = comment === (a.comment || "") && JSON.stringify(tags) === JSON.stringify(a.tags || []);
      if (!same) {
        if (!state.popover.isNew) pushHistory();
        a.comment = comment;
        a.tags = tags;
      }
    }
    state.popover = null;
    state.peekAnnotationId = null;
    el.popover.hidden = true;
    changed();
  }

  /** keep=true saves what was typed (used when the user moves on), false discards. */
  function closePopover(keep) {
    if (!state.popover) return;
    if (keep) return savePopover();
    var p = state.popover;
    state.popover = null;
    state.peekAnnotationId = null;
    el.popover.hidden = true;
    if (!p.isNew) {
      if (state.hideAnnotations) renderOverlay();
    } else {
      // Cancelling a fresh annotation removes it, and its history entry with it. Its number was
      // never shown anywhere else, so it is handed back.
      var cancelled = annotationById(p.id);
      if (cancelled && cancelled.n === state.nextN - 1) state.nextN--;
      state.annotations = state.annotations.filter(function (a) {
        return a.id !== p.id;
      });
      state.undo.pop();
      if (state.selectedId === p.id) state.selectedId = null;
      changed();
    }
  }

  // ------------------------------------------------------------------ pointer

  function rectFrom(a, b, square, screen) {
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    if (square) {
      var side = Math.max(Math.abs(dx), Math.abs(dy));
      dx = (dx < 0 ? -1 : 1) * side;
      dy = (dy < 0 ? -1 : 1) * side;
    }
    var x0 = Math.min(a.x, a.x + dx);
    var y0 = Math.min(a.y, a.y + dy);
    var w = Math.abs(dx);
    var h = Math.abs(dy);
    // Clamp inside the image; a square shrinks evenly so it stays 1:1.
    var cx0 = clamp(x0, 0, screen.width);
    var cy0 = clamp(y0, 0, screen.height);
    var cx1 = clamp(x0 + w, 0, screen.width);
    var cy1 = clamp(y0 + h, 0, screen.height);
    if (square) {
      var s = Math.min(cx1 - cx0, cy1 - cy0);
      if (dx < 0) cx0 = cx1 - s;
      else cx1 = cx0 + s;
      if (dy < 0) cy0 = cy1 - s;
      else cy1 = cy0 + s;
    }
    return [Math.round(cx0), Math.round(cy0), Math.round(cx1 - cx0), Math.round(cy1 - cy0)];
  }

  function showDims(clientX, clientY, rect, square) {
    var r = el.stage.getBoundingClientRect();
    el.dims.textContent = "";
    el.dims.appendChild(document.createTextNode(rect[2] + " × " + rect[3] + " px"));
    if (square) el.dims.appendChild(node("span", "ratio", "1:1"));
    el.dims.hidden = false;
    el.dims.style.left = Math.round(clientX - r.left + 14) + "px";
    el.dims.style.top = Math.round(clientY - r.top + 16) + "px";
  }

  function updateHover(e) {
    var s = currentScreen();
    if (e.pointerType === "touch") {
      if (state.hoverElement) {
        state.hoverElement = null;
        renderOverlay();
      }
      el.hoverTag.hidden = true;
      return;
    }
    if (!s || gesture || state.space || (state.tool !== "smart" && state.tool !== "pin")) {
      if (state.hoverElement) {
        state.hoverElement = null;
        el.hoverTag.hidden = true;
        renderOverlay();
      }
      return;
    }
    var over = e.target && e.target.closest && e.target.closest("[data-ann]");
    var p = toImage(e.clientX, e.clientY);
    var inside = p.x >= 0 && p.y >= 0 && p.x <= s.width && p.y <= s.height;
    if (isLiveScreen(s)) {
      if (over || !inside) {
        hoverRequest = null;
        applyHover(null);
        return;
      }
      requestLiveHover(s, p.x, p.y);
      return;
    }
    applyHover(!over && inside ? elementAt(s, p.x, p.y) : null);
  }

  /** One hit-test in flight at a time; the newest pointer position wins. */
  function requestLiveHover(screen, x, y) {
    var pending = hoverRequest;
    hoverRequest = { screenId: screen.id, x: x, y: y, inFlight: pending ? pending.inFlight : false };
    if (hoverRequest.inFlight) return;
    var run = function () {
      var request = hoverRequest;
      if (!request) return;
      request.inFlight = true;
      queryLiveElement(request.x, request.y).then(function (found) {
        var latest = hoverRequest;
        if (latest) latest.inFlight = false;
        if (!latest || gesture || state.space || (state.tool !== "smart" && state.tool !== "pin")) return;
        if (!currentScreen() || currentScreen().id !== request.screenId) return;
        applyHover(found);
        if (latest.x !== request.x || latest.y !== request.y) run();
      });
    };
    run();
  }

  function sameElement(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.selector === b.selector && a.label === b.label && a.rect.join(",") === b.rect.join(",");
  }

  function applyHover(found) {
    if (!sameElement(found, state.hoverElement)) {
      state.hoverElement = found;
      renderOverlay();
    }
    if (found) {
      el.hoverTag.textContent = "";
      el.hoverTag.appendChild(node("span", "role-badge", shortRole(found.role)));
      el.hoverTag.appendChild(node("span", "hover-label", Format.elementName(found) || found.rect[2] + " × " + found.rect[3]));
      var tl = toView(found.rect[0], found.rect[1]);
      el.hoverTag.hidden = false;
      var vOff = el.viewport.offsetTop || 0;
      var top = tl.y + vOff - 28;
      if (top < vOff + 4) top = toView(0, found.rect[1] + found.rect[3]).y + vOff + 6;
      el.hoverTag.style.left = Math.round(clamp(tl.x, 4, el.stage.clientWidth - 200)) + "px";
      el.hoverTag.style.top = Math.round(top) + "px";
    } else {
      el.hoverTag.hidden = true;
    }
  }

  function touchPair(ids) {
    var first = activeTouches.get(ids[0]);
    var second = activeTouches.get(ids[1]);
    if (!first || !second) return null;
    var dx = second.x - first.x;
    var dy = second.y - first.y;
    return {
      midpoint: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
      distance: Math.sqrt(dx * dx + dy * dy),
    };
  }

  function beginPinch() {
    var ids = Array.from(activeTouches.keys()).slice(0, 2);
    var pair = touchPair(ids);
    if (!pair) return;
    if (gesture && (gesture.type === "create" || gesture.type === "move" || gesture.type === "resize")) {
      if (gesture.type === "move" || gesture.type === "resize") {
        var annotation = annotationById(gesture.id);
        if (annotation) annotation.rect = gesture.orig.slice();
        if (gesture.moved) state.undo.pop();
      }
      gesture = null;
      el.dims.hidden = true;
      renderAll();
    }
    if (state.popover) closePopover(true);
    pinchEndedCooldown = false;
    gesture = {
      type: "pinch",
      ids: ids,
      midpoint: pair.midpoint,
      distance: Math.max(1, pair.distance),
      zoom: state.zoom,
      panX: state.panX,
      panY: state.panY,
    };
    el.viewport.classList.add("panning");
    state.hoverElement = null;
    el.hoverTag.hidden = true;
    renderOverlay();
  }

  function movePinch() {
    if (!gesture || gesture.type !== "pinch") return;
    var pair = touchPair(gesture.ids);
    if (!pair) return;
    var bounds = el.viewport.getBoundingClientRect();
    var startX = gesture.midpoint.x - bounds.left;
    var startY = gesture.midpoint.y - bounds.top;
    var currentX = pair.midpoint.x - bounds.left;
    var currentY = pair.midpoint.y - bounds.top;
    var imageX = (startX - gesture.panX) / gesture.zoom;
    var imageY = (startY - gesture.panY) / gesture.zoom;
    var zoom = clamp(gesture.zoom * (pair.distance / gesture.distance), 0.05, 8);
    autoFitPending = false;
    state.zoom = zoom;
    state.panX = currentX - imageX * zoom;
    state.panY = currentY - imageY * zoom;
    applyTransform();
  }

  el.viewport.addEventListener("pointerdown", function (e) {
    var s = currentScreen();
    if (!s || e.button === 2) return;
    if (e.pointerType === "touch") {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (state.popover) closePopover(true);
    try {
      el.viewport.setPointerCapture(e.pointerId);
    } catch (err) {
      /* pointer capture may be unavailable */
    }
    if (e.pointerType === "touch" && pinchEndedCooldown) return;
    if (e.pointerType === "touch" && activeTouches.size === 2) {
      beginPinch();
      return;
    }
    if (e.pointerType === "touch" && activeTouches.size > 2) return;
    var start = { x: e.clientX, y: e.clientY };
    if (state.space || e.button === 1 || state.tool === "pan") {
      gesture = { type: "pan", start: start, panX: state.panX, panY: state.panY };
      el.viewport.classList.add("panning");
      return;
    }
    var handle = e.target.closest && e.target.closest("[data-handle]");
    var annEl = e.target.closest && e.target.closest("[data-ann]");
    if (handle) {
      var ha = annotationById(handle.getAttribute("data-ann"));
      if (ha) {
        gesture = { type: "resize", start: start, id: ha.id, handle: handle.getAttribute("data-handle"), orig: ha.rect.slice(), moved: false };
        return;
      }
    }
    if (annEl) {
      var a = annotationById(annEl.getAttribute("data-ann"));
      if (a) {
        state.selectedId = a.id;
        gesture = { type: "move", start: start, id: a.id, orig: a.rect.slice(), moved: false };
        renderOverlay();
        renderCards();
        return;
      }
    }
    if (state.peekAnnotationId !== null) {
      state.peekAnnotationId = null;
      renderOverlay();
    }
    var p = toImage(e.clientX, e.clientY);
    gesture = {
      type: "create",
      start: start,
      rawOrigin: p,
      origin: { x: clamp(p.x, 0, s.width), y: clamp(p.y, 0, s.height) },
      moved: false,
    };
    state.selectedId = null;
    el.hoverTag.hidden = true;
  });

  el.viewport.addEventListener("pointermove", function (e) {
    if (e.pointerType === "touch" && activeTouches.has(e.pointerId)) {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (gesture && gesture.type === "pinch") {
        movePinch();
        return;
      }
      if (pinchEndedCooldown) return;
    }
    if (!gesture) {
      if (!state.space) updateHover(e);
      return;
    }
    var s = currentScreen();
    var dx = e.clientX - gesture.start.x;
    var dy = e.clientY - gesture.start.y;
    var dist = Math.sqrt(dx * dx + dy * dy);
    if (gesture.type === "pan") {
      autoFitPending = false;
      state.panX = gesture.panX + dx;
      state.panY = gesture.panY + dy;
      applyTransform();
      return;
    }
    if (gesture.type === "create") {
      if (!gesture.moved && dist < DRAG_THRESHOLD) return;
      if (state.tool === "pin") return;
      gesture.moved = true;
      var square = e.shiftKey;
      var p = toImage(e.clientX, e.clientY);
      var rect = rectFrom(gesture.origin, p, square, s);
      gesture.preview = { kind: square ? "square" : "rect", rect: rect };
      showDims(e.clientX, e.clientY, rect, square);
      renderOverlay();
      return;
    }
    var a = annotationById(gesture.id);
    if (!a) return;
    if (!gesture.moved && dist < 3) return;
    if (!gesture.moved) {
      gesture.moved = true;
      pushHistory();
    }
    var ix = dx / state.zoom;
    var iy = dy / state.zoom;
    var o = gesture.orig;
    if (gesture.type === "move") {
      a.rect = [
        Math.round(clamp(o[0] + ix, 0, s.width - o[2])),
        Math.round(clamp(o[1] + iy, 0, s.height - o[3])),
        o[2],
        o[3],
      ];
    } else {
      var h = gesture.handle;
      var anchor = { x: h.indexOf("w") >= 0 ? o[0] + o[2] : o[0], y: h.indexOf("n") >= 0 ? o[1] + o[3] : o[1] };
      var corner = {
        x: (h.indexOf("w") >= 0 ? o[0] : o[0] + o[2]) + ix,
        y: (h.indexOf("n") >= 0 ? o[1] : o[1] + o[3]) + iy,
      };
      var sq = a.kind === "square" || e.shiftKey;
      var r = rectFrom(anchor, corner, sq, s);
      if (r[2] >= 2 && r[3] >= 2) a.rect = r;
      showDims(e.clientX, e.clientY, a.rect, sq);
    }
    renderOverlay();
    positionPopover();
  });

  function endGesture(e) {
    var wasTouch = e.pointerType === "touch";
    if (wasTouch) {
      activeTouches.delete(e.pointerId);
      if (gesture && gesture.type === "pinch") {
        gesture = null;
        if (activeTouches.size === 0) pinchEndedCooldown = false;
        else pinchEndedCooldown = true;
        el.viewport.classList.remove("panning");
        try {
          el.viewport.releasePointerCapture(e.pointerId);
        } catch (err) {
          /* already released */
        }
        renderOverlay();
        return;
      }
      if (pinchEndedCooldown) {
        if (activeTouches.size === 0) pinchEndedCooldown = false;
        try {
          el.viewport.releasePointerCapture(e.pointerId);
        } catch (err) {
          /* already released */
        }
        return;
      }
    }
    if (!gesture) return;
    var g = gesture;
    gesture = null;
    el.dims.hidden = true;
    el.viewport.classList.remove("panning");
    // Still holding Space after a Space+drag: the glide continues from here, not from before the drag.
    if (state.space) spacePan = isFinite(e.clientX) && isFinite(e.clientY) ? { x: e.clientX, y: e.clientY } : null;
    try {
      el.viewport.releasePointerCapture(e.pointerId);
    } catch (err) {
      /* already released */
    }
    if (e.type === "pointercancel") {
      if ((g.type === "move" || g.type === "resize") && g.moved) {
        var annotation = annotationById(g.id);
        if (annotation) annotation.rect = g.orig.slice();
        state.undo.pop();
      }
      renderAll();
      return;
    }
    var s = currentScreen();
    if (!s) return;
    if (g.type === "pan" || g.type === "pinch") return;
    if (g.type === "move" || g.type === "resize") {
      if (g.moved) changed();
      else openPopover(g.id, false);
      return;
    }
    if (g.moved && g.preview && (state.tool === "smart" || state.tool === "rect")) {
      var end = toImage(e.clientX, e.clientY);
      var left = Math.min(g.rawOrigin.x, end.x);
      var top = Math.min(g.rawOrigin.y, end.y);
      var right = Math.max(g.rawOrigin.x, end.x);
      var bottom = Math.max(g.rawOrigin.y, end.y);
      if (right < 0 || bottom < 0 || left > s.width || top > s.height) {
        renderAll();
        return;
      }
      if (g.preview.rect[2] < 2 || g.preview.rect[3] < 2) return renderOverlay();
      addAnnotation({ screenId: s.id, kind: g.preview.kind, rect: g.preview.rect, element: null });
      return;
    }
    if (!g.moved && (state.tool === "smart" || state.tool === "pin")) {
      if (g.rawOrigin.x < 0 || g.rawOrigin.y < 0 || g.rawOrigin.x > s.width || g.rawOrigin.y > s.height) {
        state.selectedId = null;
        state.hoverElement = null;
        renderAll();
        return;
      }
      var o = g.origin;
      state.hoverElement = null;
      hoverRequest = null;
      el.hoverTag.hidden = true;
      var place = function (found) {
        if (found) {
          addAnnotation({ screenId: s.id, kind: "element", rect: found.rect.slice(), element: elementMeta(found), motion: found.motion || "" });
        } else {
          addAnnotation({ screenId: s.id, kind: "pin", rect: [Math.round(o.x), Math.round(o.y), 0, 0], element: null });
        }
      };
      if (isLiveScreen(s)) {
        // Cross-origin snap: the bridge answers with selector, bounds, role, label and motion.
        queryLiveElement(o.x, o.y).then(function (found) {
          if (!currentScreen() || currentScreen().id !== s.id || state.popover) return;
          place(found);
        });
        return;
      }
      place(elementAt(s, o.x, o.y));
      return;
    }
    renderAll();
  }

  el.viewport.addEventListener("pointerup", endGesture);
  el.viewport.addEventListener("pointercancel", endGesture);

  // Space-hold glide: with Space held and no button down, moving the mouse or a trackpad finger pans the canvas.
  window.addEventListener("pointermove", function (e) {
    if (!state.space || gesture || e.pointerType === "touch" || !currentScreen()) return;
    if (!spacePan) {
      spacePan = { x: e.clientX, y: e.clientY };
      return;
    }
    var dx = e.clientX - spacePan.x;
    var dy = e.clientY - spacePan.y;
    spacePan = { x: e.clientX, y: e.clientY };
    if (!dx && !dy) return;
    autoFitPending = false;
    state.panX += dx;
    state.panY += dy;
    applyTransform();
  });
  // Leaving the window and coming back elsewhere re-anchors instead of jumping by the distance travelled outside.
  document.documentElement.addEventListener("pointerleave", function () {
    spacePan = null;
  });
  el.viewport.addEventListener("pointerleave", function () {
    if (!gesture && state.hoverElement) {
      state.hoverElement = null;
      el.hoverTag.hidden = true;
      renderOverlay();
    }
  });

  el.viewport.addEventListener(
    "wheel",
    function (e) {
      var screen = currentScreen();
      if (!screen) return;
      var delta = normalizeWheelDelta(e);
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        var r = el.viewport.getBoundingClientRect();
        var clamped = clamp(delta.dy, -100, 100);
        var factor = Math.exp(-clamped * (e.ctrlKey ? 0.01 : 0.004));
        zoomTo(state.zoom * factor, e.clientX - r.left, e.clientY - r.top);
        return;
      }
      var liveInteractive = (screen.kind === "html" || screen.kind === "url") && state.liveMode === "interact";
      if (
        !liveInteractive ||
        state.space ||
        state.tool === "pan" ||
        !(el.liveFrame && (e.target === el.liveFrame || el.liveFrame.contains(e.target)))
      ) {
        e.preventDefault();
        panCanvasByWheel(delta.dx, delta.dy, e.shiftKey);
        return;
      }
      // Wheel events inside the preview never reach this document: the bridge decides there
      // whether the prototype scrolls or the canvas pans, and posts "wheel" messages back.
    },
    { passive: false }
  );

  var safariPinch = null;
  el.viewport.addEventListener(
    "gesturestart",
    function (e) {
      if (!currentScreen()) return;
      e.preventDefault();
      var r = el.viewport.getBoundingClientRect();
      safariPinch = {
        zoom: state.zoom,
        cx: e.clientX != null ? e.clientX - r.left : r.width / 2,
        cy: e.clientY != null ? e.clientY - r.top : r.height / 2,
      };
    },
    { passive: false }
  );
  el.viewport.addEventListener(
    "gesturechange",
    function (e) {
      if (!currentScreen() || !safariPinch) return;
      e.preventDefault();
      var r = el.viewport.getBoundingClientRect();
      var cx = e.clientX != null ? e.clientX - r.left : safariPinch.cx;
      var cy = e.clientY != null ? e.clientY - r.top : safariPinch.cy;
      zoomTo(safariPinch.zoom * e.scale, cx, cy);
    },
    { passive: false }
  );
  el.viewport.addEventListener(
    "gestureend",
    function (e) {
      if (!safariPinch) return;
      e.preventDefault();
      safariPinch = null;
    },
    { passive: false }
  );

  window.addEventListener("resize", function () {
    var nextBreakpoint = window.innerWidth <= 720 ? "phone" : window.innerWidth <= 1024 ? "tablet" : "desktop";
    var nextLandscape = window.innerWidth > window.innerHeight;
    if (layoutBreakpoint !== nextBreakpoint || isLandscape !== nextLandscape) {
      layoutBreakpoint = nextBreakpoint;
      isLandscape = nextLandscape;
      if (nextBreakpoint === "desktop") closeDrawers();
      fit();
    }
    renderOverlay();
    positionPopover();
  });
  layoutBreakpoint = window.innerWidth <= 720 ? "phone" : window.innerWidth <= 1024 ? "tablet" : "desktop";
  window.addEventListener("orientationchange", function () {
    layoutBreakpoint = window.innerWidth <= 720 ? "phone" : window.innerWidth <= 1024 ? "tablet" : "desktop";
    isLandscape = window.innerWidth > window.innerHeight;
    if (layoutBreakpoint === "desktop") closeDrawers();
    fit();
    renderOverlay();
    positionPopover();
  });

  // ------------------------------------------------------------------ desktop side panels
  //
  // At >= 1025px the screens list (left) and notes panel (right) can be collapsed independently
  // ([ / ]) or together (\). The state lives on <body> (left-collapsed / right-collapsed) and in
  // localStorage; the CSS only honours it on desktop, so tablet / phone drawers are unaffected.

  function isDesktopLayout() {
    return window.innerWidth >= 1025;
  }

  function readPanels() {
    var saved = null;
    try {
      saved = JSON.parse(storageGet(PANELS_KEY) || "null");
    } catch (e) {
      saved = null;
    }
    return {
      left: !!(saved && typeof saved === "object" && saved.left === true),
      right: !!(saved && typeof saved === "object" && saved.right === true),
    };
  }

  function applyPanels(panels, persist) {
    var focusInside = function (container) {
      return !!(container && document.activeElement && container.contains(document.activeElement));
    };
    var film = document.querySelector(".filmstrip");
    var notes = document.querySelector(".panel");
    // Keyboard focus never disappears with a panel: it moves to the control that brings it back.
    var refocusLeft = panels.left && !state.panels.left && focusInside(film);
    var refocusRight = panels.right && !state.panels.right && focusInside(notes);
    var refocusLeftPill = !panels.left && state.panels.left && document.activeElement === el.expandLeftBtn;
    var refocusRightPill = !panels.right && state.panels.right && focusInside(el.stageRightPills);
    state.panels = { left: !!panels.left, right: !!panels.right };
    document.body.classList.toggle("left-collapsed", state.panels.left);
    document.body.classList.toggle("right-collapsed", state.panels.right);
    if (el.expandLeftBtn) el.expandLeftBtn.hidden = !state.panels.left;
    if (el.stageRightPills) el.stageRightPills.hidden = !state.panels.right;
    if (el.collapseLeftBtn) el.collapseLeftBtn.setAttribute("aria-expanded", String(!state.panels.left));
    if (el.collapseRightBtn) el.collapseRightBtn.setAttribute("aria-expanded", String(!state.panels.right));
    if (el.expandLeftBtn) el.expandLeftBtn.setAttribute("aria-expanded", String(!state.panels.left));
    if (el.expandRightBtn) el.expandRightBtn.setAttribute("aria-expanded", String(!state.panels.right));
    if (refocusLeft && el.expandLeftBtn) el.expandLeftBtn.focus();
    if (refocusRight && el.expandRightBtn) el.expandRightBtn.focus();
    if (refocusLeftPill && el.collapseLeftBtn) el.collapseLeftBtn.focus();
    if (refocusRightPill && el.collapseRightBtn) el.collapseRightBtn.focus();
    if (persist) storageSet(PANELS_KEY, JSON.stringify(state.panels));
    updateStagePills();
  }

  function setPanels(left, right) {
    applyPanels({ left: left, right: right }, true);
  }

  /** [ / ] / \ from the Studio or relayed by the preview bridge. */
  function panelShortcut(key) {
    if (!isDesktopLayout()) {
      // Tablet / phone: the same keys open the drawers; desktop preferences stay untouched.
      if (key === "[") toggleDrawer("screens");
      else if (key === "]") toggleDrawer("notes");
      return;
    }
    if (key === "[") setPanels(!state.panels.left, state.panels.right);
    else if (key === "]") setPanels(state.panels.left, !state.panels.right);
    else if (key === "\\") {
      var collapse = !(state.panels.left && state.panels.right);
      setPanels(collapse, collapse);
    }
  }

  /** Floating pills sit just below the live bar, over the canvas. */
  function updateStagePills() {
    var top = (el.viewport && !el.viewport.hidden ? el.viewport.offsetTop : 0) + 10;
    el.stage.style.setProperty("--stage-pill-top", top + "px");
  }

  /**
   * The canvas viewport changes size when a panel collapses, the live bar wraps or the window
   * resizes. Untouched views re-fit; otherwise the content stays where it is on screen.
   */
  function onViewportResize() {
    updateStagePills();
    var box = el.viewport.getBoundingClientRect();
    if (!box.width || !box.height) return;
    var previous = lastViewportBox;
    lastViewportBox = { left: box.left, top: box.top, width: box.width, height: box.height };
    if (!previous || !currentScreen()) return;
    if (previous.left === box.left && previous.top === box.top && previous.width === box.width && previous.height === box.height) return;
    if (gesture) {
      renderOverlay();
      positionPopover();
      return;
    }
    if (autoFitPending) {
      fit();
      return;
    }
    state.panX -= box.left - previous.left;
    state.panY -= box.top - previous.top;
    applyTransform();
  }

  // ------------------------------------------------------------------ keyboard

  function isTyping(target) {
    return target && (/^(TEXTAREA|INPUT|SELECT)$/.test(target.tagName) || target.isContentEditable);
  }

  document.addEventListener("keydown", function (e) {
    var mod = e.metaKey || e.ctrlKey;
    if (!el.modal.hidden) {
      if (e.key === "Escape") closeModal();
      return;
    }
    if (openDrawer && e.key === "Escape") {
      e.preventDefault();
      closeDrawers();
      return;
    }
    if (state.popover && e.key === "Enter" && mod) {
      e.preventDefault();
      savePopover();
      return;
    }
    if (state.popover && e.key === "Escape") {
      e.preventDefault();
      closePopover(false);
      return;
    }
    if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey &&
        !state.popover && el.modal.hidden && isLiveScreen(currentScreen()) && !isTyping(e.target)) {
      e.preventDefault();
      toggleMotionFreeze();
      return;
    }
    if (isTyping(e.target)) return;
    if (mod && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && (e.key === "y" || e.key === "Y")) {
      e.preventDefault();
      redo();
      return;
    }
    if (mod) return;
    if (e.key === "[" || e.key === "]" || e.key === "\\" || e.key === "¥") {
      // Panel shortcuts never fire while composing (IME), with Alt, or with an open popover.
      if (e.altKey || e.isComposing || e.keyCode === 229 || state.popover) return;
      e.preventDefault();
      panelShortcut(e.key === "¥" ? "\\" : e.key);
      return;
    }
    switch (e.key) {
      case "v":
      case "V":
        setTool("smart");
        break;
      case "i":
      case "I":
        if (currentScreen() && (currentScreen().kind === "html" || currentScreen().kind === "url")) {
          state.liveMode = "interact";
          renderTools();
          if (state.peekAnnotationId !== null) {
            state.peekAnnotationId = null;
            renderOverlay();
          }
        }
        break;
      case "a":
      case "A":
        if (currentScreen() && (currentScreen().kind === "html" || currentScreen().kind === "url")) {
          state.liveMode = "annotate";
          renderTools();
        }
        break;
      case "p":
      case "P":
        setTool("pin");
        break;
      case "r":
      case "R":
        setTool("rect");
        break;
      case "h":
      case "H":
        setTool("pan");
        break;
      case " ":
        // Space never grips while a popover, drawer or IME composition owns the key (typing returned above).
        if (state.popover || openDrawer || e.altKey || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        setSpacePan(true);
        break;
      case "o":
      case "O":
        if (state.popover || openDrawer || e.altKey || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        toggleAnnotationsVisible();
        break;
      case "+":
      case "=":
        zoomTo(state.zoom * 1.25);
        break;
      case "-":
      case "_":
        zoomTo(state.zoom / 1.25);
        break;
      case "0":
        fitAndFollow();
        break;
      case "1":
        zoomTo(1);
        break;
      case "Delete":
      case "Backspace":
        if (state.selectedId) {
          e.preventDefault();
          removeAnnotation(state.selectedId);
        }
        break;
      case "Enter":
        if (state.selectedId) {
          e.preventDefault();
          openPopover(state.selectedId, false);
        }
        break;
      case "Escape":
        if (state.popover) closePopover(false);
        else if (state.selectedId || state.peekAnnotationId) {
          state.selectedId = null;
          state.peekAnnotationId = null;
          renderAll();
        }
        break;
      case "ArrowDown":
      case "ArrowUp": {
        var i = state.screens.findIndex(function (s) {
          return s.id === state.currentId;
        });
        var next = state.screens[i + (e.key === "ArrowDown" ? 1 : -1)];
        if (next) {
          e.preventDefault();
          selectScreen(next.id);
        }
        break;
      }
    }
  });

  document.addEventListener("keyup", function (e) {
    if (e.key !== " " || !state.space) return;
    // A focused Studio button must not fire its Space click when the key was used to pan.
    if (!isTyping(e.target)) e.preventDefault();
    setSpacePan(false);
  });

  window.addEventListener("blur", function () {
    setSpacePan(false);
  });

  // ------------------------------------------------------------------ popover & toolbar wiring

  el.popover.addEventListener("submit", function (e) {
    e.preventDefault();
    savePopover();
  });
  el.popCancel.addEventListener("click", function () {
    closePopover(false);
  });
  el.popDelete.addEventListener("click", function () {
    if (!state.popover) return;
    var p = state.popover;
    if (p.isNew) return closePopover(false);
    state.popover = null;
    el.popover.hidden = true;
    removeAnnotation(p.id);
  });
  el.popover.addEventListener("pointerdown", function (e) {
    e.stopPropagation();
  });

  document.querySelectorAll(".tool").forEach(function (b) {
    b.addEventListener("click", function () {
      setTool(b.getAttribute("data-tool"));
    });
  });
  document.querySelectorAll("[data-drawer-open]").forEach(function (button) {
    button.addEventListener("click", function () {
      toggleDrawer(button.getAttribute("data-drawer-open"));
    });
  });
  document.querySelectorAll("[data-drawer-close]").forEach(function (button) {
    button.addEventListener("click", closeDrawers);
  });
  el.drawerScrim.addEventListener("click", closeDrawers);
  if (el.collapseLeftBtn) el.collapseLeftBtn.addEventListener("click", function () {
    setPanels(true, state.panels.right);
  });
  if (el.collapseRightBtn) el.collapseRightBtn.addEventListener("click", function () {
    setPanels(state.panels.left, true);
  });
  if (el.expandLeftBtn) el.expandLeftBtn.addEventListener("click", function () {
    setPanels(false, state.panels.right);
  });
  if (el.expandRightBtn) el.expandRightBtn.addEventListener("click", function () {
    setPanels(state.panels.left, false);
  });
  if (el.stageQuickExport) el.stageQuickExport.addEventListener("click", function () {
    runExport();
  });
  // Restore the desktop panel layout before the first render / fit.
  applyPanels(readPanels(), false);
  if (window.ResizeObserver) {
    try {
      new ResizeObserver(onViewportResize).observe(el.viewport);
    } catch (e) {
      /* the window resize handler below still re-renders the overlay */
    }
  }
  document.querySelectorAll('[data-action="fit"]').forEach(function (button) {
    button.addEventListener("click", fitAndFollow);
  });
  document.querySelector('[data-action="export"]').addEventListener("click", function () {
    el.exportBtn.click();
  });
  if (el.langToggle) {
    el.langToggle.querySelectorAll("[data-lang]").forEach(function (button) {
      button.addEventListener("click", function () {
        applyLanguage(button.getAttribute("data-lang"), true);
      });
    });
  }
  document.querySelectorAll(".seg button").forEach(function (b) {
    b.addEventListener("click", function () {
      state.filter = b.getAttribute("data-filter");
      storageSet((CONFIG.storageKey || "ui-fixer") + ":filter", state.filter);
      renderCards();
    });
  });
  el.undoBtn.addEventListener("click", undo);
  el.redoBtn.addEventListener("click", redo);
  if (el.toggleOverlayBtn) el.toggleOverlayBtn.addEventListener("click", toggleAnnotationsVisible);
  $("zoomIn").addEventListener("click", function () {
    zoomTo(state.zoom * 1.25);
  });
  $("zoomOut").addEventListener("click", function () {
    zoomTo(state.zoom / 1.25);
  });
  $("zoomFit").addEventListener("click", fitAndFollow);
  $("zoom100").addEventListener("click", function () {
    zoomTo(1);
  });

  // ------------------------------------------------------------------ adding images

  function readAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        resolve(String(reader.result));
      };
      reader.onerror = function () {
        reject(reader.error);
      };
      reader.readAsDataURL(file);
    });
  }

  function imageDims(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = function () {
        reject(new Error(t("imageLoadError")));
      };
      img.src = url;
    });
  }

  function addFiles(files) {
    var list = Array.prototype.filter.call(files || [], function (f) {
      return /^image\/(png|jpeg|webp)$/.test(f.type);
    });
    if (!list.length) {
      if (files && files.length) toast(t("imageTypeError"), true, function () { return t("imageTypeError"); });
      return;
    }
    var chain = Promise.resolve();
    list.forEach(function (file) {
      chain = chain.then(function () {
        if (file.size > 20 * 1024 * 1024) throw new Error(file.name + t("tooLarge"));
        return readAsDataUrl(file).then(function (dataUrl) {
          if (STATIC) {
            return imageDims(dataUrl).then(function (d) {
              var name = file.name || "pasted.png";
              var screen = {
                id: "local:" + Date.now().toString(36) + "-" + name,
                source: "local",
                name: name,
                stem: name.replace(/\.[^.]+$/, ""),
                url: dataUrl,
                width: d.width,
                height: d.height,
                elements: null,
              };
              state.screens.push(screen);
              return screen;
            });
          }
          return api("/api/upload", { name: file.name || "pasted.png", dataUrl: dataUrl }).then(function (res) {
            state.screens.push(res.screen);
            return res.screen;
          });
        }).then(function (screen) {
          closePopover(true);
          state.currentId = screen.id;
          state.selectedId = null;
          renderAll();
          toast(screen.name + t("addedToast"), false, function () { return screen.name + t("addedToast"); });
        });
      });
    });
    chain.catch(function (err) {
      toast(t("addFailed") + err.message, true, function () { return t("addFailed") + err.message; });
    });
  }

  el.fileInput.addEventListener("change", function () {
    addFiles(el.fileInput.files);
    el.fileInput.value = "";
  });

  var dragDepth = 0;
  window.addEventListener("dragenter", function (e) {
    if (!e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types, "Files") < 0) return;
    e.preventDefault();
    dragDepth++;
    document.body.classList.add("dragging-file");
  });
  window.addEventListener("dragleave", function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove("dragging-file");
  });
  window.addEventListener("dragover", function (e) {
    e.preventDefault();
  });
  window.addEventListener("drop", function (e) {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("dragging-file");
    if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });
  document.addEventListener("paste", function (e) {
    if (isTyping(e.target)) return;
    var items = (e.clipboardData && e.clipboardData.items) || [];
    var files = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        var f = items[i].getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  });

  // ------------------------------------------------------------------ export

  function loadImage(screen) {
    if (imageCache[screen.id]) return imageCache[screen.id];
    imageCache[screen.id] = new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        resolve(img);
      };
      img.onerror = function () {
        reject(new Error(screen.name + " " + t("imageReadError")));
      };
      img.src = screen.url;
    });
    return imageCache[screen.id];
  }

  function bake(screen, img, annotations) {
    var canvas = document.createElement("canvas");
    canvas.width = screen.width;
    canvas.height = screen.height;
    var ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, screen.width, screen.height);
    var unit = Math.max(1.5, Math.min(screen.width, screen.height) / 520);
    annotations.forEach(function (a) {
      var color = COLORS[a.kind];
      ctx.save();
      if (a.kind === "pin") {
        var x = a.rect[0];
        var y = a.rect[1];
        var r = 11 * unit;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - r * 0.82, y - r * 1.27);
        ctx.arc(x, y - r * 1.9, r, Math.PI * 0.79, Math.PI * 0.21);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = unit;
        ctx.strokeStyle = "#0D1110";
        ctx.stroke();
        label(ctx, String(a.n), x, y - r * 1.9, unit, INKS[a.kind], null);
      } else {
        ctx.fillStyle = hexA(color, 0.1);
        ctx.fillRect(a.rect[0], a.rect[1], a.rect[2], a.rect[3]);
        ctx.lineWidth = 2 * unit;
        ctx.strokeStyle = "#0D1110";
        ctx.strokeRect(a.rect[0], a.rect[1], a.rect[2], a.rect[3]);
        ctx.lineWidth = 1.4 * unit;
        ctx.strokeStyle = color;
        ctx.strokeRect(a.rect[0], a.rect[1], a.rect[2], a.rect[3]);
        var bh = 20 * unit;
        var by = a.rect[1] - bh - 2 * unit;
        if (by < 0) by = a.rect[1] + a.rect[3] + 2 * unit;
        if (by + bh > screen.height) by = a.rect[1] + 2 * unit;
        label(ctx, String(a.n), a.rect[0], by, unit, INKS[a.kind], color);
      }
      ctx.restore();
    });
    return canvas;
  }

  /** With a background color, (x, y) is the top-left of a pill; without, the center of the text. */
  function label(ctx, text, x, y, unit, ink, bg) {
    ctx.font = "600 " + Math.round(12 * unit) + "px ui-monospace, Menlo, monospace";
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    if (bg) {
      var h = 20 * unit;
      var w = Math.max(h, ctx.measureText(text).width + 12 * unit);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, h, h / 2);
      else ctx.rect(x, y, w, h);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.fillStyle = ink;
      ctx.fillText(text, x + w / 2, y + h / 2 + unit * 0.5);
    } else {
      ctx.fillStyle = ink;
      ctx.fillText(text, x, y + unit * 0.5);
    }
  }

  function crop(canvas, screen, a) {
    var pad = Math.round(Math.max(24, Math.min(screen.width, screen.height) * 0.03));
    var x0;
    var y0;
    var x1;
    var y1;
    if (a.kind === "pin") {
      var half = Math.round(Math.max(120, Math.min(screen.width, screen.height) * 0.12));
      x0 = a.rect[0] - half;
      y0 = a.rect[1] - half;
      x1 = a.rect[0] + half;
      y1 = a.rect[1] + half;
    } else {
      // Room for the number badge, which sits above the box or, at the top edge, below it.
      var badge = Math.round(26 * Math.max(1.5, Math.min(screen.width, screen.height) / 520));
      x0 = a.rect[0] - pad;
      y0 = a.rect[1] - pad - badge;
      x1 = a.rect[0] + a.rect[2] + pad;
      y1 = a.rect[1] + a.rect[3] + pad + badge;
    }
    x0 = clamp(Math.round(x0), 0, screen.width - 1);
    y0 = clamp(Math.round(y0), 0, screen.height - 1);
    x1 = clamp(Math.round(x1), x0 + 1, screen.width);
    y1 = clamp(Math.round(y1), y0 + 1, screen.height);
    var out = document.createElement("canvas");
    out.width = x1 - x0;
    out.height = y1 - y0;
    out.getContext("2d").drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  }

  function renderImages() {
    var images = {};
    var crops = {};
    var used = state.screens.filter(function (s) {
      return countFor(s.id) > 0;
    });
    var chain = Promise.resolve();
    used.filter(function (screen) { return screen.kind !== "html" && screen.kind !== "url"; }).forEach(function (screen) {
      chain = chain.then(function () {
        return loadImage(screen).then(function (img) {
          var list = state.annotations.filter(function (a) {
            return a.screenId === screen.id;
          });
          var canvas = bake(screen, img, list);
          images[screen.id] = canvas.toDataURL("image/png");
          list.forEach(function (a) {
            crops[a.id] = crop(canvas, screen, a);
          });
        });
      });
    });
    return chain.then(function () {
      return { images: images, crops: crops, used: used };
    });
  }

  function exportAnnotations() {
    return state.annotations
      .filter(function (a) {
        return screenById(a.screenId);
      })
      .map(function (a) {
        return {
          id: a.id,
          n: a.n,
          screenId: a.screenId,
          kind: a.kind,
          rect: a.rect,
          element: a.element || null,
          tags: a.tags || [],
          comment: a.comment || "",
          route: a.route,
          viewport: a.viewport,
          motion: a.motion || "",
          selector: (a.element && a.element.selector) || a.selector || undefined,
        };
      });
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () {
          return true;
        },
        function () {
          return legacyCopy();
        }
      );
    }
    return Promise.resolve(legacyCopy());
  }

  function legacyCopy() {
    try {
      el.modalText.focus();
      el.modalText.select();
      var ok = document.execCommand("copy");
      if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) el.modalText.blur();
      return ok;
    } catch (e) {
      return false;
    }
  }

  function safeStem(text) {
    return String(text).replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "screen";
  }

  function download(name, href) {
    var a = document.createElement("a");
    a.href = href;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (String(href).indexOf("blob:") === 0) {
      setTimeout(function () {
        URL.revokeObjectURL(href);
      }, 1000);
    }
  }

  function textHref(text, type) {
    return URL.createObjectURL(new Blob([text], { type: type }));
  }

  function runExport() {
    if (state.popover) savePopover();
    var annotations = exportAnnotations();
    if (!annotations.length) {
      toast(t("noAnnotations"), true, function () { return t("noAnnotations"); });
      return;
    }
    closeDrawers();
    el.exportBtn.disabled = true;
    if (el.stageQuickExport) el.stageQuickExport.disabled = true;
    setStatus("exporting");
    renderImages()
      .then(function (rendered) {
        if (!STATIC) {
          // Live screens are measured in the browser (Full-page height, viewport preset); images keep their file size.
          var screenSizes = {};
          state.screens.forEach(function (s) {
            if (s.kind === "html" || s.kind === "url") screenSizes[s.id] = { width: Math.round(s.width), height: Math.round(s.height) };
          });
          return api("/api/export", { annotations: annotations, nextN: state.nextN, images: rendered.images, crops: rendered.crops, lang: state.lang, screenSizes: screenSizes }).then(function (res) {
            if (typeof res.round === "number") state.round = res.round;
            var files = [res.files.markdown, res.files.json];
            if (res.files.round && res.files.round.dir) files.push(res.files.round.dir);
            Object.keys(res.files.annotated || {}).forEach(function (k) {
              files.push(res.files.annotated[k]);
            });
            if (Object.keys(res.files.crops || {}).length) {
              files.push(Object.keys(res.files.crops).length + t("cropCount") + dirOf(firstValue(res.files.crops)));
            }
            return { markdown: res.markdown, files: files, savedTo: dirOf(res.files.markdown), rendered: rendered, round: state.round };
          });
        }
        var createdAt = new Date().toISOString();
        var paths = { annotated: {}, crops: {} };
        rendered.used.forEach(function (s) {
          if (rendered.images[s.id]) paths.annotated[s.id] = "ui-fixer_" + safeStem(s.stem) + "_annotated.png";
        });
        annotations.forEach(function (a) {
          if (rendered.crops[a.id]) paths.crops[a.id] = "ui-fixer_crop_" + safeStem(a.id) + ".png";
        });
        var screens = rendered.used.map(function (s) {
          return { id: s.id, name: s.name, width: s.width, height: s.height, source: s.source, kind: s.kind || "image" };
        });
        var markdown = Format.buildMarkdown({ title: CONFIG.title, createdAt: createdAt, screens: screens, annotations: annotations, paths: paths, lang: state.lang });
        var feedback = { version: 1, title: CONFIG.title, createdAt: createdAt, lang: state.lang, nextN: state.nextN, screens: screens, annotations: annotations, paths: paths };
        storageSet((CONFIG.storageKey || "ui-fixer") + ":feedback", JSON.stringify({ feedback: feedback, markdown: markdown }));
        return { markdown: markdown, feedback: feedback, paths: paths, rendered: rendered, files: [] };
      })
      .then(function (result) {
        showModal(result);
        return copyText(result.markdown).then(function (ok) {
          var copied = ok;
          toast(
            copied ? t("copiedInstructions") : t("copyInstructionsFallback"),
            !copied,
            function () { return copied ? t("copiedInstructions") : t("copyInstructionsFallback"); },
          );
          setStatus(result.savedTo ? "savedTo" : "savedInBrowser", result.savedTo);
        });
      })
      .catch(function (err) {
        setStatus(null);
        toast(t("exportFailed") + err.message, true, function () { return t("exportFailed") + err.message; });
      })
      .then(function () {
        el.exportBtn.disabled = false;
        if (el.stageQuickExport) el.stageQuickExport.disabled = false;
      });
  }

  function firstValue(map) {
    var keys = Object.keys(map || {});
    return keys.length ? map[keys[0]] : "";
  }

  function dirOf(path) {
    var text = String(path || "");
    var i = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
    return i > 0 ? text.slice(0, i) : text;
  }

  function showModal(result) {
    el.modalText.value = result.markdown;
    el.modalSub.textContent = (result.savedTo ? t("saved") : t("browserSaved")) +
      (result.round ? " · " + t("roundLabel") + " " + result.round : "");
    el.modalFiles.textContent = "";
    (result.files || []).forEach(function (f) {
      el.modalFiles.appendChild(node("li", null, f));
    });
    Array.prototype.slice.call(el.modalActions.querySelectorAll(".dl")).forEach(function (n) {
      n.remove();
    });
    if (STATIC) {
      var addButton = function (textKey, onClick) {
        var b = node("button", "text-btn dl");
        b.type = "button";
        b.innerHTML = ICONS.download;
        b.setAttribute("data-download-key", textKey);
        b.appendChild(document.createTextNode(t(textKey)));
        b.addEventListener("click", onClick);
        el.modalActions.insertBefore(b, el.modalCopy);
      };
      addButton("feedback.md", function () {
        download("feedback.md", textHref(result.markdown, "text/markdown"));
      });
      addButton("feedback.json", function () {
        download("feedback.json", textHref(JSON.stringify(result.feedback, null, 2), "application/json"));
      });
      if (Object.keys(result.rendered.images).length) {
        addButton("bakedPng", function () {
          Object.keys(result.rendered.images).forEach(function (id, i) {
            setTimeout(function () {
              download(result.paths.annotated[id], result.rendered.images[id]);
            }, i * 250);
          });
        });
      }
      if (Object.keys(result.rendered.crops).length) {
        addButton("cropPng", function () {
          Object.keys(result.rendered.crops).forEach(function (id, i) {
            setTimeout(function () {
              download(result.paths.crops[id], result.rendered.crops[id]);
            }, i * 250);
          });
        });
      }
    }
    setSpacePan(false);
    el.modal.hidden = false;
    if (!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches)) {
      setTimeout(function () {
        el.modalText.focus();
        el.modalText.select();
      }, 0);
    }
  }

  function closeModal() {
    el.modal.hidden = true;
  }

  el.exportBtn.addEventListener("click", runExport);
  el.modalClose.addEventListener("click", closeModal);
  el.modal.addEventListener("click", function (e) {
    if (e.target === el.modal) closeModal();
  });
  el.modalCopy.addEventListener("click", function () {
    copyText(el.modalText.value).then(function (ok) {
      var copied = ok;
      toast(copied ? t("copied") : t("copyFailedShort"), !copied, function () {
        return copied ? t("copied") : t("copyFailedShort");
      });
    });
  });

  // ------------------------------------------------------------------ boot

  function loadAnnotations(session) {
    var draft = null;
    try {
      draft = JSON.parse(storageGet(draftKey()) || "null");
    } catch (e) {
      draft = null;
    }
    var fromSession = session && Array.isArray(session.annotations) ? session.annotations : null;
    var useDraft = draft && Array.isArray(draft.annotations) && (!fromSession || (draft.savedAt || "") > (session.createdAt || ""));
    var list = useDraft ? draft.annotations : fromSession || [];
    var text = function (value, max) {
      return typeof value === "string" ? value.slice(0, max) : undefined;
    };
    state.annotations = list
      .filter(function (a) {
        return a && screenById(a.screenId) && Array.isArray(a.rect) && a.rect.length === 4 && Format.KIND_LABEL[a.kind];
      })
      .map(function (a) {
        var restored = {
          id: String(a.id || ""),
          n: Number.isInteger(a.n) && a.n > 0 ? a.n : 0,
          screenId: a.screenId,
          kind: a.kind,
          rect: a.rect.map(Number),
          element: a.element && typeof a.element === "object" ? a.element : null,
          tags: Array.isArray(a.tags) ? a.tags.slice() : [],
          comment: a.comment || "",
          route: text(a.route, 500),
          viewport: text(a.viewport, 40),
          motion: typeof a.motion === "string" ? a.motion.trim().slice(0, 500) : "",
        };
        var selector = text(a.selector, 500) || (restored.element && text(restored.element.selector, 500));
        if (selector) {
          restored.selector = selector;
          if (restored.element && !restored.element.selector) restored.element.selector = selector;
        }
        return restored;
      });
    state.annotations.forEach(function (a) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(a.id)) a.id = "";
    });
    state.annotations.forEach(function (a) {
      if (!a.id) a.id = newId();
      var m = /^a(\d+)$/.exec(a.id);
      if (m) state.seq = Math.max(state.seq, Number(m[1]) + 1);
    });
    [draft && draft.nextN, session && session.nextN].forEach(function (value) {
      if (Number.isInteger(value) && value > state.nextN && value < 1e9) state.nextN = value;
    });
    if (session && Number.isInteger(session.round) && session.round > 0) state.round = session.round;
    ensureNumbers();
    return state.annotations.length ? (useDraft ? "browserDraft" : "savedSession") : null;
  }

  function boot(screens, session) {
    state.screens = screens;
    state.currentId = screens.length ? screens[0].id : null;
    initStableI18nWidths();
    var savedLanguage = storageGet("ui-fixer:lang");
    var initialLanguage = CONFIG.langExplicit ? CONFIG.lang : savedLanguage === "ja" ? "ja" : "en";
    var restored = loadAnnotations(session);
    applyLanguage(initialLanguage, false);
    var savedFilter = storageGet((CONFIG.storageKey || "ui-fixer") + ":filter");
    if (savedFilter === "all" || savedFilter === "screen") state.filter = savedFilter;
    el.title.textContent = CONFIG.title || "UI Fixer";
    document.title = CONFIG.title || "UI Fixer";
    renderTools();
    renderAll();
    if (restored) setStatus("restored", { source: restored, count: state.annotations.length });
  }

  if (STATIC) {
    boot(CONFIG.screens || [], null);
  } else {
    api("/api/screens")
      .then(function (data) {
        boot(data.screens || [], data.session);
      })
      .catch(function (err) {
        boot([], null);
        toast(t("loadFailed") + err.message, true, function () { return t("loadFailed") + err.message; });
      });
  }
})();
