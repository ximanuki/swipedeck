#!/usr/bin/env python3
"""Headless Chrome coverage for interactive HTML, live proxy, static HTML, and responsive UI.

Runs src/cli.mjs under Node (default) and Bun. The Studio and the preview frame live on two
loopback origins, so every check that touches the prototype goes through Playwright's frame API
(never `contentDocument` from the Studio page), and the 2-origin boundary itself is probed from
inside the preview frame.

Environment:
  UI_FIXER_E2E_RUNTIME   node (default) or bun: runtime for the full suite
  UI_FIXER_CHROME        Chrome executable (defaults to the macOS Google Chrome path)
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    from playwright.sync_api import sync_playwright
except ModuleNotFoundError:
    # `python3` may be a newer interpreter without Playwright; re-run with one that has it.
    if os.environ.get("UI_FIXER_E2E_REEXEC") != "1":
        for candidate in (os.environ.get("UI_FIXER_E2E_PYTHON"), "python3.14", "python3.13", "python3.12", "python3.11", "/usr/bin/python3"):
            path = shutil.which(candidate) if candidate else None
            if not path or os.path.realpath(path) == os.path.realpath(sys.executable):
                continue
            if subprocess.run([path, "-c", "import playwright.sync_api"], capture_output=True).returncode == 0:
                print(f"playwright is not importable by {sys.executable}; re-running with {path}", flush=True)
                os.environ["UI_FIXER_E2E_REEXEC"] = "1"
                os.execv(path, [path, os.path.abspath(__file__), *sys.argv[1:]])
    raise


ROOT = Path(__file__).resolve().parents[1]
CLI = "src/cli.mjs"
RUNTIME = os.environ.get("UI_FIXER_E2E_RUNTIME", "node")
CHROME = os.environ.get(
    "UI_FIXER_CHROME",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
)


class FixtureHandler(BaseHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

    def _send(self, status, body=b"", content_type="text/html; charset=utf-8", headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        security = {
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; script-src 'self'",
        }
        if path == "/app.css":
            return self._send(200, b"body{font-family:sans-serif}button{padding:18px}", "text/css", security)
        if path == "/app.js":
            script = b"fetch('/api/ping',{method:'POST',headers:{'content-type':'text/plain'},body:'ping'}).then(r=>r.text()).then(t=>document.querySelector('#api-result').textContent=t)"
            return self._send(200, script, "text/javascript", security)
        if path == "/redirect":
            return self._send(302, headers={"Location": "https://example.com/escape"})
        if path == "/favicon.ico":
            return self._send(204)
        if path == "/tall":
            return self._send(200, tall_page_html("Live tall page").encode())
        title = "Live page two" if path == "/page2" else "Live root"
        body = (
            "<!doctype html><html><head><link rel='stylesheet' href='/app.css'>"
            "<script src='/app.js'></script></head><body>"
            f"<h1>{title}</h1><button id='save-target' data-testid='save-target'>Save live change</button>"
            "<div id='api-result'>waiting</div></body></html>"
        ).encode()
        return self._send(200, body, headers=security)

    def do_POST(self):
        size = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(size).decode()
        origin = self.headers.get("Origin", "")
        self._send(200, f"POST:{body};ORIGIN:{origin}".encode(), "text/plain")


def start_upstream():
    server = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def start_studio(args, runtime=None):
    output = tempfile.TemporaryDirectory(prefix="ui-fixer-e2e-")
    process = subprocess.Popen(
        [runtime or RUNTIME, CLI, *args, "--out", output.name, "--no-open"],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    line = process.stdout.readline().strip()
    match = re.search(r"(http://127\.0\.0\.1:\d+/)", line)
    if not match or output.name not in line:
        stderr = process.stderr.read()
        process.terminate()
        output.cleanup()
        raise AssertionError(f"UI Fixer did not start: {line} {stderr}")
    return process, match.group(1), output


def stop_studio(process, output):
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)
    output.cleanup()


def attach_error_checks(page):
    errors = []
    page.on("pageerror", lambda error: errors.append(f"page: {error}"))
    page.on("console", lambda message: errors.append(f"console: {message.text} ({message.location.get('url', '')})") if message.type == "error" else None)
    page.on("response", lambda response: print(f"HTTP {response.status} {response.url}") if response.status >= 400 else None)
    return errors


def live_frame(page):
    """The preview frame (a different origin from the Studio): driven through Playwright only."""
    frame = page.locator("#liveFrame").element_handle().content_frame()
    assert frame is not None, "preview frame is not attached"
    return frame


def wait_bridge(page):
    """Waits for the origin-pinned postMessage handshake between Studio and preview bridge."""
    page.locator("#liveFrame").wait_for(state="visible")
    page.wait_for_selector('#liveFrame[data-bridge="ready"]', state="attached")
    frame = live_frame(page)
    frame.wait_for_load_state("load")
    return frame


def frame_center(frame, selector):
    frame.wait_for_selector(selector, state="attached")
    return frame.evaluate(
        """selector => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return {x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top};
        }""",
        selector,
    )


def frame_to_page(page, point):
    return page.evaluate(
        """p => {
          const frame = document.querySelector('#liveFrame');
          const fr = frame.getBoundingClientRect();
          return {
            x: fr.left + p.x * fr.width / frame.clientWidth,
            y: fr.top + p.y * fr.height / frame.clientHeight
          };
        }""",
        point,
    )


def frame_click(page, selector):
    """Clicks inside the preview by mapping frame coordinates through the scaled world transform.

    Playwright's own frame_locator().click() ignores the zoom transform for the opaque-origin
    (sandbox="allow-scripts") srcdoc frame of the static build, so it would miss the target there.
    """
    coords = frame_to_page(page, frame_center(live_frame(page), selector))
    page.mouse.click(coords["x"], coords["y"])


def click_live_element(page, selector):
    start_live_annotation(page, selector)
    page.locator("#popSave").click()


def start_live_annotation(page, selector):
    """Clicks a preview element in Annotate mode and leaves the new annotation's popover open."""
    frame = wait_bridge(page)
    annotate = page.locator('[data-live-mode="annotate"]')
    annotate.wait_for(state="visible")
    if "active" not in (annotate.get_attribute("class") or ""):
        annotate.click()
        # The frame turns pointer-events: none here; an out-of-process (sandboxed srcdoc) frame only
        # leaves the browser-side hit-test data on the next compositor frame.
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    page.wait_for_function("() => document.querySelector('[data-live-mode=\"annotate\"]').classList.contains('active')")
    coords = frame_to_page(page, frame_center(frame, selector))
    page.mouse.move(coords["x"] - 1, coords["y"] - 1)
    page.mouse.move(coords["x"], coords["y"])
    page.wait_for_function("() => !document.querySelector('#hoverTag').hidden")
    page.mouse.click(coords["x"], coords["y"])
    page.locator("#popSave").wait_for(state="visible")


def export_markdown(page):
    page.locator("#exportBtn").click()
    page.locator("#modal").wait_for(state="visible")
    return page.locator("#modalText").input_value()


def click_image_element(page):
    point = page.evaluate("""async () => {
      const data = await fetch('/api/screens').then(response => response.json());
      const screen = data.screens.find(item => item.name === '01_dashboard.png');
      const f = screen.elements.elements[0].frame;
      const image = document.querySelector('#shot');
      const r = image.getBoundingClientRect();
      return {
        x: r.left + (f[0] + f[2] / 2) * r.width / image.naturalWidth,
        y: r.top + (f[1] + f[3] / 2) * r.height / image.naturalHeight
      };
    }""")
    page.mouse.click(point["x"], point["y"])
    page.locator("#popSave").wait_for(state="visible")
    page.locator("#popText").fill("Preserve screenshot export coverage")
    page.locator("#popSave").click()


def assert_live_annotation_alignment(page, selector):
    target = frame_center(live_frame(page), selector)
    measurement = page.evaluate("""target => {
      const frame = document.querySelector('#liveFrame');
      const frameRect = frame.getBoundingClientRect();
      const targetLeft = frameRect.left + target.left * frameRect.width / frame.clientWidth;
      const targetTop = frameRect.top + target.top * frameRect.height / frame.clientHeight;
      const groups = document.querySelectorAll('#overlay g.ann[data-ann]');
      const group = groups[groups.length - 1];
      const annRect = group.querySelector('rect').getBoundingClientRect();
      return {
        leftDiff: Math.abs(annRect.left - targetLeft),
        topDiff: Math.abs(annRect.top - targetTop)
      };
    }""", target)
    assert measurement["leftDiff"] <= 2, measurement
    assert measurement["topDiff"] <= 2, measurement


def world_position(page):
    return page.locator("#world").evaluate("""element => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
      return {x: matrix.m41, y: matrix.m42};
    }""")


def tall_page_html(title, sections=9):
    """A plain document well over 4,600px tall at 1440px, taller still when text wraps narrower."""
    words = (
        "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore "
        "et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut "
        "aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse."
    )
    blocks = "".join(
        f"<section class='band' id='band-{i}'><h2>Section {i}</h2><div class='block'></div><p>{words} {words}</p></section>"
        for i in range(1, sections + 1)
    )
    return (
        "<!doctype html><html><head><meta charset='utf-8'><title>" + title + "</title><style>"
        "body{margin:0;font:16px/1.6 sans-serif;color:#111}"
        ".band{padding:32px 56px;border-bottom:1px solid #ddd}.band h2{margin:0 0 12px}"
        ".block{height:380px;background:#e8eef8}"
        "footer{padding:40px 56px}"
        "</style></head><body><header class='band'><h1>" + title + "</h1></header>" + blocks +
        "<footer><button id='bottom-cta' data-testid='bottom-cta'>Bottom call to action</button>"
        "<p id='bottom-note'>The very last line of the page.</p></footer></body></html>"
    )


def frame_height(page):
    return page.evaluate("() => parseFloat(document.querySelector('#liveFrame').style.height)")


def wait_frame_settled(page, quiet=450, limit=10000):
    """Waits until the live frame height and the canvas transform stop changing (doc-size settled)."""
    return page.evaluate(
        """([quiet, limit]) => new Promise(resolve => {
          const read = () => document.querySelector('#liveFrame').style.height + '|' +
            getComputedStyle(document.querySelector('#world')).transform;
          const started = performance.now();
          let last = read();
          let since = started;
          const tick = () => {
            const now = read();
            if (now !== last) { last = now; since = performance.now(); }
            if (performance.now() - since >= quiet || performance.now() - started > limit) resolve(last);
            else setTimeout(tick, 30);
          };
          tick();
        })""",
        [quiet, limit],
    )


def set_height_mode(page, mode):
    page.locator(f'#liveHeightMode [data-height-mode="{mode}"]').click()
    page.wait_for_function("mode => document.querySelector('#liveHeightMode').getAttribute('data-mode') === mode", arg=mode)
    wait_frame_settled(page)


def run_wheel_pan_e2e(browser):
    proc, url, output = start_studio(["--html", "examples/demo/01_dashboard.html"])
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)
    try:
        page.goto(url, wait_until="load")
        wait_bridge(page)
        viewport = page.locator("#viewport").bounding_box()
        frame = page.locator("#liveFrame").bounding_box()
        margin_x = viewport["x"] + 5
        margin_y = viewport["y"] + viewport["height"] / 2
        assert not (
            frame["x"] <= margin_x <= frame["x"] + frame["width"]
            and frame["y"] <= margin_y <= frame["y"] + frame["height"]
        ), (viewport, frame, margin_x, margin_y)
        before = world_position(page)
        page.mouse.move(margin_x, margin_y)
        page.mouse.wheel(36, 54)
        page.wait_for_function(
            "(before) => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('#world')).transform); return Math.abs(m.m41 - before.x) > .5 && Math.abs(m.m42 - before.y) > .5; }",
            arg=before,
        )
        print("W1 PASS: Interact-mode horizontal and vertical wheel pan on viewport margin")

        page.locator("#viewportPreset").select_option("1440x900")
        page.wait_for_timeout(80)
        doc_metrics = live_frame(page).evaluate("""() => {
          const root = document.scrollingElement;
          return {x: root.scrollWidth - root.clientWidth, y: root.scrollHeight - root.clientHeight};
        }""")
        assert doc_metrics["x"] <= 1 and doc_metrics["y"] <= 1, doc_metrics
        frame = page.locator("#liveFrame").bounding_box()
        before = world_position(page)
        page.mouse.move(frame["x"] + frame["width"] / 2, frame["y"] + frame["height"] / 2)
        page.mouse.wheel(0, 70)
        page.wait_for_function(
            "(before) => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('#world')).transform); return Math.abs(m.m42 - before.y) > .5; }",
            arg=before,
        )
        print("W2 PASS: wheel over non-scrollable Desktop prototype pans the world")

        # Live HTML opens at Full-page height; internal scrolling is a Fixed-viewport behaviour.
        set_height_mode(page, "fixed")
        page.locator("#viewportPreset").select_option("390x844")
        wait_frame_settled(page)
        assert frame_height(page) == 844, frame_height(page)
        live_frame(page).wait_for_function("""() => {
          const root = document.scrollingElement;
          return root && root.scrollHeight > root.clientHeight + 1;
        }""")
        before = world_position(page)
        inner_before = live_frame(page).evaluate("() => document.scrollingElement.scrollTop")
        frame = page.locator("#liveFrame").bounding_box()
        page.mouse.move(frame["x"] + frame["width"] / 2, frame["y"] + frame["height"] / 2)
        page.mouse.wheel(0, 90)
        live_frame(page).wait_for_function(
            "(before) => document.scrollingElement.scrollTop > before",
            arg=inner_before,
        )
        unchanged = world_position(page)
        assert abs(unchanged["x"] - before["x"]) < 0.5 and abs(unchanged["y"] - before["y"]) < 0.5, (before, unchanged)

        # This demo overflows horizontally at phone width; constrain that axis to test canvas panning.
        live_frame(page).evaluate("""() => {
          document.documentElement.style.overflowX = 'hidden';
          document.body.style.overflowX = 'hidden';
        }""")
        before = world_position(page)
        page.mouse.wheel(70, 0)
        page.wait_for_function(
            "(before) => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('#world')).transform); return Math.abs(m.m41 - before.x) > .5; }",
            arg=before,
        )
        print("W3 PASS: Mobile vertical wheel scrolls the prototype while horizontal wheel pans the world")

        viewport = page.locator("#viewport").bounding_box()
        margin_x = viewport["x"] + 5
        margin_y = viewport["y"] + viewport["height"] / 2
        before = world_position(page)
        page.mouse.move(margin_x, margin_y)
        page.mouse.wheel(0, 48)
        page.wait_for_function(
            "(before) => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('#world')).transform); return Math.abs(m.m42 - before.y) > .5; }",
            arg=before,
        )
        assert not errors, errors
        print("W4 PASS: viewport margin continues to pan with a scrollable Mobile prototype; 0 browser errors")
    finally:
        page.close()
        stop_studio(proc, output)


def assert_motion_control_flow(page):
    wait_bridge(page)
    frame = page.frame_locator("#liveFrame")
    running_at = """rate => document.getAnimations().some(animation => animation.playState === 'running' && animation.playbackRate === rate)"""
    page.locator("#motionSpeed").select_option("0.25")
    live_frame(page).wait_for_function(running_at, arg=0.25)
    page.locator("#motionSpeed").select_option("0.1")
    live_frame(page).wait_for_function(running_at, arg=0.1)
    page.locator("#motionSpeed").select_option("0.25")
    live_frame(page).wait_for_function(running_at, arg=0.25)
    frame_click(page, "[data-testid='tab-deployments']")
    live_frame(page).wait_for_function("() => document.querySelector('[data-testid=tab-deployments]').getAttribute('aria-selected') === 'true'")
    page.wait_for_timeout(80)
    # Focus is inside the preview: the bridge relays F to the Studio over postMessage.
    page.keyboard.press("f")
    page.wait_for_function("""() => {
      const button = document.querySelector('#motionFreeze');
      return button.getAttribute('aria-pressed') === 'true' &&
        document.querySelector('.viewport').classList.contains('live-annotate');
    }""")
    live_frame(page).wait_for_function("""() => document.getAnimations().some(animation => animation.__uiFixerPaused && animation.playState === 'paused')""")
    assert page.locator("#motionFreeze").inner_text().startswith("Resume")
    page.locator("#motionFreeze").click()
    page.wait_for_function("""() => {
      const button = document.querySelector('#motionFreeze');
      return button.getAttribute('aria-pressed') === 'false' &&
        document.querySelector('.viewport').classList.contains('live-interact');
    }""")
    live_frame(page).wait_for_function(running_at, arg=0.25)
    live_frame_locator = page.frame_locator("#liveFrame")
    frame_click(page, '[data-testid="new-deployment"]')
    live_frame(page).wait_for_function("() => !document.getElementById('modal-backdrop').hidden")
    page.wait_for_timeout(80)
    page.keyboard.press("f")
    page.wait_for_function("""() => {
      const button = document.querySelector('#motionFreeze');
      return button.getAttribute('aria-pressed') === 'true' &&
        document.querySelector('.viewport').classList.contains('live-annotate');
    }""")
    live_frame(page).wait_for_function("""() => document.getAnimations().some(animation => animation.animationName === 'modalSpring' && animation.playState === 'paused')""")
    assert live_frame_locator.locator('[data-testid="project-name"]').input_value() == "frontend-web"
    page.locator("#motionFreeze").click()
    page.wait_for_function("""() => document.querySelector('#motionFreeze').getAttribute('aria-pressed') === 'false'""")
    # The modal scales in at 0.25x: click its close button only once it has settled.
    live_frame(page).wait_for_function("""() => !document.getAnimations().some(animation => animation.animationName === 'modalSpring' && animation.playState !== 'finished')""")
    frame_click(page, '[data-testid="close-modal"]')
    live_frame_locator.locator('[data-testid="modal-backdrop"]').wait_for(state="hidden")


def create_motion_annotation(page):
    page.locator("#motionFreeze").wait_for(state="visible")
    page.locator("#motionSpeed").select_option("0.25")
    frame_click(page, "[data-testid='tab-overview']")
    frame = live_frame(page)
    frame.evaluate("""() => {
      const target = document.querySelector('[data-testid="metric-active"]');
      target.style.animation = 'cardRise 1400ms cubic-bezier(0.22, 1, 0.36, 1) infinite';
    }""")
    frame.wait_for_function("""() => {
      const target = document.querySelector('[data-testid="metric-active"]');
      return target.getAnimations().some(animation => animation.playState === 'running' && animation.animationName === 'cardRise');
    }""")
    page.keyboard.press("f")
    page.wait_for_function("""() => document.querySelector('#motionFreeze').getAttribute('aria-pressed') === 'true'""")
    click_live_element(page, '[data-testid="metric-active"]')
    assert page.locator(".card-motion").count() == 1
    card_motion = page.locator(".card-motion").inner_text()
    assert "cardRise" in card_motion and "1400ms" in card_motion and "speed=0.25x" in card_motion and "frozen" in card_motion, card_motion
    assert "cubic-bezier(0.22, 1, 0.36, 1)" in card_motion, card_motion
    assert "linear" not in card_motion, card_motion


def run_motion_review_e2e(browser):
    # R2 and R3: motion controls and timing metadata on the live prototype.
    proc, url, output = start_studio(["--html", "examples/demo/02_motion_prototype.html"])
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)
    try:
        page.goto(url, wait_until="load")
        page.locator("#liveFrame").wait_for(state="visible")
        assert_motion_control_flow(page)
        print("R2 PASS: 0.25x playback, F freeze to annotate, Resume to interact")

        page.locator("#liveFrame").wait_for(state="visible")
        create_motion_annotation(page)
        english = export_markdown(page)
        assert "- Motion:" in english
        assert "Motion / Timing" in english
        assert "cubic-bezier(0.22, 1, 0.36, 1)" in english
        page.locator("#modalClose").click()
        page.locator('[data-lang="ja"]').click()
        japanese = export_markdown(page)
        assert "- モーション:" in japanese
        assert "動き・モーション" in japanese
        assert page.locator("#motionFreeze").inner_text().startswith("再開")
        feedback = json.loads((Path(output.name) / "feedback.json").read_text(encoding="utf-8"))
        assert feedback["annotations"][0]["motion"]
        assert len(feedback["annotations"][0]["motion"]) <= 500
        # English then Japanese export: two numbered rounds, root mirrors the latest.
        assert feedback["round"] == 2, feedback["round"]
        assert all((Path(output.name) / "rounds" / name / "feedback.json").is_file() for name in ("round-001", "round-002"))
        page.locator("#modalClose").click()
        page.locator("#motionFreeze").click()
        assert page.locator("#motionFreeze").inner_text().startswith("一時停止")
        assert page.locator("#motionFreeze").get_attribute("aria-pressed") == "false"
        assert not errors, errors
        print("R3 PASS: DOM selector, motion timing/easing, bilingual intent and export metadata")
    finally:
        page.close()
        stop_studio(proc, output)

    # R4: standalone file:// build retains the complete motion review workflow.
    static_dir = tempfile.TemporaryDirectory(prefix="ui-fixer-motion-static-")
    static_path = Path(static_dir.name) / "motion-prototype.html"
    subprocess.run(
        [RUNTIME, CLI, "--html", "examples/demo/02_motion_prototype.html", "--build-static", str(static_path)],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    static_html = static_path.read_text(encoding="utf-8")
    # Same headroom as the Bun static-build test: ~250 KiB at v0.2.1, ~257 KiB at v0.2.2.
    assert len(static_html.encode("utf-8")) < 300 * 1024
    assert str(ROOT) not in static_html
    assert '<iframe id="liveFrame" class="live-frame" sandbox="allow-scripts" hidden>' in static_html
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)
    try:
        page.goto(static_path.as_uri(), wait_until="load")
        wait_bridge(page)
        assert page.locator("#liveFrame").get_attribute("sandbox") == "allow-scripts"
        assert live_frame(page).evaluate("() => origin") == "null"
        assert_motion_control_flow(page)
        create_motion_annotation(page)
        markdown = export_markdown(page)
        assert "- Motion:" in markdown
        assert "- Selector:" in markdown
        assert not errors, errors
        print("R4 PASS: file:// static prototype, slow motion, freeze, DOM snap and export; 0 browser errors")
    finally:
        page.close()
        static_dir.cleanup()


