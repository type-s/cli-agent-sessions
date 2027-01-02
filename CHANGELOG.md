# Changelog

## 0.5.7

- 新增 **Grok CLI**（`grok`，xAI，由 Cursor CLI 升级统一而来）适配器，保留原 Cursor CLI 适配器以兼容遗留 `~/.cursor` 数据
- 支持 Grok 1.x 经典会话：`~/.grok/sessions/<percent 编码 cwd>/<会话ID>/` 下的 `summary.json` 与 `chat_history.jsonl`（`system` / `user` / `reasoning` / `assistant` 含 `tool_calls` / `tool_result`）
  - 解析 `user` 内容块与 `<user_query>` 包装，跳过带 `synthetic_reason` 的合成记录及 `<user_info>` 等注入上下文；助手 `tool_calls[].arguments` JSON 字符串自动解析格式化；工具结果按 `tool_call_id` 关联名称并标记错误
  - `chat_history.jsonl` 缺失或为空时回退解析 `updates.jsonl` 的 ACP 事件（`user_message_chunk`、`agent_thought_chunk`、`agent_message_chunk`、`tool_call`、`tool_call_update`）
  - 标题：`generated_title`（`title_is_manual` → `custom`）→ `session_summary` → 首条真实用户提示 → 会话 ID；项目路径：`info.cwd` → `.cwd` sidecar → `<user_info>` 的 `Workspace Path:` → 解码 percent 编码目录名；过滤 `session_kind` 以 `subagent` 开头的会话
- 支持 Grok 2.0 agent-host 会话（`~/.grok/agent-host{,-daemon}/sessions/<会话ID>/`，SQLite `ItemTable` + `cursorDiskKV` 内容寻址 Blob）
  - 按 `meta.json` / `ItemTable['agentHost:sessionManifest']` 的 `latestRootBlobIdHex` 读取 protobuf 根 Blob，按 field 1 的消息 Blob 哈希顺序还原对话（缺失时回退按 `cursorDiskKV` 写入顺序）
  - 支持 `meta.json`（`sessionId` / `origin` / `createdAtMs` / `updatedAtMs` / `title` / `isArchived` / `workspacePaths` / `latestRootBlobIdHex`）、`grok-manual-title` 与 `grok-last-active-at`；隐藏归档会话与空根 Blob 会话
  - 通过 `subagents/*.jsonl` 转录与 `data.sqlite` 的 `subagentChild` 记录识别并隐藏子代理会话
- 支持 `~/.grok/agent-host{,-daemon}/projects/*/agent-transcripts/<会话ID>/<会话ID>.jsonl`（含平铺布局）作为无 SQLite 存储会话的回退转录；同一会话只显示一次（取较新副本，存储优先）
- 支持配置入口 `~/.grok/config.toml`、`~/.grok/sandbox.toml` 及项目 `.grok/config.toml`、`.grok/sandbox.toml`；支持 `GROK_HOME`、`cliAgents.grok.dataDir` 覆盖与默认 `~/.grok`
- 支持 `grok --resume <会话ID>` 恢复与 `grok [提示词]` 新建会话；删除会话时清理经典会话目录、agent-host 会话目录及同 ID 转录副本（含 `subagents/`）；文件监听覆盖 1.x 与 2.0 存储及转录
- 新增 `cliAgents.grok.binaryPath`、`cliAgents.grok.dataDir`、`cliAgents.grok.extraArgs` 设置及中英文说明
- 补充 Grok 1.x（`chat_history` 与 `updates` 回退）、2.0 agent-host 存储与 JSONL 转录、过滤/去重、命令构造与删除的自检用例，README、中英文文案同步更新

## 0.5.6

