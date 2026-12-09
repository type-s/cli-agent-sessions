/** 集成终端打开位置 */
export type TerminalOpenLocation = 'editorBeside' | 'editorActive' | 'panel';

export type AgentId =
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'copilot'
  | 'openclaude'
  | 'qoder'
  | 'kimi'
  | 'trae';

export type TitleSource = 'custom' | 'ai' | 'summary' | 'history' | 'prompt' | 'id';

export interface SessionInfo {
  agent: AgentId;
  id: string;
  title: string;
  titleSource: TitleSource;
  /** 会话所属项目目录；可能为空（旧数据无法解析） */
  projectPath: string;
  /** JSONL 转录文件路径；可能为空（Codex 仅索引到线程时） */
  filePath: string;
  /** 最后活动时间（epoch ms） */
  lastActive: number;
  /** 文件大小（字节），0 表示无文件 */
  size: number;
  /** 来自 history 索引的用户提示词数量（近似值） */
  promptCount: number;
}

export interface ProjectGroup {
  agent: AgentId;
  path: string;
  label: string;
  sessions: SessionInfo[];
  lastActive: number;
}

export interface ConfigFileInfo {
  label: string;
  description: string;
  path: string;
  scope: 'user' | 'project';
  exists: boolean;
}

export interface AgentOptions {
  homeDir: string;
  platform: NodeJS.Platform;
  binaryPath: string;
  extraArgs: string[];
  /** Agent 数据目录覆盖（由各适配器解释） */
  dataDirOverride?: string;
  maxSessionsPerProject: number;
}

export interface AgentStatus {
  found: boolean;
  /** 从 PATH 解析到的可执行文件，找不到时为空 */
  resolvedPath?: string;
  dataDir: string;
  dataExists: boolean;
}

export type TranscriptEventKind =
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'tool'
  | 'tool-result'
  | 'system';

export interface TranscriptEvent {
  kind: TranscriptEventKind;
  text: string;
  timestamp?: number;
  toolName?: string;
}

export interface TranscriptResult {
  title?: string;
  events: TranscriptEvent[];
  /** 转录中相关事件总数（截断前） */
  total: number;
  truncated: boolean;
}

export interface AgentSnapshot {
  agent: AgentAdapter;
  status: AgentStatus;
  sessions: SessionInfo[];
  projects: ProjectGroup[];
  configs: ConfigFileInfo[];
  /** 本机存在该 Agent 的配置/数据目录时才展示 */
  configured: boolean;
  error?: string;
}

export interface AgentAdapter {
  id: AgentId;
  displayName: string;
  icon: string;
  dataDir(opts: AgentOptions): string;
  detect(opts: AgentOptions): Promise<AgentStatus>;
  listConfigFiles(opts: AgentOptions, projectPath?: string): Promise<ConfigFileInfo[]>;
  listSessions(opts: AgentOptions): Promise<SessionInfo[]>;
  readTranscript(
    session: SessionInfo,
    opts: AgentOptions,
    maxEvents: number
  ): Promise<TranscriptResult>;
  deleteSession(session: SessionInfo, opts: AgentOptions): Promise<void>;
  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] };
  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] };
  /** 会话文件被外部移动/改写后清空内存缓存 */
  invalidateCaches(): void;
}
