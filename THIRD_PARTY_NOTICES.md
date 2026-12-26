# Third-Party Notices and Asset Licensing

SWIPEDECK source code is licensed under the [MIT License](LICENSE).
The following bundled assets and third-party components carry separate terms or
intellectual property notices that are **not** sublicensed under the MIT License.

---

## 1. Self-Hosted Font Files (`public/brand/*.woff2`) — SIL OFL 1.1 Only

All 31 `.woff2` font files in `public/brand/` are distributed **exclusively**
under the **SIL Open Font License, Version 1.1 (SIL OFL 1.1)** and **not** under
the MIT License.

- Complete per-file attribution table (all 31 `.woff2` files), upstream
  copyright notices, Reserved Font Name declarations, and the full canonical
  SIL OFL 1.1 license text are maintained in
  [`public/brand/LICENSES.txt`](public/brand/LICENSES.txt).
- Per SIL OFL 1.1 Section 3, every modified/subsetted font whose upstream
  copyright declares a Reserved Font Name (including `pixel.woff2` → `SD Pixel`,
  `neo-sans-jp.woff2` → `SD Neo Sans`, `neo-sans-jp-strong.woff2` →
  `SD Neo Sans Bold`, `porcelain.woff2` → `SD porcelain`, and `genryu.woff2` →
  `SD Mincho`) uses a distinct font name in its binary `name` table, filename,
  CSS `@font-face`, and UI labels while preserving upstream copyright notices in
  `nameID=0` and `public/brand/LICENSES.txt`.
- Per SIL OFL 1.1 Section 1, Font Software may not be sold by itself. Per
  Section 5, Font Software and modified derivatives must remain solely under
  SIL OFL 1.1.

---

## 2. Third-Party Trademarks & Brand Logos (`src/server/agent-icons.ts`)

`src/server/agent-icons.ts` bundles 26 static, sanitized SVG brand mark sets
(52 Light/Dark SVGs) covering 27 supported AI agents and developer tools solely
to identify connected local or remote agents inside the SWIPEDECK UI:

- **Google LLC**: Google Antigravity, Google Gemini CLI
- **Anthropic, PBC**: Claude Code, Claude Desktop
- **OpenAI, Inc.**: OpenAI Codex, OpenAI, ChatGPT, OpenAI Dots
- **xAI / SpaceX / Anysphere (Cursor)**: Cursor / Grok Build, Grok Bot, Grok
- **Meta Platforms, Inc.**: Meta Muse
- **Hark Pro (`hark.com`)**: Hark, Hark Pro
- **Cognition AI, Inc.**: Devin
- **OpenClaw**: OpenClaw
- **Nous Research, Inc.**: Hermes
- **Orca**: Orca
- **Ping Labs**: T3 Code
- **Melty Labs / Conductor**: Conductor
- **Anomaly**: OpenCode
- **GitHub, Inc.**: GitHub Copilot
- **Zed Industries, Inc.**: Zed
- **Sourcegraph, Inc.**: Amp
- **Factory AI, Inc.**: Factory / Droid
- **Amazon Web Services, Inc.**: Kiro
- **Block, Inc.**: Goose
- **Exafunction / Windsurf**: Windsurf
- **Cline Bot Inc.**: Cline

These product names, trademarks, and SVG logos remain the exclusive property of
their respective owners. They are included solely for nominative identification
and do **not** imply endorsement or affiliation. The repository's MIT License
does **not** grant any trademark or logo usage rights in these third-party marks.
Downstream redistributors or commercial forks must independently verify
compliance with each brand owner's trademark guidelines or replace the marks.

---

## 3. Audio Assets (`public/sfx/`, `public/foley/`, `public/voice/`)

| Directory | Files | Provenance & Terms |
| --- | --- | --- |
| `public/sfx/` | 8 mono MP3 UI cues (`tick`, `slam`, `reject`, `thud`, `undo`, `clear`, `hold-loop`, `sheet`) | **100% original procedural synthesis** created for SWIPEDECK (Python + FFmpeg LAME 44.1 kHz mono MP3, zero third-party samples). Copyright (c) 2026 ximanuki — dual-licensed **MIT / CC0-1.0**. |
| `public/foley/` | 80 stereo 48 kHz 16-bit WAV cues across 10 banks (`pearl`, `touch`, `relay`, `keys`, `snap`, `velvet`, `chord`, `nocturne`, `phase`, `pixel`) | Original SWIPEDECK audio designs by ximanuki (`pixel` is pure procedural synthesis; `nocturne` combines Surge XT synth + procedural felt/reflection synthesis; the remaining 8 banks layer procedural resonance/friction synthesis with sound-effect stems generated via fal.ai / ElevenLabs Sound Effects v2 under paid commercial generation terms). Redistributed as bundled SWIPEDECK UI assets; no runtime API calls or external keys are used. |
| `public/voice/` | 48 mono 48 kHz 16-bit WAV files (`se-*.wav` × 19 show SFX, `mc-*.wav` × 29 voice lines) | `se-*.wav` (19 files) are 100% original procedurally synthesized show sound effects by ximanuki (MIT / CC0-1.0). `mc-*.wav` (29 files) are original Japanese/English voice cues generated via ElevenLabs under paid commercial terms and post-processed for SWIPEDECK's On Air theme; redistributed as bundled SWIPEDECK UI assets, not licensed as standalone voice datasets or voice-cloning training inputs. |

---

## 4. Bundled Open-Source Libraries & Original Artwork

- **Lucide** (`lucide` 1.91.0): ISC License (with Feather-derived icons under MIT License). Full text in [`public/brand/LICENSES.txt`](public/brand/LICENSES.txt).
- **Motion / motion-dom / motion-utils** (`motion` 15.0.2): MIT License. Full text in [`public/brand/LICENSES.txt`](public/brand/LICENSES.txt).
- **jp-editorial-engine**: MIT License, Copyright (c) 2026 ximanuki. Full text in [`public/brand/LICENSES.txt`](public/brand/LICENSES.txt).
- **Original SWIPEDECK / SwipeDuck artwork** (`public/brand/*.webp`, `public/brand/feature-card-*.png`, `assets/hero-banner-*.png`, `assets/theme-gallery.png`, `assets/theme-gallery-ja.png`, `assets/architecture-anatomy-*.png`, `assets/brand/*`): Copyright (c) 2026 ximanuki.
