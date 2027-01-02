# CLI Agent Sessions

**Session manager for the CLI agents you already use**

Browse Claude Code, Codex CLI, Antigravity CLI, GitHub Copilot CLI, Cursor CLI, Grok CLI, OpenClaude, OpenCode, Qoder, Kimi Code, MiniMax Code and TRAE conversations from the VS Code sidebar and get back to any of them in one click: open the project folder, start an integrated terminal in the right directory, and run the agent's native resume command — no copying IDs, no digging through JSONL files.

**English** · [简体中文](#简体中文)

## Screenshots / 功能截图

![Session tree grouped by agent and project](resources/screenshots/session-tree.png)

*Every agent, grouped by project. 所有 Agent 按项目聚合，当前工作区自动展开。*

![Transcript timeline with messages, thinking and tool calls](resources/screenshots/transcript.png)

*Readable transcripts with messages, thinking and tool calls. 消息、思考与工具调用时间线。*

![Cross-agent session search](resources/screenshots/search.png)

*Search across every agent and project. 跨 Agent、跨项目搜索。*

*Screenshots use synthetic demo data. 截图使用合成演示数据，不包含真实会话内容。*

---

## English

### Why CLI Agent Sessions?

Agent CLIs are great at what they do, but their history is scattered across hidden JSONL files and project directories. CLI Agent Sessions gives you the missing session manager inside VS Code:

- **Session tree** — Agent → project → session, grouped by project and sorted by recent activity.
- **Workspace-aware** — if the folder you currently have open has session history, that project is pinned to the top and expanded automatically, so the current project's conversations are visible immediately.
- **Current-project filter** — a view-title button narrows the tree to projects related to the current workspace folders, and toggles back to all projects with one click.
- **Bilingual UI** — English and Simplified Chinese, automatically following VS Code's display language.
- **One-click resume** — opens a terminal in the session's working directory and resumes the conversation. If the project is not in the current window, it opens the project in a new window and resumes there automatically; the terminal closes when the agent exits. The same workflow as IntelliJ IDEA's **Agent Sessions**, now in VS Code.
- **One-click open folder** — open the project in the current window or a new one.
- **Merged continuations** — Claude Code `continued-in` chains and Codex/TRAE copied `forked_from_id` chains collapse into the latest session with a merged-segment label; TRAE segmented rollouts that share one session ID are read together; explicit Kimi/Copilot forks stay separate and are marked as forks.
- **Move & copy sessions** — relocate a Claude Code conversation to another project directory, or clone it with a new session ID.
- **Portable project archives** — export a project's Claude Code history to a ZIP and import it on another machine, rewriting project paths, session IDs and history entries automatically.
- **Transcript viewer** — a readable timeline of user/assistant messages, thinking, tool calls and tool results, with Markdown rendering and collapsible details.
- **Search everything** — fuzzy search across titles, project paths and session IDs; resume, view, or open the folder directly from a result.
- **Multi-agent by design** — adapters for Claude Code, Codex CLI, Antigravity CLI, GitHub Copilot CLI, Cursor CLI, Grok CLI, OpenClaude, OpenCode, Qoder, Kimi Code, MiniMax Code and TRAE; only agents with a local config/data directory are shown.
- **Mixed history in one tree** — each agent gets its own branch, but search, transcript viewing, project opening and resume work the same way across all of them.
- **Local and private** — no HTTP server, no telemetry, no network requests.
- **Always fresh** — file watchers refresh the tree when sessions change.

```
Claude Code                         installed · 12 sessions
└─ my-app (current workspace)       4 sessions · 2 hours ago
   ├─ Fix the login redirect        5 minutes ago
   ├─ Refactor the payment module   yesterday
   └─ Show 12 more sessions…
Codex CLI                           installed · 3 sessions
Antigravity CLI                          installed · 2 sessions
Config files                        1 of 2 created
```

### IDEA Agent Sessions, in VS Code

1. Expand the session tree and find the conversation you want.
2. Hover the session and click **▶** (or use the context menu).
3. If the session's project folder is not part of the current VS Code window, the project opens in a new window and the conversation resumes there. Otherwise a terminal opens in the current window, `cd`s into the project, and runs the agent's resume command.
4. The conversation continues exactly where it stopped.
5. When you exit the agent, its terminal closes automatically. Set `cliAgents.terminal.closeOnAgentExit` to `false` to keep it open.

Sessions record their own project directory. If that directory has been moved or deleted, CLI Agent Sessions asks you to pick a working directory instead of failing silently. Cross-window handoff uses a short-lived request in the extension's global storage; it is deleted once consumed.

### Move sessions and import/export

Session move/copy currently supports **Claude Code** and **OpenCode**. Project ZIP export/import remains **Claude Code** only, because Codex and the other agents use different storage/index models.

- **Move Session to Another Project** — for Claude Code, moves the transcript, its subagent files and matching `history.jsonl` entries, rewriting every recorded `cwd` to the target folder. For OpenCode, updates the session directory, project ID and project-relative path in SQLite (v2 `session_v2` or v1 `session`) or moves the legacy JSON session file; OpenCode subagent sessions are moved with their parent session.
- **Copy Session to Another Project** — Claude Code creates a new session ID and rewrites `cwd` and `sessionId` in the copied transcript and subagent files. OpenCode creates a new `ses_*` session with fresh message/part IDs and updates its directory/project metadata, leaving the source untouched.
- **Export Project History** — writes a ZIP containing `manifest.json`, all transcripts, subagent files and the matching history index. Pick a project from its context menu or run the command from the Command Palette.
- **Import Project History** — reads such a ZIP, asks for a local target project folder, and rewrites `cwd`, `sessionId` and history index entries to the local path. Choose whether conflicting session IDs get new IDs or are skipped.
- The target project folder is created after confirmation if it does not exist.
- Archives are limited to 512 MB per project. They contain the full conversation text and tool output; store and share them as sensitive data.

### Supported CLIs at a glance

| CLI | Made by | Session source | Resume command |
|---|---|---|---|
| Claude Code | Anthropic | `~/.claude/projects` | `claude --resume <id>` |
| Codex CLI | OpenAI | `~/.codex/sessions` + `state_*.sqlite` | `codex resume <id>` |
| Antigravity CLI | Google | `~/.gemini/antigravity-cli` | `agy --conversation <id>` |
| GitHub Copilot CLI | GitHub | `~/.copilot/session-state` | `copilot --resume=<id>` |
| Cursor CLI | Anysphere (Cursor) | `~/.cursor/chats` + `~/.cursor/projects` | `cursor-agent --resume <id>` |
| Grok CLI | xAI | `~/.grok/sessions` + `~/.grok/agent-host` | `grok --resume <id>` |
| OpenClaude CLI | Community | `~/.openclaude/projects` | `openclaude --resume <id>` |
| OpenCode | OpenCode | `~/.local/share/opencode/opencode.db` or `storage/` | `opencode --session <id>` |
| Qoder CLI | Alibaba | `~/.qoder/projects` | `qoder -r <id>` |
| Kimi Code CLI | Moonshot AI | `~/.kimi-code/sessions` | `kimi --session <id>` |
| MiniMax Code CLI | MiniMax | `~/.minimax/v2/sessions` | `mcode --session <id>` |
| TRAE CLI | ByteDance | `~/.trae/cli/sessions` | `traex resume <id>` |

### Feature guide

| Feature | What it does | How to use it |
|---|---|---|
| **Unified session tree** | Groups every agent's sessions by project, shows session count, last activity and prompt count, and sorts by recent activity. | Open the **CLI Agent Sessions** view. |
| **Workspace-aware view** | If the open folder has history, the matching agent and project move to the top and expand automatically. Manual collapse is remembered. | Open a project folder; no setup needed. |
| **Current-project filter** | Narrows the tree to projects related to the current workspace folders. The toggle is stored per workspace. | Filter icon in the view title; toggle it off to show all projects. |
| **Search across agents** | Fuzzy search over session titles, project paths, session IDs and agent names. Each result can be resumed, opened as a transcript, or opened as a project. | View-title search icon or `CLI Agent Sessions: Search Sessions`. |
| **Resume in terminal** | Opens a terminal in the session's own working directory and runs that agent's native resume command. If the project is not part of the current window, it first opens the project in a new window and resumes there. By default the terminal opens as a tab in the active editor group; it can be switched to a right-side split or the bottom panel. Shell Integration is preferred; a quoted text fallback is used when unavailable. | Hover a session and click **▶**, or use the context menu. |
| **Cross-window resume** | Resuming a session whose project is not open in the current window opens that folder in a new window and resumes the conversation there automatically. | Click **▶**; disable with setting `cliAgents.session.openProjectInNewWindow`. |
| **Merged continuations** | Claude Code may continue one conversation in a new session file and mark the old file with `continued-in`. Codex/TRAE can fork a copied session with `session_meta.forked_from_id`, and TRAE may split a resumed session across `rollout-*-<session-id>_<turn-id>.jsonl` segments. Linked chains merge into the latest entry, labeled `Merged N segments`; resume uses the latest ID. Explicit Kimi/Copilot forks remain separate and are labeled `Fork`. | Automatic; the tree tooltip and transcript header list the older session IDs or fork source. |
| **OpenCode storage** | Reads OpenCode v2 SQLite (`session_v2` / `session_message` / `session_part`), v1 SQLite (`session` / `message` / `part`) and the legacy `storage/**/*.json` file store. Renders user text and files, assistant text, reasoning, tool calls/results (including errors), shell messages and compaction summaries; subagent child sessions are hidden and v2 forks are labeled `Fork`. | Automatic. |
| **Cursor storage** | Reads Cursor CLI chat stores (`~/.cursor/chats/<workspace-hash>/<id>/store.db`, SQLite `blobs` + `meta`) with message order from the protobuf root blob (falling back to blob write order), plus `~/.cursor/projects/<project>/agent-transcripts/<id>/<id>.jsonl` transcripts for sessions without a store. Shows user queries (stripping `<user_query>` wrappers and injected context), assistant text, reasoning, tool calls and tool results; subagent and empty chats are hidden. | Automatic. |
| **Grok storage** | Reads Grok CLI 1.x sessions (`~/.grok/sessions/<percent-encoded-cwd>/<id>/`: `summary.json` + `chat_history.jsonl`, with `updates.jsonl` fallback) and Grok 2.0 agent-host sessions (`~/.grok/agent-host{,-daemon}/sessions/<id>/`: `meta.json` + `session.sqlite` content-addressed blobs ordered by the protobuf root, plus `projects/*/agent-transcripts/**/*.jsonl` transcripts for sessions without a store). Shows user queries, assistant text, reasoning, tool calls and tool results; subagent, archived and empty sessions are hidden. | Automatic. |
| **Auto-close on exit** | Closes the agent terminal when the CLI process exits, so the editor area stays tidy after `/exit` or Ctrl+C. | Setting `cliAgents.terminal.closeOnAgentExit` (on by default). |
| **Terminal placement** | Default: active editor group (no automatic split). Alternatives: right-side editor split or bottom integrated terminal panel. | Setting `cliAgents.terminal.openLocation`. |
| **Launch a new session** | Starts a new conversation for the chosen agent in the current or another project, with an optional initial prompt. | **+** on an agent/project, or the new-session command. |
| **Readable transcripts** | Renders user/assistant messages, thinking, tool calls and tool results as a timeline with Markdown and collapsible tool details. Very large transcripts keep the most recent events. | Click a session. |
| **Project navigation** | Opens the recorded project in the current window or a new one, reveals it in the OS file manager, or copies its path. | Project context menu or hover actions. |
| **Config and data shortcuts** | Lists each agent's user-level and project-level config files and opens the agent's data directory. Missing files are shown as “not created” instead of failing. | Agent/project context menu. |
| **Safe deletion** | Confirms before deleting, then removes the transcript plus the agent-specific subagent/index data when possible. | Session context menu → Delete. |
| **Move, copy and archive** | Relocates or clones a Claude Code or OpenCode session, or exports/imports a whole Claude Code project history as a ZIP. | Session/project context menu or Command Palette. |
| **Localized and local-first** | English and Simplified Chinese follow VS Code's display language. No HTTP server, telemetry or network requests. File watchers keep the tree fresh. | Automatic. |

### Agent support matrix

| Capability | Claude Code | Codex CLI | Antigravity CLI | Copilot CLI | Cursor CLI | Grok CLI | OpenClaude | OpenCode | Qoder CLI | Kimi Code | MiniMax Code | TRAE CLI |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Browse history | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Resume in terminal | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| New session | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Transcript viewer | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Search / workspace pin | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Config shortcuts | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Delete session | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Move / copy session | ✓ | — | — | — | — | — | — | ✓ | — | — | — | — |
| ZIP export / import | ✓ | — | — | — | — | — | — | — | — | — | — | — |
| SQLite storage/index | — | ✓ | — | — | ✓ | ✓ | — | ✓ | — | — | ✓ | — |

### Agent-by-agent guide

#### Claude Code (Anthropic)

Anthropic's terminal coding agent, and the most feature-complete adapter. It has the richest title/index handling and is the only agent that supports session relocation and project archives.

- **Good for:** Claude Code users who want to find old conversations, resume them by project, or move/archive history.
- **History:** `~/.claude/projects/<encoded-project-path>/<session-id>.jsonl`
- **Index:** `~/.claude/history.jsonl`; legacy `~/.claude.json` → `projects[*].history`
- **Titles:** `custom-title` (`/rename`) → `ai-title` → `summary` → first history prompt → first transcript user message → last prompt → short session ID
- **Project path:** first transcript `cwd` (session start) → later transcript `cwd` / attachment working directory → history index → decoded directory name
- **Continued sessions:** when Claude Code continues a conversation in a new JSONL file and writes `continued-in` to the old file, transcripts in the same project directory are merged into the latest entry (`Merged N segments`). Prompt counts and tooltips include the whole chain, resume always uses the latest session ID, and move/delete operate on every segment.
- **Resume:** `claude --resume <session-id>`
- **Config:** `~/.claude/settings.json`, `settings.local.json`; project `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`
- **Environment:** `CLAUDE_CONFIG_DIR` is honored.

#### Codex CLI (OpenAI)

OpenAI's terminal coding agent. Codex keeps a searchable SQLite thread table and writes date-based rollout JSONL files; the extension reads both and falls back to rollout scanning when the database is unavailable.

- **Good for:** Codex users who want the same project/session tree as Claude Code, including archived or older rollouts.
- **Index:** `~/.codex/state_*.sqlite` → `threads` table (read-only when the extension host exposes `node:sqlite`)
- **Fallback:** recursive scan of `~/.codex/sessions/**/*.jsonl`
- **Titles:** `name` → `title` → `first_user_message` → `preview` → first user message
- **Transcript:** deduplicates Codex's adjacent `event_msg` / `response_item` pairs
- **Fork chains:** copied forks whose `session_meta.forked_from_id` points to an earlier rollout (including the `/resume` fork case) merge into the latest child as `Merged N segments`; resume uses the newest ID and delete removes the whole chain. Rollouts that reference parent history through `history_base` stay separate so the parent transcript remains available.
- **Resume:** `codex resume <session-id>`
- **Config:** `~/.codex/config.toml`, `config.json`; project `.codex/config.toml`, `.codex/config.json`
- **Privacy:** `auth.json` is never read.

#### Antigravity CLI (Google)

Google's agentic coding CLI (`agy`), the successor to Gemini CLI. Antigravity stores one directory per conversation under `~/.gemini/antigravity-cli`, with replayable step transcripts under `brain/<id>/`, a prompt/workspace journal in `history.jsonl`, and a summary index in `conversation_summaries.db`.

- **Good for:** Antigravity users who want project-aware history, readable tool timelines and one-click resume by conversation ID.
- **History:** `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (falls back to `transcript.jsonl`)
- **Index / metadata:** `history.jsonl`, `cache/last_conversations.json`, `conversation_summaries.db`; workspace mapping also uses `~/.gemini/config/projects/*.json` and CLI logs
- **Titles:** `conversation_summaries.db` title → first `<USER_REQUEST>` → short conversation ID
- **Transcript:** `USER_INPUT`, `PLANNER_RESPONSE`, thinking, tool calls and tool result steps; strips `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>` wrappers
- **Resume:** `agy --conversation <conversation-id>`
- **Config:** `~/.gemini/antigravity-cli/settings.json`, `keybindings.json`, `mcp_config.json`
- **Data directory:** `cliAgents.antigravity.dataDir` can point at a relocated `antigravity-cli` directory.
- **Note:** the desktop Antigravity data tree (`~/.gemini/antigravity`) is scanned read-only when present.
- **Forks:** `/fork` clones history into a new conversation ID without writing a parent link, so both conversations stay visible as independent sessions and cannot be linked automatically.
- **Legacy Gemini CLI data:** the old `~/.gemini/tmp/<project>/chats` store is not read; this adapter targets the Antigravity CLI format.
- **Upgrading from 0.3.0:** replace `cliAgents.gemini.*` settings with `cliAgents.antigravity.*` and set the binary to `agy`.

#### GitHub Copilot CLI (GitHub)

GitHub's terminal Copilot. Modern sessions are append-only JSONL event streams under `session-state`, with a `workspace.yaml` metadata sidecar. The adapter filters system notifications and common subagent prompt traffic so the transcript reads like the conversation you actually had.

- **Good for:** Copilot CLI users who want history, titles and workspace context without opening JSON event logs.
- **History:** `~/.copilot/session-state/<session-id>/events.jsonl`
- **Metadata:** `workspace.yaml` (`name`, `cwd`, `updated_at`, …)
- **Titles:** workspace `name` / `summary` → first user message → short session ID
- **Transcript:** user/assistant messages, reasoning text, tool requests and tool results
- **Forks:** `/fork` copies history into a new session and writes `session.info` (`infoType: "fork"`); the parent ID is parsed from its message and the session is labeled `Fork`, while the source session stays visible.
- **Resume:** `copilot --resume=<session-id>`
- **Config:** `~/.copilot/config.json`, `mcp-config.json`; project `.github/copilot-instructions.md`
- **Environment:** `COPILOT_HOME` is honored.

#### Cursor CLI (Anysphere)

Cursor's terminal coding agent (`cursor-agent`, also installed as `agent`). The CLI keeps every conversation in a per-session SQLite chat store under `~/.cursor/chats`, and recent builds also write JSONL transcripts under `~/.cursor/projects`. The adapter reads the chat store first (it has the richest data), falls back to JSONL transcripts for sessions without a store, and lists each session once.

- **Good for:** Cursor CLI users who want Cursor conversations side by side with other agents, with readable tool timelines and one-click resume by session ID.
- **History:** `~/.cursor/chats/<workspace-hash>/<session-id>/store.db` (SQLite `blobs` + `meta`, beside `meta.json` and `prompt_history.json`); transcripts at `~/.cursor/projects/<encoded-project>/agent-transcripts/<session-id>/<session-id>.jsonl` (flat `<session-id>.jsonl` is also scanned)
- **Store format:** `blobs` is content-addressed (`id = sha256(data)`): JSON messages plus protobuf turn-graph blobs. `meta` key `0` is hex-encoded (or plain) JSON with `agentId`, `latestRootBlobId`, `name`, `createdAt`, `workspacePath`, `lastUsedModel`. Message order comes from the root blob's repeated field 1 (message blob IDs); when the root is missing the adapter falls back to JSON message blobs in `blobs` write order.
- **Titles:** `meta.json` `title` → `meta` `name` → first real user prompt → short session ID
- **Project path:** `meta.json` `cwd` → `meta` `workspacePath` → root blob cwd / `file://` workspace URI → `<user_info>` `Workspace Path:` line → decoded transcript project folder name
- **Transcript:** user text inside `<user_query>` (injected `<user_info>`, `<timestamp>`, `<dynamic_tools>` context is skipped), assistant text, reasoning/thinking (`reasoning` / `thinking`), tool calls (`Read`, `Shell`, `StrReplace`, `Write`, …) and tool results paired by `toolCallId` (store only; JSONL transcripts have no tool output or thinking)
- **Filtering and de-duplication:** chats with `isSubagent: true` or `hasConversation: false` are skipped, and subagent transcript files are not listed; a session that has both a store and a transcript is read from the store and shown once
- **Resume:** `cursor-agent --resume <session-id>`
- **New session:** `cursor-agent [prompt]`
- **Config:** `~/.cursor/cli-config.json`, `~/.cursor/mcp.json`; project `.cursor/cli.json`, `.cursor/mcp.json`
- **Environment:** `CURSOR_CONFIG_DIR` and `XDG_CONFIG_HOME` (`$XDG_CONFIG_HOME/cursor`) are honored; `cliAgents.cursor.dataDir` overrides the Cursor CLI root (default `~/.cursor`, containing `chats/` and `projects/`). `cliAgents.cursor.binaryPath` defaults to `cursor-agent`; set it to `agent` if you only have the unified `agent` command.
- **Limitation:** legacy `.txt` / `.json` Cursor transcripts are not read, and transcript-only sessions have no tool results or thinking.

#### Grok CLI (xAI)

xAI's terminal coding agent (`grok`, formerly the unified successor of Cursor CLI and Grok CLI). Grok has two on-disk layouts: 1.x sessions under `~/.grok/sessions`, and 2.0 "agent-host" sessions under `~/.grok/agent-host{,-daemon}/sessions/<id>/` backed by a content-addressed SQLite store. The adapter reads both, merges them by session ID, and falls back to `agent-host` JSONL transcripts for sessions without a SQLite store.

- **Good for:** Grok CLI users who want session history, readable tool timelines and one-click resume by session ID, including data written before and after the 2.0 agent-host migration.
- **1.x history:** `~/.grok/sessions/<percent-encoded-cwd>/<session-id>/` with `summary.json` (`info.id`, `info.cwd`, `generated_title`, `session_summary`, `created_at`, `updated_at`, `session_kind`, …) and `chat_history.jsonl` (`system` / `user` / `reasoning` / `assistant` / `tool_result`); `updates.jsonl` is used as a transcript fallback when `chat_history.jsonl` is absent or empty
- **2.0 agent-host history:** `~/.grok/agent-host{,-daemon}/sessions/<session-id>/` with `meta.json` (`sessionId`, `origin`, `createdAtMs`, `updatedAtMs`, `title`, `isArchived`, `workspacePaths`, `latestRootBlobIdHex`) and `session.sqlite` (tables `ItemTable` + `cursorDiskKV`; blobs are stored at `agentKv:blob:<sha256>`). Message order comes from the protobuf root blob (`latestRootBlobIdHex`, field 1 = ordered message blob hashes), falling back to blob write order; manifests are also read from `ItemTable['agentHost:sessionManifest']`
- **Transcripts:** `~/.grok/agent-host{,-daemon}/projects/<project>/agent-transcripts/<session-id>/<session-id>.jsonl` (flat `<session-id>.jsonl` is also scanned) for sessions without a SQLite store; `subagents/` transcript files are never listed as separate sessions
- **Titles:** 1.x `generated_title` (manual rename keeps `title_is_manual`) → `session_summary` → first real user prompt; 2.0 `grok-manual-title` → `meta.json` `title` → first real user prompt → short session ID
- **Project path:** 1.x `summary.json` `info.cwd` → `.cwd` sidecar → `<user_info>` `Workspace Path:` → decoded percent-encoded folder name; 2.0 `meta.json` `workspacePaths[0]` → root blob cwd / `file://` workspace URI → `<user_info>` `Workspace Path:` (transcript-only sessions without a recorded path appear under Unknown project)
- **Transcript:** user text inside `<user_query>` (synthetic `synthetic_reason` records and injected `<user_info>`, `<system_reminder>`, `<attached_files>`, `[Previous conversation summary]`, … wrappers are skipped), assistant text, reasoning (`reasoning.summary` / AI SDK `reasoning` blocks), tool calls and tool results paired by call ID (`arguments` stored as a JSON string in `chat_history`) or `toolCallId` (agent-host blobs); `updates.jsonl` chunks (`user_message_chunk`, `agent_thought_chunk`, `agent_message_chunk`, `tool_call`, `tool_call_update`) rebuild the transcript when `chat_history.jsonl` is unavailable
- **Filtering and de-duplication:** 1.x `session_kind` starting with `subagent` is skipped; 2.0 sessions marked `isArchived: true`, empty sessions (empty root hash), and subagent sessions (linked via `subagents/*.jsonl` transcripts or `agent-host/data.sqlite` `subagentChild` records) are hidden. A session present in several layouts is listed once (newest copy wins; store preferred over transcript)
- **Resume:** `grok --resume <session-id>`
- **New session:** `grok [prompt]`
- **Config:** `~/.grok/config.toml`, `~/.grok/sandbox.toml`; project `.grok/config.toml`, `.grok/sandbox.toml`
- **Environment:** `GROK_HOME` is honored (default `~/.grok`); `cliAgents.grok.dataDir` overrides the Grok home directory (containing `sessions/`, `agent-host/` and `config.toml`); `cliAgents.grok.binaryPath` defaults to `grok`.
- **Limitation:** 2.0 `session.sqlite` parsing requires `node:sqlite`; without it, 2.0 sessions are still listed from `meta.json` and transcripts fall back to `agent-transcripts` JSONL when present. Subagent detection for 2.0 relies on transcript and `data.sqlite` heuristics; Grok's closed protobuf/SQLite layout may change with CLI releases.

#### OpenClaude CLI

A community, Claude Code-compatible CLI with its own `~/.openclaude` namespace. It stores transcripts using the same project/session JSONL layout as Claude Code, so the adapter can reuse the Claude-family reader while keeping OpenClaude sessions completely separate from `~/.claude`.

- **Good for:** OpenClaude users who want Claude-style session history without mixing it with Claude Code.
- **History:** `~/.openclaude/projects/<encoded-project-path>/<session-id>.jsonl`
- **Index:** `~/.openclaude/history.jsonl` when present
- **Resume:** `openclaude --resume <session-id>`
- **Config:** `~/.openclaude/settings.json`, `settings.local.json`; project `.openclaude/settings.json`, `.openclaude/settings.local.json`, `.mcp.json`
- **Environment:** `OPENCLAUDE_CONFIG_DIR` is honored; `cliAgents.openclaude.projectsDir` can point at a custom projects folder.

#### OpenCode CLI

OpenCode is an open-source terminal coding agent that stores sessions in a local SQLite database and, in older releases, in JSON files under `storage/`. The adapter supports both current v2 tables (`session_v2`, `session_message`, `session_part`), v1 tables (`session`, `message`, `part`) and the legacy JSON file store.

- **Good for:** OpenCode users who want their session history in the same sidebar, transcript viewer and resume flow as the other agents.
- **History:** `~/.local/share/opencode/opencode.db` (or `$XDG_DATA_HOME/opencode/opencode.db`); legacy `~/.local/share/opencode/storage/session|message|part/**/*.json`
- **Database override:** `$OPENCODE_DB` or the `cliAgents.opencode.dataDir` setting (a path ending in `.db` is treated as the database file)
- **Titles:** session title → first user message → short session ID
- **Project path:** session `directory` (or `path` when `directory` is empty)
- **Transcript:** user text and file/image attachments, assistant text, reasoning, tool calls and results (including error states), shell messages, and compaction summaries; subagent sessions with `parent_id` are hidden
- **Forks:** v2 `fork_session_id` is shown as `Fork` / `Forked from`; older v1 forks do not store a parent pointer and appear as independent sessions
- **Move / copy:** updates `directory`, `path` (`''` at project root) and `project_id` in v2/v1 SQLite (or moves the legacy JSON session file), moving subagent sessions with the root. Copy creates a new `ses_*` session and fresh `msg_*` / `prt_*` IDs. The target project ID is reused from `project` / `project_directory` / existing sessions when known; otherwise v2 uses `sha1("directory:" + path)` and v1 uses `.git/opencode` or the root commit SHA.
- **Resume:** `opencode --session <session-id>`
- **New session:** `opencode`, with `--prompt <text>` when an initial prompt is provided
- **Config:** `~/.config/opencode/opencode.json`, `opencode.jsonc`, `tui.json`; project `opencode.json`, `opencode.jsonc`
- **Environment:** `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `OPENCODE_DB` and `OPENCODE_CONFIG_DIR` are honored. OpenCode uses XDG-style paths on Windows too (`~/.local/share/opencode`, `~/.config/opencode`).

#### Qoder CLI (Alibaba)

Alibaba's Qoder coding CLI. Its CLI transcripts follow the Claude Code JSONL schema, which gives Qoder the same searchable tree and transcript experience as Claude Code. The adapter also recognizes the China edition's data directory.

- **Good for:** Qoder users who want to browse and resume sessions across both the international and China editions.
- **History:** `~/.qoder/projects/<encoded-project-path>/<session-id>.jsonl`
- **China edition:** `~/.qoder-cn/projects` is detected automatically
- **Resume:** `qoder -r <session-id>`
- **Config:** `~/.qoder/settings.json`, `settings.local.json`; project `.qoder/settings.json`, `.qoder/settings.local.json`, `.mcp.json`
- **Environment:** `QODER_CONFIG_DIR` is honored.

#### Kimi Code CLI (Moonshot AI)

Moonshot AI's Kimi Code CLI. Sessions are indexed in `session_index.jsonl`, metadata lives in `state.json`, and the transcript is an event-sourced `wire.jsonl` stream. The adapter folds streamed content parts into readable messages and also scans legacy `~/.kimi` data when present.

- **Good for:** Kimi Code users who want a readable conversation view instead of decoding wire events.
- **History:** `~/.kimi-code/sessions/<workspace>/<session-id>/agents/main/wire.jsonl`
- **Index / metadata:** `~/.kimi-code/session_index.jsonl`, `state.json`
- **Legacy:** `~/.kimi/sessions/**` is scanned when present
- **Forks:** `state.json` → `forkedFrom` marks explicit `/fork` copies with a `Fork` label; the source and fork stay visible as independent sessions.
- **Resume:** `kimi --session <session-id>`
- **Config:** `~/.kimi-code/config.toml`, `tui.toml`
- **Environment:** `KIMI_CODE_HOME` is honored.

#### MiniMax Code CLI (MiniMax)

MiniMax Code (`mcode`, npm `@minimax-ai/code`) keeps a SQLite session catalog under `~/.minimax/v2/sqlite/runtime-state.sqlite` and date-sharded transcripts under `~/.minimax/v2/sessions/YYYY/MM/DD/<session>/`. The adapter reads the catalog for workspace and title metadata, filters internal and subagent sessions, and falls back to scanning session directories when `node:sqlite` is unavailable.

- **Good for:** MiniMax Code users who want project-aware history, readable tool timelines and one-click resume by session ID.
- **History:** `~/.minimax/v2/sessions/YYYY/MM/DD/<session>/messages.jsonl` (beside `manifest.json`)
- **Index:** `~/.minimax/v2/sqlite/runtime-state.sqlite` → `local_runtime_sessions` (read-only when the extension host exposes `node:sqlite`)
- **Titles:** catalog `title` → first user prompt → short session ID
- **Project path:** catalog `workspace_dir` → `project_workspace_dir`
- **Transcript:** `user`, `assistant` (text, thinking, `toolCall`) and `toolResult` messages; compaction summaries and injected `<system-reminder>` wrappers are handled
- **Filtering:** hidden, task/subagent, `peek`, `cron` and `channel` sessions are skipped
- **Resume:** `mcode --session <session-id>`
- **New session:** `mcode [prompt]`
- **Config:** `~/.minimax/config.yaml`, `mcp.json`, `hooks.json`
- **Environment:** `MINIMAX_DATA_DIR` (legacy `MAVIS_DATA_DIR`) is honored; `cliAgents.minimax.dataDir` can point at a relocated data directory.

#### TRAE CLI (ByteDance)

TRAE CLI 2.0 ships as `traex`, a Codex-compatible rollout-based CLI. The adapter reads its date-based rollouts, archived sessions, user prompts, agent messages, tool calls and `history_mutation` records.

- **Good for:** TRAE CLI users who want the same session tree and transcript experience as Codex.
- **History:** `~/.trae/cli/sessions/YYYY/MM/DD/rollout-*.jsonl`; archived sessions under `archived_sessions/`
- **Titles:** first user prompt → short session ID
- **Forks and segments:** copied `forked_from_id` chains merge into the latest child (`Merged N segments`); resumed sessions split into `rollout-*-<session-id>_<turn-id>.jsonl` segments with the same session ID are read together, and delete removes every segment.
- **Resume:** `traex resume <session-id>`
- **Config:** `~/.trae/cli/config.toml`, `hooks.json`
- **Environment:** `TRAECLI_HOME` and `TRAE_HOME` are honored.
- **Limitation:** compressed `.jsonl.zst` rollouts are not decoded; the session can still be resumed in a terminal.

### Requirements

- VS Code **1.93** or newer
- One or more supported CLIs installed and used at least once. Agents without a local config/data directory are hidden instead of showing an empty branch.
- The CLI's data directory must be readable by VS Code (local, Remote SSH, WSL, or Dev Container — whatever extension host owns the files)
- Shell integration is recommended for the most reliable terminal resume; a text fallback is used when unavailable

### Install

**From the Marketplace** — search for **CLI Agent Sessions** in the Extensions view, or run:

```bash
code --install-extension thinkdream.cli-agent-sessions
```

**From a VSIX**

```bash
code --install-extension cli-agent-sessions-0.5.7.vsix
```

**From source**

```bash
pnpm install
pnpm package
code --install-extension cli-agent-sessions-0.5.7.vsix
```

### Quick start

1. Click the **CLI Agent Sessions** icon in the Activity Bar. If the current workspace has session history, its project is expanded and listed first automatically.
2. Expand an installed agent, then a project.
3. Click a session to read its transcript; hover it and click **▶** to resume in a terminal. If the session's project is not open in the current window, VS Code opens it in a new window and resumes there. The terminal closes automatically when the agent exits. By default it opens as a new tab in the current editor group; change `cliAgents.terminal.openLocation` to use a right-side split or the bottom panel instead.
4. Use the search icon in the view title, or run the session search command from the Command Palette, to search all agents' sessions.

### Sidebar actions

| Node | Click | Hover action | Right-click |
|---|---|---|---|
| Agent | Expand | **+** launch a new session | New session, open config, open data directory, export/import history, refresh |
| Project | Expand | **folder** open project; **+** new session | Open in current/new window, project config, new session, export history, copy path, reveal |
| Session | Open transcript | **▶** resume in terminal; **preview** open transcript | Resume, transcript, open project, move/copy to another project, raw JSONL, copy ID, reveal, delete |
| Config file | Open config | — | Open, copy path |

### Commands

All commands are available from the Command Palette. The IDs below are stable and useful for keybindings via `keybindings.json`.

| Command ID | Action |
|---|---|
| `cliAgents.refresh` | Refresh the session tree |
| `cliAgents.searchSessions` | Search all sessions |
| `cliAgents.showCurrentProjectOnly` | Show only projects related to the current workspace |
| `cliAgents.showAllProjects` | Show all projects in the session tree |
| `cliAgents.newSession` | Launch a new agent session |
| `cliAgents.resumeSession` | Resume a session in the terminal |
| `cliAgents.openTranscript` | Open a session transcript |
| `cliAgents.deleteSession` | Delete a session (with confirmation) |
| `cliAgents.moveSessionToProject` | Move a Claude Code session to another project folder |
| `cliAgents.copySessionToProject` | Copy a Claude Code session to another project folder with a new ID |
| `cliAgents.exportProjectHistory` | Export a Claude Code project history to a ZIP archive |
| `cliAgents.importProjectHistory` | Import a Claude Code project history ZIP archive |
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
| `cliAgents.antigravity.binaryPath` | `agy` | Antigravity CLI command or absolute executable path |
| `cliAgents.antigravity.dataDir` | `""` | Override the Antigravity data directory (default `~/.gemini/antigravity-cli`) |
| `cliAgents.antigravity.extraArgs` | `[]` | Extra args when resuming/starting Antigravity |
| `cliAgents.copilot.binaryPath` | `copilot` | GitHub Copilot CLI command or absolute executable path |
| `cliAgents.copilot.dataDir` | `""` | Override the Copilot data directory (default `~/.copilot`) |
| `cliAgents.copilot.extraArgs` | `[]` | Extra args when resuming/starting Copilot |
| `cliAgents.openclaude.binaryPath` | `openclaude` | OpenClaude CLI command or absolute executable path |
| `cliAgents.openclaude.projectsDir` | `""` | Override the OpenClaude sessions directory (default `~/.openclaude/projects`) |
| `cliAgents.openclaude.extraArgs` | `[]` | Extra args when resuming/starting OpenClaude |
| `cliAgents.qoder.binaryPath` | `qoder` | Qoder CLI command or absolute executable path |
| `cliAgents.qoder.projectsDir` | `""` | Override the Qoder sessions directory (default `~/.qoder/projects`) |
| `cliAgents.qoder.extraArgs` | `[]` | Extra args when resuming/starting Qoder |
| `cliAgents.kimi.binaryPath` | `kimi` | Kimi Code CLI command or absolute executable path |
| `cliAgents.kimi.dataDir` | `""` | Override the Kimi Code data directory (default `~/.kimi-code`) |
| `cliAgents.kimi.extraArgs` | `[]` | Extra args when resuming/starting Kimi Code |
| `cliAgents.trae.binaryPath` | `traex` | TRAE CLI command or absolute executable path |
| `cliAgents.trae.dataDir` | `""` | Override the TRAE data directory (default `~/.trae/cli`) |
| `cliAgents.trae.extraArgs` | `[]` | Extra args when resuming/starting TRAE |
| `cliAgents.minimax.binaryPath` | `mcode` | MiniMax Code CLI command or absolute executable path |
| `cliAgents.minimax.dataDir` | `""` | Override the MiniMax Code data directory (default `~/.minimax`) |
| `cliAgents.minimax.extraArgs` | `[]` | Extra args when resuming/starting MiniMax Code |
| `cliAgents.opencode.binaryPath` | `opencode` | OpenCode CLI command or absolute executable path |
| `cliAgents.opencode.dataDir` | `""` | Override the OpenCode data directory (default `~/.local/share/opencode`; a `.db` path is treated as the database file) |
| `cliAgents.opencode.extraArgs` | `[]` | Extra args when resuming/starting OpenCode |
| `cliAgents.cursor.binaryPath` | `cursor-agent` | Cursor CLI command or absolute executable path (the unified installer also provides `agent`) |
| `cliAgents.cursor.dataDir` | `""` | Override the Cursor CLI data directory (default `~/.cursor`, or `$CURSOR_CONFIG_DIR`, or `$XDG_CONFIG_HOME/cursor`; contains `chats/` and `projects/`) |
| `cliAgents.cursor.extraArgs` | `[]` | Extra args when resuming/starting Cursor CLI |
| `cliAgents.grok.binaryPath` | `grok` | Grok CLI command or absolute executable path |
| `cliAgents.grok.dataDir` | `""` | Override the Grok home directory (default `~/.grok`, or `$GROK_HOME`; contains `sessions/`, `agent-host/` and `config.toml`) |
| `cliAgents.grok.extraArgs` | `[]` | Extra args when resuming/starting Grok CLI |
| `cliAgents.maxSessionsPerProject` | `50` | Sessions shown per project; search always covers everything |
| `cliAgents.workspace.autoExpand` | `true` | Pin and auto-expand the current workspace's session history |
| `cliAgents.openFolder.defaultTarget` | `newWindow` | `newWindow` or `currentWindow` for the primary open-folder command |
| `cliAgents.transcript.maxEvents` | `2000` | Maximum recent events rendered in the transcript view |
| `cliAgents.terminal.openLocation` | `editorActive` | Terminal placement: active editor group as a tab (`editorActive`), right-side editor split (`editorBeside`), or bottom panel (`panel`) |
| `cliAgents.terminal.closeOnAgentExit` | `true` | Close the agent terminal when the CLI process exits |
| `cliAgents.session.openProjectInNewWindow` | `true` | When the session's project is not in the current window, open it in a new window and resume there |
| `cliAgents.confirmDelete` | `true` | Show a confirmation before deleting a session |

### Privacy and safety

- **No network access, no telemetry, no local HTTP server.** The extension only reads and writes agent data on disk.
- Codex `auth.json` is never read. Claude credential files and other agents' credential stores are not touched.
- Config files are opened only when you explicitly ask for them.
- The transcript Webview disables raw HTML and replaces images with placeholders; a strict CSP blocks external resources.
- Deleting a session requires explicit confirmation by default. Claude deletion removes the transcript, subagent transcripts, and the `history.jsonl` index entry; Codex deletion removes the rollout and best-effort removes the `threads` row; OpenCode deletion removes the SQLite session/message/part rows (including subagent children) or the legacy JSON files.
- Export archives are written only to the location you choose. They contain complete transcripts and tool output, so treat them as sensitive files.
- Imported archives are validated (format, size, path traversal, decompressed size) before anything is written.
- Cross-window resume writes a short-lived request to the extension's global storage; it is atomically consumed once and removed.
- `extraArgs` can pass dangerous flags (for example, skipping permission prompts). Nothing is added by default.

### Known limitations

- The UI is localized for English and Simplified Chinese. Other display languages fall back to English.
- Agents whose config/data directory does not exist are intentionally hidden. If a CLI stores data in a non-default location, set its data-directory setting.
- Reading Codex's `state_*.sqlite` requires the extension host runtime to expose `node:sqlite`; otherwise the extension falls back to rollout JSONL scanning.
- Reading OpenCode's SQLite store also requires `node:sqlite`; when it is unavailable, only the legacy JSON `storage/` data can be listed. OpenCode v1 forks do not record a parent session ID, so they cannot be linked automatically.
- Reading Cursor CLI's chat store (`store.db`) also requires `node:sqlite`; without it only `~/.cursor/projects/**/agent-transcripts/**/*.jsonl` transcripts are listed. Transcript-only Cursor sessions have no tool results or thinking, and their project path is decoded from the encoded folder name when no `Workspace Path` is recorded. Legacy `.txt` / `.json` Cursor transcripts are not read, and Cursor's private blob format can change with CLI releases.
- Reading Grok CLI 2.0 agent-host stores (`session.sqlite`) also requires `node:sqlite`; without it, 2.0 sessions are listed from `meta.json` and read from `agent-transcripts` JSONL when present. Grok 1.x `chat_history.jsonl` has no per-message timestamps. Grok 2.0 subagent detection relies on `subagents/*.jsonl` transcripts and `data.sqlite` heuristics, and both Grok layouts are evolving internal formats that may need adapter updates after CLI releases.
- If Codex holds the database lock during deletion, the `threads` row may remain; the rollout file is still removed.
- Very large transcripts are streamed and capped at the most recent `cliAgents.transcript.maxEvents` events.
- Antigravity, Copilot, Cursor CLI, Grok CLI, Kimi Code, OpenCode and TRAE file formats are actively evolving. The readers accept both current and common legacy shapes, but a future CLI release may require an adapter update.
- MiniMax Code's local session format is not officially documented; the adapter targets the current v2 SQLite catalog and `messages.jsonl` layout and may need updates if that layout changes.
- TRAE compressed `.jsonl.zst` rollouts are not decoded by the extension; the session can still be resumed in the terminal.
- After you move a Claude project folder and rename its encoded project directory manually, the extension prefers whichever recorded path actually exists, so a normal refresh picks up the new location. If the path contains hyphens, decoding from the directory name is still ambiguous; the extension asks for a working directory before resuming when no recorded path exists.
- Move/copy session between projects supports Claude Code and OpenCode only. Project ZIP export/import supports Claude Code only. Codex, MiniMax and the other agents use different storage/index models, so they cannot be relocated or restored this way yet.
- Transfer and import rewrite transcripts and `history.jsonl`, but not the legacy `~/.claude.json` project history cache. Claude Code may keep showing the old project there until it refreshes its own state.
- A single project archive is limited to 512 MB (compressed and uncompressed) to keep memory use bounded.
- Scheduled runs and config editing are not included in this extension.

### Development

Requirements: Node.js 20+, pnpm 9+ (`corepack enable pnpm`).

```bash
pnpm install
pnpm typecheck    # TypeScript
pnpm check:l10n   # verify English/Chinese runtime and manifest strings
pnpm selftest     # synthetic fixtures for all adapters + read-only real data scan
pnpm smoke        # activate the extension with a mocked VS Code host
pnpm package      # type-check, validate l10n, bundle, and create the VSIX
```

Press `F5` in VS Code to launch the Extension Development Host.

```
src/
  extension.ts             activation, tree view, watchers, settings
  commands.ts              command handlers and argument coercion
  core/                    adapters contract, service, grouping, i18n, cross-window handoff, transfer/archive, utilities
  agents/                  Claude-family, Codex/TRAE, Antigravity, Copilot, Kimi, MiniMax and OpenCode adapters
  views/sessionsTree.ts    sidebar tree
  ui/                      terminal, actions, pickers, transcript Webview
  selftest.ts              headless adapter tests
  smoke.ts                 mocked-host activation and main-flow tests
l10n/                      runtime UI bundles (English default, zh-cn)
package.nls*.json          manifest localization (commands, view, settings)
```

Adding an agent: implement `AgentAdapter` (`src/core/types.ts`) and register it in `src/agents/index.ts`. The tree, search, resume and transcript UI are reused automatically.

### License

MIT. Bundled third-party notices are listed in `THIRD_PARTY_NOTICES.md`.

---

## 简体中文

### 为什么需要 CLI Agent Sessions？

Agent CLI 很好用，但历史会话散落在隐藏的 JSONL 文件和各项目目录里。CLI Agent Sessions 在 VS Code 侧边栏补上了缺失的会话管理能力：

- **历史会话树**：Agent → 项目 → 会话，按项目聚合、按最近活动排序
- **工作区感知**：当前打开的文件夹若有历史会话，对应项目会自动置顶并展开，直接显示当前项目的历史会话；手动折叠后会尊重你的选择
- **仅显示当前项目**：点击视图标题栏的筛选按钮，会话树只保留与当前工作区相关的项目；再次点击恢复全部项目
- **中英双语 UI**：自动跟随 VS Code 显示语言，支持 English / 简体中文
- **一键恢复**：进入会话所属项目目录并执行该 Agent 的原生恢复命令；类似 IntelliJ IDEA 的 **Agent Sessions**
- **自动跨窗口恢复**：会话项目不在当前窗口时，自动在新窗口打开项目并继续恢复会话
- **退出自动关闭终端**：Agent 进程退出后自动关闭对应终端，保持编辑器区域整洁
- **一键打开目录**：在当前窗口或新窗口打开会话所属项目
- **续接会话合并**：Claude Code 的 `continued-in` 链和 Codex/TRAE 的复制式 `forked_from_id` 链会合并为最新的单条记录并标记「已合并 N 段」；TRAE 同 ID 的分段 rollout 会合并读取；Kimi/Copilot 显式 fork 保持独立并标记「分支」
- **会话目录转移**：把 Claude Code 会话移动或复制到其他项目目录；复制会生成新的会话 ID
- **项目归档导入导出**：把项目下的 Claude Code 历史导出为 ZIP，在另一台机器导入时自动改写项目路径、会话 ID 与历史索引
- **会话详情**：用户/助手消息、思考过程、工具调用与工具结果的时间线，Markdown 渲染，可折叠
- **全文搜索**：按标题、项目路径、会话 ID 搜索；结果中可直接恢复、查看或打开目录
- **多 Agent 架构**：内置 Claude Code、Codex CLI、Antigravity CLI、GitHub Copilot CLI、Cursor CLI、Grok CLI、OpenClaude、OpenCode、Qoder、Kimi Code、MiniMax Code、TRAE 适配器；本机没有配置/数据目录的 Agent 不会显示
- **统一混合视图**：不同 Agent 各自成组，搜索、查看转录、打开目录和恢复会话的操作方式一致
- **本地隐私**：无 HTTP 服务、无遥测、无网络请求
- **自动刷新**：监听会话文件变化，树视图自动更新

```
Claude Code                         已安装 · 12 个会话
└─ my-app（当前工作区）             4 个会话 · 2 小时前
   ├─ 修复登录跳转                   5 分钟前
   ├─ 重构支付模块                   昨天
   └─ 显示其余 12 个会话…
Codex CLI                           已安装 · 3 个会话
Antigravity CLI                          已安装 · 2 个会话
配置文件                             1/2 已创建
```

### 像 IDEA Agent Sessions 一样恢复对话

1. 展开侧边栏中的历史会话树，找到目标对话
2. 悬停会话并点击 **▶**，或使用右键菜单「在终端恢复会话」
3. 如果会话项目不在当前窗口中，VS Code 会先在新窗口打开该项目并继续恢复；否则在当前窗口创建集成终端，工作目录设为项目目录并执行恢复命令
4. 对话从上次中断处继续
5. 退出 Agent 后对应终端自动关闭；可通过 `cliAgents.terminal.closeOnAgentExit` 保持终端

每个会话都记录了自己的项目目录。如果目录已被移动或删除，扩展会提示你选择替代工作目录，而不是静默失败。跨窗口恢复会在扩展全局存储中写入一次性交接请求，被新窗口认领后立即删除。

### 会话目录转移与导入导出

会话移动/复制目前支持 **Claude Code** 和 **OpenCode**。项目 ZIP 导入导出仍仅支持 **Claude Code**，因为 Codex 及其他 Agent 使用不同的存储/索引模型。

- **移动会话到其他项目**：Claude Code 会迁移转录、子代理文件和对应的 `history.jsonl` 条目，并把对话中记录的 `cwd` 改写为目标目录；OpenCode 会更新 SQLite（v2 `session_v2` 或 v1 `session`）中的会话目录、项目 ID 与相对路径，或移动旧版 JSON 会话文件，并一并移动子代理会话
- **复制会话到其他项目**：Claude Code 生成新的会话 ID，保留原会话，同时改写副本及其子代理文件中的 `cwd` 与 `sessionId`；OpenCode 生成新的 `ses_*` 会话及新的 message/part ID，更新目录与项目信息，原会话保持不变
- **导出项目历史**：从项目右键菜单或命令面板执行，生成包含 `manifest.json`、全部转录、子代理文件和相应历史索引的 ZIP
- **导入项目历史**：选择 ZIP 与本机目标项目目录，自动改写 `cwd`、`sessionId` 和历史索引条目；冲突时可生成新 ID 或跳过
- 目标项目目录不存在时，确认后会自动创建
- 单个项目归档上限为 512 MB（压缩与解压后）。归档包含完整对话与工具输出，请按敏感数据处理

### 支持的 CLI 一览

| CLI | 厂商/来源 | 会话位置 | 恢复命令 |
|---|---|---|---|
| Claude Code | Anthropic | `~/.claude/projects` | `claude --resume <会话ID>` |
| Codex CLI | OpenAI | `~/.codex/sessions` + `state_*.sqlite` | `codex resume <会话ID>` |
| Antigravity CLI | Google | `~/.gemini/antigravity-cli` | `agy --conversation <会话ID>` |
| GitHub Copilot CLI | GitHub | `~/.copilot/session-state` | `copilot --resume=<会话ID>` |
| Cursor CLI | Anysphere（Cursor） | `~/.cursor/chats` + `~/.cursor/projects` | `cursor-agent --resume <会话ID>` |
| Grok CLI | xAI | `~/.grok/sessions` + `~/.grok/agent-host` | `grok --resume <会话ID>` |
| OpenClaude CLI | 社区 | `~/.openclaude/projects` | `openclaude --resume <会话ID>` |
| OpenCode | OpenCode | `~/.local/share/opencode/opencode.db` 或 `storage/` | `opencode --session <会话ID>` |
| Qoder CLI | Alibaba | `~/.qoder/projects` | `qoder -r <会话ID>` |
| Kimi Code CLI | Moonshot AI | `~/.kimi-code/sessions` | `kimi --session <会话ID>` |
| MiniMax Code CLI | MiniMax | `~/.minimax/v2/sessions` | `mcode --session <会话ID>` |
| TRAE CLI | ByteDance | `~/.trae/cli/sessions` | `traex resume <会话ID>` |

### 功能详解

| 功能 | 具体能力 | 使用方式 |
|---|---|---|
| **统一会话树** | 按 Agent → 项目 → 会话组织，显示会话数、最后活动和提示词数量，并按最近活动排序。 | 打开 **CLI Agent Sessions** 视图。 |
| **工作区感知** | 当前打开的目录有历史会话时，对应 Agent/项目自动置顶并展开；手动折叠后保持折叠。 | 打开项目目录即可，无需配置。 |
| **仅显示当前项目** | 会话树只保留与当前工作区目录相关的项目；筛选状态按工作区保存。 | 点击视图标题栏的筛选按钮；再次点击恢复全部项目。 |
| **跨 Agent 搜索** | 按会话标题、项目路径、会话 ID、Agent 名称模糊搜索；结果中可直接恢复、查看转录或打开目录。 | 视图标题搜索图标，或命令 `CLI Agent Sessions: 搜索历史会话`。 |
| **终端恢复** | 在会话自己的项目目录创建终端，执行该 Agent 的原生恢复命令。如果项目不在当前窗口，会先在新窗口打开项目并在那里恢复。默认在当前编辑器组中以新标签页打开；也可切换为右侧分栏或底部终端面板；优先 Shell Integration，不可用时退回带引号转义的文本命令。 | 悬停会话点击 **▶**，或右键「在终端恢复会话」。 |
| **跨窗口恢复** | 会话项目不在当前窗口时，自动在新窗口打开该项目并继续恢复会话。 | 点击 **▶**；可通过 `cliAgents.session.openProjectInNewWindow` 关闭。 |
| **续接会话合并** | Claude Code 可能把同一对话续接到新的会话文件并写入 `continued-in`；Codex/TRAE 可能通过 `session_meta.forked_from_id` 生成复制式分支，TRAE 恢复会话还可能拆成 `rollout-*-<会话ID>_<轮次ID>.jsonl` 分段。关联链会合并为最新一条记录，标记「已合并 N 段」，恢复使用最新 ID；Kimi/Copilot 的显式 fork 保持独立并标记「分支」。 | 自动识别；会话树提示和转录页会列出被合并的旧会话 ID 或分支来源。 |
| **OpenCode 存储** | 读取 OpenCode v2 SQLite（`session_v2` / `session_message` / `session_part`）、v1 SQLite（`session` / `message` / `part`）以及旧版 `storage/**/*.json` 文件存储。展示用户文本与附件、助手文本、思考过程、工具调用与结果（含错误）、shell 消息和压缩摘要；默认隐藏 `parent_id` 子代理会话，v2 fork 会标记「分支」。 | 自动生效。 |
| **Cursor 存储** | 读取 Cursor CLI 聊天存储（`~/.cursor/chats/<工作区哈希>/<会话ID>/store.db`，SQLite 的 `blobs` + `meta`），按根 Blob（protobuf）中的消息顺序还原对话，缺失时回退到 Blob 写入顺序；没有聊天存储的会话读取 `~/.cursor/projects/<项目>/agent-transcripts/<会话ID>/<会话ID>.jsonl` 转录。展示用户提示（剥离 `<user_query>` 包装与注入上下文）、助手文本、思考过程、工具调用和工具结果；子代理与空会话会被隐藏。 | 自动生效。 |
| **Grok 存储** | 读取 Grok CLI 1.x 会话（`~/.grok/sessions/<percent 编码 cwd>/<会话ID>/`：`summary.json` + `chat_history.jsonl`，缺失时回退 `updates.jsonl`）与 Grok 2.0 agent-host 会话（`~/.grok/agent-host{,-daemon}/sessions/<会话ID>/`：`meta.json` + `session.sqlite`，按根 Blob（protobuf）中的消息顺序解析内容寻址 Blob，另扫描 `projects/*/agent-transcripts/**/*.jsonl` 作为无 SQLite 会话的回退转录）。展示用户提示、助手文本、思考过程、工具调用和工具结果；子代理、归档与空会话会被隐藏。 | 自动生效。 |
| **退出自动关闭** | Agent 进程退出后自动关闭对应终端，`/exit` 或 Ctrl+C 后不留下空终端。 | 设置 `cliAgents.terminal.closeOnAgentExit`（默认开启）。 |
| **终端位置** | 默认当前编辑器组（不自动分栏）；可选右侧编辑器分栏或底部集成终端面板。 | 设置 `cliAgents.terminal.openLocation`。 |
| **启动新会话** | 为指定 Agent 在当前或其他项目启动新对话，可填写可选的初始提示词。 | Agent/项目节点的 **+**，或新会话命令。 |
| **转录详情** | 以时间线展示用户/助手消息、思考过程、工具调用和工具结果，支持 Markdown 与可折叠工具详情；超大转录保留最近事件。 | 单击会话。 |
| **项目导航** | 在当前窗口或新窗口打开会话记录的项目，在系统文件管理器中显示，或复制项目路径。 | 项目右键菜单或悬停操作。 |
| **配置与数据入口** | 列出各 Agent 的用户级/项目级配置文件，打开数据目录；未创建的文件显示为「未创建」而不是报错。 | Agent/项目右键菜单。 |
| **安全删除** | 删除前确认，随后删除转录及该 Agent 对应的子代理/索引数据（能清理时）。 | 会话右键菜单 → 删除。 |
| **移动、复制与归档** | 移动/复制 Claude Code 或 OpenCode 会话，或将整个 Claude Code 项目历史导出为 ZIP 并在另一台机器导入。 | 会话/项目右键菜单或命令面板。 |
| **本地化与隐私** | English / 简体中文自动跟随 VS Code；无 HTTP 服务、无遥测、无网络请求；文件监听自动刷新。 | 自动生效。 |

### Agent 能力矩阵

| 能力 | Claude Code | Codex CLI | Antigravity CLI | Copilot CLI | Cursor CLI | Grok CLI | OpenClaude | OpenCode | Qoder CLI | Kimi Code | MiniMax Code | TRAE CLI |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| 浏览历史 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 终端恢复 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 新建会话 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 转录查看 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 搜索 / 工作区置顶 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 配置快捷入口 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 删除会话 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 移动 / 复制会话 | ✓ | — | — | — | — | — | — | ✓ | — | — | — | — |
| ZIP 导入 / 导出 | ✓ | — | — | — | — | — | — | — | — | — | — | — |
| SQLite 存储/索引 | — | ✓ | — | — | ✓ | ✓ | — | ✓ | — | — | ✓ | — |

### 各 Agent 详细介绍

#### Claude Code（Anthropic）

Anthropic 的终端编码 Agent，也是功能最完整的适配器：标题/索引解析最丰富，并且是唯一支持会话迁移和项目归档的 Agent。

- **适合：** 需要查找旧会话、按项目恢复，或迁移/备份历史的 Claude Code 用户。
- **转录：** `~/.claude/projects/<编码后的项目路径>/<会话ID>.jsonl`
- **索引：** `~/.claude/history.jsonl`；旧版 `~/.claude.json` → `projects[*].history`
- **标题：** `custom-title`（`/rename`）→ `ai-title` → `summary` → 历史索引首条提示 → 转录首条用户消息 → 最后一条提示 → 会话 ID 前缀
- **项目路径：** 转录首个 `cwd`（会话启动目录）→ 后续转录 `cwd` / 附件工作目录 → 历史索引 → 解码目录名
- **续接会话：** Claude Code 把同一对话续接到新的 JSONL 文件并在旧文件末尾写入 `continued-in` 时，同一项目目录内的续接链会合并到最新会话（显示「已合并 N 段」）。提示词数量与提示信息汇总整条链，恢复始终使用最新会话 ID，移动/删除按整条链处理。
- **恢复：** `claude --resume <会话ID>`
- **配置：** `~/.claude/settings.json`、`settings.local.json`；项目 `.claude/settings.json`、`.claude/settings.local.json`、`.mcp.json`
- **环境变量：** 支持 `CLAUDE_CONFIG_DIR`。

#### Codex CLI（OpenAI）

OpenAI 的终端编码 Agent。Codex 使用 SQLite `threads` 表做索引，同时按日期写入 rollout JSONL；扩展优先读取数据库，不可用时自动回退到 rollout 扫描。

- **适合：** 希望像 Claude Code 一样按项目浏览/恢复 Codex 会话的用户，包括较旧的 rollout。
- **索引：** `~/.codex/state_*.sqlite` 的 `threads` 表（扩展宿主支持 `node:sqlite` 时只读访问）
- **回退：** 递归扫描 `~/.codex/sessions/**/*.jsonl`
- **标题：** `name` → `title` → `first_user_message` → `preview` → rollout 首条用户消息
- **转录：** 自动去除 Codex 相邻的 `event_msg` / `response_item` 重复项
- **续接/fork 链：** 新 rollout 的 `session_meta.forked_from_id` 指向旧会话时（包括 `/resume` 误触发 fork 的情况），复制式 fork 会合并为最新子会话并标记「已合并 N 段」；恢复使用最新 ID，删除会清理整条链。通过 `history_base` 引用父历史的 fork 保持独立，避免丢失父会话转录。
- **恢复：** `codex resume <会话ID>`
- **配置：** `~/.codex/config.toml`、`config.json`；项目 `.codex/config.toml`、`.codex/config.json`
- **隐私：** 永不读取 `auth.json`。

#### Antigravity CLI（Google）

Google 的 Agent 编码 CLI（`agy`），是 Gemini CLI 的后继产品。Antigravity 为每个会话保存独立目录：`brain/<会话ID>/` 下是可回放的步骤转录，`history.jsonl` 记录提示词与工作区，`conversation_summaries.db` 保存标题索引。

- **适合：** 希望按项目浏览 Antigravity 历史、查看工具调用时间线，并按会话 ID 一键恢复的用户。
- **会话：** `~/.gemini/antigravity-cli/brain/<会话ID>/.system_generated/logs/transcript_full.jsonl`（缺失时回退到 `transcript.jsonl`）
- **索引/元数据：** `history.jsonl`、`cache/last_conversations.json`、`conversation_summaries.db`；工作区映射还会参考 `~/.gemini/config/projects/*.json` 与 CLI 日志
- **标题：** `conversation_summaries.db` 标题 → 首个 `<USER_REQUEST>` → 会话 ID 前缀
- **转录：** `USER_INPUT`、`PLANNER_RESPONSE`、思考内容、工具调用和工具结果步骤；自动剥离 `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>` 包装
- **恢复：** `agy --conversation <会话ID>`
- **配置：** `~/.gemini/antigravity-cli/settings.json`、`keybindings.json`、`mcp_config.json`
- **数据目录：** 可通过 `cliAgents.antigravity.dataDir` 指向迁移后的 `antigravity-cli` 目录
- **说明：** 存在桌面版 Antigravity 数据目录 `~/.gemini/antigravity` 时也会只读扫描
- **分支：** `/fork` 会把历史克隆到新会话 ID，但不会写入父会话关联，因此两个会话会作为独立条目展示，无法自动关联
- **旧版 Gemini CLI 数据：** 不读取旧的 `~/.gemini/tmp/<项目>/chats` 存储；本适配器面向 Antigravity CLI 格式
- **从 0.3.0 升级：** 将 `cliAgents.gemini.*` 设置替换为 `cliAgents.antigravity.*`，可执行文件改为 `agy`

#### GitHub Copilot CLI（GitHub）

GitHub 的终端 Copilot。新版会话是 `session-state` 下的追加式 JSONL 事件流，旁边有 `workspace.yaml` 元数据；适配器会过滤系统通知和常见的子代理提示流量，让转录更接近真实对话。

- **适合：** 希望不打开 JSON 事件日志就能查看 Copilot 历史、标题和工作区上下文的用户。
- **会话：** `~/.copilot/session-state/<会话ID>/events.jsonl`
- **元数据：** `workspace.yaml`（`name`、`cwd`、`updated_at` 等）
- **标题：** workspace `name` / `summary` → 首条用户消息 → 会话 ID 前缀
- **转录：** 用户/助手消息、reasoning、工具请求和工具结果
- **分支：** `/fork` 会复制历史到新会话并写入 `session.info`（`infoType: "fork"`）；扩展从其消息中解析父会话 ID，并标记「分支」，原会话保持可见
- **恢复：** `copilot --resume=<会话ID>`
- **配置：** `~/.copilot/config.json`、`mcp-config.json`；项目 `.github/copilot-instructions.md`
- **环境变量：** 支持 `COPILOT_HOME`。

#### Cursor CLI（Anysphere）

Cursor 的终端编码 Agent（`cursor-agent`，安装脚本同时提供 `agent` 命令）。CLI 把每个会话保存在 `~/.cursor/chats` 下独立的 SQLite 聊天存储中，较新的版本还会在 `~/.cursor/projects` 下写入 JSONL 转录。适配器优先读取聊天存储（字段最完整），没有存储时回退到 JSONL 转录，同一会话只显示一次。

- **适合：** 希望把 Cursor CLI 会话与其他 Agent 放在同一个侧边栏里、查看可读的工具时间线并按会话 ID 一键恢复的用户。
- **会话存储：** `~/.cursor/chats/<工作区哈希>/<会话ID>/store.db`（SQLite 的 `blobs` + `meta`，旁边是 `meta.json` 与 `prompt_history.json`）；转录位于 `~/.cursor/projects/<编码项目>/agent-transcripts/<会话ID>/<会话ID>.jsonl`（平铺的 `<会话ID>.jsonl` 也会扫描）
- **存储格式：** `blobs` 按内容寻址（`id = sha256(data)`），包含 JSON 消息与 protobuf 状态图；`meta` 表 `0` 行为 hex 编码（或明文）JSON，含 `agentId`、`latestRootBlobId`、`name`、`createdAt`、`workspacePath`、`lastUsedModel`。消息顺序取自根 Blob（`latestRootBlobId`）的 repeated field 1（消息 Blob ID 列表）；根 Blob 缺失时回退为按 `blobs` 写入顺序读取 JSON 消息。
- **标题：** `meta.json` 的 `title` → `meta` 表的 `name` → 首条真实用户提示 → 会话 ID 前缀
- **项目路径：** `meta.json` 的 `cwd` → `meta` 表的 `workspacePath` → 根 Blob 的 cwd / `file://` 工作区 URI → `<user_info>` 中的 `Workspace Path:` → 解码转录项目目录名
- **转录：** `<user_query>` 中的用户输入（跳过 `<user_info>`、`<timestamp>`、`<dynamic_tools>` 等注入上下文）、助手文本、思考过程（`reasoning` / `thinking`）、工具调用（`Read`、`Shell`、`StrReplace`、`Write` 等）以及按 `toolCallId` 关联的工具结果（仅聊天存储；JSONL 转录不含工具输出与思考过程）
- **过滤与去重：** `isSubagent: true` 或 `hasConversation: false` 的会话会被跳过，`subagents/` 下的子代理转录不作为独立会话列出；同一会话同时存在聊天存储与转录时优先使用聊天存储且只显示一次
- **恢复：** `cursor-agent --resume <会话ID>`
- **新建会话：** `cursor-agent [提示词]`
- **配置：** `~/.cursor/cli-config.json`、`~/.cursor/mcp.json`；项目 `.cursor/cli.json`、`.cursor/mcp.json`
- **环境变量：** 支持 `CURSOR_CONFIG_DIR` 与 `XDG_CONFIG_HOME`（`$XDG_CONFIG_HOME/cursor`）；`cliAgents.cursor.dataDir` 可覆盖 Cursor CLI 根目录（默认 `~/.cursor`，其下包含 `chats/` 与 `projects/`）。`cliAgents.cursor.binaryPath` 默认 `cursor-agent`；如果本机只有统一命令 `agent`，可改为 `agent`。
- **限制：** 不读取旧版 `.txt` / `.json` 转录；仅转录会话没有工具结果与思考内容。

#### Grok CLI（xAI）

xAI 的终端编码 Agent（`grok`，由 Cursor CLI 与 Grok CLI 统一升级而来）。Grok 有两套磁盘布局：1.x 的 `~/.grok/sessions` 与 2.0 的 “agent-host” 存储 `~/.grok/agent-host{,-daemon}/sessions/<会话ID>/`（内容寻址的 SQLite）。适配器同时读取两者并按会话 ID 去重合并，没有 SQLite 存储的会话回退到 `agent-host` 下的 JSONL 转录。

- **适合：** 希望在同一个侧边栏查看 Grok 1.x 与 2.0 会话、查看可读的工具时间线并按会话 ID 一键恢复的用户。
- **1.x 会话：** `~/.grok/sessions/<percent 编码 cwd>/<会话ID>/`，含 `summary.json`（`info.id`、`info.cwd`、`generated_title`、`session_summary`、`created_at`、`updated_at`、`session_kind` 等）与 `chat_history.jsonl`（`system` / `user` / `reasoning` / `assistant` / `tool_result`）；`chat_history.jsonl` 缺失或为空时回退解析 `updates.jsonl`
- **2.0 agent-host 会话：** `~/.grok/agent-host{,-daemon}/sessions/<会话ID>/`，含 `meta.json`（`sessionId`、`origin`、`createdAtMs`、`updatedAtMs`、`title`、`isArchived`、`workspacePaths`、`latestRootBlobIdHex`）与 `session.sqlite`（表 `ItemTable` + `cursorDiskKV`，Blob 以 `agentKv:blob:<sha256>` 存放）。消息顺序取自根 Blob（`latestRootBlobIdHex`，protobuf field 1 为消息 Blob 哈希列表），缺失时回退按 Blob 写入顺序；manifest 也可从 `ItemTable['agentHost:sessionManifest']` 读取
- **回退转录：** `~/.grok/agent-host{,-daemon}/projects/<项目>/agent-transcripts/<会话ID>/<会话ID>.jsonl`（平铺 `<会话ID>.jsonl` 也会扫描）用于没有 SQLite 存储的会话；`subagents/` 下的子代理转录不作为独立会话
- **标题：** 1.x `generated_title`（手动重命名时 `title_is_manual`）→ `session_summary` → 首条真实用户提示；2.0 `grok-manual-title` → `meta.json` 的 `title` → 首条真实用户提示 → 会话 ID 前缀
- **项目路径：** 1.x `summary.json` 的 `info.cwd` → `.cwd` sidecar → `<user_info>` 中的 `Workspace Path:` → 解码 percent 编码的目录名；2.0 `meta.json` 的 `workspacePaths[0]` → 根 Blob cwd / `file://` 工作区 URI → `<user_info>` 的 `Workspace Path:`（仅转录且没有记录路径的会话归入「未知项目」）
- **转录：** `<user_query>` 中的用户输入（跳过带 `synthetic_reason` 的合成记录以及 `<user_info>`、`<system_reminder>`、`<attached_files>`、`[Previous conversation summary]` 等注入包装）、助手文本、思考过程（`reasoning.summary` / AI SDK `reasoning` 块）、按调用 ID 关联的工具调用与工具结果（`chat_history` 中 `arguments` 为 JSON 字符串，agent-host Blob 使用 `toolCallId`）；`chat_history.jsonl` 不可用时由 `updates.jsonl` 的分片事件（`user_message_chunk`、`agent_thought_chunk`、`agent_message_chunk`、`tool_call`、`tool_call_update`）重建转录
- **过滤与去重：** 跳过 1.x `session_kind` 以 `subagent` 开头的会话；隐藏 2.0 中 `isArchived: true`、空会话（空根 Blob 哈希）以及子代理会话（通过 `subagents/*.jsonl` 转录或 `agent-host/data.sqlite` 的 `subagentChild` 记录识别）。同一会话出现在多种布局时只显示一次（取较新副本，存储优先于转录）
- **恢复：** `grok --resume <会话ID>`
- **新建会话：** `grok [提示词]`
- **配置：** `~/.grok/config.toml`、`~/.grok/sandbox.toml`；项目 `.grok/config.toml`、`.grok/sandbox.toml`
- **环境变量：** 支持 `GROK_HOME`（默认 `~/.grok`）；`cliAgents.grok.dataDir` 可覆盖 Grok 主目录（其下包含 `sessions/`、`agent-host/` 与 `config.toml`）；`cliAgents.grok.binaryPath` 默认 `grok`。
- **限制：** 解析 2.0 `session.sqlite` 依赖 `node:sqlite`；不可用时仍会从 `meta.json` 列出 2.0 会话，并在存在 `agent-transcripts` JSONL 时回退读取。2.0 子代理识别依赖转录与 `data.sqlite` 启发式；Grok 未公开的 protobuf/SQLite 格式可能随 CLI 版本变化。

#### OpenClaude CLI

一个社区维护、兼容 Claude Code 的 CLI，使用独立的 `~/.openclaude` 命名空间。它采用与 Claude Code 相同的项目/会话 JSONL 布局，因此复用 Claude 系读取逻辑，但 OpenClaude 会话与 `~/.claude` 完全隔离。

- **适合：** 希望使用 Claude 风格会话树，但不与 Claude Code 历史混在一起的 OpenClaude 用户。
- **会话：** `~/.openclaude/projects/<编码后的项目路径>/<会话ID>.jsonl`
- **索引：** 存在时读取 `~/.openclaude/history.jsonl`
- **恢复：** `openclaude --resume <会话ID>`
- **配置：** `~/.openclaude/settings.json`、`settings.local.json`；项目 `.openclaude/settings.json`、`.openclaude/settings.local.json`、`.mcp.json`
- **环境变量：** 支持 `OPENCLAUDE_CONFIG_DIR`；也可用 `cliAgents.openclaude.projectsDir` 指向自定义目录。

#### OpenCode CLI

OpenCode 是一个开源终端编码 Agent，当前版本把会话保存在本地 SQLite 数据库，旧版本使用 `storage/` 下的 JSON 文件。适配器同时兼容 v2 表（`session_v2`、`session_message`、`session_part`）、v1 表（`session`、`message`、`part`）以及旧版 JSON 文件存储。

- **适合：** 希望在同一侧边栏、转录详情和恢复流程中管理 OpenCode 历史的用户。
- **会话：** `~/.local/share/opencode/opencode.db`（或 `$XDG_DATA_HOME/opencode/opencode.db`）；旧版 `~/.local/share/opencode/storage/session|message|part/**/*.json`
- **数据库覆盖：** 支持 `$OPENCODE_DB` 或 `cliAgents.opencode.dataDir` 设置（以 `.db` 结尾时按数据库文件处理）
- **标题：** 会话标题 → 首条用户消息 → 会话 ID 前缀
- **项目路径：** 会话的 `directory`（为空时回退 `path`）
- **转录：** 用户文本与文件/图片附件、助手文本、思考过程、工具调用与结果（含错误状态）、shell 消息和压缩摘要；默认隐藏带 `parent_id` 的子代理会话
- **分支：** v2 的 `fork_session_id` 显示为「分支」/「分支自」；旧版 v1 fork 不保存父会话关联，会作为独立会话展示
- **移动/复制：** 更新 v2/v1 SQLite 中的 `directory`、`path`（项目根目录为 `''`）与 `project_id`，或移动旧版 JSON 会话文件；子代理会话随根会话一起移动。复制会生成新的 `ses_*` 会话及新的 `msg_*` / `prt_*` ID。目标项目 ID 优先复用 `project` / `project_directory` / 现有会话中的记录；否则 v2 使用 `sha1("directory:" + path)`，v1 使用 `.git/opencode` 或根提交 SHA
- **恢复：** `opencode --session <会话ID>`
- **新会话：** `opencode`，填写初始提示词时传入 `--prompt <文本>`
- **配置：** `~/.config/opencode/opencode.json`、`opencode.jsonc`、`tui.json`；项目 `opencode.json`、`opencode.jsonc`
- **环境变量：** 支持 `XDG_DATA_HOME`、`XDG_CONFIG_HOME`、`OPENCODE_DB`、`OPENCODE_CONFIG_DIR`。OpenCode 在 Windows 上也使用 XDG 风格路径（`~/.local/share/opencode`、`~/.config/opencode`）。

#### Qoder CLI（Alibaba）

Alibaba 的 Qoder 编码 CLI。其 CLI 转录遵循 Claude Code JSONL 结构，因此可以复用同样的搜索、项目分组和转录体验；适配器同时识别中国版数据目录。

- **适合：** 同时使用 Qoder 国际版/中国版，希望统一浏览和恢复会话的用户。
- **会话：** `~/.qoder/projects/<编码后的项目路径>/<会话ID>.jsonl`
- **中国版：** 自动识别 `~/.qoder-cn/projects`
- **恢复：** `qoder -r <会话ID>`
- **配置：** `~/.qoder/settings.json`、`settings.local.json`；项目 `.qoder/settings.json`、`.qoder/settings.local.json`、`.mcp.json`
- **环境变量：** 支持 `QODER_CONFIG_DIR`。

#### Kimi Code CLI（Moonshot AI）

Moonshot AI 的 Kimi Code CLI。会话通过 `session_index.jsonl` 建立索引，元数据在 `state.json`，转录是事件式的 `wire.jsonl` 流；适配器会把流式内容片段合并成可读消息，并在存在时扫描旧版 `~/.kimi` 数据。

- **适合：** 希望直接阅读 Kimi Code 对话，而不必解析 wire 事件的用户。
- **会话：** `~/.kimi-code/sessions/<工作区>/<会话ID>/agents/main/wire.jsonl`
- **索引/元数据：** `~/.kimi-code/session_index.jsonl`、`state.json`
- **旧版：** 存在时扫描 `~/.kimi/sessions/**`
- **分支：** `state.json` 的 `forkedFrom` 会为显式 `/fork` 副本显示「分支」标记；原会话与分支会话保持独立展示
- **恢复：** `kimi --session <会话ID>`
- **配置：** `~/.kimi-code/config.toml`、`tui.toml`
- **环境变量：** 支持 `KIMI_CODE_HOME`。

#### MiniMax Code CLI（MiniMax）

MiniMax Code（`mcode`，npm 包 `@minimax-ai/code`）使用 SQLite 会话索引 `~/.minimax/v2/sqlite/runtime-state.sqlite`，转录按日期存放在 `~/.minimax/v2/sessions/YYYY/MM/DD/<会话>/`。适配器从索引读取工作区与标题元数据，过滤内部会话与子代理会话，并在 `node:sqlite` 不可用时回退扫描会话目录。

- **适合：** 希望按项目浏览 MiniMax Code 历史、查看可读的工具时间线，并按会话 ID 一键恢复的用户。
- **会话：** `~/.minimax/v2/sessions/YYYY/MM/DD/<会话>/messages.jsonl`（与 `manifest.json` 同目录）
- **索引：** `~/.minimax/v2/sqlite/runtime-state.sqlite` → `local_runtime_sessions`（扩展宿主支持 `node:sqlite` 时只读访问）
- **标题：** 索引 `title` → 首条用户提示 → 会话 ID 前缀
- **项目路径：** 索引 `workspace_dir` → `project_workspace_dir`
- **转录：** `user`、`assistant`（文本、思考、`toolCall`）与 `toolResult` 消息；处理压缩摘要并剥离注入的 `<system-reminder>` 包装
- **过滤：** 跳过隐藏会话、任务/子代理会话以及 `peek`、`cron`、`channel` 会话
- **恢复：** `mcode --session <会话ID>`
- **新会话：** `mcode [提示词]`
- **配置：** `~/.minimax/config.yaml`、`mcp.json`、`hooks.json`
- **环境变量：** 支持 `MINIMAX_DATA_DIR`（旧版 `MAVIS_DATA_DIR`）；也可用 `cliAgents.minimax.dataDir` 指向迁移后的数据目录。

#### TRAE CLI（ByteDance）

TRAE CLI 2.0 以 `traex` 命令发布，是基于 Codex rollout 的 CLI。适配器读取按日期存储的 rollout、归档会话、用户提示、Agent 消息、工具调用和 `history_mutation` 记录。

- **适合：** 希望获得与 Codex 类似的会话树和转录体验的 TRAE CLI 用户。
- **会话：** `~/.trae/cli/sessions/YYYY/MM/DD/rollout-*.jsonl`；归档会话在 `archived_sessions/`
- **标题：** 首条用户提示 → 会话 ID 前缀
- **分支与分段：** 复制式 `forked_from_id` 链合并为最新子会话（「已合并 N 段」）；恢复会话产生的同 ID 分段文件 `rollout-*-<会话ID>_<轮次ID>.jsonl` 会按顺序合并读取，删除时一并移除所有分段
- **恢复：** `traex resume <会话ID>`
- **配置：** `~/.trae/cli/config.toml`、`hooks.json`
- **环境变量：** 支持 `TRAECLI_HOME`、`TRAE_HOME`
- **限制：** 压缩的 `.jsonl.zst` rollout 不解析；仍可在终端恢复该会话。

### 环境要求

- VS Code **1.93** 或更高版本
- 已安装并使用过任意一个受支持的 CLI；本机没有配置/数据目录的 Agent 会自动隐藏，不会显示空分组
- Agent 的数据目录必须可被 VS Code 扩展宿主读取（本地、Remote SSH、WSL、Dev Container 均可）
- 推荐启用终端 Shell Integration；不可用时自动退回文本方式

### 安装

**从 Marketplace 安装**：在扩展视图中搜索 **CLI Agent Sessions**，或执行：

```bash
code --install-extension thinkdream.cli-agent-sessions
```

**从 VSIX 安装**

```bash
code --install-extension cli-agent-sessions-0.5.7.vsix
```

**从源码构建**

```bash
pnpm install
pnpm package
code --install-extension cli-agent-sessions-0.5.7.vsix
```

### 快速开始

1. 点击活动栏中的 **CLI Agent Sessions** 图标。当前工作区若有会话历史，对应项目会自动展开并排在最前
2. 展开任意已安装的 Agent，再展开项目
3. 单击会话查看转录；悬停并点击 **▶** 在终端恢复。会话项目不在当前窗口时，VS Code 会自动在新窗口打开项目并继续恢复；Agent 退出后终端自动关闭。默认终端以新标签页出现在当前编辑器组；可通过 `cliAgents.terminal.openLocation` 改为右侧分栏或底部面板
4. 点击视图标题栏的搜索图标，或在命令面板执行 `CLI Agent Sessions: 搜索历史会话`，搜索全部 Agent 的会话

### 侧边栏操作

| 节点 | 单击 | 悬停操作 | 右键菜单 |
|---|---|---|---|
| Agent | 展开 | **+** 启动新会话 | 新会话、打开配置、打开数据目录、导入/导出历史、刷新 |
| 项目 | 展开 | **文件夹** 打开项目；**+** 启动新会话 | 当前/新窗口打开、项目配置、新会话、导出历史、复制路径、资源管理器显示 |
| 会话 | 打开转录 | **▶** 在终端恢复；**预览** 打开转录 | 恢复、查看、打开项目、移动/复制到其他项目、原始 JSONL、复制 ID、资源管理器显示、删除 |
| 配置文件 | 打开配置 | — | 打开、复制路径 |

### 命令

所有命令均可从命令面板执行。下列命令 ID 稳定，可用于 `keybindings.json` 自定义快捷键。

| 命令 ID | 功能 |
|---|---|
| `cliAgents.refresh` | 刷新会话树 |
| `cliAgents.searchSessions` | 搜索全部历史会话 |
| `cliAgents.showCurrentProjectOnly` | 仅显示当前工作区相关项目 |
| `cliAgents.showAllProjects` | 显示全部项目 |
| `cliAgents.newSession` | 启动新 Agent 会话 |
| `cliAgents.resumeSession` | 在终端恢复会话 |
| `cliAgents.openTranscript` | 查看会话转录 |
| `cliAgents.deleteSession` | 删除会话（需确认） |
| `cliAgents.moveSessionToProject` | 移动 Claude Code 会话到其他项目目录 |
| `cliAgents.copySessionToProject` | 复制 Claude Code 会话到其他项目目录并生成新 ID |
| `cliAgents.exportProjectHistory` | 导出 Claude Code 项目历史为 ZIP |
| `cliAgents.importProjectHistory` | 导入 Claude Code 项目历史 ZIP |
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
| `cliAgents.antigravity.binaryPath` | `agy` | Antigravity CLI 命令或绝对可执行文件路径 |
| `cliAgents.antigravity.dataDir` | `""` | 覆盖 Antigravity 数据目录（默认 `~/.gemini/antigravity-cli`） |
| `cliAgents.antigravity.extraArgs` | `[]` | 恢复/启动 Antigravity 时追加参数 |
| `cliAgents.copilot.binaryPath` | `copilot` | GitHub Copilot CLI 命令或绝对可执行文件路径 |
| `cliAgents.copilot.dataDir` | `""` | 覆盖 Copilot 数据目录（默认 `~/.copilot`） |
| `cliAgents.copilot.extraArgs` | `[]` | 恢复/启动 Copilot 时追加参数 |
| `cliAgents.openclaude.binaryPath` | `openclaude` | OpenClaude CLI 命令或绝对可执行文件路径 |
| `cliAgents.openclaude.projectsDir` | `""` | 覆盖 OpenClaude 会话目录（默认 `~/.openclaude/projects`） |
| `cliAgents.openclaude.extraArgs` | `[]` | 恢复/启动 OpenClaude 时追加参数 |
| `cliAgents.qoder.binaryPath` | `qoder` | Qoder CLI 命令或绝对可执行文件路径 |
| `cliAgents.qoder.projectsDir` | `""` | 覆盖 Qoder 会话目录（默认 `~/.qoder/projects`） |
| `cliAgents.qoder.extraArgs` | `[]` | 恢复/启动 Qoder 时追加参数 |
| `cliAgents.kimi.binaryPath` | `kimi` | Kimi Code CLI 命令或绝对可执行文件路径 |
| `cliAgents.kimi.dataDir` | `""` | 覆盖 Kimi Code 数据目录（默认 `~/.kimi-code`） |
| `cliAgents.kimi.extraArgs` | `[]` | 恢复/启动 Kimi Code 时追加参数 |
| `cliAgents.trae.binaryPath` | `traex` | TRAE CLI 命令或绝对可执行文件路径 |
| `cliAgents.trae.dataDir` | `""` | 覆盖 TRAE 数据目录（默认 `~/.trae/cli`） |
| `cliAgents.trae.extraArgs` | `[]` | 恢复/启动 TRAE 时追加参数 |
| `cliAgents.minimax.binaryPath` | `mcode` | MiniMax Code CLI 命令或绝对可执行文件路径 |
| `cliAgents.minimax.dataDir` | `""` | 覆盖 MiniMax Code 数据目录（默认 `~/.minimax`） |
| `cliAgents.minimax.extraArgs` | `[]` | 恢复/启动 MiniMax Code 时追加参数 |
| `cliAgents.opencode.binaryPath` | `opencode` | OpenCode CLI 命令或绝对可执行文件路径 |
| `cliAgents.opencode.dataDir` | `""` | 覆盖 OpenCode 数据目录（默认 `~/.local/share/opencode`；以 `.db` 结尾时按数据库文件处理） |
| `cliAgents.opencode.extraArgs` | `[]` | 恢复/启动 OpenCode 时追加参数 |
| `cliAgents.cursor.binaryPath` | `cursor-agent` | Cursor CLI 命令或绝对可执行文件路径（统一安装脚本同时提供 `agent`） |
| `cliAgents.cursor.dataDir` | `""` | 覆盖 Cursor CLI 数据目录（默认 `~/.cursor`，或 `$CURSOR_CONFIG_DIR`、`$XDG_CONFIG_HOME/cursor`；目录下包含 `chats/` 与 `projects/`） |
| `cliAgents.cursor.extraArgs` | `[]` | 恢复/启动 Cursor CLI 时追加参数 |
| `cliAgents.grok.binaryPath` | `grok` | Grok CLI 命令或绝对可执行文件路径 |
| `cliAgents.grok.dataDir` | `""` | 覆盖 Grok 主目录（默认 `~/.grok`，或 `$GROK_HOME`；其下包含 `sessions/`、`agent-host/` 与 `config.toml`） |
| `cliAgents.grok.extraArgs` | `[]` | 恢复/启动 Grok CLI 时追加参数 |
| `cliAgents.maxSessionsPerProject` | `50` | 每个项目展示的会话数；搜索始终覆盖全部 |
| `cliAgents.workspace.autoExpand` | `true` | 当前工作区的历史项目置顶并自动展开 |
| `cliAgents.openFolder.defaultTarget` | `newWindow` | 主「打开项目目录」命令的行为：`newWindow` / `currentWindow` |
| `cliAgents.transcript.maxEvents` | `2000` | 会话详情最多渲染的最近事件数 |
| `cliAgents.terminal.openLocation` | `editorActive` | 终端位置：当前编辑器组新标签页（`editorActive`）、右侧编辑器分栏（`editorBeside`）、底部面板（`panel`） |
| `cliAgents.terminal.closeOnAgentExit` | `true` | Agent 进程退出后自动关闭对应终端 |
| `cliAgents.session.openProjectInNewWindow` | `true` | 会话项目不在当前窗口时，在新窗口打开项目并在那里恢复 |
| `cliAgents.confirmDelete` | `true` | 删除会话前是否确认 |

### 隐私与安全

- **无网络访问、无遥测、无本地 HTTP 服务**，扩展只读写磁盘上的 Agent 数据
- 永不读取 Codex `auth.json`，不触碰 Claude 及其他 Agent 的凭据文件
- 仅在你主动操作时打开配置文件
- 转录 Webview 禁用原始 HTML、图片替换为占位文本，严格 CSP 阻止外部资源
- 默认删除前需要确认：Claude 会删除转录、子代理转录和 `history.jsonl` 索引；Codex 会删除 rollout，并尽力删除 `threads` 行；OpenCode 会删除 SQLite 中的 session/message/part 记录（含子代理子会话）或旧版 JSON 文件
- 导出归档只会写入你选择的位置；归档包含完整对话和工具输出，请按敏感文件处理
- 导入归档会在写入前校验格式、大小、路径穿越与解压后体积
- 跨窗口恢复仅在扩展全局存储中写入短期交接请求，被认领一次后立即删除
- `extraArgs` 可传入危险参数（例如跳过权限确认），扩展默认不添加任何额外参数

### 已知限制

- UI 已支持 English / 简体中文，其他显示语言回退为英文
- 本机没有配置/数据目录的 Agent 会被隐藏；若 CLI 使用了非默认目录，请设置对应的数据目录项
- 读取 Codex `state_*.sqlite` 依赖扩展宿主暴露 `node:sqlite`；不可用时回退到 rollout JSONL 扫描
- 读取 OpenCode SQLite 同样依赖 `node:sqlite`；不可用时只能列出旧版 JSON `storage/` 中的会话。OpenCode v1 的 fork 不记录父会话 ID，无法自动关联
- 读取 Cursor CLI 聊天存储（`store.db`）同样依赖 `node:sqlite`；不可用时只列出 `~/.cursor/projects/**/agent-transcripts/**/*.jsonl` 转录。仅转录的 Cursor 会话不含工具结果与思考过程，未记录 `Workspace Path` 时项目路径由编码后的目录名解码得到；旧版 `.txt` / `.json` 转录不读取，Cursor 未公开的 Blob 格式也可能随 CLI 版本变化
- 读取 Grok CLI 2.0 agent-host 存储（`session.sqlite`）同样依赖 `node:sqlite`；不可用时 2.0 会话仍从 `meta.json` 列出，并在存在 `agent-transcripts` JSONL 时回退读取。Grok 1.x `chat_history.jsonl` 没有逐条消息时间戳；2.0 子代理识别依赖 `subagents/*.jsonl` 转录与 `data.sqlite` 启发式；两套 Grok 布局均为演进中的内部格式，CLI 升级后可能需要更新适配器
- 删除 Codex 会话时若数据库被占用，`threads` 行可能残留；rollout 文件仍会被删除
- 超大转录会完整流式读取，但详情页只渲染最近 `cliAgents.transcript.maxEvents` 条事件
- Antigravity、Copilot、Cursor CLI、Grok CLI、Kimi Code、OpenCode、TRAE 的本地格式仍在演进；当前解析兼容常见的新旧结构，但未来 CLI 版本可能需要更新适配器
- MiniMax Code 的本地会话格式没有官方文档；适配器面向当前 v2 SQLite 索引与 `messages.jsonl` 布局，格式变化时可能需要更新
- TRAE 的压缩 `.jsonl.zst` rollout 不解析；仍可在终端恢复该会话
- 手动移动 Claude 项目目录并重命名编码目录后，扩展会优先使用实际存在的路径，刷新即可识别新位置；但路径含连字符时，编码目录名的解码仍有歧义，所有候选路径都不存在时会提示选择工作目录
- 会话移动/复制目前仅支持 Claude Code 和 OpenCode；项目 ZIP 导入导出仍仅支持 Claude Code。Codex、MiniMax 及其他 Agent 的存储/索引模型不同，暂不支持通过这种方式迁移或恢复
- 转移与导入会改写转录和 `history.jsonl`，但不会改写旧版 `~/.claude.json` 中的项目历史缓存；Claude Code 自身刷新状态前可能仍显示旧项目
- 单个项目归档限制为 512 MB（压缩与解压后），以控制内存占用
- 定时执行、配置编辑暂未包含

### 开发

需要 Node.js 20+、pnpm 9+（`corepack enable pnpm`）。

```bash
pnpm install
pnpm typecheck    # TypeScript 检查
pnpm check:l10n   # 校验中英文运行时与清单文案是否完整
pnpm selftest     # 构造全部适配器临时数据并只读扫描本机真实数据
pnpm smoke        # 用 mock 的 VS Code 宿主激活扩展，验证主链路与中英文切换
pnpm package      # 类型检查、l10n 校验、打包并生成 VSIX
```

在 VS Code 中按 `F5` 启动扩展开发宿主。

```
src/
  extension.ts             激活、树视图、文件监听、配置变更
  commands.ts              命令处理与参数归一化
  core/                    适配器契约、服务、项目聚合、i18n、跨窗口交接、转移与归档、通用工具
  agents/                  Claude 系、Codex/TRAE、Antigravity、Copilot、Kimi、MiniMax、OpenCode 适配器
  views/sessionsTree.ts    侧边栏树
  ui/                      终端执行、动作、选择器、转录 Webview
  selftest.ts              无界面适配器测试
  smoke.ts                 mock 宿主激活与主链路测试
l10n/                      运行时 UI 翻译（默认英文、zh-cn 中文）
package.nls*.json          清单本地化（命令、视图、设置）
```

新增 Agent：实现 `AgentAdapter`（`src/core/types.ts`），在 `src/agents/index.ts` 注册即可；树视图、搜索、终端恢复和转录详情页会自动复用。

### License

MIT。随扩展打包的第三方许可声明见 `THIRD_PARTY_NOTICES.md`。
