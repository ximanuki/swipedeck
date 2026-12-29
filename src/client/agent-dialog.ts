import { showDialog } from "./overlay-stack";
import {
  CHAT_TEXT_MAX,
  nextPollDelayMs,
  POLL_ACTIVE_MS,
  recentAskedView,
  saidShownIn,
  shouldShowRecentFirst,
  type AgentThread,
  type ChatAttachment,
  type ChatChannel,
  type ChatMessage,
  type ChatQuery,
  type ChatQuote,
  type ChatReceipt,
  type ChatSend,
  type ChatSource,
} from "../shared/agent-chat";
import { copyChatQuote, makeChatQuote, restoredQuoteFor } from "../shared/chat-quote";
import { resolveBotMotion, type RailMotionKind } from "../shared/rail-motion";
import {
  agentUnreadCount,
  isChannelUnread,
  latestMessageAt,
  type ChatUnreadSummary,
} from "../shared/chat-unread";
import type { Card, HistoryRecord, HistoryResponse, MediaAsset } from "../shared/types";
import { canonicalAttachment, OptimisticChatStore, type RenderChatMessage } from "./agent-optimistic";
import { AgentThreadCache } from "./agent-thread-cache";
import { AmbiguousSendError, ApiError, apiGet, apiPost, newRequestId } from "./api";
import { avatarImg, resolveAgentDisplayName } from "./avatars";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import { ChatAttachmentsController, renderBubbleAttachments, retryFailedImages, type BubbleAttachmentHandlers } from "./chat-attachments";
import { holdReadingPlace, patchFeed, type FeedRow } from "./chat-feed";
import { createReactionBar, paintReactions, visibleReaction } from "./chat-reactions";
import { createMessageMenu, type MenuAction } from "./chat-message-menu";
import { createQuoteJumper, paintReplyBar, renderQuoteFrame, type QuoteLabels } from "./chat-quote-view";
import { bindFeedBotSwipe } from "./chat-swipe";
import {
  isHistoryBlockingBotSwipe,
  resolveTargetChannelForAgentSwitch,
  snapshotAgentOrder,
} from "./chat-swipe-model";
import { copyText } from "./clipboard";
import { reduced } from "./motion";
import { $ } from "./dom";
import { getLocale, t } from "./i18n";
import { formatThreadLiveness, type FormattedAgentLiveness } from "./liveness";
import { renderMarkdownBlock } from "./markdown";
import { disconnectHorizontalEdgeFades } from "./scroll-edge-fade";
import { recentReplyView, settleRecentFold } from "./recent-reply";
import { chatMotionSvg } from "./rail-motion";
import { icon } from "./icons";
import { createSessionSwitcher } from "./session-switcher";
import { findNewDividerIndex } from "./session-switcher-model";
import { bindAgentHeaderPull } from "./sheet-header-pull";
import { receiptView } from "./codex-receipt";
import { formatAnsweredAt } from "./sheets/history";
import { localizeHistorySummary } from "./history-detail";
import { renderHistoryMedia } from "./history-media";
import type { DeckState } from "./state";

