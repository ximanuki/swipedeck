// 用語辞書 sheet: 知らない言葉 / もう知っている言葉, edit a note, add a word, two-tap remove.
// The location line shows the server's resolved lexicon path (GET /api/lexicon `path`).

import { bindBackdropDismiss } from "../backdrop";
import type { LexiconEntry, LexiconOp, LexiconResponse } from "../../shared/types";
import { cleanWord, sameWord } from "../../shared/clarify";
import { fetchLexicon, postLexicon } from "../api";
import { $ } from "../dom";
import { t } from "../i18n";
import { hideSheet, registerSheet, showSheet } from "./base";

export interface LexiconDeps {
  /** Called after every successful load / edit (re-annotate cards, re-render, settings count). */
  onChange: (entries: LexiconEntry[]) => void;
  onOp?: () => void;
}

let deps: LexiconDeps | null = null;
let lexBackdrop: HTMLElement | null = null;
let lexEntries: LexiconEntry[] = [];
let lexFingerprint = "[]";
let lexPersistent = false;
let lexPath: string | null = null;
let lexEditing: string | null = null;
let lexArmedRemove: string | null = null;
let lexNoteSaving = false;
let lexAdding = false;

export function lexiconEntries(): LexiconEntry[] {
  return lexEntries;
}

/** The location line: the resolved file (never a hard-coded path) or the demo memory notice. */
export function lexiconWhereText(persistent: boolean, path: string | null | undefined): string {
  if (!persistent) return t("lex.whereMemory");
  return path ? t("lex.whereFile", { path }) : t("lex.whereFileUnknown");
}

function lexMessage(text: string | null): void {
  const m = $("lexMsg");
  m.hidden = !text;
  m.textContent = text ?? "";
}

function setLexicon(r: LexiconResponse): void {
  const nextFingerprint = JSON.stringify(r.entries);
  const changed = nextFingerprint !== lexFingerprint;
  lexFingerprint = nextFingerprint;
  lexEntries = r.entries;
  lexPersistent = r.persistent;
  lexPath = r.path ?? null;
  if (changed) deps?.onChange(lexEntries);
  if (lexBackdrop && !lexBackdrop.hidden) renderLexicon();
}

export async function loadLexicon(): Promise<void> {
  try {
    setLexicon(await fetchLexicon());
  } catch (e) {
    lexMessage(t("lex.loadFailed", { err: (e as Error).message }));
  }
}

export async function lexOp(op: LexiconOp, word: string, note?: string): Promise<boolean> {
  try {
    const r = await postLexicon({ op, word, ...(note !== undefined ? { note } : {}) });
    lexMessage(null);
    setLexicon(r);
    deps?.onOp?.();
    return true;
  } catch (e) {
    lexMessage(t("lex.opFailed", { err: (e as Error).message }));
    return false;
  }
}

function lexRow(e: LexiconEntry, i: number): HTMLElement {
  const li = document.createElement("li");
  li.className = "lex-row";
  li.setAttribute("data-testid", `lex-${e.known ? "known" : "unknown"}-${i}`);
  li.dataset.word = e.word;
  const head = document.createElement("div");
  head.className = "lex-head";
  const w = document.createElement("b");
  w.className = "lex-word";
  w.textContent = e.word;
  const meta = document.createElement("small");
  meta.className = "lex-meta";
  meta.textContent = t("lex.meta", { count: e.count, source: e.source, date: e.added });
  head.append(w, meta);
  li.appendChild(head);
  if (lexEditing && sameWord(lexEditing, e.word)) {
    const row = document.createElement("div");
    row.className = "lex-edit";
    const inp = document.createElement("input");
    inp.type = "text";
    inp.maxLength = 200;
    inp.value = e.note;
    inp.placeholder = t("lex.notePlaceholder");
    inp.setAttribute("aria-label", t("lex.wordExplanation", { word: e.word }));
    inp.setAttribute("data-testid", "lex-note-input");
    const save = document.createElement("button");
    save.type = "button";
    save.className = "btn ink sm";
    save.textContent = t("lex.save");
    save.dataset.lexAct = "save";
    save.setAttribute("data-testid", "lex-note-save");
    row.append(inp, save);
    li.appendChild(row);
  } else {
    const n = document.createElement("p");
    n.className = `lex-note${e.note ? "" : " pending"}`;
    n.textContent = e.note || t("lex.noExplanation");
    li.appendChild(n);
  }
  const acts = document.createElement("div");
  acts.className = "lex-acts";
  const btn = (act: string, text: string, label: string, cls = "") => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `lex-act ${cls}`.trim();
    b.textContent = text;
    b.dataset.lexAct = act;
    b.setAttribute("aria-label", label);
    b.setAttribute("data-testid", `lex-${act}-${e.known ? "k" : "u"}${i}`);
    acts.appendChild(b);
  };
  if (e.known) btn("unknown", t("lex.unknownAgain"), t("lex.unknownAria", { word: e.word }));
  else btn("known", t("lex.known"), t("lex.knownAria", { word: e.word }), "primary");
  btn("edit", t("lex.edit"), t("lex.editAria", { word: e.word }));
  const armed = lexArmedRemove !== null && sameWord(lexArmedRemove, e.word);
  btn("remove", armed ? t("lex.deleteAgain") : t("lex.delete"), t("lex.deleteAria", { word: e.word }), armed ? "danger" : "");
  li.appendChild(acts);
  return li;
}

