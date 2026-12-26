// The server holds the binding. Owner requests can select a choice, never supply an action.
import { envValue } from "./brand-env";
import type { ResolvedAnswer } from "../shared/answer";
import { allChoices, type ActionOutcome, type ActionReasonCode, type Card, type ChoiceOption, type DecisionPayload, type ResolutionHandling, type WhitelistedAction } from "../shared/types";
import { object, positive, validateAction } from "./action-input";
import { loadPreset, presetArgs } from "./action-presets";
import type { Runner, RunResult } from "./orca-adapter";

const bindings = new WeakMap<ChoiceOption, WhitelistedAction>();
export function bindAction(choice: ChoiceOption, action: WhitelistedAction): void {
  bindings.set(choice, action);
  choice.action = { id: action.id };
  if (action.id === "gh_pr_merge" || (action.id === "preset_runbook" && loadPreset(action.presetId)?.irreversible)) {
    choice.irreversible = true;
    // A caller cannot label a merge as reversible, even via structured fields.
    if (choice.plain) choice.plain.reversible = "no";
  }
  if (action.id === "record_only") {
    choice.wake = "none";
    if (action.onSelect) choice.onSelect = action.onSelect;
  }
}

export interface ActionResult {
  actionOutcome: ActionOutcome;
  handling: ResolutionHandling;
  wakeTriggered: boolean;
  onSelect?: "done";
}

function finish(actionOutcome: ActionOutcome, done = false): ActionResult {
  const wakeTriggered = actionOutcome.status !== "executed";
  return {
    actionOutcome, wakeTriggered,
    handling: wakeTriggered ? "action_required" : actionOutcome.actionId === "record_only" ? "record_only" : "action_executed",
    ...(done && !wakeTriggered ? { onSelect: "done" } : {}),
  };
}

function cardActions(card: Card) {
  return card.questions.flatMap(q => allChoices(q.choices, q.more)).flatMap(c => c.action ? [c.action.id] : []);
}
type Escalation = Extract<ActionReasonCode, `escalated_${string}`>;
export function escalate(card: Card, reasonCode: Escalation, actionId = cardActions(card)[0]): ActionResult | undefined {
  if (actionId) return finish({ actionId, status: "escalated", reasonCode, durationMs: 0 });
}

function hasAttachments(v: unknown): boolean {
  return object(v) && [v.attachments, v.attachmentIds].some(a => Array.isArray(a) ? a.length > 0 : a != null);
}

// An attachment needs review even for legacy wake:none choices and free answers
// with no bound action. Don't attribute an execution or veto to an unselected option.
const attachmentHandoff = { handling: "action_required", wakeTriggered: true } as const;
export type PlannedResult = ActionResult | (typeof attachmentHandoff & { actionOutcome?: never });

export function planComment(card: Card, payload: unknown, hasFiles: boolean): PlannedResult | undefined {
  if (hasFiles || hasAttachments(payload)) return escalate(card, "escalated_attachment") ?? attachmentHandoff;
  return escalate(card, "escalated_comment");
}

/** Pure decision gate. No preflight, config reads or subprocesses before every veto has passed. */
export function planAction(card: Card, answers: ResolvedAnswer[], p: DecisionPayload, hasFiles: boolean): PlannedResult | WhitelistedAction | undefined {
  const choices = answers.flatMap(a => a.multi ?? [a.choice]);
  const actionId = choices.find(c => c.action)?.action?.id;
  if (hasFiles || hasAttachments(p) || p.answers?.some(hasAttachments) || answers.some(hasAttachments)) {
    return actionId ? escalate(card, "escalated_attachment", actionId) : attachmentHandoff;
  }
  if (!actionId) return;
  const veto = (reason: Escalation) => escalate(card, reason, actionId);
  if (p.note?.trim()) return veto("escalated_note");
  if (answers.some(a => a.comment !== undefined) || Object.hasOwn(p, "comment")) return veto("escalated_comment");
  if (Object.hasOwn(p, "clarify")) return veto("escalated_clarify");
  if (answers.some(a => a.multi && a.multi.length !== 1)) return veto("escalated_multi");
  if (card.questions.length > 1 && (cardActions(card).some(id => id !== "record_only") ||
      choices.some(c => c.action?.id !== "record_only"))) return veto("escalated_multi");
  const action = choices[0] && bindings.get(choices[0]);
  if (action?.id === "record_only") {
    return finish({ actionId: action.id, status: "executed", durationMs: 0 }, choices.every(c => c.onSelect === "done"));
  }
  return action;
}

