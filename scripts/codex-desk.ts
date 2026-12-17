/**
 * Dedicated, foreground-only development server. Not imported by the normal
 * server, stdio MCP, the public demo, the service installer or the web bundle.
 */
import { Database } from "bun:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../src/server/bot-avatars";
import { CodexConnection } from "../src/server/codex/app-server";
import { CodexDesk, bind, loadBinding, type Binding, type Resume } from "../src/server/codex/desk";
import { writeFileAtomic } from "../src/server/inbox";
import { startServer } from "../src/server/index";
import { buildAllowedHosts, buildMediaPolicy, checkStatePath } from "../src/server/security";

export type Mode = "new" | "resume" | "preview" | "preview-failure";

function fixture(): Binding {
  return bind({ id: randomUUID(), firstTurn: randomUUID() }, {
    title: "明日のデモ",
    question: "最初の30秒で、何を見せますか？",
    context: "AIエージェントを使いこなす人に、どの操作から試してもらうかを選びます。実際の Codex には送信しません。",
    options: [
      { label: "質問をまとめる", detail: "3つのエージェントからの確認を、続けて返す。" },
      { label: "画像を見比べる", detail: "文章だけの二案に画像を頼み、左右に動かして選ぶ。" },
      { label: "回答の行き先を追う", detail: "専用の会話が再開するところまで見せる。" },
    ],
  }, true);
}

function previewDriver(fail: boolean): Resume {
  return async (target, a, hooks) => {
    await Bun.sleep(1800);
    if (fail) throw new Error("Offline preview");
    hooks.beforeStart();
    hooks.onStarted(target.id, randomUUID());
    await Bun.sleep(1500);
    if (a.status === "clarify") return "この相談で決めるのは、冒頭に見せる操作だけです。発表全体の順番は後から変更できます。";
    if (a.status === "comment") return "コメントを受け取りました。選択肢はまだ確定していません。";
    const selected = a.answers?.map(item => item.label).join("・");
    return "「" + selected + "」から始めます。まずこの操作を見せてから、使い方の説明に入ります。";
  };
}

function isPrivate(path: string, directory: boolean) {
  const s = lstatSync(path);
  return (directory ? s.isDirectory() : s.isFile() && s.nlink === 1) &&
    (typeof process.getuid !== "function" || s.uid === process.getuid()) &&
    (process.platform === "win32" || (s.mode & 0o077) === 0);
}

/** No user-supplied thread id. Resume only an existing private state directory. */
export async function startDesk(opts: { mode: Mode; port?: number; dir?: string; brief?: string }) {
  const preview = opts.mode === "preview" || opts.mode === "preview-failure";
  if (!["new", "resume", "preview", "preview-failure"].includes(opts.mode) || (!preview && !opts.dir) || (preview && opts.dir))
    throw new Error("Specify an explicit mode and directory.");
  if (opts.port !== undefined && (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535)) throw new Error("Invalid local port.");
  const folder = preview ? mkdtempSync(join(tmpdir(), "swipedeck-preview-")) : checkStatePath(resolve(opts.dir!), "desk");
  if (opts.mode === "new") {
    if (!opts.brief?.trim() || opts.brief.length > 8000) throw new Error("Expected a short brief");
    mkdirSync(folder, { mode: 0o700 });
  }
  if (!isPrivate(folder, true)) throw new Error("A private desk directory is required");
  const root = checkStatePath(realpathSync(folder), "desk");
  const workspace = join(root, "workspace");
  const state = join(root, "session.json");
  const inboxStorePath = join(root, "inbox.json");
  const lockPath = join(root, "writer.sqlite");
  for (const f of [state, inboxStorePath, lockPath, join(root, "words.md")]) {
    if (existsSync(f) && !isPrivate(f, false)) throw new Error("Untrusted desk file");
  }
  // Check provenance before creating any files in a caller-selected directory.
  if (opts.mode === "resume" && (!existsSync(state) || !existsSync(workspace) || !existsSync(lockPath))) {
    throw new Error("Missing desk state");
  }
  // Use the OS-backed SQLite writer lock, which is also released on abnormal exit.
  if (!existsSync(lockPath)) writeFileSync(lockPath, "", { flag: "wx", mode: 0o600 });
  const lock = new Database(lockPath);
  let stopServer: (() => void) | undefined;
  try {
    lock.exec("BEGIN IMMEDIATE");
    if (opts.mode !== "resume") mkdirSync(workspace, { mode: 0o700 });
    if (!isPrivate(workspace, true)) throw new Error("Invalid working directory");
    const connection = new CodexConnection(workspace);
    const save = (b: Binding) => writeFileAtomic(state, JSON.stringify(b));
    let binding: Binding;
    if (opts.mode === "resume") {
      binding = loadBinding(JSON.parse(readFileSync(state, "utf8")));
      if (binding.preview) throw new Error("Preview cannot be resumed");
    } else {
      binding = preview ? fixture() : await connection.newQuestion(opts.brief ?? "");
      save(binding);
    }
    let desk: CodexDesk | undefined;
    const { server, app } = startServer({
      port: opts.port ?? 0, host: "127.0.0.1", allowedHosts: buildAllowedHosts(""), publicUrl: null,
      // The dedicated desk (including its two previews) never shares the main inbox's devices.
      liveEnabled: true, demoMode: false, demoShareEnabled: false, providers: "inbox", webPush: null,
      inboxToken: randomBytes(32).toString("base64url"), inboxStorePath, historyStorePath: null,
      lexiconPath: join(root, "words.md"), mediaPolicy: buildMediaPolicy({ home: homedir(), roots: [workspace] }),
      botAvatars: new BotAvatars({ botsDir: join(root, "no-bots"), assetsDir: join(root, "no-assets") }),
      codexReceipt: item => desk?.forHistory(item),
    });
    stopServer = () => { server.stop(true); app.inbox?.dispose(); };
    if (!app.inbox || !app.selfTest.ok) throw new Error("Isolated server unavailable");
    desk = new CodexDesk({
      inbox: app.inbox, binding, save,
      publish: () => app.events.publish({ type: "queue_changed", source: "inbox", reason: "codex_receipt" }),
      resume: preview ? previewDriver(opts.mode === "preview-failure") : connection.resume,
    });
    desk.connect();
    let closed = false;
    return {
      url: "http://127.0.0.1:" + server.port + "/?theme=night",
      async close() {
        if (closed) return;
        closed = true;
        desk.close();
        await desk.settled();
        stopServer!();
        lock.close();
      },
    };
  } catch (error) {
    stopServer?.();
    lock.close();
    throw error;
  }
}

