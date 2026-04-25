#!/usr/bin/env node
// Fetch a Claude share link: transcript + generated files.
//
// The transcript comes from the public share snapshot API (no auth).
// Generated files (pptx/pdf/md/xlsx/etc from `local_resource` blocks) are NOT
// served publicly on share pages — they require an authenticated claude.ai
// session, hitting
//   GET /api/organizations/<org>/conversations/<conv>/wiggle/download-file?path=<file_path>
//
// Auth: Cloudflare + Google both block Playwright-driven browser login, so
// this tool doesn't try. Instead, copy your `sessionKey` cookie from your
// normal Chrome (DevTools → Application → Cookies → claude.ai → sessionKey)
// and save it once via `--save-auth`.
//
// Usage:
//   node fetch-share.mjs --save-auth <sessionKey> [--org <uuid>]
//   node fetch-share.mjs <url-or-uuid> [options]
//
// Output layout: <out>/<share-uuid>/
//   transcript.json   raw snapshot
//   transcript.md     rendered markdown (with a files index at top)
//   files/            downloaded generated files

import { chromium } from 'playwright';
import { mkdir, writeFile, readFile, chmod } from 'node:fs/promises';
import { resolve, join, basename, dirname } from 'node:path';
import { homedir } from 'node:os';
import { argv, exit } from 'node:process';

const AUTH_PATH = join(homedir(), '.claude-share-fetcher', 'auth.json');

function parseArgs(args) {
  const opts = {
    out: './out',
    format: 'both',
    show: false,
    url: null,
    files: true,
    saveAuth: null,
    org: null,
    sessionKey: null,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') opts.out = args[++i];
    else if (a === '--format') opts.format = args[++i];
    else if (a === '--show') opts.show = true;
    else if (a === '--no-files') opts.files = false;
    else if (a === '--files') opts.files = true;
    else if (a === '--save-auth') opts.saveAuth = args[++i];
    else if (a === '--session-key') opts.sessionKey = args[++i];
    else if (a === '--org') opts.org = args[++i];
    else if (!a.startsWith('--') && !opts.url) opts.url = a;
  }
  return opts;
}

function usage() {
  console.error(`Usage:
  node fetch-share.mjs --save-auth <sessionKey> [--org <uuid>]
  node fetch-share.mjs <url-or-uuid> [options]

Auth:
  Copy 'sessionKey' cookie from your logged-in Chrome
  (DevTools → Application → Cookies → claude.ai → sessionKey),
  then run --save-auth once. Token is stored at ${AUTH_PATH} (mode 0600).

Options:
  --out <dir>              output directory (default ./out)
  --format json|md|both    transcript formats (default both)
  --no-files               skip file downloads
  --session-key <key>      one-shot auth (overrides saved)
  --org <uuid>             override organization uuid
  --show                   show the Chrome window`);
}

function extractUuid(url) {
  const m = url.match(/share\/([0-9a-f-]{36})/i);
  return m ? m[1] : 'share';
}

function renderBlock(block) {
  switch (block.type) {
    case 'text':
      return block.text ?? '';
    case 'code_block': {
      const lang = block.language || '';
      return '```' + lang + '\n' + (block.code ?? '') + '\n```';
    }
    case 'json_block':
      return '```json\n' + (block.json_block ?? '') + '\n```';
    case 'table': {
      const rows = block.table || [];
      if (!rows.length) return '';
      const header = rows[0].map((c) => String(c));
      const rest = rows.slice(1);
      const sep = header.map(() => '---');
      return [
        '| ' + header.join(' | ') + ' |',
        '| ' + sep.join(' | ') + ' |',
        ...rest.map((r) => '| ' + r.map((c) => String(c).replace(/\n/g, ' ')).join(' | ') + ' |'),
      ].join('\n');
    }
    case 'tool_use': {
      const name = block.name || 'tool';
      const msg = block.message || block.display_content?.text || '';
      const input = block.input ? '\n```json\n' + JSON.stringify(block.input, null, 2) + '\n```' : '';
      return `<details><summary>🔧 ${name}${msg ? ` — ${msg}` : ''}</summary>\n${input}\n</details>`;
    }
    case 'tool_result': {
      const name = block.name || 'tool';
      const inner = (block.content || []).map(renderBlock).join('\n\n').trim();
      const truncated = inner.length > 4000 ? inner.slice(0, 4000) + '\n\n… (truncated)' : inner;
      return `<details><summary>📎 ${name} result</summary>\n\n${truncated}\n\n</details>`;
    }
    case 'image':
      return `![image](file:${block.file_uuid || '?'})`;
    case 'local_resource': {
      const n = block.name || block.file_path || 'resource';
      return `📄 **${n}** (\`${block.file_path || ''}\`)`;
    }
    default:
      return '```json\n' + JSON.stringify(block, null, 2) + '\n```';
  }
}

