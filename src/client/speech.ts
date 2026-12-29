// Reusable Web Speech API dictation controller (comment drawer now, clarify sheet in Wave 3).
// Language comes from getLang() (the UI locale via speechLang()), never a hard-coded tag.
// Status / button copy is plain text (textContent) from the i18n dictionary.

import { hasKey, t } from "./i18n";

interface SpeechResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechResultLike>;
}
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  /** Drops pending results immediately (preferred over stop() when the session is discarded). */
  abort?(): void;
}
export type SpeechCtor = new () => SpeechRecognitionLike;

export interface SwipedeckAndroidBridge {
  isVoiceAvailable?: () => boolean;
  startVoice?: (lang: string) => void;
  stopVoice?: () => void;
  setThemeMode?: (isDark: boolean) => void;
}

interface AndroidVoiceWindow {
  SpeechRecognition?: SpeechCtor;
  webkitSpeechRecognition?: SpeechCtor;
  SwipedeckAndroid?: SwipedeckAndroidBridge;
  __swipedeckAndroidVoiceResult?: (text: string) => void;
  __swipedeckAndroidVoiceError?: (code: string) => void;
  __swipedeckAndroidVoiceEnd?: () => void;
}

function getAndroidVoiceBridge(w: unknown): SwipedeckAndroidBridge | null {
  const g = w as AndroidVoiceWindow | undefined;
  const bridge = g?.SwipedeckAndroid;
  if (!bridge || typeof bridge.startVoice !== "function") return null;
  try {
    return bridge.isVoiceAvailable?.() === true ? bridge : null;
  } catch {
    return null;
  }
}

