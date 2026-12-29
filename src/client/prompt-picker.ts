// Quick replies in the comment sheet: one row of short chips that scrolls sideways (a tap selects), and at its right end
// a button that unfolds the same list with each instruction written out, to add, edit, delete or hide one.
// Owner text is only ever set through textContent / value.

import { BUILT_IN_QUICK_REPLIES, isBuiltInQuickReply, QUICK_REPLY_CUSTOM_MAX, QUICK_REPLY_LABEL_MAX, QUICK_REPLY_PROMPT_MAX, quickReplyKey, type QuickReplies, type QuickReply } from "../shared/quick-replies";
import { newRequestId } from "./api";
import { t, type I18nKey } from "./i18n";
import { icon } from "./icons";
import { changeQuickReplies, QUICK_REPLIES_EVENT, quickReplies, quickRepliesState } from "./quick-replies";
import { watchHorizontalEdgeFade } from "./scroll-edge-fade";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, testid?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (testid) node.setAttribute("data-testid", testid);
  return node;
}
function button(className: string, testid: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", className, testid);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/** One chip of a sideways row, here and in わからん. */
export function quickReplyChip(item: QuickReply, testid: string, onClick: () => void): HTMLButtonElement {
  const b = button("chip", testid, onClick);
  b.textContent = item.label;
  b.title = item.prompt;
  b.setAttribute("aria-label", t("drawer.chipAria", { label: item.label }));
  return b;
}

/** `custom-chip-0…` for the owner's own, `quick-chip-0…` for the built-in ones. */
export function chipTestIds(items: readonly QuickReply[], prefix = ""): string[] {
  let own = 0;
  let builtIn = 0;
  return items.map(({ id }) => (isBuiltInQuickReply(id) ? `${prefix}quick-chip-${builtIn++}` : `${prefix}custom-chip-${own++}`));
}

export class PromptPicker {
  private items: QuickReply[] = [];
  private readonly selected = new Set<string>();
  private isOpen = false;
  /** The form on screen: a new one, or the one being rewritten. */
  private editing: { id: string | null; label: string; prompt: string } | null = null;
  private saving = false;

  private readonly row = el("div", "dr-chips prompt-row", "prompt-row");
  private readonly toggle = button("prompt-toggle", "prompt-toggle", () => this.setOpen(!this.isOpen));
  private readonly toggleText = el("span", "");
  private readonly summary = el("div", "prompt-summary", "prompt-summary");
  private readonly summaryText = el("span", "prompt-summary-text", "prompt-summary-text");
  private readonly clearBtn = button("prompt-icon-btn", "prompt-summary-clear", () => {
    this.clear();
    this.toggle.focus();
  });
  private readonly fold = el("div", "prompt-fold", "prompt-panel");
  private readonly browse = el("div", "prompt-browse");
  private readonly list = el("ul", "prompt-list", "prompt-list");
  private readonly addBtn = button("prompt-text-btn", "prompt-add", () => this.startAdd());
  private readonly restoreBtn = button("prompt-text-btn", "prompt-restore", () => {
    void this.save((q) => ({ ...q, hiddenBuiltIns: [] })).then((ok) => { if (ok) this.addBtn.focus(); });
  });
  private readonly message = el("p", "prompt-msg", "prompt-msg");
  private readonly editor = el("div", "prompt-editor", "prompt-editor");
  private readonly labelInput = el("input", "prompt-field", "prompt-label-input");
  private readonly promptInput = el("textarea", "prompt-field", "prompt-text-input");
  private readonly counter = el("span", "prompt-count", "prompt-count");
  private readonly saveBtn = button("btn ink sm", "prompt-save", () => void this.commit());
  private readonly cancelBtn = button("btn paper sm", "prompt-cancel", () => this.closeEditor());
  private readonly labelName = el("label", "prompt-field-name");
  private readonly promptName = el("label", "prompt-field-name");
  private readonly fade: { sync(): void };

  constructor(host: HTMLElement, private readonly onChange: () => void, private readonly writeSelection?: (before: string[], next: string[]) => boolean) {
    host.classList.add("prompts");
    const bar = el("div", "prompt-bar");
    const frame = el("div", "prompt-row-frame");
    if (writeSelection) {
      frame.id = "clarifyChipsFrame";
      this.row.id = "clarifyQuickChips";
      this.row.setAttribute("data-testid", "quick-chips");
    }
    frame.append(this.row);
    this.toggle.append(this.toggleText, icon("down"));
    this.fold.id = this.prefix + "promptPanel";
    this.toggle.setAttribute("aria-controls", this.fold.id);
    bar.append(frame, this.toggle);

    this.clearBtn.append(icon("close"));
    this.summary.append(this.summaryText, this.clearBtn);

    this.fold.setAttribute("role", "group");
    const inner = el("div", "prompt-panel");
    const foot = el("div", "prompt-foot");
    foot.append(this.addBtn, this.restoreBtn);
    this.browse.append(this.list, foot);

    this.labelInput.type = "text";
    this.labelInput.id = this.prefix + "promptLabelInput";
    this.labelInput.maxLength = QUICK_REPLY_LABEL_MAX;
    this.labelInput.autocomplete = "off";
    this.labelName.htmlFor = this.labelInput.id;
    this.promptInput.id = this.prefix + "promptTextInput";
    this.promptInput.maxLength = QUICK_REPLY_PROMPT_MAX;
    this.promptInput.rows = 4;
    this.promptName.htmlFor = this.promptInput.id;
    const head = el("div", "prompt-field-head");
    head.append(this.promptName, this.counter);
    const acts = el("div", "prompt-editor-acts");
    acts.append(this.cancelBtn, this.saveBtn);
    this.editor.append(this.labelName, this.labelInput, head, this.promptInput, acts);
    this.message.setAttribute("role", "status");
    inner.append(this.browse, this.editor, this.message);
    const clip = el("div", "prompt-clip");
    clip.append(inner);
    this.fold.append(clip);
    host.replaceChildren(bar, this.summary, this.fold);
    if (writeSelection) {
      for (const node of host.querySelectorAll<HTMLElement>("[data-testid]")) {
        node.setAttribute("data-testid", this.prefix + node.getAttribute("data-testid"));
      }
    }

    this.labelInput.addEventListener("input", () => this.typed());
    this.promptInput.addEventListener("input", () => this.typed());
    this.editor.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.repeat || e.isComposing || e.keyCode === 229) return;
      if (e.metaKey || e.ctrlKey) void this.commit();
      else if (e.target === this.labelInput) this.promptInput.focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    // Escape folds the panel first; words typed in the form wait there.
    host.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.isComposing || !this.isOpen) return;
      e.preventDefault();
      e.stopPropagation();
      this.setOpen(false);
      this.toggle.focus();
    });
    document.addEventListener(QUICK_REPLIES_EVENT, () => {
      this.render();
      this.onChange();
    });
    this.fade = watchHorizontalEdgeFade(frame, this.row, this.row);
    this.render();
  }

  /** Words typed in the form that are not saved yet. */
  get dirty(): boolean {
    const e = this.editing;
    return !!e && (this.labelInput.value !== e.label || this.promptInput.value !== e.prompt);
  }
  get size(): number {
    return this.selected.size;
  }
  /** The selected instructions in full, in the order on screen. */
  prompts(): string[] {
    return this.items.filter((i) => this.selected.has(i.id)).map((i) => i.prompt);
  }

  /** The sheet opened: selects these instructions again and returns those that no longer exist. */
  opened(prompts: readonly string[]): string[] {
    this.selected.clear();
    const lost = prompts.filter((prompt) => {
      const key = quickReplyKey(prompt);
      // A draft made before the language changed still names a built-in one in the other language.
      const twin = BUILT_IN_QUICK_REPLIES.find((b) => [b.ja.prompt, b.en.prompt].some((p) => quickReplyKey(p) === key))?.id;
      const item = this.items.find((i) => quickReplyKey(i.prompt) === key || i.id === twin);
      if (item) this.selected.add(item.id);
      return !item;
    });
    this.message.textContent = "";
    if (!this.dirty) {
      this.editing = null;
      this.isOpen = false;
    }
    this.row.scrollLeft = 0;
    this.render();
    return lost;
  }

  clear(): void {
    this.writeSelection?.(this.prompts(), []);
    this.detach();
    this.onChange();
  }

  /** Once the user edits the inserted text, it belongs to the note. */
  detach(): void {
    this.selected.clear();
    this.paint();
  }

  private setOpen(open: boolean): void {
    this.isOpen = open;
    this.message.textContent = "";
    this.paint();
  }

  private get prefix(): string { return this.writeSelection ? "clarify-" : ""; }

  private pick(item: QuickReply): void {
    const before = this.prompts();
    const adding = !this.selected.delete(item.id);
    if (adding) this.selected.add(item.id);
    if (this.writeSelection && !this.writeSelection(before, this.prompts())) {
      if (adding) this.selected.delete(item.id);
      else this.selected.add(item.id);
      return;
    }
    this.paint();
    this.onChange();
  }

  /** Rebuilds the row and the list from the current quick replies. The form is left alone: someone may be typing in it. */
  render(): void {
    const before = this.prompts();
    this.items = quickReplies();
    for (const id of [...this.selected]) if (!this.items.some((i) => i.id === id)) this.selected.delete(id);
    // An edit on another device must never rewrite an existing note.
    if (this.writeSelection && before.join(" / ") !== this.prompts().join(" / ")) this.selected.clear();
    const focused = document.activeElement as HTMLElement | null;
    const focusId = focused && this.list.contains(focused) ? focused.getAttribute("data-testid") : null;

    const ids = chipTestIds(this.items, this.prefix);
    this.row.replaceChildren(...this.items.map((item, i) => {
      const chip = quickReplyChip(item, ids[i]!, () => this.pick(item));
      chip.dataset.prompt = item.id;
      return chip;
    }));
    this.list.replaceChildren(...this.items.map((item) => this.listItem(item)));
    if (focusId) (this.list.querySelector<HTMLElement>(`[data-testid="${focusId}"]`) ?? this.addBtn).focus({ preventScroll: true });

    this.addBtn.textContent = t("prompts.add");
    this.restoreBtn.textContent = t("prompts.restore");
    this.restoreBtn.hidden = quickRepliesState().hiddenBuiltIns.length === 0;
    this.labelName.textContent = t("prompts.label");
    this.promptName.textContent = t("prompts.text");
    this.saveBtn.textContent = t("prompts.save");
    this.cancelBtn.textContent = t("prompts.cancel");
    this.paint();
  }

  private listItem(item: QuickReply): HTMLLIElement {
    const builtIn = isBuiltInQuickReply(item.id);
    const li = el("li", "prompt-item", this.prefix + "prompt-item");
    const pick = button("prompt-pick", `${this.prefix}prompt-pick-${item.id}`, () => this.pick(item));
    pick.dataset.prompt = item.id;
    const box = el("span", "prompt-check");
    box.append(icon("check"));
    pick.append(box);
    const words = el("span", "prompt-words");
    const name = el("b", "prompt-name");
    name.id = `${this.prefix}prompt-name-${item.id}`;
    name.textContent = item.label;
    const full = el("span", "prompt-full");
    full.textContent = item.prompt;
    words.append(name, full);
    pick.append(words);
    li.append(pick);
    if (!builtIn) {
      const edit = button("prompt-text-btn", `${this.prefix}prompt-edit-${item.id}`, () => this.startEdit(item));
      edit.textContent = t("prompts.edit");
      edit.setAttribute("aria-describedby", name.id);
      li.append(edit);
    }
    const drop = button("prompt-icon-btn", `${this.prefix}prompt-remove-${item.id}`, () => void this.save((q) => builtIn
      ? { ...q, hiddenBuiltIns: [...new Set([...q.hiddenBuiltIns, item.id])] }
      : { ...q, custom: q.custom.filter((c) => c.id !== item.id) }));
    drop.append(icon("close"));
    drop.setAttribute("aria-label", t(builtIn ? "prompts.hide" : "prompts.remove"));
    drop.setAttribute("aria-describedby", name.id);
    li.append(drop);
    return li;
  }

  /** Brings what is already on screen in line with the selection, the panel and the form. */
  private paint(): void {
    for (const box of [this.row, this.list]) {
      for (const b of box.querySelectorAll<HTMLElement>("[data-prompt]")) b.setAttribute("aria-pressed", String(this.selected.has(b.dataset.prompt!)));
    }
    const n = this.selected.size;
    const name = n ? t("prompts.openCount", { n }) : t("prompts.open");
    this.toggleText.textContent = name;
    this.toggle.setAttribute("aria-expanded", String(this.isOpen));
    this.fold.setAttribute("aria-label", t("prompts.open"));
    this.fold.dataset.open = String(this.isOpen);
    this.summary.hidden = n === 0 || this.isOpen;
    this.summaryText.textContent = this.prompts().join(" / ");
    this.clearBtn.setAttribute("aria-label", t("chat.attachRemove", { name }));
    this.browse.hidden = !!this.editing;
    this.editor.hidden = !this.editing;
    this.saveBtn.disabled = this.saving || !this.promptInput.value.trim();
    this.counter.textContent = `${this.promptInput.value.length}/${QUICK_REPLY_PROMPT_MAX}`;
    this.fade.sync();
  }

  private say(key: I18nKey, vars?: Record<string, string | number>): void {
    this.message.textContent = t(key, vars);
  }

  private typed(): void {
    this.message.textContent = "";
    this.paint();
  }

  private startAdd(): void {
    if (quickRepliesState().custom.length >= QUICK_REPLY_CUSTOM_MAX) this.say("drawer.chipLimit", { max: QUICK_REPLY_CUSTOM_MAX });
    else this.edit({ id: null, label: "", prompt: "" });
  }
  private startEdit(item: QuickReply): void {
    this.edit({ id: item.id, label: item.label, prompt: item.prompt });
  }
  private edit(from: NonNullable<PromptPicker["editing"]>): void {
    this.editing = from;
    this.labelInput.value = from.label;
    this.promptInput.value = from.prompt;
    this.typed();
    this.labelInput.focus();
  }

  private closeEditor(): void {
    const id = this.editing?.id;
    this.editing = null;
    this.message.textContent = "";
    this.paint();
    ((id && this.list.querySelector<HTMLElement>(`[data-testid="${this.prefix}prompt-edit-${id}"]`)) || this.addBtn).focus();
  }

  private async commit(): Promise<void> {
    if (!this.editing || this.saveBtn.disabled) return;
    const item: QuickReply = { id: this.editing.id ?? newRequestId(), label: this.labelInput.value, prompt: this.promptInput.value };
    if (this.items.some((i) => i.id !== item.id && quickReplyKey(i.prompt) === quickReplyKey(item.prompt))) {
      this.say("drawer.chipDuplicate");
      return;
    }
    const saved = await this.save((q) => ({
      ...q,
      // One that another device deleted meanwhile comes back with the new words.
      custom: q.custom.some((c) => c.id === item.id) ? q.custom.map((c) => (c.id === item.id ? item : c)) : [...q.custom, item],
    }));
    if (saved) this.closeEditor();
  }

  /** Saves a change; on failure everything stays as it was, with a message. */
  private async save(change: (q: QuickReplies) => QuickReplies): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    this.message.textContent = "";
    this.paint();
    try {
      await changeQuickReplies(change);
      return true;
    } catch {
      this.say("prompts.saveError");
      return false;
    } finally {
      this.saving = false;
      this.paint();
    }
  }
}