// Bounded capture: do not buffer an arbitrarily large CLI response (or log any of it).
// A partial JSON document is never usable as preflight evidence.
export async function runBounded(argv: string[], timeoutMs: number, maxBytes = 1024 * 1024): Promise<RunResult> {
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env });
  const stdout = proc.stdout.getReader();
  const stderr = proc.stderr.getReader();
  let timedOut = false;
  let overflow = false;
  function stop() {
    try { proc.kill("SIGKILL"); } catch { /* already exited */ }
    void stdout.cancel().catch(() => {});
    void stderr.cancel().catch(() => {});
  }
  async function capture(reader: typeof stdout) {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        overflow = true;
        stop();
        break;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
  try {
    const [out, err, code] = await Promise.all([capture(stdout), capture(stderr), proc.exited]);
    return { code: overflow || timedOut ? -1 : code, stdout: overflow ? "" : out, stderr: overflow ? "" : err, timedOut, ...(overflow ? { overflow } : {}) };
  } catch (error) {
    stop();
    throw error;
  } finally { clearTimeout(timer); }
}

export interface ActionRunners {
  orca: Runner;
  gh?: Runner;
  preset?: (argv: string[], timeoutMs: number) => Promise<RunResult>;
}
type Item = Record<string, unknown>;
type Check = ActionReasonCode | undefined;
function inactive(v: unknown, states: string[]): boolean {
  if (!object(v) || v.active === true || v.live === true || v.isDraft === true || v.draft === true) return false;
  const state = v.status ?? v.state;
  return typeof state === "string" && states.includes(state.toLowerCase());
}
function blockers(item: Item, waiting: boolean): Check {
  const closed = ["closed", "merged"];
  const stopped = ["completed", "done", "cancelled", "canceled", "failed", "stopped", "exited", "succeeded", "abandoned"];
  const empty = (v: unknown) => v === 0 || v === false || (Array.isArray(v) && !v.length);
  const busy = (keys: string[]) => keys.some(k => Object.hasOwn(item, k) && !empty(item[k]));
  const linked = (key: string, states: string[]) => Object.hasOwn(item, key) &&
    (!Array.isArray(item[key]) || item[key].some(v => !inactive(v, states)));
  if (busy(["liveWorkers", "activeWorkers", "liveWorkerCount", "workerCount", "hasLiveWorkers"]) || linked("workers", stopped)) return "live_worker";
  if (!waiting) {
    if (busy(["openPrs", "openPRs", "draftPrs", "openPrCount", "openPullRequests", "hasOpenPrs"]) || linked("prs", closed) || linked("pullRequests", closed)) return "open_pr";
    if (busy(["activeWaits", "activeWaitCount", "hasActiveWaits"]) || linked("waits", stopped)) return "active_wait";
  }
  if (!Array.isArray(item.links)) return "preflight_failed";
  for (const link of item.links) {
    if (!object(link)) return "preflight_failed";
    const kind = String(link.kind ?? link.type ?? "").toLowerCase();
    const targets = [link.ref, link.url].filter((x): x is string => typeof x === "string");
    if (/worker|dispatch/.test(kind) || targets.some(value => value.startsWith("dispatch:"))) {
      if (!inactive(link, stopped)) return "live_worker";
    } else if (/wait|automation/.test(kind) || targets.some(value => value.startsWith("automation:"))) {
      if (!waiting && !inactive(link, stopped)) return "active_wait";
    } else if (/(?:^|[-_])pr$|pull|githubpr/.test(kind) || targets.some(value => /\/pull\/\d+/.test(value))) {
      if (!waiting && (!inactive(link, closed) || link.isDraft === true)) return "open_pr";
    } else if (!["url", "link", "issue", "github-issue", "workflow", "workflow-run", "reference", "item"].includes(kind)) return "preflight_failed";
  }
}

async function readJson(runner: Runner, args: string[]): Promise<Item> {
  const r = await runner(args);
  if (r.timedOut) throw new Timeout();
  if (r.code !== 0) throw new Error();
  const raw: unknown = JSON.parse(r.stdout);
  if (!object(raw) || raw.ok === false) throw new Error();
  return raw;
}
class Timeout extends Error {}

async function checkItem(runner: Runner, itemId: number, version: number, waiting: boolean): Promise<Check> {
  const raw = await readJson(runner, ["bot", "item", "show", String(itemId), "--json"]);
  const result = object(raw.result) ? raw.result : raw;
  const item = object(result.item) ? result.item : result;
  if (item.number !== undefined && item.number !== itemId) return "invalid_target";
  if (item.version !== version) return "version_mismatch";
  if (item.status !== "needs-you") return "item_not_pending";
  // The CLI may expose work on the envelope as well as on the item.
  const primary = blockers({ ...result, ...item }, waiting);
  if (primary || result === item) return primary;
  return blockers({ ...item, ...result }, waiting);
}

