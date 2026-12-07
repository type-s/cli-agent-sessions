# Changelog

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
