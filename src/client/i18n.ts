// Lightweight zero-dependency JA / EN dictionary for the deck UI.
// Locale order: localStorage "swipedeck.lang" ("ja" | "en") -> navigator.language ("ja*" or empty -> ja,
// anything else -> en). Text only: every lookup result is assigned with textContent / attributes, never HTML.

export type Locale = "ja" | "en";
export const LOCALES: readonly Locale[] = ["ja", "en"];
export const LOCALE_STORAGE_KEY = "swipedeck.lang";

const JA = {
  "drawer.title": "コメント・メモ",
  "drawer.label": "コメント・メモ（決定に添えるか、そのまま返信できます）",
  "drawer.placeholder": "そのまま話すか、打ち込んでください",
  "drawer.inputAria": "コメント・メモ本文",
  "drawer.saveNote": "メモとして添える",
  "drawer.saveNoteAria": "決定に添えるメモとして保存",
  "drawer.send": "コメントで返信して次へ",
  "drawer.target": "宛先: {bot} #{n}「{title}」",
  "drawer.noTarget": "宛先のカードがありません",
  "drawer.chipAria": "クイック指示: {label}",
  "chip.0": "方向性OK・細部だけ直して",
  "chip.1": "もう一段詰めて",
  "chip.2": "別案を3つ",
  "chip.3": "一旦止めて相談",
  "chip.4": "急ぎで",
  "voice.idle": "日本語（ja-JP）で聞き取ります",
  "voice.label": "音声入力",
  "voice.listening": "聞いています…",
  "voice.ariaStart": "音声入力を開始",
  "voice.ariaStop": "音声入力を止める",
  "voice.unsupportedLabel": "音声入力 非対応",
  "voice.unsupportedAria": "音声入力（このブラウザは非対応）",
  "voice.unsupported": "このブラウザは音声認識に非対応です。キーボードのマイクで入力できます",
  "voice.speak": "話してください。もう一度押すと止まります",
  "voice.cannotStart": "音声入力を開始できません: {msg}",
  "voice.error": "音声入力エラー（{code}）",
  "voice.err.not-allowed": "マイクの使用が許可されていません。キーボードの音声入力を使ってください",
  "voice.err.service-not-allowed": "この環境では音声認識が使えません。キーボードの音声入力を使ってください",
  "voice.err.no-speech": "声が聞き取れませんでした。もう一度どうぞ",
  "voice.err.network": "音声認識サーバーに届きません。キーボードの音声入力を使ってください",
  "voice.err.audio-capture": "マイクが見つかりません",
  "voice.err.aborted": "音声入力を止めました",
  "load.queue": "判断待ちを取得しています…",
  "load.partial": "一部取得できませんでした: {err}",
  "load.failed": "読み込めませんでした（{err}）",
  "send.ok": "{bot} #{n} へ送信しました",
  "send.failed": "送信に失敗しました（{err}）。カードを戻しました",
  "note.saved": "メモを保存しました（決定と一緒に送信されます）",
  "card.session": "セッション: {title}",
  "qz.filtered": "{bot} の判断待ちはゼロです。",
  "qz.all": "判断待ちはすべて片付きました。",
  "qz.awaiting": "（送った {n} 件は Bot の受け取り待ち）",
  "lex.whereFile": "{path} に保存（Bot も読みます）",
  "lex.whereFileUnknown": "辞書ファイルに保存（Bot も読みます）",
  "lex.whereMemory": "デモ表示: サーバーのメモリだけに保存（ファイルには書きません）",
  "lex.loadFailed": "辞書を読めませんでした（{err}）",
  "lex.opFailed": "辞書を直せませんでした（{err}）",
  "conn.connected": "ライブ接続中",
  "conn.connecting": "接続しています…",
  "conn.offline": "オフライン（手動で再取得）",
  "history.title": "回答履歴",
  "history.empty": "まだ回答はありません",
  "history.failed": "履歴を読めませんでした（{err}）",
  "media.expand": "拡大",
  "media.openAudio": "{name} を全画面プレーヤーで開く",
  "media.play": "{name} を再生",
  "media.tapHint": "タップで全画面",
  "media.openFull": "{name}（タップで全画面）",
} as const;

export type I18nKey = keyof typeof JA;

