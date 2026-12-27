// Answer history detail view (Item #372): drill-down panel inside #historySheet.
// Renders the owner's answer, original question & options (with selected highlight),
// and the original text formatted via Item #368's XSS-safe Markdown renderer (`./markdown`).
// Strictly DOM APIs (ZERO innerHTML).

import { overlays } from "./overlay-stack";
import type { ChatAttachment } from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import { sanitizeHttpUrl } from "../shared/links";
import type {
  HistoryCardSnapshot,
  HistoryDetailResponse,
  HistoryDetailSource,
  HistoryKind,
  HistoryRecord,
  HistorySnapshotOption,
  HistorySource,
  MediaAsset,
} from "../shared/types";
import { actionReceipt, historyHandling } from "./action-copy";
import { fetchHistoryDetail } from "./api";
import { avatarImg, resolveAgentDisplayName } from "./avatars";
import { renderHistoryMedia } from "./history-media";
import { PlainTextPreviewController, renderBubbleAttachments, type BubbleAttachmentHandlers } from "./chat-attachments";
import { createAskIdCopyButton, extractInboxAskId } from "./clipboard";
import { receiptView } from "./codex-receipt";
import { $ } from "./dom";
import { getLocale, t } from "./i18n";
import { icon } from "./icons";
import { renderMarkdownBlock, renderMarkdownInline } from "./markdown";
import { disconnectHorizontalEdgeFades } from "./scroll-edge-fade";

const SOURCE_LABEL: Record<HistorySource, string> = { orca: "Orca", inbox: "Inbox", sandbox: "" };
const KIND_KEY: Record<HistoryKind, string> = {
  decide: "history.kind.decide",
  clarify: "history.kind.clarify",
  comment: "history.kind.comment",
  cancelled: "history.kind.cancelled",
};

/** Only translate the generated prefix on Clarify records. Notes and user answers may contain the same words. */
export function localizeHistorySummary(raw: string, kind?: HistoryKind): string {
  if (kind === "clarify") return raw.replace(/^分からん: /, t("history.kind.clarify") + ": ");
  if (!raw || getLocale() === "ja") return raw;
  return raw
    .replace(/添付ファイル\s*(\d+)\s*件を送信しました/g, (_, n: string) =>
      t(Number(n) === 1 ? "history.attachmentOnlySentOne" : "history.attachmentOnlySent", { n }),
    )
    .replace(/\[コメント\]/g, () => t("history.commentTag"))
    .replace(/\(添付(\d+)件\)/g, (_, n: string) => t("history.attachCountParen", { n }));
}

