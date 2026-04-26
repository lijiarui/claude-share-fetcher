# claude-share-fetcher

> Pull a claude.ai share into local files — so Claude Code can read it as context.

You think with **claude.ai** (web). You build with **Claude Code** (terminal). The two don't know about each other. This tool bridges them: one command turns a `claude.ai/share/<uuid>` link into a local folder Claude Code can `Read`.

```bash
node fetch-share.mjs https://claude.ai/share/<uuid>
# → out/<uuid>/transcript.md       full conversation, ready for Claude Code
# → out/<uuid>/transcript.json     raw snapshot, for scripting
# → out/<uuid>/files/              every pptx / pdf / md / xlsx Claude made in that conversation
```

Then in Claude Code: `cd out/<uuid>` (or just `Read` the transcript directly) and the model has the full context of the web session — the decisions, the artifacts, the back-and-forth.

[简体中文](./README.zh.md) · [Landing page](http://rui.juzi.bot/claude-share-fetcher/)

---

## The problem

If you use claude.ai web for thinking and Claude Code for building, you've hit this:

- The web session converged on a strategy / spec / pitch deck.
- You switch to Claude Code to act on it.
- Claude Code knows nothing about the web conversation.
- `WebFetch` on a share link → blocked by Cloudflare.
- The share page UI doesn't expose the pptx / pdf / md files anyway.
- You copy-paste 200 lines, re-explain the artifacts, lose the pptx entirely. Every time.

Native share links are read-only displays for humans, not feeds for another Claude instance. This tool fills that gap.

## What you get

```
out/<share-uuid>/
├── transcript.md      ← human + LLM readable, clean rendering of every content block
├── transcript.json    ← raw snapshot, for scripts
└── files/
    └── <every file Claude generated, original filenames including non-ASCII>
```

`transcript.md` opens with a "Generated files" index, then renders each turn. Tool calls and tool results render as collapsible `<details>` — eyes skim, but Claude Code's `Read` still gets the full content. Code blocks keep their language tags. Tables stay tables. Unknown block types fall back to fenced JSON — nothing is silently dropped.

## Use it as Claude Code context

A few patterns I use:

```bash
# 1. Spin up a Claude Code session in the share's folder
cd out/<share-uuid> && claude

# 2. Reference it from another project's CLAUDE.md
echo "Prior conversation: $(pwd)/out/<uuid>/transcript.md" >> CLAUDE.md

# 3. Point Claude Code at a specific file Claude generated for you
# In a Claude Code prompt:
# "Read out/<uuid>/files/strategy.pptx and turn slide 4 into a project plan"
```

Files keep their original filenames (Chinese / Japanese / Korean too), so semantics survive the round-trip.

## Install

```bash
git clone https://github.com/lijiarui/claude-share-fetcher
cd claude-share-fetcher
npm install
```

Requirements:
- **Node 18+**
- **System Chrome** at `/Applications/Google Chrome.app` (macOS) or equivalent. The tool uses `channel: 'chrome'`, not Playwright's bundled Chromium — needed to slip past Cloudflare's JS challenge. No `npx playwright install` step.
- Only npm dependency: `playwright`.

## Setup (one time)

Two cookies authenticate to claude.ai. You copy them from your normal logged-in Chrome:

1. Open https://claude.ai in your normal Chrome (logged in).
2. F12 → **Application** → left sidebar **Cookies** → `https://claude.ai`
3. Copy two Values:
   - `sessionKey` (long string starting with `sk-ant-sid02-…`)
   - `lastActiveOrg` (a UUID)
4. Save them:
   ```bash
   node fetch-share.mjs --save-auth '<sessionKey>' --org '<lastActiveOrg>'
   ```

Stored at `~/.claude-share-fetcher/auth.json` (mode 0600). **Both cookies are required** — `sessionKey` authenticates, `lastActiveOrg` scopes the request to the right org's container. Without `lastActiveOrg`, every download silently 404s (this took an afternoon to figure out — see `CLAUDE.md`).

The tool **auto-refreshes sessionKey** after each successful download — Claude rotates it server-side, the tool reads the new value from the browser context and rewrites auth.json. Set it once, forget it.

## Usage

```bash
# Fetch transcript + all generated files (default)
node fetch-share.mjs <url-or-uuid>

# Transcript only (skip files)
node fetch-share.mjs <url-or-uuid> --no-files

# Custom output dir
node fetch-share.mjs <url-or-uuid> --out ~/archive

# Markdown only (skip JSON)
node fetch-share.mjs <url-or-uuid> --format md

# Watch the browser (debug)
node fetch-share.mjs <url-or-uuid> --show
```

Accepts either a full share URL or just the bare UUID.

stdout is a single-line JSON summary (pipe to `jq`); all human-readable logs go to stderr.

### Options

| Flag | Effect | Default |
|---|---|---|
| `--out <dir>` | Output directory | `./out` |
| `--format json\|md\|both` | Transcript formats | `both` |
| `--no-files` | Skip file downloads | files on |
| `--session-key <key>` | One-shot auth (overrides saved) | use saved |
| `--org <uuid>` | One-shot org override | use saved |
| `--show` | Show the Chrome window | hidden |
| `--save-auth <key>` | Save credentials and exit (also requires `--org`) | — |

## Features (each is a tradeoff that took a try to get right)

- **Cloudflare-resilient.** Drives system Chrome, not bundled Chromium — survives the JS challenge that blocks naive `curl` / `fetch` / Playwright defaults.
- **Two-way snapshot capture.** A passive `page.on('response')` listener catches the snapshot during page hydration; if it misses (cached, raced), the tool falls back to a direct API call inside the same browser context.
- **Auth via cookie copy, not OAuth.** Claude.ai's login flow is locked down against headless browsers (Cloudflare Turnstile + Google "browser unsafe"). Sidestepped by reusing your real Chrome session.
- **sessionKey auto-refreshes.** Stored cookie stays fresh across runs without manual rotation.
- **Pre-flight auth check** with a multi-line walkthrough banner — first run with no cookie shows clear instructions, not a cryptic 404.
- **Honest errors.** When a download 404s, the tool surfaces Anthropic's actual error message (e.g. `File not found in container` for sandbox-purged files) so you can tell tool issues from data-gone issues.
- **Faithful Markdown rendering.** Handles `text` / `code_block` / `json_block` / `table` / `image` / `local_resource` / `tool_use` / `tool_result`. Unknown block types degrade to fenced JSON instead of being dropped.
- **Collapsible tool calls.** Rendered as `<details>` so a human transcript reader skims, but `Read` from Claude Code still gets the full content (Markdown source ≠ rendered HTML).
- **Bounded tool_result truncation** at 4000 chars — keeps mega-results from blowing up the transcript without losing the structure.
- **RFC 5987 filename parsing.** Chinese / Japanese / Korean filenames survive the download intact.
- **stdout JSON / stderr logs.** Easy to script around: `node fetch-share.mjs <uuid> 2>/dev/null | jq .filesDownloaded`.
- **Single Node file**, ~400 lines, only dep is Playwright. Easy to audit, fork, modify.

## Caveats

- **Sandbox retention is the binding constraint.** Claude's execution container recycles older outputs fast — empirically <24h. Same-path writes also overwrite older versions (your `v1..v5` pptx series leaves only `v5` retrievable). Run the tool soon after the conversation; you'll see `404 — File not found in container` for purged files.
- **Only your own conversations.** The download endpoint requires authenticated access. Even with someone else's share link, you can only retrieve files from conversations under *your own* account.
- **Not the Anthropic API.** This is your claude.ai web session, replayed via cookies, hitting the same endpoints your browser uses. No API key involved.

## Architecture

For maintainers / forkers, the non-obvious design decisions (Cloudflare evasion, why `lastActiveOrg` must be a *cookie* not just a URL segment, sandbox quirks, content block rendering) are documented in [`CLAUDE.md`](./CLAUDE.md).

## Contributing

Single `.mjs` file, ~400 lines, no test framework — verify changes by running against a known-good share and inspecting `out/`. Use `--show` to watch the browser. Read `CLAUDE.md` first.

If Anthropic adds a new content block type, you'll see raw JSON in `transcript.md` instead of a clean render — that's the signal to add a case to `renderBlock()`.

## License

MIT — see [LICENSE](./LICENSE).