- 新增 **Cursor CLI**（`cursor-agent`）适配器
- 读取 `~/.cursor/chats/<工作区哈希>/<会话ID>/store.db`（SQLite `blobs` + `meta`）与同目录 `meta.json`、`prompt_history.json`：按根 Blob（protobuf，`latestRootBlobId`）中的消息顺序还原对话，根 Blob 缺失时回退按 `blobs` 写入顺序读取 JSON 消息
- 解析聊天存储消息块：用户 `<user_query>`（剥离包装并跳过 `<user_info>`、`<timestamp>` 等注入上下文）、助手文本、思考过程（`reasoning` / `thinking`）、工具调用（`tool-call`）与工具结果（`tool-result`，按 `toolCallId` 关联工具名并标记错误）
- 兼容 `~/.cursor/projects/<编码项目>/agent-transcripts/<会话ID>/<会话ID>.jsonl`（含平铺 `<会话ID>.jsonl` 布局）转录作为回退数据源；同一会话同时存在聊天存储与转录时优先使用字段更完整的聊天存储且只显示一次，`subagents/` 子代理转录不作为独立会话
- 支持从 `meta.json`（`title` / `cwd` / `createdAtMs` / `updatedAtMs` / `hasConversation` / `isSubagent`）、`meta` 表（hex 或明文 JSON 的 `agentId` / `name` / `workspacePath` / `createdAt` / `latestRootBlobId`）、根 Blob（cwd、`file://` 工作区 URI、更新时间）及 `<user_info>` 的 `Workspace Path:` 解析标题、项目路径与时间；过滤子代理与无对话会话；项目目录名解码支持 Unix 与 Windows 盘符
- 支持数据目录解析：`cliAgents.cursor.dataDir` 覆盖、`CURSOR_CONFIG_DIR`、`XDG_CONFIG_HOME/cursor` 与默认 `~/.cursor`；配置入口支持 `~/.cursor/cli-config.json`、`~/.cursor/mcp.json` 及项目 `.cursor/cli.json`、`.cursor/mcp.json`
- 支持 `cursor-agent --resume <会话ID>` 恢复与 `cursor-agent [提示词]` 新建会话；删除会话时移除 `store.db` 所在会话目录并清理同 ID 的转录副本（含 `subagents/`）；文件监听覆盖聊天存储与转录目录
- 新增 `cliAgents.cursor.binaryPath`、`cliAgents.cursor.dataDir`、`cliAgents.cursor.extraArgs` 设置及中英文说明
- 补充 Cursor 聊天存储（根 Blob 顺序、回退顺序、子代理/空会话过滤、去重）与 JSONL 转录的自检用例，README、中英文文案同步更新
- 性能优化：缓存 CLI 可执行文件 PATH 查找结果（手动刷新、配置变更或新数据目录出现时立即失效），合并 Windows 扩展名探测的大小写变体；Agent 存在性（PATH 与数据目录）只在首次加载快照、手动刷新或配置变更时探测一次，后续自动刷新复用探测结果，仅重读已存在 Agent 的会话与配置；未安装且无数据的 Agent 不占用任何刷新开销；仅为实际存在的数据目录注册文件监听，避免支持的 Agent 数量增加后在未安装时产生额外 CPU 与内存开销

## 0.5.5