def run_optical_polish_e2e(browser):
    proc, url, output = start_studio(["--html", "examples/demo/01_dashboard.html"])
    page = browser.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
    errors = attach_error_checks(page)
    try:
        page.goto(url, wait_until="load")
        frame = wait_bridge(page)

        page.keyboard.press("a")
        page.wait_for_function("""() => {
          const button = document.querySelector('[data-live-mode="annotate"]');
          return button && button.classList.contains('active');
        }""")
        coords = frame_to_page(page, frame_center(frame, ".primary-button"))
        page.mouse.move(coords["x"] - 1, coords["y"] - 1)
        page.mouse.move(coords["x"], coords["y"])
        page.wait_for_function("() => !document.querySelector('#hoverTag').hidden")
        page.mouse.click(coords["x"], coords["y"])
        page.locator("#popSave").wait_for(state="visible")
        page.locator(".popover .tag").first.wait_for(state="visible")

        screenshot_dir = os.environ.get("UI_FIXER_OPTICAL_SCREENSHOT_DIR")
        for language in ("en", "ja"):
            page.locator(f'[data-lang="{language}"]').click()
            page.wait_for_timeout(50)
            targets = page.evaluate("""() => [
              document.querySelector('#modeBadge'),
              ...document.querySelectorAll('.topbar .tool'),
              document.querySelector('#zoomFit'),
              ...document.querySelectorAll('.live-mode-button'),
              document.querySelector('#motionFreeze'),
              ...document.querySelectorAll('#liveHeightMode button'),
              document.querySelector('#liveReload'),
              ...document.querySelectorAll('.panel .seg button'),
              ...document.querySelectorAll('.lang-option'),
              document.querySelector('#screenCount'),
              document.querySelector('#exportBtn'),
              document.querySelector('.popover .tag')
            ].filter(element => element && element.getClientRects().length).map(element => {
              const label = element.matches('[data-i18n]') ? element : element.querySelector('[data-i18n]');
              const root = label || element;
              const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
              let textNode = null;
              while (walker.nextNode()) {
                if (walker.currentNode.nodeValue.trim()) {
                  textNode = walker.currentNode;
                  break;
                }
              }
              if (!textNode) return {selector: element.id || element.className, missingText: true};
              const range = document.createRange();
              range.setStart(textNode, 0);
              range.setEnd(textNode, textNode.nodeValue.length);
              const textRect = range.getBoundingClientRect();
              const boxRect = element.getBoundingClientRect();
              const svg = element.querySelector('svg');
              const kbd = element.querySelector('kbd');
              const center = rect => (rect.top + rect.bottom) / 2;
              return {
                selector: element.id || element.getAttribute('data-live-mode') || element.className,
                text: textNode.nodeValue,
                delta: center(textRect) - center(boxRect),
                svgDelta: svg ? center(svg.getBoundingClientRect()) - center(boxRect) : null,
                kbdDelta: kbd ? center(kbd.getBoundingClientRect()) - center(boxRect) : null
              };
            })""")
            assert targets, (language, "no optical targets found")
            optical_failures = []
            for target in targets:
                if target.get("missingText") or abs(target["delta"]) > 0.6:
                    optical_failures.append(target)
                if target["svgDelta"] is not None and abs(target["svgDelta"]) > 0.5:
                    optical_failures.append(target)
                if target["kbdDelta"] is not None and abs(target["kbdDelta"]) > 0.5:
                    optical_failures.append(target)
            assert not optical_failures, (language, optical_failures)

            spacing = page.evaluate("""() => {
              const rangeRect = element => {
                const label = element.querySelector('[data-i18n]');
                const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                  if (walker.currentNode.nodeValue.trim()) {
                    const range = document.createRange();
                    range.setStart(walker.currentNode, 0);
                    range.setEnd(walker.currentNode, walker.currentNode.nodeValue.length);
                    return range.getBoundingClientRect();
                  }
                }
                return null;
              };
              return [
                ...Array.from(document.querySelectorAll('.topbar .tool'), button => {
                  const svg = button.querySelector('svg');
                  const label = rangeRect(button);
                  const kbd = button.querySelector('kbd');
                  return {kind: 'tool', icon: svg.getBoundingClientRect(), label, kbd: kbd.getBoundingClientRect()};
                }),
                ...Array.from(document.querySelectorAll('.live-mode-button'), button => {
                  const label = rangeRect(button);
                  const kbd = button.querySelector('kbd');
                  return {kind: 'live-mode', label, kbd: kbd.getBoundingClientRect()};
                }),
                (() => {
                  const button = document.querySelector('#motionFreeze');
                  const label = rangeRect(button);
                  const kbd = button.querySelector('kbd');
                  return {kind: 'freeze', label, kbd: kbd.getBoundingClientRect()};
                })()
              ];
            }""")
            # 4 tools (Smart/Pin/Area/Pan since Square folded into Area) + Interact/Annotate + Freeze.
            expected_controls = page.evaluate("document.querySelectorAll('.topbar .tool, .live-mode-button').length + 1")
            assert expected_controls == 7 and len(spacing) == expected_controls, (language, expected_controls, len(spacing))
            for measurement in spacing:
                label = measurement["label"]
                kbd = measurement["kbd"]
                gap_to_kbd = kbd["x"] - (label["x"] + label["width"])
                if measurement["kind"] == "tool":
                    gap_to_text = label["x"] - (measurement["icon"]["x"] + measurement["icon"]["width"])
                    assert 5 <= gap_to_text <= 7, (language, measurement["kind"], gap_to_text)
                    assert 5 <= gap_to_kbd <= 7, (language, measurement["kind"], gap_to_kbd)
                elif measurement["kind"] == "live-mode":
                    assert 4 <= gap_to_kbd <= 6, (language, measurement["kind"], gap_to_kbd)
                else:
                    assert 5 <= gap_to_kbd <= 7, (language, measurement["kind"], gap_to_kbd)

            compound_buttons = page.evaluate("""() => [
              ...document.querySelectorAll('.topbar .tool'),
              ...document.querySelectorAll('.live-mode-button'),
              document.querySelector('#motionFreeze'),
              ...document.querySelectorAll('.drawer-toggle')
            ].map(button => ({
              text: button.textContent,
              innerText: button.innerText,
              label: button.querySelector('[data-i18n]').textContent,
              sizers: Array.from(button.querySelectorAll('.btn-sizer'), sizer => ({
                text: sizer.textContent,
                hidden: sizer.getAttribute('aria-hidden')
              }))
            }))""")
            for button in compound_buttons:
                assert button["text"].count(button["label"]) == 1, (language, button)
                assert button["innerText"].count(button["label"]) == 1, (language, button)
                assert len(button["sizers"]) == 2, (language, button)
                assert all(sizer == {"text": "", "hidden": "true"} for sizer in button["sizers"]), (language, button)

            freeze_before = page.locator("#motionFreeze").bounding_box()
            page.locator("#motionFreeze").click()
            page.wait_for_function("() => document.querySelector('#motionFreeze').getAttribute('aria-pressed') === 'true'")
            resume_alignment = page.evaluate("""() => {
              const button = document.querySelector('#motionFreeze');
              const label = button.querySelector('[data-i18n]');
              const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
              walker.nextNode();
              const range = document.createRange();
              range.setStart(walker.currentNode, 0);
              range.setEnd(walker.currentNode, walker.currentNode.nodeValue.length);
              const text = range.getBoundingClientRect();
              const box = button.getBoundingClientRect();
              const kbd = button.querySelector('kbd').getBoundingClientRect();
              return {
                text: walker.currentNode.nodeValue,
                delta: (text.top + text.bottom - box.top - box.bottom) / 2,
                gapToKbd: kbd.left - text.right,
                content: button.textContent,
                innerText: button.innerText
              };
            }""")
            assert abs(resume_alignment["delta"]) <= 0.6, (language, resume_alignment)
            assert 5 <= resume_alignment["gapToKbd"] <= 7, (language, resume_alignment)
            expected_resume = "Resume" if language == "en" else "再開"
            assert resume_alignment["text"].startswith(expected_resume), (language, resume_alignment)
            assert resume_alignment["content"].count(expected_resume) == 1, (language, resume_alignment)
            assert resume_alignment["innerText"].count(expected_resume) == 1, (language, resume_alignment)
            freeze_after = page.locator("#motionFreeze").bounding_box()
            assert abs(freeze_before["width"] - freeze_after["width"]) <= 1, (language, freeze_before, freeze_after)
            page.locator("#motionFreeze").click()
            page.wait_for_function("() => document.querySelector('#motionFreeze').getAttribute('aria-pressed') === 'false'")
            freeze_text = "Freeze" if language == "en" else "一時停止"
            freeze_purity = page.locator("#motionFreeze").evaluate(
                """button => ({
                  content: button.textContent,
                  innerText: button.innerText,
                  label: button.querySelector('[data-i18n]').textContent
                })"""
            )
            assert freeze_purity["label"].startswith(freeze_text), (language, freeze_purity)
            assert freeze_purity["content"].count(freeze_text) == 1, (language, freeze_purity)
            assert freeze_purity["innerText"].count(freeze_text) == 1, (language, freeze_purity)

            if screenshot_dir:
                clip_height = page.evaluate("""() => {
                  const top = document.querySelector('.topbar').getBoundingClientRect();
                  const live = document.querySelector('.live-bar').getBoundingClientRect();
                  return Math.ceil(Math.max(top.bottom, live.bottom));
                }""")
                page.screenshot(
                    path=os.path.join(screenshot_dir, f"ui-fixer-optical-worker-{language}.png"),
                    clip={"x": 0, "y": 0, "width": 1440, "height": clip_height},
                    animations="disabled",
                )

        page.set_viewport_size({"width": 1100, "height": 760})
        page.wait_for_timeout(60)
        icon_widths = page.locator(".topbar .tool svg").evaluate_all(
            "elements => elements.map(element => element.getBoundingClientRect().width)"
        )
        assert len(icon_widths) == 4 and all(width >= 14 for width in icon_widths), icon_widths  # Smart/Pin/Area/Pan
        assert not errors, errors
        print("O1 PASS: EN/JA optical centering, whole-button spacing, text purity, and 1100px icon visibility")
    finally:
        page.close()
        stop_studio(proc, output)


def card_numbers(page):
    return page.locator("#cards .card .badge").all_inner_texts()


def run_persistence_e2e(browser):
    """Numbers never shift, reload restores motion/selector/route/viewport, exports are numbered rounds."""
    proc, url, output = start_studio(["--html", "examples/demo/02_motion_prototype.html"])
    out_dir = Path(output.name)
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)
    try:
        page.goto(url, wait_until="load")
        wait_bridge(page)
        page.locator("#viewportPreset").select_option("820x1180")
        create_motion_annotation(page)
        page.locator("#motionFreeze").click()
        page.wait_for_function("() => document.querySelector('#motionFreeze').getAttribute('aria-pressed') === 'false'")
        click_live_element(page, '[data-testid="new-deployment"]')
        click_live_element(page, '[data-testid="tab-overview"]')
        assert card_numbers(page) == ["#1", "#2", "#3"], card_numbers(page)
        export_markdown(page)
        page.locator("#modalClose").click()
        assert (out_dir / "rounds" / "round-001" / "feedback.json").is_file()

        page.locator("#cards .card").nth(1).locator(".icon-btn.danger").click()
        assert card_numbers(page) == ["#1", "#3"], card_numbers(page)
        page.reload(wait_until="load")
        wait_bridge(page)
        assert card_numbers(page) == ["#1", "#3"], card_numbers(page)
        restored = page.locator("#cards .card").first.inner_text()
        assert "cardRise" in restored and "1400ms" in restored, restored
        click_live_element(page, '[data-testid="new-deployment"]')
        assert card_numbers(page) == ["#1", "#3", "#4"], card_numbers(page)
        markdown = export_markdown(page)
        assert "Round: 2" in markdown, markdown[:400]
        assert "- Selector:" in markdown and "- Motion:" in markdown and "- Viewport: 820x1180" in markdown, markdown
        assert "#2" not in [line.split(" ", 2)[1] for line in markdown.splitlines() if line.startswith("### ")]
        feedback = json.loads((out_dir / "feedback.json").read_text(encoding="utf-8"))
        assert feedback["round"] == 2 and feedback["nextN"] == 5, (feedback["round"], feedback["nextN"])
        assert [a["n"] for a in feedback["annotations"]] == [1, 3, 4]
        assert all(a.get("selector") for a in feedback["annotations"])
        assert feedback["annotations"][0]["motion"] and feedback["annotations"][0]["viewport"] == "820x1180"
        rounds = sorted(p.name for p in (out_dir / "rounds").iterdir())
        assert rounds == ["round-001", "round-002"], rounds
        first = json.loads((out_dir / "rounds" / "round-001" / "feedback.json").read_text(encoding="utf-8"))
        assert first["round"] == 1 and [a["n"] for a in first["annotations"]] == [1, 2, 3]
        page.locator("#modalClose").click()

        # A fresh browser (no localStorage draft) restores from the exported session.
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        fresh = context.new_page()
        fresh_errors = attach_error_checks(fresh)
        try:
            fresh.goto(url, wait_until="load")
            wait_bridge(fresh)
            fresh.wait_for_function("() => document.querySelectorAll('#cards .card').length === 3")
            assert card_numbers(fresh) == ["#1", "#3", "#4"], card_numbers(fresh)
            assert "cardRise" in fresh.locator("#cards .card").first.inner_text()
            click_live_element(fresh, '[data-testid="inspect-drawer"]')
            assert card_numbers(fresh)[-1] == "#5", card_numbers(fresh)
            assert not fresh_errors, fresh_errors
        finally:
            context.close()
        assert not errors, errors
        print("R7 PASS: immutable numbering across delete/reload, motion+selector+viewport restore, rounds/round-001..002; 0 browser errors")
    finally:
        page.close()
        stop_studio(proc, output)


def run_bun_smoke_e2e(browser):
    """The same CLI under Bun: 2-origin handshake, cross-origin snap and export."""
    if not shutil.which("bun"):
        print("SKIP Bun smoke: bun is not installed")
        return
    proc, url, output = start_studio(["--html", "examples/demo/01_dashboard.html"], runtime="bun")
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)
    try:
        page.goto(url, wait_until="load")
        frame = wait_bridge(page)
        assert frame.evaluate("() => origin") == page.evaluate("window.__UI_FIXER__.previewOrigin")
        click_live_element(page, ".primary-button")
        markdown = export_markdown(page)
        assert "- Selector:" in markdown and "Round: 1" in markdown
        assert not errors, errors
        print("R8 PASS: Bun runtime 2-origin snap and round export; 0 browser errors")
    finally:
        page.close()
        stop_studio(proc, output)


HERO_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Hero</title><style>"
    "body{margin:0;font:16px sans-serif}.hero{min-height:100vh;display:grid;place-items:center;background:#123;color:#fff}"
    ".section{height:700px;border-bottom:1px solid #ccc}"
    "</style></head><body><header class='hero'><h1>Hero</h1></header>"
    + "".join(f"<div class='section' id='s{i}'>Section {i}</div>" for i in range(1, 6))
    + "</body></html>"
)
JS_HERO_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>JS hero</title><style>"
    "body{margin:0;font:16px sans-serif}.hero{background:#321;color:#fff}.section{height:700px;border-bottom:1px solid #ccc}"
    "</style></head><body><header class='hero' id='hero'><h1>JS hero</h1></header>"
    + "".join(f"<div class='section'>Section {i}</div>" for i in range(1, 6))
    + "<script>function size(){document.getElementById('hero').style.height=innerHeight+'px'}size();"
    "addEventListener('resize',size)</script></body></html>"
)
HUGE_PAGE = "<!doctype html><html><head><meta charset='utf-8'><title>Huge</title></head><body style='margin:0'><div style='height:20000px;background:linear-gradient(#fff,#ccd)'></div></body></html>"


# B2 regressions: ordinary pages (no viewport units) that grow in many quick steps must be followed.
GALLERY_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Gallery</title><style>"
    "body{margin:0;font:16px sans-serif}header{height:600px;background:#234}"
    "#show-details{margin:0;width:200px;height:48px;font:16px sans-serif}"
    "#details{display:none;height:1500px;background:#eef}#details.open{display:block}"
    "img{display:block}footer{height:300px;background:#ddd}"
    "</style></head><body><header><button id='show-details' type='button'>Show details</button></header>"
    "<div id='details'></div><main id='gallery'>" + "<img alt=''>" * 8 + "</main><footer></footer><script>"
    "document.getElementById('show-details').addEventListener('click',()=>document.getElementById('details').classList.add('open'));"
    "const tile='data:image/svg+xml,'+encodeURIComponent(\"<svg xmlns='http://www.w3.org/2000/svg' width='1200' height='600'><rect width='1200' height='600' fill='#9ab'/></svg>\");"
    "addEventListener('load',()=>document.querySelectorAll('#gallery img').forEach((img,i)=>setTimeout(()=>{img.src=tile},350*(i+1))))"
    "</script></body></html>"
)
STREAM_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Stream</title><style>"
    "body{margin:0;font:16px sans-serif}header{height:1200px;background:#345}"
    ".block{height:600px;margin:0;padding:0;background:#cde}.late{height:1000px;background:#edc}footer{height:40px}"
    "</style></head><body><header></header><main id='list'></main><footer></footer><script>"
    "addEventListener('load',()=>{const list=document.getElementById('list');let n=0;const timer=setInterval(()=>{"
    "const block=document.createElement('div');block.className='block';block.textContent='Block '+(++n);list.appendChild(block);"
    "if(n===10){clearInterval(timer);setTimeout(()=>{const late=document.createElement('div');late.className='late';late.id='late-block';list.appendChild(late)},1500)}"
    "},380)})"
    "</script></body></html>"
)
TICKER_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Ticker</title><style>"
    "body{margin:0;font:16px sans-serif}.hero{background:#432;color:#fff}.hero h1{margin:0}.section{height:700px}"
    "</style></head><body><header class='hero' id='hero'><h1>Ticker hero <span id='clock'>0</span></h1></header>"
    + "".join(f"<div class='section'>Section {i}</div>" for i in range(1, 6))
    + "<script>function size(){document.getElementById('hero').style.height=Math.round(innerHeight*0.8)+'px'}size();"
    "addEventListener('resize',size);let ticks=0;setInterval(()=>{document.getElementById('clock').textContent=String(++ticks)},100)"
    "</script></body></html>"
)
# B3 / N8 regressions: a debounced innerHeight echo must stay bounded; a slow accordion must not be clipped.
DEBOUNCE_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Debounced hero</title><style>"
    "body{margin:0;font:16px sans-serif}.hero{background:#243;color:#fff}.hero h1{margin:0}.section{height:700px}"
    "</style></head><body><header class='hero' id='hero'><h1>Debounced hero</h1></header>"
    + "".join(f"<div class='section'>Section {i}</div>" for i in range(1, 6))
    + "<script>function size(){document.getElementById('hero').style.height=Math.round(innerHeight*0.8)+'px'}size();"
    "let pending=0;addEventListener('resize',()=>{clearTimeout(pending);pending=setTimeout(size,400)})"
    "</script></body></html>"
)
SLOW_ACCORDION_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Slow accordion</title><style>"
    "body{margin:0;font:16px sans-serif}header{height:600px;background:#234}main{height:2400px;background:#eee}footer{height:300px;background:#ddd}"
    "#show-details{margin:0;width:200px;height:48px;font:16px sans-serif}"
    "#details{height:0;overflow:hidden;background:#eef;transition:height 1s ease}#details.open{height:1500px}"
    "</style></head><body><header><button id='show-details' type='button'>Show details</button></header>"
    "<div id='details'></div><main></main><footer></footer><script>"
    "document.getElementById('show-details').addEventListener('click',()=>document.getElementById('details').classList.add('open'))"
    "</script></body></html>"
)


# B4: exactly five equal steps (600 header + 5 x 600 + 300 footer = 3,900px) must not lose the last one.
FIVE_GALLERY_PAGE = GALLERY_PAGE.replace("<img alt=''>" * 8, "<img alt=''>" * 5)
# B5: the same debounced hero at 1.0x. A --build-static srcdoc that runs the page script while hidden
# (innerHeight 0) starts with a 0px hero; the "-hero0" variants pin that start (no size() at boot).
DEBOUNCE_WHOLE_PAGE = DEBOUNCE_PAGE.replace("innerHeight*0.8", "innerHeight*1")
assert "size();let pending" in DEBOUNCE_PAGE
HERO0 = "document.getElementById('hero').style.height='0px';let pending"
# N8b / N11: five 1s accordions in one cycle; the page counts setTimeout(..., 320) (the bridge's settle reading).
MULTI_ACCORDION_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Accordions</title><style>"
    "body{margin:0;font:16px sans-serif}header{height:600px;background:#234}main{height:2400px;background:#eee}footer{height:300px;background:#ddd}"
    "header button{margin:0 8px 0 0;width:120px;height:48px;font:16px sans-serif}"
    ".details{height:0;overflow:hidden;background:#eef;transition:height 1s ease}.details.open{height:1500px}"
    "</style></head><body><header>"
    + "".join(f"<button id='open-{i}' type='button' data-target='d{i}'>Open {i}</button>" for i in range(1, 6))
    + "</header>" + "".join(f"<div class='details' id='d{i}'></div>" for i in range(1, 6)) + "<main></main><footer></footer><script>"
    "window.__settleTimers=0;const nativeTimeout=window.setTimeout;"
    "window.setTimeout=function(fn,delay){if(delay===320)window.__settleTimers++;return nativeTimeout.apply(this,arguments)};"
    "document.querySelectorAll('header button').forEach(b=>b.addEventListener('click',()=>document.getElementById(b.dataset.target).classList.add('open')))"
    "</script></body></html>"
)
# B6: pages that only *read* the viewport height must still be followed exactly: 8 (or 5) images 350ms
# apart, then a 1s ease accordion (+1,500px). Every reader counts its reads in window.__reads.
PASSIVE_GALLERY_PAGE = GALLERY_PAGE.replace(
    "#details{display:none;height:1500px;background:#eef}#details.open{display:block}",
    "#details{height:0;overflow:hidden;background:#eef;transition:height 1s ease}#details.open{height:1500px}",
).replace("<script>", "<script>window.__reads=0;", 1)
assert PASSIVE_GALLERY_PAGE.count("transition:height 1s ease") == 1
PASSIVE_READERS = {
    # resize telemetry / useWindowSize
    "resize": "addEventListener('resize',()=>{window.__vp=innerHeight;__reads++});",
    # jQuery $(window).height()
    "jquery": "addEventListener('resize',()=>{window.__vp=document.documentElement.clientHeight;__reads++});",
    # AOS-like: reads innerHeight, toggles data-* / class attributes in the same task, no height change
    "aos": "function aos(){const h=innerHeight;__reads++;document.querySelectorAll('header,img,footer').forEach(e=>{const r=e.getBoundingClientRect().top<h;"
    "e.setAttribute('data-aos',r?'in':'out');e.classList.toggle('aos-animate',r)})}['resize','scroll','load'].forEach(n=>addEventListener(n,aos));",
    # a 100ms poll and a requestAnimationFrame loop, both reading every viewport-height channel
    "poll": "setInterval(()=>{window.__vp=innerHeight+document.documentElement.clientHeight+visualViewport.height;__reads++},100);"
    "(function f(){window.__vp=innerHeight+document.documentElement.clientHeight;__reads++;requestAnimationFrame(f)})();",
    # a MutationObserver lazy-loader that reads documentElement.clientHeight on every src change
    "lazy": "new MutationObserver(()=>{const h=document.documentElement.clientHeight;__reads++;document.querySelectorAll('#gallery img').forEach(img=>{"
    "img.dataset.near=String(img.getBoundingClientRect().top<h*2)})}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['src']});",
}