/** Full local timestamp for detail view: "YYYY/M/D HH:MM". */
export function formatAnsweredAtDetail(ms: number): string {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export interface HistoryDetailRenderState {
  record: HistoryRecord;
  status: "loading" | "ready" | "error";
  detailSource?: HistoryDetailSource;
  snapshot?: HistoryCardSnapshot | null;
  error?: string;
  onRetry?: () => void;
  attachmentHandlers?: BubbleAttachmentHandlers;
}

function renderOptionRow(opt: HistorySnapshotOption): HTMLLIElement {
  const li = document.createElement("li");
  li.className = `hd-opt-item${opt.selected ? " is-selected" : ""}`;
  if (opt.selected) li.dataset.selected = "true";

  const head = document.createElement("div");
  head.className = "hd-opt-head";

  const label = document.createElement("span");
  label.className = "hd-opt-label";
  renderMarkdownInline(label, opt.label);
  head.appendChild(label);

  const badges = document.createElement("span");
  badges.className = "hd-opt-badges";
  if (opt.recommended) {
    const rec = document.createElement("span");
    rec.className = "hd-opt-rec";
    rec.textContent = t("card.recommended");
    badges.appendChild(rec);
  }
  if (opt.selected) {
    const sel = document.createElement("span");
    sel.className = "hd-opt-selected-badge";
    sel.setAttribute("data-testid", "history-detail-selected-badge");
    sel.append(icon("check"), document.createTextNode(t("history.detail.selected")));
    badges.appendChild(sel);
  }
  if (badges.childNodes.length) head.appendChild(badges);
  li.appendChild(head);

  if (opt.description) {
    const desc = document.createElement("p");
    desc.className = "hd-opt-desc";
    renderMarkdownInline(desc, opt.description);
    li.appendChild(desc);
  }
  return li;
}

function renderSectionHeading(titleText: string, badgeText?: string): HTMLElement {
  const head = document.createElement("div");
  head.className = "hd-sec-head";
  const h = document.createElement("h4");
  h.className = "hd-sec-title";
  h.textContent = titleText;
  head.appendChild(h);
  if (badgeText) {
    const pill = document.createElement("span");
    pill.className = "hd-sec-pill";
    pill.textContent = badgeText;
    head.appendChild(pill);
  }
  return head;
}

/** Pure DOM renderer for the history detail body (also unit-testable with mini-dom). */
export function renderHistoryDetailBody(container: HTMLElement, state: HistoryDetailRenderState): void {
  const { record, status, detailSource, snapshot, error, onRetry } = state;
  disconnectHorizontalEdgeFades(container);
  container.replaceChildren();

  // 1. Meta header card (bot, source, kind, timestamp, card title)
  const meta = document.createElement("section");
  meta.className = "hd-meta-card";
  meta.setAttribute("data-testid", "history-detail-meta");

  const metaTop = document.createElement("div");
  metaTop.className = "hd-meta-top";
  if (record.agent && isValidBotName(record.agent)) {
    metaTop.appendChild(avatarImg(record.agent, "bot-av-hist"));
  }
  const src = document.createElement("span");
  src.className = `hist-src src-${record.source}`;
  src.textContent = record.source === "sandbox" ? t("history.source.sandbox") : (SOURCE_LABEL[record.source] ?? record.source);
  const who = document.createElement("b");
  who.className = "hd-who";
  who.textContent = record.agent ? `${resolveAgentDisplayName(record.agent)} #${record.itemNumber}` : `#${record.itemNumber}`;
  const kind = document.createElement("span");
  kind.className = `hd-kind-badge kind-${record.kind}`;
  kind.textContent = t(KIND_KEY[record.kind]);
  metaTop.append(src, who, kind);
  if (record.actionOutcome || record.handling === "record_only") {
    const pill = document.createElement("span");
    pill.className = "hd-handling-badge";
    pill.setAttribute("data-testid", "history-detail-handling-pill");
    pill.textContent = historyHandling(record);
    metaTop.append(pill);
  }

  const metaSub = document.createElement("div");
  metaSub.className = "hd-meta-sub";
  const time = document.createElement("time");
  time.className = "hd-time";
  time.dateTime = new Date(record.answeredAt).toISOString();
  time.textContent = formatAnsweredAtDetail(record.answeredAt);
  metaSub.appendChild(time);
  if (record.source === "inbox") {
    const askId = extractInboxAskId(record.cardId);
    if (askId) metaSub.appendChild(createAskIdCopyButton(askId, { testid: `history-detail-askid-copy-${askId}`, style: "compact" }));
  }

  const title = document.createElement("h3");
  title.className = "hd-title";
  title.setAttribute("data-testid", "history-detail-title");
  title.textContent = record.title || `#${record.itemNumber}`;

  meta.append(metaTop, metaSub, title);
  // Item #445: the question's media (kept for the newest answers per bot), opened fullscreen.
  const questionMedia = renderHistoryMedia(record, (assets, idx) => state.attachmentHandlers?.onOpenMedia(assets, idx));
  if (questionMedia) {
    questionMedia.classList.add("hd-media");
    meta.appendChild(questionMedia);
  }
  container.appendChild(meta);

  // 2. Your Answer highlight section
  const answerSec = document.createElement("section");
  answerSec.className = `hd-sec hd-answer-card kind-${record.kind}`;
  answerSec.setAttribute("data-testid", "history-detail-answer");
  answerSec.appendChild(renderSectionHeading(t("history.detail.yourAnswer")));

  const answerText = document.createElement("p");
  answerText.className = "hd-answer-text";
  answerText.textContent = record.summary ? localizeHistorySummary(record.summary, record.kind) : t(KIND_KEY[record.kind]);
  answerSec.appendChild(answerText);
  if (record.actionOutcome) {
    const row = document.createElement("p");
    row.className = "hd-answer-note-body";
    row.setAttribute("data-testid", "history-detail-action");
    row.textContent = actionReceipt(record.actionOutcome);
    answerSec.appendChild(row);
  }

  const note = snapshot?.note?.trim();
  if (note && note !== record.summary.trim() && !record.summary.includes(note)) {
    const noteBox = document.createElement("div");
    noteBox.className = "hd-answer-note";
    const noteLabel = document.createElement("span");
    noteLabel.className = "hd-answer-note-label";
    noteLabel.textContent = t("history.detail.note");
    const noteBody = document.createElement("p");
    noteBody.className = "hd-answer-note-body";
    noteBody.textContent = localizeHistorySummary(note);
    noteBox.append(noteLabel, noteBody);
    answerSec.appendChild(noteBox);
  }
  if (record.codexReceipt) answerSec.appendChild(receiptView(record.codexReceipt));
  const hasPerQuestionAttachments =
    status === "ready" &&
    detailSource !== "summary-only" &&
    Array.isArray(snapshot?.questions) &&
    snapshot.questions.some((q) => Array.isArray(q.attachments) && q.attachments.length > 0);
  const attHandlers: BubbleAttachmentHandlers = state.attachmentHandlers ?? {
    onOpenMedia: () => {},
    onOpenText: () => {},
  };
  const attachments: ChatAttachment[] = snapshot?.attachments?.length
    ? snapshot.attachments
    : record.attachments?.length
      ? record.attachments
      : [];
  if (attachments.length > 0 && !hasPerQuestionAttachments) {
    const attBox = document.createElement("div");
    attBox.className = "hd-attachments";
    attBox.setAttribute("data-testid", "history-detail-attachments");
    attBox.appendChild(renderBubbleAttachments(attachments, attHandlers));
    answerSec.appendChild(attBox);
  }
  container.appendChild(answerSec);

  // 3. Loading / Error / Summary-only / Detail sections
  if (status === "loading") {
    const loading = document.createElement("div");
    loading.className = "hd-loading";
    loading.setAttribute("role", "status");
    loading.setAttribute("data-testid", "history-detail-loading");
    const spinner = document.createElement("span");
    spinner.className = "hd-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = t("history.detail.loading");
    loading.append(spinner, label);
    container.appendChild(loading);
    return;
  }

  if (status === "error") {
    const errBox = document.createElement("div");
    errBox.className = "hd-notice is-error";
    errBox.setAttribute("role", "alert");
    errBox.setAttribute("data-testid", "history-detail-error");
    const msg = document.createElement("p");
    msg.className = "hd-notice-text";
    msg.textContent = t("history.detail.failed", { err: error ?? "" });
    errBox.append(icon("disconnect"), msg);
    if (onRetry) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn paper hd-retry-btn";
      btn.setAttribute("data-testid", "history-detail-retry");
      btn.textContent = t("queue.retry");
      btn.addEventListener("click", onRetry);
      errBox.appendChild(btn);
    }
    container.appendChild(errBox);
    return;
  }

  if (!snapshot || detailSource === "summary-only") {
    const notice = document.createElement("div");
    notice.className = "hd-notice";
    notice.setAttribute("role", "note");
    notice.setAttribute("data-testid", "history-detail-summary-only");
    const msg = document.createElement("p");
    msg.className = "hd-notice-text";
    msg.textContent = t("history.detail.summaryOnly");
    notice.append(icon("page"), msg);
    container.appendChild(notice);
    return;
  }

  // 4. Original Question & Options section
  const hasMultiQuestions = Array.isArray(snapshot.questions) && snapshot.questions.length > 0;
  const hasSingleQuestion = Boolean(snapshot.question || (snapshot.options && snapshot.options.length > 0));
  if (hasMultiQuestions || hasSingleQuestion) {
    const qSec = document.createElement("section");
    qSec.className = "hd-sec hd-questions-sec";
    qSec.setAttribute("data-testid", "history-detail-questions");
    qSec.appendChild(renderSectionHeading(t("history.detail.question")));

    if (hasMultiQuestions) {
      const total = snapshot.questions!.length;
      snapshot.questions!.forEach((q, idx) => {
        const block = document.createElement("div");
        block.className = "hd-q-block";
        const qHead = document.createElement("div");
        qHead.className = "hd-q-head";
        if (total > 1) {
          const step = document.createElement("span");
          step.className = "hd-q-step";
          step.textContent = t("card.questionStep", { step: idx + 1, n: total });
          qHead.appendChild(step);
        }
        const ask = document.createElement("p");
        ask.className = "hd-question-prompt";
        renderMarkdownInline(ask, q.ask);
        qHead.appendChild(ask);
        block.appendChild(qHead);

        if (q.options?.length) {
          const ul = document.createElement("ul");
          ul.className = "hd-opt-list";
          for (const opt of q.options) ul.appendChild(renderOptionRow(opt));
          block.appendChild(ul);
        }
        if (q.answer) {
          const ansLine = document.createElement("p");
          ansLine.className = "hd-q-answer";
          const tag = document.createElement("span");
          tag.className = "hd-q-answer-label";
          tag.textContent = t("history.detail.answerLabel");
          ansLine.append(tag, document.createTextNode(localizeHistorySummary(q.answer)));
          block.appendChild(ansLine);
        }
        if (q.attachments?.length) {
          const qAttBox = document.createElement("div");
          qAttBox.className = "hd-attachments hd-q-attachments";
          qAttBox.setAttribute("data-testid", `history-detail-q-attachments-${idx}`);
          qAttBox.appendChild(renderBubbleAttachments(q.attachments, attHandlers));
          block.appendChild(qAttBox);
        }
        qSec.appendChild(block);
      });
    } else {
      if (snapshot.question) {
        const prompt = document.createElement("p");
        prompt.className = "hd-question-prompt";
        renderMarkdownInline(prompt, snapshot.question);
        qSec.appendChild(prompt);
      }
      if (snapshot.options?.length) {
        const ul = document.createElement("ul");
        ul.className = "hd-opt-list";
        for (const opt of snapshot.options) ul.appendChild(renderOptionRow(opt));
        qSec.appendChild(ul);
      }
    }
    container.appendChild(qSec);
  }

  // 5. Original Text / Explanation section (Item #368 shared Markdown renderer + 52-orig-markdown.css)
  if (snapshot.original) {
    const origSec = document.createElement("section");
    origSec.className = "hd-sec or-sec hd-orig-sec";
    origSec.setAttribute("data-testid", "history-detail-original");
    origSec.appendChild(
      renderSectionHeading(
        t("history.detail.original"),
        detailSource === "orca-live" ? t("history.detail.sourceOrcaLive") : undefined,
      ),
    );
    const md = document.createElement("div");
    md.className = "or-text orig-md hd-orig-md";
    md.setAttribute("data-testid", "history-detail-markdown");
    renderMarkdownBlock(md, snapshot.original);
    origSec.appendChild(md);
    container.appendChild(origSec);
  }

  // 6. Done means section (Markdown rendered)
  if (snapshot.doneMeans) {
    const doneSec = document.createElement("section");
    doneSec.className = "hd-sec or-sec hd-done-sec";
    doneSec.setAttribute("data-testid", "history-detail-done");
    doneSec.appendChild(renderSectionHeading(t("history.detail.doneMeans")));
    const md = document.createElement("div");
    md.className = "or-text orig-md hd-orig-md";
    renderMarkdownBlock(md, snapshot.doneMeans);
    doneSec.appendChild(md);
    container.appendChild(doneSec);
  }

  // 7. Links section (strictly http:/https: via sanitizeHttpUrl)
  if (snapshot.links?.length) {
    const safeLinks = snapshot.links
      .map((l) => {
        const url = sanitizeHttpUrl(l.url);
        return url ? { label: l.label || url, url } : null;
      })
      .filter((l): l is { label: string; url: string } => l !== null);
    if (safeLinks.length) {
      const linksSec = document.createElement("section");
      linksSec.className = "hd-sec hd-links-sec";
      linksSec.setAttribute("data-testid", "history-detail-links");
      linksSec.appendChild(renderSectionHeading(t("history.detail.links")));
      const ul = document.createElement("ul");
      ul.className = "hd-links-list";
      for (const link of safeLinks) {
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.className = "orig-md-link hd-link";
        a.href = link.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = link.label;
        li.appendChild(a);
        ul.appendChild(li);
      }
      linksSec.appendChild(ul);
      container.appendChild(linksSec);
    }
  }
}