export function renderLexicon(): void {
  $("lexWhere").textContent = lexiconWhereText(lexPersistent, lexPath);
  const fill = (id: string, list: LexiconEntry[], empty: string) => {
    const ul = $(id);
    ul.replaceChildren();
    if (!list.length) {
      const li = document.createElement("li");
      li.className = "lex-empty";
      li.textContent = empty;
      ul.appendChild(li);
    }
    list.forEach((e, i) => ul.appendChild(lexRow(e, i)));
  };
  fill("lexUnknown", lexEntries.filter((e) => !e.known), t("lex.emptyUnknown"));
  fill("lexKnown", lexEntries.filter((e) => e.known), t("lex.emptyKnown"));
}

export function openLexicon(): void {
  if (!lexBackdrop) return;
  lexEditing = null;
  lexArmedRemove = null;
  lexMessage(null);
  renderLexicon();
  showSheet(lexBackdrop);
  void loadLexicon();
}

export function initLexiconSheet(d: LexiconDeps): HTMLElement {
  deps = d;
  lexBackdrop = registerSheet($("lexBackdrop"));
  $("openLexicon").addEventListener("click", () => openLexicon());
  $("lexClose").addEventListener("click", () => hideSheet(lexBackdrop!));
  bindBackdropDismiss(lexBackdrop, () => hideSheet(lexBackdrop!));
  $("lexBody").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-lex-act]");
    const row = b?.closest<HTMLElement>(".lex-row");
    const word = row?.dataset.word;
    if (!b || !word) return;
    const act = b.dataset.lexAct;
    if (act !== "remove") lexArmedRemove = null;
    if (act === "known" || act === "unknown") void lexOp(act, word);
    else if (act === "edit") {
      lexEditing = word;
      renderLexicon();
      row!.parentElement?.querySelector<HTMLInputElement>("[data-testid=lex-note-input]")?.focus();
    } else if (act === "save") {
      if (lexNoteSaving) return;
      const v = row!.querySelector<HTMLInputElement>("[data-testid=lex-note-input]")?.value ?? "";
      lexNoteSaving = true;
      lexEditing = null;
      void lexOp("note", word, v).finally(() => {
        lexNoteSaving = false;
      });
    } else if (act === "remove") {
      if (lexArmedRemove && sameWord(lexArmedRemove, word)) {
        lexArmedRemove = null;
        void lexOp("remove", word);
      } else {
        lexArmedRemove = word;
        renderLexicon();
      }
    }
  });
  $("lexBody").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.repeat || e.isComposing || e.keyCode === 229) return;
    if (lexNoteSaving) return;
    const inp = (e.target as HTMLElement).closest<HTMLInputElement>("[data-testid=lex-note-input]");
    const word = inp?.closest<HTMLElement>(".lex-row")?.dataset.word;
    if (!inp || !word) return;
    e.preventDefault();
    lexNoteSaving = true;
    lexArmedRemove = null;
    lexEditing = null;
    void lexOp("note", word, inp.value).finally(() => {
      lexNoteSaving = false;
    });
  });
  const onAddKeydown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.repeat || e.isComposing || e.keyCode === 229) return;
    if (lexAdding) return;
    e.preventDefault();
    ($("lexAdd") as HTMLButtonElement).click();
  };
  $("lexWord").addEventListener("keydown", onAddKeydown);
  $("lexNoteIn").addEventListener("keydown", onAddKeydown);
  $("lexAdd").addEventListener("click", async () => {
    if (lexAdding) return;
    const w = cleanWord(($("lexWord") as HTMLInputElement).value);
    if (!w) return;
    const addBtn = $("lexAdd") as HTMLButtonElement;
    lexAdding = true;
    addBtn.disabled = true;
    try {
      if (await lexOp("add", w, ($("lexNoteIn") as HTMLInputElement).value)) {
        ($("lexWord") as HTMLInputElement).value = "";
        ($("lexNoteIn") as HTMLInputElement).value = "";
      }
    } finally {
      lexAdding = false;
      addBtn.disabled = false;
    }
  });
  return lexBackdrop;
}