def passive_page(reader, images=8):
    html = PASSIVE_GALLERY_PAGE.replace("<img alt=''>" * 8, "<img alt=''>" * images)
    return html.replace("<script>window.__reads=0;", "<script>window.__reads=0;" + PASSIVE_READERS[reader], 1)


# B3 / B6 case 2: a debounced hero that captures innerHeight in `resize` and applies it 400ms later.
DEBOUNCE_CAPTURED_PAGE = DEBOUNCE_PAGE.replace(
    "pending=setTimeout(size,400)",
    "const h=innerHeight;pending=setTimeout(()=>{document.getElementById('hero').style.height=Math.round(h*0.8)+'px'},400)",
)
DEBOUNCE_CAPTURED_MIN_PAGE = DEBOUNCE_PAGE.replace(
    "pending=setTimeout(size,400)",
    "const h=innerHeight;pending=setTimeout(()=>{document.getElementById('hero').style.minHeight=h+'px'},400)",
)
assert DEBOUNCE_CAPTURED_PAGE != DEBOUNCE_PAGE and DEBOUNCE_CAPTURED_MIN_PAGE != DEBOUNCE_PAGE

# B7: a viewport read followed by an append in the same callback is page growth, not a frame echo.
# Chat / feed: "near the bottom?" before each append (1,200 + 10 x 600 + late 1,000 + 40 = 8,240px).
CHAT_PAGE = STREAM_PAGE.replace(
    "const block=document.createElement('div');",
    "const atBottom=innerHeight+scrollY>=document.body.scrollHeight-50;window.__reads=(window.__reads||0)+1;const block=document.createElement('div');",
).replace("list.appendChild(block);", "list.appendChild(block);if(atBottom)scrollTo(0,document.body.scrollHeight);")
assert CHAT_PAGE.count("atBottom") == 2
# A MutationObserver loader: on each src change it reads innerHeight, then inserts a 100px caption after the image
# (5,700 + 8 x 100 = 6,500px; +1,500px accordion = 8,000px). "{size}" sizes the caption by class or inline style.
CAPTION_PAGE = GALLERY_PAGE.replace("img{display:block}", "img{display:block}.caption{background:#fed}.caption.sized{height:100px}").replace(
    "addEventListener('load',",
    "window.__reads=0;new MutationObserver(rs=>{const h=innerHeight;__reads++;rs.forEach(r=>{const img=r.target;if(img.dataset.cap)return;"
    "img.dataset.cap=String(h);const c=document.createElement('div');c.className='caption';{size}c.textContent='Caption';img.after(c)})})"
    ".observe(document.getElementById('gallery'),{subtree:true,attributes:true,attributeFilter:['src']});addEventListener('load',",
    1,
)
assert CAPTION_PAGE.count("{size}") == 1
# "Load more": click -> 150ms (a fetch) -> read innerHeight -> append a 600px item; 5 clicks = 3,900px.
LOAD_MORE_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Load more</title><style>"
    "body{margin:0;font:16px sans-serif}header{height:600px;background:#234}#more{margin:0;width:200px;height:48px;font:16px sans-serif}"
    ".item{height:600px;background:#cde}footer{height:300px;background:#ddd}"
    "</style></head><body><header><button id='more' type='button'>Load more</button></header><main id='list'></main><footer></footer><script>"
    "window.__reads=0;document.getElementById('more').addEventListener('click',()=>setTimeout(()=>{const h=innerHeight;__reads++;"
    "const item=document.createElement('div');item.className='item';item.dataset.vh=String(h);document.getElementById('list').appendChild(item)},150))"
    "</script></body></html>"
)
# B8: a passive viewport reader plus a jQuery slideDown-style accordion (inline style.height per animation frame,
# swing easing, 0 -> 1,500px) on the five-image gallery: 3,900 -> 5,400px. "{dur}" ms, "{start}" trigger.
JS_SLIDE_PAGE = FIVE_GALLERY_PAGE.replace(
    "#details{display:none;height:1500px;background:#eef}#details.open{display:block}",
    "#details{height:0;overflow:hidden;background:#eef}",
).replace(
    "document.getElementById('show-details').addEventListener('click',()=>document.getElementById('details').classList.add('open'));",
    "window.__reads=0;{reader}function slide(){const d=document.getElementById('details'),t0=performance.now();(function f(t){"
    "const p=Math.min(1,Math.max(0,(t-t0)/{dur}));d.style.height=Math.round(1500*(0.5-Math.cos(p*Math.PI)/2))+'px';if(p<1)requestAnimationFrame(f)})(t0)}"
    "document.getElementById('show-details').addEventListener('click',slide);{start}",
)
assert JS_SLIDE_PAGE.count("{dur}") == 1 and "#details{height:0;overflow:hidden" in JS_SLIDE_PAGE
SLIDE_READERS = {
    "resize": PASSIVE_READERS["resize"],
    "clientHeight": PASSIVE_READERS["jquery"],
    "rAF": "(function f(){window.__vp=innerHeight+document.documentElement.clientHeight;__reads++;requestAnimationFrame(f)})();",
}
# B8: an opacity animation (inline style, every frame) on a fixed-height (inline 600px) header, a passive resize
# reader, five images and an Interact-mode accordion: 3,900 -> 5,400px.
OPACITY_CARD_PAGE = FIVE_GALLERY_PAGE.replace("<header>", "<header style='height:600px'>", 1).replace(
    "document.getElementById('show-details')",
    "window.__reads=0;" + PASSIVE_READERS["resize"]
    + "(function o(t){document.querySelector('header').style.opacity=String(0.6+0.4*Math.abs(Math.sin((t||0)/300)));requestAnimationFrame(o)})();"
    "document.getElementById('show-details')",
    1,
)
# N15: heroes that capture innerHeight in `resize` (or re-read it in the debounce timer) and apply it later must keep
# the 3-step bound (0.8x: 4,220 -> 6,876 -> 9,001 -> 10,701px): through a rAF, a --vh custom property, a <style>
# rule or an insertRule'd class, and while the user keeps clicking in the page.
N15_RAF_PAGE = DEBOUNCE_PAGE.replace(
    "pending=setTimeout(size,400)",
    "pending=setTimeout(()=>{const h=innerHeight;requestAnimationFrame(()=>{document.getElementById('hero').style.height=Math.round(h*0.8)+'px'})},400)",
)
N15_VH_PAGE = DEBOUNCE_PAGE.replace(".hero{background:#243;", ".hero{height:calc(var(--vh,9px)*80);background:#243;").replace(
    "function size(){document.getElementById('hero').style.height=Math.round(innerHeight*0.8)+'px'}size();",
    "function vh(h){document.documentElement.style.setProperty('--vh',h/100+'px')}vh(innerHeight);",
).replace("pending=setTimeout(size,400)", "const h=innerHeight;pending=setTimeout(()=>vh(h),400)")
N15_STYLE_PAGE = DEBOUNCE_PAGE.replace("</style>", "</style><style id='dyn'></style>", 1).replace(
    "function size(){document.getElementById('hero').style.height=Math.round(innerHeight*0.8)+'px'}size();",
    "function tall(h){document.getElementById('dyn').textContent='.hero.tall{height:'+Math.round(h*0.8)+'px}';"
    "document.getElementById('hero').classList.add('tall')}tall(innerHeight);",
).replace("pending=setTimeout(size,400)", "const h=innerHeight;pending=setTimeout(()=>tall(h),400)")
N15_RULE_PAGE = DEBOUNCE_PAGE.replace("</style>", "</style><style id='dyn'></style>", 1).replace(
    "function size(){document.getElementById('hero').style.height=Math.round(innerHeight*0.8)+'px'}size();",
    "let n=0;function tall(h){const s=document.getElementById('dyn').sheet;s.insertRule('.hero.t'+(++n)+'{height:'+Math.round(h*0.8)+'px}',s.cssRules.length);"
    "document.getElementById('hero').className='hero t'+n}tall(innerHeight);",
).replace("pending=setTimeout(size,400)", "const h=innerHeight;pending=setTimeout(()=>tall(h),400)")
N15_CLICK_PAGE = DEBOUNCE_CAPTURED_PAGE.replace("let pending=0;", "window.__clicks=0;addEventListener('click',()=>__clicks++);let pending=0;", 1)
for _page in (N15_RAF_PAGE, N15_VH_PAGE, N15_STYLE_PAGE, N15_RULE_PAGE, N15_CLICK_PAGE):
    assert _page != DEBOUNCE_PAGE and _page != DEBOUNCE_CAPTURED_PAGE

# B9: data-driven inline height growth on a page with a viewport reader. Every step equals the frame's previous growth,
# but the written height is not a fixed share of the viewport, so none of it is a frame echo.
# Masonry / Isotope container: absolutely placed images, #grid.style.height = y + "px" on each load (600 + 8 x 600 + 300).
MASONRY_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Masonry</title><style>"
    "body{margin:0;font:16px sans-serif}header{height:600px;background:#234}#grid{position:relative;height:0}"
    "#grid img{position:absolute;left:0;display:block}footer{height:300px;background:#ddd}"
    "</style></head><body><header></header><main id='grid'>" + "<img alt=''>" * 8 + "</main><footer></footer><script>"
    "window.__reads=0;{reader}let y=0;const grid=document.getElementById('grid');"
    "const tile='data:image/svg+xml,'+encodeURIComponent(\"<svg xmlns='http://www.w3.org/2000/svg' width='1200' height='600'><rect width='1200' height='600' fill='#9ab'/></svg>\");"
    "grid.querySelectorAll('img').forEach(img=>img.addEventListener('load',()=>{img.style.top=y+'px';y+=600;grid.style.height=y+'px'}));"
    "addEventListener('load',()=>grid.querySelectorAll('img').forEach((img,i)=>setTimeout(()=>{img.src=tile},350*(i+1))))"
    "</script></body></html>"
)
# Window-scroller spacer: style.height = n * {step} every {every}ms ({steps} steps) between a {head}px header and a {foot}px footer.
# "{read}" reads the viewport inside the same timer callback (case 1).
SPACER_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>Spacer</title><style>"
    "body{margin:0;font:16px sans-serif}header{height:{head}px;background:#345}#spacer{background:#cde}footer{height:{foot}px;background:#ddd}"
    "</style></head><body><header></header><div id='spacer'></div><footer></footer><script>"
    "window.__reads=0;{reader}addEventListener('load',()=>setTimeout(()=>{let n=0;const timer=setInterval(()=>{{read}"
    "document.getElementById('spacer').style.height=(++n)*{step}+'px';if(n==={steps})clearInterval(timer)},{every})},{delay}))"
    "</script></body></html>"
)
SPACER_READERS = {
    "resize": (PASSIVE_READERS["resize"], ""),
    "callback": ("", "window.__vp=innerHeight;__reads++;"),
    "rAF": (SLIDE_READERS["rAF"], ""),
}
# CSS-in-JS state changes from a timer: a new rule + class with a fixed, non-viewport height (600 + 6 x 600 + 300).
CSSJS_PAGE = (
    "<!doctype html><html><head><meta charset='utf-8'><title>CSS-in-JS</title><style>"
    "body{margin:0;font:16px sans-serif}header{height:600px;background:#234}.box{background:#cde}footer{height:300px;background:#ddd}"
    "</style><style id='dyn'></style></head><body><header></header><div class='box' id='box'></div><footer></footer><script>"
    "window.__reads=0;" + PASSIVE_READERS["resize"]
    + "addEventListener('load',()=>{let n=0;const s=document.getElementById('dyn').sheet,timer=setInterval(()=>{++n;"
    "s.insertRule('.box.s'+n+'{display:block;height:'+600*n+'px}',s.cssRules.length);document.getElementById('box').className='box s'+n;"
    "if(n===6)clearInterval(timer)},380)})"
    "</script></body></html>"
)


# B15: CSSJS_PAGE next to one unrelated static <style> of {rules} rules (a utility-CSS build, an inlined icon-font sheet).
# Only a sheet that itself grew since the viewport read is read again, and a 4,097-rule sheet is read whole (nothing is
# skipped), so neither counts as a capped sheet: the 600px CSS-in-JS steps stay page growth.
def big_sheet_cssjs_page(rules):
    sheet = "".join(f".z{i}{{color:#{i % 1000:03d}}}" for i in range(rules))
    html = CSSJS_PAGE.replace("<style id='dyn'>", f"<style>{sheet}</style><style id='dyn'>", 1)
    assert html.count("{color:#") == rules
    return html


# B17: CSSJS_PAGE whose CSS-in-JS sheet itself starts with {rules} rules (a styled-components / emotion sheet of a large app):
# each 600px step appends one fixed-height rule at the end. A pure append (the texts at min(n, 4,096) - 1 and n - 1 unchanged)
# is read as rules 0..4,095 plus the new tail, so the sheet is not capped and the steps stay page growth.
def big_dyn_cssjs_page(rules):
    sheet = "".join(f".z{i}{{color:#{i % 1000:03d}}}" for i in range(rules))
    html = CSSJS_PAGE.replace("<style id='dyn'></style>", f"<style id='dyn'>{sheet}</style>", 1)
    assert html.count("{color:#") == rules and "s.insertRule('.box.s'+n" in html
    return html


def spacer_page(reader, head=1200, foot=40, step=600, steps=10, every=380, delay=0):
    attach, read = SPACER_READERS[reader]
    values = {"reader": attach, "read": read, "head": head, "foot": foot, "step": step, "steps": steps, "every": every, "delay": delay}
    html = SPACER_PAGE
    for key, value in values.items():
        html = html.replace("{" + key + "}", str(value))
    assert "{" + "reader}" not in html and "{" + "every}" not in html
    return html

# B9 / B10(a): a 5-image masonry (600 + 5 x 600 + 300 = 3,900px) and a timer-only masonry without <img> (8 x 600px every
# 350ms, 5,700px). While the frame follows it, #grid is V - 300 (the shape of a hero with a 300px header): img.onload writes
# never count (an asset task), and a timer write absorbed as an echo is given back when #grid keeps growing on its own.
MASONRY5_PAGE = MASONRY_PAGE.replace("<img alt=''>" * 8, "<img alt=''>" * 5)
MASONRY_TIMER_PAGE = MASONRY_PAGE.replace("<img alt=''>" * 8, "").replace(
    "grid.querySelectorAll('img').forEach(img=>img.addEventListener('load',()=>{img.style.top=y+'px';y+=600;grid.style.height=y+'px'}));"
    "addEventListener('load',()=>grid.querySelectorAll('img').forEach((img,i)=>setTimeout(()=>{img.src=tile},350*(i+1))))",
    "addEventListener('load',()=>{const timer=setInterval(()=>{y+=600;grid.style.height=y+'px';if(y===4800)clearInterval(timer)},350)})",
)
assert MASONRY5_PAGE != MASONRY_PAGE and "setInterval" in MASONRY_TIMER_PAGE and "<img" not in MASONRY_TIMER_PAGE
# B12: the same timer masonry with 5 steps (600 + 5 x 600 + 300 = 3,900px). Its last step is the 4th write after 3 echo-like
# V - 300 steps, so nothing later gives an absorbed step back: #grid must leave the hero set at step 1 (no frame expansion yet).
MASONRY_TIMER5_PAGE = MASONRY_TIMER_PAGE.replace("if(y===4800)", "if(y===3000)")
assert MASONRY_TIMER5_PAGE != MASONRY_TIMER_PAGE


# B19: the 5-step timer masonry with unequal steps ({steps}, 350ms apart, `resize` reader). #grid writes with no viewport read
# in its task, so it loses the affine hero shape for good at step 1 and every step is followed, whatever its size.
def growing_masonry_page(steps):
    timer = "const timer=setInterval(()=>{y+=600;grid.style.height=y+'px';if(y===3000)clearInterval(timer)},350)"
    grown = (f"const s=[{','.join(map(str, steps))}];let k=0;"
             "const timer=setInterval(()=>{y+=s[k++];grid.style.height=y+'px';if(k===s.length)clearInterval(timer)},350)")
    html = MASONRY_TIMER5_PAGE.replace("{reader}", PASSIVE_READERS["resize"])
    assert html.count(timer) == 1
    return html.replace(timer, grown)


# B18: an empty JS banner (#hero, no intrinsic height) sized innerHeight - {offset} ({at}ms after load, then debounced 400ms on
# `resize`) above a section of height {rest} (100vh is pinned to the 900px preset) that already fills the preset. The hero
# reads innerHeight in the task that writes it, so it keeps the affine hero shape: 3 steps.
def late_hero_page(rest, offset, at):
    return ("<!doctype html><html><head><meta charset='utf-8'><title>Late hero</title><style>"
            f"body{{margin:0;font:16px sans-serif}}#hero{{background:#243}}.rest{{height:{rest};background:#cde}}"
            "</style></head><body><div id='hero'></div><div class='rest'></div><script>"
            f"function size(){{document.getElementById('hero').style.height=(innerHeight-{offset})+'px'}}let pending=0;"
            "addEventListener('load',()=>setTimeout(()=>{size();document.body.classList.add('ready');"
            f"addEventListener('resize',()=>{{clearTimeout(pending);pending=setTimeout(size,400)}})}},{at}))"
            "</script></body></html>")


def offset_hero_page(offset, prop="height", cached=False, delay=400):
    """B10(a): the debounced hero sized innerHeight - offset (a header / nav offset), re-read in the timer or cached in `resize`."""
    html = DEBOUNCE_PAGE.replace("style.height=Math.round(innerHeight*0.8)+'px'", f"style.{prop}=(innerHeight-{offset})+'px'")
    if cached:
        apply = f"const h=innerHeight;pending=setTimeout(()=>{{document.getElementById('hero').style.{prop}=(h-{offset})+'px'}},{delay})"
    else:
        apply = f"pending=setTimeout(size,{delay})"
    html = html.replace("pending=setTimeout(size,400)", apply)
    assert f"innerHeight-{offset}" in html and apply in html
    return html


# B10(b): the hero rule goes in mid-sheet (insertRule(rule, 1) into a sheet of 2, then 3, ... rules), as styled-components does.
# With rules=400 / index=300 the sheet starts with 400 rules and each hero rule lands at index 300 (past the old 256-rule cap).
def mid_sheet_hero_page(ratio, rules=2, index=1):
    sheet = "".join(f".x{i}{{color:#{i % 1000:03d}}}" for i in range(1, rules + 1))
    html = N15_RULE_PAGE.replace("<style id='dyn'></style>", f"<style id='dyn'>{sheet}</style>").replace(
        "px}',s.cssRules.length);", f"px}}',{index});")
    html = html.replace("Math.round(h*0.8)", f"Math.round(h*{ratio})")
    assert f"',{index});" in html and f"h*{ratio}" in html and html.count("{color:#") == rules
    return html


# N32: mid_sheet_hero_page(ratio, 5000, 4500) whose last rule is a copy of the one before it: a hero rule inserted at index
# 4,500 shifts that copy onto the old last index, which looks like a pure append unless identical tails count as ambiguous.
def dup_tail_hero_page(ratio):
    html = mid_sheet_hero_page(ratio, 5000, 4500)
    last, prev = ".x5000{color:#000}", ".x4999{color:#999}"
    assert html.count(last) == 1 and html.count(prev) == 1
    return html.replace(last, prev)


# B11: the settled 0.8x debounced hero (4,220 -> 6,876 -> 9,001 -> 10,701px, its 4th write absorbed), then {blocks} unrelated
# 600px blocks from {delay}ms after that 4th write (the 4th write on an expanded frame), {every}ms apart.
def settled_hero_page(blocks, delay, every=380):
    html = DEBOUNCE_PAGE.replace(".section{height:700px}", ".section{height:700px}.blk{height:600px;background:#cde}").replace(
        "let pending=0;",
        "let pending=0,w=0;function more(){let k=0;setTimeout(function add(){const b=document.createElement('div');b.className='blk';"
        f"document.body.appendChild(b);if(++k<{blocks})setTimeout(add,{every})}},{delay})}}",
    ).replace("pending=setTimeout(size,400)", "pending=setTimeout(()=>{size();if(innerHeight>1000&&++w===4)more()},400)")
    assert "function more()" in html and "++w===4" in html
    return html


# B14: an SPA-style page: a short shell, then the 5 x 700px content and a JS hero ({size}) rendered together 1.5s after load
# (a data fetch, a lazy route), re-sized on `resize` (debounced 400ms, or sync). The hero's first write lands before any
# frame expansion, but together with 3,500px of content, so it is not data-driven growth and stays a hero: 3 steps.
# B16: with {sections} = 1, the hero renders with a single 700px section (hero + 1 section = 1,200px).
def spa_hero_page(size, sync=False, sections=5):
    listener = "addEventListener('resize',size)" if sync else "addEventListener('resize',()=>{clearTimeout(pending);pending=setTimeout(size,400)})"
    html = DEBOUNCE_PAGE.replace(".section{height:700px}", ".section{height:700px;display:none}.ready .section{display:block}").replace(
        "Math.round(innerHeight*0.8)+'px'", size).replace(
        "size();let pending=0;addEventListener('resize',()=>{clearTimeout(pending);pending=setTimeout(size,400)})",
        f"let pending=0;addEventListener('load',()=>setTimeout(()=>{{document.body.classList.add('ready');size();{listener}}},1500))",
    ).replace("".join(f"<div class='section'>Section {i}</div>" for i in range(sections + 1, 6)), "")
    assert "classList.add('ready');size();" in html and size in html and "size();let" not in html and html.count("class='section'") == sections
    return html


