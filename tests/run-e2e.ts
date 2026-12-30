import "./isolate-data-dir";

// The first entry in each row names the suite. Explicit CLI options follow its defaults.
const suites = [
  ["question-gate"],
  ["option-compare"],
  ["on-timeout"],
  ["mobile"],
  ["dock-hit-area"],
  ["android-deck"],
  ["clarify-sheet"],
  ["vertical-swipe"],
  ["themes-v2"],
  ["v2-features"],
  ["phase2-web-ui"],
  ["sequence-comment"],
  ["seq-comment-media-orig", "--SWIPEDECK_SHOTS=0"],
  ["send-outcome"],
  ["answered-card-resurface"],
  ["multi-select"],
  ["designs"],
  ["appearance"],
  ["journey"],
  ["squircle-corners"],
  ["agent-icons"],
  ["codex-desk"],
  ["agent-activity"],
  ["agent-liveness"],
  ["agent-chat"],
  ["persistent-chat-inbox"],
  ["iphone-pwa"],
  ["chat-quote-reply"],
  ["chat-reactions"],
  ["notifications"],
  ["web-push"],
  ["arena-msg-overlay"],
  ["notify-toggle-help", "--SWIPEDECK_SHOTS=0"],
  ["notify-settings-u3", "--SWIPEDECK_SHOTS=0"],
  ["agent-tokens-u7"],
  ["agent-tokens-panel"],
  ["rail-recent-order"],
  ["rail-pinning"],
  ["orca-recent-reply"],
  ["history-media"],
  ["utility-row-swap"],
  ["session-switcher"],
  ["chat-swipe"],
  ["scrollbar-edge-fade", "--SWIPEDECK_SHOTS=0"],
  ["sheet-pull-bot-history", "--SWIPEDECK_SHOTS=0"],
  ["chat-md-preview-dotorca", "--SWIPEDECK_SHOTS=0"],
  ["attachment-extensions"],
  ["lite-mode"],
  ["media-viewer-download"],
  ["android-notify-settings"],
  ["android-update"],
  ["settings-version"],
  ["demo-share-tab-hide"],
  ["double-press"],
  ["mobile-touch"],
  ["media-outcome"],
  ["settings-fit"],
  ["surface-audit"],
  ["viewer-phone"],
  ["chat-attach-after-viewer"],
  ["unread-dot-cost"],
  ["chat-feed-reuse"],
  ["font-cache"],
  ["hidden-rest"],
  ["poll-reuse"],
  ["quick-replies-selector"],
  ["voice-role-fit"],
] as const;

async function run(...args: string[]) {
  const child = Bun.spawn([process.execPath, ...args], { stdout: "inherit", stderr: "inherit" });
  const code = await child.exited;
  if (code !== 0) process.exit(code);
}

await run("run", "build");
for (const [name, ...defaults] of suites) {
  await run(`tests/e2e/${name}.e2e.ts`, ...defaults, ...process.argv.slice(2));
}
