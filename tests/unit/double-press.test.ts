import { expect, test } from "bun:test";
import { bindDoublePress, endDoublePress, guardDoublePress, shortenDoublePress, undoBarOpened, undoBarReady } from "../../src/client/double-press";
import { remainingTouchGuard } from "../../src/client/toast";

// Drive the capture listeners synchronously, including click sequences that have no intervening down.
class Button {
  constructor(readonly bar = false) {}
  dispatchEvent() {}
  closest(selector: string) { return this.bar && (selector === "#undoToast" || selector.includes(":enabled")) ? this : null; }
  getBoundingClientRect() { return { left: 0, right: 44, top: 0, bottom: 44 }; }
}

class Press {
  isTrusted = true;
  detail = 1;
  pointerType = "touch";
  isPrimary = true;
  pointerId = 1;
  clientX = 10;
  clientY = 10;
  blocked = false;
  constructor(readonly type: string, readonly timeStamp: number, readonly target: Button) {}
  preventDefault() { this.blocked = true; }
  stopImmediatePropagation() {}
}

type Fire = (type: string, at: number, bar?: boolean, distance?: number) => boolean;

function fixture(run: (release: number, press: Fire) => void, openAfter = 700, overrides = {}) {
  const release = 20;
  const listeners = new Map<string, (e: Press) => void>();
  const globals = {
    window: { addEventListener: listeners.set.bind(listeners) }, Element: Button, MouseEvent: Press, PointerEvent: Press,
    performance: { now: () => release + openAfter },
    ...overrides,
  };
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  try {
    for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
    bindDoublePress();
    const button = new Button();
    const press: Fire = (type, at, bar = false, distance = 0) => {
      const event = new Press(type, at, new Button(bar));
      event.clientX += distance;
      listeners.get(type)!(event);
      return event.blocked;
    };
    press("pointerdown", release - 10);
    press("click", release);
    guardDoublePress(new Press("click", release, button) as unknown as Event, button as unknown as Element);
    run(release, press);
  } finally {
    endDoublePress();
    for (const name of Object.keys(globals)) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]!);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

test("each new guard lasts 550 ms, shortening to 280 ms preserves the physical release", () => {
  for (const duration of [280, 550]) {
    fixture((at, press) => {
      if (duration === 280) shortenDoublePress(280);
      expect(press("click", at + duration)).toBe(true);
      expect(undoBarOpened()).toBe(at);
    });
    fixture((at, press) => {
      if (duration === 280) shortenDoublePress(280);
      expect(press("click", at + duration + 1)).toBe(false);
    });
  }
});

test("capture drops queued second and third clicks without guarded pointerdowns", () => {
  fixture((at, press) => {
    undoBarOpened();
    expect(press("click", at + 150, true)).toBe(true);
    expect(press("click", at + 300, true)).toBe(true);
  });
});

test("enabled actions reject pre-open input even after 350 ms and allow a fresh touch after opening", () => {
  for (const before of [true, false]) fixture((at, press) => {
    undoBarOpened();
    undoBarReady();
    const down = before ? at + 600 : performance.now() + 1;
    press("pointerdown", down, true);
    expect(press("click", down + 10, true)).toBe(before);
  });
});

for (const distance of [80, 180]) {
  test(`pre-open tap ${distance}px away is caught on pointerdown even if released after opening`, () => {
    fixture((at, press) => {
      undoBarOpened();
      undoBarReady();
      press("pointerdown", at + 600, true, distance);
      expect(press("pointerup", at + 710, true, distance)).toBe(true);
      expect(press("click", at + 710, true, distance)).toBe(true);
    });
  });

  test(`queued pre-open click ${distance}px away is caught without a guarded pointerdown`, () => {
    fixture((at, press) => {
      undoBarOpened();
      undoBarReady();
      expect(press("click", at + 600, true, distance)).toBe(true);
    });
  });
}

for (const gap of [200, 250]) {
  test(`third tap at ${gap}ms intervals stays in the ignored series after the bar enables`, () => {
    fixture((at, press) => {
      undoBarOpened();
      for (const delay of [gap, gap * 2]) {
        if (delay >= 350) undoBarReady();
        press("pointerdown", at + delay, true);
        expect(press("pointerup", at + delay + 10, true)).toBe(true);
        expect(press("click", at + delay + 10, true)).toBe(true);
      }
    }, 10);
  });
}

test("a fresh enabled bar action at 370 ms has no previous ignored tap", () => {
  fixture((at, press) => {
    undoBarOpened();
    undoBarReady();
    const down = at + 350;
    expect(down).toBeLessThan(400);
    press("pointerdown", down, true);
    expect(press("pointerup", down + 10, true)).toBe(false);
    expect(press("click", down + 10, true)).toBe(false);
  }, 10);
});

test("toast disables actions only for the balance of 350 ms from release, never for swipes", () => {
  expect(remainingTouchGuard(100, 100)).toBe(350);
  expect(remainingTouchGuard(100, 360)).toBe(90);
  expect(remainingTouchGuard(100, 450)).toBe(0);
  expect(remainingTouchGuard(100, 900)).toBe(0);
  expect(remainingTouchGuard(undefined, 100)).toBe(0);
});

// A suppressed down still reaches the button. Its release must cancel the press and drop the click.
function barTap(press: Fire, down: number, distance: number, blocked: boolean) {
  press("pointerdown", down, true, distance);
  expect(press("pointerup", down + 10, true, distance)).toBe(blocked);
  expect(press("click", down + 10, true, distance)).toBe(blocked);
}