// ---------------------------------------------------------------------------
// Sheet drill-down controller
// ---------------------------------------------------------------------------

let detailGen = 0;
let activeAbort: AbortController | null = null;
let activeReturnFocus: HTMLElement | null = null;
let activeState: HistoryDetailRenderState | null = null;
let historyTextPreview: PlainTextPreviewController | null = null;
let openMediaCallback: ((agent: string, assets: MediaAsset[], startIndex: number) => void) | null = null;

function detailAttachmentHandlers(agent: string): BubbleAttachmentHandlers {
  return {
    onOpenMedia: (assets, startIndex) => {
      if (!assets.length || !openMediaCallback) return;
      openMediaCallback(agent, assets, startIndex);
    },
    onOpenText: (att) => {
      historyTextPreview?.open(att);
    },
  };
}

/** Closes the History Detail plain-text preview modal if open; returns true when it was open. */
export function closeHistoryTextPreview(): boolean {
  return historyTextPreview?.close() ?? false;
}

function sheetEls() {
  return {
    sheet: document.getElementById("historySheet"),
    listView: document.getElementById("historyListView"),
    detailView: document.getElementById("historyDetailView"),
    detailBody: document.getElementById("historyDetailBody"),
    backBtn: document.getElementById("historyDetailBack"),
  };
}

