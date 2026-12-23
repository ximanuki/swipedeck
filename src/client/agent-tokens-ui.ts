// Settings UI controller for U7 per-agent access tokens (#421 U7):
// - Lists masked per-agent tokens (never plaintext or hashes)
// - Issues new tokens with agent selector, optional note, scope pills, expiry pill segment (default: no expiry)
// - Displays newly created / rotated plaintext ONCE in `.at-reveal-box`; wipes from DOM + closure on
//   dismiss, settings sheet close, `pagehide`, or 5-minute timeout (never uses localStorage/sessionStorage)
// - Supports zero-downtime rotation with inline grace period selector (`24h (rec)` / `1h` / `Immediate`)
// - Supports inline 2-step confirmation for revoke and for turning OFF legacy shared token when 0 active keys exist
// - Builds all DOM nodes via `document.createElement` + `textContent` (never `innerHTML`, never `window.confirm`)

import {
  ALL_AGENT_TOKEN_SCOPES,
  DEFAULT_AGENT_TOKEN_SCOPES,
  defaultAgentTokenPolicy,
  type AgentTokenGraceHours,
  type AgentTokenPolicy,
  type AgentTokenScope,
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
import { t } from "./i18n";
import { formatRelativeActivityTime } from "./liveness";
import { reduced, reveal } from "./motion";
import type { DeckState } from "./state";
import { setUserText } from "./user-text";

const SECRET_AUTO_CLEAR_MS = 5 * 60 * 1000;
const UI_GRACE_CHOICES: readonly AgentTokenGraceHours[] = [24, 1, 0];

export interface AgentTokensUiDeps {
  state: DeckState;
  fx: Fx;
  displayName: (agent: string) => string;
  isDemo: () => boolean;
}

export interface AgentTokensUiController {
  syncFromServer: () => Promise<void>;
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

export function initAgentTokensUi(deps: AgentTokensUiDeps): AgentTokensUiController {
  const panel = document.getElementById("settingsAgentTokens") as HTMLDetailsElement | null;
  const countBadge = document.getElementById("agentTokensCountBadge");
  const alertEl = document.getElementById("agentTokensAlert");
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
  let creating = false;
  let busyRowId: string | null = null;
  let rotatingId: string | null = null;
  let rotateGraceHours: AgentTokenGraceHours = 24;
  let confirmingRevokeId: string | null = null;
  let confirmingLegacyOff = false;
  let policyBusy = false;

  /** Each error shows next to what it is about: the field, the token's own card, or the policy switch. */
  let formError: { at: "agent" | "scopes" | "create"; text: string } | null = null;
  let rowError: { id: string; text: string } | null = null;
  let policyError: string | null = null;
  let loadFailed = false;
  let generation = 0;

  // One-time plaintext secret: held ONLY in memory here, never in storage or datasets.
  let revealedToken: string | null = null;
  let revealedAgent: string | null = null;
  let secretTimer: number | null = null;
  let copyFlashTimer: number | null = null;
  let copiedFlash = false;
  let copyFailed = false;
  /** A token has arrived and has not been brought in front of the owner yet. */
  let secretUnseen = false;

  /** Selectors: where a handler sends the focus next, and who lost it to a request still running. */
  let focusNext: string | null = null;
  let focusHeld: string | null = null;

  const nowRef = (): number => Date.now() + serverClockOffsetMs;

  const activeTokenCount = (): number =>
    tokens.filter((item) => item.status === "active" || item.status === "grace").length;

  const clearSecret = (): void => {
    revealedToken = null;
    revealedAgent = null;
    copiedFlash = false;
    copyFailed = false;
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
      revealCopyBtn.textContent = t("agentTokens.revealCopy");
    }
  };

  /** Puts the secret box away; the focus moves to the panel's heading right above it, not to the page. */
  const hideSecret = (): void => {
    const hadFocus = !!revealBox?.contains(document.activeElement);
    clearSecret();
    render();
    if (hadFocus) panel?.querySelector<HTMLElement>("summary")?.focus();
  };

  /** The caller renders next; that is when the box is brought into view (`presentSecret`). */
  const showSecretOnce = (plaintext: string, agent: string): void => {
    clearSecret();
    revealedToken = plaintext;
    revealedAgent = agent;
    secretUnseen = true;
    secretTimer = window.setTimeout(hideSecret, SECRET_AUTO_CLEAR_MS);
    // The answer can arrive after the owner folded the panel: the only copy must not wait unseen.
    if (panel) panel.open = true;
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
    revealBox.scrollIntoView({ block: "start", behavior: "instant" });
    reveal(revealBox);
  };

  const ensureVisible = (el: Element | null | undefined): void => {
    el?.scrollIntoView({ block: "nearest", behavior: reduced() ? "instant" : "smooth" });
  };

  const byTestId = (id: string): string => `[data-testid="${CSS.escape(id)}"]`;

  const selectorOf = (el: HTMLElement): string | null => {
    if (el.id) return `#${CSS.escape(el.id)}`;
    for (const attr of ["data-testid", "data-agent-suggestion", "data-at-scope", "data-expiry-days", "data-at-grace"]) {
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
    const target = panel?.querySelector<HTMLElement>(wanted);
    if (!canFocus(target)) focusHeld = creating || policyBusy || busyRowId !== null ? wanted : null;
    else if (target !== now) target.focus();
  };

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
    revealCopyBtn.textContent = t(copiedFlash ? "agentTokens.revealCopied" : "agentTokens.revealCopy");
    if (revealMsgEl) {
      revealMsgEl.hidden = !copyFailed;
      revealMsgEl.textContent = copyFailed ? t("agentTokens.revealCopyFailed") : "";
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

  const formatStatusText = (item: PublicAgentToken, nowMs: number): string => {
    if (item.status === "revoked") return t("agentTokens.status.revoked");
    if (item.status === "expired") return t("agentTokens.status.expired");
    if (item.status === "grace" && item.graceUntil !== null) {
      const hoursLeft = Math.ceil((item.graceUntil - nowMs) / 3_600_000);
      return hoursLeft >= 1
        ? t("agentTokens.status.grace", { h: hoursLeft })
        : t("agentTokens.status.graceSoon");
    }
    return t("agentTokens.status.active");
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
      chip.disabled = readOnly || creating || deps.isDemo();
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
      btn.disabled = readOnly || creating || deps.isDemo();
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
      btn.disabled = readOnly || creating || deps.isDemo();
    }
  };

  const renderList = (): void => {
    if (!listEl) return;
    listEl.replaceChildren();
    if (tokens.length === 0) {
      if (loadFailed) return; // unknown, not empty
      const empty = document.createElement("p");
      empty.className = "at-empty";
      empty.textContent = t("agentTokens.empty");
      listEl.appendChild(empty);
      return;
    }

    const nowMs = nowRef();
    for (const item of tokens) {
      const card = document.createElement("article");
      card.className = "at-item";
      card.dataset.tokenId = item.id;
      card.dataset.status = item.status;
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
      statusBadge.dataset.status = item.status;
      statusBadge.textContent = formatStatusText(item, nowMs);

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
      expSpan.textContent = item.expiresAt
        ? t("agentTokens.expiresOn", { date: formatExpiryDate(item.expiresAt) })
        : t("agentTokens.expiresNever");
      metaRow.append(usedSpan, sepSpan, expSpan);
      card.appendChild(metaRow);

      const rowBusy = busyRowId === item.id || readOnly || deps.isDemo();
      const actions = document.createElement("div");
      actions.className = "at-item-actions";

      if (item.status !== "revoked") {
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
        delBtn.textContent = t("agentTokens.deleteBtn");
        actions.appendChild(delBtn);
      }
      card.appendChild(actions);

      if (rotatingId === item.id && item.status !== "revoked") {
        const drawer = document.createElement("div");
        drawer.className = "at-inline-drawer";
        drawer.dataset.testid = `agent-token-rotate-panel-${item.id}`;

        const graceSeg = document.createElement("div");
        graceSeg.className = "at-seg at-grace-seg";
        graceSeg.setAttribute("role", "radiogroup");
        graceSeg.setAttribute("aria-label", t("agentTokens.rotateGraceAria"));
        for (const h of UI_GRACE_CHOICES) {
          const opt = document.createElement("button");
          opt.type = "button";
          opt.className = "at-seg-btn";
          opt.setAttribute("role", "radio");
          const active = rotateGraceHours === h;
          opt.setAttribute("aria-checked", String(active));
          opt.tabIndex = active ? 0 : -1;
          opt.dataset.atGrace = String(h);
          opt.disabled = rowBusy;
          opt.textContent = t(`agentTokens.rotateGrace.${h}`);
          graceSeg.appendChild(opt);
        }

        const drawerActions = document.createElement("div");
        drawerActions.className = "at-confirm-actions";

        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "at-btn at-btn-primary";
        confirmBtn.dataset.atAction = "confirm-rotate";
        confirmBtn.dataset.tokenId = item.id;
        confirmBtn.dataset.testid = `agent-token-rotate-confirm-${item.id}`;
        confirmBtn.disabled = rowBusy;
        confirmBtn.textContent = t("agentTokens.rotateConfirm");

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "at-btn at-btn-ghost";
        cancelBtn.dataset.atAction = "cancel-inline";
        cancelBtn.dataset.testid = `agent-token-rotate-cancel-${item.id}`;
        cancelBtn.disabled = rowBusy;
        cancelBtn.textContent = t("agentTokens.rotateCancel");

        drawerActions.append(confirmBtn, cancelBtn);
        drawer.append(graceSeg, drawerActions);
        card.appendChild(drawer);
      }

      if (confirmingRevokeId === item.id && item.status !== "revoked") {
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
        yesBtn.textContent = t("agentTokens.revokeConfirm");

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
        err.textContent = rowError.text;
        card.appendChild(err);
      }

      listEl.appendChild(card);
    }
  };

  const currentStates = (): Record<AgentTokensPanelState, boolean> => {
    const demo = deps.isDemo();
    const nowMs = nowRef();
    const has = (status: PublicAgentToken["status"]) => tokens.some((item) => item.status === status);
    const graceEndsSoon = (item: PublicAgentToken) => item.graceUntil !== null && item.graceUntil <= nowMs;
    const inGrace = tokens.filter((item) => item.status === "grace");
    return {
      demo,
      corrupt: corrupt && !demo,
      readOnly: readOnly && !corrupt && !demo,
      loadFailed: loadFailed && !demo,
      revealed: revealedToken !== null,
      copied: copiedFlash,
      copyFailed,
      creating,
      agentError: formError?.at === "agent",
      scopeError: formError?.at === "scopes",
      createError: formError?.at === "create",
      listEmpty: tokens.length === 0 && !loadFailed,
      statusActive: has("active"),
      statusGrace: inGrace.some((item) => !graceEndsSoon(item)),
      statusGraceSoon: inGrace.some(graceEndsSoon),
      statusExpired: has("expired"),
      statusRevoked: has("revoked"),
      rotateOpen: rotatingId !== null,
      revokeOpen: confirmingRevokeId !== null,
      rowBusy: busyRowId !== null,
      rowError: rowError !== null,
      legacyOff: !policy.allowLegacyShared,
      legacyConfirm: confirmingLegacyOff,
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
    const demo = deps.isDemo();
    const activeCount = activeTokenCount();

    if (countBadge) {
      countBadge.textContent = activeCount > 0 ? t("agentTokens.countBadge", { n: activeCount }) : t("agentTokens.countNone");
    }

    if (alertEl) {
      const msg = demo
        ? t("agentTokens.demoAlert")
        : corrupt
          ? t("agentTokens.corruptAlert")
          : readOnly
            ? t("agentTokens.readOnlyAlert")
            : loadFailed
              ? t("agentTokens.loadFailed")
              : null;
      alertEl.hidden = !msg;
      alertEl.textContent = msg ?? "";
    }

    if (createCard) createCard.hidden = demo;
    if (policyBox) policyBox.hidden = demo;

    renderReveal();
    renderAgentSuggestions();
    renderScopeChips();
    renderExpirySeg();

    if (agentInput) agentInput.disabled = readOnly || creating || demo;
    if (labelInput) labelInput.disabled = readOnly || creating || demo;
    if (createBtn) {
      createBtn.disabled = readOnly || creating || demo;
      createBtn.textContent = creating ? t("agentTokens.creating") : t("agentTokens.createBtn");
    }
    if (formErrorEl) {
      if (formError?.at === "agent") agentInput?.after(formErrorEl);
      else if (formError?.at === "scopes") scopeChips?.after(formErrorEl);
      else createBtn?.before(formErrorEl);
      formErrorEl.hidden = !formError;
      formErrorEl.textContent = formError?.text ?? "";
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
      legacyToggle.setAttribute("aria-checked", String(policy.allowLegacyShared));
      legacyToggle.disabled = readOnly || policyBusy || demo || legacyForcedByEnv || legacyDisabledByEnv;
    }
    if (legacyStateEl) {
      legacyStateEl.textContent = policy.allowLegacyShared ? "ON" : "OFF";
    }
    if (legacyConfirmBox) {
      legacyConfirmBox.hidden = !confirmingLegacyOff;
    }
    if (legacyConfirmYes) legacyConfirmYes.disabled = policyBusy;
    if (legacyConfirmNo) legacyConfirmNo.disabled = policyBusy;

    if (policyNoteEl) {
      const note = legacyForcedByEnv
        ? t("agentTokens.legacyForcedEnv")
        : legacyDisabledByEnv
          ? t("agentTokens.legacyDisabledEnv")
          : null;
      policyNoteEl.hidden = !note;
      policyNoteEl.textContent = note ?? "";
    }
    if (statusEl) {
      statusEl.hidden = !policyError;
      statusEl.textContent = policyError ?? "";
    }
  };

  const syncFromServer = async (): Promise<void> => {
    if (deps.isDemo()) {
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
      loadFailed = false;
      render();
    } catch (e) {
      if (mine !== generation) return;
      if (e instanceof ApiError && e.code === "live_disabled") {
        tokens = [];
        loadFailed = false;
      } else {
        loadFailed = true;
      }
      render();
    }
  };

  const commitLegacyToggle = async (nextAllow: boolean): Promise<void> => {
    if (policyBusy || readOnly || deps.isDemo()) return;
    policyBusy = true;
    confirmingLegacyOff = false;
    policyError = null;
    moveFocusTo("#agentTokensLegacyToggle");
    render();
    try {
      const res = await putAgentTokensPolicy({ allowLegacyShared: nextAllow });
      policy = res.policy;
      deps.fx.lockTick();
    } catch {
      policyError = t("agentTokens.errFailed");
    } finally {
      policyBusy = false;
      render();
      if (policyError) ensureVisible(statusEl);
    }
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
    hideSecret();
    deps.fx.lockTick();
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
  const failField = (at: "agent" | "scopes", text: string): void => {
    formError = { at, text };
    render();
    const field = at === "agent" ? agentInput : scopeChips?.querySelector<HTMLElement>("[data-at-scope]");
    field?.focus({ preventScroll: true });
    ensureVisible(formErrorEl?.closest(".at-field"));
  };

  createBtn?.addEventListener("click", async () => {
    if (creating || readOnly || deps.isDemo()) return;
    const rawAgent = (agentInput?.value ?? "").trim();
    if (!rawAgent) {
      failField("agent", t("agentTokens.errAgentRequired"));
      return;
    }
    if (!isValidBotName(rawAgent)) {
      failField("agent", t("agentTokens.errAgentInvalid"));
      return;
    }
    const scopes = ALL_AGENT_TOKEN_SCOPES.filter((s) => selectedScopes.has(s));
    if (scopes.length === 0) {
      failField("scopes", t("agentTokens.errScopeRequired"));
      return;
    }
    creating = true;
    formError = null;
    render();
    try {
      const res = await createAgentToken({
        agent: rawAgent,
        label: (labelInput?.value ?? "").trim(),
        scopes,
        expiresInDays: selectedExpiryDays,
      });
      if (agentInput) agentInput.value = "";
      if (labelInput) labelInput.value = "";
      selectedScopes = new Set(DEFAULT_AGENT_TOKEN_SCOPES);
      selectedExpiryDays = null;
      confirmingLegacyOff = false;
      tokens = [res.record, ...tokens.filter((item) => item.id !== res.record.id)];
      showSecretOnce(res.token, res.record.agent);
      deps.fx.lockTick();
    } catch {
      formError = { at: "create", text: t("agentTokens.errFailed") };
    } finally {
      creating = false;
      render();
      if (formError) ensureVisible(formErrorEl);
    }
  });

  const cardOf = (id: string) => listEl?.querySelector(byTestId(`agent-token-item-${id}`));
  const rowErrorEl = () => (rowError ? listEl?.querySelector(byTestId(`agent-token-error-${rowError.id}`)) : null);
  const failRow = (id: string): void => {
    rowError = { id, text: t("agentTokens.errFailed") };
  };

  listEl?.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    const graceBtn = target.closest<HTMLButtonElement>("[data-at-grace]");
    if (graceBtn && !graceBtn.disabled) {
      const val = Number(graceBtn.dataset.atGrace) as AgentTokenGraceHours;
      if (UI_GRACE_CHOICES.includes(val)) {
        rotateGraceHours = val;
        deps.fx.lockTick();
        render();
      }
      return;
    }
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
      deps.fx.lockTick();
      render();
      if (rotatingId) ensureVisible(cardOf(id));
      return;
    }
    if (action === "open-revoke") {
      rotatingId = null;
      confirmingRevokeId = confirmingRevokeId === id ? null : id;
      deps.fx.lockTick();
      render();
      if (confirmingRevokeId) ensureVisible(cardOf(id));
      return;
    }
    if (action === "confirm-rotate" && id) {
      busyRowId = id;
      render();
      try {
        const res = await rotateAgentToken(id, rotateGraceHours);
        tokens = tokens.map((item) => (item.id === res.record.id ? res.record : item));
        rotatingId = null;
        showSecretOnce(res.token, res.record.agent);
        deps.fx.lockTick();
      } catch {
        failRow(id);
      } finally {
        busyRowId = null;
        render();
        ensureVisible(rowErrorEl());
      }
      return;
    }
    if (action === "confirm-revoke" && id) {
      busyRowId = id;
      render();
      try {
        const res = await revokeAgentToken(id);
        tokens = tokens.map((item) => (item.id === res.record.id ? res.record : item));
        confirmingRevokeId = null;
        moveFocusTo(byTestId(`agent-token-delete-${id}`));
        deps.fx.lockTick();
      } catch {
        failRow(id);
      } finally {
        busyRowId = null;
        render();
        ensureVisible(rowErrorEl());
      }
      return;
    }
    if (action === "delete" && id) {
      busyRowId = id;
      render();
      try {
        await deleteAgentToken(id);
        const next = tokens[tokens.findIndex((item) => item.id === id) + 1];
        tokens = tokens.filter((item) => item.id !== id);
        moveFocusTo(next ? `[data-token-id="${CSS.escape(next.id)}"] button` : "#agentTokensListHeading");
        deps.fx.lockTick();
      } catch {
        failRow(id);
      } finally {
        busyRowId = null;
        render();
        ensureVisible(rowErrorEl());
      }
    }
  });

  listEl?.addEventListener("keydown", (e) => {
    const graceSeg = (e.target as HTMLElement).closest<HTMLElement>(".at-grace-seg");
    if (!graceSeg) return;
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const opts = [...graceSeg.querySelectorAll<HTMLButtonElement>("[data-at-grace]")];
    if (!opts.length) return;
    const at = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-checked") === "true"));
    const next = opts[(at + step + opts.length) % opts.length]!;
    rotateGraceHours = Number(next.dataset.atGrace) as AgentTokenGraceHours;
    deps.fx.lockTick();
    moveFocusTo(`[data-at-grace="${rotateGraceHours}"]`);
    render();
  });

  legacyToggle?.addEventListener("click", () => {
    if (policyBusy || readOnly || deps.isDemo() || legacyForcedByEnv || legacyDisabledByEnv) return;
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
        if (panel.open && (!at || at.closest("summary"))) ensureVisible(alertEl);
      });
    } else {
      clearSecret();
      confirmingLegacyOff = false;
      rotatingId = null;
      confirmingRevokeId = null;
      formError = rowError = policyError = null;
      render();
    }
  });

  window.addEventListener("pagehide", clearSecret);
  document.addEventListener("swipedeck:locale", render);
  render();

  return {
    syncFromServer,
    render,
    clearSecret,
  };
}
