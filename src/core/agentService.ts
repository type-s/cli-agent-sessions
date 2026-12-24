import * as os from 'os';
import * as vscode from 'vscode';
import { adapters, getAdapter } from '../agents';
import {
  AgentAdapter,
  AgentId,
  AgentOptions,
  AgentSnapshot,
  AgentStatus,
  ConfigFileInfo,
  ProjectGroup,
  SessionInfo,
  TerminalOpenLocation,
} from './types';
import { groupSessionsByProject } from './grouping';
import { expandHome } from './util';

const SETTINGS_SECTION = 'cliAgents';

export class AgentService {
  private snapshots: AgentSnapshot[] | undefined;
  private loading: Promise<AgentSnapshot[]> | undefined;

  optionsFor(agentId: AgentId): AgentOptions {
    const config = vscode.workspace.getConfiguration(SETTINGS_SECTION);
    const homeDir = os.homedir();
    const dataDirKeys: Record<AgentId, string> = {
      claude: 'claude.projectsDir',
      codex: 'codex.sessionsDir',
      antigravity: 'antigravity.dataDir',
      copilot: 'copilot.dataDir',
      openclaude: 'openclaude.projectsDir',
      qoder: 'qoder.projectsDir',
      kimi: 'kimi.dataDir',
      trae: 'trae.dataDir',
      minimax: 'minimax.dataDir',
      opencode: 'opencode.dataDir',
    };
    const defaultBinaries: Record<AgentId, string> = {
      claude: 'claude',
      codex: 'codex',
      antigravity: 'agy',
      copilot: 'copilot',
      openclaude: 'openclaude',
      qoder: 'qoder',
      kimi: 'kimi',
      trae: 'traex',
      minimax: 'mcode',
      opencode: 'opencode',
    };
    const override = expandHome(
      String(config.get<string>(dataDirKeys[agentId], '') || ''),
      homeDir
    );
    const extraArgs = config.get<unknown>(`${agentId}.extraArgs`, []);
    return {
      homeDir,
      platform: process.platform,
      binaryPath: String(
        config.get<string>(
          `${agentId}.binaryPath`,
          defaultBinaries[agentId]
        ) || defaultBinaries[agentId]
      ).trim(),
      extraArgs: Array.isArray(extraArgs)
        ? extraArgs.filter((item): item is string => typeof item === 'string')
        : [],
      dataDirOverride: override || undefined,
      maxSessionsPerProject: Math.max(
        1,
        Number(config.get<number>('maxSessionsPerProject', 50)) || 50
      ),
    };
  }

  get maxSessionsPerProject(): number {
    return Math.max(
      1,
      Number(
        vscode.workspace
          .getConfiguration(SETTINGS_SECTION)
          .get<number>('maxSessionsPerProject', 50)
      ) || 50
    );
  }

  get transcriptMaxEvents(): number {
    return Math.max(
      50,
      Number(
        vscode.workspace
          .getConfiguration(SETTINGS_SECTION)
          .get<number>('transcript.maxEvents', 2000)
      ) || 2000
    );
  }

  get confirmDelete(): boolean {
    return vscode.workspace
      .getConfiguration(SETTINGS_SECTION)
      .get<boolean>('confirmDelete', true);
  }

  get openFolderTarget(): 'newWindow' | 'currentWindow' {
    const value = vscode.workspace
      .getConfiguration(SETTINGS_SECTION)
      .get<string>('openFolder.defaultTarget', 'newWindow');
    return value === 'currentWindow' ? 'currentWindow' : 'newWindow';
  }

  get terminalOpenLocation(): TerminalOpenLocation {
    const value = vscode.workspace
      .getConfiguration(SETTINGS_SECTION)
      .get<string>('terminal.openLocation', 'editorActive');
    return value === 'panel' || value === 'editorBeside'
      ? value
      : 'editorActive';
  }

  get closeTerminalOnAgentExit(): boolean {
    return (
      vscode.workspace
        .getConfiguration(SETTINGS_SECTION)
        .get<boolean>('terminal.closeOnAgentExit', true) !== false
    );
  }

  get resumeProjectInNewWindow(): boolean {
    return (
      vscode.workspace
        .getConfiguration(SETTINGS_SECTION)
        .get<boolean>('session.openProjectInNewWindow', true) !== false
    );
  }

  invalidate(): void {
    this.snapshots = undefined;
  }

  /** Clear adapter caches keyed by file stat (session metadata, history indexes, and so on) */
  invalidateAdapterCaches(): void {
    for (const adapter of adapters) {
      adapter.invalidateCaches();
    }
  }

  async getSnapshots(force = false): Promise<AgentSnapshot[]> {
    if (force) this.snapshots = undefined;
    if (this.snapshots) return this.snapshots;
    if (!this.loading) {
      this.loading = this.loadAllSnapshots().finally(() => {
        this.loading = undefined;
      });
    }
    return this.loading;
  }

  async getSnapshot(agentId: AgentId): Promise<AgentSnapshot | undefined> {
    const snapshots = await this.getSnapshots();
    return snapshots.find((item) => item.agent.id === agentId);
  }

  async reload(): Promise<AgentSnapshot[]> {
    return this.getSnapshots(true);
  }

  private async loadAllSnapshots(): Promise<AgentSnapshot[]> {
    const result = await Promise.all(
      adapters.map((adapter) => this.loadOne(adapter))
    );
    this.snapshots = result.filter((snapshot) => snapshot.configured);
    return this.snapshots;
  }

  private async loadOne(adapter: AgentAdapter): Promise<AgentSnapshot> {
    const opts = this.optionsFor(adapter.id);
    let status: AgentStatus = {
      found: false,
      dataDir: adapter.dataDir(opts),
      dataExists: false,
    };
    let sessions: SessionInfo[] = [];
    let configs: ConfigFileInfo[] = [];
    let error: string | undefined;
    try {
      status = await adapter.detect(opts);
      [sessions, configs] = await Promise.all([
        adapter.listSessions(opts),
        adapter.listConfigFiles(opts),
      ]);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const projects: ProjectGroup[] = groupSessionsByProject(
      adapter.id,
      sessions,
      opts.platform
    );
    return {
      agent: adapter,
      status,
      sessions,
      projects,
      configs,
      // Hide agents that are not installed and have no local config or data
      configured:
        status.dataExists ||
        sessions.length > 0 ||
        configs.some((file) => file.exists),
      error,
    };
  }

  async allSessions(): Promise<SessionInfo[]> {
    const snapshots = await this.getSnapshots();
    return snapshots.flatMap((snapshot) => snapshot.sessions);
  }

  async allProjects(): Promise<ProjectGroup[]> {
    const snapshots = await this.getSnapshots();
    return snapshots.flatMap((snapshot) => snapshot.projects);
  }

  adapterFor(agentId: AgentId): AgentAdapter {
    return getAdapter(agentId);
  }
}