- 新增 **OpenCode CLI** 适配器（默认命令 `opencode`，恢复命令 `opencode --session <会话ID>`）
- 支持 OpenCode v2 SQLite 存储：`session_v2`、`session_message`、`session_part`，兼容内联 `content` 与外置 part 行
- 支持 OpenCode v1 SQLite 存储（`session` / `message` / `part`）与旧版 `storage/**` JSON 文件存储
- 解析用户文本与图片/文件附件、助手文本、思考过程、工具调用与结果（含错误与流式输入）、shell 消息、压缩摘要；默认隐藏 `parent_id` 子代理会话
- 支持 OpenCode v2 `fork_session_id` 分支标记；无标题会话回退首条用户消息作为标题
- 支持数据目录解析：`~/.local/share/opencode`、`XDG_DATA_HOME`、`OPENCODE_DB`、`.db` 路径覆盖；配置目录支持 `OPENCODE_CONFIG_DIR` 与 `XDG_CONFIG_HOME`
- 新增 `cliAgents.opencode.binaryPath`、`cliAgents.opencode.dataDir`、`cliAgents.opencode.extraArgs` 设置及中英文说明
- Webview 与文件监听已接入 OpenCode SQLite 数据库与旧版 JSON 存储；删除会话时清理对应 SQLite 记录及子代理子会话或旧版 JSON 文件
- 补充 OpenCode 旧版 JSON、v2 SQLite、v1 SQLite 的自检用例，覆盖转录、分支、删除与恢复命令
- 支持 OpenCode 会话移动/复制到其他项目：v2/v1 SQLite 更新 `directory`、`path`、`project_id`（子代理会话跟随移动），旧版 JSON 移动会话、消息与 part 文件；复制生成新的 `ses_*` 会话及新的 `msg_*` / `prt_*` ID
- 目标项目 ID 优先复用已有 `project` / `project_directory` / 会话记录，否则 v2 按 `sha1("directory:" + path)` 计算，v1 读取 `.git/opencode` 或根提交 SHA
- 命令面板与右键菜单的移动/复制支持 OpenCode；导出/导入项目归档仍保持 Claude Code 专用，并新增 OpenCode 迁移自检用例

## 0.5.4

- 新增 **MiniMax Code CLI**（`mcode`）适配器
- 读取 `~/.minimax/v2/sqlite/runtime-state.sqlite` 的 `local_runtime_sessions` 索引，`node:sqlite` 不可用时回退扫描 `~/.minimax/v2/sessions/**/messages.jsonl`
- 支持数据库标题、工作区路径（`workspace_dir` → `project_workspace_dir`）与首条用户提示标题，过滤隐藏、任务/子代理、`peek`、`cron`、`channel` 会话
- 解析用户、助手文本、思考、`toolCall`、`toolResult` 与 `compactionSummary`，并处理 `genuineUserQueryText` / `canonicalTextRange` 与注入的 `<system-reminder>` 包装
- 支持 `mcode --session <会话ID>` 恢复、`mcode [提示词]` 新建会话与删除会话；支持 `MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` 及 `cliAgents.minimax.*` 设置
- README、中英文文案与 MiniMax 自检用例同步更新

## 0.5.3

- 识别 Claude Code 的 `continued-in` 续接关联，将同一项目目录内被续接拆分的会话合并为最新的单条记录
- 会话树、快速选择和转录页显示「已合并 N 段」，提示信息与转录页列出被合并的旧会话 ID，并汇总提示词数量
- 恢复合并会话时始终使用最新会话 ID；即使传入旧会话 ID 也会自动解析到最新会话
- 移动合并会话时一并迁移整条续接链并保留关联，删除时同步清理整条链的转录、子代理文件和 `history.jsonl` 索引
- 复制合并会话时只复制最新的完整转录并生成新 ID，不影响源项目的续接链
- 补充续接会话的自检用例，覆盖多段链、悬空目标、循环保护、恢复、移动、复制与删除
- 支持 Codex/TRAE 的 `session_meta.forked_from_id` 续接链：复制式 fork 合并为最新子会话，恢复使用最新 ID，删除清理整条链；引用 `history_base` 的 fork 保持独立
- 支持 TRAE 恢复会话产生的同 ID 分段 rollout：按时间顺序合并读取转录、汇总提示词数量，删除时移除全部片段
- 支持 Kimi `state.json` 的 `forkedFrom` 与 Copilot `session.info` fork 标记：在会话树、快速选择和转录页显示「分支」及来源会话，保留原会话
- 补充其他 Agent 的 fork、分段与 SQLite 路径自检用例

## 0.5.2

- 新增「仅显示当前项目」切换按钮：视图标题栏的筛选按钮可将会话树限定为与当前工作区目录相关的项目
- 新增 `cliAgents.showCurrentProjectOnly` 与 `cliAgents.showAllProjects` 命令，并在命令面板中按当前筛选状态显示
- 筛选状态保存在扩展的当前工作区状态中，不写入用户或工作区设置
- 筛选开启但没有匹配项目时，树视图会提示当前项目没有会话或需要打开文件夹
- 自检的冒烟测试补充筛选按钮、设置切换与项目可见性验证

