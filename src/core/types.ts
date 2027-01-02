/** Integrated terminal location */
export type TerminalOpenLocation = 'editorBeside' | 'editorActive' | 'panel';

export type AgentId =
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'copilot'
  | 'cursor'
  | 'grok'
  | 'openclaude'
  | 'qoder'
  | 'kimi'
  | 'trae'
  | 'minimax'
  | 'opencode';

export type TitleSource = 'custom' | 'ai' | 'summary' | 'history' | 'prompt' | 'id';

export interface SessionInfo {
  agent: AgentId;
  id: string;
  title: string;
  titleSource: TitleSource;
  /** Project directory for the session; may be empty when legacy data cannot be resolved */
  projectPath: string;
  /** JSONL transcript path; may be empty when Codex only indexes a thread */
  filePath: string;
  /** Last activity time (epoch ms) */
  lastActive: number;
  /** File size in bytes; 0 means no file */
  size: number;
  /** Approximate number of user prompts from the history index */
  promptCount: number;
  /** Older session IDs merged into this session (for example, Claude Code continued-in chains) */
  continuedFrom?: string[];
  /** Session ID this session was forked from (an independent branch, not merged) */
  forkedFrom?: string;
  /** All transcript files when one logical session is split across several segments */
  segmentFiles?: string[];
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
  /** Agent data directory override (interpreted by each adapter) */
  dataDirOverride?: string;
  maxSessionsPerProject: number;
}

export interface AgentStatus {
  found: boolean;
  /** Executable resolved from PATH; empty when not found */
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
  /** Total number of relevant transcript events before truncation */
  total: number;
  truncated: boolean;
}

export interface AgentSnapshot {
  agent: AgentAdapter;
  status: AgentStatus;
  sessions: SessionInfo[];
  projects: ProjectGroup[];
  configs: ConfigFileInfo[];
  /** Show only when this agent has a local config or data directory */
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
  /** Clear in-memory caches after session files are moved or rewritten externally */
  invalidateCaches(): void;
}
