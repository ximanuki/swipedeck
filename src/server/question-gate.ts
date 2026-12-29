import { orcaSubjectBrand } from "./brand-env";
// Question gate runtime: decides, once per question, whether it goes to the owner now, goes back to the
// asking agent first, or goes to the owner with a "something may be missing" notice. The rules
// themselves live in src/shared/question-gate.ts; this file owns the state around them.
//
// Invariants:
//   - A question is bounced at most once per flow (one Orca item, or one inbox agent + session).
//     The next question of that flow that still trips a rule is shown, with a notice.
//   - A question that was hidden comes back by itself: if the bounce could not be sent, or nothing
//     was asked again within GATE_REASK_TIMEOUT_MS, it is shown with a notice.
//   - A question that existed before the gate was switched on is never touched.
//   - Switching the gate off shows everything.

import { envValue } from "./brand-env";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GATE_RULES, evaluateQuestionGate, type GateAttachment, type GateFinding, type GateInput, type GateRule } from "../shared/question-gate";
import type { Card } from "../shared/types";
import { optionFieldUse, parseLayers, type RawAskOption, type RawAskQuestion } from "./ask";
import { DispatchError, machineLine, reaskDirective, SUBJECT_MAX } from "./card-core";
import { writeFileAtomic } from "./inbox";
import { checkStatePath, resolveDataDir } from "./security";

/**
 * How long a bounced Orca question stays hidden while waiting for the bot to ask again. A bot turn
 * that rewrites a question (and takes a screenshot) is minutes, so half an hour leaves room for it
 * and still returns the question to the owner the same sitting if the bot never comes back.
 */
export const GATE_REASK_TIMEOUT_MS = 30 * 60_000;
/** How long an inbox bounce counts as "this flow was already sent back once". */
export const GATE_FLOW_TTL_MS = 24 * 3600_000;
/** Decisions about questions that have not been seen for this long are dropped from the state file. */
export const GATE_RECORD_TTL_MS = 30 * 24 * 3600_000;

export type GateSource = "orca" | "inbox";
export type GateOutcome = "bounced" | "shown_with_notice";

/** One line of question-gate-events.jsonl. Question text is deliberately not recorded. */
export interface GateLogEntry {
  at: number;
  source: GateSource;
  agent: string;
  rules: GateRule[];
  /** 1 = first question of the flow (bounced), 2 = asked again and still tripping. */
  attempt: 1 | 2;
  outcome: GateOutcome;
  /** Why a question was shown with a notice. */
  why?: "still_incomplete" | "send_failed" | "no_reask";
  item?: number;
  ask?: string;
}

export interface GateStats {
  bounced: number;
  shownWithNotice: number;
  byRule: Record<GateRule, number>;
}

interface AskRecord {
  /** When this question was first judged. */
  at: number;
  /** Last time the question was seen in the queue (for pruning). */
  seen: number;
  decision: "pass" | "bounced" | "notice";
  rules: GateRule[];
  flow: string;
  sent?: "sending" | "ok" | "failed";
}

interface FlowRecord {
  at: number;
  /** The Orca ask event that was bounced (absent for inbox flows: nothing was stored). */
  ask?: string;
}

interface GateState {
  v: 1;
  enabled: boolean;
  /** Orca questions asked before this moment are never gated. */
  since: number;
  asks: Record<string, AskRecord>;
  flows: Record<string, FlowRecord>;
  stats: GateStats;
}

export type OrcaVerdict =
  | { action: "show"; notice?: GateRule[] }
  | { action: "hide" }
  | { action: "bounce"; findings: GateFinding[] };

export type InboxVerdict =
  | { action: "show"; notice?: GateRule[] }
  | { action: "reject"; findings: GateFinding[] };

export interface QuestionGateOptions {
  /** State file. null = memory only. Default: SWIPEDECK_QUESTION_GATE_STORE, then <data dir>/question-gate.json. */
  path?: string | null;
  /** Value of the switch when no state file exists yet (default: on, unless SWIPEDECK_QUESTION_GATE=off). */
  defaultEnabled?: boolean;
  now?: () => number;
  log?: (msg: string) => void;
}