export function isHistoryDetailOpen(): boolean {
  const { detailView } = sheetEls();
  return Boolean(detailView && !detailView.hidden);
}

/** Switches #historySheet from list view to detail view and fetches `GET /api/history/:id`. */
export async function openHistoryDetail(record: HistoryRecord, triggerEl?: HTMLElement | null): Promise<void> {
  const { sheet, listView, detailView, detailBody, backBtn } = sheetEls();
  if (!sheet || !listView || !detailView || !detailBody) return;

  activeAbort?.abort();
  const abort = typeof AbortController === "function" ? new AbortController() : null;
  activeAbort = abort;
  const gen = ++detailGen;
  activeReturnFocus = triggerEl ?? null;

  sheet.dataset.view = "detail";
  listView.hidden = true;
  detailView.hidden = false;
  overlays.open(detailView, () => $("historyDetailBack").click(), () => !detailView.hidden);
  detailBody.scrollTop = 0;

  const handlers = detailAttachmentHandlers(record.agent || record.source);
  const loadingState: HistoryDetailRenderState = { record, status: "loading", attachmentHandlers: handlers };
  activeState = loadingState;
  renderHistoryDetailBody(detailBody, loadingState);
  if (backBtn && typeof backBtn.focus === "function") backBtn.focus();

  const load = async () => {
    try {
      const res: HistoryDetailResponse = await fetchHistoryDetail(record.id, { signal: abort?.signal });
      if (gen !== detailGen || detailView.hidden) return;
      const readyState: HistoryDetailRenderState = {
        record: res.item,
        status: "ready",
        detailSource: res.detailSource,
        snapshot: res.snapshot,
        attachmentHandlers: detailAttachmentHandlers(res.item.agent || res.item.source),
      };
      activeState = readyState;
      renderHistoryDetailBody(detailBody, readyState);
    } catch (e) {
      if (gen !== detailGen || detailView.hidden) return;
      const errState: HistoryDetailRenderState = {
        record,
        status: "error",
        error: (e as Error)?.message || "unknown error",
        onRetry: () => {
          void openHistoryDetail(record, activeReturnFocus);
        },
        attachmentHandlers: handlers,
      };
      activeState = errState;
      renderHistoryDetailBody(detailBody, errState);
    }
  };
  await load();
}

