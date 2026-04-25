# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Purpose

A single-file Node tool that downloads a Claude public share link (`https://claude.ai/share/<uuid>`) and exports:
- the conversation as JSON + Markdown,
- **every file Claude generated in that conversation** (pptx/pdf/md/xlsx/etc).

Entirely local; uses the user's system Chrome (Playwright).

## Setup

```bash
npm install                # only dependency is `playwright`
```

System Chrome must be installed (`/Applications/Google Chrome.app` on macOS) — the tool uses `channel: 'chrome'`, not Playwright's bundled Chromium. No `npx playwright install` step.

## Run

```bash
# One-time: save your claude.ai cookies (BOTH are required)
node fetch-share.mjs --save-auth <sessionKey> --org <lastActiveOrg-uuid>

# Then fetch any share you created
node fetch-share.mjs <url-or-uuid> [--out <dir>] [--format json|md|both] [--no-files] [--show]
```

Output layout: `<out>/<share-uuid>/{transcript.json, transcript.md, files/...}`.

Auth lives at `~/.claude-share-fetcher/auth.json` (mode 0600). Both `sessionKey` and `lastActiveOrg` are read from your normal Chrome's DevTools (Application → Cookies → claude.ai). The tool rewrites the file with the rotated `sessionKey` after each successful run.

## Develop / Test

There is no test framework, lint, or build step — it's one `.mjs` file run directly under Node 18+. Verification is manual:

- **Smoke test**: re-run against a known-good share UUID and inspect `out/<uuid>/`.
- **Debug a flow**: pass `--show` to launch a visible Chrome window and watch the navigation / network.
- **Inspect a failure**: when a download 404s, the error body is parsed and surfaced (`HTTP 404 — File not found in container: ...`); use that string as the primary signal.
- **`stdout` is a single JSON line summary**; everything human-readable goes to stderr. Pipe stdout into `jq` for scripting.

## Architecture

Non-obvious design choices — read before editing:

1. **Cloudflare blocks plain HTTP.** Direct `curl`/`fetch` to `claude.ai/share/*` or `claude.ai/api/*` returns the Cloudflare JS challenge page. The tool drives **system Chrome via Playwright** (`chromium.launch({ channel: 'chrome' })`) to get past it — Playwright's stock Chromium is easier to fingerprint.

2. **Transcript source is the internal snapshot JSON, not the rendered DOM.** Every share page fetches `GET /api/chat_snapshots/<uuid>?rendering_mode=messages&render_all_tools=true` after hydration. The tool attaches a `page.on('response', ...)` listener **before** navigation, passively captures the JSON, and uses it as source of truth. DOM scraping would miss tool calls and lose structure. Falls back to `context.request.get(apiUrl)` if passive capture misses (e.g. cached or listener timing).

3. **Share pages do NOT serve file content.** Confirmed empirically: zero `<img>` requests, zero file responses. `local_resource.uuid` and `image.file_uuid` in the snapshot are opaque — unresolvable from the public share URL. This is the whole reason for the auth layer.

4. **File downloads go through the authenticated conversation endpoint:**
   ```
   GET /api/organizations/<org>/conversations/<conv>/wiggle/download-file?path=<url-encoded-file-path>
   ```
   Key shape: the `path` param is `local_resource.file_path` from the snapshot (e.g. `/mnt/user-data/outputs/<name>.pptx`), NOT the uuid. `conversation_uuid` comes from the snapshot; `organization_uuid` is NOT in the snapshot — we read it from the saved auth.json (or fall back to `/api/organizations`).

5. **`lastActiveOrg` cookie is required, not just the URL `org` segment.** Empirically: a request with a valid `sessionKey` but no `lastActiveOrg` cookie returns `404 File not found in container` — even though the container actually has the file. The backend uses the cookie to scope which org's execution container to inspect; the URL path segment alone isn't enough. `authCookies()` sets both `sessionKey` and `lastActiveOrg` on the context.

6. **Auth is a manually-copied cookie, not browser login.** Cloudflare Turnstile and Google OAuth both block Playwright-driven Chrome (detected via `navigator.webdriver` / `--enable-automation` flag / the "Chrome 正受到自动测试软件的控制" banner). Attempting `launchPersistentContext` + interactive login was tried and failed. Current design: user copies `sessionKey` + `lastActiveOrg` from their normal logged-in Chrome's DevTools once, runs `--save-auth`, and the tool auto-refreshes `sessionKey` on each successful run (Claude rotates `sessionKey` on use — we read the fresh value from `context.cookies` and rewrite auth.json).

7. **Sandbox retention keeps only the latest outputs.** Files live in Claude's execution container under `/mnt/user-data/outputs/`. Empirically: (a) same-path writes overwrite older versions (a `v1..v5` pptx series leaves only `v5` retrievable); (b) older topics' outputs in the same conversation can disappear after a few days even if they had unique names. No documented TTL. The download endpoint returns `404 "File not found in container"` for purged files — there's nothing the tool can do to recover them. The README calls this out prominently so users know to run the tool soon after the conversation.

8. **Content block renderer.** `chat_messages[*].content[]` contains typed blocks: `text`, `code_block`, `json_block`, `table`, `tool_use`, `tool_result`, `image`, `local_resource`. `renderBlock()` handles each. Unknown types fall back to a fenced JSON dump so nothing is silently dropped — if Anthropic adds a new block type, the user sees raw JSON in the Markdown output and knows to add a case.

9. **Tool calls render as `<details>` blocks** so they don't dominate the transcript but stay inspectable.

10. **Content-Disposition parsing.** Claude returns Chinese filenames via RFC 5987 `filename*=utf-8''<url-encoded>`. `parseContentDisposition()` prefers this over the plain `filename=` fallback.

## Dependencies

- `playwright` only. Uses the `chrome` channel, so the user must have Google Chrome installed in `/Applications/` (macOS) or equivalent. No `npx playwright install` required.