interface DialogOptions {
  state: DeckState;
  demo: () => boolean;
  filter: (agent: string) => void;
  sound: () => void;
  haptic?: () => void;
  openMedia?: (agent: string, assets: MediaAsset[], startIndex: number, onClosed: () => void) => void;
  getUnread?: () => ChatUnreadSummary;
  onViewedChannel?: (channelKey: string) => void;
  onHistorySync?: () => void;
  onMarkChannelRead?: (channelKey: string, readAt?: number) => void;
  onChatActivity?: (agent: string) => void;
  onChannelsChanged?: () => void;
  getOrderedAgents?: () => string[];
  initialChannelForAgent?: (agent: string) => string | undefined;
  openHistoryDetail?: (record: HistoryRecord, onClosed: () => void) => void;
}
const text = (cls: string, value: string) => {
  const node = document.createElement("div");
  node.className = cls;
  node.textContent = value;
  return node;
};
const note = (value: string) => text("thread-note",value);
const sameIds = (a: readonly string[] | undefined, b: readonly string[] | undefined) => {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

interface FailedBubbleHandlers {
  onResend: (message: RenderChatMessage) => void;
  onRestoreDraft: (message: RenderChatMessage) => void;
  onDismiss: (message: RenderChatMessage) => void;
  showRestore: (message: RenderChatMessage) => boolean;
}

export interface BubbleQuoteView {
  labels: QuoteLabels;
  onJump: (quote: ChatQuote) => void;
}

const CONFIRMED_STATUSES = new Set(["accepted", "queued", "received", "demo"]);

export function bubble(
  message: RenderChatMessage,
  handlers: BubbleAttachmentHandlers,
  failedHandlers?: FailedBubbleHandlers,
  quoteView?: BubbleQuoteView,
  opts?: { channelSource?: ChatSource },
) {
  const mine = message.role === "owner";
  const row = document.createElement("div");
  row.className = "thread-line" + (mine ? " out" : "");
  row.dataset.role = message.role;
  row.dataset.state = message.status;
  row.dataset.msgId = message.id;
  if (message.optimistic) row.dataset.optimistic = "true";
  const hasAtt = Boolean(message.attachments?.length);
  if (hasAtt) row.classList.add("has-attachments");
  if (mine && hasAtt) row.append(renderBubbleAttachments(message.attachments!, handlers));
  const quote = mine && quoteView ? message.quote : undefined;
  if (message.text || !hasAtt || quote) {
    const body = document.createElement("div");
    body.className = "thread-copy";
    body.dir = "auto";
    if (message.role === "agent") {
      body.classList.add("is-md");
      renderMarkdownBlock(body, message.text, { chat: true });
      // A reply with a table or code (also inside a fold) takes the full feed width, so less has to
      // scroll. A fold alone keeps the usual bubble width.
      if (body.querySelector(".md-scroll-frame")) row.classList.add("is-wide");
    } else if (quote && quoteView) {
      body.classList.add("has-quote");
      body.append(renderQuoteFrame(quote, quoteView.labels, quoteView.onJump));
      if (message.text) {
        const words = document.createElement("span");
        words.className = "thread-copy-text";
        words.dir = "auto";
        words.textContent = message.text;
        body.append(words);
      }
    } else {
      body.textContent = message.text;
    }
    row.append(body);
  }
  if (!mine && hasAtt) row.append(renderBubbleAttachments(message.attachments!, handlers));
  const meta = document.createElement("div");
  meta.className = "thread-meta";
  if (mine && message.status === "sending") {
    const spin = document.createElement("span");
    spin.className = "thread-spin";
    spin.setAttribute("aria-hidden", "true");
    meta.append(spin, document.createTextNode(formatAnsweredAt(message.at) + " · " + t("chat.sending")));
  } else if (mine && message.status === "unknown") {
    const dot = document.createElement("span");
    dot.className = "thread-uncertain-dot";
    dot.setAttribute("aria-hidden", "true");
    meta.append(dot, document.createTextNode(formatAnsweredAt(message.at) + " · " + t("chat.uncertainMeta")));
  } else if (mine && message.status === "failed") {
    const dot = document.createElement("span");
    dot.className = "thread-fail-dot";
    dot.setAttribute("aria-hidden", "true");
    meta.append(dot, document.createTextNode(formatAnsweredAt(message.at) + " · " + t("chat.sendFailed")));
  } else if (mine && opts?.channelSource === "inbox" && (message.status === "queued" || message.status === "received")) {
    const stage: "saved" | "picked" | "replied" =
      message.status === "queued" ? "saved" : message.replied ? "replied" : "picked";
    row.dataset.inboxStage = stage;
    const stageEl = document.createElement("span");
    stageEl.className = "thread-stage is-" + stage;
    stageEl.setAttribute("data-testid", "thread-inbox-stage");
    stageEl.dataset.stage = stage;
    if (stage === "replied") {
      const checkIco = icon("check");
      checkIco.classList.add("thread-stage-check");
      stageEl.append(checkIco, document.createTextNode(t("chat.inboxReplied")));
    } else {
      const dot = document.createElement("span");
      dot.className = "thread-stage-dot is-" + stage;
      dot.setAttribute("aria-hidden", "true");
      stageEl.append(dot, document.createTextNode(t(stage === "saved" ? "chat.inboxSaved" : "chat.inboxPicked")));
    }
    meta.append(document.createTextNode(formatAnsweredAt(message.at) + " · "), stageEl);
  } else {
    const statusLabel = mine && message.status !== "demo" ? " · " + t("chat." + message.status) : "";
    // A reply dated back to where it belongs: a quiet note of when it really arrived. It sits in the
    // same run of text as the time ("08:02 · 10:40 に届いた"), spaced like "09:00 · 受け取り済み".
    if (!mine && message.arrivedAt !== undefined && message.arrivedAt > message.at) {
      const late = document.createElement("span");
      late.className = "thread-late";
      late.setAttribute("data-testid", "thread-late");
      const time = formatAnsweredAt(message.arrivedAt);
      late.textContent = t("chat.arrivedLate", { time });
      late.title = t("chat.arrivedLateTitle", { time });
      const line = document.createElement("span");
      line.append(document.createTextNode(formatAnsweredAt(message.at) + " · "), late);
      meta.append(line);
    } else {
      meta.textContent = formatAnsweredAt(message.at) + statusLabel;
    }
  }
  row.append(meta);
  if (mine && message.status === "failed" && failedHandlers) {
    const actions = document.createElement("div");
    actions.className = "thread-fail-actions";
    actions.setAttribute("data-testid", "thread-fail-actions");
    const resendBtn = document.createElement("button");
    resendBtn.type = "button";
    resendBtn.className = "thread-fail-btn";
    resendBtn.setAttribute("data-testid", "thread-resend-btn");
    resendBtn.textContent = t("chat.resend");
    resendBtn.addEventListener("click", () => failedHandlers.onResend(message));
    // The quoted message is gone: resending the same request can only fail again.
    if (message.errorCode !== "quote_unavailable") actions.append(resendBtn);
    if (failedHandlers.showRestore(message)) {
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "thread-fail-btn";
      restoreBtn.setAttribute("data-testid", "thread-restore-btn");
      restoreBtn.textContent = t("chat.restoreDraft");
      restoreBtn.addEventListener("click", () => failedHandlers.onRestoreDraft(message));
      actions.append(restoreBtn);
    }
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "thread-fail-btn is-muted";
    dismissBtn.setAttribute("data-testid", "thread-dismiss-btn");
    dismissBtn.textContent = t("chat.dismissFailed");
    dismissBtn.addEventListener("click", () => failedHandlers.onDismiss(message));
    actions.append(dismissBtn);
    row.append(actions);
  }
  return row;
}

export function initAgentDialog(d: DialogOptions) {
  const dialog = $("agentDialog") as HTMLDialogElement;
  const feed = $("agentFeed");
  const draft = $("agentDraft") as HTMLTextAreaElement;
  const send = $("agentSend") as HTMLButtonElement;
  const form = $("agentEditor") as HTMLFormElement;
  const queue = $("agentQueue") as HTMLButtonElement;
  const historyBtn = $("agentHistory") as HTMLButtonElement;
  const historyBar = $("agentHistoryBar");
  const historyBack = $("agentHistoryBack") as HTMLButtonElement;
  const historyTitle = $("agentHistoryTitle");
  const status = $("agentStatus");
  const workerBar = $("agentWorkerBar");
  const workerIcon = $("agentWorkerIcon");
  const workerMain = $("agentWorkerMain");
  const workerSub = $("agentWorkerSub");
  const workerPill = $("agentWorkerPill");
  const workerToggle = $("agentWorkerToggle") as HTMLButtonElement;
  const workerList = $("agentWorkerList");
  const drafts = new Map<string,string>();
  /** Reply target per draft key; lives as long as the draft (channel switches, dialog close/open). */
  const quotes = new Map<string, ChatQuote>();
  const uncertain = new Map<string,ChatSend>();
  const samples = new Map<string, ChatMessage[]>();
  const threadCache = new AgentThreadCache();
  const optimistic = new OptimisticChatStore();
  const channelSendChains = new Map<string, Promise<void>>();
  const replyBar = $("agentReplyBar");
  const replyHead = $("agentReplyHead");
  const replySnippet = $("agentReplySnippet");
  const quoteToast = $("agentQuoteToast");
  const paintedMessages = new Map<string, RenderChatMessage>();
  let quoteToastTimer = 0;
  let paintHeld = false;
  const syncBadge = $("agentSyncBadge");
  const syncLabel = $("agentSyncLabel");
  const livenessEl = document.getElementById("agentLiveness");
  const livenessText = document.getElementById("agentLivenessText");
  let origin: ChatQuery | undefined;
  let data: AgentThread | undefined;
  let history = false;
  let unseenWhileInHistory = false;
  let generation = 0;
  let responseSeq = 0;
  let timer: number | undefined;
  let lastFeed = "";
  // The recent reply the reader unfolded ("read more"), by chat, time and words: kept across redraws.
  let recentOpenKey = "";
  let fetching = false;
  let suspended = false;
  /** Opened by a link (#411): show the conversation, but leave it unread until the owner acts in it. */
  let peek = false;
  let viewing: "sample" | "live" = "live";
  let workerDetailsOpen = false;
  let lastBannerIconKind: RailMotionKind | "" = "";
  let lastFaceRingKind: RailMotionKind | "" = "";
  let lastWorkerListSig = "";
  /** Unread arrival divider ("ここから新着 N件") for the channel just entered with unread replies. */
  let newDivider: { channelKey: string; count: number } | null = null;
  /** Top-rail bot order snapshotted when #agentDialog opens; fixed until the dialog closes. */
  let agentOrderSnapshot: string[] = [];
  /** Last viewed/selected channel per bot within the current open #agentDialog session. */
  const sessionChannels = new Map<string, string>();
  // A channel cache miss clears the feed, but the same bot's resolved header stays visible.
  const sessionLiveness = new Map<string, FormattedAgentLiveness>();
  /** Initial card origin preserved across bot swipe round-trips until #agentDialog closes. */
  let initialCardOrigin: ChatQuery | null = null;
  /** Pending horizontal slide direction for the next feed paint after a swipe switch. */
  let pendingFeedSlideStep: -1 | 1 | 0 = 0;
  const setRevalidating = (active: boolean) => {
    if (active) {
      dialog.dataset.revalidating = "true";
      syncLabel.textContent = t("chat.syncing");
      syncBadge.hidden = false;
    } else {
      delete dialog.dataset.revalidating;
      syncBadge.hidden = true;
      syncLabel.textContent = "";
    }
  };
  const channel = () => data?.channels.find(c => c.key === data?.selected);
  const isOfflineExternal = () => {
    if (viewing !== "live" || !origin) return false;
    const bot = d.state.bots.find(b => b.name === origin!.agent);
    return bot?.origin === "external" && bot.offline === true && channel()?.state !== "open";
  };
  const isDisconnectedInbox = () => {
    const target = channel();
    return viewing === "live" && target?.source === "inbox" && target.connected === false && !target.closed;
  };
  const draftKey = () => data?.selected && JSON.stringify([viewing,data.agent,data.selected]);
  const attachments = new ChatAttachmentsController({
    dialog,
    draft,
    status,
    getKey: draftKey,
    isDemo: () => viewing === "sample",
    isOpenAndWritable: () => dialog.open && !suspended && channel()?.state === "open" && !$("agentInput").hidden,
    onChange: () => enable(),
  });
  /** Shows the chat again once the viewer that covered it closes. False if it is gone or already open. */
  const resume = (savedScroll: number): boolean => {
    suspended = false;
    if (!origin || dialog.open) return false;
    dialog.dataset.resuming = "1";
    markBackdropOpened(dialog);
    showDialog(dialog);
    delete dialog.dataset.resuming;
    if (data) {
      // A poll that landed meanwhile drew the composer for a closed chat: "+" off, destination hidden (#567).
      syncSwitcher();
      editor();
    }
    adjustHeight();
    feed.scrollTop = savedScroll;
    return true;
  };
  const bubbleHandlers: BubbleAttachmentHandlers = {
    onOpenMedia: (assets, startIndex) => {
      if (!data || !assets.length || !d.openMedia) return;
      const agent = data.agent;
      const savedScroll = feed.scrollTop;
      switcher.close(false);
      suspended = true;
      dialog.close();
      d.openMedia(agent, assets, startIndex, () => {
        resume(savedScroll);
      });
    },
    onOpenText: (att) => attachments.openTextPreview(att),
  };
  const keep = () => {
    const key = draftKey();
    if (!key) return;
    if (draft.value) drafts.set(key,draft.value);
    else drafts.delete(key);
  };
  const fitInput = () => {
    draft.style.height = "auto";
    draft.style.height = draft.scrollHeight + "px";
  };
  const enable = () => {
    const key = draftKey();
    const offlineExt = isOfflineExternal();
    const lock = !key;
    const lost = key && uncertain.get(key);
    const readyIds = attachments.readyIds(key);
    const uploading = attachments.isUploading(key);
    const hasContent = Boolean(draft.value.trim()) || readyIds.length > 0;
    const sameLost = Boolean(
      lost && draft.value.trim() === lost.text && sameIds(lost.attachmentIds, readyIds) &&
        (lost.quote?.messageId ?? null) === ((key && quotes.get(key)?.messageId) ?? null),
    );
    draft.disabled = offlineExt;
    draft.readOnly = offlineExt || !!lock;
    send.disabled = offlineExt || !!lock || uploading || !hasContent || sameLost || channel()?.state !== "open";
    attachments.render(offlineExt || !!lock);
  };
  const setStatus = (message: string, withRetry = false, inboxOffline = false) => {
    attachments.clearAttachStatus();
    if (inboxOffline) status.dataset.inboxOffline = "true";
    else delete status.dataset.inboxOffline;
    if (!withRetry || !message) {
      delete status.dataset.hasRetry;
      status.textContent = message;
      return;
    }
    status.dataset.hasRetry = "true";
    const textSpan = document.createElement("span");
    textSpan.className = "thread-status-text";
    textSpan.textContent = message;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "thread-retry";
    btn.setAttribute("data-testid", "agent-retry-btn");
    btn.textContent = t("chat.retry");
    btn.addEventListener("click", () => {
      if (!fetching) void read(data?.selected, !!data);
    });
    status.replaceChildren(textSpan, btn);
  };
  const speakerOf = (role: ChatMessage["role"]) =>
    role === "owner" ? t("chat.quote.you") : resolveAgentDisplayName(data?.agent ?? origin?.agent ?? "");
  const quoteLabels: QuoteLabels = {
    speaker: (q) => speakerOf(q.role),
    time: (q) => formatAnsweredAt(q.at),
    // English needs its own wording for the owner ("your message", not "You's message").
    jumpAria: (q, vars) => t(q.role === "owner" ? "chat.quote.jumpOwn" : "chat.quote.jump", vars),
  };
  const showQuoteToast = (message: string) => {
    clearTimeout(quoteToastTimer);
    quoteToast.textContent = message;
    quoteToast.dataset.show = "true";
    quoteToastTimer = window.setTimeout(() => {
      delete quoteToast.dataset.show;
      quoteToast.textContent = "";
    }, 2400);
  };
  const reactions = createReactionBar($("agentInput"), () => paintFeed(), () => showQuoteToast(t("chat.react.canceled")));
  const reactionWrites = new Map<string, { done: Promise<void>; emoji?: string }>();
  let readBadges = new Map<string, ChatMessage["reactions"]>();
  const sampleIds = new Set<string>();
  // Adding or removing one, not showing it. A disconnected Inbox chat stays open: the event waits in
  // the ledger for the agent's next poll, exactly like a message.
  function canReact(m: RenderChatMessage) {
    return !history && !m.optimistic && CONFIRMED_STATUSES.has(m.status) && channel()?.state === "open" &&
      !channel()?.closed && !isOfflineExternal() &&
      (m.status !== "demo" || sampleIds.has(m.id));
  }
  // Keep the new badge visible between the deadline and the receipt, even across a poll.
  function pendingEmoji(id: string) {
    const pending = reactions.current();
    if (pending?.id === id) return pending.emoji;
    if (reactionWrites.size) return reactionWrites.get(JSON.stringify([data?.selected, id]))?.emoji;
  }
  function selectedReaction(m: RenderChatMessage) {
    const current = visibleReaction(m.reactions, pendingEmoji(m.id));
    return current?.by === "owner" ? current.emoji : undefined;
  }
  function react(id: string, emoji: string) {
    const m = paintedMessages.get(id);
    const key = draftKey();
    if (!data?.selected || !key || !m || !canReact(m)) return;
    const { agent, selected } = data;
    const mode = viewing;
    const address = JSON.stringify([selected, id]);
    const remove = selectedReaction(m) === emoji;
    if (remove && reactions.current()?.id === id) return reactions.cancel();
    // Freeze the channel before the timer starts. Order writes to one bubble, even across a switch.
    const dispatch = () => {
      const update = (reactionWrites.get(address)?.done ?? Promise.resolve()).then(async () => {
        const { message } = await apiPost<{ message: ChatMessage }>("/api/agent/reaction", {
          agent, channel: selected, messageId: id, emoji, action: remove ? "remove" : "add",
        });
        if (message.id !== id) throw Error("reaction receipt mismatch");
        if (fetching) readBadges.set(address, message.reactions);
        const current = data && draftKey() === key ? data.messages.find(row => row.id === id) : undefined;
        const cached = current ?? threadCache.get(mode, { agent, channel: selected })?.messages.find(row => row.id === id);
        if (cached) {
          cached.reactions = message.reactions;
          threadCache.upsertMessage(mode, agent, selected, cached, ++responseSeq);
        }
      }).catch(e => {
        if (dialog.open && draftKey() === key) {
          showQuoteToast(t(e instanceof AmbiguousSendError ? "chat.react.unknown" : "chat.react.error"));
          if (e instanceof AmbiguousSendError) void read(selected, true);
        }
      }).finally(() => {
        if (reactionWrites.get(address)?.done !== update) return;
        reactionWrites.delete(address);
        if (dialog.open && draftKey() === key) paintFeed();
      });
      reactionWrites.set(address, { done: update, emoji: remove ? undefined : emoji });
    };
    if (remove) dispatch();
    else {
      const atEnd = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 32;
      reactions.start(id, emoji, dispatch);
      if (atEnd) feed.scrollTop = feed.scrollHeight;
    }
  }
  const renderReplyBar = () => {
    const key = draftKey();
    const q = key ? quotes.get(key) : undefined;
    const visible = Boolean(q) && dialog.open && !history && !$("agentInput").hidden && !isOfflineExternal();
    const wasHidden = replyBar.hidden;
    const atEnd = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 32;
    paintReplyBar(
      { bar: replyBar, head: replyHead, snippet: replySnippet },
      visible && q
        ? { head: t(q.role === "owner" ? "chat.quote.replyingOwn" : "chat.quote.replying", { who: speakerOf(q.role), time: formatAnsweredAt(q.at) }), snippet: q.snippet }
        : null,
    );
    if (wasHidden && visible && atEnd) feed.scrollTop = feed.scrollHeight;
  };
  const sameQuote = (a: ChatQuote | undefined, b: ChatQuote | undefined) => (a?.messageId ?? null) === (b?.messageId ?? null);
  const syncHistoryChrome = () => {
    dialog.dataset.view = history ? "history" : "messages";
    historyBtn.setAttribute("aria-pressed", String(history));
    const canReturn = Boolean(data?.channels.length);
    const readOnlyHistory = history && !canReturn;
    const label = readOnlyHistory
      ? t("chat.historyTitle")
      : history
        ? t("chat.historyClose")
        : t("chat.historyOpen");
    historyBtn.setAttribute("aria-label", label);
    historyBtn.title = label;
    if (readOnlyHistory) historyBtn.setAttribute("aria-disabled", "true");
    else historyBtn.removeAttribute("aria-disabled");
    historyBar.hidden = !history;
    historyBack.hidden = !canReturn;
    const count = data?.history.length ?? 0;
    historyTitle.textContent = count > 0 ? t("chat.historyCount", { n: count }) : t("chat.historyTitle");
  };
  const openRecordDetail = (item: HistoryRecord) => {
    if (!d.openHistoryDetail) return;
    const savedScroll = feed.scrollTop;
    const savedId = item.id;
    switcher.close(false);
    suspended = true;
    dialog.close();
    d.openHistoryDetail(item, () => {
      if (!resume(savedScroll)) return;
      const rowBtn = Array.from(feed.querySelectorAll<HTMLButtonElement>("button[data-history-id]")).find(
        (el) => el.dataset.historyId === savedId,
      );
      if (rowBtn && typeof rowBtn.focus === "function") rowBtn.focus();
    });
  };
  const editor = () => {
    const offlineExt = isOfflineExternal();
    const inputWrap = $("agentInput");
    if (history) {
      if (offlineExt) {
        inputWrap.hidden = false;
        inputWrap.classList.add("is-offline-readonly");
        dialog.dataset.offlineExternal = "true";
        draft.placeholder = t("chat.offlineDraftPlaceholder");
        draft.setAttribute("aria-label", draft.placeholder);
        setStatus(t("chat.offlineReadOnlyStatus"));
        enable();
      } else {
        inputWrap.hidden = true;
        inputWrap.classList.remove("is-offline-readonly");
        delete dialog.dataset.offlineExternal;
        attachments.render(true);
        if (!data?.channels.length && !data?.history.length) {
          setStatus(t(data?.unavailable ? "chat.offline" : "chat.unsupported"));
        } else {
          setStatus("");
        }
      }
      renderReplyBar();
      return;
    }
    const target = channel();
    const key = draftKey();
    const blocked = !key || target?.state !== "open";
    inputWrap.hidden = blocked && !offlineExt;
    inputWrap.classList.toggle("is-offline-readonly", offlineExt);
    if (offlineExt) dialog.dataset.offlineExternal = "true";
    else delete dialog.dataset.offlineExternal;
    const agent = origin?.agent ? resolveAgentDisplayName(origin.agent) : "";
    draft.placeholder = offlineExt ? t("chat.offlineDraftPlaceholder") : t("chat.draft",{agent});
    draft.setAttribute("aria-label",draft.placeholder);
    send.setAttribute("aria-label",t("chat.send",{agent}));
    send.title = t("chat.send",{agent}) + " · " + t("chat.keyboard");
    if (offlineExt) setStatus(t("chat.offlineReadOnlyStatus"));
    else if (key && (uncertain.has(key) || optimistic.hasUncertain(key))) setStatus(t("chat.unknown"), true);
    else if (target?.state === "paused") setStatus(t("chat.paused"));
    else if (target?.state === "offline" || (!target && data?.unavailable)) setStatus(t("chat.offline"));
    else if (blocked) setStatus(t(!data?.channels.length ? "chat.unsupported" : origin?.cardId ? "chat.changed" : "chat.choose"));
    else if (!attachments.hasActiveError()) {
      // A routine poll must not shorten an attachment rejection's five-second lifetime.
      if (key && optimistic.hasSending(key)) setStatus(t("chat.sending"));
      else if (isDisconnectedInbox()) setStatus(t("chat.inboxOfflineBanner"), false, true);
      else if (data?.working) setStatus(t("chat.working", { agent }));
      else setStatus(viewing === "sample" ? t("chat.sample") : "");
    }
    enable();
    renderReplyBar();
  };
  const syncWorkerBar = () => {
    if (!dialog.open || !origin) return;
    const bot = d.state.bots.find((b) => b.name === origin!.agent);
    const key = draftKey();
    const liveSelf = Boolean(data?.working) || (!!key && optimistic.hasSending(key));
    const resolved = resolveBotMotion(
      bot
        ? {
            ...bot,
            ...(liveSelf && !bot.paused ? { selfWorking: true } : {}),
          }
        : liveSelf
          ? { paused: false, inProgress: 1, selfWorking: true, workerCount: 0, workers: [] }
          : null,
    );

    const faceSlot = $("agentFace");
    if (lastFaceRingKind !== resolved.kind) {
      lastFaceRingKind = resolved.kind;
      faceSlot.querySelector(".agent-face-ring")?.remove();
      if (resolved.kind !== "idle") {
        faceSlot.appendChild(chatMotionSvg(resolved.kind, 48, "agent-face-ring"));
      }
    }

    workerBar.dataset.motion = resolved.kind;
    workerBar.dataset.workers = String(resolved.workerCount);
    if (resolved.kind !== "worker" && resolved.kind !== "both") {
      workerBar.hidden = true;
      workerDetailsOpen = false;
      workerList.hidden = true;
      workerToggle.setAttribute("aria-expanded", "false");
      lastBannerIconKind = "";
      return;
    }

    workerBar.hidden = false;
    if (lastBannerIconKind !== resolved.kind) {
      lastBannerIconKind = resolved.kind;
      workerIcon.replaceChildren(chatMotionSvg(resolved.kind, 26, "worker-banner-svg"));
    }
    const n = resolved.workerCount;
    if (resolved.kind === "worker") {
      workerMain.textContent = t(n === 1 ? "chat.worker.onlyMainOne" : "chat.worker.onlyMain", { n });
      workerSub.textContent = t("chat.worker.onlySub");
      workerPill.textContent = t("chat.worker.onlyPill");
    } else {
      workerMain.textContent = t(n === 1 ? "chat.worker.bothMainOne" : "chat.worker.bothMain", { n });
      workerSub.textContent = t("chat.worker.bothSub");
      workerPill.textContent = t("chat.worker.bothPill");
    }

    const hasList = resolved.workers.length > 0;
    workerToggle.hidden = !hasList;
    if (!hasList) {
      workerDetailsOpen = false;
      workerList.hidden = true;
      workerToggle.setAttribute("aria-expanded", "false");
      workerList.replaceChildren();
      lastWorkerListSig = "";
      return;
    }

    workerToggle.textContent = t(workerDetailsOpen ? "chat.worker.hide" : "chat.worker.details");
    workerToggle.setAttribute("aria-expanded", String(workerDetailsOpen));
    workerList.hidden = !workerDetailsOpen;
    workerList.setAttribute("aria-label", t("chat.worker.listLabel"));

    const sig = JSON.stringify(resolved.workers);
    if (sig !== lastWorkerListSig) {
      lastWorkerListSig = sig;
      const frag = document.createDocumentFragment();
      for (const w of resolved.workers) {
        const li = document.createElement("li");
        li.className = "worker-banner-item";
        const dot = document.createElement("span");
        dot.className = "worker-banner-dot";
        dot.setAttribute("aria-hidden", "true");
        li.appendChild(dot);
        if (typeof w.itemNumber === "number") {
          const num = document.createElement("span");
          num.className = "worker-banner-num";
          num.textContent = `#${w.itemNumber}`;
          li.appendChild(num);
        }
        const lbl = document.createElement("span");
        lbl.className = "worker-banner-label";
        lbl.textContent = w.label;
        li.appendChild(lbl);
        frag.appendChild(li);
      }
      workerList.replaceChildren(frag);
    }
  };
  const syncCount = () => {
    if (!dialog.open || !origin) return;
    const n = d.state.unsnoozed().filter(card => card.botName === origin!.agent).length;
    const offlineExt = isOfflineExternal();
    const disconnectedInbox = isDisconnectedInbox();
    queue.disabled = (offlineExt || disconnectedInbox) && n === 0;
    queue.textContent = n
      ? t("chat.queue", { n })
      : offlineExt
        ? t("rail.status.offline")
        : disconnectedInbox
          ? t("chat.disconnected")
          : t("chat.activity");
    if (livenessEl && livenessText) {
      const bot = d.state.bots.find((b) => b.name === origin!.agent);
      let live = formatThreadLiveness(bot, data, d.state.clockOffsetMs);
      if (bot?.origin === "orca") {
        if (data && live) sessionLiveness.set(origin.agent, live);
        // Until the first read, the queue may only know an old Inbox timestamp.
        else if (!data && live?.liveness !== "active") live = sessionLiveness.get(origin.agent) ?? null;
      }
      if (live) {
        livenessEl.hidden = false;
        livenessEl.dataset.liveness = live.liveness;
        livenessText.textContent = live.text;
      } else {
        livenessEl.hidden = true;
        delete livenessEl.dataset.liveness;
        livenessText.textContent = "";
      }
    }
    syncWorkerBar();
  };
  const failedHandlers: FailedBubbleHandlers = {
    onResend: (msg) => {
      const target = channel();
      const key = draftKey();
      if (!data || !key || !target || target.state !== "open" || !msg.payload) return;
      const isLive = viewing === "live";
      const fromStore = optimistic.getRecoveryAttachments(key, msg.id, isLive);
      const resendAttachments = fromStore.length
        ? fromStore
        : (msg.attachments ?? []).map((a) => canonicalAttachment(a, isLive));
      const resendText = msg.payload.text;
      const resendQuote = msg.payload.quote;
      optimistic.remove(key, msg.id);
      // If composer still holds the auto-restored draft for this exact failed message, clear it cleanly.
      if (
        draft.value.trim() === resendText && sameIds(attachments.readyIds(key), msg.payload.attachmentIds) &&
        sameQuote(quotes.get(key), resendQuote)
      ) {
        draft.value = "";
        drafts.delete(key);
        quotes.delete(key);
        attachments.clearChannel(key);
        fitInput();
      }
      enqueueSend({
        target,
        key,
        agent: data.agent,
        trimmed: resendText,
        attachments: resendAttachments,
        optimisticAttachments: resendAttachments,
        ownedObjectUrls: [],
        quote: resendQuote,
      });
    },
    onRestoreDraft: (msg) => {
      const key = draftKey();
      if (!key || !msg.payload) return;
      const isLive = viewing === "live";
      const fromStore = optimistic.getRecoveryAttachments(key, msg.id, isLive);
      const restoreAttachments = fromStore.length
        ? fromStore
        : (msg.attachments ?? []).map((a) => canonicalAttachment(a, isLive));
      if (msg.payload.text) {
        draft.value = msg.payload.text;
        drafts.set(key, msg.payload.text);
      }
      if (restoreAttachments.length) {
        attachments.restoreReadyAttachments(key, restoreAttachments);
      }
      // The composer mirrors the failed row: its quote, or none (a reply target picked since then is
      // dropped). A refused quote is restored as plain words only; the owner decides whether to send again.
      const restoredQuote = restoredQuoteFor({ quote: msg.payload.quote, errorCode: msg.errorCode });
      if (restoredQuote) quotes.set(key, restoredQuote);
      else quotes.delete(key);
      fitInput();
      enable();
      renderReplyBar();
      draft.focus();
      paintFeed(false);
    },
    onDismiss: (msg) => {
      const key = draftKey();
      if (!key) return;
      optimistic.remove(key, msg.id);
      paintFeed(false);
      editor();
    },
    showRestore: (msg) => {
      if (!msg.payload) return false;
      const key = draftKey();
      const sameText = draft.value.trim() === msg.payload.text;
      const sameAtts = sameIds(attachments.readyIds(key), msg.payload.attachmentIds);
      const wantQuote = restoredQuoteFor({ quote: msg.payload.quote, errorCode: msg.errorCode });
      const sameQ = sameQuote(key ? quotes.get(key) : undefined, wantQuote);
      return !(sameText && sameAtts && sameQ);
    },
  };
  /**
   * Everything a message's row shows or acts on, for `patchFeed`: the message itself and what its
   * drawing reads from elsewhere (language, chat, names, the day that decides "09:00" or "12/23 09:00").
   */
  const rowKey = (m: RenderChatMessage) => JSON.stringify([
    getLocale(), viewing, data?.agent, data?.selected, { ...m, reactions: undefined },
    m.role === "owner" ? channel()?.source : null,
    speakerOf(m.role), formatAnsweredAt(m.at),
    m.arrivedAt === undefined ? null : formatAnsweredAt(m.arrivedAt),
    m.quote ? [speakerOf(m.quote.role), formatAnsweredAt(m.quote.at)] : null,
    m.status === "failed" ? failedHandlers.showRestore(m) : null,
    // A row without words has its menu button only while it can be replied to.
    m.text ? null : canReply(m),
  ]);
  const paintFeed = (follow = false) => {
    if (!data) return;
    // Selection mode owns the DOM of the selected row until it ends (polls would wipe the range).
    if (menu.isSelecting()) {
      paintHeld = true;
      return;
    }
    paintHeld = false;
    syncHistoryChrome();
    feed.setAttribute("aria-label",t(history ? "qz.history" : "chat.messages"));
    const curKey = draftKey();
    const mergedMessages = history ? [] : optimistic.merge(curKey, data.messages);
    const pending = reactions.current();
    const hasFailed = !history && mergedMessages.some((m) => m.status === "failed");
    const dividerCount = !history && newDivider && newDivider.channelKey === data.selected ? newDivider.count : 0;
    const key = JSON.stringify([
      data.agent,
      data.selected,
      history,
      dividerCount,
      history ? data.history : [
        mergedMessages, data.recent, Boolean(data.working), pending?.id, pending?.emoji, reactionWrites.size, channel()?.closed,
        hasFailed ? draft.value.trim() : "", hasFailed && curKey ? quotes.get(curKey)?.messageId ?? "" : "",
        channel()?.state ?? "",
        channel()?.source ?? "",
        channel()?.connected ?? "",
      ],
    ]);
    if (key === lastFeed && !follow) return;
    lastFeed = key;
    const top = feed.scrollTop;
    const atEnd = feed.scrollHeight - feed.clientHeight - top < 32;
    const keepPlace = !history && !follow && !atEnd ? holdReadingPlace(feed) : null;
    const content: Array<HTMLElement | FeedRow> = [];
    if (history) {
      for (const item of data.history) {
        const record = document.createElement("article");
        record.className = "thread-record";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "thread-record-btn";
        btn.dataset.historyId = item.id;
        btn.setAttribute("data-testid", `agent-history-row-${item.id}`);
        btn.setAttribute(
          "aria-label",
          t("history.openDetailAria", { agent: item.agent || item.source, n: item.itemNumber, title: item.title || `#${item.itemNumber}` }),
        );
        const main = document.createElement("div");
        main.className = "thread-record-main";
        const kind = t("history.kind." + item.kind);
        main.append(
          text("thread-meta", "#" + item.itemNumber + "　" + kind + "　" + formatAnsweredAt(item.answeredAt)),
          text("thread-subject", item.title),
          text("thread-answer", item.kind === "clarify" ? localizeHistorySummary(item.summary, item.kind) : item.summary),
        );
        if (item.codexReceipt) main.append(receiptView(item.codexReceipt));
        const chev = document.createElement("span");
        chev.className = "thread-record-chevron";
        chev.setAttribute("aria-hidden", "true");
        chev.appendChild(icon("chevronRight"));
        btn.append(main, chev);
        btn.addEventListener("click", () => openRecordDetail(item));
        record.append(btn);
        // Item #445: the answered question's media, opened in the card's fullscreen viewer.
        const media = renderHistoryMedia(item, (assets, idx) => bubbleHandlers.onOpenMedia?.(assets, idx));
        if (media) {
          record.classList.add("has-media");
          record.append(media);
        }
        content.push(record);
      }
    } else {
      const recent = data.recent;
      const messages = mergedMessages;
      const showRecent = () => {
        if (!recent) return;
        const latest = text("thread-recent","");
        latest.append(text("thread-meta",t("chat.preview")+" · "+formatAnsweredAt(recent.at)));
        // Orca's automatic resume (exact text, and not something the owner sent here) is one muted
        // line, never the English prompt itself. The server already swaps it; this guards old data.
        const view = recentAskedView(recent, messages);
        if (view.asked) latest.append(text("thread-subject", view.asked));
        if (view.autoResume) {
          const auto = text("thread-auto", t("chat.autoResume"));
          auto.setAttribute("data-testid", "chat-auto-resume");
          latest.append(auto);
        }
        if (recent.said && !saidShownIn(messages, recent.said)) {
          // The bot's own words: its whole reply from the journal, drawn like its reply bubbles (a long
          // one folded under "read more"), or else Orca's flattened preview with its lines put back.
          const openKey = JSON.stringify([data?.agent ?? "", data?.selected ?? "", recent.at, recent.said]);
          latest.append(...recentReplyView(recent, {
            open: recentOpenKey === openKey,
            onToggle: (open) => { recentOpenKey = open ? openKey : ""; },
          }));
        }
        if (latest.childElementCount > 1) content.push(latest);
      };
      const showFirst = !!recent && shouldShowRecentFirst(recent.at, messages);
      if (showFirst) showRecent();
      paintedMessages.clear();
      for (const m of messages) paintedMessages.set(m.id, m);
      const dividerIdx = dividerCount > 0 ? findNewDividerIndex(messages, dividerCount) : -1;
      for (let i = 0; i < messages.length; i++) {
        const m = messages[i]!;
        if (i === dividerIdx) {
          const sep = document.createElement("div");
          sep.className = "cs-newline";
          sep.setAttribute("data-testid", "chat-new-divider");
          sep.setAttribute("role", "separator");
          const sepLabel = document.createElement("span");
          sepLabel.textContent = t("chat.switcher.newDivider", { n: dividerCount });
          sep.appendChild(sepLabel);
          content.push(sep);
        }
        const waiting = pendingEmoji(m.id);
        content.push({
          id: m.id,
          key: rowKey(m),
          badges: {
            key: JSON.stringify([canReact(m), m.reactions, waiting]),
            paint: row => paintReactions(row, m.reactions, waiting,
              canReact(m) ? emoji => react(m.id, emoji) : null),
          },
          build: () => {
            const row = bubble(m, bubbleHandlers, failedHandlers, quoteView, { channelSource: channel()?.source });
            menu.decorate(row, m.id);
            return row;
          },
        });
      }
      if (!showFirst) showRecent();
    }
    if (!content.length) content.push(note(t(history ? "chat.noHistory" : "chat.empty")));
    if (history) paintedMessages.clear();
    // Folds the reader opened and tables or code they scrolled stay so across the redraw.
    patchFeed(feed, content);
    // Rows that stay keep their pictures: one that did not load is asked for again with every redraw.
    retryFailedImages(feed);
    settleRecentFold(feed);
    if (!keepPlace?.()) feed.scrollTop = follow ? (history ? 0 : feed.scrollHeight) : !history && atEnd ? feed.scrollHeight : top;
    if (pendingFeedSlideStep !== 0) {
      const slideStep = pendingFeedSlideStep;
      pendingFeedSlideStep = 0;
      if (!history) feedSwipe.animateIn(slideStep);
    }
    menu.afterPaint();
    jumper.afterPaint();
  };

  // The offline demo is per tab. Its text never goes to a server, even the demo host.
  const ensureDemoSample = (name: string): ChatMessage[] => {
    const existing = samples.get(name);
    if (existing) return existing;
    const now = Date.now();
    const seeded: ChatMessage[] = [
      {
        id: "demo-owner-01",
        role: "owner",
        text: t("chat.demoSampleOwner"),
        at: now - 90_000,
        status: "demo",
      },
      {
        id: "demo-agent-01",
        role: "agent",
        text: t("chat.demoSampleAgent"),
        at: now - 45_000,
        status: "demo",
        attachments: [
          {
            id: "0000000000000000000000000000d001",
            name: "demo-screen-specimen.png",
            mime: "image/png",
            kind: "image",
            size: 18420,
            url: "/api/sandbox-media/demo-screen-specimen",
          },
          {
            id: "0000000000000000000000000000d002",
            name: "specimen-contrast.png",
            mime: "image/png",
            kind: "image",
            size: 9640,
            url: "/api/sandbox-media/specimen-contrast",
          },
          {
            id: "0000000000000000000000000000d003",
            name: "layout-review-spec.pdf",
            mime: "application/pdf",
            kind: "pdf",
            size: 42600,
            url: "/api/sandbox-media/demo-spec-pdf",
          },
          {
            id: "0000000000000000000000000000d004",
            name: "release-checklist.md",
            mime: "text/markdown",
            kind: "text",
            size: 268,
            url: "/api/sandbox-media/demo-release-notes",
          },
        ],
      },
    ];
    samples.set(name, seeded);
    return seeded;
  };
  let demoSession = "";
  const openSample = async (query: ChatQuery): Promise<AgentThread> => {
    const name = query.agent;
    const recent = await apiGet<HistoryResponse>("/api/history?limit=100&agent="+encodeURIComponent(name)).catch(()=>({items:[]}));
    const title = d.state.unsnoozed().find(c => c.botName === name)?.chatTitle ?? t("chat.local");
    if (!demoSession) {
      demoSession = newRequestId();
      try {
        demoSession = sessionStorage.getItem("swipeduck.sampleChat") || demoSession;
        sessionStorage.setItem("swipeduck.sampleChat", demoSession);
      } catch { /* Keep the tab-local key in memory when storage is unavailable. */ }
    }
    const sample = await apiPost<{ channel: string; messages: ChatMessage[] }>("/api/agent/thread", { agent: name, demoSession });
    const msgs = ensureDemoSample(name);
    for (const fixture of sample.messages) {
      const row = msgs.find(m => m.id === fixture.id || m.id === "demo-" + fixture.role + "-01");
      if (row) {
        sampleIds.add(fixture.id);
        Object.assign(row, { id: fixture.id, reactions: fixture.reactions, at: fixture.at });
      }
    }
    const last = msgs.at(-1);
    return {
      ok: true,
      agent: name,
      selected: sample.channel,
      channels: [{
        key: sample.channel,
        title,
        source: "demo",
        state: "open",
        home: true,
        ...(last ? { lastActivityAt: last.at, lastSnippet: last.text.slice(0, 140) } : {}),
      }],
      messages: msgs,
      history: recent.items.filter(item => item.agent === name),
    };
  };
  const switcher = createSessionSwitcher({
    els: {
      destBar: $("agentDestBar"),
      destBtn: $("agentDestBtn") as HTMLButtonElement,
      nextUnreadBtn: $("agentNextUnreadBtn") as HTMLButtonElement,
      sheet: $("agentSessionSheet") as HTMLDialogElement,
      sheetTitle: $("agentSessionSheetTitle"),
      sheetSub: $("agentSessionSheetSub"),
      sheetClose: $("agentSessionSheetClose") as HTMLButtonElement,
      sheetList: $("agentSessionList"),
      deleteDialog: $("agentSessionDeleteDialog") as HTMLDialogElement,
      deleteTitle: $("agentSessionDeleteTitle"),
      deleteBody: $("agentSessionDeleteBody"),
      deleteCancel: $("agentSessionDeleteCancel") as HTMLButtonElement,
      deleteConfirm: $("agentSessionDeleteConfirm") as HTMLButtonElement,
    },
    onBeforeOpen: () => {
      menu.close();
      menu.endSelect(false);
    },
    onToast: showQuoteToast,
    haptic: () => d.haptic?.(),
    onDeleteChannel: async (channelKey) => {
      if (!data || viewing !== "live") return false;
      const agent = data.agent;
      try {
        await apiPost("/api/agent/channel/delete", { agent, channel: channelKey }, { keepalive: false });
      } catch {
        showQuoteToast(t("chat.switcher.deleteFailed"));
        return false;
      }
      const delDraftKey = JSON.stringify([viewing, agent, channelKey]);
      drafts.delete(delDraftKey);
      quotes.delete(delDraftKey);
      uncertain.delete(delDraftKey);
      attachments.clearChannel(delDraftKey);
      if (sessionChannels.get(agent) === channelKey) sessionChannels.delete(agent);
      threadCache.invalidate(agent);
      const remainingOpen = data.channels.find((c) => c.key !== channelKey && c.state === "open" && !c.closed);
      const nextKey = data.selected === channelKey ? remainingOpen?.key : data.selected;
      showQuoteToast(t("chat.switcher.deleted"));
      d.onChannelsChanged?.();
      await read(nextKey, true);
      return true;
    },
    onSelect: (channelKey, ctx) => {
      if (!channelKey) return;
      reactions.flush();
      if (origin) sessionChannels.set(origin.agent, channelKey);
      menu.close();
      menu.endSelect(false);
      history = false;
      unseenWhileInHistory = false;
      if (ctx.unreadCount > 0) {
        newDivider = { channelKey, count: ctx.unreadCount };
      } else if (newDivider?.channelKey !== channelKey) {
        newDivider = null;
      }
      if (ctx.swipeStep) pendingFeedSlideStep = ctx.swipeStep;
      syncHistoryChrome();
      void read(channelKey);
    },
  });
  const syncSwitcher = () => {
    if (!data) {
      switcher.hide();
      return;
    }
    const curKey = draftKey();
    switcher.render({
      agent: data.agent,
      channels: data.channels,
      selectedKey: data.selected,
      threadWorking: Boolean(data.working) || (!!curKey && optimistic.hasSending(curKey)),
      unreadSummary: d.getUnread?.(),
      visible: dialog.open && !history,
      loading: false,
    });
  };
  const syncUnread = () => {
    if ((!dialog.open && !suspended) || !data) return;
    syncSwitcher();
  };
  async function read(key?: string, background = false) {
    if (!origin || (!dialog.open && !suspended)) return;
    const version = ++generation;
    const reqSeq = ++responseSeq;
    const reqViewing = viewing;
    const shouldMarkRead = !history && !document.hidden && !peek;
    const query: ChatQuery & { markRead?: boolean } = {...origin, channel: key, ...(!shouldMarkRead ? { markRead: false } : {})};
    clearTimeout(timer);
    fetching = true;
    const duringRead = new Map<string, ChatMessage["reactions"]>();
    readBadges = duringRead;
    let swrHit = false;
    if (!background) {
      attachments.clearAttachStatus();
      keep();
      const cached = threadCache.get(reqViewing, query);
      if (cached) {
        swrHit = true;
        data = cached;
        if (data.selected) sessionChannels.set(data.agent, data.selected);
        lastFeed = "";
        syncSwitcher();
        const cachedKey = draftKey();
        draft.value = cachedKey ? drafts.get(cachedKey) ?? "" : "";
        if (!data.channels.length && data.history.length) history = true;
        syncHistoryChrome();
        syncSwitcher();
        editor();
        fitInput();
        paintFeed(true);
        syncCount();
        delete dialog.dataset.busy;
        setRevalidating(true);
      } else {
        data = undefined;
        draft.value = "";
        lastFeed = "";
        $("agentInput").hidden = true;
        attachments.render(true);
        switcher.hide();
        setStatus(t("chat.loading"));
        disconnectHorizontalEdgeFades(feed);
        feed.replaceChildren();
        setRevalidating(false);
        dialog.dataset.busy = "true";
        syncCount();
      }
    }
    try {
      const prevAgentAt = data && data.selected === key ? latestMessageAt(data.messages.filter(m => m.role === "agent")) : 0;
      const result = reqViewing === "sample" ? await openSample(query) :
        await apiPost<AgentThread>("/api/agent/thread",query,{keepalive:false});
      if (result.agent !== query.agent || (key && result.selected && key !== result.selected)) throw Error();
      // A slow poll may have started before a badge write committed.
      if (duringRead.size) for (const message of result.messages) {
        const address = JSON.stringify([result.selected, message.id]);
        if (duringRead.has(address)) message.reactions = duringRead.get(address);
      }
      threadCache.set(reqViewing, query, result, reqSeq);
      if ((!dialog.open && !suspended) || generation !== version || !origin || origin.agent !== query.agent || viewing !== reqViewing) return;
      const oldKey = draftKey();
      data = result;
      if (data.selected) sessionChannels.set(data.agent, data.selected);
      else if (key && sessionChannels.get(data.agent) === key) sessionChannels.delete(data.agent);
      if (viewing === "live" && data.selected) {
        if (!history && !document.hidden && shouldMarkRead) {
          if (!background && !newDivider) {
            const unreadHere = d.getUnread?.()?.byChannel[data.selected]?.unreadCount ?? 0;
            if (unreadHere > 0) newDivider = { channelKey: data.selected, count: unreadHere };
          }
          unseenWhileInHistory = false;
          d.onViewedChannel?.(data.selected);
        } else if (history) {
          const nextAgentAt = latestMessageAt(data.messages.filter(m => m.role === "agent"));
          if (nextAgentAt > prevAgentAt) unseenWhileInHistory = true;
          d.onHistorySync?.();
        }
      }
      const k = draftKey();
      const pending = reactions.current();
      if (pending && (oldKey !== k || !result.messages.some(m => m.id === pending.id && canReact(m)))) reactions.cancel();
      if (oldKey !== k) attachments.clearAttachStatus();
      if ((!background && !swrHit) || oldKey !== k) draft.value = k ? drafts.get(k) ?? "" : "";
      if (!background && !data.channels.length && data.history.length) history = true;
      if (k) optimistic.reconcile(k, result.messages);
      const check = k && uncertain.get(k);
      if (check && k && result.messages.some(m => m.id === check.requestId && (m.status === "received" || m.status === "accepted" || m.status === "queued"))) {
        uncertain.delete(k);
        if (draft.value.trim() === check.text && sameIds(check.attachmentIds, attachments.readyIds(k))) {
          draft.value = "";
          drafts.delete(k);
          attachments.clearChannel(k);
        }
      }
      syncHistoryChrome();
      syncSwitcher();
      editor();
      fitInput();
      // Quietly update without clobbering user scroll on background poll or SWR revalidation.
      paintFeed(!background && !swrHit);
      syncCount();
    } catch {
      if (generation !== version || !dialog.open) return;
      setStatus(t("chat.failed"), true);
      if (!background && !swrHit) {
        pendingFeedSlideStep = 0;
        switcher.hide();
        // An older answer-only server can still show the selected agent's records.
        try {
          const fallback = await apiGet<HistoryResponse>("/api/history?limit=100&agent="+encodeURIComponent(query.agent));
          if (generation !== version || !dialog.open) return;
          data = {ok:true,agent:query.agent,channels:[],history:fallback.items.filter(r=>r.agent===query.agent),messages:[]};
          history = true;
          syncHistoryChrome();
          paintFeed(true);
          syncCount();
          setStatus(t("chat.failed"), true);
        } catch { /* Keep retry and the filter available. */ }
      }
    } finally {
      if (version === generation) {
        fetching = false;
        delete dialog.dataset.busy;
        setRevalidating(false);
        if ((dialog.open || suspended) && viewing === "live" && data?.selected && !document.hidden) {
          const k = draftKey();
          const hasUnconfirmed = Boolean(
            k && (uncertain.has(k) || optimistic.hasUncertain(k) || data.messages.some((m) => m.status === "unknown")),
          );
          const wait = hasUnconfirmed ? POLL_ACTIVE_MS : nextPollDelayMs(data);
          timer = window.setTimeout(()=>void read(data?.selected,true),wait);
        }
      }
    }
  }

  function enqueueSend(params: {
    target: ChatChannel;
    key: string;
    agent: string;
    trimmed: string;
    attachments: ChatAttachment[];
    optimisticAttachments: ChatAttachment[];
    ownedObjectUrls: string[];
    quote?: ChatQuote;
  }) {
    const { target, key, agent, trimmed, attachments: readyAtts, optimisticAttachments, ownedObjectUrls } = params;
    const quote = params.quote ? copyChatQuote(params.quote) : undefined;
    const readyIds = readyAtts.map((a) => a.id);
    const sendViewing = viewing;
    const payload: ChatSend = {
      agent,
      channel: target.key,
      text: trimmed,
      requestId: newRequestId(),
      confirmSend: true,
      ...(readyIds.length ? { attachmentIds: readyIds } : {}),
      ...(quote ? { quote } : {}),
    };
    optimistic.removeMatchingFailed(key, trimmed, readyIds, quote?.messageId);
    optimistic.addSending({
      channelKey: key,
      payload,
      attachments: optimisticAttachments,
      serverAttachments: readyAtts.map((a) => canonicalAttachment(a, sendViewing === "live")),
      ownedObjectUrls,
      lastKnownAt: data ? latestMessageAt(data.messages) : 0,
    });
    history = false;
    newDivider = null;
    syncSwitcher();
    editor();
    syncWorkerBar();
    paintFeed(true);

    const prevChain = channelSendChains.get(key) ?? Promise.resolve();
    const runSend = prevChain.then(async () => {
      let result: ChatMessage | undefined;
      try {
        if (target.source === "demo") {
          const entry = optimistic.getEntry(key, payload.requestId);
          result = {
            id: payload.requestId,
            role: "owner",
            text: payload.text,
            at: entry?.at ?? Date.now(),
            status: "demo",
            ...(readyAtts.length ? { attachments: readyAtts } : {}),
            ...(quote ? { quote: copyChatQuote(quote) } : {}),
          };
          const messages = [...(samples.get(payload.agent) ?? []), result].slice(-100);
          samples.set(payload.agent, messages);
        } else {
          const response = await apiPost<ChatReceipt>("/api/agent/message", payload);
          if (
            response.agent !== payload.agent ||
            response.channel !== payload.channel ||
            response.message?.id !== payload.requestId ||
            response.message.text !== payload.text ||
            (response.message.attachments?.length ?? 0) !== readyIds.length ||
            (response.message.quote?.messageId ?? null) !== (quote?.messageId ?? null)
          ) throw new AmbiguousSendError("network", "unverified receipt");
          result = response.message;
        }
        if (result.status === "unknown" || result.status === "sending") {
          throw new AmbiguousSendError("network", "still unconfirmed");
        }
        optimistic.confirm(key, payload.requestId);
        d.onChatActivity?.(payload.agent);
        if (uncertain.get(key)?.requestId === payload.requestId) {
          uncertain.delete(key);
        }
        threadCache.upsertMessage(sendViewing, payload.agent, payload.channel, result, ++responseSeq);
        if (data && draftKey() === key) {
          const existingIdx = data.messages.findIndex((m) => m.id === result!.id);
          if (existingIdx >= 0) data.messages[existingIdx] = result;
          else data.messages.push(result);
          if (dialog.open) {
            paintFeed(true);
            if (!optimistic.hasSending(key)) {
              if (isDisconnectedInbox()) {
                setStatus(t("chat.inboxOfflineBanner"), false, true);
              } else if (target.source === "inbox" && result.status === "queued") {
                setStatus(t("chat.inboxSaved"));
              } else {
                setStatus(t(result.status === "demo" ? "chat.sample" : "chat." + result.status));
              }
            }
            enable();
            syncSwitcher();
            syncCount();
          }
        }
        if (dialog.open && draftKey() === key && sendViewing === "live" && !optimistic.hasSending(key)) {
          void read(payload.channel, true);
        }
      } catch (e) {
        if (e instanceof AmbiguousSendError) {
          // NEVER mark as failed and NEVER restore draft: message may already have been delivered.
          optimistic.markUncertain(key, payload.requestId);
          uncertain.set(key, payload);
          if (data && draftKey() === key) {
            data.messages = data.messages.filter((m) => !(m.id === payload.requestId && m.status === "sending"));
          }
          if (dialog.open && draftKey() === key) {
            paintFeed(false);
            setStatus(t("chat.unknown"), true);
            enable();
            syncSwitcher();
            syncWorkerBar();
            if (sendViewing === "live") void read(payload.channel, true);
          }
        } else {
          const code = e instanceof ApiError ? e.code : undefined;
          optimistic.markFailed(key, payload.requestId, code);
          if (data && draftKey() === key) {
            data.messages = data.messages.filter((m) => !(m.id === payload.requestId && m.status === "sending"));
          }
          const currentDraft = draftKey() === key ? draft.value : (drafts.get(key) ?? "");
          const hasStagedAtts = attachments.readyIds(key).length > 0 || attachments.isUploading(key);
          // Never overwrite another draft, other attachments or another reply target.
          if (!currentDraft.trim() && !hasStagedAtts && !quotes.has(key)) {
            if (quote && code !== "quote_unavailable") quotes.set(key, copyChatQuote(quote));
            if (payload.text) drafts.set(key, payload.text);
            if (draftKey() === key) {
              draft.value = payload.text;
              fitInput();
            }
            if (readyAtts.length > 0) {
              attachments.restoreReadyAttachments(
                key,
                readyAtts.map((a) => canonicalAttachment(a, sendViewing === "live")),
              );
            }
          }
          if (dialog.open && draftKey() === key) {
            paintFeed(false);
            setStatus(
              t(
                code === "chat_closed"
                  ? "chat.offline"
                  : code === "channel_queue_full"
                    ? "chat.inboxQueueFull"
                    : code === "quote_unavailable"
                      ? "chat.quote.unavailable"
                      : "chat.error",
              ),
              false,
            );
            enable();
            renderReplyBar();
            syncSwitcher();
            syncWorkerBar();
          }
        }
      }
    });
    const settled = runSend.catch(() => {}).finally(() => {
      if (channelSendChains.get(key) === settled) channelSendChains.delete(key);
    });
    channelSendChains.set(key, settled);
  }

  function submit() {
    const target = channel();
    const key = draftKey();
    const readyIds = attachments.readyIds(key);
    const trimmed = draft.value.trim();
    if (!data || !key || !target || target.state !== "open" || send.disabled || attachments.isUploading(key) || (!trimmed && !readyIds.length)) return;
    if (menu.isSelecting()) menu.endSelect(false);
    attachments.clearAttachStatus();
    const taken = attachments.takeReadyForOptimistic(key);
    const quote = quotes.get(key);
    quotes.delete(key);
    draft.value = "";
    drafts.delete(key);
    fitInput();
    enqueueSend({
      target,
      key,
      agent: data.agent,
      trimmed,
      attachments: taken.attachments,
      optimisticAttachments: taken.optimisticAttachments,
      ownedObjectUrls: taken.ownedObjectUrls,
      quote,
    });
  }

  function switchAgent(nextAgent: string, step: -1 | 1) {
    if (!dialog.open || !origin || origin.agent === nextAgent) return;
    reactions.flush();
    keep();
    if (data?.selected) sessionChannels.set(data.agent, data.selected);
    ++generation;
    clearTimeout(timer);
    fetching = false;
    peek = false;
    menu.close(false);
    menu.endSelect(false);
    switcher.hide();
    attachments.closeTextPreview();
    attachments.clearDragState();
    jumper.clear();
    paintHeld = false;
    paintedMessages.clear();
    data = undefined;
    lastFeed = "";
    recentOpenKey = "";
    history = false;
    unseenWhileInHistory = false;
    workerDetailsOpen = false;
    lastBannerIconKind = "";
    lastFaceRingKind = "";
    lastWorkerListSig = "";
    workerBar.hidden = true;
    workerList.hidden = true;
    workerList.replaceChildren();
    delete dialog.dataset.offlineExternal;
    delete dialog.dataset.busy;
    setRevalidating(false);
    setStatus("");
    draft.disabled = false;
    draft.readOnly = false;
    $("agentInput").classList.remove("is-offline-readonly");
    paintReplyBar({ bar: replyBar, head: replyHead, snippet: replySnippet }, null);
    d.onChatActivity?.(nextAgent);
    origin = initialCardOrigin && initialCardOrigin.agent === nextAgent ? { ...initialCardOrigin } : { agent: nextAgent };
    const nextInitialChannel = resolveTargetChannelForAgentSwitch({
      agent: nextAgent,
      sessionChannels,
      initialChannelForAgent: d.initialChannelForAgent,
      isLive: viewing === "live",
    });
    const initUnread = nextInitialChannel ? d.getUnread?.()?.byChannel[nextInitialChannel]?.unreadCount ?? 0 : 0;
    newDivider = nextInitialChannel && initUnread > 0 ? { channelKey: nextInitialChannel, count: initUnread } : null;
    $("agentName").textContent = resolveAgentDisplayName(nextAgent);
    $("agentFace").replaceChildren(avatarImg(nextAgent, "thread-face"));
    syncHistoryChrome();
    syncCount();
    pendingFeedSlideStep = step;
    void read(nextInitialChannel);
  }

  function open(agent: string, card?: Card, initialChannel?: string, opts: { peek?: boolean } = {}) {
    reactions.flush();
    if (dialog.open) {
      // Preserve any draft for the current channel before switching in place (e.g. notification tap).
      keep();
      if (data?.selected) sessionChannels.set(data.agent, data.selected);
      ++generation;
      clearTimeout(timer);
      fetching = false;
      peek = opts.peek === true;
      menu.close(false);
      menu.endSelect(false);
      switcher.hide();
      attachments.closeTextPreview();
      attachments.clearDragState();
      jumper.clear();
      paintHeld = false;
      paintedMessages.clear();
      data = undefined;
      lastFeed = "";
      recentOpenKey = "";
      history = false;
      unseenWhileInHistory = false;
      workerDetailsOpen = false;
      lastBannerIconKind = "";
      lastFaceRingKind = "";
      lastWorkerListSig = "";
      workerBar.hidden = true;
      workerList.hidden = true;
      workerList.replaceChildren();
      delete dialog.dataset.offlineExternal;
      delete dialog.dataset.busy;
      setRevalidating(false);
      setStatus("");
      draft.disabled = false;
      draft.readOnly = false;
      $("agentInput").classList.remove("is-offline-readonly");
      paintReplyBar({ bar: replyBar, head: replyHead, snippet: replySnippet }, null);
      if (initialChannel) sessionChannels.set(agent, initialChannel);
      pendingFeedSlideStep = 0;
      d.onChatActivity?.(agent);
      origin = { agent, cardId: card?.id, eventId: card?.eventId };
      viewing = d.demo() ? "sample" : "live";
      const initUnread = initialChannel ? d.getUnread?.()?.byChannel[initialChannel]?.unreadCount ?? 0 : 0;
      newDivider = initialChannel && initUnread > 0 ? { channelKey: initialChannel, count: initUnread } : null;
      $("agentName").textContent = resolveAgentDisplayName(agent);
      $("agentFace").replaceChildren(avatarImg(agent, "thread-face"));
      headerPull.reset();
      feedSwipe.reset();
      syncHistoryChrome();
      syncCount();
      void read(initialChannel);
      return;
    }
    peek = opts.peek === true;
    agentOrderSnapshot = snapshotAgentOrder(d.getOrderedAgents?.() ?? []);
    sessionChannels.clear();
    sessionLiveness.clear();
    initialCardOrigin = card ? { agent, cardId: card.id, eventId: card.eventId } : null;
    if (initialChannel) sessionChannels.set(agent, initialChannel);
    pendingFeedSlideStep = 0;
    d.onChatActivity?.(agent);
    origin = {agent,cardId:card?.id,eventId:card?.eventId};
    history = false;
    workerDetailsOpen = false;
    lastBannerIconKind = "";
    lastFaceRingKind = "";
    lastWorkerListSig = "";
    unseenWhileInHistory = false;
    const initUnread = initialChannel ? d.getUnread?.()?.byChannel[initialChannel]?.unreadCount ?? 0 : 0;
    newDivider = initialChannel && initUnread > 0 ? { channelKey: initialChannel, count: initUnread } : null;
    viewing = d.demo() ? "sample" : "live";
    $("agentName").textContent = resolveAgentDisplayName(agent);
    $("agentFace").replaceChildren(avatarImg(agent,"thread-face"));
    headerPull.reset();
    feedSwipe.reset();
    syncHistoryChrome();
    markBackdropOpened(dialog);
    showDialog(dialog);
    d.sound();
    syncCount();
    adjustHeight();
    void read(initialChannel);
  }
  function adjustHeight() {
    if (!dialog.open) return;
    const vp = window.visualViewport;
    const overlay = vp && innerWidth < 900 && vp.scale === 1 ? Math.max(0,innerHeight-vp.height-vp.offsetTop) : 0;
    dialog.style.setProperty("--keyboard",overlay+"px");
    dialog.style.setProperty("--viewport",(vp?.height ?? innerHeight)+"px");
  }
  window.visualViewport?.addEventListener("resize",adjustHeight);
  window.visualViewport?.addEventListener("scroll",adjustHeight);
  bindBackdropDismiss(dialog,()=>dialog.close());
  const selectHint = $("agentSelectHint");
  const canReply = (m: RenderChatMessage) =>
    CONFIRMED_STATUSES.has(m.status) && !m.optimistic && !history && Boolean(draftKey()) &&
    channel()?.state === "open" && !$("agentInput").hidden && !isOfflineExternal();
  // The one web link a painted bubble holds (null for none or several): "Copy link" stands in for
  // the platform's link menu, which a long press on the link no longer shows.
  const loneLink = (id: string) => {
    const row = Array.from(feed.querySelectorAll<HTMLElement>(".thread-line[data-msg-id]")).find((r) => r.dataset.msgId === id);
    const links = Array.from(row?.querySelectorAll<HTMLAnchorElement>(".thread-copy a[href]") ?? []).filter((a) => a.protocol === "https:" || a.protocol === "http:");
    return links.length === 1 ? links[0]!.href : null;
  };
  // Registered before the history `cancel` handler below so Escape / Android back closes the menu first.
  const menu = createMessageMenu({
    dialog,
    feed,
    selectBar: $("agentSelectBar"),
    selectDone: $("agentSelectDone") as HTMLButtonElement,
    label: (action) => t("chat.quote." + action),
    menuLabel: () => t("chat.quote.menu"),
    reactionFor: id => {
      const m = paintedMessages.get(id);
      return m && canReact(m) ? { selected: selectedReaction(m) } : null;
    },
    onReaction: react,
    actionsFor: (id) => {
      const m = paintedMessages.get(id);
      if (!m || history) return [];
      const actions: MenuAction[] = [];
      if (canReply(m)) actions.push("reply");
      if (m.text) actions.push("copy");
      if (loneLink(id)) actions.push("copyLink");
      if (m.text) actions.push("select");
      return actions;
    },
    triggerLabel: (id) => {
      const m = paintedMessages.get(id);
      return t(m?.role === "owner" ? "chat.quote.triggerOwn" : "chat.quote.trigger", { who: m ? speakerOf(m.role) : "", time: m ? formatAnsweredAt(m.at) : "" });
    },
    onAction: (action, id) => {
      const m = paintedMessages.get(id);
      if (!m) return;
      if (action === "reply") {
        const key = draftKey();
        if (!key || !canReply(m)) return;
        quotes.set(key, makeChatQuote(m));
        renderReplyBar();
        enable();
        // Synchronous focus inside the tap keeps the Android soft keyboard allowed to open.
        draft.focus();
      } else if (action === "copy") {
        void copyText(m.text).then((ok) => showQuoteToast(t(ok ? "chat.quote.copied" : "chat.quote.copyFailed")));
      } else if (action === "copyLink") {
        const href = loneLink(id);
        if (href) void copyText(href).then((ok) => showQuoteToast(t(ok ? "chat.quote.linkCopied" : "chat.quote.copyFailed")));
      } else {
        selectHint.textContent = t(matchMedia("(hover: hover)").matches ? "chat.quote.selectHintPointer" : "chat.quote.selectHint");
        menu.startSelect(id);
      }
    },
    onSelectEnd: () => {
      if (!paintHeld) return;
      lastFeed = "";
      paintFeed(false);
    },
    haptic: () => d.haptic?.(),
  });
  const jumper = createQuoteJumper({
    feed,
    reduced,
    announce: showQuoteToast,
    missingText: () => t("chat.quote.missing"),
  });
  const quoteView = { labels: quoteLabels, onJump: (q: ChatQuote) => void jumper.jump(q) };
  $("agentReplyCancel").addEventListener("click", () => {
    const key = draftKey();
    if (key) quotes.delete(key);
    renderReplyBar();
    enable();
    draft.focus();
  });
  const headerPull = bindAgentHeaderPull({
    dialog,
    header: dialog.querySelector<HTMLElement>(".thread-top") ?? dialog,
    onDismiss: () => dialog.close(),
    isBlocked: () => suspended || menu.isOpen() || switcher.isOpen(),
  });
  const feedSwipe = bindFeedBotSwipe({
    dialog,
    feed,
    hint: $("agentSwipeHint"),
    getAgents: () => agentOrderSnapshot,
    getCurrentAgent: () => origin?.agent ?? null,
    getUnreadCount: (agent) => (viewing === "live" ? agentUnreadCount(d.getUnread?.(), agent) : 0),
    isBlocked: (event) =>
      !dialog.open ||
      suspended ||
      isHistoryBlockingBotSwipe(history, data?.channels.length ?? 0) ||
      menu.isOpen() ||
      menu.isSelecting() ||
      menu.wasDismissedBy(event) ||
      switcher.isOpen() ||
      !$("chatTextPreview").hidden,
    onLock: () => menu.cancelPress(),
    onSwitch: (nextAgent, step) => switchAgent(nextAgent, step),
    haptic: () => d.haptic?.(),
  });
  // The owner touching or typing in a conversation opened by a link counts as reading it.
  const endPeek = () => {
    if (!peek || !dialog.open) return;
    peek = false;
    void read(data?.selected, true);
  };
  dialog.addEventListener("pointerdown", endPeek, true);
  dialog.addEventListener("keydown", endPeek, true);
  dialog.addEventListener("close",()=>{
    if (dialog.open || suspended) return;
    reactions.flush();
    peek = false;
    keep();
    ++generation;
    clearTimeout(timer);
    attachments.closeTextPreview();
    attachments.clearDragState();
    attachments.clearAttachStatus();
    data = origin = undefined;
    workerDetailsOpen = false;
    lastBannerIconKind = "";
    lastFaceRingKind = "";
    lastWorkerListSig = "";
    workerBar.hidden = true;
    workerList.hidden = true;
    workerList.replaceChildren();
    delete dialog.dataset.offlineExternal;
    delete dialog.dataset.busy;
    setRevalidating(false);
    draft.disabled = false;
    draft.readOnly = false;
    $("agentInput").classList.remove("is-offline-readonly");
    unseenWhileInHistory = false;
    history = false;
    dialog.dataset.view = "messages";
    historyBar.hidden = true;
    draft.value = "";
    newDivider = null;
    agentOrderSnapshot = [];
    sessionChannels.clear();
    sessionLiveness.clear();
    initialCardOrigin = null;
    pendingFeedSlideStep = 0;
    feedSwipe.reset();
    switcher.hide();
    paintReplyBar({ bar: replyBar, head: replyHead, snippet: replySnippet }, null);
    jumper.clear();
    paintHeld = false;
    paintedMessages.clear();
    disconnectHorizontalEdgeFades(feed);
    feed.replaceChildren();
  });
  workerToggle.addEventListener("click", () => {
    workerDetailsOpen = !workerDetailsOpen;
    syncWorkerBar();
  });
  $("agentClose").addEventListener("click",()=>dialog.close());
  queue.addEventListener("click",()=>{
    if (!origin) return;
    const agent = origin.agent;
    dialog.close();
    d.filter(agent);
  });
  const toggleView = (nextHistory: boolean) => {
    if (!data) return;
    if (!nextHistory && !data.channels.length) return;
    if (history === nextHistory) return;
    reactions.flush();
    menu.close();
    menu.endSelect(false);
    const wasHistory = history;
    history = nextHistory;
    syncHistoryChrome();
    syncSwitcher();
    editor();
    fitInput();
    paintFeed(true);
    if (viewing === "live" && data.selected) {
      if (!nextHistory) {
        const needsFreshRead =
          isChannelUnread(d.getUnread?.(), data.selected) || (wasHistory && unseenWhileInHistory);
        unseenWhileInHistory = false;
        if (needsFreshRead || !fetching) {
          void read(data.selected, true);
        }
      } else if (!fetching) {
        void read(data.selected, true);
      }
    } else if (!nextHistory) {
      unseenWhileInHistory = false;
    }
  };
  historyBtn.addEventListener("click", () => toggleView(!history));
  historyBack.addEventListener("click", () => toggleView(false));
  dialog.addEventListener("cancel", (event) => {
    if (event.defaultPrevented) return;
    if (switcher.dismissTopLayer()) {
      event.preventDefault();
      return;
    }
    if (history && data?.channels.length) {
      event.preventDefault();
      toggleView(false);
      if (typeof historyBtn.focus === "function") historyBtn.focus();
    }
  });
  document.addEventListener("swipedeck:locale", () => {
    if (!dialog.open || !data) return;
    if (dialog.dataset.revalidating === "true") syncLabel.textContent = t("chat.syncing");
    syncHistoryChrome();
    syncSwitcher();
    editor();
    lastFeed = "";
    paintFeed(false);
  });
  draft.maxLength = CHAT_TEXT_MAX;
  draft.addEventListener("input",()=>{
    keep();
    fitInput();
    enable();
    const k = draftKey();
    if (k && optimistic.entriesFor(k).some((e) => e.status === "failed")) paintFeed(false);
  });
  draft.addEventListener("keydown",event=>{
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) void submit();
    }
  });
  form.addEventListener("submit",event=>{event.preventDefault();void submit();});
  document.addEventListener("visibilitychange",()=>{
    if (document.hidden) clearTimeout(timer);
    // Behind a viewer too: saving a file hides the page, and polling would never start again.
    else if ((dialog.open || suspended) && !fetching) void read(data?.selected,!!data);
  });
  /** The live channel whose messages are on screen (a media viewer opened from the chat included). */
  const viewingChannel = (): string | null =>
    (dialog.open || suspended) && viewing === "live" && !history ? data?.selected ?? null : null;
  /** True while the open chat holds an unsent draft, staged attachment, or in-flight/uncertain send. */
  const isBusy = (): boolean => {
    if (!dialog.open) return false;
    if (reactions.current() || reactionWrites.size) return true;
    if (draft.value.trim().length > 0) return true;
    const k = draftKey();
    if (k && (drafts.get(k)?.trim().length ?? 0) > 0) return true;
    if (k && (attachments.readyIds(k).length > 0 || attachments.isUploading(k))) return true;
    return !!(optimistic.hasSending() || uncertain.size > 0);
  };
  const close = () => {
    if (dialog.open) dialog.close();
  };
  const refreshChat = () => {
    if (dialog.open && viewing === "live" && data?.selected && !history) void read(data.selected, true);
  };
  return {open, close, refreshChat, isBusy, syncCount, syncUnread, viewingChannel, hasUnsent: () => !!(reactions.current() || reactionWrites.size || draft.value.trim() || [...drafts.values()].some((text) => text.trim()) || uncertain.size || optimistic.hasAnyUnsent() || attachments.hasAnyStaged())};
}