# B16: a hero-first SPA: the JS hero ({size}, debounced 400ms on `resize`) renders into the short shell {hero_at}ms after load,
# before its content; the 5 x 700px sections follow {content_at}ms later. The hero's first write does not grow the page past
# the 900px preset, so it is not data-driven growth and stays a hero: 3 steps.
def herofirst_page(size, hero_at=300, content_at=1500):
    html = DEBOUNCE_PAGE.replace(".section{height:700px}", ".section{height:700px;display:none}.ready .section{display:block}").replace(
        "Math.round(innerHeight*0.8)+'px'", size).replace(
        "size();let pending=0;addEventListener('resize',()=>{clearTimeout(pending);pending=setTimeout(size,400)})",
        "let pending=0;addEventListener('load',()=>setTimeout(()=>{size();addEventListener('resize',()=>{clearTimeout(pending);"
        f"pending=setTimeout(size,400)}});setTimeout(()=>document.body.classList.add('ready'),{content_at})}},{hero_at}))",
    )
    assert f"setTimeout(()=>document.body.classList.add('ready'),{content_at})}},{hero_at}))" in html and size in html and "size();let" not in html
    return html


# B11: a synchronous `resize` hero (0.8x) next to a stream of 12 x 600px blocks every 380ms from load.
SYNC_HERO_STREAM_PAGE = DEBOUNCE_PAGE.replace(".section{height:700px}", ".section{height:700px}.blk{height:600px;background:#cde}").replace(
    "let pending=0;addEventListener('resize',()=>{clearTimeout(pending);pending=setTimeout(size,400)})",
    "addEventListener('resize',size);addEventListener('load',()=>{let n=0;const timer=setInterval(()=>{const b=document.createElement('div');"
    "b.className='blk';document.body.appendChild(b);if(++n===12)clearInterval(timer)},380)})",
)
# B11: the debounced 0.8x hero above the 8-image gallery (600 + 8 x 600 + 300px below it, images 350ms apart).
HERO_GALLERY_PAGE = GALLERY_PAGE.replace("<header>", "<div id='hero' style='background:#243'></div><header>", 1).replace(
    "</script>",
    ";function size(){document.getElementById('hero').style.height=Math.round(innerHeight*0.8)+'px'}size();"
    "let pending=0;addEventListener('resize',()=>{clearTimeout(pending);pending=setTimeout(size,400)})</script>",
    1,
)
assert "addEventListener('resize',size)" in SYNC_HERO_STREAM_PAGE and "id='hero'" in HERO_GALLERY_PAGE


def zoom_percent(page):
    return int(page.locator("#zoomLabel").inner_text().rstrip("%"))


def pan_until_visible(page, selector):
    """Wheel-pans the canvas from the viewport margin until the preview element sits mid-viewport."""
    for _ in range(4):
        target = frame_to_page(page, frame_center(live_frame(page), selector))
        viewport = page.locator("#viewport").bounding_box()
        dy = target["y"] - (viewport["y"] + viewport["height"] / 2)
        if abs(dy) < 40:
            return
        before = world_position(page)
        page.mouse.move(viewport["x"] + 6, viewport["y"] + viewport["height"] / 2)
        page.mouse.wheel(0, dy)
        page.wait_for_function(
            "(before) => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('#world')).transform); return Math.abs(m.m42 - before.y) > .5; }",
            arg=before,
        )
    raise AssertionError(f"could not pan {selector} into view")


def frame_rect(page, selector):
    return live_frame(page).evaluate(
        """selector => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return [Math.round(r.left), Math.round(r.top), Math.round(r.right - r.left), Math.round(r.bottom - r.top)];
        }""",
        selector,
    )


def markdown_bounds(markdown):
    return [[int(v) for v in match] for match in re.findall(r"- Bounds: \[(\d+), (\d+), (\d+), (\d+)\] px", markdown)]


def card_percents(page):
    """The percentages each Notes card shows ([x%, y%] for pins, [x%, y%, w%, h%] otherwise)."""
    texts = page.locator(".panel #cards .card .card-coords").all_inner_texts()
    return [[float(v) for v in re.findall(r"(-?\d+(?:\.\d+)?)%", text)] for text in texts]


def assert_card_percents(page, bounds, label):
    """Notes cards show y% against the current measured frame height: 0% <= y% <= 100%, never stale.
    (x% / w% are not bounded here: annotations made at 1440px keep their rect at narrower presets.)"""
    height = frame_height(page)
    rows = card_percents(page)
    assert len(rows) == len(bounds), (label, rows, bounds)
    assert all(len(row) >= 2 and 0 <= row[1] <= 100 for row in rows), (label, height, rows)
    expected = [round(b[1] / height * 100, 2) for b in bounds]
    assert all(abs(row[1] - y) <= 0.011 for row, y in zip(rows, expected)), (label, height, rows, expected)
    return [row[1] for row in rows]


def sample_heights(page, count=10, every=200):
    heights = []
    for _ in range(count):
        heights.append(frame_height(page))
        page.wait_for_timeout(every)
    return heights


def assert_bottom_annotations(page, check_area=True):
    """Smart (V), Element / Pin (P) and Area (R) at y > 3,200px of a Full-page document."""
    pan_until_visible(page, "#bottom-cta")
    click_live_element(page, "#bottom-cta")
    assert_live_annotation_alignment(page, "#bottom-cta")
    expected = [frame_rect(page, "#bottom-cta")]
    page.locator('.topbar .tool[data-tool="pin"]').click()
    click_live_element(page, "#bottom-note")
    assert_live_annotation_alignment(page, "#bottom-note")
    expected.append(frame_rect(page, "#bottom-note"))
    if check_area:
        page.locator('.topbar .tool[data-tool="rect"]').click()
        block = frame_rect(page, "#band-9 .block")
        start = {"x": block[0] + 40, "y": block[1] + 30}
        end = {"x": block[0] + 340, "y": block[1] + 190}
        a = frame_to_page(page, start)
        b = frame_to_page(page, end)
        page.mouse.move(a["x"], a["y"])
        page.mouse.down()
        page.mouse.move(b["x"], b["y"], steps=6)
        page.mouse.up()
        page.locator("#popSave").wait_for(state="visible")
        page.locator("#popSave").click()
        expected.append([start["x"], start["y"], end["x"] - start["x"], end["y"] - start["y"]])
    page.locator('.topbar .tool[data-tool="smart"]').click()
    markdown = export_markdown(page)
    bounds = markdown_bounds(markdown)
    assert len(bounds) == len(expected), (bounds, expected)
    for got, want in zip(bounds, expected):
        assert want[1] > 3200, want
        assert all(abs(g - w) <= 2 for g, w in zip(got, want)), (got, want)
    assert "- Selector: `[data-testid=\"bottom-cta\"]`" in markdown, markdown
    assert "- Selector: `#bottom-note`" in markdown, markdown
    assert "- Viewport: 1440x900" in markdown, markdown
    page.locator("#modalClose").click()
    return markdown