function emptyStats(): GateStats {
  return { bounced: 0, shownWithNotice: 0, byRule: { visual_without_media: 0, options_without_outcomes: 0, unreachable_url: 0, markdown_attachment: 0 } };
}

function rulesOf(value: unknown): GateRule[] {
  return Array.isArray(value) ? GATE_RULES.filter((r) => value.includes(r)) : [];
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function resolveQuestionGatePath(opt: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (opt === null) return null;
  const p = opt ?? (envValue("QUESTION_GATE_STORE", env)?.trim() || join(resolveDataDir(env), "question-gate.json"));
  return checkStatePath(p, "question gate store");
}

export function questionGateDefaultEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(?:0|off|false)$/i.test(envValue("QUESTION_GATE", env)?.trim() ?? "");
}

export class QuestionGate {
  readonly path: string | null;
  /** Block log next to the state file (JSON Lines, append only). */
  readonly logPath: string | null;
  private state: GateState;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private readonly listeners = new Set<() => void>();

  constructor(opts: QuestionGateOptions = {}) {
    this.path = resolveQuestionGatePath(opts.path);
    this.logPath = this.path ? checkStatePath(join(dirname(this.path), "question-gate-events.jsonl"), "question gate log") : null;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
    const fresh: GateState = {
      v: 1,
      enabled: opts.defaultEnabled ?? questionGateDefaultEnabled(),
      since: this.now(),
      asks: {},
      flows: {},
      stats: emptyStats(),
    };
    this.state = this.load(fresh);
  }

  private load(fresh: GateState): GateState {
    if (!this.path) return fresh;
    if (!existsSync(this.path)) {
      // `since` must survive a restart, so the first start writes it down.
      this.state = fresh;
      this.save();
      return fresh;
    }
    try {
      if (lstatSync(this.path).isSymbolicLink()) throw new Error("store is a symlink");
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as Partial<GateState>;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("store root must be an object");
      const out: GateState = {
        ...fresh,
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : fresh.enabled,
        since: count(raw.since) || fresh.since,
      };
      for (const [id, a] of Object.entries(raw.asks ?? {})) {
        if (!a || typeof a !== "object" || !["pass", "bounced", "notice"].includes(a.decision)) continue;
        out.asks[id] = {
          at: count(a.at),
          seen: count(a.seen),
          decision: a.decision,
          rules: rulesOf(a.rules),
          flow: String(a.flow ?? ""),
          // A send that was in flight when the process stopped may or may not have left: wait it out.
          ...(a.sent === "failed" ? { sent: "failed" as const } : a.sent ? { sent: "ok" as const } : {}),
        };
      }
      for (const [key, f] of Object.entries(raw.flows ?? {})) {
        if (!f || typeof f !== "object") continue;
        out.flows[key] = { at: count(f.at), ...(typeof f.ask === "string" ? { ask: f.ask } : {}) };
      }
      out.stats.bounced = count(raw.stats?.bounced);
      out.stats.shownWithNotice = count(raw.stats?.shownWithNotice);
      for (const r of GATE_RULES) out.stats.byRule[r] = count(raw.stats?.byRule?.[r]);
      return out;
    } catch (e) {
      this.log(`[question-gate] state unreadable (${(e as Error).message.slice(0, 120)}); starting fresh`);
      return fresh;
    }
  }

  /** A failed write never blocks a question: the decision stays in memory and the queue keeps working. */
  private save(): boolean {
    if (!this.path) return true;
    try {
      writeFileAtomic(this.path, JSON.stringify(this.state, null, 1) + "\n");
      return true;
    } catch (e) {
      this.log(`[question-gate] state write failed: ${(e as Error).message.slice(0, 120)}`);
      return false;
    }
  }