// Advance the frame and the task it posts independently, without relying on a real browser clock.
function paintClock() {
  let now = 720;
  const frames: (() => void)[] = [], tasks: (() => void)[] = [];
  const globals = {
    performance: { now: () => now },
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    MessageChannel: class {
      port1 = { onmessage: () => {}, close() {} };
      port2 = { postMessage: () => tasks.push(this.port1.onmessage), close() {} };
    },
  };
  return {
    globals,
    frame(at: number) { now = at; frames.shift()!(); },
    paint(at: number) { now = at; tasks.shift()!(); },
  };
}

test("bar input stays blocked through the first frame, including delayed delivery after paint", () => {
  const clock = paintClock();
  fixture((_, press) => {
    undoBarOpened();
    undoBarReady();
    barTap(press, 750, 120, true);
    clock.frame(800);
    expect(press("click", 1250, true, 180)).toBe(true);
    clock.paint(1600);
    barTap(press, 1300, 120, true);
    expect(press("click", 1350, true, 180)).toBe(true);
    barTap(press, 1601, 0, false);
  }, 700, clock.globals);
});

test("a superseded bar's post-frame task cannot open the next bar", () => {
  const clock = paintClock();
  fixture((_, press) => {
    endDoublePress();
    undoBarOpened();
    clock.frame(730);
    undoBarOpened();
    clock.paint(740);
    barTap(press, 750, 120, true);
    clock.frame(770);
    clock.paint(780);
    barTap(press, 781, 0, false);
  }, 700, clock.globals);
});

test("a ready button accepts the first intentional tap after the frame, including the timer fallback", () => {
  for (const channel of [true, false]) {
    const clock = paintClock();
    let timer!: () => void;
    const fallback = { MessageChannel: undefined, setTimeout: (fn: () => void) => { timer = fn; } };
    fixture((_, press) => {
      undoBarOpened();
      undoBarReady();
      clock.frame(730);
      if (channel) clock.paint(740);
      else timer();
      barTap(press, 741, 0, false);
    }, 700, channel ? clock.globals : { ...clock.globals, ...fallback });
  }
});

test("a press starting off the bar before opening cannot click it after release", () => {
  fixture((at, press) => {
    press("pointerdown", at + 600, false, 120);
    undoBarOpened();
    expect(press("pointerup", at + 720)).toBe(false);
    expect(press("click", at + 720, true, 120)).toBe(true);
    expect(press("click", at + 730, true, 0)).toBe(false);
    barTap(press, at + 1150, 120, false);
  });
});

test("a canceled press leaves neither a stale down nor a click to drop", () => {
  for (const suspect of [false, true]) fixture((at, press) => {
    press("pointerdown", at + 100, false, suspect ? 0 : 120);
    press("pointercancel", at + 120);
    undoBarOpened();
    expect(press("click", at + 720, true, 120)).toBe(false);
  });
});

test("a swipe has no button guard but blocks a queued bar tap and its same-spot series", () => {
  fixture((at, press) => {
    endDoublePress();
    expect(undoBarOpened()).toBeUndefined();
    barTap(press, at + 600, 120, true);
    barTap(press, at + 900, 120, true);
    barTap(press, at + 1300, 120, true);
    barTap(press, at + 1701, 120, false);
  });
});

test("a guardless click queued before opening starts a series only at its own spot", () => {
  fixture((at, press) => {
    endDoublePress();
    undoBarOpened();
    expect(press("click", at + 600, true, 120)).toBe(true);
    barTap(press, at + 800, 168, true);
    barTap(press, at + 900, 30, false);
  });
});

test("the first tap after a swipe works immediately, even on a fresh clock or a new bar", () => {
  fixture((at, press) => {
    endDoublePress();
    undoBarOpened();
    barTap(press, at + 10, 0, false);
  }, 10);
  fixture((at, press) => {
    endDoublePress();
    undoBarOpened();
    expect(press("click", at + 90, true)).toBe(true);
    undoBarOpened();
    barTap(press, at + 101, 0, false);
  }, 100);
});

test("pressing elsewhere after Confirm cannot erase the bar opening time", () => {
  fixture((at, press) => {
    undoBarOpened();
    press("pointerdown", at + 200, false, 180);
    expect(press("click", at + 210, false, 180)).toBe(false);
    barTap(press, at + 400, 100, true);
  });
});

for (const clickOnly of [false, true]) {
  test(`far pre-open ${clickOnly ? "click" : "tap"} anchors a follow-up 300 ms later`, () => {
    fixture((at, press) => {
      undoBarOpened();
      undoBarReady();
      if (clickOnly) expect(press("click", at + 570, true, 120)).toBe(true);
      else barTap(press, at + 570, 120, true);
      barTap(press, at + 870, 120, true);
    });
  });
}

test("a far tap on the disabled bar at 200 ms blocks a repeat at 380 ms without a stall", () => {
  fixture((at, press) => {
    undoBarOpened();
    // Disabled controls may deliver pointer events without a click.
    press("pointerdown", at + 200, true, 120);
    expect(press("pointerup", at + 210, true, 120)).toBe(true);
    undoBarReady();
    barTap(press, at + 380, 120, true);
    barTap(press, at + 781, 120, false);
  }, 10);
});
