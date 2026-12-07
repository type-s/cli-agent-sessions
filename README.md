# CLI Agent Sessions

**Claude Code & Codex session manager for VS Code**

Browse every Claude Code and Codex CLI conversation from the VS Code sidebar and get back to it in one click: open the project folder, start an integrated terminal in the right directory, and run `claude --resume <id>` or `codex resume <id>` — no copying IDs, no digging through JSONL files.

**English** · [简体中文](#简体中文)

---

## English

### Why CLI Agent Sessions?

Agent CLIs are great at what they do, but their history is scattered across hidden JSONL files and project directories. CLI Agent Sessions gives you the missing session manager inside VS Code:

- **Session tree** — Agent → project → session, grouped by project and sorted by recent activity.
- **Workspace-aware** — if the folder you currently have open has session history, that project is pinned to the top and expanded automatically, so the current project's conversations are visible immediately.
- **Bilingual UI** — English and Simplified Chinese, automatically following VS Code's display language.
- **One-click resume** — opens a terminal in the current window with the session's working directory and resumes the conversation. The same workflow as IntelliJ IDEA's **Agent Sessions**, now in VS Code.
- **One-click open folder** — open the project in the current window or a new one.
- **Transcript viewer** — a readable timeline of user/assistant messages, thinking, tool calls and tool results, with Markdown rendering and collapsible details.
- **Search everything** — fuzzy search across titles, project paths and session IDs; resume, view, or open the folder directly from a result.
- **Multi-agent by design** — adapters for Claude Code and Codex CLI; adding another agent is a single adapter implementation.
- **Local and private** — no HTTP server, no telemetry, no network requests.
- **Always fresh** — file watchers refresh the tree when sessions change.

```
Claude Code                         installed · 12 sessions
└─ my-app (current workspace)       4 sessions · 2 hours ago
   ├─ Fix the login redirect        5 minutes ago
   ├─ Refactor the payment module   yesterday
   └─ Show 12 more sessions…
Codex CLI                           no CLI found · 0 sessions
Config files                        1 of 2 created
```

### IDEA Agent Sessions, in VS Code

1. Expand the session tree and find the conversation you want.
2. Hover the session and click **▶** (or use the context menu).
3. A terminal opens in the current window, `cd`s into the project, and runs the agent's resume command.
4. The conversation continues exactly where it stopped.

Sessions record their own project directory. If that directory has been moved or deleted, CLI Agent Sessions asks you to pick a working directory instead of failing silently.

### Supported agents and data

#### Claude Code

- Transcripts: `~/.claude/projects/<encoded-project-path>/<session-id>.jsonl`
- Session index: `~/.claude/history.jsonl`
- Legacy index: `~/.claude.json` → `projects[*].history`
- Title priority: `custom-title` (`/rename`) → `ai-title` → `summary` → first history prompt → first user message in the transcript → last prompt → short session ID
- Project path: `cwd` from transcript events → history index → decoded directory name
- Config files: `~/.claude/settings.json`, `settings.local.json`, project `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`

#### Codex CLI

- Modern index: `~/.codex/state_*.sqlite` → `threads` table (read-only via the extension host's `node:sqlite` when available)
- Fallback: recursive scan of `~/.codex/sessions/**/*.jsonl` (`session_meta`, `turn_context`, `response_item`, `event_msg`, and legacy rollout events)
- Titles: `name` → `title` → `first_user_message` → `preview` → first user message in the rollout
- Transcripts deduplicate Codex's `event_msg` / `response_item` pairs automatically
- Config files: `~/.codex/config.toml`, `config.json`, project `.codex/config.toml`, `.codex/config.json`
- Codex `auth.json` is never read

### Requirements

- VS Code **1.93** or newer
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and/or Codex CLI installed and used at least once
- The CLI's data directory must be readable by VS Code (local, Remote SSH, WSL, or Dev Container — whatever extension host owns the files)
- Shell integration is recommended for the most reliable terminal resume; a text fallback is used when unavailable

### Install

**From the Marketplace** — search for **CLI Agent Sessions** in the Extensions view, or run:

```bash
code --install-extension thinkdream.cli-agent-sessions
```

**From a VSIX**

```bash
code --install-extension cli-agent-sessions-0.1.3.vsix
```

**From source**

```bash
pnpm install
pnpm package
code --install-extension cli-agent-sessions-0.1.3.vsix
```

### Quick start

1. Click the **CLI Agent Sessions** icon in the Activity Bar. If the current workspace has session history, its project is expanded and listed first automatically.
2. Expand **Claude Code** or **Codex CLI**, then a project.
3. Click a session to read its transcript; hover it and click **▶** to resume.
4. Use the search icon in the view title, or run the session search command from the Command Palette, to search all sessions.

### Sidebar actions

| Node | Click | Hover action | Right-click |
|---|---|---|---|
| Agent | Expand | **+** launch a new session | New session, open config, open data directory, refresh |
| Project | Expand | **folder** open project; **+** new session | Open in current/new window, project config, new session, copy path, reveal |
| Session | Open transcript | **▶** resume in terminal; **preview** open transcript | Resume, transcript, open project, raw JSONL, copy ID, reveal, delete |
| Config file | Open config | — | Open, copy path |

### Commands

All commands are available from the Command Palette. The IDs below are stable and useful for keybindings via `keybindings.json`.

| Command ID | Action |
|---|---|
| `cliAgents.refresh` | Refresh the session tree |
| `cliAgents.searchSessions` | Search all sessions |
| `cliAgents.newSession` | Launch a new agent session |
| `cliAgents.resumeSession` | Resume a session in the terminal |
| `cliAgents.openTranscript` | Open a session transcript |
| `cliAgents.deleteSession` | Delete a session (with confirmation) |
| `cliAgents.openProject` | Open a project folder (default target) |
| `cliAgents.openProjectCurrentWindow` | Open a project folder in the current window |
| `cliAgents.openProjectNewWindow` | Open a project folder in a new window |
| `cliAgents.showMoreSessions` | Expand additional sessions in a project |
| `cliAgents.copySessionId` | Copy a session ID |
| `cliAgents.copyProjectPath` | Copy a project/config path |
| `cliAgents.openSessionFile` | Open the raw JSONL transcript |
| `cliAgents.revealSessionFile` | Reveal the transcript in the OS file manager |
| `cliAgents.revealProject` | Reveal the project folder in the OS file manager |
| `cliAgents.openAgentDataDir` | Open the agent data directory |
| `cliAgents.openAgentConfig` | Open a user-level agent config |
| `cliAgents.openConfigFile` | Open a config file |
| `cliAgents.openProjectConfig` | Open a project-level config |

Example keybinding:

```json
{
  "key": "ctrl+alt+r",
  "command": "cliAgents.searchSessions"
}
```

### Settings

| Setting | Default | Description |
|---|---|---|
| `cliAgents.claude.binaryPath` | `claude` | Claude CLI command or absolute executable path |
| `cliAgents.codex.binaryPath` | `codex` | Codex CLI command or absolute executable path |
| `cliAgents.claude.projectsDir` | `""` | Override the Claude sessions directory (default `~/.claude/projects`) |
| `cliAgents.codex.sessionsDir` | `""` | Override the Codex sessions directory (default `~/.codex/sessions`) |
| `cliAgents.claude.extraArgs` | `[]` | Extra args when resuming/starting Claude, e.g. `--dangerously-skip-permissions` (high risk) |
| `cliAgents.codex.extraArgs` | `[]` | Extra args when resuming/starting Codex |
| `cliAgents.maxSessionsPerProject` | `50` | Sessions shown per project; search always covers everything |
| `cliAgents.workspace.autoExpand` | `true` | Pin and auto-expand the current workspace's session history |
| `cliAgents.openFolder.defaultTarget` | `newWindow` | `newWindow` or `currentWindow` for the primary open-folder command |
| `cliAgents.transcript.maxEvents` | `2000` | Maximum recent events rendered in the transcript view |
| `cliAgents.confirmDelete` | `true` | Show a confirmation before deleting a session |

### Privacy and safety

- **No network access, no telemetry, no local HTTP server.** The extension only reads and writes agent data on disk.
- Codex `auth.json` is never read. Claude credential files are not touched.
- Config files are opened only when you explicitly ask for them.
- The transcript Webview disables raw HTML and replaces images with placeholders; a strict CSP blocks external resources.
- Deleting a session requires explicit confirmation by default. Claude deletion removes the transcript, subagent transcripts, and the `history.jsonl` index entry; Codex deletion removes the rollout and best-effort removes the `threads` row.
- `extraArgs` can pass dangerous flags (for example, skipping permission prompts). Nothing is added by default.

### Known limitations

- The UI is localized for English and Simplified Chinese. Other display languages fall back to English.
- Reading Codex's `state_*.sqlite` requires the extension host runtime to expose `node:sqlite`; otherwise the extension falls back to rollout JSONL scanning.
- If Codex holds the database lock during deletion, the `threads` row may remain; the rollout file is still removed.
- Very large transcripts are streamed and capped at the most recent `cliAgents.transcript.maxEvents` events.
- Decoding a moved project from the encoded Claude project directory is ambiguous when the path contains hyphens; the extension asks for a working directory before resuming if the original path is missing.
- Scheduled runs, ZIP import/export, and config editing are not included in this extension.

### Development

Requirements: Node.js 20+, pnpm 9+ (`corepack enable pnpm`).

```bash
pnpm install
pnpm typecheck    # TypeScript
pnpm check:l10n   # verify English/Chinese runtime and manifest strings
pnpm selftest     # synthetic Claude/Codex fixtures + read-only real data scan
pnpm smoke        # activate the extension with a mocked VS Code host
pnpm package      # type-check, validate l10n, bundle, and create the VSIX
```

Press `F5` in VS Code to launch the Extension Development Host.

```
src/
  extension.ts             activation, tree view, watchers, settings
  commands.ts              command handlers and argument coercion
  core/                    adapters contract, service, grouping, i18n, utilities
  agents/                  Claude Code and Codex adapters
  views/sessionsTree.ts    sidebar tree
  ui/                      terminal, actions, pickers, transcript Webview
  selftest.ts              headless adapter tests
  smoke.ts                 mocked-host activation and main-flow tests
l10n/                      runtime UI bundles (English default, zh-cn)
package.nls*.json          manifest localization (commands, view, settings)
```

Adding an agent: implement `AgentAdapter` (`src/core/types.ts`) and register it in `src/agents/index.ts`. The tree, search, resume and transcript UI are reused automatically.

### License

MIT

---

## 简体中文

### 为什么需要 CLI Agent Sessions？

Agent CLI 很好用，但历史会话散落在隐藏的 JSONL 文件和各项目目录里。CLI Agent Sessions 在 VS Code 侧边栏补上了缺失的会话管理能力：

- **历史会话树**：Agent → 项目 → 会话，按项目聚合、按最近活动排序
- **工作区感知**：当前打开的文件夹若有历史会话，对应项目会自动置顶并展开，直接显示当前项目的历史会话；手动折叠后会尊重你的选择
- **中英双语 UI**：自动跟随 VS Code 显示语言，支持 English / 简体中文
- **一键恢复**：在当前窗口打开集成终端，进入会话所属项目目录并执行恢复命令；类似 IntelliJ IDEA 的 **Agent Sessions**
- **一键打开目录**：在当前窗口或新窗口打开会话所属项目
- **会话详情**：用户/助手消息、思考过程、工具调用与工具结果的时间线，Markdown 渲染，可折叠
- **全文搜索**：按标题、项目路径、会话 ID 搜索；结果中可直接恢复、查看或打开目录
- **多 Agent 架构**：内置 Claude Code、Codex CLI 适配器，新增 Agent 只需实现一个适配器
- **本地隐私**：无 HTTP 服务、无遥测、无网络请求
- **自动刷新**：监听会话文件变化，树视图自动更新

```
Claude Code                         已安装 · 12 个会话
└─ my-app（当前工作区）             4 个会话 · 2 小时前
   ├─ 修复登录跳转                   5 分钟前
   ├─ 重构支付模块                   昨天
   └─ 显示其余 12 个会话…
Codex CLI                           未找到 CLI · 0 个会话
配置文件                             1/2 已创建
```

### 像 IDEA Agent Sessions 一样恢复对话

1. 展开侧边栏中的历史会话树，找到目标对话
2. 悬停会话并点击 **▶**，或使用右键菜单「在终端恢复会话」
3. 当前窗口自动创建集成终端，工作目录设为项目目录，执行恢复命令
4. 对话从上次中断处继续

每个会话都记录了自己的项目目录。如果目录已被移动或删除，扩展会提示你选择替代工作目录，而不是静默失败。

### 支持的 Agent 与数据

#### Claude Code

- 转录：`~/.claude/projects/<编码后的项目路径>/<会话ID>.jsonl`
- 会话索引：`~/.claude/history.jsonl`
- 旧版索引：`~/.claude.json` → `projects[*].history`
- 标题优先级：`custom-title`（`/rename`）→ `ai-title` → `summary` → 历史索引首条提示 → 转录首条用户消息 → 最后一条提示 → 会话 ID 前缀
- 项目路径：转录事件 `cwd` → 历史索引 → 解码目录名
- 配置文件：`~/.claude/settings.json`、`settings.local.json`、项目 `.claude/settings.json`、`.claude/settings.local.json`、`.mcp.json`

#### Codex CLI

- 新版索引：`~/.codex/state_*.sqlite` 的 `threads` 表（扩展宿主支持 `node:sqlite` 时只读访问）
- 回退：递归扫描 `~/.codex/sessions/**/*.jsonl`（`session_meta`、`turn_context`、`response_item`、`event_msg` 及旧版 rollout 事件）
- 标题：`name` → `title` → `first_user_message` → `preview` → rollout 首条用户消息
- 转录自动去除 `event_msg` / `response_item` 相邻重复项
- 配置文件：`~/.codex/config.toml`、`config.json`、项目 `.codex/config.toml`、`.codex/config.json`
- 永不读取 Codex `auth.json`

### 环境要求

- VS Code **1.93** 或更高版本
- 已安装并使用过 [Claude Code](https://docs.anthropic.com/en/docs/claude-code) 和/或 Codex CLI
- Agent 的数据目录必须可被 VS Code 扩展宿主读取（本地、Remote SSH、WSL、Dev Container 均可）
- 推荐启用终端 Shell Integration；不可用时自动退回文本方式

### 安装

**从 Marketplace 安装**：在扩展视图中搜索 **CLI Agent Sessions**，或执行：

```bash
code --install-extension thinkdream.cli-agent-sessions
```

**从 VSIX 安装**

```bash
code --install-extension cli-agent-sessions-0.1.3.vsix
```

**从源码构建**

```bash
pnpm install
pnpm package
code --install-extension cli-agent-sessions-0.1.3.vsix
```

### 快速开始

1. 点击活动栏中的 **CLI Agent Sessions** 图标。当前工作区若有会话历史，对应项目会自动展开并排在最前
2. 展开 **Claude Code** 或 **Codex CLI**，再展开项目
3. 单击会话查看转录；悬停并点击 **▶** 在终端恢复
4. 点击视图标题栏的搜索图标，或在命令面板执行 `CLI Agent Sessions: 搜索历史会话`，搜索全部会话

### 侧边栏操作

| 节点 | 单击 | 悬停操作 | 右键菜单 |
|---|---|---|---|
| Agent | 展开 | **+** 启动新会话 | 新会话、打开配置、打开数据目录、刷新 |
| 项目 | 展开 | **文件夹** 打开项目；**+** 启动新会话 | 当前/新窗口打开、项目配置、新会话、复制路径、资源管理器显示 |
| 会话 | 打开转录 | **▶** 在终端恢复；**预览** 打开转录 | 恢复、查看、打开项目、原始 JSONL、复制 ID、资源管理器显示、删除 |
| 配置文件 | 打开配置 | — | 打开、复制路径 |

### 命令

所有命令均可从命令面板执行。下列命令 ID 稳定，可用于 `keybindings.json` 自定义快捷键。

| 命令 ID | 功能 |
|---|---|
| `cliAgents.refresh` | 刷新会话树 |
| `cliAgents.searchSessions` | 搜索全部历史会话 |
| `cliAgents.newSession` | 启动新 Agent 会话 |
| `cliAgents.resumeSession` | 在终端恢复会话 |
| `cliAgents.openTranscript` | 查看会话转录 |
| `cliAgents.deleteSession` | 删除会话（需确认） |
| `cliAgents.openProject` | 打开项目目录（按设置选择窗口） |
| `cliAgents.openProjectCurrentWindow` | 在当前窗口打开项目目录 |
| `cliAgents.openProjectNewWindow` | 在新窗口打开项目目录 |
| `cliAgents.showMoreSessions` | 展开项目中更多会话 |
| `cliAgents.copySessionId` | 复制会话 ID |
| `cliAgents.copyProjectPath` | 复制项目/配置路径 |
| `cliAgents.openSessionFile` | 打开原始 JSONL 转录 |
| `cliAgents.revealSessionFile` | 在系统文件管理器中显示转录文件 |
| `cliAgents.revealProject` | 在系统文件管理器中显示项目目录 |
| `cliAgents.openAgentDataDir` | 打开 Agent 数据目录 |
| `cliAgents.openAgentConfig` | 打开用户级 Agent 配置 |
| `cliAgents.openConfigFile` | 打开配置文件 |
| `cliAgents.openProjectConfig` | 打开项目级配置 |

快捷键示例：

```json
{
  "key": "ctrl+alt+r",
  "command": "cliAgents.searchSessions"
}
```

### 设置项

| 设置 | 默认值 | 说明 |
|---|---|---|
| `cliAgents.claude.binaryPath` | `claude` | Claude CLI 命令或绝对可执行文件路径 |
| `cliAgents.codex.binaryPath` | `codex` | Codex CLI 命令或绝对可执行文件路径 |
| `cliAgents.claude.projectsDir` | `""` | 覆盖 Claude 会话目录（默认 `~/.claude/projects`） |
| `cliAgents.codex.sessionsDir` | `""` | 覆盖 Codex 会话目录（默认 `~/.codex/sessions`） |
| `cliAgents.claude.extraArgs` | `[]` | 恢复/启动 Claude 时追加参数，例如 `--dangerously-skip-permissions`（高风险） |
| `cliAgents.codex.extraArgs` | `[]` | 恢复/启动 Codex 时追加参数 |
| `cliAgents.maxSessionsPerProject` | `50` | 每个项目展示的会话数；搜索始终覆盖全部 |
| `cliAgents.workspace.autoExpand` | `true` | 当前工作区的历史项目置顶并自动展开 |
| `cliAgents.openFolder.defaultTarget` | `newWindow` | 主「打开项目目录」命令的行为：`newWindow` / `currentWindow` |
| `cliAgents.transcript.maxEvents` | `2000` | 会话详情最多渲染的最近事件数 |
| `cliAgents.confirmDelete` | `true` | 删除会话前是否确认 |

### 隐私与安全

- **无网络访问、无遥测、无本地 HTTP 服务**，扩展只读写磁盘上的 Agent 数据
- 永不读取 Codex `auth.json`，不触碰 Claude 凭据文件
- 仅在你主动操作时打开配置文件
- 转录 Webview 禁用原始 HTML、图片替换为占位文本，严格 CSP 阻止外部资源
- 默认删除前需要确认：Claude 会删除转录、子代理转录和 `history.jsonl` 索引；Codex 会删除 rollout，并尽力删除 `threads` 行
- `extraArgs` 可传入危险参数（例如跳过权限确认），扩展默认不添加任何额外参数

### 已知限制

- UI 已支持 English / 简体中文，其他显示语言回退为英文
- 读取 Codex `state_*.sqlite` 依赖扩展宿主暴露 `node:sqlite`；不可用时回退到 rollout JSONL 扫描
- 删除 Codex 会话时若数据库被占用，`threads` 行可能残留；rollout 文件仍会被删除
- 超大转录会完整流式读取，但详情页只渲染最近 `cliAgents.transcript.maxEvents` 条事件
- 项目目录被移动后，含连字符的路径解码可能不准确；恢复时会提示选择工作目录
- 定时执行、ZIP 导入导出、配置编辑暂未包含

### 开发

需要 Node.js 20+、pnpm 9+（`corepack enable pnpm`）。

```bash
pnpm install
pnpm typecheck    # TypeScript 检查
pnpm check:l10n   # 校验中英文运行时与清单文案是否完整
pnpm selftest     # 构造 Claude/Codex 临时数据并只读扫描本机真实数据
pnpm smoke        # 用 mock 的 VS Code 宿主激活扩展，验证主链路与中英文切换
pnpm package      # 类型检查、l10n 校验、打包并生成 VSIX
```

在 VS Code 中按 `F5` 启动扩展开发宿主。

```
src/
  extension.ts             激活、树视图、文件监听、配置变更
  commands.ts              命令处理与参数归一化
  core/                    适配器契约、服务、项目聚合、i18n、通用工具
  agents/                  Claude Code / Codex 适配器
  views/sessionsTree.ts    侧边栏树
  ui/                      终端执行、动作、选择器、转录 Webview
  selftest.ts              无界面适配器测试
  smoke.ts                 mock 宿主激活与主链路测试
l10n/                      运行时 UI 翻译（默认英文、zh-cn 中文）
package.nls*.json          清单本地化（命令、视图、设置）
```

新增 Agent：实现 `AgentAdapter`（`src/core/types.ts`），在 `src/agents/index.ts` 注册即可；树视图、搜索、终端恢复和转录详情页会自动复用。

### License

MIT