  private record(entry: GateLogEntry): void {
    if (entry.outcome === "bounced") {
      this.state.stats.bounced++;
      for (const r of entry.rules) this.state.stats.byRule[r]++;
    } else {
      this.state.stats.shownWithNotice++;
    }
    this.log(`[question-gate] ${entry.outcome} ${entry.source} attempt=${entry.attempt} rules=${entry.rules.join(",")}${entry.item ? ` item=#${entry.item}` : ""}`);
    if (!this.logPath) return;
    try {
      mkdirSync(dirname(this.logPath), { recursive: true, mode: 0o700 });
      appendFileSync(this.logPath, JSON.stringify(entry) + "\n", { mode: 0o600 });
    } catch (e) {
      this.log(`[question-gate] log write failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  get enabled(): boolean {
    return this.state.enabled;
  }

  setEnabled(on: boolean): void {
    if (on === this.state.enabled) return;
    this.state.enabled = on;
    // Questions already on the owner's screen stay there when the gate comes back on, including
    // ones that were held before it was switched off.
    if (on) {
      this.state.since = this.now();
      for (const a of Object.values(this.state.asks)) if (a.decision === "bounced") a.decision = "notice";
    }
    this.save();
    for (const cb of [...this.listeners]) cb();
  }

  onSettingsChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  stats(): GateStats {
    return { ...this.state.stats, byRule: { ...this.state.stats.byRule } };
  }

  private prune(now: number): void {
    for (const [id, a] of Object.entries(this.state.asks)) if (now - a.seen > GATE_RECORD_TTL_MS) delete this.state.asks[id];
    for (const [key, f] of Object.entries(this.state.flows)) if (now - f.at > GATE_FLOW_TTL_MS) delete this.state.flows[key];
  }

  /**
   * Verdict for the pending question of one Orca item. Synchronous on purpose: the first caller to
   * see a new question records it before returning `bounce`, so overlapping queue reads cannot send
   * the same bounce twice.
   */
  checkOrca(q: { bot: string; item: number; ask: string; askedAt: number | undefined; input: () => GateInput }): OrcaVerdict {
    if (!this.state.enabled) return { action: "show" };
    const now = this.now();
    const flow = `orca:${q.bot}:${q.item}`;
    const known = this.state.asks[q.ask];
    if (known) {
      // Refreshed in memory on every read, written out with the next real change.
      known.seen = now;
      if (known.decision === "pass") return { action: "show" };
      if (known.decision === "notice") return { action: "show", notice: [...known.rules] };
      const why = known.sent === "failed" ? "send_failed" : now - known.at >= GATE_REASK_TIMEOUT_MS ? "no_reask" : null;
      if (!why) return { action: "hide" };
      known.decision = "notice";
      this.record({ at: now, source: "orca", agent: q.bot, rules: [...known.rules], attempt: 1, outcome: "shown_with_notice", why, item: q.item, ask: q.ask });
      this.save();
      return { action: "show", notice: [...known.rules] };
    }
    // Asked before the gate was on, or no timestamp to tell: not ours to hold back.
    if (typeof q.askedAt !== "number" || !(q.askedAt >= this.state.since)) return { action: "show" };
    this.prune(now);
    const findings = evaluateQuestionGate(q.input());
    const rules = findings.map((f) => f.rule);
    if (!findings.length) {
      this.state.asks[q.ask] = { at: now, seen: now, decision: "pass", rules: [], flow };
      delete this.state.flows[flow];
      this.save();
      return { action: "show" };
    }
    if (this.state.flows[flow]) {
      this.state.asks[q.ask] = { at: now, seen: now, decision: "notice", rules, flow };
      this.record({ at: now, source: "orca", agent: q.bot, rules, attempt: 2, outcome: "shown_with_notice", why: "still_incomplete", item: q.item, ask: q.ask });
      this.save();
      return { action: "show", notice: rules };
    }
    this.state.asks[q.ask] = { at: now, seen: now, decision: "bounced", rules, flow, sent: "sending" };
    this.state.flows[flow] = { at: now, ask: q.ask };
    if (!this.save()) {
      // A bounce that cannot be remembered could be sent again after a restart: show the question instead.
      this.state.asks[q.ask] = { at: now, seen: now, decision: "notice", rules, flow };
      return { action: "show", notice: rules };
    }
    this.record({ at: now, source: "orca", agent: q.bot, rules, attempt: 1, outcome: "bounced", item: q.item, ask: q.ask });
    this.save();
    return { action: "bounce", findings };
  }

  /** True once this question has been judged. */
  knows(ask: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.state.asks, ask);
  }

  /** True while this question is being kept off the owner's screen. */
  holds(ask: string): boolean {
    if (!this.state.enabled || !this.knows(ask)) return false;
    const a = this.state.asks[ask]!;
    return a.decision === "bounced" && a.sent !== "failed" && this.now() - a.at < GATE_REASK_TIMEOUT_MS;
  }

  /** Result of sending the bounce for `ask`. A failed send makes the next read show the question. */
  markSend(ask: string, ok: boolean): void {
    const rec = this.state.asks[ask];
    if (!rec || rec.decision !== "bounced") return;
    rec.sent = ok ? "ok" : "failed";
    this.save();
  }

  /**
   * How many hidden questions are due to reappear. Folded into the queue fingerprint, so open
   * screens refresh when a timeout or a failed send releases a question.
   */
  releasedCount(): number {
    if (!this.state.enabled) return 0;
    const now = this.now();
    let n = 0;
    for (const a of Object.values(this.state.asks)) {
      if (a.decision === "bounced" && (a.sent === "failed" || now - a.at >= GATE_REASK_TIMEOUT_MS)) n++;
    }
    return n;
  }

  /** Verdict for a question arriving through the HTTP inbox / MCP, before anything is stored. */
  checkInbox(q: { agent: string; session?: string; input: GateInput }): InboxVerdict {
    if (!this.state.enabled) return { action: "show" };
    const now = this.now();
    this.prune(now);
    const flow = `inbox:${JSON.stringify([q.agent, q.session ?? ""])}`;
    const findings = evaluateQuestionGate(q.input);
    if (!findings.length) {
      if (this.state.flows[flow]) {
        delete this.state.flows[flow];
        this.save();
      }
      return { action: "show" };
    }
    const rules = findings.map((f) => f.rule);
    // The flow stays until a complete question closes it (or it expires), as on the Orca side.
    if (this.state.flows[flow]) {
      this.record({ at: now, source: "inbox", agent: q.agent, rules, attempt: 2, outcome: "shown_with_notice", why: "still_incomplete" });
      this.save();
      return { action: "show", notice: rules };
    }
    this.state.flows[flow] = { at: now };
    this.record({ at: now, source: "inbox", agent: q.agent, rules, attempt: 1, outcome: "bounced" });
    this.save();
    return { action: "reject", findings };
  }
}

// ---------------------------------------------------------------------------
// Gate input from the two question shapes
// ---------------------------------------------------------------------------

function optionExplanation(o: RawAskOption): string {
  return [o.detail, o.change, o.effect, o.pros, o.cons, o.effort, o.agentDoes, o.youDo, o.why].filter((s): s is string => typeof s === "string" && s.trim() !== "").join("\n");
}

function gateQuestions(questions: readonly RawAskQuestion[]): GateInput["questions"] {
  return questions.map((q) => ({
    prompt: String(q.prompt ?? ""),
    options: (q.options ?? []).flatMap((o) => (typeof o?.label === "string" && o.label.trim() ? [{ label: o.label, explanation: optionExplanation(o), ...optionFieldUse(o) }] : [])),
  }));
}

/** True when the text has both a `変更前:` and a `変更後:` line (the inbox writes its before / after fields that way). */
function hasBeforeAfter(context: string): boolean {
  const layers = parseLayers(context, "");
  return !!layers.before && !!layers.after;
}

/** Gate input for a normalized inbox ask. */
export function inboxGateInput(ask: {
  title: string;
  context: string;
  questions: readonly RawAskQuestion[];
  media: readonly GateAttachment[];
  links: ReadonlyArray<{ url?: string; title: string }>;
  code?: ReadonlyArray<{ label?: string; content: string }>;
  doneMeans?: string;
  erabo?: unknown;
}): GateInput {
  return {
    title: ask.title,
    context: [ask.context, ask.doneMeans ?? "", ...(ask.code ?? []).map((c) => `${c.label ?? ""}\n${c.content}`), ask.erabo ? JSON.stringify(ask.erabo) : ""].join("\n"),
    prose: [ask.context, ask.doneMeans ?? ""].join("\n"),
    questions: gateQuestions(ask.questions),
    hasMedia: ask.media.length > 0,
    attachments: ask.media,
    links: ask.links.flatMap((l) => (l.url ? [l.url] : [])),
    beforeAfter: hasBeforeAfter(ask.context),
  };
}

/** Gate input for an Orca card. `turnHasAttachment` and `attachments` also count files that could not be served. */
export function orcaGateInput(card: Card, questions: readonly RawAskQuestion[], texts: readonly string[], turnHasAttachment: boolean, attachments: readonly GateAttachment[] = []): GateInput {
  return {
    title: card.title,
    context: [...texts, card.layers.original ?? ""].join("\n"),
    questions: gateQuestions(questions),
    hasMedia: card.media.length > 0 || turnHasAttachment,
    attachments,
    links: card.links.flatMap((l) => (l.url ? [l.url] : [])),
    beforeAfter: hasBeforeAfter([...texts, card.layers.original ?? ""].join("\n")),
  };
}

// ---------------------------------------------------------------------------
// Messages back to the asking agent
// ---------------------------------------------------------------------------

/** Tools on the owner's machine that can turn a comparison into something to look at. */
const COMPARE_TOOLS = "比べる図や動画は、図解カード run-cognitive-ease-infographic、erabo、hyperframes で作れます。";
const COMPARE_TOOLS_EN = "Tools that can make a comparison picture or video: run-cognitive-ease-infographic, erabo, hyperframes.";

const RULE_TEXT: Record<GateRule, { short: string; rule: string; fix: string; fixEn: string }> = {
  visual_without_media: {
    short: "画像か動画を付けて",
    rule: "A. 見た目を決める問いなのに、見るもの（画像・動画・プレビュー）も、前後の比較も付いていない",
    fix: `画像（スクリーンショット）や動画を付けて出し直して。変わる前と後の 2 枚があるといちばん早く決まります。画像にできないときは、context に「変更前: 一覧の 1 行目に日付だけ出る」「変更後: 一覧の 1 行目に日付と担当者が出る」の 2 行（MCP / HTTP は before / after の欄）でも通ります。${COMPARE_TOOLS}`,
    fixEn: `Attach a screenshot, image or video of what is being judged (ideally before and after), or describe both in before / after, then ask again. ${COMPARE_TOOLS_EN}`,
  },
  options_without_outcomes: {
    short: "選択肢の結果を書いて",
    rule: "B. 選択肢に、選ぶと何が変わるかが書かれていない",
    fix: `選択肢ごとに、選ぶと何が変わるかを主語から書いて出し直して（誰の・何が・どう変わるか）。detail に書く例: 「変わること: 読者のトップ画面の記事が 5 件から 10 件になる ／ よい点: 探さずに見つかる ／ 悪い点: 開くのが 1 秒遅くなる ／ 手間: 30 分」。MCP / HTTP は各選択肢の change / pros / cons / effort の欄です。書いた欄は、カードで比較表になります。${COMPARE_TOOLS}`,
    fixEn: `For every option, fill in change (whose what becomes what if this is chosen), and pros / cons / effort where they differ, e.g. change: "Readers see 10 articles on the home screen instead of 5". They are shown to the owner as a comparison table. ${COMPARE_TOOLS_EN}`,
  },
  unreachable_url: {
    short: "スマホで開ける URL を添えて",
    rule: "C. コード記法の外に、スマホから開けないローカル URL・ポート省略表記があり、開ける https:// の URL が無い",
    fix: "スマホ実機から開けないローカル URL（127.0.0.1 / localhost）またはポート省略表記（例: :7443）が含まれ、到達可能な https:// URL がありません。スマホから直接開ける完全な https:// URL（Tailscale HTTPS 等）と新版の見分け方・再読み込み手順を添えるか、設定例ならバッククォート（`...`）で囲んで出し直してください。",
    fixEn: "The card has a local URL (127.0.0.1 / localhost) or a bare port (e.g. :7443) that a phone cannot open, and no reachable https:// URL. Add a full https:// URL the phone can open (e.g. Tailscale HTTPS), how to tell the new version apart and how to reload, then ask again. If it is only a configuration example, wrap it in backticks (`...`).",
  },
  markdown_attachment: {
    short: ".md を画像か本文にして",
    rule: "D. スマホで開けない .md ファイルが添付されている",
    fix: "スマホの SwipeDuck では .md ファイルを直接開けません。図解はモバイル表示できる PNG 画像に変換するか、要点をカード本文へ記載して出し直してください。",
    fixEn: "SwipeDuck on a phone cannot open .md files. Convert diagrams to a PNG image, or write the key points in the card body, then ask again.",
  },
};

function promptClip(s: string): string {
  const flat = s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length > 80 ? `${chars.slice(0, 79).join("")}…` : flat;
}

function findingLines(findings: readonly GateFinding[], questions: GateInput["questions"], english: boolean): string[] {
  const lines: string[] = [];
  for (const f of findings) {
    const t = RULE_TEXT[f.rule];
    lines.push(`- ${t.rule}`);
    for (const i of f.questions) lines.push(`  対象: ${i + 1} 問目「${promptClip(questions[i]?.prompt ?? "")}」`);
    lines.push(`  直し方: ${t.fix}`);
    if (english) lines.push(`  How to fix: ${t.fixEn}`);
  }
  return lines;
}

/** The hand-off an Orca bot receives when its question was held back. */
export function formatGateBounceMessage(card: Card, findings: readonly GateFinding[], questions: GateInput["questions"]): { subject: string; body: string } {
  const short = findings.map((f) => RULE_TEXT[f.rule].short).join("・");
  const subject = `${orcaSubjectBrand()} 差し戻し #${card.itemNumber}: ${short}`;
  const rules = findings.map((f) => f.rule);
  const lines = [
    `SwipeDuck の自動チェックが、#${card.itemNumber}「${promptClip(card.layers.decide || card.title)}」の問いを差し戻しました。`,
    "送り主はオーナーではなく SwipeDuck です。オーナーにはまだこの問いを見せていません。これは回答でも承認でもありません。",
    "",
    "引っかかった決まり:",
    ...findingLines(findings, questions, false),
    "",
    "直した問いを新しいイベントで出し直すと、オーナーに届きます。差し戻しはこの Item で 1 回だけです。出し直した問いがまだ引っかかる場合や、出し直せない場合は、「抜けがあるかもしれません」を付けてオーナーに表示します。",
    "",
    "（SwipeDuck から · 差し戻し）",
    "",
    reaskDirective(card.itemNumber),
    "",
    machineLine({ v: 1, item: card.itemNumber, ask: card.eventId ?? null, kind: "gate", rules }),
  ];
  return { subject: [...subject].length > SUBJECT_MAX ? [...subject].slice(0, SUBJECT_MAX).join("") : subject, body: lines.join("\n") + "\n" };
}

/** What `POST /api/inbox/asks` answers (HTTP 422) instead of creating a card. */
export class QuestionGateError extends DispatchError {
  readonly gate: { rules: GateRule[]; findings: Array<{ rule: GateRule; questions: number[]; fix: string }>; retry: string };

  constructor(findings: readonly GateFinding[], questions: GateInput["questions"]) {
    super(
      "question_gate",
      [
        "SwipeDuck 差し戻し: this question was not shown to the owner yet (automatic check by SwipeDuck, not a reply from the owner).",
        "引っかかった決まり:",
        ...findingLines(findings, questions, true),
        "Fix it and send the question again. It is sent back once: if the next one still trips, it is shown to the owner with a notice.",
      ].join("\n"),
      422,
    );
    this.gate = {
      rules: findings.map((f) => f.rule),
      findings: findings.map((f) => ({ rule: f.rule, questions: [...f.questions], fix: `${RULE_TEXT[f.rule].fix} / ${RULE_TEXT[f.rule].fixEn}` })),
      retry: "ask_again",
    };
  }
}
