// Use an isolated origin and only the synthetic deck, even on a computer
// with a configured live provider, agent icons, private media or inbox.
import { startServer } from "../src/server/index";
import { BotAvatars } from "../src/server/bot-avatars";

export function startPreview(port = 4178) {
  const preview = startServer({
    host: "127.0.0.1", port, allowedHosts: ["127.0.0.1", "localhost"], publicUrl: null,
    demoMode: true, liveEnabled: false, demoShareEnabled: false,
    inboxStorePath: null, historyStorePath: null, lexiconPath: null,
    mediaPolicy: { roots: [], denied: [] },
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    runner: async () => { throw new Error("No agent is connected to the preview"); },
    log: () => {},
  });
  const { app, server } = preview;
  if (!app.demoMode || app.providers.orca || app.inbox || app.demoShare || !app.selfTest.ok) {
    server.stop(true);
    throw new Error("Cannot start an isolated preview. Run bun run build and try again.");
  }
  return preview;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === "--port" && /^\d+$/.test(args[1]!) && Number(args[1]) <= 65535)) {
    console.error("Usage: bun run demo [--port 0-65535]");
    process.exit(2);
  }
  const { server } = startPreview(args.length ? Number(args[1]) : undefined);
  console.log("SwipeDeck · DEMO");
  console.log("http://127.0.0.1:" + server.port + "/?theme=onair");
  console.log("サンプルのみ。エージェントへの送信はありません。終了は Ctrl+C");
}