## 0.5.1

- 修复 Claude Code 会话中途在子目录执行命令后，整个会话被错误归入该子目录项目的问题
- 项目路径现在优先使用转录中首个 `cwd`（会话启动目录）；仅当启动目录不存在时，才回退到后续 `cwd`、历史索引或解码目录名，手动移动项目目录的行为保持不变
- 新增会话中途切换 cwd 的自检用例，防止项目归属回归

## 0.5.0

- 恢复会话时，如果会话项目不属于当前 VS Code 窗口，自动在新窗口打开该项目，并在新窗口中继续恢复会话
- 跨窗口恢复通过扩展全局存储中的一次性交接请求完成：新窗口启动后匹配项目路径并原子认领，避免重复恢复；请求过期或损坏会被清理
- 新增 `cliAgents.session.openProjectInNewWindow`（默认 `true`），关闭后恢复操作始终在当前窗口进行
- Agent 进程退出后自动关闭对应终端，可通过 `cliAgents.terminal.closeOnAgentExit`（默认 `true`）关闭该行为
- Shell Integration 可用时监听命令结束事件并关闭终端；不可用时通过 shell 退出命令兜底
- 新增 `onStartupFinished` 激活事件，用于在新窗口中完成交接恢复
- README、中英文设置说明和自检/冒烟测试同步更新
- 手动刷新现在会清空各适配器的内存缓存并重新计算当前工作区项目，外部移动/重命名会话目录后无需重载窗口
- Claude 适配器读取项目路径时优先选择实际存在的候选路径，手动重命名项目和会话目录后无需等待新消息写入转录
- README 增加会话树、转录详情和跨 Agent 搜索的功能截图，截图随 VSIX 一并打包

## 0.4.0

- 将 Gemini CLI 适配器替换为 **Antigravity CLI**（`agy`）
- 支持 `~/.gemini/antigravity-cli/brain/<会话ID>/.system_generated/logs/transcript_full.jsonl`，缺失时回退到 `transcript.jsonl`
- 解析 `USER_INPUT`、`PLANNER_RESPONSE`、思考内容、工具调用和工具结果，并剥离提示词元数据包装
- 通过 `history.jsonl`、`cache/last_conversations.json`、`conversation_summaries.db`、`~/.gemini/config/projects/*.json` 与 CLI 日志还原标题和工作区
- 默认恢复命令改为 `agy --conversation <会话ID>`；新会话使用 `agy --prompt-interactive <提示词>` 进入交互式 TUI
- 设置项改为 `cliAgents.antigravity.binaryPath`、`cliAgents.antigravity.dataDir`、`cliAgents.antigravity.extraArgs`
- 支持只读扫描桌面版 `~/.gemini/antigravity` 数据目录
- 不读取旧版 Gemini CLI 的 `~/.gemini/tmp/<项目>/chats` 存储
- 从 0.3.0 升级时，将 `cliAgents.gemini.*` 设置替换为 `cliAgents.antigravity.*`
- 恢复/新会话的终端默认在当前编辑器组中以新标签页打开，可通过 `cliAgents.terminal.openLocation` 切换为右侧分栏或底部面板
- README、能力矩阵和中英文文案同步更新

## 0.3.0

