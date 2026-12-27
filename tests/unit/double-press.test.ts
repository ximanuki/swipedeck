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

function fixture(run: (release: number, press: Fire) => void, openAfter = 700) {
  const release = 20;
  const listeners = new Map<string, (e: Press) => void>();
  const globals = {
    window: { addEventListener: listeners.set.bind(listeners) }, Element: Button, MouseEvent: Press, PointerEvent: Press,
    performance: { now: () => release + openAfter },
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
