// Unified comment & memo sheet with quick chips, textarea, memo save, and Web Speech API (ja-JP) dictation.

import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import type { Card } from "../shared/types";

export const QUICK_CHIPS = ["方向性OK・細部だけ直して", "もう一段詰めて", "別案を3つ", "一旦止めて相談", "急ぎで"] as const;

interface SpeechResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechCtor = new () => SpeechRecognitionLike;

export function getSpeechCtor(w: unknown = typeof window === "undefined" ? undefined : window): SpeechCtor | null {
  const g = w as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor } | undefined;
  return g?.SpeechRecognition ?? g?.webkitSpeechRecognition ?? null;
}

const SPEECH_ERRORS: Record<string, string> = {
  "not-allowed": "マイクの使用が許可されていません。キーボードの音声入力を使ってください",
  "service-not-allowed": "この環境では音声認識が使えません。キーボードの音声入力を使ってください",
  "no-speech": "声が聞き取れませんでした。もう一度どうぞ",
  network: "音声認識サーバーに届きません。キーボードの音声入力を使ってください",
  "audio-capture": "マイクが見つかりません",
  aborted: "音声入力を止めました",
};

export interface DrawerEls {
  backdrop: HTMLElement;
  drawer: HTMLElement;
  target: HTMLElement;
  chips: HTMLElement;
  input: HTMLTextAreaElement;
  voiceBtn: HTMLButtonElement;
  voiceText: HTMLElement;
  voiceStatus: HTMLElement;
  noteSave: HTMLButtonElement;
  noteClear: HTMLButtonElement;
  send: HTMLButtonElement;
  close: HTMLButtonElement;
}

export interface DrawerSubmit {
  text: string;
  chips: string[];
}

export class VoiceDrawer {
  private selected = new Set<string>();
  private rec: SpeechRecognitionLike | null = null;
  private listening = false;
  private baseText = "";
  readonly supported: boolean;

  constructor(
    private els: DrawerEls,
    private onSubmit: (s: DrawerSubmit) => void,
    private onClose: () => void,
    private onSaveNote?: (text: string) => void,
    private onOpen?: () => void,
  ) {
    this.supported = getSpeechCtor() !== null;
    QUICK_CHIPS.forEach((label, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.textContent = label;
      b.dataset.testid = `quick-chip-${i}`;
      b.setAttribute("data-testid", `quick-chip-${i}`);
      b.setAttribute("aria-pressed", "false");
      b.setAttribute("aria-label", `クイック指示: ${label}`);
      b.addEventListener("click", () => this.toggleChip(label, b));
      els.chips.appendChild(b);
    });
    els.close.addEventListener("click", () => this.close());
    bindBackdropDismiss(els.backdrop, () => this.close());
    els.noteSave.addEventListener("click", () => this.saveNote());
    els.noteClear.addEventListener("click", () => this.clearNote());
    els.send.addEventListener("click", () => this.submit());
    els.voiceBtn.addEventListener("click", () => this.toggleVoice());
    els.input.addEventListener("input", () => this.refreshSend());
    if (!this.supported) {
      els.voiceBtn.classList.add("unsupported");
      els.voiceBtn.setAttribute("aria-label", "音声入力（このブラウザは非対応）");
      els.voiceText.textContent = "音声入力 非対応";
      els.voiceStatus.textContent = "このブラウザは音声認識に非対応です。キーボードのマイクで入力できます";
    }
  }

  get isOpen(): boolean {
    return !this.els.backdrop.hidden;
  }

  open(card: Card | undefined, existingNote = ""): void {
    this.selected.clear();
    this.els.chips.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
    this.els.input.value = existingNote;
    this.els.noteClear.hidden = !existingNote.trim();
    this.els.noteSave.disabled = !card;
    this.els.target.textContent = card ? `宛先: ${card.botName} #${card.itemNumber}「${card.title}」` : "宛先のカードがありません";
    const wasHidden = this.els.backdrop.hidden;
    this.els.backdrop.hidden = false;
    markBackdropOpened(this.els.backdrop);
    if (wasHidden) this.onOpen?.();
    document.body.classList.add("sheet-open");
    this.refreshSend();
  }

  private saveNote(): void {
    const text = this.els.input.value;
    this.stopVoice();
    this.els.backdrop.hidden = true;
    document.body.classList.remove("sheet-open");
    this.onSaveNote?.(text);
  }

  private clearNote(): void {
    this.els.input.value = "";
    this.saveNote();
  }

  close(): void {
    this.stopVoice();
    this.els.backdrop.hidden = true;
    document.body.classList.remove("sheet-open");
    this.onClose();
  }

  private toggleChip(label: string, btn: HTMLElement): void {
    if (this.selected.has(label)) this.selected.delete(label);
    else this.selected.add(label);
    btn.setAttribute("aria-pressed", String(this.selected.has(label)));
    this.refreshSend();
  }

  private refreshSend(): void {
    const empty = !this.els.input.value.trim() && this.selected.size === 0;
    this.els.send.disabled = empty;
    this.els.send.setAttribute("aria-disabled", String(empty));
  }

  private submit(): void {
    const text = this.els.input.value.trim();
    const chips = QUICK_CHIPS.filter((c) => this.selected.has(c));
    if (!text && chips.length === 0) return;
    this.stopVoice();
    this.els.backdrop.hidden = true;
    document.body.classList.remove("sheet-open");
    this.onSubmit({ text, chips: [...chips] });
  }

  private setListening(on: boolean): void {
    this.listening = on;
    this.els.voiceBtn.setAttribute("aria-pressed", String(on));
    this.els.voiceText.textContent = on ? "聞いています…" : "音声入力";
    this.els.voiceBtn.setAttribute("aria-label", on ? "音声入力を止める" : "音声入力を開始");
  }

  private toggleVoice(): void {
    if (!this.supported) {
      this.els.voiceStatus.textContent = "このブラウザは音声認識に非対応です。キーボードのマイクで入力できます";
      this.els.input.focus();
      return;
    }
    if (this.listening) {
      this.stopVoice();
      return;
    }
    const Ctor = getSpeechCtor();
    if (!Ctor) return;
    try {
      const rec = new Ctor();
      rec.lang = "ja-JP";
      rec.continuous = true;
      rec.interimResults = true;
      this.baseText = this.els.input.value ? this.els.input.value.replace(/\s*$/, "") + " " : "";
      rec.onresult = (e) => {
        let finalText = "";
        let interim = "";
        for (let i = 0; i < e.results.length; i++) {
          const r = e.results[i]!;
          if (r.isFinal) finalText += r[0].transcript;
          else interim += r[0].transcript;
        }
        this.els.input.value = this.baseText + finalText + interim;
        this.refreshSend();
      };
      rec.onerror = (e) => {
        this.els.voiceStatus.textContent = SPEECH_ERRORS[e.error] ?? `音声入力エラー（${e.error}）`;
        this.setListening(false);
      };
      rec.onend = () => {
        if (this.listening) this.setListening(false);
      };
      rec.start();
      this.rec = rec;
      this.setListening(true);
      this.els.voiceStatus.textContent = "話してください。もう一度押すと止まります";
    } catch (e) {
      this.els.voiceStatus.textContent = `音声入力を開始できません: ${(e as Error).message}`;
      this.setListening(false);
    }
  }

  private stopVoice(): void {
    if (this.rec) {
      try {
        this.rec.stop();
      } catch {
        /* already stopped */
      }
      this.rec = null;
    }
    if (this.listening) this.setListening(false);
  }
}