const EN: Record<I18nKey, string> = {
  "drawer.title": "Comment & note",
  "drawer.label": "Comment or note (attach it to the decision, or reply right away)",
  "drawer.placeholder": "Speak or type",
  "drawer.inputAria": "Comment / note text",
  "drawer.saveNote": "Attach as note",
  "drawer.saveNoteAria": "Save as a note attached to the decision",
  "drawer.send": "Reply with comment and next",
  "drawer.target": "To: {bot} #{n} “{title}”",
  "drawer.noTarget": "No card to reply to",
  "drawer.chipAria": "Quick instruction: {label}",
  "chip.0": "Direction OK, just polish details",
  "chip.1": "Push it one step further",
  "chip.2": "Give me 3 alternatives",
  "chip.3": "Pause and discuss",
  "chip.4": "Urgent",
  "voice.idle": "Listening in English (en-US)",
  "voice.label": "Voice input",
  "voice.listening": "Listening…",
  "voice.ariaStart": "Start voice input",
  "voice.ariaStop": "Stop voice input",
  "voice.unsupportedLabel": "Voice unsupported",
  "voice.unsupportedAria": "Voice input (not supported in this browser)",
  "voice.unsupported": "This browser has no speech recognition. Use your keyboard's microphone instead",
  "voice.speak": "Speak now. Press again to stop",
  "voice.cannotStart": "Could not start voice input: {msg}",
  "voice.error": "Voice input error ({code})",
  "voice.err.not-allowed": "Microphone access is not allowed. Use your keyboard's dictation",
  "voice.err.service-not-allowed": "Speech recognition is unavailable here. Use your keyboard's dictation",
  "voice.err.no-speech": "Didn't catch that. Please try again",
  "voice.err.network": "Cannot reach the speech service. Use your keyboard's dictation",
  "voice.err.audio-capture": "No microphone found",
  "voice.err.aborted": "Voice input stopped",
  "load.queue": "Checking pending asks…",
  "load.partial": "Some sources failed: {err}",
  "load.failed": "Could not load ({err})",
  "send.ok": "Sent to {bot} #{n}",
  "send.failed": "Sending failed ({err}). The card is back",
  "note.saved": "Note saved (sent together with the decision)",
  "card.session": "Session: {title}",
  "qz.filtered": "Nothing is waiting on {bot}.",
  "qz.all": "Every pending ask is done.",
  "qz.awaiting": " ({n} sent, waiting for the agent to pick them up)",
  "lex.whereFile": "Saved to {path} (agents read it too)",
  "lex.whereFileUnknown": "Saved to the lexicon file (agents read it too)",
  "lex.whereMemory": "Demo: kept in server memory only (never written to a file)",
  "lex.loadFailed": "Could not read the lexicon ({err})",
  "lex.opFailed": "Could not update the lexicon ({err})",
  "conn.connected": "Live",
  "conn.connecting": "Connecting…",
  "conn.offline": "Offline (refresh manually)",
  "history.title": "Answer history",
  "history.empty": "No answers yet",
  "history.failed": "Could not read history ({err})",
  "media.expand": "Expand",
  "media.openAudio": "Open {name} in the fullscreen player",
  "media.play": "Play {name}",
  "media.tapHint": "Tap for fullscreen",
  "media.openFull": "{name} (tap for fullscreen)",
};

const DICTS: Record<Locale, Record<string, string>> = { ja: JA, en: EN };

export function isLocale(v: unknown): v is Locale {
  return v === "ja" || v === "en";
}

/** Pure locale resolution: a stored choice wins, then the browser language ("ja*" / empty -> ja). */
export function detectLocale(stored: string | null | undefined, navigatorLanguage: string | null | undefined): Locale {
  if (isLocale(stored)) return stored;
  const lang = (navigatorLanguage ?? "").trim().toLowerCase();
  if (!lang || lang.startsWith("ja")) return "ja";
  return "en";
}

function readStored(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null;
  }
}

let current: Locale | null = null;

export function getLocale(): Locale {
  if (!current) current = detectLocale(readStored(), typeof navigator === "undefined" ? "" : navigator.language);
  return current;
}

/** Switches the UI language, persists it (best effort) and re-applies [data-i18n*] in the document. */
export function setLocale(locale: Locale, opts: { persist?: boolean } = {}): void {
  current = locale;
  if (opts.persist !== false) {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      /* private mode */
    }
  }
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    applyI18n(document);
    document.dispatchEvent(new CustomEvent("swipedeck:locale", { detail: { locale } }));
  }
}

/** Test hook: forget the resolved locale so the next getLocale() detects again. */
export function resetLocaleForTests(): void {
  current = null;
}

/** Looks a key up in the active locale, falls back to Japanese, then to the key itself; `{name}` interpolation. */
export function t(key: I18nKey | (string & {}), vars?: Record<string, string | number>): string {
  const raw = DICTS[getLocale()][key] ?? DICTS.ja[key] ?? key;
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

export function hasKey(key: string): key is I18nKey {
  return key in JA;
}

/** BCP 47 tag for the Web Speech API. */
export function speechLang(): "ja-JP" | "en-US" {
  return getLocale() === "ja" ? "ja-JP" : "en-US";
}

/** Applies [data-i18n] (textContent), [data-i18n-aria] (aria-label), [data-i18n-placeholder], [data-i18n-title]. */
export function applyI18n(root: ParentNode): void {
  const each = (attr: string, apply: (el: HTMLElement, text: string) => void) => {
    root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => {
      const key = el.getAttribute(attr);
      if (key) apply(el, t(key));
    });
  };
  each("data-i18n", (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  });
  each("data-i18n-aria", (el, text) => el.setAttribute("aria-label", text));
  each("data-i18n-placeholder", (el, text) => el.setAttribute("placeholder", text));
  each("data-i18n-title", (el, text) => el.setAttribute("title", text));
}
