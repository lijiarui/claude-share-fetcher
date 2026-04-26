# claude-share-fetcher

> 把 claude.ai 的分享链接抓到本地，喂给 Claude Code 当上下文用。

你在 **claude.ai 网页**想清楚一件事，切到 **Claude Code** 准备落地——但 Code 完全不知道刚才发生了什么。这个工具把两边连起来：一行命令，把 `claude.ai/share/<uuid>` 抓成 Claude Code 能直接 `Read` 的本地文件夹。

```bash
node fetch-share.mjs https://claude.ai/share/<uuid>
# → out/<uuid>/transcript.md       完整对话，给 Claude Code 当上下文
# → out/<uuid>/transcript.json     原始 snapshot，给脚本用
# → out/<uuid>/files/              对话里 Claude 生成的所有 pptx / pdf / md / xlsx
```

之后在 Claude Code 里 `cd out/<uuid>`（或者直接 `Read transcript.md`），模型就拿到了网页那场对话的完整 context——做的决定、产生的产物、来回的争论。

[English](./README.md) · [介绍页](http://rui.juzi.bot/claude-share-fetcher/)

---

## 解决什么问题

如果你和我一样——用 claude.ai 网页思考，用 Claude Code 落地——你会反复撞到这个：

- 网页那场对话推进到了一个战略 / spec / pitch deck
- 切到 Claude Code 准备动手
- Claude Code 完全不知道刚才发生了什么
- 让 Claude Code `WebFetch` share 链接？Cloudflare 拦了
- share 页面 UI 也不展示对话里 Claude 生成的 pptx / pdf / md
- 所以你 copy-paste 200 行对话过去，再重新解释那些产物。每次都这样

Claude 原生的 share 链接是给人看的只读页面，**不是给另一个 Claude 实例当 feed 用的**。这个工具补这一层。

## 抓出来是什么

```
out/<share-uuid>/
├── transcript.md      ← 人和 LLM 都能直接读，干净渲染每一个 block
├── transcript.json    ← 原始 snapshot，给脚本用
└── files/
    └── <对话里 Claude 生成的所有文件，原文件名（含中文）>
```

`transcript.md` 顶部自动列"生成的文件"索引，然后按 turn 渲染对话。tool call 和 tool result 渲染成可折叠的 `<details>`——人扫的时候不被淹没，但 Claude Code `Read` 文件时拿到的是完整内容。代码块保留语言标签，表格保留为表格，未知 block 类型 fallback 到 fenced JSON——不静默丢数据。

## 怎么当 Claude Code 上下文用

我自己几种用法：

```bash
# 1. 直接在那个 share 的目录起 Claude Code
cd out/<share-uuid> && claude

# 2. 从另一个项目的 CLAUDE.md 引用它
echo "Prior conversation: $(pwd)/out/<uuid>/transcript.md" >> CLAUDE.md

# 3. 让 Claude Code 直接读对话里 Claude 给你做的某个文件
# 在 Claude Code prompt 里：
# "Read out/<uuid>/files/strategy.pptx，把第 4 页转成项目计划"
```

文件保留原文件名（中文 / 日文 / 韩文都不变形），语义不会在跨工具传递中丢失。

## 装

```bash
git clone https://github.com/lijiarui/claude-share-fetcher
cd claude-share-fetcher
npm install
```

需要：
- **Node 18+**
- **系统 Chrome**，macOS 装在 `/Applications/Google Chrome.app`。工具用 `channel: 'chrome'`，不用 Playwright 自带 Chromium——bundled Chromium 容易被 Cloudflare 识别。无需 `npx playwright install`
- 唯一 npm 依赖：`playwright`

## 配 cookie（一次）

两个 cookie 用来认证 claude.ai。从你日常已登录的 Chrome 复制：

1. 打开 https://claude.ai（你日常 Chrome，已登录）
2. F12 → **Application** → 左侧 **Cookies** → `https://claude.ai`
3. 复制两个 Value：
   - `sessionKey`（`sk-ant-sid02-…` 开头的长串）
   - `lastActiveOrg`（一个 UUID）
4. 保存：
   ```bash
   node fetch-share.mjs --save-auth '<sessionKey>' --org '<lastActiveOrg>'
   ```

存到 `~/.claude-share-fetcher/auth.json`（mode 0600）。**两个 cookie 都必填**——`sessionKey` 决定身份，`lastActiveOrg` 决定后端去哪个 org 容器找文件。少 `lastActiveOrg` 一定 404（这个坑我踩了一下午，详见 `CLAUDE.md`）。

工具会在每次成功下载后**自动续期 sessionKey**——Claude 服务端会 rotate，工具从浏览器上下文读最新值，写回 auth.json。配一次基本不用再管。

## 用

```bash
# 默认：抓 transcript + 所有生成文件
node fetch-share.mjs <url-or-uuid>

# 只要 transcript（跳过文件下载）
node fetch-share.mjs <url-or-uuid> --no-files

# 自定输出目录
node fetch-share.mjs <url-or-uuid> --out ~/archive

# 只要 markdown（跳过 JSON）
node fetch-share.mjs <url-or-uuid> --format md

# 看浏览器（调试）
node fetch-share.mjs <url-or-uuid> --show
```

完整 URL 或者只传 UUID 都行。

stdout 是一行 JSON 摘要（可 `| jq` 处理），人看的日志全部到 stderr。

### 参数

| 参数 | 作用 | 默认 |
|---|---|---|
| `--out <dir>` | 输出目录 | `./out` |
| `--format json\|md\|both` | transcript 输出哪种 | `both` |
| `--no-files` | 跳过文件下载 | 下载 |
| `--session-key <key>` | 一次性覆盖保存的 sessionKey | 用 auth.json |
| `--org <uuid>` | 一次性覆盖 org | 用 auth.json |
| `--show` | 显示 Chrome 窗口 | 隐藏 |
| `--save-auth <key>` | 保存凭据并退出（必须同时传 `--org`） | — |

## 亮点（每个都是踩过坑做的取舍）

- **过 Cloudflare**：用系统 Chrome 不用 bundled Chromium，过 JS challenge——`curl` / `fetch` / Playwright 默认 Chromium 都过不了
- **双源 snapshot 捕获**：被动监听 `response` 事件 + 主动 fallback 调 API。一条路径 cache/miss 了，另一条兜底
- **认证走 cookie 复制，不走 OAuth**：claude.ai 登录对 headless browser 不友好（Cloudflare Turnstile + Google 标记 "browser unsafe"），cookie 复制绕开整个问题
- **sessionKey 自动续期**：保存的 cookie 跨 run 保持新鲜，不用手动 rotate
- **首次没配 auth 给清晰指引**：banner 多行说明从哪里复制 cookie、保存到哪——而不是 cryptic 404
- **错误不藏着**：下载 404 时打印 Anthropic 的原始错误（比如 `File not found in container`），让你知道是工具问题还是源数据问题（sandbox 清掉了）
- **忠实的 Markdown 渲染**：文本 / 代码块 / JSON 块 / 表格 / 图片 / `local_resource` 引用 / `tool_use` / `tool_result`，未知 block 类型 fallback 到 fenced JSON——不静默丢数据
- **tool call 折叠**：渲染成 `<details>`，人扫的时候不淹没主线，但 Claude Code `Read` 时拿全文（markdown 源码 ≠ HTML 渲染）
- **超长 tool_result 截断**到 4000 字符——避免巨型 tool result 把 transcript 撑爆，结构仍保留
- **RFC 5987 文件名解析**：中文 / 日文 / 韩文文件名原样保留，下载后名字不变形
- **stdout JSON / stderr 日志**分离：脚本化友好，`node fetch-share.mjs <uuid> 2>/dev/null | jq .filesDownloaded`
- **单文件 Node**：~400 行，依赖只有 Playwright，审计、fork、改都简单

## 注意

- **Sandbox 保留期是硬约束**。Claude 的执行容器回收旧产物很快——实测不到 24 小时。同路径写入还会覆盖旧版本（你让 Claude 改的 v1..v5 系列只有 v5 能拿回来）。**对话结束后第一时间跑工具**；过期就只能看到 `404 — File not found in container`
- **只能抓自己的对话**。下载端点要认证。哪怕你拿到别人的 share 链接，工具也只能取你**自己账号下** conversation 里的文件
- **不是 Anthropic API**。这是你 claude.ai 的网页 session，用 cookie 复用——不需要 API key

## 架构

给维护者 / fork 者：那些不显然的设计决策（Cloudflare 旁路、为什么 `lastActiveOrg` 必须是 *cookie* 而不只是 URL 段、sandbox 保留期细节、content block 渲染）都写在 [`CLAUDE.md`](./CLAUDE.md) 里。

## 贡献

单 `.mjs` 文件 ~400 行，没有测试框架——改完跑一个已知能 work 的 share，肉眼看 `out/` 目录验证。`--show` 可以看浏览器实际行为。改之前先读 `CLAUDE.md`。

如果 Anthropic 加了新的 content block 类型，你会在 `transcript.md` 看到原始 JSON 而不是渲染好的内容——这就是信号，去 `renderBlock()` 加一个 case。

## 协议

MIT，详见 [LICENSE](./LICENSE)。