function toMarkdown(snapshot, url, downloadedFiles) {
  const title = snapshot.snapshot_name || 'Claude Share';
  const lines = [`# ${title}`, ''];
  lines.push(`> Source: ${url}`);
  if (snapshot.created_at) lines.push(`> Created: ${snapshot.created_at}`);
  if (snapshot.creator?.full_name) lines.push(`> Creator: ${snapshot.creator.full_name}`);
  lines.push('');

  if (downloadedFiles && downloadedFiles.length) {
    lines.push('## 生成的文件');
    lines.push('');
    for (const f of downloadedFiles) {
      const sz = f.size ? ` (${formatSize(f.size)})` : '';
      lines.push(`- [${f.filename}](files/${encodeURIComponent(f.filename)})${sz} — \`${f.originalPath}\``);
    }
    lines.push('');
  }

  for (const msg of snapshot.chat_messages || []) {
    const role = msg.sender === 'human' ? 'User' : msg.sender === 'assistant' ? 'Assistant' : msg.sender;
    lines.push('---');
    lines.push('');
    lines.push(`**${role}**`);
    lines.push('');
    for (const block of msg.content || []) {
      const rendered = renderBlock(block);
      if (rendered && rendered.trim()) {
        lines.push(rendered);
        lines.push('');
      }
    }
  }
  return lines.join('\n');
}

function formatSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

// Collect every `local_resource` block — files Claude presented to the user.
// Dedupe by file_path since the same file is often referenced across multiple
// tool_result blocks.
function collectFiles(snapshot) {
  const seen = new Set();
  const out = [];
  for (const msg of snapshot.chat_messages || []) {
    for (const block of msg.content || []) {
      if (block.type !== 'tool_result') continue;
      for (const inner of block.content || []) {
        if (inner.type === 'local_resource' && inner.file_path) {
          if (seen.has(inner.file_path)) continue;
          seen.add(inner.file_path);
          out.push({
            path: inner.file_path,
            name: inner.name || basename(inner.file_path),
            mime: inner.mime_type,
            uuid: inner.uuid,
          });
        }
      }
    }
  }
  return out;
}

// Claude returns Chinese names via RFC 5987 `filename*=utf-8''...` form.
function parseContentDisposition(cd) {
  if (!cd) return null;
  const star = cd.match(/filename\*=(?:UTF-8|utf-8)''([^;]+)/i);
  if (star) {
    try { return decodeURIComponent(star[1]); } catch { /* ignore */ }
  }
  const plain = cd.match(/filename="?([^";]+)"?/i);
  return plain ? plain[1] : null;
}

async function saveAuth(sessionKey, org) {
  await mkdir(dirname(AUTH_PATH), { recursive: true });
  const payload = { sessionKey, org: org || null, savedAt: new Date().toISOString() };
  await writeFile(AUTH_PATH, JSON.stringify(payload, null, 2));
  await chmod(AUTH_PATH, 0o600);
  console.error(`[fetch-share] saved ${AUTH_PATH} (mode 0600)`);
}

