/* UI Fixer preview bridge: messages only from / to window.parent at the pinned Studio origin. */
(function () {
"use strict";
if (window.__uiFixerBridgeLoaded) return;
window.__uiFixerBridgeLoaded = true;
if (!window.parent || window.parent === window) return;
var CHANNEL_IN = "ui-fixer-studio", CHANNEL_OUT = "ui-fixer-bridge", script = document.currentScript;
var STATIC = !!(script && script.getAttribute("data-static-mode") === "1");
var declared = (script && script.getAttribute("data-studio-origin")) || "", allowedOrigins = [], studioOrigin = null;
if (STATIC) {
 allowedOrigins = [declared || "null", "null"];
} else {
 var match = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})$/.exec(declared);
 if (!match) return;
 allowedOrigins = ["http://127.0.0.1:" + match[2], "http://localhost:" + match[2]];
}
var state = { speed: 1, paused: false, mode: "interact", pan: false, raf: 0, lastInnerScrollAt: 0, route: "" };
var bridgeSpace = false; // Space held while focus is inside the preview: the Studio hand grip owns the key.
var doc = {
 base: null, last: null, waiting: 0, timer: 0, reason: "", dirtyAt: 0, rebaseAt: 0,
 pins: [], pinSignature: "", observer: null, vpSeen: 0,
};
var vpTask = false, vpRecs = null, vpBase = 0, vpEchoAt = 0, slideAt = 0, userTask = false, tick = Promise.resolve();
var curInner = 0, prevInner = 0, innerGrewAt = 0, vpAt = 0, vpVal = 0, vpDelta = 0, vpSheets = "", vpTexts = null, vpSheetLen = null;
var assetTask = false, vpNotHero = new WeakSet(), vpMatchEl = null, vpEchoEl = null, vpEchoV = 0, vpSameAt = 0, rsTask = 0, vpNotAffine = new WeakSet(), vpAff = new WeakMap(), vpAnyTask = 0;
function syncInner() {
 var h = readInnerHeight();
 if (h > curInner + 2) { prevInner = curInner; curInner = h; innerGrewAt = Date.now(); } else if (curInner - h > 2) prevInner = curInner = h;
}
function vpClr() { vpAnyTask = 0; }
function vpQ() { tick.then(vpClr); }
function viewportRead(val) {
 if (!doc.base || doc.base.mode !== "full") return;
 syncInner();
 var now = Date.now(), dV = curInner - prevInner;
 if (userTask || assetTask) return;
 if (!vpAnyTask) try { tick.then(vpQ); vpAnyTask = 1; } catch (e) {}
 if (now - innerGrewAt >= 2000 || dV <= 2) return;
 vpAt = now; vpVal = val; vpDelta = dV;
 if (vpTask) return;
 tick.then(function () {
  var more = doc.observer ? doc.observer.takeRecords() : [];
  if (more.length) onMutations(more);
  vpTask = false;
  var dRaw = readDocHeight().raw - vpBase;
  if (dRaw > 2 && vpEchoMatch(vpRecs, vpVal, vpDelta, dRaw, vpSheets, vpTexts, vpSheetLen)) { vpEchoAt = Date.now(); vpEchoEl = vpMatchEl; vpEchoV = vpVal; vpAt = 0; }
  vpRecs = null;
 });
 vpTask = true; vpRecs = [];
 vpBase = readDocHeight().raw;
 if (vpSheets !== (vpSheets = sheetSignature()) || !vpTexts) { vpTexts = new Set(); eachRule(function (t) { vpTexts.add(t); }, 0, vpSheetLen = new WeakMap()); }
}
function inBand(ratio) {
 return ratio >= 0.35 && ratio <= 8.5;
}
function styleLengths(text) {
 var out = Object.create(null), re = /(?:^|[;{])\s*(--[\w-]+|(?:min-)?height)\s*:\s*([0-9.]+)px/gi, m;
 while ((m = re.exec(text || ""))) out[m[1].toLowerCase()] = +m[2];
 return out;
}
function heightStep(r, V, dV, rec) {
 var was = styleLengths(r.oldValue), cur = styleLengths(r.target.getAttribute("style")), out = 0, hero = !vpNotHero.has(r.target), aff = !vpNotAffine.has(r.target), ln = vpAff.get(r.target);
 if (r.target === vpEchoEl) dV = V - vpEchoV;
 for (var k in cur) {
  var n = cur[k], o = was[k] || 0, custom = k[0] === "-", step = (n - o) / dV, off = step * V - n, prop = Math.abs(step - n / V) <= 0.025 + 2 / dV, ok = aff && off >= -2 && off <= 600;
  if (hero && ((custom && Math.abs(n * 100 - V) <= 150 && (!o || Math.abs((n - o) * 100 - dV) <= 8 + dV / 10)) || (n > o + 2 &&
   inBand(n / V) && inBand(step) && ((!o ? dV >= V / 2 : 0) || prop || (ok && (!ln || Math.abs(ln.r * V - ln.c - n) <= 2 + Math.abs(V - ln.v) / ln.dv)))))) {
   if (rec && !ln && ok && o > 0 && !prop) vpAff.set(r.target, { r: step, c: off, v: V, dv: dV });
   return 2;
  }
  if (!custom && n > o + 2) out = 1;
 }
 return out;
}
function cssMatchesVp(text, V, dV, dRaw) {
 var cur = styleLengths(text), tol = 0.025 + 2 / dV;
 for (var k in cur) {
  var n = cur[k];
  if ((k[0] === "-" && Math.abs(n * 100 - V) <= 150) || (inBand(n / V) && (Math.abs(n / V - dRaw / dV) <= tol || (Math.abs(n - dRaw) <= 4 && inBand(dRaw / dV))))) return true;
 }
 return false;
}
function vpEchoMatch(records, V, dV, dRaw, prevSheets, prevTexts, prevLen) {
 vpMatchEl = null;
 if (!(dV > 2) || !records) return false;
 var hit = false, css = function (text) { if (cssMatchesVp(text, V, dV, dRaw)) hit = true; };
 for (var i = 0; i < records.length; i++) {
  var r = records[i], t = r.target;
  if (r.type === "childList") {
   if (t.nodeName === "STYLE") css(t.textContent);
   else for (var j = 0; j < r.addedNodes.length; j++) { if (r.addedNodes[j].nodeName !== "STYLE") return false; css(r.addedNodes[j].textContent); }
  } else if (r.type === "characterData") {
   if (t.parentNode && t.parentNode.nodeName === "STYLE") css(t.parentNode.textContent);
  } else if (r.attributeName === "style" && heightStep(r, V, dV, 1) === 2) { hit = true; vpMatchEl = t; }
 }
 return hit || sheetSignature() !== prevSheets && eachRule(function (t) { if (!prevTexts || !prevTexts.has(t)) css(t); }, prevLen) && inBand(dRaw / dV) || hit;
}
function eachRule(fn, prevLen, lens, capped) {
 styleSheets().forEach(function (sheet) {
  try {
   var r = sheet.cssRules, n = r.length, i = 0, q = prevLen ? prevLen.get(sheet) || 0 : 0, p = q.n | 0;
   if (lens) { var t = (r[n - 1] || 0).cssText, u = (r[n - 2] || 0).cssText; lens.set(sheet, { n: n, m: (r[Math.min(n, 4096) - 1] || 0).cssText, u: u, t: t === u ? 0 : t }); }
   if (!prevLen || n > p) for (; i < n; i++) { if (i === 4096 && n > 4097) i = n - p <= 4096 && r[Math.min(p, i) - 1].cssText === q.m && r[p - 2].cssText === q.u && r[p - 1].cssText === q.t ? Math.max(p, i) : capped = n - 1; fn(r[i].cssText); }
  } catch (e) {}
 });
 return capped;
}
function onMutations(records) {
 var now = Date.now(), last = doc.last;
 records.forEach(function (r) {
  if (r.attributeName !== "style" || heightStep(r, curInner, curInner - prevInner) !== 1) return;
  slideAt = now;
  if (!rsTask && !vpAnyTask && now - innerGrewAt >= 2000 && last) vpNotAffine.add(r.target);
  if (r.target === vpEchoEl && last && now - last.vpAbsAt < 1500 && innerGrewAt <= last.vpAbsAt) { vpSameAt = now; vpNotHero.add(r.target); }
 });
 if (vpTask && vpRecs) vpRecs.push.apply(vpRecs, records);
 else if (now - vpAt >= 1500) vpAt = 0;
 else if (!userTask && !assetTask && last) {
  var dRaw = readDocHeight().raw - last.raw;
  if (dRaw > 2 && vpEchoMatch(records, vpVal, vpDelta, dRaw, vpSheets, vpTexts, vpSheetLen)) { vpEchoAt = now; vpEchoEl = vpMatchEl; vpEchoV = vpVal; vpAt = 0; }
 }
 markDirty("mutation");
}
window.addEventListener("resize", function () { userTask = assetTask = false; rsTask = 1; setTimeout(function () { rsTask = 0; }); syncInner(); scheduleMeasure("resize"); }, true);
document.addEventListener("load", function (e) { if (e.target.nodeName === "IMG") { assetTask = true; setTimeout(function () { assetTask = false; }); } }, true);
["pointerdown", "click", "keydown"].forEach(function (name) {
 window.addEventListener(name, function () { userTask = true; setTimeout(function () { userTask = false; }); }, true);
});
function spy(target, name, root) {
 try {
  var d = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { get: function () { var v = d.get.call(this); if (!root || this === document.documentElement) try { viewportRead(v); } catch (e) {} return v; }, set: d.set, enumerable: d.enumerable, configurable: true });
  return d.get;
 } catch (e) { return null; }
}
var nativeInnerHeight = spy(window, "innerHeight");
var nativeClientHeight = spy(Element.prototype, "clientHeight", true);
if (window.VisualViewport) spy(VisualViewport.prototype, "height");
function readInnerHeight() { return nativeInnerHeight ? nativeInnerHeight.call(window) : window.innerHeight; }
function readClientHeight(elm) { return nativeClientHeight ? nativeClientHeight.call(elm) : elm.clientHeight; }
function post(message) {
  message.channel = CHANNEL_OUT;
  if (STATIC) {
    // The sandboxed srcdoc has an opaque origin and cannot name the parent origin reliably.
    window.parent.postMessage(message, "*");
    return;
  }
  if (!studioOrigin) return;
  window.parent.postMessage(message, studioOrigin);
}
function currentRoute() {
 try { return location.pathname + location.search + location.hash; } catch (e) { return ""; }
}
function reportRoute() {
 var route = currentRoute();
 if (route === state.route) return;
 state.route = route; post({ type: "route", route: route });
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function cssEscape(value) {
 if (window.CSS && CSS.escape) return CSS.escape(value);
 return String(value).replace(/([^a-zA-Z0-9_-])/g, "\\$1");
}
function liveSelector(elm) {
if (elm.getAttribute("data-testid")) { var testId = elm.getAttribute("data-testid").replace(/\\/g, "\\\\").replace(/"/g, '\\"'); return '[data-testid="' + testId + '"]'; }
if (elm.id) return "#" + cssEscape(elm.id);
var parts = [], current = elm;
while (current && current.nodeType === 1 && parts.length < 4) {
var part = current.tagName.toLowerCase();
var classes = Array.prototype.filter.call(current.classList || [], function (name) { return /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(name); }).slice(0, 2);
if (classes.length) part += "." + classes.join(".");
var parent = current.parentElement, tagName = current.tagName;
var siblings = parent ? Array.prototype.filter.call(parent.children, function (child) { return child.tagName === tagName; }) : [];
if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
parts.unshift(part);
var selector = parts.join(" > ");
try { if (document.querySelectorAll(selector).length === 1) return selector; } catch (e) {}
current = current.parentElement;
}
return parts.join(" > ");
}
function cssDurationMs(value) {
 var amount = parseFloat(value);
 if (!isFinite(amount)) return "";
 return Math.round(amount * (/ms\s*$/i.test(value) ? 1 : 1000)) + "ms";
}
function extractMotionInfo(target) {
var details = [], animations = [];
try {
if (target && target.getAnimations) animations = target.getAnimations();
var ancestor = target && target.parentElement, depth = 0;
while (!animations.length && ancestor && ancestor.nodeType === 1 && depth < 3) { animations = ancestor.getAnimations ? ancestor.getAnimations() : []; ancestor = ancestor.parentElement; depth++; }
} catch (e) { animations = []; }
animations.slice(0, 3).forEach(function (anim) {
try {
var timing = anim.effect && anim.effect.getTiming ? anim.effect.getTiming() : {};
var duration = Number(timing.duration), easing = timing.easing;
if (anim.animationName && (!easing || easing === "linear") && anim.effect && anim.effect.getKeyframes) {
var keyframes = anim.effect.getKeyframes();
if (keyframes && keyframes.length > 0 && keyframes[0].easing) easing = keyframes[0].easing;
}
var part = anim.animationName || anim.transitionProperty || "animation";
if (isFinite(duration)) part += " " + Math.round(duration) + "ms";
if (easing) part += " " + easing;
if (anim.playState) part += " " + anim.playState;
var currentTime = typeof anim.currentTime === "number" ? anim.currentTime : NaN;
if (isFinite(duration) && duration > 0 && isFinite(currentTime)) { part += " " + Math.round((currentTime / duration) * 100) + "%"; }
details.push(part);
} catch (e) {}
});
if (!details.length && target) {
try {
var style = window.getComputedStyle(target);
var first = function (value) { return String(value || "").split(",")[0].trim(); };
if (String(style.transitionDuration || "").split(",").some(function (value) { return parseFloat(value) > 0; })) {
details.push(first(style.transitionProperty || "transition") + " " + cssDurationMs(first(style.transitionDuration)) + " " + (style.transitionTimingFunction || "ease"));
}
if (style.animationName && style.animationName !== "none") {
details.push(first(style.animationName) + " " + cssDurationMs(first(style.animationDuration)) + " " + (style.animationTimingFunction || "ease"));
}
} catch (e) {}
}
if (state.speed !== 1) details.push("speed=" + state.speed + "x");
if (state.paused) details.push("frozen");
return details.join(" · ").trim().slice(0, 500);
}
function elementAt(x, y) {
var width = window.innerWidth || document.documentElement.clientWidth, height = readInnerHeight() || readClientHeight(document.documentElement);
var viewportArea = width * (doc.base ? Math.min(height, doc.base.height) : height), target = document.elementFromPoint(x, y);
if (!target) return null;
var semantic = "button,a[href],input,textarea,select,[role],[data-testid],h1,h2,h3,h4,h5,h6,label,img,nav,header,section,article";
var chosen = null, current = target;
while (current && current !== document.documentElement) { if (current.matches && current.matches(semantic)) { chosen = current; break; } current = current.parentElement; }
if (!chosen) {
current = target;
while (current && current !== document.documentElement) {
var bounds = current.getBoundingClientRect();
if (bounds.width > 0 && bounds.height > 0 && bounds.width * bounds.height < viewportArea * 0.9) { chosen = current; break; }
current = current.parentElement;
}
}
if (!chosen) chosen = target;
var r = chosen.getBoundingClientRect(), tag = chosen.tagName.toLowerCase();
var left = clamp(r.left, 0, width), top = clamp(r.top, 0, height), right = clamp(r.right, 0, width), bottom = clamp(r.bottom, 0, height);
var role = chosen.getAttribute("role") || (tag === "a" ? "link" : tag === "button" ? "button" : tag);
var label = chosen.getAttribute("aria-label") || chosen.getAttribute("alt") ||
(chosen.innerText || chosen.textContent || "").trim().replace(/\s+/g, " ").slice(0, 200);
return { role: role, tag: tag, label: label, title: chosen.getAttribute("title") || "",
identifier: chosen.getAttribute("data-testid") || chosen.id || "", selector: liveSelector(chosen),
rect: [Math.round(left), Math.round(top), Math.round(Math.max(0, right - left)), Math.round(Math.max(0, bottom - top))],
route: currentRoute(), motion: extractMotionInfo(chosen) };
}
function applyMotion() {
try {
if (!document.getAnimations) return;
document.getAnimations().forEach(function (anim) {
try {
if (anim.playbackRate !== state.speed) { try { anim.playbackRate = state.speed; } catch (e) { if (anim.updatePlaybackRate) anim.updatePlaybackRate(state.speed); } }
if (state.paused) {
if (anim.playState === "running") { anim.pause(); anim.__uiFixerPaused = true; }
} else if (anim.__uiFixerPaused && anim.playState === "paused") { anim.play(); delete anim.__uiFixerPaused; }
} catch (e) {}
});
} catch (e) {}
}
function syncMotionLoop() {
 var active = state.speed !== 1 || state.paused;
 if (!active) { if (state.raf) cancelAnimationFrame(state.raf); state.raf = 0; return; }
 if (state.raf) return;
 var tick = function () { state.raf = 0; if (state.speed === 1 && !state.paused) return; applyMotion(); state.raf = requestAnimationFrame(tick); };
 state.raf = requestAnimationFrame(tick);
}
["transitionrun", "transitionstart", "animationstart"].forEach(function (name) {
 document.addEventListener(name, applyMotion, true);
});
function normalizeWheelDelta(e) {
 var scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (doc.base && doc.base.height) || readInnerHeight() || 600 : 1;
 return { dx: e.deltaX * scale, dy: e.deltaY * scale };
}
function canScrollInDirection(target, root, dx, dy) {
var current = target && target.nodeType === 1 ? target : root;
var result = { x: false, y: false, hasOverflowX: false, hasOverflowY: false };
while (current) {
if (current.nodeType === 1) {
var isDocumentRoot = current === root || current === document.documentElement || current === document.body;
var style = window.getComputedStyle(current);
var open = isDocumentRoot ? /^(auto|scroll|visible)$/ : /^(auto|scroll|overlay)$/;
var canOverflowX = open.test(style.overflowX), canOverflowY = open.test(style.overflowY);
var hasOverflowX = canOverflowX && current.scrollWidth > current.clientWidth + 1, hasOverflowY = canOverflowY && current.scrollHeight > readClientHeight(current) + 1;
result.hasOverflowX = result.hasOverflowX || hasOverflowX;
result.hasOverflowY = result.hasOverflowY || hasOverflowY;
if (hasOverflowX && ((dx < 0 && current.scrollLeft > 0) || (dx > 0 && current.scrollLeft + current.clientWidth < current.scrollWidth - 1))) result.x = true;
if (hasOverflowY && ((dy < 0 && current.scrollTop > 0) || (dy > 0 && current.scrollTop + readClientHeight(current) < current.scrollHeight - 1))) result.y = true;
if (current === root) break;
var parent = current.assignedSlot || current.parentElement || current.parentNode;
if (parent && parent.nodeType === 11 && parent.host) parent = parent.host;
current = parent;
} else if (current === root) break;
else current = current.host || current.parentNode;
}
return result;
}
function shouldLetPrototypeScroll(target, dx, dy) {
 var root = document.scrollingElement || document.documentElement || document.body, scroll = canScrollInDirection(target, root, dx, dy);
 var vertical = Math.abs(dy) >= Math.abs(dx), now = nowMs();
 if ((vertical && scroll.y) || (!vertical && scroll.x)) { state.lastInnerScrollAt = now; return true; }
 return now - state.lastInnerScrollAt < 220 && ((vertical && scroll.hasOverflowY) || (!vertical && scroll.hasOverflowX));
}
document.addEventListener("wheel", function (event) {
 if (event.ctrlKey || event.metaKey) {
  event.preventDefault(); post({ type: "wheel", action: "zoom", deltaY: event.deltaY, ctrlKey: event.ctrlKey, clientX: event.clientX, clientY: event.clientY }); return;
 }
 var delta = normalizeWheelDelta(event);
 if (!state.pan && shouldLetPrototypeScroll(event.target, delta.dx, delta.dy)) return;
 event.preventDefault(); post({ type: "wheel", action: "pan", dx: delta.dx, dy: delta.dy, shiftKey: event.shiftKey });
}, { capture: true, passive: false });
function releaseSpace() {
 if (!bridgeSpace) return false;
 bridgeSpace = false; state.pan = false; post({ type: "space", down: false }); return true;
}
document.addEventListener("keydown", function (event) {
 if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.keyCode === 229) return;
 var target = event.target;
 if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
 var raw = String(event.key || "");
 if (raw === " ") {
  // Outside editable fields Space is the Studio hand grip: the preview neither scrolls nor clicks.
  event.preventDefault();
  if (!bridgeSpace) { bridgeSpace = true; state.pan = true; post({ type: "space", down: true }); }
  return;
 }
 if (raw === "[" || raw === "]" || raw === "\\" || raw === "¥") {
  post({ type: "key", key: raw === "¥" ? "\\" : raw }); return;
 }
 var key = raw.toLowerCase();
 if (key === "f" || key === "i" || key === "a" || key === "o") post({ type: "key", key: key });
}, true);
document.addEventListener("keyup", function (event) {
 if (event.key === " " && releaseSpace()) event.preventDefault();
}, true);
window.addEventListener("blur", releaseSpace);
["pushState", "replaceState"].forEach(function (name) {
 var original = history[name];
 if (typeof original !== "function") return;
 history[name] = function () {
  var result = original.apply(this, arguments); try { reportRoute(); } catch (e) {} return result;
 };
});
window.addEventListener("popstate", reportRoute); window.addEventListener("hashchange", reportRoute);
var MAX_DOC_HEIGHT = 16384, MAX_GROWTH_STEPS = 3, DIRTY_WINDOW_MS = 1000, MEASURE_DELAY_MS = 120, BASE_WAIT_MS = 800;
var ECHO_WINDOW_MS = 300;
var VIEWPORT_UNIT_TEST = /\d(?:[dsl]?v(?:h|min|max))(?![a-z0-9_-])/i;
function pinViewportUnits(value, width, height) {
 var unit = /(^|[\s(,*/+])(-?(?:\d+\.?\d*|\.\d+))([dsl]?v(?:h|min|max))(?![a-z0-9_-])/gi;
 return String(value).replace(unit, function (all, lead, amount, name) {
  var n = Number(amount);
  if (!isFinite(n)) return all;
  var lower = name.toLowerCase();
  var size = /min$/.test(lower) ? Math.min(width, height) : /max$/.test(lower) ? Math.max(width, height) : height;
  return lead + Math.round(n * size) / 100 + "px";
 });
}
function docSizeDecision(prev, next, limits) {
 var state = { height: prev.height, raw: next.raw, inner: next.inner, baseInner: prev.baseInner, k: prev.k, steps: prev.steps,
  flow: next.flow, grewAt: prev.grewAt, echo: prev.echo || 0, absAt: prev.absAt || 0, preEcho: prev.preEcho || 0,
  selfAt: prev.selfAt || 0, pend: !!prev.pend, vpAbsAt: prev.vpAbsAt || 0, vpPre: prev.vpPre || 0 };
 function out(report, height) { if (report) state.height = height; return { report: report, rebase: false, state: state }; }
 function fit(height) { return Math.max(1, Math.min(limits.max, Math.round(height))); }
 var dInner = next.inner - prev.inner, dRaw = next.raw - prev.raw, vpRead = !!next.vpRead;
 if (dInner > 0 && dRaw >= 0) {
  var first = prev.inner === prev.baseInner, multiple = Math.round(dRaw / dInner);
  if (first && !next.dirty) state.k = Math.round(Math.min(8, Math.max(0, dRaw / dInner)) * 1000) / 1000;
  else if (first && dInner >= 200 && multiple >= 1 && multiple <= 8 && Math.abs(dRaw - multiple * dInner) <= 4) state.k = Math.max(prev.k, multiple);
  else if (prev.k > 0 && dInner >= 20 && dRaw < prev.k * dInner - 8) state.k = dRaw <= 2 ? 0 : Math.min(prev.k, Math.floor(dRaw / dInner));
  else if (dRaw <= 2 && dInner >= 20) state.k = 0;
 }
 var baseCorrected = next.raw - state.k * (next.inner - state.baseInner);
 var corrected = fit(baseCorrected - state.echo), grown = corrected > prev.height + 2;
 if (dInner <= 0 && next.now - state.grewAt >= limits.echoWindow) {
  if (!vpRead && state.absAt > 0 && next.now - state.absAt < 1500 && (grown || state.pend)) {
   state.echo = state.preEcho; state.absAt = 0; state.selfAt = next.now;
   corrected = fit(baseCorrected - state.echo); grown = corrected > prev.height + 2;
  }
  if (!vpRead && next.vpSame && state.vpAbsAt > 0 && next.now - state.vpAbsAt < 1500 && grown) {
   state.echo = state.vpPre; state.vpAbsAt = 0;
   corrected = fit(baseCorrected - state.echo); grown = corrected > prev.height + 2;
  }
  if (next.now - state.vpAbsAt >= 1500) state.vpAbsAt = 0;
  state.pend = false;
  if (!grown || next.now - state.absAt >= 1500) state.absAt = 0;
 }
 if (grown) {
  if (dInner > 0 || vpRead || (state.grewAt > 0 && next.now - state.grewAt < limits.echoWindow)) {
   if (dInner > 0 || vpRead) state.grewAt = next.now;
   if (prev.steps < limits.maxSteps) {
    state.steps = prev.steps + 1;
    return out(true, corrected);
   }
   if (vpRead && !state.vpAbsAt) { state.vpPre = state.echo; state.vpAbsAt = next.now; }
   if (vpRead) state.absAt = state.selfAt = 0;
   else if (dInner > 0) {
    if (state.selfAt > 0 && next.now - state.selfAt < 1500) return out(true, corrected);
    state.preEcho = state.echo; state.absAt = next.now;
   }
   state.pend = !vpRead && dInner <= 0 && state.absAt > 0;
   state.steps = limits.maxSteps;
   state.echo = Math.max(0, baseCorrected - prev.height);
   return out(false);
  }
  return out(true, corrected);
 }
 if (corrected < prev.height - 2 && state.k > 0) return out(true, corrected);
 if (state.k === 0 && next.raw <= next.inner + 1 && next.flow < next.inner - 4 && next.flow < prev.flow - 4) {
  return { report: false, rebase: true, state: state };
 }
 return out(false);
}
function readDocHeight() {
 var root = document.documentElement, body = document.body;
 var flow = Math.max(root ? root.offsetHeight : 0, body ? body.offsetHeight : 0, body ? body.scrollHeight : 0);
 var raw = Math.max(root ? root.scrollHeight : 0, flow);
 return { raw: raw, flow: flow };
}
function pinDeclaration(style) {
if (!style || typeof style.length !== "number") return;
for (var i = 0; i < style.length; i++) {
var prop = style.item(i), value = style.getPropertyValue(prop);
if (!value || !VIEWPORT_UNIT_TEST.test(value)) continue;
var pinned = pinViewportUnits(value, doc.base.width, doc.base.height);
if (pinned === value) continue;
var priority = style.getPropertyPriority(prop);
try { style.setProperty(prop, pinned, priority); doc.pins.push({ style: style, prop: prop, original: value, value: style.getPropertyValue(prop), priority: priority }); } catch (e) {}
}
}
function pinRules(rules, depth) {
if (!rules || depth > 8) return;
for (var i = 0; i < rules.length; i++) {
var rule = rules[i], children = null;
if (rule.style) pinDeclaration(rule.style);
try { children = rule.cssRules; } catch (e) {}
if (children && children.length) pinRules(children, depth + 1);
}
}
function styleSheets() {
 var sheets = Array.prototype.slice.call(document.styleSheets || []);
 try { if (document.adoptedStyleSheets) sheets = sheets.concat(Array.prototype.slice.call(document.adoptedStyleSheets)); } catch (e) {}
 return sheets;
}
function sheetSignature() {
 var parts = [];
 styleSheets().forEach(function (sheet) { var count = -1; try { count = sheet.cssRules.length; } catch (e) {} parts.push(count); });
 return parts.join(",");
}
function pinViewportLengths(scanSheets) {
if (!doc.base || doc.base.mode !== "full") return;
if (scanSheets) { styleSheets().forEach(function (sheet) { var rules = null; try { rules = sheet.cssRules; } catch (e) {} pinRules(rules, 0); }); doc.pinSignature = sheetSignature(); }
try { Array.prototype.forEach.call(document.querySelectorAll('[style*="vh"],[style*="vmin"],[style*="vmax"]'), function (element) { pinDeclaration(element.style); }); } catch (e) {}
if (doc.observer) doc.observer.takeRecords();
}
function unpinViewportLengths() {
var pins = doc.pins;
doc.pins = []; doc.pinSignature = "";
for (var i = pins.length - 1; i >= 0; i--) {
var pin = pins[i];
try { if (pin.style.getPropertyValue(pin.prop) === pin.value) pin.style.setProperty(pin.prop, pin.original, pin.priority); } catch (e) {}
}
if (doc.observer) doc.observer.takeRecords();
}
function nowMs() { return window.performance && performance.now ? performance.now() : Date.now(); }
function postDocSize(height, reason, rebase) {
 var message = { type: "doc-size", width: window.innerWidth, height: height, reason: reason, seq: doc.base ? doc.base.seq : 0 };
 if (rebase) message.rebase = true;
 post(message);
}
function measureDoc(reason, reset) {
  if (!doc.base || doc.base.mode !== "full" || doc.waiting) return;
  var sheetsChanged = doc.pinSignature !== sheetSignature();
  if (sheetsChanged || Date.now() - doc.dirtyAt < DIRTY_WINDOW_MS) pinViewportLengths(sheetsChanged);
  var reading = readDocHeight(), inner = readInnerHeight(), now = Date.now();
  syncInner();
  if (reset || !doc.last) {
    curInner = prevInner = inner; resetEcho();
    var height = Math.max(1, Math.min(MAX_DOC_HEIGHT, Math.round(reading.raw)));
    doc.last = { height: height, raw: reading.raw, inner: inner, baseInner: inner, k: 0, steps: 0, flow: reading.flow, grewAt: 0, echo: 0 };
    postDocSize(height, reason, false); return;
  }
  var vpRead = vpEchoAt > doc.vpSeen && now - vpEchoAt < 1500, vpSame = !vpRead && vpSameAt > doc.vpSeen && now - vpSameAt < 1500;
  if (vpRead) doc.vpSeen = vpEchoAt;
  if (vpSame) vpSameAt = 0;
  var prevPend = doc.last.pend, decision = docSizeDecision(doc.last,
    { raw: reading.raw, inner: inner, flow: reading.flow, dirty: now - doc.dirtyAt < DIRTY_WINDOW_MS, vpRead: vpRead, vpSame: vpSame, now: now },
    { max: MAX_DOC_HEIGHT, maxSteps: MAX_GROWTH_STEPS, echoWindow: ECHO_WINDOW_MS });
  doc.last = decision.state;
  if (doc.last.absAt === now && now - slideAt < 500) doc.last.pend = true;
  if (doc.last.pend && !prevPend && !decision.report) setTimeout(function () { scheduleMeasure("settle"); }, ECHO_WINDOW_MS + 20);
  if (decision.rebase) { if (now - doc.rebaseAt > 1500) { doc.rebaseAt = now; postDocSize(doc.last.height, reason, true); } return; }
  if (decision.report) postDocSize(decision.state.height, reason, false);
}
function resetEcho() {
 innerGrewAt = vpAt = vpEchoAt = doc.vpSeen = vpSameAt = 0; vpMatchEl = vpEchoEl = vpTexts = vpSheetLen = null; vpNotHero = new WeakSet(); vpAnyTask = 0; vpNotAffine = new WeakSet(); vpAff = new WeakMap();
}
function scheduleMeasure(reason) {
 if (!doc.base || doc.base.mode !== "full") return;
 doc.reason = doc.reason || reason;
 if (doc.timer) return;
 doc.timer = setTimeout(function () { var why = doc.reason || "change"; doc.timer = 0; doc.reason = ""; measureDoc(why, false); }, MEASURE_DELAY_MS);
}
function markDirty(reason) { doc.dirtyAt = Date.now(); scheduleMeasure(reason); }
function configureDoc(data, reason) {
 var width = Math.round(Number(data.baseWidth)), height = Math.round(Number(data.baseHeight)), seq = Number(data.seq);
 clearTimeout(doc.waiting); doc.waiting = 0; doc.last = null;
 curInner = prevInner = readInnerHeight(); resetEcho();
 unpinViewportLengths();
 if (!(width > 0 && width <= 10000 && height > 0 && height <= MAX_DOC_HEIGHT) || !Number.isInteger(seq) || seq < 0) { doc.base = null; return; }
 doc.base = { width: width, height: height, mode: data.heightMode === "full" ? "full" : "fixed", seq: seq };
 if (doc.base.mode !== "full") return;
 var started = nowMs(), check = function () {
  doc.waiting = 0;
  if (!doc.base || doc.base.seq !== seq) return;
  var ready = Math.abs(window.innerWidth - width) <= 1 && Math.abs(readInnerHeight() - height) <= 1;
  if (!ready && nowMs() - started < BASE_WAIT_MS) { doc.waiting = setTimeout(check, 16); return; }
  pinViewportLengths(true);
  measureDoc(reason, true);
 };
 doc.waiting = setTimeout(check, 0);
}
function observeDocument() {
if (doc.observer || !document.documentElement) return;
if (window.ResizeObserver) {
try { var resize = new ResizeObserver(function () { scheduleMeasure("resize"); }); resize.observe(document.documentElement); if (document.body) resize.observe(document.body); } catch (e) {}
}
if (window.MutationObserver) {
try {
doc.observer = new MutationObserver(onMutations);
doc.observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true });
} catch (e) { doc.observer = null; }
}
window.addEventListener("load", function () { markDirty("load"); });
document.addEventListener("load", function () { markDirty("asset"); }, true);
document.addEventListener("error", function () { markDirty("asset"); }, true);
try {
if (document.fonts) {
if (document.fonts.ready) document.fonts.ready.then(function () { markDirty("fonts"); });
if (document.fonts.addEventListener) document.fonts.addEventListener("loadingdone", function () { markDirty("fonts"); });
}
} catch (e) {}
}
window.addEventListener("message", function (event) {
 if (event.source !== window.parent) return;
 if (allowedOrigins.indexOf(event.origin) < 0) return;
 if (!STATIC) { if (studioOrigin && event.origin !== studioOrigin) return; }
 var data = event.data;
 if (!data || typeof data !== "object" || data.channel !== CHANNEL_IN) return;
 if (!STATIC && !studioOrigin) studioOrigin = event.origin;
 switch (data.type) {
  case "hello":
   state.route = currentRoute();
   post({ type: "ready", route: state.route, title: String(document.title || "").slice(0, 200) });
   observeDocument();
   configureDoc(data, "hello");
   break;
  case "measureDoc":
   observeDocument();
   configureDoc(data, "measure");
   break;
  case "hitTest": {
   var element = null;
   try { element = elementAt(Number(data.x), Number(data.y)); } catch (e) {}
   post({ type: "hit", id: data.id, element: element });
   break;
  }
  case "motion": {
   var speed = Number(data.speed);
   state.speed = [1, 0.5, 0.25, 0.1].indexOf(speed) >= 0 ? speed : 1;
   state.paused = !!data.paused;
   applyMotion();
   syncMotionLoop();
   break;
  }
  case "mode":
   state.mode = data.mode === "annotate" ? "annotate" : "interact";
   state.pan = !!data.pan || bridgeSpace;
   break;
  case "reload":
   try { location.reload(); } catch (e) {}
   break;
  default:
   break;
 }
});
})();
