// Deck keyboard map: Esc closes the top sheet / drawer / viewer; arrows decide (or page the viewer);
// Enter / Space open the viewer unless a control has focus; [ ] switch cards; ⌘Z / Ctrl+Z / u undo.
// Multi-select steps: 1–9 toggle rows in on-screen order (agent order), x / Space toggle the focused row,
// ↑ / ↓ move the focus, → commits the checked set, ← only explains; m toggles multi mode (single-select
// steps too).

import type { Direction } from "../shared/types";
import type { FullscreenController } from "./fullscreen";
import type { Fx } from "./fx";

export interface DeckKeyDeps {
  sheetOpen: () => boolean;
  closeTopSheet: () => void;
  drawer: { isOpen: boolean; close(): void };
  fs: FullscreenController;
  fx: Fx;
  hasChoice: (dir: Direction) => boolean;
  commit: (dir: Direction) => void;
  openViewer: () => boolean;
  navigate: (delta: -1 | 1) => void;
  undo: () => void;
  /** Select a visible single-choice row, without submitting it. */
  selectRow?: (index: number) => boolean;
  /** Multi-select keys (all optional: without them the deck keys behave exactly as before). */
  multi?: {
    active: () => boolean;
    /** True right after the card in view swapped its ask (M1 settle window): keys are refused. */
    settling: () => boolean;
    onSettling: () => void;
    toggleOption: (displayIndex: number) => void;
    toggleFocused: () => void;
    moveFocus: (delta: -1 | 1) => void;
    toggleMode: () => boolean;
    guide: () => void;
  };
}

const ARROWS: Record<string, Direction> = { ArrowRight: "right", ArrowLeft: "left", ArrowUp: "up", ArrowDown: "down" };

export function bindDeckKeys(d: DeckKeyDeps): void {
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    // Native dialogs own Escape. Arrow keys in the navigator never answer the open card.
    const origin = e.target as HTMLElement | null;
    if (origin?.closest?.("dialog[open], #navigator, [contenteditable=true]") || document.querySelector?.("dialog[open]")) return;
    // A focused original can change the highlighted row, never dispatch an answer.
    if (origin?.closest?.("#reader") && !/^[1-9]$/.test(e.key)) return;
    if (d.sheetOpen()) {
      if (e.key === "Escape") {
        e.preventDefault();
        d.closeTopSheet();
      }
      return;
    }
    if (d.drawer.isOpen) {
      if (e.key === "Escape") d.drawer.close();
      return;
    }
    const fs = d.fs;
    if (fs.isOpen) {
      const fsTarget = e.target as HTMLElement | null;
      const inInput = !!fsTarget?.closest?.("input, textarea, select, [contenteditable=true]");
      if (fsTarget?.closest?.("[data-compare-surface], [role=slider]")) {
        if (e.key === "Escape") {
          e.preventDefault();
          fs.handleEscape();
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        fs.handleEscape();
      } else if (!inInput && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        void fs.toggleNativeFullscreen();
      } else if (!inInput && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && (e.key === "h" || e.key === "H")) {
        e.preventDefault();
        fs.toggleHud();
      } else if (
        !inInput &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.repeat &&
        e.key === " " &&
        !fsTarget?.closest?.("button, a[href], summary")
      ) {
        if (fs.toggleActiveVideoPlayback()) e.preventDefault();
      } else if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        if (fs.next()) d.fx.lockTick();
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        if (fs.prev()) d.fx.lockTick();
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
      }
      return;
    }
    // Focused comparison slider or form inputs own arrow keys and Enter/Space.
    if ((e.target as HTMLElement | null)?.closest?.("[data-compare-surface], [role=slider], .evidence-tools, input, textarea, select")) return;
    // Enter / Space on a focused control is that control's own action, never "open the viewer".
    if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement | null)?.closest?.("a[href], summary, button, input, textarea, select, [data-tap], [data-hold-confirm]")) return;
    const dir = ARROWS[e.key];
    const m = d.multi;
    const multiOn = !!m && m.active();
    // Number keys follow the rows on screen (agent order); Space toggles the focused row in multi mode only.
    const multiKey = /^[1-9]$/.test(e.key) || e.key === "x" || e.key === "X" || e.key === "m" || e.key === "M" || (multiOn && e.key === " ");
    if (m && (multiKey || (multiOn && dir))) {
      // ⌘ / Ctrl / Alt combos are OS / browser shortcuts; a held key auto-repeats (never flicker a check).
      if (e.metaKey || e.ctrlKey || e.altKey || (dir && e.shiftKey)) return;
      if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        if (e.repeat) return;
        if (m.settling()) return m.onSettling();
        m.toggleMode();
        return;
      }
      if (!multiOn) {
        if (!e.shiftKey && !e.repeat && /^[1-9]$/.test(e.key) && d.selectRow) {
          if (m.settling()) return m.onSettling();
          if (d.selectRow(Number(e.key) - 1)) e.preventDefault();
        }
        return;
      }
      e.preventDefault();
      if (e.repeat) return;
      if (m.settling()) return m.onSettling();
      if (dir === "up" || dir === "down") m.moveFocus(dir === "up" ? -1 : 1);
      else if (dir === "right") {
        if (d.hasChoice("right")) d.commit("right");
        else m.guide();
      } else if (dir === "left") m.guide();
      else if (e.key === "x" || e.key === "X" || e.key === " ") m.toggleFocused();
      else m.toggleOption(Number(e.key) - 1);
      return;
    }
    if (dir) {
      // ⌘← / Ctrl+→ / Alt+← are OS / browser shortcuts, never a decision: leave them untouched.
      if (e.metaKey || e.ctrlKey || e.altKey || (dir && e.shiftKey)) return;
      e.preventDefault();
      // A held arrow auto-repeats: only the first press may decide (never a second card).
      if (e.repeat) return;
      if (d.hasChoice(dir)) d.commit(dir);
    } else if (e.key === "Enter" || e.key === " ") {
      if (d.openViewer()) e.preventDefault();
    } else if (e.key === "[" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      d.navigate(-1);
    } else if (e.key === "]" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      d.navigate(1);
    } else if (!e.repeat && !e.altKey && !e.shiftKey && ((e.key === "z" && (e.metaKey || e.ctrlKey)) || (e.key === "u" && !e.metaKey && !e.ctrlKey))) {
      e.preventDefault();
      d.undo();
    }
  });
}
