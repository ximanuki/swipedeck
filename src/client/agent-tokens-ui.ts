// Settings UI controller for U7 per-agent access tokens (#421 U7):
// - Lists masked per-agent tokens (never plaintext or hashes)
// - Issues new tokens with agent selector, optional note, scope pills, expiry pill segment (default: no expiry)
// - Displays newly created / rotated plaintext ONCE in `.at-reveal-box`; wipes from DOM + closure on
//   dismiss, settings sheet close, `pagehide`, or 5-minute timeout (never uses localStorage/sessionStorage)
// - Supports rotation with "how long the old token still works" (24h / 1h / stop now) and the new expiry
// - Never guesses: until the list is read the state is "unknown"; after a failed action the list is read
//   again and compared with what was asked, because a lost answer may still have been carried out
// - Supports inline 2-step confirmation for revoke and for turning OFF legacy shared token when 0 active keys exist
// - Builds all DOM nodes via `document.createElement` + `textContent` (never `innerHTML`, never `window.confirm`)

import {
  ALL_AGENT_TOKEN_SCOPES,
  DEFAULT_AGENT_TOKEN_SCOPES,
  defaultAgentTokenPolicy,
  deriveAgentTokenStatus,
  parseAgentTokenAgent,
  sanitizeAgentTokenLabel,
  type AgentTokenGraceHours,
  type AgentTokenPolicy,
  type AgentTokenScope,
  type AgentTokenStatus,
  type PublicAgentToken,
} from "../shared/agent-tokens";
import { agentIdentityKey, isValidBotName } from "../shared/bot-name";
import {
  ApiError,
  createAgentToken,
  deleteAgentToken,
  fetchAgentTokens,
  putAgentTokensPolicy,
  revokeAgentToken,
  rotateAgentToken,
} from "./api";
import type { AgentTokensPanelState } from "./agent-tokens-states";
import { copyText } from "./clipboard";
import type { Fx } from "./fx";
import { t as translate, type I18nKey } from "./i18n";
import { formatRelativeActivityTime } from "./liveness";
import { reduced, reveal } from "./motion";
import type { DeckState } from "./state";
import { setUserText } from "./user-text";

const SECRET_AUTO_CLEAR_MS = 5 * 60 * 1000;
const UI_GRACE_CHOICES: readonly AgentTokenGraceHours[] = [24, 1, 0];
const UI_EXPIRY_CHOICES: readonly (number | null)[] = [null, 30, 90, 365];
/** Run in the SWIPEDECK folder, like every command in the docs. */
const RECOVERY_COMMAND = "bun src/cli.ts token recovery --enable-legacy";

/**
 * Japanese is broken between phrases (`word-break: auto-phrase`), but that lets a particle after a
 * bracket or a Latin word start the next line: "…「失効」 / を押し". Hold the two together.
 */
const t = (key: I18nKey, vars?: Record<string, string | number>): string =>
  translate(key, vars)
    .replace(/(?<=[」）])(?=[ぁ-ん])/g, "\u2060")
    .replace(/(?<=[\w:]) (?=[をはがにでとの])/g, "\u00a0");

/** Kept as a key, not as text, so a message on screen follows a language change. */
interface Message {
  key: I18nKey;
  vars?: Record<string, string | number>;
}
const say = (m: Message): string => t(m.key, m.vars);

/** One change asked of the server, with what is needed to tell afterwards whether it happened. */
type Op =
  | { kind: "create"; known: ReadonlySet<string>; agentKey: string; label: string }
  | { kind: "rotate"; id: string; prefix: string }
  | { kind: "revoke" | "delete"; id: string }
  | { kind: "policy"; want: boolean };

type Cause = "lost" | "limit" | "write" | "locked" | "restart" | "changed" | "badAgent" | "server";

const CAUSE_OF_CODE: Record<string, Cause> = {
  token_limit: "limit",
  store_too_large: "limit",
  store_write_failed: "write",
  store_readonly: "locked",
  store_changed: "restart",
  token_changed: "changed",
  token_revoked: "changed",
  token_expired: "changed",
  must_revoke_first: "changed",
  not_found: "changed",
  bad_agent: "badAgent",
};
/** Anything but a clear refusal by the server means the answer got lost, not that nothing happened. */
const causeOf = (e: unknown): Cause => (e instanceof ApiError ? (CAUSE_OF_CODE[e.code ?? ""] ?? "server") : "lost");

const CAUSE_TEXT: Record<Exclude<Cause, "locked">, I18nKey> = {
  lost: "agentTokens.errLost",
  limit: "agentTokens.errLimit",
  write: "agentTokens.errWrite",
  restart: "agentTokens.errRestart",
  changed: "agentTokens.errChanged",
  badAgent: "agentTokens.errAgentInvalid",
  server: "agentTokens.errServer",
};

export interface AgentTokensUiDeps {
  state: DeckState;
  fx: Fx;
  displayName: (agent: string) => string;
  isDemo: () => boolean | null;
}

export interface AgentTokensUiController {
  /** The settings sheet has just been shown. */
  opened: () => void;
  render: () => void;
  clearSecret: () => void;
}