const fields = "state,isDraft,mergeable,mergeStateStatus,headRefOid,statusCheckRollup,reviewDecision";
function green(c: unknown): boolean {
  if (!object(c)) return false;
  return (c.__typename === undefined || c.__typename === "CheckRun") &&
    c.status === "COMPLETED" && typeof c.conclusion === "string" && ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion);
}
async function checkPr(gh: Runner, repo: string, number: number, sha: string): Promise<Check> {
  const allowed = envValue("ACTION_ALLOWED_REPOS");
  if (allowed !== undefined && !allowed.split(",").some(v => v.trim().toLowerCase() === repo.toLowerCase())) return "repo_not_allowed";
  const pr = await readJson(gh, ["pr", "view", String(number), "-R", repo, "--json", fields]);
  if (pr.state !== "OPEN") return "pr_not_open";
  if (pr.isDraft !== false) return "pr_draft";
  if (typeof pr.headRefOid !== "string" || pr.headRefOid.toLowerCase() !== sha) return "head_mismatch";
  if (pr.mergeable !== "MERGEABLE") return "not_mergeable";
  if (pr.mergeStateStatus !== "CLEAN") return "merge_not_clean";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "changes_requested";
  if (!Array.isArray(pr.statusCheckRollup) || !pr.statusCheckRollup.every(green)) return "checks_not_green";
}

/** At most one mutation, and no child output survives this boundary. */
export async function executeAction(input: WhitelistedAction, runners: ActionRunners,
  target: { itemId?: number; expectedVersion?: number; held: boolean }): Promise<ActionResult> {
  // Revalidate at the process boundary. Missing bindings fail below without launching a CLI.
  const action = validateAction(input, false);
  const start = performance.now();
  const gh = runners.gh ?? (args => runBounded(["gh", ...args], 20_000));
  let executing = false;
  function result(reasonCode?: ActionReasonCode): ActionResult {
    const durationMs = Math.round(performance.now() - start);
    return finish({ actionId: action.id, durationMs, ...(reasonCode
      ? { status: executing ? "fallback_error" : "fallback_preflight", reasonCode, fallbackWake: true } as const
      : { status: "executed" } as const) });
  }
  try {
    let run: () => Promise<RunResult>;
    switch (action.id) {
      case "record_only": return finish({ actionId: action.id, status: "executed", durationMs: 0 }, action.onSelect === "done");
      case "item_done":
      case "item_cancel":
      case "item_wait": {
        const id = action.itemId ?? target.itemId;
        const v = action.expectedVersion ?? target.expectedVersion;
        if (!positive(id) || !positive(v) || (target.itemId !== undefined && id !== target.itemId)) return result("invalid_target");
        const failure = await checkItem(runners.orca, id, v, action.id === "item_wait");
        if (failure) return result(failure);
        const args = action.id === "item_done" ? ["done", String(id), ...(action.note ? ["--note", action.note] : [])]
          : action.id === "item_cancel" ? ["cancel", String(id), "--reason", action.reason]
          : ["set", String(id), "--expected-version", String(v), "--status", "waiting", "--note", action.note];
        run = () => runners.orca(["bot", "item", ...args]);
        break;
      }
      case "gh_pr_merge": {
        if (!target.held) return result("hold_required");
        const failure = await checkPr(gh, action.repo, action.prNumber, action.expectedHeadSha);
        if (failure) return result(failure);
        run = () => gh(["pr", "merge", String(action.prNumber), "-R", action.repo, "--" + (action.method ?? "squash"),
          "--match-head-commit", action.expectedHeadSha, ...(action.deleteBranch === true ? ["--delete-branch"] : [])]);
        break;
      }
      case "preset_runbook": {
        const preset = loadPreset(action.presetId);
        if (!preset) return result("preset_invalid");
        if (preset.irreversible && !target.held) return result("hold_required");
        const args = presetArgs(preset, action.params);
        if (!args) return result("params_invalid");
        const pre = preset.preflight;
        // Never silently discard a caller's version or commit constraint.
        if ((action.expectedVersion && pre?.type !== "itemVersion") ||
            (action.expectedHeadSha && pre?.type !== "ghPrClean")) return result("invalid_target");
        if (pre?.type === "itemVersion") {
          if (!action.expectedVersion) return result("invalid_target");
          const failure = await checkItem(runners.orca, pre.itemId, action.expectedVersion, false);
          if (failure) return result(failure);
        } else if (pre?.type === "ghPrClean") {
          if (!action.expectedHeadSha) return result("invalid_target");
          const failure = await checkPr(gh, pre.repo, pre.prNumber, action.expectedHeadSha);
          if (failure) return result(failure);
        }
        run = () => (runners.preset ?? runBounded)([preset.command, ...args], preset.timeoutMs);
        break;
      }
    }
    executing = true;
    const r = await run();
    return result(r.timedOut ? "timeout" : r.code !== 0 ? "execution_failed" : undefined);
  } catch (e) {
    return result(e instanceof Timeout ? "timeout" : executing ? "execution_failed" : "preflight_failed");
  }
}