/** Returns #historySheet to list view, cancelling any in-flight detail fetch. */
export function closeHistoryDetail(opts: { restoreFocus?: boolean } = {}): void {
  const { sheet, listView, detailView } = sheetEls();
  historyTextPreview?.close();
  detailGen++;
  activeAbort?.abort();
  activeAbort = null;
  activeState = null;

  if (sheet) sheet.dataset.view = "list";
  if (detailView) {
    detailView.hidden = true;
    overlays.remove(detailView);
  }
  if (listView) listView.hidden = false;

  const returnTo = activeReturnFocus;
  activeReturnFocus = null;
  if (opts.restoreFocus && returnTo && returnTo.isConnected && typeof returnTo.focus === "function") {
    returnTo.focus();
  }
}

/** Re-renders the currently visible detail view when the UI locale changes. */
export function refreshHistoryDetailLocale(): void {
  const { detailView, detailBody } = sheetEls();
  if (!detailView || detailView.hidden || !detailBody || !activeState) return;
  renderHistoryDetailBody(detailBody, activeState);
}

/** Wires the Back, Close, and attachment preview/viewer controls inside #historyDetailView. */
export function initHistoryDetailControls(
  onCloseSheet: () => void,
  onBack?: () => boolean,
  onOpenMedia?: (agent: string, assets: MediaAsset[], startIndex: number) => void,
): void {
  openMediaCallback = onOpenMedia ?? null;
  const previewEl = document.getElementById("historyTextPreview");
  const badgeEl = document.getElementById("historyTextBadge");
  const titleEl = document.getElementById("historyTextTitle");
  const bodyEl = document.getElementById("historyTextBody");
  const downloadEl = document.getElementById("historyTextDownload") as HTMLAnchorElement | null;
  const closeEl = document.getElementById("historyTextClose") as HTMLButtonElement | null;
  if (previewEl && badgeEl && titleEl && bodyEl && downloadEl && closeEl) {
    historyTextPreview = new PlainTextPreviewController({
      previewEl,
      badgeEl,
      titleEl,
      bodyEl,
      downloadEl,
      closeEl,
    });
  }
  $("historyDetailBack").addEventListener("click", () => {
    if (closeHistoryTextPreview()) return;
    if (onBack?.()) return;
    closeHistoryDetail({ restoreFocus: true });
  });
  $("historyDetailClose").addEventListener("click", onCloseSheet);
}