function formatExpiryDate(epochMs: number): string {
  const d = new Date(epochMs);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** For use inside a sentence: never broken over two lines (word joiners, no-break space). */
function formatDateTime(epochMs: number): string {
  const d = new Date(epochMs);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${formatExpiryDate(epochMs).replaceAll("-", "-\u2060")}\u00a0${time}`;
}

export function initAgentTokensUi(deps: AgentTokensUiDeps): AgentTokensUiController {
  const panel = document.getElementById("settingsAgentTokens") as HTMLDetailsElement | null;
  const countBadge = document.getElementById("agentTokensCountBadge");
  const alertEl = document.getElementById("agentTokensAlert");
  const alertTextEl = document.getElementById("agentTokensAlertText");
  const fixBox = document.getElementById("agentTokensFix");
  const fixStepsEl = document.getElementById("agentTokensFixSteps");
  const fixCmdEl = document.getElementById("agentTokensFixCmd");
  const fixCopyBtn = document.getElementById("agentTokensFixCopy") as HTMLButtonElement | null;
  const fixMsgEl = document.getElementById("agentTokensFixMsg");
  const retryBtn = document.getElementById("agentTokensRetry") as HTMLButtonElement | null;
  const noticeEl = document.getElementById("agentTokensNotice");
  const progressEl = document.getElementById("agentTokensProgress");
  const revealBox = document.getElementById("agentTokensReveal");
  const revealAgentEl = document.getElementById("agentTokensRevealAgent");
  const revealCodeEl = document.getElementById("agentTokensRevealCode");
  const revealCopyBtn = document.getElementById("agentTokensRevealCopy") as HTMLButtonElement | null;
  const revealMsgEl = document.getElementById("agentTokensRevealMsg");
  const revealDismissBtn = document.getElementById("agentTokensRevealDismiss") as HTMLButtonElement | null;
  const createCard = document.getElementById("agentTokensCreateCard");
  const agentInput = document.getElementById("agentTokensAgentInput") as HTMLInputElement | null;
  const agentChips = document.getElementById("agentTokensAgentChips");
  const labelInput = document.getElementById("agentTokensLabelInput") as HTMLInputElement | null;
  const scopeChips = document.getElementById("agentTokensScopeChips");
  const expirySeg = document.getElementById("agentTokensExpirySeg");
  const formErrorEl = document.getElementById("agentTokensFormError");
  const createBtn = document.getElementById("agentTokensCreateBtn") as HTMLButtonElement | null;
  const listEl = document.getElementById("agentTokensList");
  const policyBox = document.getElementById("agentTokensPolicyBox");
  const legacyToggle = document.getElementById("agentTokensLegacyToggle") as HTMLButtonElement | null;
  const legacyStateEl = document.getElementById("agentTokensLegacyState");
  const legacyWaitEl = document.getElementById("agentTokensLegacyWait");
  const legacyConfirmBox = document.getElementById("agentTokensLegacyConfirm");
  const legacyConfirmYes = document.getElementById("agentTokensLegacyConfirmYes") as HTMLButtonElement | null;
  const legacyConfirmNo = document.getElementById("agentTokensLegacyConfirmNo") as HTMLButtonElement | null;
  const policyNoteEl = document.getElementById("agentTokensPolicyNote");
  const statusEl = document.getElementById("agentTokensStatus");

  let tokens: PublicAgentToken[] = [];
  let policy: AgentTokenPolicy = defaultAgentTokenPolicy();
  let readOnly = false;
  let corrupt = false;
  let legacyForcedByEnv = false;
  let legacyDisabledByEnv = false;
  let serverClockOffsetMs = 0;

  let selectedScopes = new Set<AgentTokenScope>(DEFAULT_AGENT_TOKEN_SCOPES);
  let selectedExpiryDays: number | null = null; // Default: no expiry
  /** What is known about the server: nothing yet, the list, nothing (reading failed), or LIVE is off. */
  let view: "loading" | "ready" | "failed" | "liveOff" = "loading";
  /** The one change under way: until it has ended no other can be started, on any card. */
  let running: Op | null = null;
  /** A change that did not end well, until the list has been read again. */
  let unsettled: { op: Op; cause: Cause } | null = null;
  let retrying = false;
  let rotatingId: string | null = null;
  let rotateGraceHours: AgentTokenGraceHours = 24;
  let rotateExpiryDays: number | null = null;
  let confirmingRevokeId: string | null = null;
  let confirmingLegacyOff = false;

  /** Each error shows next to what it is about: the field, the token's own card, or the policy switch. */
  let formError: { at: "agent" | "scopes" | "create"; message: Message } | null = null;
  let rowError: { id: string; message: Message } | null = null;
  let policyError: Message | null = null;
  /** About a token that is no longer on screen: hidden, or removed elsewhere. */
  let notice: Message | null = null;
  /** The notice says a token was hidden, and it was not on screen at that moment. */
  let noticeUnseen = false;
  let generation = 0;

  // One-time plaintext secret: held ONLY in memory here, never in storage or datasets.
  let revealedToken: string | null = null;
  let revealedAgent: string | null = null;
  let revealedId: string | null = null;
  let secretTimer: number | null = null;
  let copyFlashTimer: number | null = null;
  let copiedFlash = false;
  let copyFailed = false;
  let everCopied = false;
  /** Another token was asked for while this one has not been copied. */
  let keepFirst = false;
  let commandCopied = false;
  let commandCopyFailed = false;
  /** A token has arrived and has not been brought in front of the owner yet. */
  let secretUnseen = false;

  /** Selectors: where a handler sends the focus next, and who lost it to a request still running. */
  let focusNext: string | null = null;
  let focusHeld: string | null = null;

  const nowRef = (): number => Date.now() + serverClockOffsetMs;

  /** Status by the clock, not as of the last read: a grace period or an expiry can pass while the panel is open. */
  const statusOf = (item: PublicAgentToken): AgentTokenStatus => deriveAgentTokenStatus(item, nowRef());

  const activeTokenCount = (): number =>
    tokens.filter((item) => ["active", "grace"].includes(statusOf(item))).length;

  const isRunning = (kind: "rotate" | "revoke" | "delete", id: string): boolean => running?.kind === kind && running.id === id;

  /** Said by a screen reader while a change or a reading is under way; the pressed button shows the same. */
  const progressText = (): I18nKey | null => {
    if (retrying) return "agentTokens.listLoading";
    switch (running?.kind) {
      case "create":
        return "agentTokens.creating";
      case "rotate":
        return "agentTokens.rotating";
      case "revoke":
        return "agentTokens.revoking";
      case "delete":
        return "agentTokens.deleting";
      case "policy":
        return confirmingLegacyOff ? "agentTokens.legacyTurningOff" : "agentTokens.legacyChanging";
      default:
        return null;
    }
  };

  const unavailable = (): boolean => deps.isDemo() || view === "liveOff";
  /** Nothing may be changed: not known, not allowed, or a change is under way. */
  const locked = (): boolean => readOnly || running !== null || view !== "ready" || deps.isDemo() !== false;

  const clearSecret = (): void => {
    revealedToken = null;
    revealedAgent = null;
    revealedId = null;
    copiedFlash = false;
    copyFailed = false;
    everCopied = false;
    keepFirst = false;
    secretUnseen = false;
    if (secretTimer !== null) {
      window.clearTimeout(secretTimer);
      secretTimer = null;
    }
    if (copyFlashTimer !== null) {
      window.clearTimeout(copyFlashTimer);
      copyFlashTimer = null;
    }
    if (revealCodeEl) revealCodeEl.textContent = "";
    if (revealAgentEl) revealAgentEl.textContent = "";
    if (revealMsgEl) revealMsgEl.hidden = true;
    if (revealBox) revealBox.hidden = true;
    if (revealCopyBtn) {
      revealCopyBtn.dataset.copied = "false";
      setButtonText(revealCopyBtn, "agentTokens.revealCopy", "agentTokens.revealCopied", false);
    }
  };

  /** Hides the token without the owner asking for it. One that was never copied is gone: say so. */
  const dropSecret = (always = false): void => {
    if (revealedToken && (always || !everCopied)) {
      notice = { key: "agentTokens.secretHidden" };
      noticeUnseen = true;
    }
    clearSecret();
  };

  /** Hidden by the owner: the new token's own card, which was out of sight so far, comes into view. */
  const dismissSecret = (): void => {
    const card = revealedId && tokens.some((item) => item.id === revealedId) ? cardOf(revealedId) : null;
    moveFocusTo(card ?? "#settingsAgentTokens > summary");
    clearSecret();
    render();
    if (card) ensureVisible(listEl?.querySelector(card));
  };

  /** The caller renders next; that is when the box is brought into view (`presentSecret`). */
  const showSecretOnce = (plaintext: string, record: PublicAgentToken): void => {
    clearSecret();
    revealedToken = plaintext;
    revealedAgent = record.agent;
    revealedId = record.id;
    secretUnseen = true;
    secretTimer = window.setTimeout(hideAfterTimeout, SECRET_AUTO_CLEAR_MS);
    // The answer can arrive after the owner folded the panel: the only copy must not wait unseen.
    if (panel) panel.open = true;
  };

  /** The part of the sheet that scrolls. */
  const scroller = (): HTMLElement | null => panel?.closest<HTMLElement>(".st-body") ?? null;

  /**
   * Five minutes are over, whatever the owner is doing. Someone who is on the box itself is taken to the
   * notice that replaces it; for everyone else nothing on screen moves and the focus stays: they may be
   * in the middle of a word (moving the focus would also end a kana conversion).
   */
  const hideAfterTimeout = (): void => {
    const focus = focusInPanel();
    const body = scroller();
    const hide = (): void => {
      dropSecret(true);
      render();
    };
    if (focus && revealBox?.contains(focus)) {
      moveFocusTo("#agentTokensNotice");
      hide();
      noticeUnseen = false;
      return;
    }
    const topOf = (el: Element): number => el.getBoundingClientRect().top;
    const hold = body && createCard && revealBox && (focus || topOf(revealBox) < topOf(body));
    const before = hold ? topOf(createCard) : 0;
    hide();
    if (hold) body.scrollBy({ top: topOf(createCard) - before, behavior: "instant" });
    if (body && noticeEl && noticeEl.offsetParent !== null) {
      const at = noticeEl.getBoundingClientRect();
      noticeUnseen = at.top < topOf(body) || at.bottom > Math.min(body.getBoundingClientRect().bottom, window.innerHeight);
    }
  };

  /**
   * The settings are shown again after they were closed on a token that had not been copied. The panel
   * is far down, so bring the notice to the middle. Scrolled by hand: the sheet may still be sliding in.
   */
  const presentNotice = (): void => {
    const body = scroller();
    if (!noticeUnseen || !body || !noticeEl || noticeEl.offsetParent === null) return;
    noticeUnseen = false;
    noticeEl.focus({ preventScroll: true });
    const at = noticeEl.getBoundingClientRect();
    body.scrollBy({ top: at.top - body.getBoundingClientRect().top - (body.clientHeight - at.height) / 2, behavior: "instant" });
  };

  /**
   * The token is shown once and the buttons that create it sit far below its box. Bring the box to the
   * top and move the focus (keyboard and screen reader) to it. The jump is immediate on purpose: a
   * smooth scroll can be cut short by a closing on-screen keyboard. Waits while the sheet is closed.
   */
  const presentSecret = (): void => {
    if (!secretUnseen || !revealBox || revealBox.offsetParent === null) return;
    secretUnseen = false;
    focusNext = focusHeld = null;
    revealBox.focus({ preventScroll: true });
    // A notice about the token before this one sits right above the box: show it as well if nobody saw it.
    const first = noticeUnseen && noticeEl && !noticeEl.hidden ? noticeEl : revealBox;
    noticeUnseen = false;
    first.scrollIntoView({ block: "start", behavior: "instant" });
    reveal(revealBox);
  };

  /** A second token would replace the only copy of the first: bring that one back instead. */
  const firstCopyThisOne = (): boolean => {
    if (!revealedToken || everCopied) return false;
    keepFirst = secretUnseen = true;
    render();
    return true;
  };

  const ensureVisible = (el: Element | null | undefined): void => {
    el?.scrollIntoView({ block: "nearest", behavior: reduced() ? "instant" : "smooth" });
  };

  const byTestId = (id: string): string => `[data-testid="${CSS.escape(id)}"]`;

  const cardOf = (id: string): string => byTestId(`agent-token-item-${id}`);

  const selectorOf = (el: HTMLElement): string | null => {
    if (el.id) return `#${CSS.escape(el.id)}`;
    for (const attr of ["data-testid", "data-agent-suggestion", "data-at-scope", "data-expiry-days", "data-at-grace", "data-at-rotate-expiry"]) {
      const value = el.getAttribute(attr);
      if (value !== null) return `[${attr}="${CSS.escape(value)}"]`;
    }
    return null;
  };

  const focusInPanel = (): HTMLElement | null => {
    const el = document.activeElement;
    return el instanceof HTMLElement && el !== document.body && panel?.contains(el) ? el : null;
  };

  /** Next stop for the focus when its control is about to disappear. No-op if the focus is elsewhere. */
  const moveFocusTo = (selector: string): void => {
    if (focusHeld !== null || focusInPanel()) focusNext = selector;
  };

  const canFocus = (el: HTMLElement | null | undefined): el is HTMLElement =>
    !!el && !el.matches(":disabled") && el.offsetParent !== null;

  /**
   * Repainting rebuilds or disables controls, which drops the focus to the page. Give it back to the
   * same control, or to where `moveFocusTo` sent it; while a request is running, once that has ended.
   */
  const keepFocus = (paint: () => void): void => {
    const before = focusInPanel();
    const own = before && selectorOf(before);
    const wanted = focusNext ?? (canFocus(before) ? own : (focusHeld ?? own));
    focusNext = focusHeld = null;
    paint();
    const now = document.activeElement;
    if (!wanted || (now && now !== document.body && !panel?.contains(now))) return;
    const target = document.querySelector<HTMLElement>(wanted);
    if (!canFocus(target)) focusHeld = running || retrying ? wanted : null;
    else if (target !== now) target.focus();
  };

  /**
   * Sets the text of a button that says what it is doing while it waits (or has done), at one width for
   * both. Call it after setting `disabled`: that is what tells waiting from done.
   */
  const setButtonText = (btn: HTMLButtonElement, idle: I18nKey, other: I18nKey, showOther: boolean): void => {
    btn.textContent = t(showOther ? other : idle);
    btn.dataset.otherText = t(showOther ? idle : other);
    btn.dataset.waiting = String(showOther && btn.disabled);
  };

  // Wraps between the words of the command only: a break inside `--enable-legacy` reads as part of it.
  fixCmdEl?.append(
    ...RECOVERY_COMMAND.split(" ").flatMap((word, i) => {
      const el = document.createElement("span");
      el.className = "at-cmd-word";
      el.textContent = word;
      return i ? [" ", el] : [el];
    }),
  );

  const renderReveal = (): void => {
    if (!revealBox || !revealCodeEl || !revealAgentEl || !revealCopyBtn) return;
    if (!revealedToken) {
      revealCodeEl.textContent = "";
      revealAgentEl.textContent = "";
      revealBox.hidden = true;
      return;
    }
    revealBox.hidden = false;
    setUserText(revealAgentEl, revealedAgent ? deps.displayName(revealedAgent) : "", "wrap");
    revealCodeEl.textContent = revealedToken;
    revealCopyBtn.dataset.copied = String(copiedFlash);
    setButtonText(revealCopyBtn, "agentTokens.revealCopy", "agentTokens.revealCopied", copiedFlash);
    if (revealMsgEl) {
      const message = keepFirst
        ? t(copyFailed ? "agentTokens.revealFirstByHand" : "agentTokens.revealFirst")
        : copyFailed
          ? t("agentTokens.revealCopyFailed")
          : "";
      revealMsgEl.hidden = !message;
      revealMsgEl.textContent = message;
    }
  };

  const collectKnownAgents = (): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const bot of deps.state.bots) {
      const name = bot.name.trim();
      const key = agentIdentityKey(name);
      if (!key || seen.has(key) || !isValidBotName(name)) continue;
      seen.add(key);
      out.push(name);
    }
    return out;
  };

  const formatStatusText = (item: PublicAgentToken): string => {
    const status = statusOf(item);
    if (status !== "grace") return t(`agentTokens.status.${status}`);
    const left = item.graceUntil! - nowRef();
    return left < 3_600_000 ? t("agentTokens.status.graceSoon") : t("agentTokens.status.grace", { h: Math.ceil(left / 3_600_000) });
  };

  const formatExpiry = (item: PublicAgentToken): string => {
    if (item.expiresAt === null) return t("agentTokens.expiresNever");
    const vars = { date: formatExpiryDate(item.expiresAt), d: Math.floor((item.expiresAt - nowRef()) / 86_400_000) };
    if (statusOf(item) === "expired" || statusOf(item) === "revoked") return t("agentTokens.expiresOn", vars);
    return t(vars.d < 1 ? "agentTokens.expiresToday" : "agentTokens.expiresIn", vars);
  };

  const renderAgentSuggestions = (): void => {
    if (!agentChips) return;
    const agents = collectKnownAgents();
    const typedKey = agentIdentityKey(agentInput?.value ?? "");
    agentChips.replaceChildren();
    agentChips.hidden = agents.length === 0;
    for (const name of agents) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "at-chip at-agent-chip";
      chip.dataset.agentSuggestion = name;
      chip.setAttribute("aria-pressed", String(typedKey !== "" && typedKey === agentIdentityKey(name)));
      chip.disabled = locked();
      chip.appendChild(setUserText(document.createElement("span"), deps.displayName(name), "clip"));
      agentChips.appendChild(chip);
    }
  };

  const renderScopeChips = (): void => {
    if (!scopeChips) return;
    for (const btn of scopeChips.querySelectorAll<HTMLButtonElement>("[data-at-scope]")) {
      const scope = btn.dataset.atScope as AgentTokenScope | undefined;
      if (!scope) continue;
      btn.setAttribute("aria-pressed", String(selectedScopes.has(scope)));
      btn.disabled = locked();
    }
  };

  const renderExpirySeg = (): void => {
    if (!expirySeg) return;
    const btns = [...expirySeg.querySelectorAll<HTMLButtonElement>("[data-expiry-days]")];
    for (const btn of btns) {
      const raw = btn.dataset.expiryDays ?? "";
      const val = raw === "" ? null : Number(raw);
      const active = val === selectedExpiryDays;
      btn.setAttribute("aria-checked", String(active));
      btn.tabIndex = active ? 0 : -1;
      btn.disabled = locked();
    }
  };

  /** A labelled row of choices, one of which is always selected (arrow keys: see `pickInRow`). */
  const radioField = (f: {
    label: string;
    className: string;
    attr: string;
    choices: Array<{ value: string; text: string }>;
    selected: string;
    /** What the selected choice means. */
    hint?: string;
  }): HTMLElement => {
    const field = document.createElement("div");
    field.className = "at-field";
    const label = document.createElement("span");
    label.className = "at-field-label";
    label.textContent = f.label;
    const seg = document.createElement("div");
    seg.className = `at-seg ${f.className}`;
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", f.label);
    for (const choice of f.choices) {
      const opt = document.createElement("button");
      opt.type = "button";
      opt.className = "at-seg-btn";
      opt.setAttribute("role", "radio");
      opt.setAttribute("aria-checked", String(choice.value === f.selected));
      opt.tabIndex = choice.value === f.selected ? 0 : -1;
      opt.setAttribute(f.attr, choice.value);
      opt.disabled = locked();
      opt.textContent = choice.text;
      seg.appendChild(opt);
    }
    field.append(label, seg);
    if (f.hint) {
      const hint = document.createElement("p");
      hint.className = "at-confirm-text";
      hint.id = "agentTokensRotateHint";
      hint.textContent = f.hint;
      seg.setAttribute("aria-describedby", hint.id);
      field.appendChild(hint);
    }
    return field;
  };

  const renderList = (): void => {
    if (!listEl) return;
    listEl.replaceChildren();
    if (tokens.length === 0) {
      if (unavailable()) return;
      const empty = document.createElement("p");
      empty.className = "at-empty";
      empty.textContent = t(
        view === "loading" ? "agentTokens.listLoading" : view === "failed" || corrupt ? "agentTokens.listUnknown" : "agentTokens.empty",
      );
      listEl.appendChild(empty);
      return;
    }

    const nowMs = nowRef();
    for (const item of tokens) {
      const status = statusOf(item);
      const card = document.createElement("article");
      card.className = "at-item";
      card.tabIndex = -1; // takes the focus when the box with its new token is closed
      card.dataset.tokenId = item.id;
      card.dataset.status = status;
      card.dataset.testid = `agent-token-item-${item.id}`;

      const head = document.createElement("div");
      head.className = "at-item-head";

      const titleWrap = document.createElement("div");
      titleWrap.className = "at-item-title-wrap";
      const nameEl = document.createElement("strong");
      nameEl.className = "at-item-agent";
      setUserText(nameEl, deps.displayName(item.agent), "wrap");
      titleWrap.appendChild(nameEl);
      if (item.label) {
        const memoEl = document.createElement("span");
        memoEl.className = "at-item-memo";
        setUserText(memoEl, item.label, "wrap");
        titleWrap.appendChild(memoEl);
      }

      const statusBadge = document.createElement("span");
      statusBadge.className = "at-status-pill";
      statusBadge.dataset.status = status;
      statusBadge.textContent = formatStatusText(item);

      head.append(titleWrap, statusBadge);
      card.appendChild(head);

      const idRow = document.createElement("div");
      idRow.className = "at-item-id-row";
      const prefixEl = document.createElement("code");
      prefixEl.className = "at-prefix";
      prefixEl.textContent = item.maskedToken;
      idRow.appendChild(prefixEl);

      const scopesText = document.createElement("span");
      scopesText.className = "at-scopes-summary";
      scopesText.textContent = item.scopes
        .map((sc) => t(`agentTokens.scope.${sc}`))
        .join(" · ");
      idRow.appendChild(scopesText);
      card.appendChild(idRow);

      const metaRow = document.createElement("div");
      metaRow.className = "at-item-meta";
      const usedSpan = document.createElement("span");
      usedSpan.textContent = item.lastUsedAt
        ? t("agentTokens.lastUsed", { rel: formatRelativeActivityTime(item.lastUsedAt, nowMs) })
        : t("agentTokens.lastUsedNever");
      const sepSpan = document.createElement("span");
      sepSpan.setAttribute("aria-hidden", "true");
      sepSpan.textContent = "·";
      const expSpan = document.createElement("span");
      expSpan.textContent = formatExpiry(item);
      metaRow.append(usedSpan, sepSpan, expSpan);
      card.appendChild(metaRow);

      const rowBusy = locked();
      const actions = document.createElement("div");
      actions.className = "at-item-actions";

      if (status !== "revoked") {
        const rotBtn = document.createElement("button");
        rotBtn.type = "button";
        rotBtn.className = "at-btn at-btn-ghost";
        rotBtn.dataset.atAction = "open-rotate";
        rotBtn.dataset.tokenId = item.id;
        rotBtn.dataset.testid = `agent-token-rotate-${item.id}`;
        rotBtn.setAttribute("aria-expanded", String(rotatingId === item.id));
        rotBtn.disabled = rowBusy;
        rotBtn.textContent = t("agentTokens.rotateBtn");

        const revBtn = document.createElement("button");
        revBtn.type = "button";
        revBtn.className = "at-btn at-btn-danger-outline";
        revBtn.dataset.atAction = "open-revoke";
        revBtn.dataset.tokenId = item.id;
        revBtn.dataset.testid = `agent-token-revoke-${item.id}`;
        revBtn.setAttribute("aria-expanded", String(confirmingRevokeId === item.id));
        revBtn.disabled = rowBusy;
        revBtn.textContent = t("agentTokens.revokeBtn");

        actions.append(rotBtn, revBtn);
      } else {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "at-btn at-btn-ghost";
        delBtn.dataset.atAction = "delete";
        delBtn.dataset.tokenId = item.id;
        delBtn.dataset.testid = `agent-token-delete-${item.id}`;
        delBtn.disabled = rowBusy;
        setButtonText(delBtn, "agentTokens.deleteBtn", "agentTokens.deleting", isRunning("delete", item.id));
        actions.appendChild(delBtn);
      }
      card.appendChild(actions);

      if (rotatingId === item.id && status !== "revoked") {
        const drawer = document.createElement("div");
        drawer.className = "at-inline-drawer";
        drawer.dataset.testid = `agent-token-rotate-panel-${item.id}`;

        const note = (text: string): HTMLElement => {
          const el = document.createElement("p");
          el.className = "at-confirm-text";
          el.textContent = text;
          return el;
        };
        if (status === "grace") {
          const warning = note(t("agentTokens.rotateStopsOld", { prefix: `${item.previousPrefix}••••` }));
          warning.dataset.testid = `agent-token-rotate-warning-${item.id}`;
          drawer.appendChild(warning);
        }
        if (status === "expired") {
          drawer.appendChild(note(t("agentTokens.rotateExpired")));
        } else {
          const graceEnds = nowMs + rotateGraceHours * 3_600_000;
          const hint =
            rotateGraceHours === 0
              ? t("agentTokens.rotateHintNow")
              : item.expiresAt !== null && item.expiresAt < graceEnds
                ? t("agentTokens.rotateHintExpiry", { when: formatDateTime(item.expiresAt) })
                : t("agentTokens.rotateHintGrace", { h: rotateGraceHours });
          drawer.appendChild(
            radioField({
              label: status === "grace" ? t("agentTokens.rotateGraceLabelCurrent", { prefix: item.maskedToken }) : t("agentTokens.rotateGraceLabel"),
              className: "at-grace-seg",
              attr: "data-at-grace",
              choices: UI_GRACE_CHOICES.map((h) => ({ value: String(h), text: t(`agentTokens.rotateGrace.${h}` as I18nKey) })),
              selected: String(rotateGraceHours),
              hint,
            }),
          );
        }
        // The same length again is the default, so one that is not among the usual choices is offered too.
        const days = UI_EXPIRY_CHOICES.includes(item.expiresInDays) ? UI_EXPIRY_CHOICES : [...UI_EXPIRY_CHOICES, item.expiresInDays].sort((a, b) => (a ?? 0) - (b ?? 0));
        drawer.appendChild(
          radioField({
            label: t("agentTokens.rotateExpiryLabel"),
            className: days.length > UI_EXPIRY_CHOICES.length ? "at-seg-many" : "at-expiry-seg",
            attr: "data-at-rotate-expiry",
            choices: days.map((d) => ({
              value: String(d ?? ""),
              text: d === null ? t("agentTokens.expiry.none") : UI_EXPIRY_CHOICES.includes(d) ? t(`agentTokens.expiry.${d}` as I18nKey) : t("agentTokens.expiry.days", { d }),
            })),
            selected: String(rotateExpiryDays ?? ""),
          }),
        );

        const drawerActions = document.createElement("div");
        drawerActions.className = "at-confirm-actions";

        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "at-btn at-btn-primary";
        confirmBtn.dataset.atAction = "confirm-rotate";
        confirmBtn.dataset.tokenId = item.id;
        confirmBtn.dataset.testid = `agent-token-rotate-confirm-${item.id}`;
        confirmBtn.disabled = rowBusy;
        const idleText = status === "grace" ? "agentTokens.rotateConfirmStop" : "agentTokens.rotateConfirm";
        setButtonText(confirmBtn, idleText, "agentTokens.rotating", isRunning("rotate", item.id));

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "at-btn at-btn-ghost";
        cancelBtn.dataset.atAction = "cancel-inline";
        cancelBtn.dataset.testid = `agent-token-rotate-cancel-${item.id}`;
        cancelBtn.disabled = rowBusy;
        cancelBtn.textContent = t("agentTokens.rotateCancel");

        drawerActions.append(confirmBtn, cancelBtn);
        drawer.append(drawerActions);
        card.appendChild(drawer);
      }

      if (confirmingRevokeId === item.id && status !== "revoked") {
        const confirmBox = document.createElement("div");
        confirmBox.className = "at-confirm-box";
        confirmBox.setAttribute("role", "alert");
        confirmBox.dataset.testid = `agent-token-revoke-confirm-box-${item.id}`;

        const msg = document.createElement("p");
        msg.className = "at-confirm-text";
        msg.textContent = t("agentTokens.revokePrompt");

        const btnRow = document.createElement("div");
        btnRow.className = "at-confirm-actions";

        const yesBtn = document.createElement("button");
        yesBtn.type = "button";
        yesBtn.className = "at-btn at-btn-danger";
        yesBtn.dataset.atAction = "confirm-revoke";
        yesBtn.dataset.tokenId = item.id;
        yesBtn.dataset.testid = `agent-token-revoke-confirm-${item.id}`;
        yesBtn.disabled = rowBusy;
        setButtonText(yesBtn, "agentTokens.revokeConfirm", "agentTokens.revoking", isRunning("revoke", item.id));

        const noBtn = document.createElement("button");
        noBtn.type = "button";
        noBtn.className = "at-btn at-btn-ghost";
        noBtn.dataset.atAction = "cancel-inline";
        noBtn.dataset.testid = `agent-token-revoke-cancel-${item.id}`;
        noBtn.disabled = rowBusy;
        noBtn.textContent = t("agentTokens.revokeCancel");

        btnRow.append(yesBtn, noBtn);
        confirmBox.append(msg, btnRow);
        card.appendChild(confirmBox);
      }

      if (rowError?.id === item.id) {
        const err = document.createElement("p");
        err.className = "at-status";
        err.setAttribute("role", "alert");
        err.dataset.testid = `agent-token-error-${item.id}`;
        err.textContent = say(rowError.message);
        card.appendChild(err);
      }

      listEl.appendChild(card);
    }
  };

  const currentStates = (): Record<AgentTokensPanelState, boolean> => {
    const demo = deps.isDemo() === true;
    const known = view === "ready" && !demo;
    const nowMs = nowRef();
    const has = (status: AgentTokenStatus) => tokens.some((item) => statusOf(item) === status);
    const graceSoon = (item: PublicAgentToken) => item.graceUntil! - nowMs < 3_600_000;
    const inGrace = tokens.filter((item) => statusOf(item) === "grace");
    const rotating = tokens.find((item) => item.id === rotatingId);
    const failed = (at: Message | null | undefined, key: I18nKey) => at?.key === key;
    return {
      demo,
      liveOff: view === "liveOff" && !demo,
      loading: view === "loading" && !demo,
      corrupt: known && corrupt && !legacyForcedByEnv,
      corruptForced: known && corrupt && legacyForcedByEnv,
      commandCopied,
      commandCopyFailed: known && corrupt && commandCopyFailed,
      readOnly: known && readOnly && !corrupt,
      loadFailed: view === "failed" && !demo && unsettled?.cause !== "lost",
      outcomeUnknown: view === "failed" && !demo && unsettled?.cause === "lost",
      retrying,
      revealed: revealedToken !== null,
      copied: copiedFlash,
      copyFailed: copyFailed && !keepFirst,
      keepFirst: keepFirst && !copyFailed,
      keepFirstByHand: keepFirst && copyFailed,
      secretHidden: failed(notice, "agentTokens.secretHidden"),
      tokenGone: failed(notice, "agentTokens.errGone"),
      creating: running?.kind === "create",
      agentError: formError?.at === "agent",
      scopeError: formError?.at === "scopes",
      createError: formError?.at === "create",
      limitError: failed(formError?.message, "agentTokens.errLimit"),
      writeError: failed(formError?.message, "agentTokens.errWrite"),
      restartError: failed(formError?.message, "agentTokens.errRestart"),
      listEmpty: known && !corrupt && tokens.length === 0,
      statusActive: has("active"),
      statusGrace: inGrace.some((item) => !graceSoon(item)),
      statusGraceSoon: inGrace.some(graceSoon),
      statusExpired: has("expired"),
      statusRevoked: has("revoked"),
      rotateOpen: !!rotating && statusOf(rotating) === "active",
      rotateInGrace: !!rotating && statusOf(rotating) === "grace",
      rotateExpired: !!rotating && statusOf(rotating) === "expired",
      revokeOpen: confirmingRevokeId !== null,
      rowBusy: running !== null && "id" in running,
      rotating: running?.kind === "rotate",
      revoking: running?.kind === "revoke",
      deleting: running?.kind === "delete",
      rowError: rowError !== null,
      createdLost: failed(rowError?.message, "agentTokens.createdLost"),
      rotatedLost: failed(rowError?.message, "agentTokens.rotatedLostGrace"),
      legacyOff: known && !policy.allowLegacyShared,
      legacyConfirm: known && confirmingLegacyOff,
      legacyChanging: running?.kind === "policy" && !confirmingLegacyOff,
      legacyTurningOff: running?.kind === "policy" && confirmingLegacyOff,
      legacyError: policyError !== null,
      legacyForcedEnv: legacyForcedByEnv,
      legacyDisabledEnv: legacyDisabledByEnv && !legacyForcedByEnv,
    };
  };

  const render = (): void => {
    keepFocus(paint);
    presentSecret();
  };

  const paint = (): void => {
    if (!panel) return;
    const states = currentStates();
    panel.dataset.atStates = (Object.keys(states) as AgentTokensPanelState[]).filter((s) => states[s]).join(" ");
    const activeCount = activeTokenCount();
    const usable = view === "ready" && !corrupt;

    if (countBadge) {
      countBadge.textContent = unavailable()
        ? t("agentTokens.countOff")
        : view === "loading"
          ? t("agentTokens.countLoading")
          : !usable
            ? t("agentTokens.countUnknown")
            : activeCount > 0
              ? t("agentTokens.countBadge", { n: activeCount })
              : t("agentTokens.countNone");
    }

    const alert: I18nKey | null = deps.isDemo()
      ? "agentTokens.demoAlert"
      : view === "liveOff"
        ? "agentTokens.liveOffAlert"
        : view === "failed"
          ? unsettled?.cause === "lost"
            ? "agentTokens.outcomeUnknown"
            : "agentTokens.loadFailed"
          : corrupt
            ? legacyForcedByEnv
              ? "agentTokens.corruptForcedAlert"
              : "agentTokens.corruptAlert"
            : readOnly
              ? "agentTokens.readOnlyAlert"
              : null;
    if (alertEl) alertEl.hidden = !alert;
    if (alertTextEl) alertTextEl.textContent = alert ? t(alert) : "";
    if (fixStepsEl) fixStepsEl.textContent = t("agentTokens.fixSteps");
    if (fixMsgEl) fixMsgEl.textContent = t("agentTokens.fixCopyFailed");
    if (fixBox) fixBox.hidden = !(view === "ready" && corrupt && !deps.isDemo());
    if (fixCopyBtn) setButtonText(fixCopyBtn, "agentTokens.fixCopy", "agentTokens.revealCopied", commandCopied);
    if (fixMsgEl) fixMsgEl.hidden = !commandCopyFailed;
    if (retryBtn) {
      retryBtn.hidden = view !== "failed" || deps.isDemo() !== false;
      retryBtn.disabled = retrying || running !== null;
      setButtonText(retryBtn, "agentTokens.retry", "agentTokens.listLoading", retrying);
    }
    if (noticeEl) {
      noticeEl.hidden = !notice;
      noticeEl.textContent = notice ? say(notice) : "";
    }
    if (progressEl) {
      const progress = progressText();
      progressEl.textContent = progress ? t(progress) : "";
    }

    if (createCard) createCard.hidden = unavailable();
    if (policyBox) policyBox.hidden = unavailable();
    if (listEl?.parentElement) listEl.parentElement.hidden = unavailable();

    renderReveal();
    renderAgentSuggestions();
    renderScopeChips();
    renderExpirySeg();

    if (agentInput) agentInput.disabled = locked();
    if (labelInput) labelInput.disabled = locked();
    if (createBtn) {
      createBtn.disabled = locked();
      setButtonText(createBtn, "agentTokens.createBtn", "agentTokens.creating", running?.kind === "create");
    }
    if (formErrorEl) {
      if (formError?.at === "agent") agentInput?.after(formErrorEl);
      else if (formError?.at === "scopes") scopeChips?.after(formErrorEl);
      else createBtn?.before(formErrorEl);
      formErrorEl.hidden = !formError;
      formErrorEl.textContent = formError ? say(formError.message) : "";
    }
    if (agentInput) {
      agentInput.removeAttribute("aria-invalid");
      agentInput.removeAttribute("aria-describedby");
      if (formError?.at === "agent") {
        agentInput.setAttribute("aria-invalid", "true");
        agentInput.setAttribute("aria-describedby", "agentTokensFormError");
      }
    }

    renderList();

    if (legacyToggle) {
      const on = view === "ready" && policy.allowLegacyShared;
      legacyToggle.setAttribute("aria-checked", String(on));
      legacyToggle.disabled = locked() || legacyForcedByEnv || legacyDisabledByEnv;
      if (legacyStateEl) legacyStateEl.textContent = on ? "ON" : "OFF";
      const waiting = running?.kind === "policy" && !confirmingLegacyOff;
      legacyToggle.dataset.waiting = String(waiting);
      if (legacyWaitEl) legacyWaitEl.hidden = !waiting;
    }
    if (legacyConfirmBox) {
      legacyConfirmBox.hidden = !confirmingLegacyOff || view !== "ready";
    }
    if (legacyConfirmYes) {
      legacyConfirmYes.disabled = locked();
      setButtonText(legacyConfirmYes, "agentTokens.legacyConfirmYes", "agentTokens.legacyTurningOff", running?.kind === "policy");
    }
    if (legacyConfirmNo) legacyConfirmNo.disabled = locked();

    if (policyNoteEl) {
      const note =
        view !== "ready"
          ? t("agentTokens.legacyUnknown")
          : legacyForcedByEnv
            ? t("agentTokens.legacyForcedEnv")
            : legacyDisabledByEnv
              ? t("agentTokens.legacyDisabledEnv")
              : null;
      policyNoteEl.hidden = !note;
      policyNoteEl.textContent = note ?? "";
    }
    if (statusEl) {
      statusEl.hidden = !policyError;
      statusEl.textContent = policyError ? say(policyError) : "";
    }
  };

  const syncFromServer = async (): Promise<void> => {
    if (deps.isDemo() !== false) {
      clearSecret();
      tokens = [];
      render();
      return;
    }
    const mine = ++generation;
    try {
      const res = await fetchAgentTokens();
      if (mine !== generation) return;
      tokens = res.tokens;
      policy = res.policy;
      readOnly = res.readOnly;
      corrupt = res.corrupt;
      legacyForcedByEnv = res.legacyForcedByEnv;
      legacyDisabledByEnv = res.legacyDisabledByEnv;
      serverClockOffsetMs = Number.isFinite(res.serverTime) ? res.serverTime - Date.now() : 0;
      view = "ready";
      settle();
    } catch (e) {
      if (mine !== generation) return;
      // What was on screen may no longer be true, so it goes: unknown is not the same as unchanged.
      tokens = [];
      view = e instanceof ApiError && e.code === "live_disabled" ? "liveOff" : "failed";
    }
    render();
  };

  /** The list is fresh: compare it with the change that did not end well, and say what is true now. */
  const settle = (): void => {
    if (!unsettled) return;
    const { op, cause } = unsettled;
    unsettled = null;
    const lost = cause === "lost";
    // A locked store explains itself in the panel's alert.
    const why: Message | null = cause === "locked" && readOnly ? null : { key: cause === "locked" ? "agentTokens.errServer" : CAUSE_TEXT[cause] };
    if (op.kind === "create") {
      const made = lost && tokens.find((item) => !op.known.has(item.id) && item.agentKey === op.agentKey && item.label === op.label);
      if (made) {
        resetForm();
        rowError = { id: made.id, message: { key: "agentTokens.createdLost" } };
        moveFocusTo(cardOf(made.id));
      } else if (why) {
        formError = { at: cause === "badAgent" ? "agent" : "create", message: why };
      }
      return;
    }
    if (op.kind === "policy") {
      if (policy.allowLegacyShared !== op.want) policyError = why;
      else closeLegacyConfirm();
      return;
    }
    const item = tokens.find((candidate) => candidate.id === op.id);
    if (op.kind === "rotate") {
      if (!item) {
        rotatingId = null;
        notice = { key: "agentTokens.errGone" };
        moveFocusTo("#agentTokensNotice"); // the card and its buttons are gone
      } else if (item.tokenPrefix !== op.prefix || statusOf(item) === "revoked") {
        rotatingId = null;
        moveFocusTo(cardOf(op.id));
        const replaced = lost && statusOf(item) !== "revoked";
        rowError = {
          id: op.id,
          message: !replaced
            ? { key: "agentTokens.errChanged" }
            : item.previousPrefix
              ? { key: "agentTokens.rotatedLostGrace", vars: { prefix: `${item.previousPrefix}••••` } }
              : { key: "agentTokens.rotatedLost" },
        };
      } else if (why) {
        rowError = { id: op.id, message: why };
      }
      return;
    }
    // Revoked or removed is what was asked for, no matter which answer got lost or which screen did it.
    const done = !item || (op.kind === "revoke" && item.revokedAt !== null);
    if (done) {
      confirmingRevokeId = null;
      moveFocusTo(item ? byTestId(`agent-token-delete-${op.id}`) : "#agentTokensListHeading");
    } else if (why) {
      rowError = { id: op.id, message: why };
    }
  };

  /** Brings the message about the last change into view. */
  const showMessage = (): void => {
    const el =
      view === "failed"
        ? alertEl
        : formError
          ? formErrorEl
          : rowError
            ? listEl?.querySelector(byTestId(`agent-token-error-${rowError.id}`))
            : policyError
              ? statusEl
              : notice
                ? noticeEl
                : null;
    ensureVisible(el);
  };

  const perform = async <T>(op: Op, call: () => Promise<T>, done: (res: T) => void): Promise<void> => {
    running = op;
    formError = rowError = policyError = null;
    if (op.kind !== "create" || !noticeUnseen) {
      notice = null;
      noticeUnseen = false;
    }
    generation++; // a list asked for before this change must not overwrite its result
    render();
    try {
      const res = await call();
      generation++;
      done(res);
      deps.fx.lockTick();
    } catch (e) {
      unsettled = { op, cause: causeOf(e) };
      await syncFromServer();
      if (view === "failed") moveFocusTo("#agentTokensRetry");
    } finally {
      running = null;
      render();
      showMessage();
    }
  };

  const replaceToken = (record: PublicAgentToken): void => {
    tokens = tokens.map((item) => (item.id === record.id ? record : item));
  };

  const resetForm = (): void => {
    if (agentInput) agentInput.value = "";
    if (labelInput) labelInput.value = "";
    selectedScopes = new Set(DEFAULT_AGENT_TOKEN_SCOPES);
    selectedExpiryDays = null;
  };

  /** The question stays open while its answer is carried out, and if that fails. */
  const closeLegacyConfirm = (): void => {
    if (confirmingLegacyOff) moveFocusTo("#agentTokensLegacyToggle");
    confirmingLegacyOff = false;
  };

  const commitLegacyToggle = async (nextAllow: boolean): Promise<void> => {
    if (locked()) return;
    await perform({ kind: "policy", want: nextAllow }, () => putAgentTokensPolicy({ allowLegacyShared: nextAllow }), (res) => {
      policy = res.policy;
      closeLegacyConfirm();
    });
  };

  // ---- Event wiring --------------------------------------------------------

  revealCopyBtn?.addEventListener("click", async () => {
    if (!revealedToken) return;
    const token = revealedToken;
    const ok = await copyText(token);
    if (revealedToken !== token) return; // hidden or replaced while the clipboard was asked
    if (copyFlashTimer !== null) window.clearTimeout(copyFlashTimer);
    copyFlashTimer = null;
    copiedFlash = ok;
    copyFailed = !ok;
    if (ok) everCopied = true;
    keepFirst = false; // answered by the result of this press
    render();
    // The clipboard fallback may have taken the focus with its helper field.
    if (!focusInPanel()) revealCopyBtn.focus({ preventScroll: true });
    if (!ok) {
      if (revealCodeEl) window.getSelection()?.selectAllChildren(revealCodeEl);
      ensureVisible(revealMsgEl);
      return;
    }
    deps.fx.lockTick();
    copyFlashTimer = window.setTimeout(() => {
      copiedFlash = false;
      copyFlashTimer = null;
      render();
    }, 1800);
  });

  revealDismissBtn?.addEventListener("click", () => {
    dismissSecret();
    deps.fx.lockTick();
  });

  fixCopyBtn?.addEventListener("click", async () => {
    const ok = await copyText(RECOVERY_COMMAND);
    if (!focusInPanel()) fixCopyBtn.focus({ preventScroll: true });
    commandCopyFailed = !ok;
    if (!ok) {
      render();
      if (fixCmdEl) window.getSelection()?.selectAllChildren(fixCmdEl);
      ensureVisible(fixMsgEl);
      return;
    }
    commandCopied = true;
    deps.fx.lockTick();
    render();
    window.setTimeout(() => {
      commandCopied = false;
      render();
    }, 1800);
  });

  retryBtn?.addEventListener("click", async () => {
    if (retrying) return;
    retrying = true;
    render();
    await syncFromServer();
    retrying = false;
    if (view !== "failed") {
      moveFocusTo(
        rowError ? cardOf(rowError.id) : notice ? "#agentTokensNotice" : formError ? "#agentTokensCreateBtn" : policyError ? "#agentTokensLegacyToggle" : "#agentTokensListHeading",
      );
    }
    render();
    showMessage();
  });

  agentInput?.addEventListener("input", () => {
    formError = null;
    render();
  });

  agentChips?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-agent-suggestion]");
    const name = btn?.dataset.agentSuggestion;
    if (!name || !agentInput) return;
    agentInput.value = name;
    formError = null;
    deps.fx.lockTick();
    render();
  });

  scopeChips?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-at-scope]");
    const scope = btn?.dataset.atScope as AgentTokenScope | undefined;
    if (!scope || btn?.disabled) return;
    if (selectedScopes.has(scope)) selectedScopes.delete(scope);
    else selectedScopes.add(scope);
    formError = null;
    deps.fx.lockTick();
    render();
  });

  if (expirySeg) {
    const pickExpiry = (btn: HTMLButtonElement) => {
      const raw = btn.dataset.expiryDays ?? "";
      selectedExpiryDays = raw === "" ? null : Number(raw);
      deps.fx.lockTick();
      render();
    };
    expirySeg.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-expiry-days]");
      if (btn && !btn.disabled) pickExpiry(btn);
    });
    expirySeg.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const opts = [...expirySeg.querySelectorAll<HTMLButtonElement>("[data-expiry-days]")];
      if (!opts.length) return;
      const at = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-checked") === "true"));
      const next = opts[(at + step + opts.length) % opts.length]!;
      pickExpiry(next);
      next.focus();
    });
  }

  /** Shows the reason right under the field and puts both in view with the focus on the field. */
  const failField = (at: "agent" | "scopes", key: I18nKey): void => {
    formError = { at, message: { key } };
    render();
    const field = at === "agent" ? agentInput : scopeChips?.querySelector<HTMLElement>("[data-at-scope]");
    field?.focus({ preventScroll: true });
    ensureVisible(formErrorEl?.closest(".at-field"));
  };

  createBtn?.addEventListener("click", async () => {
    if (locked() || firstCopyThisOne()) return;
    const rawAgent = (agentInput?.value ?? "").trim();
    if (!rawAgent) {
      failField("agent", "agentTokens.errAgentRequired");
      return;
    }
    const agent = parseAgentTokenAgent(rawAgent); // the server's own rule
    if (!agent) {
      failField("agent", "agentTokens.errAgentInvalid");
      return;
    }
    const scopes = ALL_AGENT_TOKEN_SCOPES.filter((s) => selectedScopes.has(s));
    if (scopes.length === 0) {
      failField("scopes", "agentTokens.errScopeRequired");
      return;
    }
    const label = sanitizeAgentTokenLabel(labelInput?.value ?? "");
    await perform(
      { kind: "create", known: new Set(tokens.map((item) => item.id)), agentKey: agent.agentKey, label },
      () => createAgentToken({ agent: agent.agent, label, scopes, expiresInDays: selectedExpiryDays }),
      (res) => {
        resetForm();
        confirmingLegacyOff = false;
        tokens = [res.record, ...tokens.filter((item) => item.id !== res.record.id)];
        showSecretOnce(res.token, res.record);
      },
    );
  });

  /** Brings the token's card into view, or only the part that just opened if the card is too tall for that. */
  const showOpened = (id: string, part: string): void => {
    const card = listEl?.querySelector<HTMLElement>(byTestId(`agent-token-item-${id}`));
    const view = panel?.closest(".st-body")?.clientHeight ?? window.innerHeight;
    ensureVisible(card && card.offsetHeight > view ? card.querySelector(byTestId(`${part}-${id}`)) : card);
  };

  /** Picks a choice of the two rows in the rotate drawer. True when `btn` belongs to one of them. */
  const pickInRow = (btn: HTMLButtonElement | null | undefined): boolean => {
    const grace = btn?.getAttribute("data-at-grace") ?? null;
    const expiry = btn?.getAttribute("data-at-rotate-expiry") ?? null;
    if (!btn || btn.disabled || (grace === null && expiry === null)) return false;
    if (grace !== null) rotateGraceHours = Number(grace) as AgentTokenGraceHours;
    else rotateExpiryDays = expiry === "" ? null : Number(expiry);
    deps.fx.lockTick();
    moveFocusTo(selectorOf(btn)!);
    render();
    return true;
  };

  listEl?.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    if (pickInRow(target.closest<HTMLButtonElement>(".at-seg-btn"))) return;
    const actionBtn = target.closest<HTMLButtonElement>("[data-at-action]");
    if (!actionBtn || actionBtn.disabled) return;
    const action = actionBtn.dataset.atAction;
    const id = actionBtn.dataset.tokenId ?? "";

    if (action === "cancel-inline") {
      if (rotatingId) moveFocusTo(byTestId(`agent-token-rotate-${rotatingId}`));
      if (confirmingRevokeId) moveFocusTo(byTestId(`agent-token-revoke-${confirmingRevokeId}`));
      rotatingId = null;
      confirmingRevokeId = null;
      deps.fx.lockTick();
      render();
      return;
    }
    rowError = null;
    if (action === "open-rotate") {
      confirmingRevokeId = null;
      rotatingId = rotatingId === id ? null : id;
      rotateGraceHours = 24;
      rotateExpiryDays = tokens.find((item) => item.id === id)?.expiresInDays ?? null;
      deps.fx.lockTick();
      render();
      if (rotatingId) showOpened(id, "agent-token-rotate-panel");
      return;
    }
    if (action === "open-revoke") {
      rotatingId = null;
      confirmingRevokeId = confirmingRevokeId === id ? null : id;
      deps.fx.lockTick();
      render();
      if (confirmingRevokeId) showOpened(id, "agent-token-revoke-confirm-box");
      return;
    }
    const item = tokens.find((candidate) => candidate.id === id);
    if (!item) return;
    if (action === "confirm-rotate") {
      if (firstCopyThisOne()) return;
      const input = {
        graceHours: statusOf(item) === "expired" ? (0 as const) : rotateGraceHours,
        expiresInDays: rotateExpiryDays,
        expectedPrefix: item.tokenPrefix,
      };
      await perform({ kind: "rotate", id, prefix: item.tokenPrefix }, () => rotateAgentToken(id, input), (res) => {
        replaceToken(res.record);
        rotatingId = null;
        showSecretOnce(res.token, res.record);
      });
    } else if (action === "confirm-revoke") {
      await perform({ kind: "revoke", id }, () => revokeAgentToken(id), (res) => {
        replaceToken(res.record);
        confirmingRevokeId = null;
        if (revealedId === id) clearSecret(); // the token on screen no longer works
        moveFocusTo(byTestId(`agent-token-delete-${id}`));
      });
    } else if (action === "delete") {
      await perform({ kind: "delete", id }, () => deleteAgentToken(id), () => {
        const next = tokens[tokens.findIndex((candidate) => candidate.id === id) + 1];
        tokens = tokens.filter((candidate) => candidate.id !== id);
        moveFocusTo(next ? `[data-token-id="${CSS.escape(next.id)}"] button` : "#agentTokensListHeading");
      });
    }
  });

  listEl?.addEventListener("keydown", (e) => {
    const seg = (e.target as HTMLElement).closest<HTMLElement>(".at-seg");
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!seg || !step) return;
    e.preventDefault();
    const opts = [...seg.querySelectorAll<HTMLButtonElement>(".at-seg-btn")];
    const at = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-checked") === "true"));
    pickInRow(opts[(at + step + opts.length) % opts.length]);
  });

  legacyToggle?.addEventListener("click", () => {
    if (locked() || legacyForcedByEnv || legacyDisabledByEnv) return;
    if (policy.allowLegacyShared) {
      if (activeTokenCount() === 0) {
        confirmingLegacyOff = !confirmingLegacyOff;
        deps.fx.lockTick();
        render();
        if (confirmingLegacyOff) ensureVisible(legacyConfirmBox);
        return;
      }
      void commitLegacyToggle(false);
    } else {
      void commitLegacyToggle(true);
    }
  });

  legacyConfirmYes?.addEventListener("click", () => {
    void commitLegacyToggle(false);
  });

  legacyConfirmNo?.addEventListener("click", () => {
    confirmingLegacyOff = false;
    deps.fx.lockTick();
    moveFocusTo("#agentTokensLegacyToggle");
    render();
  });

  panel?.addEventListener("toggle", () => {
    if (panel.open) {
      // The panel often opens below the fold: a warning at its top must not go unnoticed.
      void syncFromServer().then(() => {
        const at = focusInPanel(); // on the summary, unless the owner is already using the form
        if (!panel.open || (at && !at.closest("summary"))) return;
        ensureVisible(alertEl);
        if (noticeUnseen) ensureVisible(noticeEl);
        noticeUnseen = false;
      });
    } else {
      notice = null;
      noticeUnseen = commandCopyFailed = false;
      dropSecret();
      confirmingLegacyOff = false;
      rotatingId = null;
      confirmingRevokeId = null;
      formError = rowError = policyError = null;
      render();
    }
  });

  window.addEventListener("pagehide", () => dropSecret());
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    render();
    presentNotice();
  });
  document.addEventListener("swipedeck:locale", render);
  render();

  return {
    opened: () => {
      // One frame later the sheet has taken the focus and noted where to return it.
      requestAnimationFrame(presentNotice);
      void syncFromServer();
    },
    render,
    clearSecret: () => dropSecret(),
  };
}
