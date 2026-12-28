**English** | [日本語](README.ja.md)

<a href="https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/hero-banner-dark.png"><img src="assets/hero-banner-light.png" width="100%" alt="SwipeDuck — review images and video, swipe to answer, or hold to confirm a release."></picture></a>

# SwipeDuck

**[Try the demo](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1) · [Run locally](#local-demo) · [Connect your agents](#connect-your-agents) · [Developer reference](docs/REFERENCE.md)**

SwipeDuck brings approval prompts and questions from **Claude Code, Codex, Cursor, and other AI agents** into one inbox. It works directly with your agents. If you use Orca, a local workspace for managing multiple agents, SwipeDuck automatically includes its pending decisions too.

On your phone, follow the arrows on a card and swipe up, down, left, or right. **One swipe answers even a four-way question.** On desktop, browse the queue alongside the original request and answer with the keyboard.

![SwipeDuck tour showing a media preview, a swipe, multiple Clarify reasons, Undo, Chat, and a theme change](public/brand/feature-tour-en.webp)

## Features

- **Claude Code approvals** — Forward Bash, Write, and Edit prompts to your phone with `swipeduck hook claude`. Risky actions such as `rm -rf`, `git push --force`, and writes to `.env` trigger a red button that you must hold for 0.65 seconds. SwipeDuck masks secrets such as tokens and keys with `<REDACTED>`. Run `bun src/cli.ts hook snippet claude` to print the configuration JSON.
- **MCP and HTTP Inbox** — Connect Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Zed, and other agents over stdio MCP (`swipeduck mcp`), Streamable HTTP (`POST /mcp`), or HTTP Inbox (`/api/inbox/asks`). The [integration guide](docs/INTEGRATIONS.md) covers 27 tools. Codex users can [retrieve replies](docs/CODEX.md) or resume a dedicated conversation with `bun run codex:desk`.
- **Chat and attachments** — Open **Chat** in the bottom dock to talk directly to an agent. A flashing icon signals unread replies. Both sides can attach images, PDFs, and text files. An in-memory cache lets you reopen conversations instantly, and outgoing messages appear while they’re being sent.
- **Media review** — Open images, video, audio, and PDFs from a card. Enter native fullscreen, rotate video by 90°, tap to toggle the top and bottom toolbars, or drag a before-and-after slider across two images.
- **15 designs and 65 palettes** — Customize colors, background photos, type, logos, motion, and sounds for each theme.
- **Android source** — The WebView wrapper in `android/` includes native voice input. You can build it from source. There’s no official prebuilt signed APK yet.

### Decide or ask for more detail

Swipe toward an answer to queue it. If you need more information, open **Clarify** and pick any combination of nine reasons. For example, ask for a shorter comparison and a fact check in one request. Review the instructions, add an optional note, and send them together. **Show me** lets you choose a visual format. **What do you think?** asks the agent to share its view in Chat and send a new card with its recommendation, trade-offs and choices.

![A design review card next to the nine Clarify tiles with two reasons selected](public/brand/feature-card-workflow-en.png)

## Try the demo

The [guided public demo](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1) opens in **On Air**. The banner above shows **Standard** and **Terminal**. The ten sample cards are mostly in Japanese. You can switch the interface between English and Japanese at any time in Settings.

The first question asks which mobile headline to use on desktop.

> I made two versions of the mobile headline. Which one should we use on desktop too?

1. **Ask for images.** Choose **Clarify** → **Show me** → **Request images and continue**.
2. **Compare the previews.** Tap **Send now** to receive both images. Open one, tap **Compare**, and drag the divider left or right.
3. **Reply.** Return to the card and swipe right for A or left for B. Use **Comment** to request changes.

| Try a scenario | What to do |
| --- | --- |
| [Two of three overnight fixes passed their tests](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&names=agents&tour=0&take=batch) | Swipe right to open draft pull requests for the two passing fixes, or left to investigate the dependency update first. |
| [You need artwork for a venue and social media](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&names=agents&tour=0&take=multi) | Select both landscape and portrait formats. Add a note asking for larger text in the portrait version only. |
| [The retry settings use an unfamiliar term](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&names=agents&tour=0&take=diff) | Choose **Clarify**, select “Decorrelated Jitter,” and ask for an explanation. Revisit the answer in **Lexicon**. |
| [You want to double-check a deletion](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&names=agents&take=hold&tour=1) | Lift your finger before the hold finishes to cancel. For ordinary answers, you can undo during the eight-second countdown. |

All questions and replies are samples. The demo never sends answers or notes to live agents. Reloading clears the answer history and glossary. The [local demo](#local-demo) uses a separate set of eight sample cards for development and testing.

### Reply or ask a follow-up

![An attachment in the viewer, a chat with DesignBot, and the Undo countdown after a swipe](public/brand/feature-card-media-en.png)

Use **Undo** during the eight-second countdown to take back an ordinary answer. **Send now** skips the countdown. Once sent, an answer cannot be recalled.

- **Comment** answers the current question. For example, “Leave the dependency update for later and just fix the type errors.” You can attach images, PDFs, and text files.
- **Chat** leaves the question pending. Tap **Chat** in the dock or an agent’s avatar or name to ask, “Can I see the diff first?” The icon flashes when a reply arrives. You can start conversations with Orca bots and HTTP Inbox agents that have registered a receiving channel. See [how messaging, attachments, and caching work for each connection](docs/AGENT-MESSAGES.md).
- **Original** shows the full request and any code diff. Open attachments directly from the card to inspect them in fullscreen, rotate video, or compare images.

## Themes

![Standard, Mist, Daily, Halo, and Terminal showing media review, test results, multiple selections, a code diff, and hold to confirm](assets/theme-gallery.png)

<details>
<summary>Preview the Japanese UI (日本語 UI を見る)</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-banner-dark-ja.png">
  <img src="assets/hero-banner-light-ja.png" width="100%" alt="SwipeDuck in Japanese — media review, swipe decisions, and hold to confirm.">
</picture>

![The same five themes with Japanese controls](assets/theme-gallery-ja.png)

</details>

Tap the symbol in the upper left or open **Settings → Themes**. Choose from 14 themes with 65 palettes in total, including their default colors. The 15th design, Standard, has six color schemes plus a four-color Custom editor. Each Standard scheme supports light and dark modes.

Use **Settings → Edit** to save colors, background photos, fonts, logos, motion, and sounds per theme. Background photos stay in the browser where you chose them.

### Controls

| Action | Phone | Desktop |
| --- | --- | --- |
| Find a card | Tap the list icon in the upper right. | Press `/` to search, ↑ or ↓ to move, and `Enter` to open. |
| Read the next or previous card | Use the page controls beside the confirm button. | Press `J` or `K`. |
| Read the original request | Tap **Original**. | Press `I` or click the document icon in the upper right. At 1,200 px or wider, the original opens alongside the card. Terminal opens it automatically. |
| Toggle multiple selections | Tap **Select several**. | Press `M` to toggle, then use number keys to select items. |
| Undo | Tap **Undo** in the countdown bar. | Press `U` to undo the last answer. |
| Review the controls | Open the guide in Settings. | Press `?`. |

[All palettes and controls](docs/THEMES.md) · [Sound design](docs/SOUND.md) · [Data and permissions](SECURITY.md)

## Local demo

The [ten-card guided demo](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1) needs no installation. To run the eight-card developer sample on your computer, install [Bun](https://bun.sh/) (`>= 1.2`) and Git. For PDF page previews and the full unit test suite (`bun test`), also install Poppler with `brew install poppler` on macOS or `sudo apt-get install -y poppler-utils` on Debian or Ubuntu.

```sh
git clone https://github.com/ximanuki/swipedeck.git SwipeDuck
cd SwipeDuck
bun install --frozen-lockfile
bun run demo
```

On the same computer, open the URL printed in the terminal (default `http://127.0.0.1:4178/?theme=onair`). If the port is busy, restart with `bun run demo --port 0`. The local demo runs in isolation from your agents and local avatar settings.

1. **Practice swiping.** Open the guide in Settings and move the center card left and right.
2. **Choose from the original.** Close the guide, tap **Original**, and select an option. The card updates to match. You can change your choice until you confirm.
3. **Undo an answer.** Confirm to start the eight-second countdown. Tap **Undo** to return to the card. If several answers are queued, tap the countdown bar to choose which one to undo.

Press `Ctrl+C` in the terminal to stop the demo.

## Connect your agents

### Upgrading an existing installation

| Interface | Current name | Compatibility |
|---|---|---|
| CLI | `swipeduck` | `swipedeck` runs the same executable. This alias does not publish another npm package. |
| Settings | `SWIPEDUCK_*` | `SWIPEDECK_*` still works. Explicit arguments win, then the process, then `config.env`. Within each layer the new spelling wins. Conflicting credentials stop startup. |
| Data | `~/.swipeduck/` | If only `~/.swipedeck/` exists, keep using it for every path below. No files move automatically. |
| MCP | `swipeduck://lexicon` | `swipedeck://lexicon` remains readable. Keep just one MCP registration. |
| macOS | `com.ximanuki.swipeduck` | `service status`, `restart` and `uninstall` detect the old label. Existing plists stay unchanged. |

Run `bun src/cli.ts doctor` to see the active directory. If both folders exist, stop all writers and back up both before selecting one with an absolute `SWIPEDUCK_DATA_DIR`. Set this and `SWIPEDUCK_CONFIG_ENV` in the process environment. To roll back, stop the new service and point the old executable at the same directory with `SWIPEDECK_DATA_DIR` and the corresponding legacy file settings. Restore the previous MCP registration and service label without starting a second copy. To retain the old Orca sender and subjects during the transition, set `SWIPEDUCK_ORCA_FROM=swipedeck`.

### First start

Stop the local demo and start your own inbox from the same directory.

```sh
bun run build
bun src/cli.ts start
```

Open `http://127.0.0.1:4177/` on that computer. On a fresh installation, the first `start` creates `~/.swipeduck/` and an `inbox-token` file with permissions `0600`. Run `doctor` in a second terminal from the same directory to check the connection and see client configuration examples. Running it before the first start is fine. Expect warnings about the missing data directory, token, and server.

```sh
# Check the server and print MCP settings for Claude Code, Codex, and Cursor
bun src/cli.ts doctor

# Print approval-hook JSON for ~/.claude/settings.json without embedding the raw token
bun src/cli.ts hook snippet claude

# To register SwipeDuck as a local stdio MCP server for Claude Code
# The server reads ~/.swipeduck/inbox-token automatically
claude mcp add swipeduck -e SWIPEDUCK_AGENT_NAME="Claude Code" -- bun "$(pwd)/src/cli.ts" mcp
```

HTTP Inbox and MCP (stdio and Streamable HTTP at `/mcp`) are enabled by default. If the Orca CLI is installed, its pending decisions appear automatically. Orca is optional.

- **First card** — Before a question arrives, choose **Try a practice card** to go from receiving a request to reviewing your answer history. The practice result stays in your inbox.
- **Agent setup** — Find your tool in the [27-tool integration guide](docs/INTEGRATIONS.md) and learn [how to write a question](docs/ASKING.md).
- **Codex replies** — Saving an answer alone won’t resume an ordinary Codex conversation. The [Codex guide](docs/CODEX.md) explains how to wait for a reply and check for one when resuming work. It includes an example for your project’s `AGENTS.md`.
- **iPhone and iPad** — Connect through Safari and [add SwipeDuck to your Home Screen](docs/IPHONE.md). You can opt into [Web Push](docs/REFERENCE.md#iphone-home-screen-notifications) to receive notifications while the app is closed. Notifications are experimental and have not yet been verified on a physical iPhone.
- **Phone access** — Run the server on your computer, [set up a private HTTPS address limited to your devices](docs/REFERENCE.md#orca-integration-and-https-for-mobile-pwa) with a tool such as Tailscale Serve, then open **Settings → Connect phone via QR**. You can also [build the Android app from source](docs/REFERENCE.md#standalone-android-app-android).

> [!IMPORTANT]
> In your own inbox, releasing a swipe or pressing an arrow key can submit an answer. Irreversible choices require a 0.65-second hold. You have eight seconds to undo an ordinary answer. Tapping **Send now** or closing the tab attempts to send queued answers immediately. Once sent, an answer can’t be undone.

## Glossary sync and clarification records

You can optionally sync with an external glossary or record requests sent through **Clarify**. Integrations such as LLM-Wiki require separate setup.

<details>
<summary>Configure the sync program, environment variables, and Inbox API</summary>

All of these features are off by default. Set the variables you need in the server environment or in `config.env` in the data directory, then restart the server. The demo never syncs the glossary or saves clarification records.

| Variable | Behavior |
| --- | --- |
| `SWIPEDUCK_LEXICON_SYNC_BIN` | Absolute path to a trusted executable, such as `/usr/local/bin/llm-wiki`. An empty or unset value disables sync. |
| `SWIPEDUCK_LEXICON_SYNC_ARGS` | JSON array of string arguments. Defaults to `[]`. For example, `["lexicon","sync","--local","{{LEXICON_PATH}}","--json"]`. The glossary path replaces `{{LEXICON_PATH}}` only when it occupies an entire argument. |
| `SWIPEDUCK_LEXICON_SYNC_DEBOUNCE_MS` | Delay after the last change. Defaults to 1,500 ms. Range is 0–60,000 ms. |
| `SWIPEDUCK_LEXICON_SYNC_TIMEOUT_MS` | Execution timeout. Defaults to 30,000 ms. Range is 1,000–120,000 ms. |
| `SWIPEDUCK_CLARIFY_CAPTURE_ENABLED` | Set to `1` or `true` to save successfully sent clarification requests in `clarify-events.jsonl` in the data directory. |
| `SWIPEDUCK_CLARIFY_CAPTURE_PATH` | Use a dedicated file for records. Setting this path alone enables capture. |
| `SWIPEDUCK_INCIDENTS_PATH` | Absolute path of a JSON Lines file. Setting it adds a single small "Report incident" button (with our own line icon) to the comment sheet that logs the card without waking the bot. There are no severity badges in the UI; the API and the JSON Lines file still accept an optional `severity` for compatibility and for the owner's own review. |
| `SWIPEDUCK_WIKI_WAKARAN_HINT` | Set to `1` or `true` to include instructions for recording a resolution in Orca handoffs and MCP `get_answer` responses. A term-only request needs a note to trigger the hint. |
| `SWIPEDUCK_WIKI_CLI_NAME` | Command name shown in the instructions. Use letters, numbers, `.`, `_`, or `-`. Defaults to `llm-wiki`. |

Saving a glossary change schedules a sync without delaying the response. SwipeDuck runs the program directly without a shell. It passes the server environment, excluding variables whose names start with `SWIPEDUCK_INBOX_TOKEN`, `SWIPEDUCK_SESSION_SECRET`, or `SWIPEDUCK_AUTH_TOKEN`, and sets `SWIPEDUCK_LEXICON_PATH` and `SWIPEDUCK_SYNC_REASON`. Both prefixes are filtered and both spellings of the path and reason are passed to the same child process. Changes made during a run are grouped into one follow-up run. Exit code 2 or a nonempty `conflicts` array in the JSON output indicates a conflict. After a conflict or error, sync waits for the next change.

Records include excerpts from questions, notes, and terms. SwipeDuck masks common credentials and stores up to 500 records or 512 KiB, whichever comes first, in an owner-only file (`0600`). At the limit, it removes the oldest processed records first. Masking can miss sensitive information, so review the contents before sharing. Copying a resolution to the wiki is manual. Only quote the original text if it contains no secrets and documents context, a failure, a decision, or a measurement.

### Inbox API

Every endpoint below requires the inbox header `Authorization: Bearer <token>`.

- `GET /api/inbox/lexicon/sync-status` reports whether sync is enabled, running, or queued to run again, along with the last result and counts of errors and conflicts.
- `GET /api/inbox/lexicon` reads the glossary. Use `POST /api/inbox/lexicon` (MCP `add_lexicon_word`) to add one new term and definition at the owner’s request. Existing terms stay unchanged. Use `PATCH /api/inbox/lexicon` to fill in pending definitions.
- `GET /api/inbox/clarify-events?status=open&reason=context&limit=50` returns `enabled`, `events` ordered newest first, and the filtered `total`. All filters are optional. The `reason` filter matches any entry in a record’s `reasons` array. It accepts `term`, `visual`, `dense`, `access`, `consequence`, `verify`, `discuss`, `remix`, `reframe`, and the legacy value `context`. The limit defaults to 50 and accepts 1–200. An individual agent token only returns records addressed to that agent.
- `PATCH /api/inbox/clarify-events/:id` accepts JSON such as `{"status":"promoted","promotedRecordPath":"records/example.md"}` to record where you copied a resolution. Use `open`, `promoted`, or `dismissed` for `status`. The optional relative path accepts only ASCII letters, digits, `.`, `_`, `-`, and `/`. It disallows `..`, empty segments, and standalone `.` segments. An individual token receives `404` for another agent’s record.

</details>

## Developer resources

### Queue updates and caching

With Orca connected, each ten-second poll reads pending and active items in one call per bot. The page can reuse that result for five seconds when a poll triggers a queue update. A manual refresh requests a fresh list, and sending an answer invalidates earlier reads.

SwipeDuck uses gzip for eligible text files and list responses when the client requests it. Unchanged build files can return `304`. Attachments and live events bypass compression. See the [request and caching details](docs/REFERENCE.md#security-summary).

[CLI and API reference](docs/REFERENCE.md) · [Integrations](docs/INTEGRATIONS.md) · [Codex follow-up (Japanese)](docs/CODEX.md) · [Security](SECURITY.md) · [Release checks](docs/RELEASE.md)

## License

Code and documentation are licensed under the [MIT License](LICENSE). © 2026 ximanuki

Bundled third-party assets have [separate terms](THIRD_PARTY_NOTICES.md) and are **excluded** from the MIT grant.

- Self-hosted fonts (`public/brand/*.woff2`) are licensed exclusively under [SIL OFL 1.1](public/brand/LICENSES.txt).
- Third-party product names and brand marks (`src/server/agent-icons.ts`) are used [solely to identify the products](docs/REFERENCE.md#third-party-trademarks).
- See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the sources and licenses of the audio banks in `public/sfx/`, `public/foley/`, and `public/voice/`.
