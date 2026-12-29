import { CHAT_ATTACH_ACCEPT } from "../shared/agent-chat";

/** Static markup, rendered at build time so native file controls and labels exist before boot. */
export function sheetEntry(sheet: "comment" | "clarify"): string {
  const clarify = sheet === "clarify";
  const input = clarify ? "clarifyNote" : "commentInput";
  const testInput = clarify ? "clarify-note" : "comment-input";
  const label = clarify ? "clarify.noteLabel" : "drawer.label";
  const placeholder = clarify ? "clarify.notePlaceholder" : "drawer.placeholder";
  const aria = clarify ? "clarify.noteAria" : "drawer.inputAria";
  const accept = clarify ? CHAT_ATTACH_ACCEPT.replace(",.md,", ",") : CHAT_ATTACH_ACCEPT;
  return `<div class="dr-entry">
        <label class="dr-label" for="${input}" data-i18n="${label}">${clarify ? "ひとこと（任意）" : "コメント・メモ（決定に添えるか、そのまま返信できます）"}</label>
        <p class="dr-attach-status" id="${sheet}AttachStatus" data-testid="${sheet}-attach-status" role="status" aria-live="polite" hidden></p>
        <div class="dr-staging" id="${sheet}Staging" data-testid="${sheet}-staging" role="list" data-i18n-aria="chat.attachList" aria-label="添付ファイル" hidden></div>
        <div class="dr-composer" id="${sheet}Composer" data-multiline="false">
          <label id="${sheet}Attach" class="dr-attach" data-testid="${sheet}-attach-btn">
            <span data-icon="plus"></span>
            <input type="file" id="${sheet}AttachInput" class="dr-attach-input" data-testid="${sheet}-attach-input" multiple accept="${accept}" data-i18n-aria="chat.attach" aria-label="ファイルを添付" />
          </label>
          <textarea id="${input}" data-testid="${testInput}" rows="1" maxlength="4000" placeholder="${clarify ? "ひとこと補足（例：他社比較も）" : "コメントやメモを入力"}" aria-label="${clarify ? "補足" : "コメント・メモ本文"}" data-i18n-placeholder="${placeholder}" data-i18n-aria="${aria}"></textarea>
        </div>
      </div>`;
}