async function loadAuth() {
  try {
    const raw = await readFile(AUTH_PATH, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// One-stop instructions for getting cookies out of the user's normal Chrome
// and persisting them. Shown verbatim whenever auth is missing or incomplete.
function printAuthSetupHelp(reason) {
  const lines = [
    '',
    '────────────────────────────────────────────────────────────',
    `  ⚠️  ${reason}`,
    '────────────────────────────────────────────────────────────',
    '',
    '  想下载对话里生成的文件（pptx / pdf / md / xlsx …），需要',
    '  从你 claude.ai 已登录的 Chrome 里复制两个 cookie：',
    '',
    '  1. 打开你日常 Chrome → 访问 https://claude.ai',
    '  2. F12 → Application → Cookies → https://claude.ai',
    '  3. 复制两个 Value：',
    '       • sessionKey      (sk-ant-sid02-… 开头的长串)',
    '       • lastActiveOrg   (一个 UUID)',
    '',
    '  4. 保存到本地：',
    "       node fetch-share.mjs --save-auth '<sessionKey>' --org '<lastActiveOrg>'",
    '',
    `  保存路径：${AUTH_PATH} (mode 0600)`,
    '  保存后 sessionKey 会随每次成功下载自动刷新，基本不用再管。',
    '  只想抓 transcript 不要文件？加 --no-files 跳过这条提示。',
    '────────────────────────────────────────────────────────────',
    '',
  ];
  console.error(lines.join('\n'));
}

function authCookies(sessionKey, org) {
  // sessionKey authenticates. lastActiveOrg scopes the request to the right
  // org's container — without it, download-file can 404 even with a valid
  // session, because the backend uses the cookie (not just the URL path) to
  // decide which execution container to query.
  const cookies = [
    {
      name: 'sessionKey',
      value: sessionKey,
      domain: '.claude.ai',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ];
  if (org) {
    cookies.push({
      name: 'lastActiveOrg',
      value: org,
      domain: '.claude.ai',
      path: '/',
      secure: true,
      httpOnly: false,
      sameSite: 'Lax',
    });
  }
  return cookies;
}

async function resolveOrg(context, override) {
  if (override) return override;
  try {
    const resp = await context.request.get('https://claude.ai/api/organizations', {
      headers: { Accept: 'application/json' },
    });
    if (resp.ok()) {
      const arr = await resp.json();
      if (Array.isArray(arr) && arr.length) return arr[0].uuid;
    }
  } catch { /* ignore */ }
  return null;
}

async function downloadOne(context, orgUuid, convUuid, file, outDir) {
  const url = `https://claude.ai/api/organizations/${orgUuid}/conversations/${convUuid}/wiggle/download-file?path=${encodeURIComponent(file.path)}`;
  const resp = await context.request.get(url, {
    headers: { Accept: '*/*', Referer: `https://claude.ai/chat/${convUuid}` },
    timeout: 60000,
  });
  if (!resp.ok()) {
    let reason = '';
    try {
      const body = await resp.json();
      reason = body?.error?.message || '';
    } catch { /* ignore */ }
    return { ok: false, status: resp.status(), file, reason };
  }
  const buf = await resp.body();
  const cd = resp.headers()['content-disposition'] || '';
  const filename = parseContentDisposition(cd) || file.name || basename(file.path);
  const safeName = filename.replace(/[/\\]/g, '_');
  const outPath = join(outDir, safeName);
  await writeFile(outPath, buf);
  return {
    ok: true,
    file,
    filename: safeName,
    originalPath: file.path,
    size: buf.length,
    contentType: resp.headers()['content-type'],
    outPath,
  };
}

async function main() {
  const opts = parseArgs(argv.slice(2));

  if (opts.saveAuth) {
    if (!opts.org) {
      printAuthSetupHelp('--save-auth 必须同时传 --org，否则文件下载一定 404');
      exit(1);
    }
    await saveAuth(opts.saveAuth, opts.org);
    exit(0);
  }

  if (!opts.url) {
    usage();
    exit(1);
  }

  if (/^[0-9a-f-]{36}$/i.test(opts.url)) opts.url = `https://claude.ai/share/${opts.url}`;
  const uuid = extractUuid(opts.url);

  // Resolve auth
  const savedAuth = await loadAuth();
  const sessionKey = opts.sessionKey || savedAuth?.sessionKey || null;
  const orgOverride = opts.org || savedAuth?.org || null;

  // Pre-flight: if files are wanted but auth is incomplete, show the setup
  // walkthrough up front instead of letting individual file requests 404 with
  // a terse message. We continue (don't exit) so transcript still gets saved.
  if (opts.files && (!sessionKey || !orgOverride)) {
    const missing = [!sessionKey && 'sessionKey', !orgOverride && 'lastActiveOrg'].filter(Boolean);
    printAuthSetupHelp(`没找到 ${missing.join(' + ')}，将只抓 transcript，跳过文件下载`);
  }

  const baseOut = resolve(opts.out, uuid);
  const filesDir = join(baseOut, 'files');
  await mkdir(baseOut, { recursive: true });

  const browser = await chromium.launch({ channel: 'chrome', headless: !opts.show });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'en-US',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });
  if (sessionKey) await context.addCookies(authCookies(sessionKey, orgOverride));
  const page = await context.newPage();

  let snapshot = null;
  let snapshotUrl = null;
  page.on('response', async (resp) => {
    if (snapshot) return;
    if (!/\/api\/chat_snapshots\//.test(resp.url())) return;
    const ct = resp.headers()['content-type'] || '';
    if (!ct.includes('json')) return;
    try {
      snapshot = await resp.json();
      snapshotUrl = resp.url();
    } catch (e) {
      console.error('[fetch-share] failed to parse snapshot JSON:', e.message);
    }
  });

  console.error(`[fetch-share] opening ${opts.url}`);
  await page.goto(opts.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page
    .waitForFunction(
      () => !/just a moment/i.test(document.title) && document.body && document.body.innerText.length > 100,
      { timeout: 45000 }
    )
    .catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});

  if (!snapshot) {
    const apiUrl = `https://claude.ai/api/chat_snapshots/${uuid}?rendering_mode=messages&render_all_tools=true`;
    console.error(`[fetch-share] no passive capture; calling ${apiUrl}`);
    const resp = await context.request.get(apiUrl, { headers: { Accept: 'application/json' } });
    if (resp.ok()) {
      snapshot = await resp.json();
      snapshotUrl = apiUrl;
    } else {
      console.error(`[fetch-share] direct API call failed: ${resp.status()}`);
    }
  }

  if (!snapshot) {
    console.error('[fetch-share] could not retrieve snapshot');
    await browser.close();
    exit(2);
  }

  const files = collectFiles(snapshot);
  const downloaded = [];
  let orgUuid = null;
  if (opts.files && files.length) {
    if (!sessionKey || !orgOverride) {
      // pre-flight already printed the walkthrough; just note the skip
      console.error(`[fetch-share] skipping ${files.length} file(s) — no auth`);
    } else {
      orgUuid = await resolveOrg(context, orgOverride);
      const convUuid = snapshot.conversation_uuid;
      if (!orgUuid || !convUuid) {
        console.error(`[fetch-share] missing org (${orgUuid}) or conversation (${convUuid}) uuid; skipping files.`);
      } else {
        await mkdir(filesDir, { recursive: true });
        console.error(`[fetch-share] downloading ${files.length} file(s) from conversation ${convUuid} (org ${orgUuid})`);
        for (const f of files) {
          const r = await downloadOne(context, orgUuid, convUuid, f, filesDir);
          if (r.ok) {
            console.error(`[fetch-share] ✓ ${r.filename} (${formatSize(r.size)})`);
            downloaded.push(r);
          } else {
            console.error(`[fetch-share] ✗ ${f.path} → HTTP ${r.status}${r.reason ? ` — ${r.reason}` : ''}`);
          }
        }
      }
    }
  }

  // Claude rotates sessionKey on use — if we successfully hit the auth API,
  // capture the rotated value and persist it, so the stored auth.json stays
  // fresh across runs.
  if (sessionKey && downloaded.length) {
    const cookies = await context.cookies('https://claude.ai');
    const fresh = cookies.find((c) => c.name === 'sessionKey')?.value;
    if (fresh && fresh !== sessionKey) {
      await saveAuth(fresh, orgUuid || orgOverride);
      console.error('[fetch-share] refreshed sessionKey');
    }
  }

  await browser.close();

  const jsonPath = join(baseOut, 'transcript.json');
  const mdPath = join(baseOut, 'transcript.md');

  if (opts.format === 'json' || opts.format === 'both') {
    await writeFile(jsonPath, JSON.stringify(snapshot, null, 2));
    console.error(`[fetch-share] wrote ${jsonPath}`);
  }
  if (opts.format === 'md' || opts.format === 'both') {
    await writeFile(mdPath, toMarkdown(snapshot, opts.url, downloaded));
    console.error(`[fetch-share] wrote ${mdPath}`);
  }

  console.log(
    JSON.stringify({
      uuid,
      title: snapshot.snapshot_name,
      messages: (snapshot.chat_messages || []).length,
      snapshotUrl,
      jsonPath: opts.format !== 'md' ? jsonPath : null,
      mdPath: opts.format !== 'json' ? mdPath : null,
      filesReferenced: files.length,
      filesDownloaded: downloaded.length,
      filesDir: downloaded.length ? filesDir : null,
      authenticated: !!sessionKey,
      orgUuid,
    })
  );
}

main().catch((e) => {
  console.error(e);
  exit(1);
});
