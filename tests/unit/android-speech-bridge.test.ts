import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { SpeechCtor } from "../../src/client/speech";
import { installMiniDom, MiniElement, type InstalledDom } from "./helpers/mini-dom";

let dom: InstalledDom;
let speech: typeof import("../../src/client/speech");
let i18n: typeof import("../../src/client/i18n");

type AndroidWindow = typeof globalThis & {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
  SwipedeckAndroid?: {
    isVoiceAvailable?: () => boolean;
    startVoice?: (lang: string) => void;
    stopVoice?: () => void;
    setThemeMode?: (isDark: boolean) => void;
  };
  __swipedeckAndroidVoiceResult?: (text: string) => void;
  __swipedeckAndroidVoiceError?: (code: string) => void;
  __swipedeckAndroidVoiceEnd?: () => void;
};

function makeControls() {
  const mk = (tag: string) => document.createElement(tag) as unknown as MiniElement;
  return {
    btn: mk("button") as unknown as HTMLButtonElement,
    statusEl: mk("span") as unknown as HTMLElement,
    textEl: mk("span") as unknown as HTMLElement,
    inputEl: mk("textarea") as unknown as HTMLTextAreaElement,
  };
}

beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  i18n = await import("../../src/client/i18n");
  speech = await import("../../src/client/speech");
});

afterAll(() => dom.restore());

afterEach(() => {
  const w = window as unknown as AndroidWindow;
  delete w.SpeechRecognition;
  delete w.webkitSpeechRecognition;
  delete w.SwipedeckAndroid;
  delete w.__swipedeckAndroidVoiceResult;
  delete w.__swipedeckAndroidVoiceError;
  delete w.__swipedeckAndroidVoiceEnd;
  i18n.resetLocaleForTests();
});

describe("Android native voice bridge (SwipedeckAndroid)", () => {
  test("returns null when neither Web Speech API nor SwipedeckAndroid is available", () => {
    expect(speech.getSpeechCtor(window)).toBeNull();
    const w = window as unknown as AndroidWindow;
    w.SwipedeckAndroid = { isVoiceAvailable: () => false, startVoice: () => {} };
    expect(speech.getSpeechCtor(window)).toBeNull();
  });

  test("prefers Web Speech API when present over SwipedeckAndroid", () => {
    const w = window as unknown as AndroidWindow;
    class FakeWebSpeech {
      lang = "";
      continuous = false;
      interimResults = false;
      onresult = null;
      onerror = null;
      onend = null;
      start() {}
      stop() {}
    }
    w.webkitSpeechRecognition = FakeWebSpeech;
    w.SwipedeckAndroid = { isVoiceAvailable: () => true, startVoice: () => {} };
    expect(speech.getSpeechCtor(window)).toBe(FakeWebSpeech as unknown as SpeechCtor);
  });

  test("binds SpeechController to SwipedeckAndroid for comment and clarify dictation", () => {
    const w = window as unknown as AndroidWindow;
    const started: string[] = [];
    let stopCalls = 0;
    w.SwipedeckAndroid = {
      isVoiceAvailable: () => true,
      startVoice: (lang: string) => started.push(lang),
      stopVoice: () => {
        stopCalls += 1;
      },
    };

    const comment = makeControls();
    comment.inputEl.value = "既存メモ";
    const transcripts: string[] = [];
    const commentCtrl = new speech.SpeechController({
      ...comment,
      getLang: () => "ja-JP",
      onTranscript: (v) => transcripts.push(v),
    });

    expect(commentCtrl.supported).toBe(true);
    expect(commentCtrl.isListening).toBe(false);

    (comment.btn as unknown as MiniElement).click();
    expect(commentCtrl.isListening).toBe(true);
    expect(started).toEqual(["ja-JP"]);

    w.__swipedeckAndroidVoiceResult?.("追加の指示です");
    expect(comment.inputEl.value).toBe("既存メモ 追加の指示です");
    expect(transcripts).toEqual(["既存メモ 追加の指示です"]);
    expect(commentCtrl.isListening).toBe(false);
    // Trailing end callback after result is a safe no-op.
    w.__swipedeckAndroidVoiceEnd?.();
    expect(commentCtrl.isListening).toBe(false);

    // Clarify sheet controller works independently with English locale and error/stop handling.
    const clarify = makeControls();
    const clarifyCtrl = new speech.SpeechController({
      ...clarify,
      getLang: () => "en-US",
    });
    expect(clarifyCtrl.supported).toBe(true);
    (clarify.btn as unknown as MiniElement).click();
    expect(started).toEqual(["ja-JP", "en-US"]);
    expect(clarifyCtrl.isListening).toBe(true);

    w.__swipedeckAndroidVoiceError?.("no-speech");
    expect(clarifyCtrl.isListening).toBe(false);
    expect(clarify.statusEl.textContent).toBe(speech.speechErrorText("no-speech"));

    // Starting then stopping invokes stopVoice() and clears hooks.
    (clarify.btn as unknown as MiniElement).click();
    expect(clarifyCtrl.isListening).toBe(true);
    clarifyCtrl.stop();
    expect(clarifyCtrl.isListening).toBe(false);
    expect(stopCalls).toBe(1);
    expect(w.__swipedeckAndroidVoiceResult).toBeUndefined();
  });

  test("cleans up window globals on synchronous startVoice() throw and allows subsequent start()", () => {
    const w = window as unknown as AndroidWindow;
    let attempts = 0;
    const started: string[] = [];
    w.SwipedeckAndroid = {
      isVoiceAvailable: () => true,
      startVoice: (lang: string) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("bridge boom");
        }
        started.push(lang);
      },
      stopVoice: () => {},
    };

    const controls = makeControls();
    const ctrl = new speech.SpeechController({
      ...controls,
      getLang: () => "ja-JP",
    });

    // First start throws synchronously inside bridge.startVoice; globals must be cleared cleanly.
    (controls.btn as unknown as MiniElement).click();
    expect(ctrl.isListening).toBe(false);
    expect(controls.statusEl.textContent).toContain("bridge boom");
    expect(w.__swipedeckAndroidVoiceResult).toBeUndefined();
    expect(w.__swipedeckAndroidVoiceError).toBeUndefined();
    expect(w.__swipedeckAndroidVoiceEnd).toBeUndefined();

    // Subsequent start() works cleanly and delivers transcript.
    (controls.btn as unknown as MiniElement).click();
    expect(ctrl.isListening).toBe(true);
    expect(started).toEqual(["ja-JP"]);
    expect(typeof w.__swipedeckAndroidVoiceResult).toBe("function");

    w.__swipedeckAndroidVoiceResult?.("再試行成功");
    expect(controls.inputEl.value).toBe("再試行成功");
    expect(ctrl.isListening).toBe(false);
    expect(w.__swipedeckAndroidVoiceResult).toBeUndefined();
    expect(w.__swipedeckAndroidVoiceError).toBeUndefined();
    expect(w.__swipedeckAndroidVoiceEnd).toBeUndefined();
  });
});