function createAndroidSpeechCtor(w: AndroidVoiceWindow, bridge: SwipedeckAndroidBridge): SpeechCtor {
  return class AndroidSpeechRecognition implements SpeechRecognitionLike {
    lang = "ja-JP";
    continuous = false;
    interimResults = false;
    onresult: ((e: SpeechEventLike) => void) | null = null;
    onerror: ((e: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    private active = false;

    private cleanup(): void {
      this.active = false;
      if (w.__swipedeckAndroidVoiceResult === this.handleResult) delete w.__swipedeckAndroidVoiceResult;
      if (w.__swipedeckAndroidVoiceError === this.handleError) delete w.__swipedeckAndroidVoiceError;
      if (w.__swipedeckAndroidVoiceEnd === this.handleEnd) delete w.__swipedeckAndroidVoiceEnd;
    }

    private finish(): void {
      if (!this.active) return;
      this.cleanup();
      this.onend?.();
    }

    private readonly handleResult = (text: string): void => {
      if (!this.active) return;
      const transcript = typeof text === "string" ? text : "";
      if (transcript) {
        this.onresult?.({
          resultIndex: 0,
          results: {
            length: 1,
            0: { isFinal: true, 0: { transcript } },
          },
        });
      }
      this.finish();
    };

    private readonly handleError = (code: string): void => {
      if (!this.active) return;
      const errCode = typeof code === "string" && code ? code : "aborted";
      this.onerror?.({ error: errCode });
      this.finish();
    };

    private readonly handleEnd = (): void => {
      this.finish();
    };

    start(): void {
      this.active = true;
      w.__swipedeckAndroidVoiceResult = this.handleResult;
      w.__swipedeckAndroidVoiceError = this.handleError;
      w.__swipedeckAndroidVoiceEnd = this.handleEnd;
      try {
        bridge.startVoice?.(this.lang);
      } catch (err) {
        this.cleanup();
        throw err;
      }
    }

    stop(): void {
      const wasActive = this.active;
      this.finish();
      if (wasActive) {
        try {
          bridge.stopVoice?.();
        } catch {
          /* native bridge already idle */
        }
      }
    }
  };
}

export function getSpeechCtor(w: unknown = typeof window === "undefined" ? undefined : window): SpeechCtor | null {
  const g = w as AndroidVoiceWindow | undefined;
  const webCtor = g?.SpeechRecognition ?? g?.webkitSpeechRecognition ?? null;
  if (webCtor) return webCtor;
  const androidBridge = getAndroidVoiceBridge(g);
  return g && androidBridge ? createAndroidSpeechCtor(g, androidBridge) : null;
}

/** Localized message for a SpeechRecognition error code. */
export function speechErrorText(code: string): string {
  const key = `voice.err.${code}`;
  return hasKey(key) ? t(key) : t("voice.error", { code });
}

export interface SpeechControllerOptions {
  btn: HTMLButtonElement;
  statusEl: HTMLElement;
  /** Label span inside the button. */
  textEl: HTMLElement;
  /** The field dictation appends to (its current value is kept as the prefix). */
  inputEl: HTMLInputElement | HTMLTextAreaElement;
  getLang: () => string;
  /** Called after every interim / final result with the full field value. */
  onTranscript?: (value: string) => void;
  onUnavailable?: () => void;
  /** Injectable recognizer constructor (tests); defaults to the browser's. */
  ctor?: SpeechCtor | null;
}

export class SpeechController {
  readonly supported: boolean;
  private rec: SpeechRecognitionLike | null = null;
  private listening = false;
  private baseText = "";
  private readonly ctor: SpeechCtor | null;

  constructor(private o: SpeechControllerOptions) {
    this.ctor = o.ctor !== undefined ? o.ctor : getSpeechCtor();
    this.supported = this.ctor !== null;
    o.btn.addEventListener("click", () => this.toggle());
    this.refreshIdle();
  }

  get isListening(): boolean {
    return this.listening;
  }

  /** Resets the idle copy (e.g. after a locale change or when a sheet opens). */
  refreshIdle(): void {
    if (this.listening) return;
    if (!this.supported) {
      this.o.btn.classList.add("unsupported");
      this.o.btn.setAttribute("aria-label", t("voice.unsupportedAria"));
      this.o.textEl.textContent = t("voice.unsupportedLabel");
      this.o.statusEl.textContent = t("voice.unsupported");
      return;
    }
    this.o.textEl.textContent = t("voice.label");
    this.o.btn.setAttribute("aria-label", t("voice.ariaStart"));
    this.o.statusEl.textContent = t("voice.idle");
    this.o.statusEl.dataset.state = "idle";
  }

  private setListening(on: boolean): void {
    this.listening = on;
    this.o.statusEl.dataset.state = on ? "listening" : "idle";
    this.o.btn.setAttribute("aria-pressed", String(on));
    this.o.textEl.textContent = on ? t("voice.listening") : this.supported ? t("voice.label") : t("voice.unsupportedLabel");
    this.o.btn.setAttribute("aria-label", on ? t("voice.ariaStop") : t("voice.ariaStart"));
  }

  toggle(): void {
    if (!this.supported || !this.ctor) {
      this.o.statusEl.textContent = t("voice.unsupported");
      this.o.inputEl.focus();
      return;
    }
    if (this.listening) {
      this.stop();
      return;
    }
    try {
      const rec = new this.ctor();
      rec.lang = this.o.getLang();
      rec.continuous = true;
      rec.interimResults = true;
      const cur = this.o.inputEl.value;
      this.baseText = cur ? cur.replace(/\s*$/, "") + " " : "";
      // Every handler belongs to THIS session: a late event from a stopped / replaced recognizer
      // (drawer closed, target switched, new session started) never writes into the field.
      rec.onresult = (e) => {
        if (this.rec !== rec) return;
        let finalText = "";
        let interim = "";
        for (let i = 0; i < e.results.length; i++) {
          const r = e.results[i]!;
          if (r.isFinal) finalText += r[0].transcript;
          else interim += r[0].transcript;
        }
        this.o.inputEl.value = this.baseText + finalText + interim;
        this.o.onTranscript?.(this.o.inputEl.value);
      };
      rec.onerror = (e) => {
        if (this.rec !== rec) return;
        if (["not-allowed", "service-not-allowed", "audio-capture", "language-not-supported"].includes(e.error) && this.o.onUnavailable) {
          this.stop();
          this.o.onUnavailable();
          return;
        }
        this.o.statusEl.textContent = speechErrorText(e.error);
        this.setListening(false);
        this.o.statusEl.dataset.state = "error";
      };
      rec.onend = () => {
        if (this.rec !== rec) return;
        this.rec = null;
        if (this.listening) this.setListening(false);
      };
      this.rec = rec;
      rec.start();
      if (this.rec !== rec) return;
      this.setListening(true);
      this.o.statusEl.textContent = t("voice.speak");
    } catch (e) {
      this.rec = null;
      this.o.onUnavailable?.();
      this.o.statusEl.textContent = t("voice.cannotStart", { msg: (e as Error).message });
      this.setListening(false);
      this.o.statusEl.dataset.state = "error";
    }
  }

  stop(): void {
    const rec = this.rec;
    if (rec) {
      // Detach first: whatever the recognizer still delivers after this point is discarded.
      this.rec = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        if (typeof rec.abort === "function") rec.abort();
        else rec.stop();
      } catch {
        /* already stopped */
      }
    }
    if (this.listening) this.setListening(false);
  }
}
