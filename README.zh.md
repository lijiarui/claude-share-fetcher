# claude-share-fetcher

> 把 Claude 分享链接和它生成的文件，一起抓下来。

[English](./README.md) · [介绍页](http://rui.juzi.bot/claude-share-fetcher/)

Claude 的公开分享链接（`https://claude.ai/share/<uuid>`）公开了对话，但**没公开 Claude 在对话里产出的 pptx / pdf / md / xlsx**——匿名访问者看不见，作者本人也只能在 web UI 里一个个手动下载。更糟：sandbox 会清掉旧版本，让 Claude 改了 5 版的 pptx 只剩最新一版。

这个工具用一行命令把 transcript + 所有还活着的文件一并落盘。本地运行，不需要 API key。

```bash
node fetch-share.mjs https://claude.ai/share/<uuid>
# → out/<uuid>/transcript.json
# → out/<uuid>/transcript.md
# → out/<uuid>/files/<对话里 Claude 生成的所有文件>
```

---

## 为什么需要它

两个问题：

1. **Claude share 页是 React 单页应用，还挂着 Cloudflare JS challenge**——`curl` 直接拿不到内容。工具用 Playwright 驱动系统 Chrome 过 challenge，再读 Claude 内部的 `/api/chat_snapshots/<uuid>` 拿到原始结构化数据。
2. **Share 页面根本不暴露文件下载**——对话里 Claude 生成的 pptx / pdf / md 等文件，匿名访问 share 看不到。文件下载必须走**已登录的 claude.ai API**：`/api/organizations/<org>/conversations/<conv>/wiggle/download-file?path=<path>`，且请求必须同时带 `sessionKey` 和 `lastActiveOrg` 两个 cookie——少一个都是 404。

---

## 安装

前置：

- **Node.js 18+**
- **Google Chrome**（系统已安装即可，macOS 装在 `/Applications/Google Chrome.app`）

```bash
cd claude-share-fetcher
npm install
```

---

## 用法

### 首次：一次性配置 auth

工具需要你 claude.ai 的**两个** cookie：`sessionKey`（身份）+ `lastActiveOrg`（决定去哪个 org 的容器找文件）。Cloudflare + Google 会 block Playwright 自动登录，所以不走浏览器登录，直接从你日常 Chrome 的 DevTools 复制过来。

步骤：

1. 打开**你日常 Chrome**（已登录 claude.ai 的那个），访问 https://claude.ai
2. F12 → **Application** → 左侧 **Cookies** → `https://claude.ai`
3. 复制两个 cookie 的 Value：
   - `sessionKey`（`sk-ant-sid02-...` 开头的长串）
   - `lastActiveOrg`（一个 UUID）
4. 保存：

```bash
node fetch-share.mjs --save-auth '<sessionKey>' --org '<lastActiveOrg>'
```

存到 `~/.claude-share-fetcher/auth.json`（mode 0600）。

工具每次成功下载后会**自动刷新** `auth.json` 里的 sessionKey（Claude 服务端会 rotate），所以配置一次之后基本不用管。长时间没跑过、cookie 真过期了（看到 HTTP 403），重新执行一次上面的 `--save-auth` 即可。

### 抓取

```bash
node fetch-share.mjs <分享链接或 UUID>
```

例：

```bash
node fetch-share.mjs https://claude.ai/share/5a011fb9-2736-4a10-8638-f8b152032f5b
# 或只传 UUID
node fetch-share.mjs 5a011fb9-2736-4a10-8638-f8b152032f5b
```

默认输出到 `./out/<share-uuid>/`：

```
out/
  5a011fb9-2736-4a10-8638-f8b152032f5b/
    transcript.json               # 原始 snapshot JSON
    transcript.md                 # 渲染好的对话 Markdown
    files/                        # Claude 在对话里生成的文件
      让AI上岗让人带队_Grace_分享.pptx
      鲁棒性的工程实践_v2.pptx
      …
```

Markdown 顶部会自动列出所有下载的文件 + 文件大小 + 原始路径，方便对照。

命令执行完在 stdout 打印一行 JSON 摘要：

```json
{"uuid":"...","title":"...","messages":38,"filesReferenced":3,"filesDownloaded":3,"authenticated":true,...}
```

### 选项

| 参数 | 说明 | 默认 |
|---|---|---|
| `--out <dir>` | 输出目录 | `./out` |
| `--format json\|md\|both` | transcript 输出哪种格式 | `both` |
| `--no-files` | 不下载文件，只抓 transcript | 下载 |
| `--session-key <key>` | 一次性覆盖保存的 sessionKey | 用 auth.json |
| `--org <uuid>` | 覆盖 org uuid（不配 org 文件会 404） | 用 auth.json |
| `--show` | 可见 Chrome 窗口（调试） | 隐藏 |

---

## ⚠️ Claude sandbox 的文件只留最新的

**这是一个重要约束。** Claude 在对话里生成的文件存在临时容器（`/mnt/user-data/outputs/...`）里。实测发现：

- **同路径的旧版本会被新版本覆盖**。如果你让 Claude 改了五版 pptx，只有最后一版还在，v1–v4 都拿不到。
- **早期话题的文件也会被后续活动清掉**——实测一个三天前生成的 pptx，今天 404，但**同一个 conversation** 最近刚生成的 pptx 还在。Claude 对容器的回收策略没公开文档，但至少"只留最近一批"是成立的。

transcript（对话文本）不受影响，随时都能抓。但想要完整保留 Claude 生成的文件，**对话里重要节点的产物请尽快跑工具落盘**。错过窗口只能拿到 `HTTP 404 — File not found in container`。

---

## Markdown 输出示例

```markdown
# 北大-Agent 分享

> Source: https://claude.ai/share/5a011fb9-...
> Created: 2026-04-22T15:19:14.091584Z
> Creator: RUI

## 生成的文件

- [让AI上岗让人带队_Grace_分享.pptx](files/...) (364.3 KB) — `/mnt/user-data/outputs/...`
- [鲁棒性的工程实践_v2.pptx](files/...) (412.1 KB) — `/mnt/user-data/outputs/...`

---

**User**

我要去奇绩在北大的活动做一个分享……

---

**Assistant**

先质疑一下你的前提……
```

工具调用 / tool result 渲染成可折叠的 `<details>`，不会淹没正文。

---

## 支持的内容块

| 类型 | 渲染方式 |
|---|---|
| `text` | 正文 |
| `code_block` | 带语言的 fenced code |
| `json_block` | fenced json |
| `table` | Markdown 表格 |
| `tool_use` | `<details>` 折叠 |
| `tool_result` | `<details>` 折叠（超 4000 字符截断） |
| `image` | `![image](file:<file_uuid>)` |
| `local_resource` | 显示名字 + 路径；如果成功下载，链接到 `files/` |
| 未知类型 | 原样 fenced json 输出，不丢失 |

---

## 故障排查

**`HTTP 404 — File not found in container`**

Claude 容器里没这个文件了——要么被同名新版本覆盖，要么被后续活动清掉。没办法抢救，下次生成后尽早抓（详见上面"sandbox 文件只留最新的"）。

**`HTTP 404` 但 transcript 正常 + sessionKey 有效**

多半是没配 `--org`。这个 cookie 是后端决定查哪个 org 容器的关键，少了就 404。回去重新 `--save-auth` 把 `--org` 带上。

**`HTTP 403`**

`sessionKey` 过期了。重新执行 `--save-auth` 贴新的 cookie 值。

**`could not retrieve snapshot`**

链接已失效、或分享被作者关了。加 `--show` 打开窗口人工确认。

**长时间卡在 Cloudflare "Just a moment..."**

首次运行偶发，重跑一次。

---

## 目录结构

```
claude-share-fetcher/
├── fetch-share.mjs      # 主入口
├── package.json
├── CLAUDE.md            # 给 Claude Code 的项目说明
├── README.md            # 本文件
└── out/                 # 默认输出目录
```

认证配置在 `~/.claude-share-fetcher/auth.json`（mode 0600），不在项目目录。

---

## 许可

个人工具，随意使用。