def run_full_page_e2e(browser):
    fixtures = tempfile.TemporaryDirectory(prefix="ui-fixer-fullpage-")
    base = Path(fixtures.name)
    (base / "tall.html").write_text(tall_page_html("Tall prototype"), encoding="utf-8")
    (base / "hero.html").write_text(HERO_PAGE, encoding="utf-8")
    (base / "js-hero.html").write_text(JS_HERO_PAGE, encoding="utf-8")
    (base / "huge.html").write_text(HUGE_PAGE, encoding="utf-8")
    try:
        # F1 + F2: a tall --html prototype opens at its full height with a readable Fit Width.
        proc, url, output = start_studio(["--html", str(base / "tall.html")])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            wait_bridge(page)
            wait_frame_settled(page)
            full_1440 = frame_height(page)
            metrics = live_frame(page).evaluate("() => ({scroll: document.documentElement.scrollHeight, inner: innerHeight, width: innerWidth})")
            assert full_1440 >= 4600, full_1440
            assert abs(metrics["scroll"] - full_1440) <= 2 and abs(metrics["inner"] - full_1440) <= 1 and metrics["width"] == 1440, (metrics, full_1440)
            assert page.locator("#liveHeightMode").get_attribute("data-mode") == "full"
            assert page.locator("#viewportPreset").input_value() == "1440x900"
            assert zoom_percent(page) >= 45, zoom_percent(page)
            viewport = page.locator("#viewport").bounding_box()
            frame = page.locator("#liveFrame").bounding_box()
            assert viewport["y"] < frame["y"] <= viewport["y"] + 60, (viewport, frame)
            assert frame["x"] >= viewport["x"] and frame["x"] + frame["width"] <= viewport["x"] + viewport["width"] + 1, (viewport, frame)
            assert frame["height"] > viewport["height"], (viewport, frame)
            markdown = assert_bottom_annotations(page)
            feedback = json.loads((Path(output.name) / "feedback.json").read_text(encoding="utf-8"))
            assert [a["viewport"] for a in feedback["annotations"]] == ["1440x900"] * 3, feedback["annotations"]
            # The server-mode export reports the measured Full-page size, not the 1440x900 preset.
            assert f"1440 × {full_1440} px)" in markdown and "1440 × 900 px)" not in markdown, markdown[:600]
            assert feedback["screens"][0]["height"] >= 4600 and feedback["screens"][0]["height"] == full_1440, feedback["screens"]
            assert feedback["screens"][0]["width"] == 1440, feedback["screens"]
            round_feedback = json.loads((Path(output.name) / "rounds" / "round-001" / "feedback.json").read_text(encoding="utf-8"))
            assert round_feedback["screens"][0]["height"] == full_1440, round_feedback["screens"]
            percents = [[float(v) for v in match] for match in re.findall(r"\] px / \[([\d.]+)%, ([\d.]+)%, ([\d.]+)%, ([\d.]+)%\]", markdown)]
            assert len(percents) == 3, markdown
            assert all(55 < row[1] < 100 and all(0 <= v <= 100 for v in row) for row in percents), percents
            # Manual pan / zoom is never overridden by later doc-size updates.
            moved = world_position(page)
            live_frame(page).evaluate("() => { const p = document.createElement('p'); p.textContent = 'late content'; p.style.height = '300px'; document.body.appendChild(p); }")
            page.wait_for_function("(h) => parseFloat(document.querySelector('#liveFrame').style.height) >= h + 300", arg=full_1440)
            wait_frame_settled(page)
            assert world_position(page) == moved, (world_position(page), moved)
            live_frame(page).evaluate("() => document.body.lastElementChild.remove()")
            page.wait_for_function("(h) => Math.abs(parseFloat(document.querySelector('#liveFrame').style.height) - h) <= 2", arg=full_1440)
            wait_frame_settled(page)
            bounds = markdown_bounds(markdown)
            card_y = assert_card_percents(page, bounds, "after annotating")
            assert all(abs(c - row[1]) <= 0.011 for c, row in zip(card_y, percents)), (card_y, percents)
            # Reloading restores the saved tall-page annotations before the frame is re-measured from
            # 900px: the cards must follow the measured height, not stay divided by the preset (474.89%).
            page.reload(wait_until="load")
            wait_bridge(page)
            page.wait_for_function("() => document.querySelectorAll('.panel #cards .card').length === 3")
            wait_frame_settled(page)
            assert abs(frame_height(page) - full_1440) <= 2, (frame_height(page), full_1440)
            reload_y = assert_card_percents(page, bounds, "after reload")
            assert all(abs(a - b) <= 0.011 for a, b in zip(reload_y, card_y)), (reload_y, card_y)
            assert not errors, errors
            print(f"F1 PASS: {full_1440}px Full-page HTML, top-aligned Fit Width {zoom_percent(page)}%, Smart/Pin/Area at y > 3200 exported exactly (Markdown 1440 × {full_1440} px, bottom y% {max(row[1] for row in percents)}% < 100%, feedback.json height {feedback['screens'][0]['height']}), manual view kept on growth/shrink, Notes cards y% {reload_y} within 0-100% after reload; 0 browser errors")

            heights = {"1440x900": full_1440}
            for preset in ("820x1180", "390x844"):
                page.locator("#viewportPreset").select_option(preset)
                wait_frame_settled(page)
                heights[preset] = frame_height(page)
                inner = live_frame(page).evaluate("() => ({scroll: document.documentElement.scrollHeight, width: innerWidth})")
                assert abs(inner["scroll"] - heights[preset]) <= 2 and inner["width"] == int(preset.split("x")[0]), (preset, inner, heights)
                assert page.locator("#viewportPreset").input_value() == preset
                assert_card_percents(page, bounds, f"Full {preset}")
            assert heights["1440x900"] < heights["820x1180"] < heights["390x844"], heights
            set_height_mode(page, "fixed")
            assert frame_height(page) == 844, frame_height(page)
            assert page.locator("#viewportPreset").input_value() == "390x844"
            scroll = live_frame(page).evaluate("() => [document.scrollingElement.scrollHeight, document.scrollingElement.clientHeight]")
            assert scroll[0] > scroll[1] + 1000, scroll
            set_height_mode(page, "full")
            assert abs(frame_height(page) - heights["390x844"]) <= 2, (frame_height(page), heights)
            for preset, expected_height in (("820x1180", 1180), ("1440x900", 900)):
                page.locator("#viewportPreset").select_option(preset)
                set_height_mode(page, "fixed")
                assert frame_height(page) == expected_height, (preset, frame_height(page))
                set_height_mode(page, "full")
                assert abs(frame_height(page) - heights[preset]) <= 2, (preset, frame_height(page), heights)
                assert_card_percents(page, bounds, f"Fixed -> Full {preset}")
            # 1440x900 -> 820x1180 -> 1440x900: every preset switch re-measures from the preset height,
            # and the Notes cards must end on the measured height each time.
            cycle = {}
            for preset in ("820x1180", "1440x900"):
                page.locator("#viewportPreset").select_option(preset)
                wait_frame_settled(page)
                assert abs(frame_height(page) - heights[preset]) <= 2, (preset, frame_height(page), heights)
                cycle[preset] = assert_card_percents(page, bounds, f"preset switch {preset}")
            assert all(abs(a - b) <= 0.011 for a, b in zip(cycle["1440x900"], card_y)), (cycle, card_y)
            assert not errors, errors
            print(f"F2 PASS: preset reflow {heights}, Full <-> Fixed returns exactly 844/1180/900 and back, Notes cards y% {cycle} within 0-100% after 1440x900 -> 820x1180 -> 1440x900; 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        # --url mode measures the same way through the PreviewPort proxy.
        upstream = start_upstream()
        proc, url, output = start_studio(["--url", f"http://127.0.0.1:{upstream.server_port}"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            wait_bridge(page)
            page.locator("#routeInput").fill("/tall")
            page.locator("#routeInput").press("Enter")
            page.frame_locator("#liveFrame").locator("#bottom-cta").wait_for()
            wait_bridge(page)
            wait_frame_settled(page)
            url_height = frame_height(page)
            assert url_height >= 4600, url_height
            url_markdown = assert_bottom_annotations(page, check_area=False)
            assert f"1440 × {url_height} px)" in url_markdown and "1440 × 900 px)" not in url_markdown, url_markdown[:600]
            assert not errors, errors
            print(f"F2 PASS: --url proxy route /tall measured at {url_height}px with bottom snaps and route export (Markdown 1440 × {url_height} px); 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)
            upstream.shutdown()
            upstream.server_close()

        # F3: 100vh / min-height: 100vh / innerHeight-sized pages settle at their real height.
        cases = [
            ("hero.html", 4400, "css"),
            ("js-hero.html", 4400, "js"),
            (str(ROOT / "examples/demo/02_motion_prototype.html"), 900, "motion"),
            ("huge.html", 16384, "cap"),
        ]
        results = {}
        for name, expected, kind in cases:
            path = name if name.startswith("/") else str(base / name)
            proc, url, output = start_studio(["--html", path])
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            errors = attach_error_checks(page)
            try:
                page.goto(url, wait_until="load")
                wait_bridge(page)
                wait_frame_settled(page)
                samples = sample_heights(page)
                assert len(set(samples)) == 1, (name, samples)
                height = samples[-1]
                if kind == "cap":
                    assert height == 16384, (name, height)
                else:
                    assert abs(height - expected) <= expected * 0.01, (name, height, expected)
                if kind == "css":
                    hero = live_frame(page).evaluate("() => [document.querySelector('.hero').getBoundingClientRect().height, document.styleSheets[0].cssRules[1].style.minHeight]")
                    assert hero == [900, "900px"], hero
                    set_height_mode(page, "fixed")
                    restored = live_frame(page).evaluate("() => [document.querySelector('.hero').getBoundingClientRect().height, document.styleSheets[0].cssRules[1].style.minHeight]")
                    assert frame_height(page) == 900 and restored == [900, "100vh"], (frame_height(page), restored)
                    set_height_mode(page, "full")
                    assert sample_heights(page, 5) == [height] * 5
                assert not errors, errors
                results[kind] = height
            finally:
                page.close()
                stop_studio(proc, output)
        print(f"F3 PASS: 100vh hero {results['css']}px, innerHeight hero {results['js']}px, 02_motion_prototype {results['motion']}px stay put for 2s; 20000px page capped at {results['cap']}px; vh pinned in Full and restored in Fixed")

        # F4: the same Full-page flow inside the opaque --build-static srcdoc on file://.
        static_dir = tempfile.TemporaryDirectory(prefix="ui-fixer-fullpage-static-")
        static_path = Path(static_dir.name) / "tall-static.html"
        subprocess.run([RUNTIME, CLI, "--html", str(base / "tall.html"), "--build-static", str(static_path)], cwd=ROOT, check=True, capture_output=True, text=True)
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(static_path.as_uri(), wait_until="load")
            wait_bridge(page)
            wait_frame_settled(page)
            assert page.locator("#liveFrame").get_attribute("sandbox") == "allow-scripts"
            assert live_frame(page).evaluate("() => origin") == "null"
            static_height = frame_height(page)
            assert static_height >= 4600, static_height
            markdown = assert_bottom_annotations(page)
            assert f"(1440 × {static_height} px)" in markdown, markdown[:600]
            assert not errors, errors
            print(f"F4 PASS: file:// static srcdoc (sandbox=allow-scripts, origin null) Full-page {static_height}px, bottom Smart/Pin/Area export; 0 browser errors")
        finally:
            page.close()
            static_dir.cleanup()

        # F5 (B2): ordinary pages growing in many quick steps are followed to their full height, and
        # growth after the budget for frame echoes is spent (Interact-mode click, late block) is too.
        (base / "gallery.html").write_text(GALLERY_PAGE, encoding="utf-8")
        (base / "stream.html").write_text(STREAM_PAGE, encoding="utf-8")
        (base / "ticker.html").write_text(TICKER_PAGE, encoding="utf-8")
        proc, url, output = start_studio(["--html", str(base / "gallery.html")])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            frame = wait_bridge(page)
            frame.wait_for_function("() => [...document.querySelectorAll('#gallery img')].every(img => img.complete && img.naturalHeight === 600)", timeout=10000)
            wait_frame_settled(page, quiet=800)
            scroll = frame.evaluate("() => document.documentElement.scrollHeight")
            loaded = frame_height(page)
            assert scroll == 5700 and abs(loaded - scroll) <= 2, (loaded, scroll)
            page.locator('[data-live-mode="interact"]').click()
            page.wait_for_function("() => document.querySelector('[data-live-mode=\"interact\"]').classList.contains('active')")
            frame_click(page, "#show-details")
            frame.wait_for_function("() => document.querySelector('#details').classList.contains('open')")
            page.wait_for_function("() => parseFloat(document.querySelector('#liveFrame').style.height) >= 7198", timeout=5000)
            wait_frame_settled(page, quiet=800)
            scroll = frame.evaluate("() => document.documentElement.scrollHeight")
            opened = frame_height(page)
            assert scroll == 7200 and abs(opened - scroll) <= 2, (opened, scroll)
            assert not errors, errors
            print(f"F5 PASS: 8-image gallery loading 350ms apart followed to {loaded}px (scrollHeight 5700), Interact-mode 'Show details' accordion followed to {opened}px (scrollHeight 7200); 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        proc, url, output = start_studio(["--html", str(base / "stream.html")])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            frame = wait_bridge(page)
            frame.wait_for_selector("#late-block", state="attached", timeout=15000)
            wait_frame_settled(page, quiet=800)
            scroll = frame.evaluate("() => document.documentElement.scrollHeight")
            streamed = frame_height(page)
            blocks = frame.evaluate("() => document.querySelectorAll('#list .block').length")
            assert blocks == 10 and scroll == 8240 and abs(streamed - scroll) <= 2, (blocks, streamed, scroll)
            assert not errors, errors
            print(f"F5 PASS: streamed list (1200px header + 10 x 600px blocks every 380ms + late 1000px block) followed to {streamed}px (scrollHeight 8240); 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        proc, url, output = start_studio(["--html", str(base / "ticker.html")])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            frame = wait_bridge(page)
            wait_frame_settled(page, quiet=1000)
            ticks_before = frame.evaluate("() => Number(document.querySelector('#clock').textContent)")
            samples = sample_heights(page, count=14, every=200)
            ticks = frame.evaluate("() => Number(document.querySelector('#clock').textContent)") - ticks_before
            assert len(set(samples)) == 1, samples
            settled = samples[-1]
            assert 4220 <= settled < 16384, settled
            assert ticks >= 25, ticks
            assert not errors, errors
            print(f"F5 PASS: innerHeight * 0.8 hero + 3500px sections + 100ms ticker settled at {settled}px < 16384px and held for 2.8s ({ticks} ticks); 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        # F6 (B3): a debounced (400ms) innerHeight * 0.8 resize handler stays within 3 growth steps.
        (base / "debounced.html").write_text(DEBOUNCE_PAGE, encoding="utf-8")
        (base / "slow-accordion.html").write_text(SLOW_ACCORDION_PAGE, encoding="utf-8")
        proc, url, output = start_studio(["--html", str(base / "debounced.html")])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            page.evaluate("() => { window.__maxFrame = 0; setInterval(() => { window.__maxFrame = Math.max(window.__maxFrame, parseFloat(document.querySelector('#liveFrame').style.height) || 0) }, 20) }")
            wait_bridge(page)
            wait_frame_settled(page, quiet=2000, limit=20000)
            samples = sample_heights(page, count=16, every=200)
            assert len(set(samples)) == 1, samples
            settled = samples[-1]
            peak = page.evaluate("() => window.__maxFrame")
            assert 4220 <= settled <= 10701 and peak <= 10701, (settled, peak)
            assert not errors, errors
            print(f"F6 PASS: debounced (400ms) innerHeight * 0.8 hero + 3500px sections settled at {settled}px <= 10701px (3 steps, peak {peak}px < 16384px) and held for 3.2s; 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        # F6 (N8): an Interact-mode accordion with a 1s height transition is followed without clipping.
        proc, url, output = start_studio(["--html", str(base / "slow-accordion.html")])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            frame = wait_bridge(page)
            wait_frame_settled(page, quiet=800)
            closed = frame_height(page)
            assert closed == 3300, closed
            page.locator('[data-live-mode="interact"]').click()
            page.wait_for_function("() => document.querySelector('[data-live-mode=\"interact\"]').classList.contains('active')")
            frame_click(page, "#show-details")
            frame.wait_for_function("() => document.querySelector('#details').getBoundingClientRect().height === 1500", timeout=5000)
            wait_frame_settled(page, quiet=1200)
            scroll = frame.evaluate("() => document.documentElement.scrollHeight")
            opened = frame_height(page)
            assert scroll == 4800 and abs(opened - scroll) <= 2, (opened, scroll)
            assert not errors, errors
            print(f"F6 PASS: Interact-mode accordion with a 1s ease height transition (+1500px) followed from {closed}px to {opened}px (scrollHeight {scroll}, 0px clipped); 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        # F6 (B4): a page that grows by exactly five equal 600px steps is followed to 3,900px, and a
        # later Interact-mode accordion (+1,500px) to 5,400px.
        (base / "five-gallery.html").write_text(FIVE_GALLERY_PAGE, encoding="utf-8")
        proc, url, output = start_studio(["--html", str(base / "five-gallery.html")])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            frame = wait_bridge(page)
            frame.wait_for_function("() => [...document.querySelectorAll('#gallery img')].every(img => img.complete && img.naturalHeight === 600)", timeout=10000)
            wait_frame_settled(page, quiet=1500)
            samples = sample_heights(page, count=8, every=200)
            scroll = frame.evaluate("() => document.documentElement.scrollHeight")
            loaded = samples[-1]
            assert len(set(samples)) == 1 and scroll == 3900 and loaded == 3900, (samples, scroll)
            page.locator('[data-live-mode="interact"]').click()
            page.wait_for_function("() => document.querySelector('[data-live-mode=\"interact\"]').classList.contains('active')")
            frame_click(page, "#show-details")
            frame.wait_for_function("() => document.querySelector('#details').classList.contains('open')")
            page.wait_for_function("() => parseFloat(document.querySelector('#liveFrame').style.height) >= 5398", timeout=5000)
            wait_frame_settled(page, quiet=1200)
            scroll = frame.evaluate("() => document.documentElement.scrollHeight")
            opened = frame_height(page)
            assert scroll == 5400 and opened == 5400, (opened, scroll)
            assert not errors, errors
            print(f"F6 PASS: 5 x 600px images 350ms apart settled at {loaded}px (scrollHeight 3900, 0px clipped), Interact-mode accordion +1500px followed to {opened}px (scrollHeight 5400); 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        # F6 (B5): in a --build-static srcdoc the debounced innerHeight hero keeps the 3-step bound at 0.8x
        # and 1.0x, both from a 0px hero (hidden srcdoc, innerHeight 0) and from the page's own start.
        static_dir = tempfile.TemporaryDirectory(prefix="ui-fixer-debounce-static-")
        try:
            bounded = {}
            cases = [
                ("0.8-hero0", 0.8, DEBOUNCE_PAGE.replace("size();let pending", HERO0), 10332),
                ("1.0-hero0", 1.0, DEBOUNCE_WHOLE_PAGE.replace("size();let pending", HERO0), 14000),
                ("0.8", 0.8, DEBOUNCE_PAGE, None),
                ("1.0", 1.0, DEBOUNCE_WHOLE_PAGE, None),
            ]
            for name, ratio, page_html, limit in cases:
                source = base / f"debounced-{name}.html"
                source.write_text(page_html, encoding="utf-8")
                static_path = Path(static_dir.name) / f"debounced-{name}-static.html"
                subprocess.run([RUNTIME, CLI, "--html", str(source), "--build-static", str(static_path)], cwd=ROOT, check=True, capture_output=True, text=True)
                page = browser.new_page(viewport={"width": 1440, "height": 900})
                errors = attach_error_checks(page)
                try:
                    page.goto(static_path.as_uri(), wait_until="load")
                    page.evaluate("() => { window.__frames = []; setInterval(() => { const h = parseFloat(document.querySelector('#liveFrame').style.height) || 0; if (window.__frames[window.__frames.length - 1] !== h) window.__frames.push(h) }, 20) }")
                    wait_bridge(page)
                    assert page.locator("#liveFrame").get_attribute("sandbox") == "allow-scripts"
                    wait_frame_settled(page, quiet=2000, limit=20000)
                    samples = sample_heights(page, count=16, every=200)
                    frames = [h for h in page.evaluate("() => window.__frames") if h > 900]
                    settled = samples[-1]
                    # 3 steps from the first measured height h0: h -> 3500 + round(ratio * h).
                    start = frames[0]
                    bound = start
                    for _ in range(3):
                        bound = 3500 + round(ratio * bound)
                    assert start in (3500, 3500 + round(ratio * 900)), (name, frames)
                    assert len(set(samples)) == 1 and len(frames) <= 4, (name, samples, frames)
                    assert settled == bound and max(frames) <= bound < 16384, (name, settled, bound, frames)
                    if limit is not None:
                        assert start == 3500 and bound == limit, (name, start, bound)
                    assert not errors, errors
                    bounded[name] = (start, settled)
                finally:
                    page.close()
            print(
                f"F6 PASS: --build-static file:// srcdoc debounced (400ms) innerHeight hero from a 0px hero stopped after 3 steps at "
                f"{bounded['0.8-hero0'][1]}px (0.8x, <= 10332) and {bounded['1.0-hero0'][1]}px (1.0x, <= 14000); page's own start "
                f"{bounded['0.8'][0]} -> {bounded['0.8'][1]}px (0.8x) and {bounded['1.0'][0]} -> {bounded['1.0'][1]}px (1.0x), 3 steps, < 16384px; 0 browser errors"
            )
        finally:
            static_dir.cleanup()

        # F6 (N8b + N11): five 1s accordions opened 3s apart in one cycle are all followed, and the
        # bridge stops scheduling settle readings once the page is idle.
        (base / "multi-accordion.html").write_text(MULTI_ACCORDION_PAGE, encoding="utf-8")
        proc, url, output = start_studio(["--html", str(base / "multi-accordion.html")])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            frame = wait_bridge(page)
            wait_frame_settled(page, quiet=800)
            closed = frame_height(page)
            assert closed == 3300, closed
            page.locator('[data-live-mode="interact"]').click()
            page.wait_for_function("() => document.querySelector('[data-live-mode=\"interact\"]').classList.contains('active')")
            for i in range(1, 6):
                frame_click(page, f"#open-{i}")
                frame.wait_for_function(f"() => document.querySelector('#d{i}').getBoundingClientRect().height === 1500", timeout=5000)
                page.wait_for_timeout(2000)
            wait_frame_settled(page, quiet=1500)
            scroll = frame.evaluate("() => document.documentElement.scrollHeight")
            opened = frame_height(page)
            assert scroll == 10800 and abs(opened - scroll) <= 2, (opened, scroll)
            timers_before = frame.evaluate("() => window.__settleTimers")
            page.wait_for_timeout(2000)
            timers_after = frame.evaluate("() => window.__settleTimers")
            assert timers_after == timers_before, (timers_before, timers_after)
            assert sample_heights(page, 5) == [opened] * 5
            assert not errors, errors
            print(f"F6 PASS: 5 consecutive 1s ease accordions (+1500px each) in one cycle followed from {closed}px to {opened}px (scrollHeight {scroll}, 0px clipped); idle settle timers flat at {timers_after} over 2s; 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        # F6 (B6 + N14): passive viewport readers (resize telemetry, $(window).height(), AOS-like toggles,
        # 100ms + rAF polls, a MutationObserver lazy-loader) leave ordinary growth and a 1s accordion
        # exact, in server mode and in --build-static; the spy keeps <html> free of own enumerable props.
        static_dir = tempfile.TemporaryDirectory(prefix="ui-fixer-passive-static-")
        try:
            passed = []
            runs = [("resize", 8, False), ("jquery", 8, False), ("aos", 8, False), ("poll", 8, False), ("lazy", 8, False),
                    ("resize", 5, False), ("resize", 8, True), ("poll", 8, True), ("aos", 5, True)]
            for reader, images, static in runs:
                name = f"passive-{reader}-{images}"
                source = base / f"{name}.html"
                source.write_text(passive_page(reader, images), encoding="utf-8")
                proc = output = None
                if static:
                    target = Path(static_dir.name) / f"{name}-static.html"
                    subprocess.run([RUNTIME, CLI, "--html", str(source), "--build-static", str(target)], cwd=ROOT, check=True, capture_output=True, text=True)
                    url = target.as_uri()
                else:
                    proc, url, output = start_studio(["--html", str(source)])
                page = browser.new_page(viewport={"width": 1440, "height": 900})
                errors = attach_error_checks(page)
                try:
                    page.goto(url, wait_until="load")
                    frame = wait_bridge(page)
                    if static:
                        assert page.locator("#liveFrame").get_attribute("sandbox") == "allow-scripts"
                    frame.wait_for_function("() => [...document.querySelectorAll('#gallery img')].every(img => img.complete && img.naturalHeight === 600)", timeout=10000)
                    wait_frame_settled(page, quiet=1500)
                    content = 600 + 600 * images + 300
                    samples = sample_heights(page, count=5, every=200)
                    scroll = frame.evaluate("() => document.documentElement.scrollHeight")
                    assert len(set(samples)) == 1 and scroll == content and samples[-1] == content, (name, static, samples, scroll)
                    page.locator('[data-live-mode="interact"]').click()
                    page.wait_for_function("() => document.querySelector('[data-live-mode=\"interact\"]').classList.contains('active')")
                    frame_click(page, "#show-details")
                    frame.wait_for_function("() => document.querySelector('#details').getBoundingClientRect().height === 1500", timeout=5000)
                    wait_frame_settled(page, quiet=1200)
                    scroll = frame.evaluate("() => document.documentElement.scrollHeight")
                    opened = frame_height(page)
                    reads = frame.evaluate("() => window.__reads")
                    assert scroll == content + 1500 and abs(opened - scroll) <= 2, (name, static, opened, scroll)
                    assert reads >= 3, (name, static, reads)
                    spy = frame.evaluate("""() => {
                      const html = document.documentElement;
                      const seen = [];
                      for (const key in html) if (key === 'clientHeight') seen.push(key);
                      const result = [Object.keys(html), JSON.stringify(html), Object.getOwnPropertyDescriptor(html, 'clientHeight') === undefined,
                        Object.prototype.hasOwnProperty.call(html, 'clientHeight'), seen.length, Object.getOwnPropertyDescriptor(window, 'innerHeight').enumerable,
                        Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight').enumerable];
                      // Server mode: a display:none same-origin child frame gives untouched getters from a clean realm
                      // (the opaque --build-static srcdoc cannot reach its child, so it checks the shape only).
                      const clean = document.createElement('iframe');
                      clean.style.display = 'none';
                      document.body.appendChild(clean);
                      try {
                        const realm = clean.contentWindow;
                        const native = realm.Object.getOwnPropertyDescriptor(realm.Element.prototype, 'clientHeight').get;
                        const vv = realm.Object.getOwnPropertyDescriptor(realm.VisualViewport.prototype, 'height').get;
                        result.push(html.clientHeight === native.call(html) && document.body.clientHeight === native.call(document.body) && visualViewport.height === vv.call(visualViewport));
                      } catch (error) {
                        result.push(error.name);
                      }
                      clean.remove();
                      return result;
                    }""")
                    assert spy == [[], "{}", True, False, 1, True, True, "SecurityError" if static else True], (name, static, spy)
                    assert not errors, errors
                    passed.append(f"{reader}{' static' if static else ''} {images} img {content}->{opened}")
                finally:
                    page.close()
                    if proc:
                        stop_studio(proc, output)
            print(f"F6 PASS: passive viewport readers (resize, $(window).height(), AOS-like toggles, 100ms + rAF polls, MutationObserver lazy-loader) followed exactly: {', '.join(passed)} (1s ease accordion +1500px, 0px clipped); <html> has no own clientHeight (Object.keys [], JSON {{}}, for-in and clean-realm getter values native); 0 browser errors")
        finally:
            static_dir.cleanup()

        # F6 (B3 / B6 case 2): a debounced hero that captures innerHeight in `resize` and applies it 400ms
        # later as style.height (0.8x) or style.minHeight (1.0x) still stops after 3 steps.
        captured = {}
        for name, page_html, bound in [("height 0.8x", DEBOUNCE_CAPTURED_PAGE, 10701), ("minHeight 1.0x", DEBOUNCE_CAPTURED_MIN_PAGE, 14900)]:
            source = base / f"captured-{len(captured)}.html"
            source.write_text(page_html, encoding="utf-8")
            proc, url, output = start_studio(["--html", str(source)])
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            errors = attach_error_checks(page)
            try:
                page.goto(url, wait_until="load")
                page.evaluate("() => { window.__frames = []; setInterval(() => { const h = parseFloat(document.querySelector('#liveFrame').style.height) || 0; if (window.__frames[window.__frames.length - 1] !== h) window.__frames.push(h) }, 20) }")
                wait_bridge(page)
                wait_frame_settled(page, quiet=2000, limit=20000)
                samples = sample_heights(page, count=12, every=200)
                frames = [h for h in page.evaluate("() => window.__frames") if h > 900]
                settled = samples[-1]
                assert len(set(samples)) == 1 and len(frames) <= 4 and settled <= bound and max(frames) <= bound, (name, samples, frames)
                assert not errors, errors
                captured[name] = (frames, settled)
            finally:
                page.close()
                stop_studio(proc, output)
        print(
            "F6 PASS: debounced (400ms) hero captured in resize and applied later stopped after 3 steps: "
            + "; ".join(f"{name} {' -> '.join(str(int(h)) for h in frames)} (settled {int(settled)}px)" for name, (frames, settled) in captured.items())
            + "; < 16384px; 0 browser errors"
        )
    finally:
        fixtures.cleanup()


def open_fixture(browser, base, static_dir, name, html, static):
    """Serves html (server mode) or builds it with --build-static; returns (page, frame, errors, close)."""
    source = base / f"{name}.html"
    source.write_text(html, encoding="utf-8")
    proc = output = None
    if static:
        target = Path(static_dir) / f"{name}-static.html"
        subprocess.run([RUNTIME, CLI, "--html", str(source), "--build-static", str(target)], cwd=ROOT, check=True, capture_output=True, text=True)
        url = target.as_uri()
    else:
        proc, url, output = start_studio(["--html", str(source)])
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)

    def close():
        page.close()
        if proc:
            stop_studio(proc, output)

    try:
        page.goto(url, wait_until="load")
        page.evaluate("() => { window.__frames = []; setInterval(() => { const h = parseFloat(document.querySelector('#liveFrame').style.height) || 0; if (window.__frames[window.__frames.length - 1] !== h) window.__frames.push(h) }, 20) }")
        frame = wait_bridge(page)
        if static:
            assert page.locator("#liveFrame").get_attribute("sandbox") == "allow-scripts"
    except Exception:
        close()
        raise
    return page, frame, errors, close


def interact_mode(page):
    page.locator('[data-live-mode="interact"]').click()
    page.wait_for_function("() => document.querySelector('[data-live-mode=\"interact\"]').classList.contains('active')")


def wait_images(frame, count):
    frame.wait_for_function(f"() => [...document.querySelectorAll('#gallery img')].length === {count} && [...document.querySelectorAll('#gallery img')].every(img => img.complete && img.naturalHeight === 600)", timeout=10000)


def assert_exact(page, frame, label, want):
    """The frame settles at exactly the content height (0px clipped) and holds there."""
    wait_frame_settled(page, quiet=1500, limit=15000)
    samples = sample_heights(page, count=5, every=200)
    scroll = frame.evaluate("() => document.documentElement.scrollHeight")
    assert scroll == want and samples == [want] * 5, (label, samples, scroll, want, page.evaluate("() => window.__frames"))
    return samples[-1]


def run_echo_discrimination_e2e(browser):
    """B7 / B8 / N15: only a height write that tracks a viewport read counts as a frame echo."""
    fixtures = tempfile.TemporaryDirectory(prefix="ui-fixer-echo-")
    static_dir = tempfile.TemporaryDirectory(prefix="ui-fixer-echo-static-")
    base = Path(fixtures.name)
    try:
        # B7: read the viewport height, then append real content in the same callback.
        results = []
        for static in (False, True):
            page, frame, errors, close = open_fixture(browser, base, static_dir.name, f"chat-{static}", CHAT_PAGE, static)
            try:
                frame.wait_for_selector("#late-block", state="attached", timeout=15000)
                got = assert_exact(page, frame, ("chat", static), 8240)
                reads = frame.evaluate("() => window.__reads")
                assert reads == 10, reads
                assert not errors, errors
                results.append(f"chat{' static' if static else ''} {got}/8240")
            finally:
                close()
        for size, static in (("c.classList.add('sized');", False), ("c.style.height='100px';", False), ("c.style.height='100px';", True)):
            label = ("caption", "inline" if "style" in size else "class", static)
            page, frame, errors, close = open_fixture(browser, base, static_dir.name, f"caption-{len(results)}", CAPTION_PAGE.replace("{size}", size), static)
            try:
                wait_images(frame, 8)
                frame.wait_for_function("() => document.querySelectorAll('.caption').length === 8")
                loaded = assert_exact(page, frame, label, 6500)
                interact_mode(page)
                frame_click(page, "#show-details")
                frame.wait_for_function("() => document.querySelector('#details').classList.contains('open')")
                opened = assert_exact(page, frame, label, 8000)
                assert frame.evaluate("() => window.__reads") >= 8
                assert not errors, errors
                results.append(f"caption {label[1]}{' static' if static else ''} {loaded}/6500 -> {opened}/8000")
            finally:
                close()
        page, frame, errors, close = open_fixture(browser, base, static_dir.name, "load-more", LOAD_MORE_PAGE, False)
        try:
            wait_frame_settled(page, quiet=600)
            interact_mode(page)
            for n in range(1, 6):
                frame_click(page, "#more")
                frame.wait_for_function(f"() => document.querySelectorAll('.item').length === {n}", timeout=5000)
                page.wait_for_timeout(250)
            got = assert_exact(page, frame, "load-more", 3900)
            assert frame.evaluate("() => window.__reads") == 5
            assert not errors, errors
            results.append(f"load more x5 {got}/3900")
        finally:
            close()
        print(f"F7 PASS: viewport read then append in the same callback followed exactly (B7): {', '.join(results)}; 0 browser errors")

        # B8: a passive viewport reader plus a JS (rAF, inline style.height) accordion, timer- or click-started.
        results = []
        runs = [("resize", 2500, "click", False), ("resize", 2500, "timer", False), ("resize", 2500, "timer", True),
                ("clientHeight", 2500, "timer", False), ("rAF", 2500, "timer", False), ("resize", 600, "timer", False),
                ("resize", 600, "click", True), ("rAF", 600, "click", True)]
        for reader, dur, start, static in runs:
            label = (reader, dur, start, static)
            html = (JS_SLIDE_PAGE.replace("{reader}", SLIDE_READERS[reader]).replace("{dur}", str(dur))
                    .replace("{start}", "addEventListener('load',()=>setTimeout(slide,2600));" if start == "timer" else ""))
            page, frame, errors, close = open_fixture(browser, base, static_dir.name, f"slide-{len(results)}", html, static)
            try:
                wait_images(frame, 5)
                if start == "click":
                    assert_exact(page, frame, label, 3900)
                    interact_mode(page)
                    frame_click(page, "#show-details")
                frame.wait_for_function("() => document.querySelector('#details').getBoundingClientRect().height === 1500", timeout=10000)
                got = assert_exact(page, frame, label, 5400)
                assert frame.evaluate("() => window.__reads") >= 3
                assert not errors, errors
                results.append(f"{reader} {dur}ms {start}{' static' if static else ''} {got}/5400")
            finally:
                close()
        page, frame, errors, close = open_fixture(browser, base, static_dir.name, "opacity-card", OPACITY_CARD_PAGE, False)
        try:
            wait_images(frame, 5)
            loaded = assert_exact(page, frame, "opacity", 3900)
            interact_mode(page)
            frame_click(page, "#show-details")
            frame.wait_for_function("() => document.querySelector('#details').classList.contains('open')")
            opened = assert_exact(page, frame, "opacity", 5400)
            assert not errors, errors
            results.append(f"opacity card {loaded}/3900 -> {opened}/5400")
        finally:
            close()
        print(f"F7 PASS: passive reader + rAF style.height accordion (0 -> 1500px, swing) and an opacity-animated fixed-height card followed exactly, 0px clipped (B8): {', '.join(results)}; 0 browser errors")

        # N15: viewport-derived heroes written later through a rAF, --vh, a <style> rule, an insertRule'd class,
        # and a captured style.height hero while the user clicks every 600ms: still 3 steps, <= 10,701px.
        results = []
        for name, html in (("rAF", N15_RAF_PAGE), ("--vh", N15_VH_PAGE), ("<style>", N15_STYLE_PAGE), ("insertRule", N15_RULE_PAGE)):
            page, frame, errors, close = open_fixture(browser, base, static_dir.name, f"n15-{len(results)}", html, False)
            try:
                wait_frame_settled(page, quiet=2000, limit=20000)
                samples = sample_heights(page, count=10, every=200)
                frames = [h for h in page.evaluate("() => window.__frames") if h > 900]
                assert len(set(samples)) == 1 and samples[-1] <= 10701 and max(frames) <= 10701 and len(frames) <= 4, (name, samples, frames)
                assert not errors, errors
                results.append(f"{name} {' -> '.join(str(int(h)) for h in frames)}")
            finally:
                close()
        page, frame, errors, close = open_fixture(browser, base, static_dir.name, "n15-clicks", N15_CLICK_PAGE, False)
        try:
            wait_frame_settled(page, quiet=2000, limit=20000)
            interact_mode(page)
            set_height_mode(page, "fixed")
            page.evaluate("() => { window.__frames = [] }")
            page.locator('#liveHeightMode [data-height-mode="full"]').click()
            for _ in range(15):
                point = frame_to_page(page, {"x": 300, "y": 40})
                page.mouse.click(point["x"], point["y"])
                page.wait_for_timeout(600)
            wait_frame_settled(page, quiet=2000, limit=20000)
            samples = sample_heights(page, count=10, every=200)
            frames = [h for h in page.evaluate("() => window.__frames") if h > 900]
            clicks = frame.evaluate("() => window.__clicks")
            assert clicks >= 15 and len(set(samples)) == 1 and samples[-1] <= 10701 and max(frames) <= 10701 and len(frames) <= 4, (clicks, samples, frames)
            assert not errors, errors
            results.append(f"style.height + {clicks} clicks {' -> '.join(str(int(h)) for h in frames)}")
        finally:
            close()
        print(f"F7 PASS: deferred viewport-derived heroes stopped after 3 steps <= 10701px < 16384px (N15): {'; '.join(results)}; 0 browser errors")
    finally:
        static_dir.cleanup()
        fixtures.cleanup()


def run_b9_e2e(browser):
    """B9: inline style.height grown by data-driven steps on a page with a viewport reader is followed exactly."""
    fixtures = tempfile.TemporaryDirectory(prefix="ui-fixer-b9-")
    static_dir = tempfile.TemporaryDirectory(prefix="ui-fixer-b9-static-")
    base = Path(fixtures.name)
    runs = []
    for reader in ("resize", "poll"):
        for static in (False, True):
            runs.append((f"masonry {reader}", MASONRY_PAGE.replace("{reader}", PASSIVE_READERS[reader]), static,
                         "() => document.getElementById('grid').style.height === '4800px'", 5700))
    for reader in ("resize", "callback", "rAF"):
        for static in (False, True):
            runs.append((f"spacer {reader}", spacer_page(reader), static, "() => document.getElementById('spacer').style.height === '6000px'", 7240))
    # A 3,000px box revealed in 300px chunks every 150ms below 3,900px of content.
    runs.append(("3000px chunks resize", spacer_page("resize", head=3600, foot=300, step=300, steps=10, every=150, delay=1000), False,
                 "() => document.getElementById('spacer').style.height === '3000px'", 6900))
    # Degenerate: the content outside the spacer (600px) equals the step (600px), so each step is n == innerHeight.
    for static in (False, True):
        runs.append(("H === C spacer", spacer_page("resize", head=600, foot=0, step=600, steps=8, every=350, delay=500), static,
                     "() => document.getElementById('spacer').style.height === '4800px'", 5400))
    runs.append(("CSS-in-JS insertRule + class", CSSJS_PAGE, False, "() => document.getElementById('box').className === 'box s6'", 4500))
    # B15: the same next to an unrelated static sheet of 4,097 rules (read whole) or 5,000 rules (capped, but unchanged).
    for rules in (4097, 5000):
        for static in (False, True):
            runs.append((f"CSS-in-JS + {rules}-rule sheet", big_sheet_cssjs_page(rules), static,
                         "() => document.getElementById('box').className === 'box s6'", 4500))
    # B17: the CSS-in-JS sheet itself starts with 5,000 rules (capped when first read) or 4,096 rules (crosses 4,097 on the 2nd
    # append): pure appends are read as the head + the new tail, never capped, so the steps stay page growth.
    for rules in (5000, 4096):
        for static in (False, True):
            runs.append((f"CSS-in-JS {rules}-rule #dyn", big_dyn_cssjs_page(rules), static,
                         "() => document.getElementById('box').className === 'box s6'", 4500))
    # B10(a): #grid is V - 300 while the frame follows it. img.onload writes never count (5 images); a timer-only masonry
    # absorbed as an echo is given back once #grid keeps growing without a frame expansion (B11 vpSame).
    for static in (False, True):
        runs.append(("masonry 5 img resize", MASONRY5_PAGE.replace("{reader}", PASSIVE_READERS["resize"]), static,
                     "() => document.getElementById('grid').style.height === '3000px'", 3900))
    for reader, static in (("resize", False), ("resize", True), ("poll", False)):
        runs.append((f"timer masonry {reader}", MASONRY_TIMER_PAGE.replace("{reader}", PASSIVE_READERS[reader]), static,
                     "() => document.getElementById('grid').style.height === '4800px'", 5700))
    # B12: data-driven steps whose last step would be absorbed after 3 echo-like steps: 5-step timer masonry (600 + y + 300),
    # a 600 + 200 spacer (5 x 600px / 380ms), and a 700 + 300 spacer whose page starts 100px taller than the preset
    # (900 -> 1,000px, so step 1 lands inside 2s of a frame expansion: a first write needs dV >= V / 2 to be an echo).
    for static in (False, True):
        runs.append(("5-step timer masonry resize", MASONRY_TIMER5_PAGE.replace("{reader}", PASSIVE_READERS["resize"]), static,
                     "() => document.getElementById('grid').style.height === '3000px'", 3900))
    for static in (False, True):
        runs.append(("600 + 200 spacer resize", spacer_page("resize", head=600, foot=200, step=600, steps=5, every=380), static,
                     "() => document.getElementById('spacer').style.height === '3000px'", 3800))
    runs.append(("700 + 300 spacer resize", spacer_page("resize", head=700, foot=300, step=600, steps=4, every=380), False,
                 "() => document.getElementById('spacer').style.height === '2400px'", 3400))
    # B12: the 600 + 200 spacer read by its own timer callback keeps the affine shape; step 2 (r = 1.2, C = 480) is an echo and
    # records that line, step 3 lands 120px off it: page growth, and the absorbed step is given back.
    runs.append(("600 + 200 spacer callback", spacer_page("callback", head=600, foot=200, step=600, steps=5, every=380), False,
                 "() => document.getElementById('spacer').style.height === '3000px'", 3800))
    # B19: 5-step timer masonry with unequal steps (600 ... 1,000 by 100 and 600 ... 800 by 50): every step is followed.
    for steps in ((600, 700, 800, 900, 1000), (600, 650, 700, 750, 800)):
        for static in (False, True):
            runs.append((f"growing masonry {steps[0]}..{steps[-1]} resize", growing_masonry_page(steps), static,
                         f"() => document.getElementById('grid').style.height === '{sum(steps)}px'", 900 + sum(steps)))
    results = []
    try:
        for label, html, static, done, want in runs:
            page, frame, errors, close = open_fixture(browser, base, static_dir.name, f"b9-{len(results)}", html, static)
            try:
                frame.wait_for_function(done, timeout=15000)
                got = assert_exact(page, frame, (label, static), want)
                reads = frame.evaluate("() => window.__reads")
                assert reads >= 1, (label, static, reads)
                assert not errors, errors
                results.append(f"{label}{' static' if static else ''} {got}/{want}")
            finally:
                close()
        print(f"F8 PASS: inline style.height grown in data-driven steps with a viewport reader followed exactly (B9, B12, B15, B17, B19): {', '.join(results)}; 0 browser errors")
    finally:
        static_dir.cleanup()
        fixtures.cleanup()


def run_b10_b11_e2e(browser):
    """B10 / B11: r x V - C heroes and mid-sheet hero rules keep the 3-step bound; unrelated growth never releases a hero step."""
    fixtures = tempfile.TemporaryDirectory(prefix="ui-fixer-b10-")
    static_dir = tempfile.TemporaryDirectory(prefix="ui-fixer-b10-static-")
    base = Path(fixtures.name)

    def settle(name, html, static, done=None):
        page, frame, errors, close = open_fixture(browser, base, static_dir.name, f"b10-{name}-{static}", html, static)
        try:
            if done:
                frame.wait_for_function(done, timeout=20000)
            page.wait_for_timeout(600)
            wait_frame_settled(page, quiet=2000, limit=25000)
            samples = sample_heights(page, count=8, every=200)
            frames = [int(h) for h in page.evaluate("() => window.__frames") if h > 900]
            assert len(set(samples)) == 1 and max(frames) == int(samples[-1]) < 16384, (name, static, samples, frames)
            assert not errors, errors
            return int(samples[-1]), frames
        finally:
            close()

    try:
        # B10(a): debounced heroes sized innerHeight - 400 / - 120 (header offsets), re-read in the timer or cached in `resize`,
        # as height or minHeight: 3 steps. Server 4,000 -> 13,300px / 4,280 -> 14,420px. The --build-static srcdoc runs the page
        # script hidden (innerHeight 0: 3,537 -> 12,837px) or visible (900px: the server numbers), as F6 accepts (B13).
        results = []
        runs = [("h-400 height", offset_hero_page(400), (13300, (12837, 13300))), ("h-400 height cached", offset_hero_page(400, cached=True), (13300, (12837, 13300))),
                ("h-400 minHeight", offset_hero_page(400, "minHeight"), (13300, None)),
                ("h-400 minHeight cached", offset_hero_page(400, "minHeight", True), (13300, (12837, 13300))),
                ("h-120 height", offset_hero_page(120), (14420, None)), ("h-120 height 250ms", offset_hero_page(120, delay=250), (14420, None)),
                ("h-120 minHeight cached", offset_hero_page(120, "minHeight", True), (14420, None))]
        for label, html, wants in runs:
            for static, want in zip((False, True), wants):
                if want is None:
                    continue
                got, frames = settle(label, html, static)
                assert got in (want if static else (want,)) and len(frames) == 4, (label, static, got, want, frames)
                results.append(f"{label}{' static' if static else ''} {' -> '.join(map(str, frames))}")
        # B10(b): insertRule(rule, 1) puts each hero rule mid-sheet: 0.8x 10,701px, 1.0x 14,900px (static hidden start
        # 10,332 / 14,000px, visible start 10,701 / 14,900px). The same at index 300 of a 400-rule sheet (past the old
        # 256-rule cap): 3 steps, < 16,384px.
        for name, rules, index in (("mid-sheet", 2, 1), ("400-rule sheet index 300", 400, 300)):
            for ratio, wants in ((0.8, (10701, (10332, 10701))), (1, (14900, (14000, 14900)))):
                for static, want in zip((False, True), wants):
                    got, frames = settle(f"{name} {ratio}x".replace(" ", "-"), mid_sheet_hero_page(ratio, rules, index), static)
                    assert got in (want if static else (want,)) and len(frames) == 4, (name, ratio, static, got, want, frames)
                    results.append(f"{name} insertRule {ratio}x{' static' if static else ''} {' -> '.join(map(str, frames))}")
        # B14: SPA-style late-rendered heroes (content + hero 1.5s after load, before any frame expansion): 3 steps, as on a
        # page that renders at once. --build-static accepts the visible (server) or the hidden-start numbers.
        for label, size, sync, wants in (("1.0x debounced", "Math.round(innerHeight*1)+'px'", False, (14900, 14000)),
                                         ("0.8x debounced", "Math.round(innerHeight*0.8)+'px'", False, (10701, 10332)),
                                         ("0.8x sync", "Math.round(innerHeight*0.8)+'px'", True, (10701, 10332)),
                                         ("h-400 debounced", "(innerHeight-400)+'px'", False, (13300, 12837))):
            for static in (False, True):
                got, frames = settle(f"spa {label}".replace(" ", "-"), spa_hero_page(size, sync), static, "() => document.body.classList.contains('ready')")
                assert got in (wants if static else wants[:1]) and len(frames) == 4, (label, static, got, wants, frames)
                results.append(f"SPA late hero {label}{' static' if static else ''} {' -> '.join(map(str, frames))}")
        # B16: hero-first SPAs (the hero alone in a short shell 300ms after load, 5 x 700px sections 1.5s later) and a hero with
        # one 700px section: their first write does not grow the page by more than the hero, but the hero stays an affine
        # (V - C) hero: 3 steps (4 frames), < 16,384px, in server mode and --build-static.
        for label, html, want, statics in (("herofirst h-400", herofirst_page("(innerHeight-400)+'px'"), 13300, (False, True)),
                                           ("herofirst h-120", herofirst_page("(innerHeight-120)+'px'"), 14420, (False, True)),
                                           ("herofirst 0.8h-200", herofirst_page("(Math.round(innerHeight*0.8)-200)+'px'"), 10110, (False, True)),
                                           ("hero + 1 section h-400", spa_hero_page("(innerHeight-400)+'px'", sections=1), 2100, (False, True)),
                                           ("hero + 1 section h-120", spa_hero_page("(innerHeight-120)+'px'", sections=1), 3220, (False,))):
            for static in statics:
                got, frames = settle(label.replace(" ", "-").replace("+", "p"), html, static, "() => document.body.classList.contains('ready')")
                assert got <= want < 16384 and len(frames) == 4, (label, static, got, want, frames)
                results.append(f"{label}{' static' if static else ''} {' -> '.join(map(str, frames))}")
        # B17: a 4,098-rule CSS-in-JS sheet with each hero rule inserted at index 4,097 (not a pure append; the slot past 4,096
        # is skipped): the capped fallback keeps the 3-step bound (0.8x <= 10,701px).
        for static in (False, True):
            got, frames = settle("4098-rule-sheet-index-4097", mid_sheet_hero_page(0.8, 4098, 4097), static)
            assert got <= 10701 and len(frames) == 4, ("4098-rule sheet", static, got, frames)
            results.append(f"4098-rule sheet insertRule index 4097 0.8x{' static' if static else ''} {' -> '.join(map(str, frames))}")
        # N32: a 5,000-rule sheet whose last two rules are identical, each 0.8x hero rule inserted at index 4,500: the tail is
        # ambiguous, so the sheet is capped and the 3-step bound holds (server 10,701px; --build-static hidden or visible start).
        for static in (False, True):
            got, frames = settle("dup-tail-5000-index-4500", dup_tail_hero_page(0.8), static)
            assert got in ((10332, 10701) if static else (10701,)) and len(frames) == 4, ("dup_tail", static, got, frames)
            results.append(f"dup-tail 5000-rule sheet insertRule index 4500 0.8x{' static' if static else ''} {' -> '.join(map(str, frames))}")
        # B18: an empty innerHeight - C banner rendered 1.5s / 3s after load above a section that already fills the preset
        # (100vh, 900, 1,200 or 1,600px): it reads innerHeight in its own write task, so it stays an affine hero: 3 steps,
        # exact frames (plus the load frame when the section is taller than the preset).
        for rest, offset, at, want, count, statics in (("100vh", 400, 1500, 2900, 4, (False, True)), ("900px", 120, 1500, 4020, 4, (False, True)),
                                                       ("1200px", 400, 3000, 4400, 5, (False, True)), ("1600px", 120, 3000, 7520, 5, (False,))):
            for static in statics:
                got, frames = settle(f"late-hero-{rest}-h-{offset}-{at}", late_hero_page(rest, offset, at), static, "() => document.body.classList.contains('ready')")
                assert got == want and len(frames) == count, ("late hero", rest, offset, at, static, got, want, frames)
                results.append(f"late hero {rest} h-{offset} +{at}ms{' static' if static else ''} {' -> '.join(map(str, frames))}")
        print(f"F9 PASS: r x V - C heroes, mid-sheet hero rules and late-rendered SPA heroes stopped after 3 steps < 16384px (B10, B14, B16, B17, B18, N32): {'; '.join(results)}; 0 browser errors")

        # B11: a settled 0.8x hero (10,701px, static 10,332px) whose 4th write was absorbed, then unrelated 600px blocks.
        results = []
        blocks = "() => document.querySelectorAll('.blk').length === {n}"
        # --build-static runs the hero hidden (3,500 -> 10,332px) or visible (the server's 4,220 -> 10,701px) (B13).
        visible, hidden = [4220, 6876, 9001, 10701], [3500, 6300, 8540, 10332]
        for label, html, n, wants in (("1 block 1.0s", settled_hero_page(1, 1000), 1, (11301, 10932)), ("1 block 1.4s", settled_hero_page(1, 1400), 1, (11301, None))):
            for static, want in zip((False, True), wants):
                if want is None:
                    continue
                got, frames = settle(label, html, static, blocks.replace("{n}", str(n)))
                starts = [(visible, 11301)] + ([(hidden, 10932)] if static else [])
                assert (frames[:4], got) in starts, (label, static, got, frames)
                results.append(f"{label}{' static' if static else ''} {got}/{frames[3] + 600}")
        # Five blocks from 0.8s, 380ms apart: each is followed (at most one inside an absorbed write's echo window, N22),
        # the hero never gets a 4th step: settled + 4 x 600 <= frame <= settled + 5 x 600.
        for static in (False, True):
            got, frames = settle("5 blocks 0.8s", settled_hero_page(5, 800), static, blocks.replace("{n}", "5"))
            hero = frames[3]
            assert frames[:4] in ([visible, hidden] if static else [visible]), (static, got, frames)
            assert hero + 2400 <= got <= hero + 3000, (static, got, frames)
            results.append(f"5 blocks 0.8s{' static' if static else ''} {got} <= {hero + 3000}")
        # A synchronous resize hero next to a 12 x 600px stream every 380ms: 14,301px, or one block more when no block lands
        # inside an absorbed hero write's echo window (N22, timing); never a released hero step. --build-static can start
        # with part of the stream rendered while hidden (14,532 / 14,901 / 15,765px), so it asserts the bound instead: every
        # block followed, < 16,384px, and at most 3 hero-sized jumps (> 700px, not a 600px block step) between frames.
        for static in (False, True):
            got, frames = settle("sync hero stream", SYNC_HERO_STREAM_PAGE, static, blocks.replace("{n}", "12"))
            jumps = [b - a for a, b in zip(frames, frames[1:]) if b - a > 700 and b - a != 600]
            if static:
                assert 14301 <= got < 16384 and len(jumps) <= 3, (static, got, jumps, frames)
                results.append(f"sync hero + stream static {got} < 16384 ({len(jumps)} hero jumps)")
            else:
                assert 14301 <= got <= 14901 and len(jumps) <= 3, (static, got, jumps, frames)
                results.append(f"sync hero + stream {got} in [14301, 14901]")
        # The debounced 0.8x hero above the 8-image gallery (server): at most 14,738px (3 hero steps).
        got, frames = settle("hero gallery", HERO_GALLERY_PAGE, False, "() => [...document.querySelectorAll('#gallery img')].every(img => img.complete && img.naturalHeight === 600)")
        assert got <= 14738, (got, frames)
        results.append(f"hero above 8-image gallery {' -> '.join(map(str, frames))}")
        print(f"F9 PASS: unrelated growth after a settled hero is followed without releasing a hero step (B11): {'; '.join(results)}; 0 browser errors")
    finally:
        static_dir.cleanup()
        fixtures.cleanup()


def panel_state(page):
    return page.evaluate("""() => {
      const stage = document.querySelector('#stage').getBoundingClientRect();
      return {
        left: document.body.classList.contains('left-collapsed'),
        right: document.body.classList.contains('right-collapsed'),
        film: getComputedStyle(document.querySelector('.filmstrip')).display,
        notes: getComputedStyle(document.querySelector('.panel')).display,
        leftPill: getComputedStyle(document.querySelector('#expandLeftBtn')).display !== 'none',
        rightPills: getComputedStyle(document.querySelector('#stageRightPills')).display !== 'none',
        stageX: stage.x,
        stageWidth: stage.width,
        stored: localStorage.getItem('ui-fixer:panels')
      };
    }""")


def wait_panels(page, left, right):
    page.wait_for_function(
        "([left, right]) => document.body.classList.contains('left-collapsed') === left && document.body.classList.contains('right-collapsed') === right",
        arg=[left, right],
    )
    page.wait_for_timeout(60)
    return panel_state(page)


def focus_studio(page):
    page.evaluate("() => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); }")


def run_panels_e2e(browser):
    proc, url, output = start_studio(["--html", "examples/demo/01_dashboard.html"])
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)
    try:
        page.goto(url, wait_until="load")
        wait_bridge(page)
        wait_frame_settled(page)
        state = panel_state(page)
        assert not state["left"] and not state["right"] and not state["leftPill"] and not state["rightPills"], state
        assert state["stageWidth"] == 920, state
        click_live_element(page, ".primary-button")

        page.locator("#collapseLeftBtn").click()
        state = wait_panels(page, True, False)
        assert state["film"] == "none" and state["leftPill"] and state["stageX"] == 0 and state["stageWidth"] == 1130, state
        assert page.locator("#stageScreenCount").inner_text() == "1"
        assert page.evaluate("document.activeElement.id") == "expandLeftBtn"
        assert_live_annotation_alignment(page, ".primary-button")
        page.locator("#collapseRightBtn").click()
        state = wait_panels(page, True, True)
        assert state["notes"] == "none" and state["rightPills"] and state["stageX"] == 0 and state["stageWidth"] == 1440, state
        assert page.locator("#stage").bounding_box()["width"] == 1440
        assert_live_annotation_alignment(page, ".primary-button")
        assert page.locator("#stageAnnCount").inner_text() == "1"
        click_live_element(page, ".date-button")
        assert page.locator("#stageAnnCount").inner_text() == "2" == page.locator("#annCount").inner_text()
        page.locator("#stageQuickExport").click()
        page.locator("#modal").wait_for(state="visible")
        quick = page.locator("#modalText").input_value()
        assert quick.count("- Selector:") == 2, quick
        page.locator("#modalClose").click()
        assert json.loads(panel_state(page)["stored"]) == {"left": True, "right": True}

        page.reload(wait_until="load")
        wait_bridge(page)
        wait_frame_settled(page)
        state = panel_state(page)
        assert state["left"] and state["right"] and state["stageWidth"] == 1440 and state["leftPill"] and state["rightPills"], state
        assert page.locator("#stageAnnCount").inner_text() == "2"
        assert_live_annotation_alignment(page, ".date-button")

        # Studio shortcuts: \ expands both when both are hidden, otherwise hides both.
        focus_studio(page)
        for key, left, right in (("\\", False, False), ("[", True, False), ("\\", True, True), ("]", True, False), ("\\", True, True), ("\\", False, False)):
            page.keyboard.press(key)
            state = wait_panels(page, left, right)
            expected_width = 1440 - (0 if left else 210) - (0 if right else 310)
            assert state["stageWidth"] == expected_width, (key, state)
        assert_live_annotation_alignment(page, ".date-button")
        print("P1 PASS: [ / ] / \\ and SVG buttons collapse left, right and both (stage 1440px), pills carry screen / live annotation counts and 1-click export, localStorage survives reload, overlay within 2px")

        # The bridge relays the same keys while focus is inside the preview.
        frame = live_frame(page)
        frame.evaluate("""() => {
          const input = document.createElement('input');
          input.id = 'e2e-input';
          input.style.cssText = 'position:fixed;left:8px;top:8px;z-index:9999;width:160px;height:28px';
          document.body.appendChild(input);
        }""")
        page.locator('[data-live-mode="interact"]').click()
        frame_click(page, "h1")
        page.keyboard.press("[")
        wait_panels(page, True, False)
        page.keyboard.press("[")
        wait_panels(page, False, False)
        frame.evaluate("""() => {
          const editor = document.createElement('div');
          editor.id = 'e2e-editor';
          editor.contentEditable = 'true';
          editor.style.cssText = 'position:fixed;left:8px;top:48px;z-index:9999;width:160px;height:28px;background:#fff';
          document.body.appendChild(editor);
        }""")
        for selector, read in (("#e2e-input", "value"), ("#e2e-editor", "textContent")):
            frame_click(page, selector)
            page.keyboard.type("[]\\")
            page.wait_for_timeout(150)
            assert frame.evaluate(f"() => document.querySelector('{selector}').{read}") == "[]\\", selector
            assert panel_state(page)["left"] is False and panel_state(page)["right"] is False, selector
        frame.evaluate("() => { document.querySelector('#e2e-input').remove(); document.querySelector('#e2e-editor').remove(); }")

        # Typing in the Studio (popover, route field) and an open modal never toggle panels.
        page.locator('[data-live-mode="annotate"]').click()
        coords = frame_to_page(page, frame_center(live_frame(page), "h1"))
        page.mouse.move(coords["x"] - 1, coords["y"] - 1)
        page.mouse.move(coords["x"], coords["y"])
        page.wait_for_function("() => !document.querySelector('#hoverTag').hidden")
        page.mouse.click(coords["x"], coords["y"])
        page.locator("#popText").wait_for(state="visible")
        page.wait_for_function("() => document.activeElement && document.activeElement.id === 'popText'")
        page.keyboard.type("[]\\")
        assert page.locator("#popText").input_value() == "[]\\"
        page.evaluate("() => document.querySelector('#popText').blur()")
        page.keyboard.press("[")
        page.keyboard.press("\\")
        page.wait_for_timeout(100)
        assert panel_state(page)["left"] is False and panel_state(page)["right"] is False
        page.keyboard.press("Escape")
        page.locator("#popover").wait_for(state="hidden")
        page.locator("#routeInput").click()
        page.keyboard.type("[")
        page.locator("#exportBtn").click()
        page.locator("#modal").wait_for(state="visible")
        page.keyboard.press("]")
        page.wait_for_timeout(100)
        assert panel_state(page)["left"] is False and panel_state(page)["right"] is False
        page.locator("#modalClose").click()
        print("P1 PASS: [ / ] / \\ relayed from the preview, ignored in preview inputs / contentEditable, the popover, Studio inputs and the modal")

        # EN / JA keep every new control in place, collapsed and expanded.
        for left, right, selectors in (
            (True, True, ["#expandLeftBtn", "#stageRightPills", "#expandRightBtn", "#stageQuickExport", "#liveHeightMode", ".live-height-button", "#liveBar"]),
            (False, False, ["#collapseLeftBtn", "#collapseRightBtn", ".filmstrip .pane-head > span", "#screenCount", ".panel .seg", "#annCount", "#liveHeightMode", ".live-height-button"]),
        ):
            focus_studio(page)
            if panel_state(page)["left"] != left or panel_state(page)["right"] != right:
                page.keyboard.press("\\")
                wait_panels(page, left, right)
            boxes = {}
            for language in ("en", "ja"):
                page.locator(f'[data-lang="{language}"]').click()
                page.wait_for_timeout(60)
                boxes[language] = page.evaluate("""selectors => selectors.flatMap(selector => Array.from(document.querySelectorAll(selector), element => {
                  const r = element.getBoundingClientRect();
                  return {selector, x: r.x, y: r.y, width: r.width, height: r.height};
                }))""", selectors)
            assert len(boxes["en"]) == len(boxes["ja"]) >= len(selectors), boxes
            for en_box, ja_box in zip(boxes["en"], boxes["ja"]):
                assert en_box["width"] > 0, en_box
                for dimension in ("x", "y", "width", "height"):
                    assert abs(en_box[dimension] - ja_box[dimension]) <= 0.5, (left, right, en_box, ja_box)
            page.locator('[data-lang="en"]').click()

        # Tablet and phone keep their drawers; desktop collapse state does not leak into them.
        focus_studio(page)
        page.keyboard.press("\\")
        wait_panels(page, True, True)
        for width, height in ((820, 1180), (390, 844)):
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_timeout(260)
            state = panel_state(page)
            assert not state["leftPill"] and not state["rightPills"] and state["stageWidth"] == width, (width, state)
            assert page.evaluate("() => getComputedStyle(document.querySelector('#collapseLeftBtn')).display") == "none"
            assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth")
            focus_studio(page)
            page.keyboard.press("[")
            page.wait_for_function("() => document.body.classList.contains('drawer-screens-open')")
            page.locator(".filmstrip").wait_for(state="visible")
            page.wait_for_function("() => document.querySelector('.filmstrip').getBoundingClientRect().x === 0")
            page.keyboard.press("Escape")
            page.wait_for_function("() => !document.body.classList.contains('drawer-screens-open')")
            page.keyboard.press("]")
            page.wait_for_function("() => document.body.classList.contains('drawer-notes-open')")
            page.keyboard.press("Escape")
            page.wait_for_function("() => !document.body.classList.contains('drawer-notes-open')")
            if width == 390:
                assert page.locator(".mobile-dock .dock-tool").count() == 6
                assert page.locator(".mobile-dock").is_visible()
        assert json.loads(panel_state(page)["stored"]) == {"left": True, "right": True}
        page.set_viewport_size({"width": 1440, "height": 900})
        page.wait_for_timeout(260)
        assert panel_state(page)["stageWidth"] == 1440
        assert not errors, errors
        print("P1 PASS: EN/JA 0.5px-stable pills, collapse buttons and height toggle; tablet 820px and phone 390px drawers + dock unaffected, no overflow; 0 browser errors")
    finally:
        page.close()
        stop_studio(proc, output)


SHOTS = ROOT / ".jade" / "v022-screenshots"
# Review screenshots are opt-in: a plain E2E run never writes into the git-ignored .jade/ folder.
SAVE_SHOTS = os.environ.get("UI_FIXER_SAVE_V022_SHOTS") == "1"


def shot(page, name):
    """With UI_FIXER_SAVE_V022_SHOTS=1, saves a review screenshot under the git-ignored .jade/ folder (never committed)."""
    if not SAVE_SHOTS:
        return None
    SHOTS.mkdir(parents=True, exist_ok=True)
    path = SHOTS / name
    page.screenshot(path=str(path))
    assert path.stat().st_size > 0, path
    return path


def viewport_center(page):
    box = page.locator("#viewport").bounding_box()
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def overlay_state(page):
    return page.evaluate("""() => ({
      pressed: document.querySelector('#toggleOverlayBtn').getAttribute('aria-pressed'),
      title: document.querySelector('#toggleOverlayBtn').title,
      label: document.querySelector('#toggleOverlayBtn').getAttribute('aria-label'),
      hiddenClass: document.querySelector('#viewport').classList.contains('overlay-hidden'),
      anns: document.querySelectorAll('#overlay .ann').length,
      handles: document.querySelectorAll('#overlay .handle, #overlay .handle-hit').length,
      cards: document.querySelectorAll('#cards .card').length,
      annCount: document.querySelector('#annCount').textContent,
      stageCount: document.querySelector('#stageAnnCount').textContent,
      svg: document.querySelector('#toggleOverlayBtn svg') !== null
    })""")


def space_state(page):
    return page.evaluate("""() => {
      const viewport = document.querySelector('#viewport');
      const active = Array.from(document.querySelectorAll('.toolbar .tool.active')).map(b => b.getAttribute('data-tool'));
      return {space: viewport.classList.contains('space'), cursor: getComputedStyle(viewport).cursor, active};
    }""")


def wait_space(page, down):
    page.wait_for_function("down => document.querySelector('#viewport').classList.contains('space') === down", arg=down)


def assert_delta(before, after, dx, dy, label):
    got = (round(after["x"] - before["x"], 2), round(after["y"] - before["y"], 2))
    assert abs(got[0] - dx) <= 0.5 and abs(got[1] - dy) <= 0.5, (label, got, (dx, dy))


def assert_space_glide(page, label):
    """Space is already held; the pointer starts at the viewport centre with no button down."""
    # The preview turns pointer-events: none under the grip; an out-of-process frame hands the pointer back to the
    # Studio only on the next compositor frame (until then a move lands in the preview and simply anchors later).
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    cx, cy = viewport_center(page)
    start = world_position(page)
    # The first move only anchors (the Studio never guesses where the pointer was): no jump.
    page.mouse.move(cx + 37, cy + 23)
    page.wait_for_timeout(30)
    assert_delta(start, world_position(page), 0, 0, f"{label}: first move anchors")
    anchored = world_position(page)
    page.mouse.move(cx + 97, cy + 43, steps=6)
    page.wait_for_timeout(30)
    assert_delta(anchored, world_position(page), 60, 20, f"{label}: glide")
    page.mouse.move(cx + 37, cy + 3, steps=4)
    page.wait_for_timeout(30)
    assert_delta(anchored, world_position(page), 0, -20, f"{label}: glide back")
    return cx + 37, cy + 3


def assert_topbar_fits(page, label):
    layout = page.evaluate("""() => {
      const bar = document.querySelector('.topbar');
      const barRect = bar.getBoundingClientRect();
      const visible = Array.from(bar.children).filter(child => {
        const style = getComputedStyle(child);
        const r = child.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      }).map(child => {
        const r = child.getBoundingClientRect();
        return {name: child.className || child.id, left: r.left, right: r.right, top: r.top, bottom: r.bottom};
      });
      const button = document.querySelector('#toggleOverlayBtn').getBoundingClientRect();
      const hit = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
      return {
        scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth, height: barRect.height,
        barLeft: barRect.left, barRight: barRect.right, barTop: barRect.top, barBottom: barRect.bottom,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        visible, button: {left: button.left, right: button.right, top: button.top, bottom: button.bottom, width: button.width, height: button.height},
        hitsButton: !!(hit && hit.closest('#toggleOverlayBtn'))
      };
    }""")
    assert layout["scrollWidth"] <= layout["clientWidth"], (label, layout)
    assert layout["docOverflow"] <= 0, (label, layout)
    assert layout["hitsButton"], (label, layout)
    b = layout["button"]
    assert b["width"] >= 28 and b["height"] >= 28, (label, b)
    assert b["left"] >= layout["barLeft"] and b["right"] <= layout["barRight"] + 0.5, (label, b)
    assert b["top"] >= layout["barTop"] - 0.5 and b["bottom"] <= layout["barBottom"] + 0.5, (label, b)
    items = sorted(layout["visible"], key=lambda item: item["left"])
    for item in items:
        assert item["left"] >= layout["barLeft"] - 0.5 and item["right"] <= layout["barRight"] + 0.5, (label, item, layout)
        assert item["top"] >= layout["barTop"] - 0.5 and item["bottom"] <= layout["barBottom"] + 0.5, (label, item, layout)
    for first, second in zip(items, items[1:]):
        assert first["right"] <= second["left"] + 0.5, (label, "collide", first, second)
    return layout


def assert_canvas_hint_fits(page, label):
    """The bottom canvas hint wraps inside #stage instead of being clipped at either edge."""
    box = page.evaluate("""() => {
      const hint = document.querySelector('#hint').getBoundingClientRect();
      const stage = document.querySelector('#stage').getBoundingClientRect();
      const el = document.querySelector('#hint');
      return {left: hint.left, right: hint.right, stageLeft: stage.left, stageRight: stage.right,
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, text: el.textContent};
    }""")
    assert box["text"], (label, box)
    assert box["left"] >= box["stageLeft"] - 1 and box["right"] <= box["stageRight"] + 1, (label, box)
    assert box["scrollWidth"] <= box["clientWidth"] + 1, (label, box)
    return box


def assert_viewport_preset_fits(page, label, chevron=24):
    """The selected viewport preset ("デスクトップ 1440×900") shows in full before the native chevron; the live bar never overflows."""
    fit = page.evaluate("""() => {
      const select = document.querySelector('#viewportPreset');
      const style = getComputedStyle(select);
      const context = document.createElement('canvas').getContext('2d');
      context.font = style.font;
      const text = select.options[select.selectedIndex].textContent;
      const bar = document.querySelector('.live-bar');
      return {text, textWidth: context.measureText(text).width, paddingLeft: parseFloat(style.paddingLeft),
        clientWidth: select.clientWidth, barScroll: bar.scrollWidth, barClient: bar.clientWidth,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
    }""")
    assert fit["paddingLeft"] + fit["textWidth"] + chevron <= fit["clientWidth"], (label, fit)
    assert fit["barScroll"] <= fit["barClient"] and fit["docOverflow"] <= 0, (label, fit)
    return fit


def run_v022_ux_e2e(browser):
    """v0.2.2: Space-hold hand grip (glide pan without a button) and the canvas annotation hide/show toggle."""
    proc, url, output = start_studio(["--html", "examples/demo/01_dashboard.html"])
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)
    try:
        page.goto(url, wait_until="load")
        frame = wait_bridge(page)
        wait_frame_settled(page)
        state = overlay_state(page)
        assert state["pressed"] == "false" and state["svg"] and not state["hiddenClass"], state
        assert state["title"] == "Hide annotations on canvas (O)" == state["label"], state
        click_live_element(page, ".primary-button")
        click_live_element(page, ".date-button")
        page.locator("#cards .card").first.wait_for()
        state = overlay_state(page)
        assert state["anns"] == 2 and state["cards"] == 2 and state["annCount"] == "2" == state["stageCount"], state
        focus_studio(page)
        page.mouse.move(5, 5)
        shot(page, "01_desktop_1440_en_annotations_visible.png")

        # V1: the toggle hides every canvas marker; Notes, counts and export stay intact.
        page.locator("#toggleOverlayBtn").click()
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["hiddenClass"], state
        assert state["anns"] == 0 and state["handles"] == 0, state
        assert state["cards"] == 2 and state["annCount"] == "2" == state["stageCount"], state
        assert state["title"] == "Show annotations on canvas (O)" == state["label"], state
        page.mouse.move(5, 5)
        shot(page, "02_desktop_1440_en_annotations_hidden.png")
        markdown = export_markdown(page)
        assert markdown.count("- Selector:") == 2, markdown
        page.locator("#modalClose").click()
        feedback = json.loads((Path(output.name) / "feedback.json").read_text(encoding="utf-8"))
        assert len(feedback["annotations"]) == 2, feedback
        assert all(len(a["rect"]) == 4 and a["rect"][2] > 0 for a in feedback["annotations"]), feedback["annotations"]
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 0 and state["cards"] == 2, state

        # A focused toggle must not fire again on Space (Space is the hand grip, not a button press).
        page.locator("#toggleOverlayBtn").focus()
        page.keyboard.press("Space")
        page.wait_for_timeout(60)
        assert overlay_state(page)["pressed"] == "true"
        assert not space_state(page)["space"]

        # O in the Studio toggles both ways.
        focus_studio(page)
        page.keyboard.press("o")
        state = overlay_state(page)
        assert state["pressed"] == "false" and state["anns"] == 2, state
        page.keyboard.press("O")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 0, state

        # Picking a Note card while hidden keeps hidden mode and peeks only that one marker.
        page.locator("#cards .card").first.click()
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["hiddenClass"], state
        assert state["anns"] == 1 and state["cards"] == 2, state
        peek = page.evaluate("""() => ({
          marker: document.querySelector('#overlay .ann text').textContent,
          badge: document.querySelector('#cards .card.selected .badge').textContent
        })""")
        assert "#" + peek["marker"] == peek["badge"], peek
        focus_studio(page)
        page.keyboard.press("Escape")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 0 and state["handles"] == 0, state
        # Switching the live preview to Interact also ends a peek.
        page.locator("#cards .card").nth(1).click()
        assert overlay_state(page)["anns"] == 1
        focus_studio(page)
        page.keyboard.press("i")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 0, state
        # Card clicks centred the canvas on a marker; fit the page again before picking new elements.
        page.keyboard.press("0")
        # The preview's hit-test surface needs a compositor update after fit changes the world transform.
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")

        # Adding #3 while hidden: only the new marker is drawn while its popover is open; Save hides it again.
        start_live_annotation(page, "h1")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 1 and state["cards"] == 3, state
        page.locator("#popText").fill("Heading needs more breathing room")
        page.locator("#popSave").click()
        page.locator("#popover").wait_for(state="hidden")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 0 and state["cards"] == 3, state
        assert state["annCount"] == "3" == state["stageCount"], state
        # #4 right away, still hidden without touching the eye button; Escape drops the untouched pin.
        start_live_annotation(page, ".metric-value")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 1 and state["cards"] == 4, state
        page.keyboard.press("Escape")
        page.locator("#popover").wait_for(state="hidden")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 0 and state["cards"] == 3, state

        # The eye button while hidden with a new popover open shows every marker and keeps the popover.
        start_live_annotation(page, ".metric-value")
        assert overlay_state(page)["anns"] == 1
        page.locator("#toggleOverlayBtn").click()
        state = overlay_state(page)
        assert state["pressed"] == "false" and state["anns"] == 4 and state["cards"] == 4, state
        assert page.locator("#popover").is_visible()
        page.keyboard.press("Escape")
        page.locator("#popover").wait_for(state="hidden")
        state = overlay_state(page)
        assert state["pressed"] == "false" and state["anns"] == 3 and state["cards"] == 3, state

        # Hiding while visible with an untouched new annotation open cancels it; a typed draft is kept.
        start_live_annotation(page, ".metric-value")
        assert overlay_state(page)["cards"] == 4
        page.locator("#toggleOverlayBtn").click()
        page.locator("#popover").wait_for(state="hidden")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["cards"] == 3 and state["anns"] == 0, state
        page.locator("#toggleOverlayBtn").click()
        assert overlay_state(page)["anns"] == 3
        start_live_annotation(page, ".metric-value")
        page.locator("#popText").fill("Draft kept when hiding")
        page.locator("#toggleOverlayBtn").click()
        page.locator("#popover").wait_for(state="hidden")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["cards"] == 4 and state["anns"] == 0, state
        # Undo removes the kept draft so the later steps keep three annotations; hidden mode survives it.
        focus_studio(page)
        page.keyboard.press("Control+z")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["cards"] == 3 and state["anns"] == 0, state

        # Only the eye button / O shows every marker again.
        page.keyboard.press("o")
        state = overlay_state(page)
        assert state["pressed"] == "false" and state["anns"] == 3 and state["cards"] == 3, state
        print("V1 PASS: #toggleOverlayBtn / O hide every canvas marker (0 .ann / handles) while Notes, counts, export and feedback.json keep all annotations; while hidden a picked card peeks alone (1 .ann, cleared by Escape / Interact), new annotations draw only themselves while editing and vanish on Save / Escape with the toggle still pressed; the eye button shows all without dropping an open popover; Space never re-presses the focused toggle")

        # S1: Space in the Studio grips the hand, glides without a button, drags without double-counting, releases cleanly.
        page.locator('.toolbar [data-tool="smart"]').click()
        focus_studio(page)
        cx, cy = viewport_center(page)
        page.mouse.move(cx, cy)
        page.keyboard.down("Space")
        wait_space(page, True)
        space = space_state(page)
        assert space["cursor"] == "grabbing" and space["active"] == ["pan"], space
        assert page.evaluate("getComputedStyle(document.querySelector('#overlay .ann')).pointerEvents") == "none"
        assert page.locator("#hoverTag").is_hidden()
        x, y = assert_space_glide(page, "Studio Space")
        before = world_position(page)
        page.mouse.down()
        page.mouse.move(x + 50, y + 40, steps=5)
        assert_delta(before, world_position(page), 50, 40, "Space+drag")
        page.mouse.up()
        after_drag = world_position(page)
        page.mouse.move(x + 60, y + 50, steps=2)
        page.wait_for_timeout(30)
        assert_delta(after_drag, world_position(page), 10, 10, "glide after Space+drag re-anchors")
        assert overlay_state(page)["anns"] == 3
        shot(page, "03_desktop_1440_en_space_pan_active.png")
        page.keyboard.up("Space")
        wait_space(page, False)
        space = space_state(page)
        assert space["active"] == ["smart"] and space["cursor"] != "grabbing", space
        released = world_position(page)
        page.mouse.move(x - 40, y - 40, steps=4)
        page.wait_for_timeout(30)
        assert_delta(released, world_position(page), 0, 0, "no glide after release")
        # The pan tool stays a tool choice: Space over Pan keeps Pan highlighted after release.
        page.keyboard.press("h")
        page.keyboard.down("Space")
        wait_space(page, True)
        assert space_state(page)["active"] == ["pan"]
        page.keyboard.up("Space")
        wait_space(page, False)
        assert space_state(page)["active"] == ["pan"]
        page.keyboard.press("v")
        # Window blur releases the grip.
        page.keyboard.down("Space")
        wait_space(page, True)
        page.evaluate("() => window.dispatchEvent(new Event('blur'))")
        wait_space(page, False)
        page.keyboard.up("Space")
        print("S1 PASS: Space grips (grabbing cursor, Pan highlighted, overlay inert), glide pans 1:1 with zero first-move jump, Space+drag never double-counts, release / blur restore the tool and stop panning")

        # S2: Space with focus inside the live preview (Interact) relays down / up through the bridge.
        page.locator('[data-live-mode="interact"]').click()
        page.wait_for_function("() => document.querySelector('#viewport').classList.contains('live-interact')")
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        frame.evaluate("""() => {
          window.__e2eSpace = [];
          window.addEventListener('keydown', e => { if (e.key === ' ') window.__e2eSpace.push(e.defaultPrevented); });
        }""")
        frame_click(page, "h1")
        assert page.evaluate("document.activeElement.id") == "liveFrame"
        scroll_before = frame.evaluate("() => [scrollX, scrollY]")
        cx, cy = viewport_center(page)
        page.mouse.move(cx, cy)
        page.keyboard.down("Space")
        wait_space(page, True)
        space = space_state(page)
        assert space["cursor"] == "grabbing" and space["active"] == ["pan"], space
        assert frame.evaluate("() => window.__e2eSpace") == [True]
        hit = page.evaluate("([x, y]) => document.elementFromPoint(x, y).id", [cx, cy])
        assert hit != "liveFrame", hit
        assert_space_glide(page, "preview Space")
        assert page.evaluate("document.activeElement.id") == "liveFrame"
        page.keyboard.up("Space")
        wait_space(page, False)
        assert frame.evaluate("() => [scrollX, scrollY]") == scroll_before
        released = world_position(page)
        page.mouse.move(cx - 30, cy - 30, steps=3)
        page.wait_for_timeout(30)
        assert_delta(released, world_position(page), 0, 0, "no glide after preview release")
        # O inside the preview toggles the canvas markers through the bridge.
        frame_click(page, "h1")
        page.keyboard.press("o")
        page.wait_for_function("() => document.querySelector('#toggleOverlayBtn').getAttribute('aria-pressed') === 'true'")
        assert overlay_state(page)["anns"] == 0
        page.keyboard.press("o")
        page.wait_for_function("() => document.querySelector('#toggleOverlayBtn').getAttribute('aria-pressed') === 'false'")
        # Typing a space into a field inside the preview stays a space.
        frame.evaluate("""() => {
          const input = document.createElement('input');
          input.id = 'e2e-space-input';
          input.style.cssText = 'position:fixed;left:8px;top:8px;z-index:9999;width:160px;height:28px';
          document.body.appendChild(input);
        }""")
        frame_click(page, "#e2e-space-input")
        page.keyboard.type("a b o")
        page.wait_for_timeout(80)
        assert frame.evaluate("() => document.querySelector('#e2e-space-input').value") == "a b o"
        assert not space_state(page)["space"] and overlay_state(page)["pressed"] == "false"
        frame.evaluate("() => document.querySelector('#e2e-space-input').remove()")
        print("S2 PASS: Space inside the focused preview is prevented there, relayed down/up, grips and glides the canvas with focus kept in the preview; O relays; fields inside the preview still type spaces")

        # S3: Space while typing in the popover or with the export modal open never pans.
        page.locator("#cards .card").first.dblclick()
        page.wait_for_function("() => document.activeElement && document.activeElement.id === 'popText'")
        before = world_position(page)
        page.keyboard.down("Space")
        page.mouse.move(cx + 40, cy + 40, steps=3)
        page.keyboard.up("Space")
        page.keyboard.type("x y")
        assert not space_state(page)["space"]
        assert_delta(before, world_position(page), 0, 0, "popover Space")
        assert page.locator("#popText").input_value().endswith(" x y"), page.locator("#popText").input_value()
        page.keyboard.press("Escape")
        page.locator("#popover").wait_for(state="hidden")
        page.locator("#exportBtn").click()
        page.locator("#modal").wait_for(state="visible")
        page.evaluate("() => document.activeElement && document.activeElement.blur()")
        before = world_position(page)
        page.keyboard.down("Space")
        page.mouse.move(cx - 40, cy - 40, steps=3)
        page.keyboard.up("Space")
        assert not space_state(page)["space"]
        assert_delta(before, world_position(page), 0, 0, "modal Space")
        page.keyboard.press("o")
        assert overlay_state(page)["pressed"] == "false"
        page.locator("#modalClose").click()
        print("S3 PASS: Space types in the popover, and neither Space nor O act while the export modal is open")

        # JA, hidden, live preview at 1440.
        page.locator('[data-lang="ja"]').click()
        page.locator("#toggleOverlayBtn").click()
        state = overlay_state(page)
        assert state["title"] == "キャンバス上の修正指示を表示 (O)" == state["label"] and state["pressed"] == "true", state
        page.locator("#toggleOverlayBtn").click()
        assert overlay_state(page)["title"] == "キャンバス上の修正指示を隠す (O)"
        page.locator("#toggleOverlayBtn").click()
        page.keyboard.press("0")
        page.mouse.move(5, 5)
        page.wait_for_timeout(120)
        shot(page, "04_desktop_1440_ja_hidden_live.png")
        page.locator("#toggleOverlayBtn").click()

        # R: the toggle fits every topbar, EN and JA, and stays clickable.
        sizes = [(1440, 900, None), (1025, 800, "05_laptop_1025_ja.png"), (820, 1024, "06_tablet_820_en.png"), (390, 844, "07_mobile_390_ja.png")]
        for width, height, name in sizes:
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_timeout(260)
            for lang in ("en", "ja"):
                page.locator(f'[data-lang="{lang}"]').click()
                page.wait_for_timeout(60)
                label = f"{width}x{height} {lang}"
                layout = assert_topbar_fits(page, label)
                if width == 390:
                    assert layout["height"] <= 52, (label, layout["height"])
                assert_canvas_hint_fits(page, label)
                if width == 390:
                    fit = assert_viewport_preset_fits(page, label)
                    if lang == "ja":
                        assert fit["text"] == "デスクトップ 1440×900", (label, fit)
                page.locator("#toggleOverlayBtn").click()
                assert overlay_state(page)["pressed"] == "true", label
                assert overlay_state(page)["anns"] == 0, label
                page.locator("#toggleOverlayBtn").click()
                assert overlay_state(page)["pressed"] == "false", label
            want = None if name is None else ("ja" if "_ja" in name else "en")
            if want:
                page.locator(f'[data-lang="{want}"]').click()
                page.keyboard.press("0")
                page.mouse.move(2, height - 2)
                page.wait_for_timeout(160)
                shot(page, name)
        page.locator('[data-lang="en"]').click()
        page.set_viewport_size({"width": 1440, "height": 900})
        assert not errors, errors
        print("V5 PASS: #toggleOverlayBtn visible, clickable and inside a non-overflowing, collision-free topbar at 1440 / 1025 / 820 / 390 in EN and JA (390 topbar <= 52px); canvas hint wraps inside #stage at every width; 390 viewport preset shows \"デスクトップ 1440×900\" in full with no live-bar overflow")
    finally:
        page.close()
        stop_studio(proc, output)

    # The same Space relay and toggle inside the opaque --build-static srcdoc on file://.
    static_dir = tempfile.TemporaryDirectory(prefix="ui-fixer-v022-static-")
    static_path = Path(static_dir.name) / "dashboard.html"
    subprocess.run([RUNTIME, CLI, "--html", "examples/demo/01_dashboard.html", "--build-static", str(static_path)], cwd=ROOT, check=True, capture_output=True, text=True)
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = attach_error_checks(page)
    try:
        page.goto(static_path.as_uri(), wait_until="load")
        frame = wait_bridge(page)
        assert page.locator("#liveFrame").get_attribute("sandbox") == "allow-scripts"
        wait_frame_settled(page)
        click_live_element(page, ".primary-button")
        page.locator('[data-live-mode="interact"]').click()
        # The out-of-process srcdoc frame takes pointer events again only after the next compositor frame.
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        frame_click(page, "h1")
        assert page.evaluate("document.activeElement.id") == "liveFrame"
        assert page.locator("#popover").is_hidden() and overlay_state(page)["cards"] == 1
        page.keyboard.press("o")
        page.wait_for_function("() => document.querySelector('#toggleOverlayBtn').getAttribute('aria-pressed') === 'true'")
        state = overlay_state(page)
        assert state["anns"] == 0 and state["cards"] == 1, state
        markdown = export_markdown(page)
        assert markdown.count("- Selector:") == 1, markdown
        page.locator("#modalClose").click()
        frame_click(page, "h1")
        cx, cy = viewport_center(page)
        page.mouse.move(cx, cy)
        page.keyboard.down("Space")
        wait_space(page, True)
        assert space_state(page)["cursor"] == "grabbing"
        assert_space_glide(page, "static preview Space")
        page.keyboard.up("Space")
        wait_space(page, False)
        # A card click peeks only that marker; I inside the preview (bridge) ends the peek, hidden mode stays.
        page.locator("#cards .card").first.click()
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 1 and state["cards"] == 1, state
        focus_studio(page)
        page.keyboard.press("0")
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        frame_click(page, "h1")
        assert page.evaluate("document.activeElement.id") == "liveFrame"
        page.keyboard.press("i")
        page.wait_for_function("() => document.querySelectorAll('#overlay .ann').length === 0")
        assert overlay_state(page)["pressed"] == "true"
        # Adding and saving a new annotation keeps the hidden state.
        start_live_annotation(page, ".date-button")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 1 and state["cards"] == 2, state
        page.locator("#popText").fill("Date picker label")
        page.locator("#popSave").click()
        page.locator("#popover").wait_for(state="hidden")
        state = overlay_state(page)
        assert state["pressed"] == "true" and state["anns"] == 0 and state["cards"] == 2, state
        markdown = export_markdown(page)
        assert markdown.count("- Selector:") == 2, markdown
        page.locator("#modalClose").click()
        page.locator("#toggleOverlayBtn").click()
        state = overlay_state(page)
        assert state["pressed"] == "false" and state["anns"] == 2 and state["cards"] == 2, state
        assert not errors, errors
        print("S4 PASS: --build-static file:// srcdoc relays Space, O and I through the wildcard-origin bridge; hidden markers still export; a card click peeks one marker and a new annotation is added and saved without leaving hidden mode")
    finally:
        page.close()
        static_dir.cleanup()


def run_e2e():
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, executable_path=CHROME)

        # R3: local HTML prototype and live DOM annotation.
        proc, url, output = start_studio(["--html", "examples/demo/01_dashboard.html"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            frame = wait_bridge(page)
            assert page.locator('[data-live-mode="interact"]').get_attribute("class").find("active") >= 0
            assert page.evaluate("window.__UI_FIXER__.token") is None
            config = page.evaluate("({studio: window.__UI_FIXER__.studioOrigin, preview: window.__UI_FIXER__.previewOrigin})")
            assert config["studio"] == url.rstrip("/"), config
            assert config["preview"] != config["studio"] and config["preview"].startswith("http://127.0.0.1:"), config
            assert frame.evaluate("() => origin") == config["preview"]
            assert page.locator("#liveFrame").get_attribute("sandbox") == "allow-scripts allow-same-origin allow-forms allow-popups"
            # The preview is another origin: it cannot read the Studio DOM, the token, or Studio responses.
            probe = frame.evaluate("""async studio => {
              const result = {};
              try { result.parentDocument = String(window.parent.document.documentElement.innerHTML.length); }
              catch (error) { result.parentDocument = error.name; }
              try { result.parentConfig = String(window.parent.__UI_FIXER__); }
              catch (error) { result.parentConfig = error.name; }
              try { await fetch(studio + '/'); result.corsFetch = 'readable'; }
              catch (error) { result.corsFetch = error.name; }
              try { await fetch(studio + '/', {mode: 'no-cors'}); result.noCorsFetch = 'opaque-response'; }
              catch (error) { result.noCorsFetch = error.name; }
              try { await fetch(studio + '/api/screens'); result.screens = 'readable'; }
              catch (error) { result.screens = error.name; }
              const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
              for (const path of ['/api/upload', '/api/export']) {
                try {
                  await fetch(studio + path, {method: 'POST', mode: 'no-cors', headers: {'content-type': 'text/plain'},
                    body: JSON.stringify({name: 'x.png', dataUrl: png, annotations: []})});
                } catch (error) {}
              }
              result.tokenInPreview = /[0-9a-f]{32}/.test(document.documentElement.outerHTML);
              return result;
            }""", config["studio"])
            assert probe["parentDocument"] == "SecurityError", probe
            assert probe["parentConfig"] == "SecurityError", probe
            assert probe["corsFetch"] == "TypeError", probe
            assert probe["noCorsFetch"] == "TypeError", probe
            assert probe["screens"] == "TypeError", probe
            assert probe["tokenInPreview"] is False, probe
            out_dir = Path(output.name)
            uploads = out_dir / "uploads"
            assert not uploads.exists() or not any(uploads.iterdir()), list(uploads.iterdir())
            assert not (out_dir / "feedback.json").exists() and not (out_dir / "rounds").exists()
            for path in ("/", "/api/screens"):
                try:
                    request = urllib.request.Request(config["studio"] + path, headers={"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors"})
                    urllib.request.urlopen(request)
                    raise AssertionError(f"cross-site GET {path} should be refused")
                except urllib.error.HTTPError as error:
                    assert error.code == 403, (path, error.code)
            # The probe deliberately triggered CORS/CORP/403 console errors; anything after must be clean.
            page.wait_for_timeout(100)
            errors.clear()
            frame.evaluate("""() => {
              const button = document.querySelector('.primary-button');
              button.addEventListener('click', () => button.setAttribute('data-e2e-clicked', 'yes'));
            }""")
            page.frame_locator("#liveFrame").locator(".primary-button").click()
            assert page.frame_locator("#liveFrame").locator(".primary-button").get_attribute("data-e2e-clicked") == "yes"
            # Focus is inside the preview, so A/I reach the Studio through the bridge.
            page.keyboard.press("a")
            page.wait_for_function("() => document.querySelector('[data-live-mode=\"annotate\"]').classList.contains('active')")
            page.keyboard.press("i")
            page.wait_for_function("() => document.querySelector('[data-live-mode=\"interact\"]').classList.contains('active')")
            click_live_element(page, ".primary-button")
            markdown = export_markdown(page)
            assert "- Selector:" in markdown and "button" in markdown
            assert not errors, errors
            print("R3 PASS: 2-origin boundary (no parent DOM/token/fetch/POST from preview), local HTML, interact/annotate, cross-origin snap export; 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)

        run_motion_review_e2e(browser)
        run_wheel_pan_e2e(browser)
        run_optical_polish_e2e(browser)
        run_persistence_e2e(browser)
        run_full_page_e2e(browser)
        run_echo_discrimination_e2e(browser)
        run_b9_e2e(browser)
        run_b10_b11_e2e(browser)
        run_panels_e2e(browser)
        run_v022_ux_e2e(browser)
        if RUNTIME != "bun":
            run_bun_smoke_e2e(browser)

        # R4: loopback proxy, same-origin POST, route navigation, and redirect block.
        upstream = start_upstream()
        proc, url, output = start_studio(["--url", f"http://127.0.0.1:{upstream.server_port}"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(url, wait_until="load")
            wait_bridge(page)
            preview_origin = page.evaluate("window.__UI_FIXER__.previewOrigin")
            frame = page.frame_locator("#liveFrame")
            frame.locator("#api-result").get_by_text(re.compile("POST:ping;ORIGIN:http://127.0.0.1:")).wait_for()
            assert page.locator("#liveFrame").evaluate("(f) => new URL(f.src).origin") == preview_origin
            assert page.locator("#liveFrame").evaluate("(f) => new URL(f.src).pathname") == "/"
            # The X-Frame-Options/frame-ancestors of the upstream are replaced, and the bridge is injected.
            with urllib.request.urlopen(preview_origin + "/") as response:
                assert response.headers.get("X-Frame-Options") is None
                csp = response.headers.get("Content-Security-Policy") or ""
                assert "frame-ancestors 'none'" not in csp and url.rstrip("/") in csp, csp
                assert b"__ui-fixer-bridge__.js" in response.read()
            # SPA navigation inside the preview is reported back over postMessage.
            live_frame(page).evaluate("() => history.pushState({}, '', '/spa-route?tab=1')")
            page.wait_for_function("() => document.querySelector('#routeInput').value === '/spa-route?tab=1'")
            page.locator("#routeInput").fill("/page2")
            page.locator("#routeInput").press("Enter")
            frame.get_by_role("heading", name="Live page two").wait_for()
            page.wait_for_function("() => document.querySelector('#routeInput').value === '/page2'")
            for unsafe_route in ("//evil.example/foo", "/\\evil.example/foo"):
                page.locator("#routeInput").fill(unsafe_route)
                page.locator("#routeInput").press("Enter")
                page.wait_for_timeout(40)
                route_origin = page.locator("#liveFrame").evaluate("(f) => new URL(f.src).origin")
                route_path = page.locator("#liveFrame").evaluate("(f) => new URL(f.src).pathname")
                assert route_origin == preview_origin and route_path == "/page2", (route_origin, route_path)
            page.locator("#routeInput").fill("/page2")
            page.locator("#routeInput").press("Enter")
            page.wait_for_function("() => document.querySelector('#routeInput').value === '/page2'")
            try:
                urllib.request.urlopen(preview_origin + "/redirect")
                raise AssertionError("external redirect should have been rejected")
            except urllib.error.HTTPError as error:
                assert error.code == 403
                assert b"upstream redirect outside loopback target blocked" in error.read()
            click_live_element(page, "#save-target")
            markdown = export_markdown(page)
            assert "- Route: /page2" in markdown
            assert "- Selector:" in markdown
            assert not errors, errors
            print("R4 PASS: preview-origin proxy assets/POST/route, pushState sync, XFO/CSP rewrite, external redirect blocked, route+selector export; 0 browser errors")
        finally:
            page.close()
            stop_studio(proc, output)
            upstream.shutdown()
            upstream.server_close()

        # R5 and R6: static srcdoc, file://, responsive EN/JA, and PNG compatibility.
        static_path = ROOT / "tests" / "prototype-static.html"
        subprocess.run(
            [RUNTIME, CLI, "--html", "examples/demo/01_dashboard.html", "--build-static", str(static_path)],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        assert str(ROOT) not in static_path.read_text(encoding="utf-8")
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        errors = attach_error_checks(page)
        try:
            page.goto(static_path.as_uri(), wait_until="load")
            wait_bridge(page)
            assert page.locator("#liveFrame").get_attribute("sandbox") == "allow-scripts"
            click_live_element(page, ".primary-button")
            markdown = export_markdown(page)
            assert "- Selector:" in markdown
            assert not errors, errors
            print("R5 PASS: file:// static HTML srcdoc, annotation and export; 0 browser errors")
            page.locator("#modalClose").click()
            assert_live_annotation_alignment(page, ".primary-button")

            alignments = [
                (820, 1180, "820x1180", ".date-button"),
                (390, 844, "390x844", "h1"),
            ]
            for width, height, preset, selector in alignments:
                page.set_viewport_size({"width": width, "height": height})
                page.locator("#viewportPreset").select_option(preset)
                page.wait_for_timeout(100)
                wait_frame_settled(page)
                click_live_element(page, selector)
                assert_live_annotation_alignment(page, selector)
            print("R6 PASS: overlay annotations align to live target within 2px at Desktop, Tablet, and Phone")

            dimensions = [(1440, 900), (1280, 800), (1040, 760), (820, 1180), (390, 844), (375, 667)]
            stable_selectors = [
                ".brand",
                ".toolbar:not(.compact)",
                ".toolbar.compact:not(.zoom)",
                ".toolbar.zoom",
                ".lang-toggle",
                ".drawer-toggle",
                ".live-bar",
                ".live-mode",
                ".viewport-control",
                "#liveHeightMode",
                ".live-height-button",
                ".motion-control",
                "#motionFreeze",
                ".route-control",
                ".route-control > span",
                "#routeInput",
                "#liveReload",
                ".viewport",
                ".panel .seg",
            ]
            for width, height in dimensions:
                page.set_viewport_size({"width": width, "height": height})
                page.wait_for_timeout(260)
                page.locator('[data-lang="en"]').click()
                page.wait_for_timeout(50)
                english = page.evaluate("""selectors => ({
                  boxes: selectors.flatMap(selector => Array.from(document.querySelectorAll(selector), element => {
                    const r = element.getBoundingClientRect();
                    return {selector, x: r.x, y: r.y, width: r.width, height: r.height};
                  })),
                  overflow: document.documentElement.scrollWidth - window.innerWidth,
                  top: [document.querySelector('.topbar').scrollWidth, document.querySelector('.topbar').clientWidth],
                  live: [
                    document.querySelector('.live-bar').scrollWidth,
                    document.querySelector('.live-bar').clientWidth,
                    document.querySelector('.live-bar').scrollHeight,
                    document.querySelector('.live-bar').clientHeight
                  ]
                })""", stable_selectors)
                page.locator('[data-lang="ja"]').click()
                page.wait_for_timeout(50)
                japanese = page.evaluate("""selectors => ({
                  boxes: selectors.flatMap(selector => Array.from(document.querySelectorAll(selector), element => {
                    const r = element.getBoundingClientRect();
                    return {selector, x: r.x, y: r.y, width: r.width, height: r.height};
                  })),
                  overflow: document.documentElement.scrollWidth - window.innerWidth,
                  top: [document.querySelector('.topbar').scrollWidth, document.querySelector('.topbar').clientWidth],
                  live: [
                    document.querySelector('.live-bar').scrollWidth,
                    document.querySelector('.live-bar').clientWidth,
                    document.querySelector('.live-bar').scrollHeight,
                    document.querySelector('.live-bar').clientHeight
                  ]
                })""", stable_selectors)
                assert len(english["boxes"]) == len(japanese["boxes"]), (width, height, english, japanese)
                for en_box, ja_box in zip(english["boxes"], japanese["boxes"]):
                    for dimension in ("x", "y", "width", "height"):
                        assert abs(en_box[dimension] - ja_box[dimension]) <= 1, (width, height, en_box, ja_box)
                for language, sizes in (("en", english), ("ja", japanese)):
                    assert sizes["overflow"] <= 0, (language, width, height, sizes)
                    assert sizes["top"][0] <= sizes["top"][1], (language, width, height, sizes)
                    assert sizes["live"][0] <= sizes["live"][1], (language, width, height, sizes)
                    assert sizes["live"][2] <= sizes["live"][3], (language, width, height, sizes)

            page.set_viewport_size({"width": 1440, "height": 900})
            for language, expected_freeze, expected_resume in (
                ("en", "Freeze", "Resume"),
                ("ja", "一時停止", "再開"),
            ):
                page.locator(f'[data-lang="{language}"]').click()
                for expected_label in (expected_resume, expected_freeze):
                    before = page.evaluate("""() => ["#motionFreeze", ".route-control", "#liveReload"].map(selector => {
                      const r = document.querySelector(selector).getBoundingClientRect();
                      return {x: r.x, y: r.y, width: r.width, height: r.height};
                    })""")
                    page.locator("#motionFreeze").click()
                    page.wait_for_function(
                        "expected => document.querySelector('#motionFreeze').innerText.startsWith(expected)",
                        arg=expected_label,
                    )
                    after = page.evaluate("""() => ["#motionFreeze", ".route-control", "#liveReload"].map(selector => {
                      const r = document.querySelector(selector).getBoundingClientRect();
                      return {x: r.x, y: r.y, width: r.width, height: r.height};
                    })""")
                    for before_box, after_box in zip(before, after):
                        for dimension in ("x", "y", "width", "height"):
                            assert abs(before_box[dimension] - after_box[dimension]) <= 1, (language, expected_label, before_box, after_box)
                assert page.locator("#motionFreeze").inner_text().startswith(expected_freeze)
            assert not errors, errors
            print("R6 PASS: EN/JA control bounds, Freeze/Resume bounds, no horizontal overflow across all six viewports; 0 browser errors")
            page.close()

            proc, url, output = start_studio(["--dir", "examples/demo"])
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            errors = attach_error_checks(page)
            try:
                page.goto(url, wait_until="load")
                page.locator("#shot").wait_for(state="visible")
                page.wait_for_function("() => document.querySelector('#shot').naturalWidth > 0")
                assert page.locator("#liveBar").is_hidden()
                click_image_element(page)
                markdown = export_markdown(page)
                assert "Annotated image:" in markdown
                assert "- Crop:" in markdown
                assert not errors, errors
                print("R6 PASS: existing PNG + elements.json snapping, PNG baking, and crop export")
            finally:
                page.close()
                stop_studio(proc, output)
        finally:
            if not page.is_closed():
                page.close()
            if static_path.exists():
                static_path.unlink()
        browser.close()


if __name__ == "__main__":
    run_e2e()