- 新增 Gemini CLI、GitHub Copilot CLI、OpenClaude CLI、Qoder CLI、Kimi Code CLI、TRAE CLI 适配器
- 侧边栏现在支持 8 种 Agent：每个 Agent 独立成组，搜索、转录查看、项目打开和终端恢复共用同一套交互
- 仅展示本机存在配置/数据目录的 Agent；未使用过的 Agent 不再出现在侧边栏
- 为每个新增 Agent 提供 `binaryPath`、数据目录和 `extraArgs` 设置项
- Gemini 支持 JSON/JSONL 会话、`projects.json` / `.project_root` 项目映射和工具调用解析
- Copilot 支持 `session-state/<id>/events.jsonl` + `workspace.yaml`，并过滤系统注入与子代理消息
- OpenClaude、Qoder 复用 Claude 兼容转录解析（Qoder 自动识别中国版目录）
- Kimi Code 支持 `session_index.jsonl`、`state.json` 与 `wire.jsonl` 事件流（含流式片段合并、旧版 `~/.kimi` 回退）
- TRAE 支持 Codex 兼容 rollout（`session_meta`、`response_item`、`event_msg`、`history_mutation`）
- 新增对应中英文文案、配置说明、适配器自检与冒烟测试更新
- README 增加功能详解、Agent 能力矩阵，以及每个 CLI 的定位、数据位置、标题规则、恢复命令、配置和限制说明

## 0.2.0

- 新增会话目录转移：Claude Code 会话可移动或复制到其他项目目录
- 移动会迁移转录、子代理文件与 `history.jsonl` 索引，并改写对话中的 `cwd`
- 复制会生成新的会话 ID，保留原会话，并同步改写转录与子代理文件中的 `sessionId`
- 新增项目历史导入导出：将项目下的 Claude Code 会话打包为 ZIP，支持跨机器/跨系统迁移
- 导入时自动改写 `cwd`、`sessionId` 与历史索引项目路径，可选择「生成新 ID」或「跳过已存在会话」
- 归档导入增加格式、路径穿越、压缩包大小与解压体积校验；导出/导入失败时回滚已写入文件
- 侧边栏项目/会话/Agent 菜单、视图溢出菜单与命令面板新增对应入口
- 新增 `fflate` 运行时依赖（打包进 VSIX，无需额外安装）
- 目录转移与归档暂不支持 Codex（按日期存储并由 SQLite 索引）
- 补充中英文文案、自检与冒烟测试

## 0.1.3

- 扩展正式定名 **CLI Agent Sessions**，扩展 ID 调整为 `cli-agent-sessions`
- 命令 ID（`cliAgents.*`）与设置键保持不变，兼容已有快捷键与配置
- 编辑器内 UI 文案完成中英双语本地化，自动跟随 VS Code 显示语言（English / 简体中文）
- 命令面板、视图名称与设置项说明通过 `package.nls` 同步本地化
- 运行时文案使用 `vscode.l10n` + `l10n/bundle.l10n*.json`，其他语言回退英文
- 补充 l10n 文案校验，README 移除「UI 仅中文」限制

## 0.1.2

- 工作区感知：当前打开的工作区若有历史会话，对应 Agent/项目会自动置顶并展开，直接展示当前项目的会话历史
- 可通过 `cliAgents.workspace.autoExpand` 关闭该行为
- 手动折叠后保持折叠；重新展开或切换工作区后恢复工作区默认行为
- 补充路径关联判断与工作区展开的自动化测试
- 新增中英双语 README、Marketplace 图标（`resources/icon.png`）、发布指南（`PUBLISHING.md`）与 GitHub Actions 发布工作流

## 0.1.1

- 优化活动栏/侧边栏图标：改为「对话气泡 + 转录行 + 星芒」组合，替换原先过于通用的终端符号
- 图标在 24px 活动栏与 16px 小尺寸下均保持清晰

## 0.1.0

- 新增 Claude Code / Codex CLI 历史会话侧边栏（Agent → 项目 → 会话）
- 一键在当前窗口终端恢复历史会话（`--resume` / `codex resume`），Shell Integration 优先
- 一键在当前窗口或新窗口打开项目目录
- 会话转录 Webview：用户/助手消息、思考、工具调用与结果，Markdown 渲染
- 快速搜索全部会话，支持恢复、查看、打开目录按钮
- 用户级/项目级配置文件入口
- 确认后删除会话（转录 + 子代理 + Claude history 索引 / Codex threads）
- 文件监听自动刷新、可配置 CLI 路径/数据目录/额外参数
- 无界面自检覆盖 Claude/Codex 解析、删除、sqlite threads 与真实数据只读扫描