const usage = [
  "SwipeDeck · Codex   開発版",
  "  bun run codex:desk --preview                送信しない動作見本",
  "  bun run codex:desk --preview-failure        接続失敗の動作見本",
  "  bun run codex:desk --new DIR < brief.txt    新規の専用会話で相談",
  "  bun run codex:desk --resume DIR             同じ専用会話で確認を再開",
  "  --port NUMBER                              127.0.0.1 のポートを指定",
  "通常の会話は対象外です。実行中だけ受信します。入力に認証情報を含めないでください。",
].join("\n");

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (!args.length || args.includes("--help")) console.log(usage);
  else {
    const flag = args.shift()!;
    const mode = flag.slice(2) as Mode;
    const dir = mode === "new" || mode === "resume" ? args.shift() : undefined;
    const port = args[0] === "--port" ? Number(args.splice(0, 2)[1]) : 0;
    if (args.length || !["--preview", "--preview-failure", "--new", "--resume"].includes(flag) ||
        ((mode === "new" || mode === "resume") && (!dir || dir.startsWith("--")))) {
      console.error(usage);
      process.exitCode = 2;
    } else {
      try {
        if (mode === "new" && process.stdin.isTTY) throw new Error("A brief is required on stdin");
        const brief = mode === "new" ? await Bun.stdin.text() : undefined;
        if (mode === "new" && (!brief?.trim() || brief.length > 8000)) throw new Error("Invalid brief");
        if (mode === "new") {
          if (!Bun.which("codex")) throw new Error("Missing Codex CLI");
          console.log("専用の Codex 会話で質問を作っています…");
        }
        const desk = await startDesk({ mode, dir, port, brief });
        console.log(mode.startsWith("preview") ? "動作見本 · Codex への送信なし" : "専用の Codex 会話 · 読み取り専用");
        console.log(desk.url);
        const close = async () => { await desk.close(); process.exit(0); };
        process.once("SIGINT", close);
        process.once("SIGTERM", close);
      } catch (error) {
        // Raw RPC failures may contain model input or private paths.
        const message = error instanceof Error ? error.message : "";
        const code = (error as NodeJS.ErrnoException)?.code;
        const hint = code === "EEXIST" ? "そのフォルダは使用中です。以前の相談は --resume で開けます。新しい相談には別の名前を指定してください。" :
          code === "EADDRINUSE" ? "ポートが使用中です。別の番号を指定するか --port を省略してください。" :
          code === "ENOENT" || message === "Missing desk state" ? "指定先が見つかりません。--new では親フォルダ、--resume では専用フォルダを確認してください。" :
          code === "SQLITE_BUSY" || /database is locked/i.test(message) ? "この相談はすでに開かれています。開いている接続をご利用ください。" :
          message === "Missing Codex CLI" ? "Codex CLI がありません。動作見本は --preview で開けます。" :
          message.includes("brief") ? "相談文を標準入力から1〜8,000文字で渡してください。使い方は --help で確認できます。" :
          "起動できませんでした。専用フォルダの権限、Codex へのログインと入力を確認してください。";
        console.error(hint);
        process.exitCode = 1;
      }
    }
  }
}
