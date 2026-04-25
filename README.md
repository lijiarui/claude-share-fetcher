# claude-share-fetcher

> Save your Claude shares — including the files Claude actually made.

[简体中文](./README.zh.md) · [Landing page](http://rui.juzi.bot/claude-share-fetcher/)

Claude's public share links (`https://claude.ai/share/<uuid>`) publish the conversation, but **not the files Claude generated in it** — pptx, pdf, md, xlsx, you name it. Anonymous viewers can't see them; the author can only download them one-by-one in the web UI; and Claude's sandbox recycles older outputs in well under a day.

This tool grabs both — the full transcript *and* every file still alive in the container — in one shot, locally.

```bash
node fetch-share.mjs https://claude.ai/share/<uuid>
# → out/<uuid>/transcript.json
# → out/<uuid>/transcript.md
# → out/<uuid>/files/<every-pptx-pdf-md-Claude-made>
```

---

## Why this exists

Three things you'd reasonably assume about a Claude share link, that aren't true:

| You'd expect | What share links actually give you |
|---|---|
| Conversation + every file Claude made | Conversation only. Files are unreachable from the share URL. |
| Version history (v1, v2, v3…) intact | Just the latest. Same-path writes overwrite older versions. |
| Files persist as long as the link does | Sandbox container recycles them; <24h window in practice. |

If you use Claude to produce real artifacts — decks, reports, research notes — and you want them archived alongside the conversation that produced them, the native share link doesn't cut it. This tool fills the gap.

## How it works (briefly)

1. **Transcript** comes from Claude's internal `/api/chat_snapshots/<uuid>` endpoint. Public, but Cloudflare-gated, so we drive system Chrome via Playwright to get past the JS challenge.
2. **Files** come from the authenticated conversation endpoint:
   ```
   GET /api/organizations/<org>/conversations/<conv>/wiggle/download-file?path=<file_path>
   ```
   This requires you to be logged into claude.ai. We use cookies copied from your normal Chrome (no browser login automation — Cloudflare and Google block that).
3. **Auth** is two cookies: `sessionKey` and `lastActiveOrg`. You copy them once, the tool stores them at `~/.claude-share-fetcher/auth.json` (mode 0600), and refreshes the rotated `sessionKey` on every successful run.

Full design notes for future maintainers live in [`CLAUDE.md`](./CLAUDE.md) — Cloudflare fingerprinting, why `lastActiveOrg` matters as a cookie not just a URL segment, and the sandbox retention quirks.

## Install

```bash
git clone https://github.com/lijiarui/claude-share-fetcher
cd claude-share-fetcher
npm install
```

Requirements:
- **Node 18+**
- **System Chrome** (`/Applications/Google Chrome.app` on macOS) — the tool uses `channel: 'chrome'`, not Playwright's bundled Chromium. No `npx playwright install` needed.
- Only npm dependency: `playwright`.

## Setup (one time)

Copy two cookies from your logged-in Chrome:

1. Open https://claude.ai in your normal Chrome.
2. F12 → **Application** → left sidebar **Cookies** → `https://claude.ai`.
3. Copy these two Values:
   - `sessionKey` (starts with `sk-ant-sid02-…`)
   - `lastActiveOrg` (a UUID)
4. Save them:
   ```bash
   node fetch-share.mjs --save-auth '<sessionKey>' --org '<lastActiveOrg>'
   ```

Stored at `~/.claude-share-fetcher/auth.json` (mode 0600). Both cookies are required — `sessionKey` authenticates, `lastActiveOrg` scopes which org's container to inspect. Without the org cookie, every download silently 404s.

## Usage

```bash
# Default: fetch transcript + all files
node fetch-share.mjs <url-or-uuid>

# Transcript only
node fetch-share.mjs <url-or-uuid> --no-files

# Custom output dir
node fetch-share.mjs <url-or-uuid> --out ~/archive

# Markdown only (no JSON)
node fetch-share.mjs <url-or-uuid> --format md

# Watch the browser (debugging)
node fetch-share.mjs <url-or-uuid> --show
```

`<url-or-uuid>` accepts either the full share URL or just the bare UUID.

### Output

```
out/<share-uuid>/
├── transcript.json     # raw snapshot payload
├── transcript.md       # rendered markdown (with a files index at top)
└── files/
    └── <original filename, including non-ASCII names>
```

The Markdown lists every downloaded file at the top with its original sandbox path, then renders the conversation. Tool calls and tool results render as collapsible `<details>` blocks so they don't dominate the transcript.

stdout is a single JSON line summary; everything human-readable goes to stderr — pipe stdout into `jq` if you want to script around it.

### Options

| Flag | Effect | Default |
|---|---|---|
| `--out <dir>` | Output directory | `./out` |
| `--format json\|md\|both` | Transcript formats to write | `both` |
| `--no-files` | Skip file downloads | files on |
| `--session-key <key>` | One-shot auth (overrides `auth.json`) | use saved |
| `--org <uuid>` | One-shot org override | use saved |
| `--show` | Show the Chrome window | hidden |
| `--save-auth <key>` | Save credentials and exit (also requires `--org`) | — |

## Caveats

- **Sandbox retention is the binding constraint.** If you want Claude's outputs archived, run the tool soon after the conversation. Files purge fast and there's no way to recover them once they're gone — you'll get `404 — File not found in container`.
- **Only your own conversations.** The download endpoint requires authenticated access to the conversation. Even with someone else's share link, you can only retrieve files from conversations under *your* account.
- **Public deps don't change the auth model.** This tool doesn't use the Anthropic API. It's strictly your own claude.ai web session, replayed via cookies, talking to the same endpoints your browser uses.

## Project layout

```
claude-share-fetcher/
├── fetch-share.mjs     # the whole tool, one file
├── docs/index.html     # landing page (open it locally, or serve via GitHub Pages)
├── CLAUDE.md           # design notes for maintainers (read before editing)
├── README.md           # this file
├── README.zh.md        # Chinese version
└── package.json
```

## Contributing

It's a ~400-line single-file Node tool. There's no test suite, lint, or build step — verify changes by running against a known-good share and inspecting `out/`. Use `--show` to watch the browser. Read `CLAUDE.md` first; the non-obvious design decisions (Cloudflare evasion, the `lastActiveOrg` cookie requirement, sandbox retention) are documented there.

If Anthropic adds a new content block type, you'll see raw JSON in `transcript.md` instead of a clean render — that's the signal to add a case to `renderBlock()`.

## License

MIT — see [LICENSE](./LICENSE).
