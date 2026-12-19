import * as vscode from 'vscode';
import { AgentService } from '../core/agentService';
import { t } from '../core/i18n';
import {
  AgentSnapshot,
  ConfigFileInfo,
  ProjectGroup,
  SessionInfo,
} from '../core/types';
import {
  formatDateTime,
  formatRelativeTime,
  isRelatedProjectPath,
  normalizePathKey,
} from '../core/util';

function markdownTooltip(lines: Array<[string, string]>): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString(undefined, true);
  for (const [label, value] of lines) {
    markdown.appendMarkdown(`**${label}**: `);
    markdown.appendText(value || '—');
    markdown.appendMarkdown('  \n');
  }
  return markdown;
}

function titleTooltip(
  title: string,
  lines: Array<[string, string]>
): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString(undefined, true);
  markdown.appendText(title);
  markdown.appendMarkdown('\n\n');
  for (const [label, value] of lines) {
    markdown.appendMarkdown(`**${label}**: `);
    markdown.appendText(value || '—');
    markdown.appendMarkdown('  \n');
  }
  return markdown;
}

export const CURRENT_PROJECT_ONLY_STATE_KEY = 'cliAgents.currentProjectOnly';

export abstract class TreeNode {
  abstract readonly contextValue: string;

  constructor(protected readonly provider: SessionsTreeProvider) {}

  abstract getChildren(): Promise<TreeNode[]>;

  abstract toTreeItem(): vscode.TreeItem;
}

export class MessageNode extends TreeNode {
  readonly contextValue = 'cliMessage';

  constructor(
    provider: SessionsTreeProvider,
    private readonly label: string,
    private readonly description: string,
    private readonly icon = 'info'
  ) {
    super(provider);
  }

  async getChildren(): Promise<TreeNode[]> {
    return [];
  }

  toTreeItem(): vscode.TreeItem {
    const item = new vscode.TreeItem(
      this.label,
      vscode.TreeItemCollapsibleState.None
    );
    item.description = this.description;
    item.iconPath = new vscode.ThemeIcon(this.icon);
    item.tooltip = this.description;
    item.contextValue = this.contextValue;
    return item;
  }
}

export class AgentNode extends TreeNode {
  readonly contextValue = 'cliAgent';

  constructor(
    provider: SessionsTreeProvider,
    readonly snapshot: AgentSnapshot
  ) {
    super(provider);
  }

  private get installed(): boolean {
    return this.snapshot.status.found;
  }

  async getChildren(): Promise<TreeNode[]> {
    const children: TreeNode[] = [];
    if (this.snapshot.error) {
      children.push(
        new MessageNode(
          this.provider,
          t('Failed to load sessions'),
          this.snapshot.error,
          'error'
        )
      );
    }
    const currentProjectOnly = this.provider.currentProjectOnlyEnabled();
    const projects = [...this.snapshot.projects]
      .filter(
        (project) =>
          !currentProjectOnly ||
          this.provider.projectMatchesWorkspace(project)
      )
      .sort((a, b) => {
        const aCurrent = this.provider.isCurrentProject(a) ? 1 : 0;
        const bCurrent = this.provider.isCurrentProject(b) ? 1 : 0;
        if (aCurrent !== bCurrent) return bCurrent - aCurrent;
        return b.lastActive - a.lastActive;
      });
    for (const project of projects) {
      children.push(new ProjectNode(this.provider, this.snapshot, project));
    }
    if (
      !this.snapshot.error &&
      !currentProjectOnly &&
      projects.length === 0
    ) {
      children.push(
        new MessageNode(
          this.provider,
          t('No session history yet'),
          t(
            'Start the CLI once on this machine and refresh, or check the data directory setting.'
          ),
          'comment-discussion'
        )
      );
    }
    if (this.snapshot.configs.length > 0) {
      children.push(new ConfigGroupNode(this.provider, this.snapshot));
    }
    return children;
  }

  toTreeItem(): vscode.TreeItem {
    const expanded = this.provider.shouldAutoExpandAgent(this.snapshot);
    const item = new vscode.TreeItem(
      this.snapshot.agent.displayName,
      expanded
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed
    );
    item.id = `agent:${this.snapshot.agent.id}`;
    item.description = this.installed
      ? t('Installed · {0} sessions', this.snapshot.sessions.length)
      : this.snapshot.status.dataExists
        ? t(
            'CLI not found · {0} sessions',
            this.snapshot.sessions.length
          )
        : t('CLI not found');
    item.iconPath = new vscode.ThemeIcon(this.snapshot.agent.icon);
    item.tooltip = markdownTooltip([
      ['CLI', this.snapshot.status.resolvedPath || t('Not found in PATH')],
      [t('Data directory'), this.snapshot.status.dataDir],
      [t('Session count'), String(this.snapshot.sessions.length)],
      ...(this.snapshot.error
        ? [[t('Error'), this.snapshot.error] as [string, string]]
        : []),
    ]);
    item.contextValue = this.contextValue;
    return item;
  }
}

export class ProjectNode extends TreeNode {
  readonly contextValue = 'cliProject';

  constructor(
    provider: SessionsTreeProvider,
    private readonly snapshot: AgentSnapshot,
    readonly project: ProjectGroup
  ) {
    super(provider);
  }

  get key(): string {
    return this.provider.projectKey(this.project);
  }

  async getChildren(): Promise<TreeNode[]> {
    const max = this.provider.maxSessionsPerProject;
    const showAll = this.provider.isShowingAll(this.key);
    const visible = showAll ? this.project.sessions : this.project.sessions.slice(0, max);
    const children: TreeNode[] = visible.map(
      (session) => new SessionNode(this.provider, this.snapshot, session)
    );
    const remaining = this.project.sessions.length - visible.length;
    if (remaining > 0) {
      children.push(
        new ShowMoreNode(this.provider, this.key, remaining)
      );
    }
    return children;
  }

  toTreeItem(): vscode.TreeItem {
    const current = this.provider.isCurrentProject(this.project);
    const expanded = this.provider.shouldAutoExpandProject(this.project);
    const item = new vscode.TreeItem(
      this.project.label,
      this.project.sessions.length > 0
        ? expanded
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None
    );
    item.id = `project:${this.key}`;
    item.description = `${t('{0} sessions', this.project.sessions.length)}${
      current ? ` · ${t('Current workspace')}` : ''
    }${
      this.project.lastActive
        ? ` · ${formatRelativeTime(this.project.lastActive)}`
        : ''
    }`;
    item.iconPath = current
      ? new vscode.ThemeIcon('folder-active')
      : this.project.path
        ? vscode.ThemeIcon.Folder
        : new vscode.ThemeIcon('question');
    item.tooltip = markdownTooltip([
      ['Agent', this.snapshot.agent.displayName],
      [t('Path'), this.project.path || t('Unknown')],
      ...(current
        ? [[t('Workspace'), t('Current folder')] as [string, string]]
        : []),
      [t('Session count'), String(this.project.sessions.length)],
      [t('Last active'), formatDateTime(this.project.lastActive)],
    ]);
    item.contextValue = this.contextValue;
    return item;
  }
}

export class SessionNode extends TreeNode {
  readonly contextValue = 'cliSession';

  constructor(
    provider: SessionsTreeProvider,
    private readonly snapshot: AgentSnapshot,
    readonly session: SessionInfo
  ) {
    super(provider);
  }

  async getChildren(): Promise<TreeNode[]> {
    return [];
  }

  toTreeItem(): vscode.TreeItem {
    const item = new vscode.TreeItem(
      this.session.title,
      vscode.TreeItemCollapsibleState.None
    );
    item.id = `session:${this.session.agent}:${this.session.id}`;
    const continued = this.session.continuedFrom ?? [];
    const mergedSegments = continued.length + 1;
    item.description = [
      formatRelativeTime(this.session.lastActive),
      this.session.promptCount > 0
        ? t('{0} prompts', this.session.promptCount)
        : '',
      this.session.forkedFrom ? t('Fork') : '',
      mergedSegments > 1
        ? t('Merged {0} segments', mergedSegments)
        : '',
    ]
      .filter(Boolean)
      .join(' · ');
    item.iconPath = new vscode.ThemeIcon(this.snapshot.agent.icon);
    item.tooltip = titleTooltip(this.session.title, [
      ['Agent', this.snapshot.agent.displayName],
      [t('Project'), this.session.projectPath || t('Unknown')],
      [t('Last active'), formatDateTime(this.session.lastActive)],
      [t('Session ID'), this.session.id],
      [t('Prompt count'), String(this.session.promptCount)],
      ...(this.session.forkedFrom
        ? [
            [t('Forked from'), this.session.forkedFrom] as [string, string],
          ]
        : []),
      ...(mergedSegments > 1
        ? [
            [t('Merged segments'), String(mergedSegments)] as [
              string,
              string,
            ],
            [t('Merged from'), continued.join(', ')] as [string, string],
          ]
        : []),
      [t('Transcript file'), this.session.filePath || t('None')],
    ]);
    item.contextValue = this.contextValue;
    item.command = {
      command: 'cliAgents.openTranscript',
      title: t('Open session transcript'),
      arguments: [this.session],
    };
    return item;
  }
}

export class ConfigGroupNode extends TreeNode {
  readonly contextValue = 'cliConfigGroup';

  constructor(
    provider: SessionsTreeProvider,
    private readonly snapshot: AgentSnapshot
  ) {
    super(provider);
  }

  async getChildren(): Promise<TreeNode[]> {
    return this.snapshot.configs.map(
      (config) =>
        new ConfigFileNode(this.provider, this.snapshot.agent.id, config)
    );
  }

  toTreeItem(): vscode.TreeItem {
    const existing = this.snapshot.configs.filter((file) => file.exists).length;
    const item = new vscode.TreeItem(
      t('Config files'),
      vscode.TreeItemCollapsibleState.Collapsed
    );
    item.id = `configs:${this.snapshot.agent.id}`;
    item.description = t(
      '{0}/{1} created',
      existing,
      this.snapshot.configs.length
    );
    item.iconPath = new vscode.ThemeIcon('settings-gear');
    item.tooltip = t(
      "Open the agent's user-level config files. Project-level configs are available from the project context menu."
    );
    item.contextValue = this.contextValue;
    return item;
  }
}

export class ConfigFileNode extends TreeNode {
  readonly contextValue = 'cliConfigFile';

  constructor(
    provider: SessionsTreeProvider,
    private readonly agentId: string,
    readonly config: ConfigFileInfo
  ) {
    super(provider);
  }

  async getChildren(): Promise<TreeNode[]> {
    return [];
  }

  toTreeItem(): vscode.TreeItem {
    const item = new vscode.TreeItem(
      this.config.label,
      vscode.TreeItemCollapsibleState.None
    );
    item.id = `config:${this.agentId}:${this.config.path}`;
    item.description = `${this.config.description}${
      this.config.exists ? '' : ` · ${t('Not created')}`
    }`;
    item.iconPath = new vscode.ThemeIcon(
      this.config.exists ? 'file-code' : 'circle-slash'
    );
    item.tooltip = markdownTooltip([
      [t('Path'), this.config.path],
      [t('Status'), this.config.exists ? t('Created') : t('Not created')],
    ]);
    item.contextValue = this.contextValue;
    item.command = {
      command: 'cliAgents.openConfigFile',
      title: t('Open config file'),
      arguments: [this.config],
    };
    return item;
  }
}

export class ShowMoreNode extends TreeNode {
  readonly contextValue = 'cliShowMore';

  constructor(
    provider: SessionsTreeProvider,
    private readonly key: string,
    private readonly remaining: number
  ) {
    super(provider);
  }

  async getChildren(): Promise<TreeNode[]> {
    return [];
  }

  toTreeItem(): vscode.TreeItem {
    const item = new vscode.TreeItem(
      t('Show {0} more sessions…', this.remaining),
      vscode.TreeItemCollapsibleState.None
    );
    item.iconPath = new vscode.ThemeIcon('ellipsis');
    item.command = {
      command: 'cliAgents.showMoreSessions',
      title: t('Show more sessions'),
      arguments: [this.key],
    };
    item.contextValue = this.contextValue;
    return item;
  }
}

export class SessionsTreeProvider
  implements vscode.TreeDataProvider<TreeNode>
{
  private readonly emitter = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly expandedProjects = new Set<string>();
  private currentProjectKeys: Set<string> | undefined;
  private currentProjectOnly = false;
  private readonly manuallyCollapsed = new Set<string>();

  constructor(
    readonly service: AgentService,
    readonly output: vscode.OutputChannel
  ) {}

  get maxSessionsPerProject(): number {
    return this.service.maxSessionsPerProject;
  }

  projectKey(project: ProjectGroup): string {
    const pathKey = project.path
      ? normalizePathKey(project.path, process.platform)
      : '__unknown__';
    return `${project.agent}:${pathKey}`;
  }

  isCurrentProject(project: ProjectGroup): boolean {
    return this.currentProjectKeys?.has(this.projectKey(project)) ?? false;
  }

  currentProjectOnlyEnabled(): boolean {
    return this.currentProjectOnly;
  }

  setCurrentProjectOnly(enabled: boolean): void {
    if (this.currentProjectOnly === enabled) return;
    this.currentProjectOnly = enabled;
    this.emitter.fire(undefined);
  }

  projectMatchesWorkspace(project: ProjectGroup): boolean {
    if (!project.path) return false;
    const folders = vscode.workspace.workspaceFolders ?? [];
    return folders.some((folder) =>
      isRelatedProjectPath(project.path, folder.uri.fsPath, process.platform)
    );
  }

  shouldAutoExpandProject(project: ProjectGroup): boolean {
    const key = this.projectKey(project);
    return (
      (this.currentProjectKeys?.has(key) ?? false) &&
      !this.manuallyCollapsed.has(`project:${key}`)
    );
  }

  agentHasCurrentProject(snapshot: AgentSnapshot): boolean {
    return snapshot.projects.some((project) => this.isCurrentProject(project));
  }

  shouldAutoExpandAgent(snapshot: AgentSnapshot): boolean {
    if (this.manuallyCollapsed.has(`agent:${snapshot.agent.id}`)) return false;
    return this.agentHasCurrentProject(snapshot);
  }

  noteExpand(element: TreeNode): void {
    if (element instanceof ProjectNode) {
      this.manuallyCollapsed.delete(`project:${element.key}`);
    } else if (element instanceof AgentNode) {
      this.manuallyCollapsed.delete(`agent:${element.snapshot.agent.id}`);
    }
  }

  noteCollapse(element: TreeNode): void {
    if (element instanceof ProjectNode) {
      this.manuallyCollapsed.add(`project:${element.key}`);
    } else if (element instanceof AgentNode) {
      this.manuallyCollapsed.add(`agent:${element.snapshot.agent.id}`);
    }
  }

  resetWorkspaceContext(): void {
    this.currentProjectKeys = undefined;
    this.manuallyCollapsed.clear();
    this.emitter.fire(undefined);
  }

  private workspaceAutoExpandEnabled(): boolean {
    return vscode.workspace
      .getConfiguration('cliAgents')
      .get<boolean>('workspace.autoExpand', true);
  }

  private ensureWorkspaceContext(snapshots: AgentSnapshot[]): void {
    if (this.currentProjectKeys) return;
    const keys = new Set<string>();
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (this.workspaceAutoExpandEnabled() && folders.length > 0) {
      for (const snapshot of snapshots) {
        for (const project of snapshot.projects) {
          if (!project.path) continue;
          if (
            folders.some((folder) =>
              isRelatedProjectPath(
                project.path,
                folder.uri.fsPath,
                process.platform
              )
            )
          ) {
            keys.add(this.projectKey(project));
          }
        }
      }
    }
    this.currentProjectKeys = keys;
  }

  isShowingAll(key: string): boolean {
    return this.expandedProjects.has(key);
  }

  showAll(key: string): void {
    this.expandedProjects.add(key);
    this.emitter.fire(undefined);
  }

  /**
   * force is used for manual refresh: moving or renaming a session directory externally may leave file mtimes unchanged,
   * so clearing only the service snapshot would keep hitting stale adapter metadata caches.
   */
  refresh(force = false): void {
    if (force) this.service.invalidateAdapterCaches();
    this.service.invalidate();
    // Session project paths may have moved externally; recompute the current-workspace projects
    this.currentProjectKeys = undefined;
    this.emitter.fire(undefined);
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    return element.toTreeItem();
  }

  async getChildren(element?: TreeNode): Promise<TreeNode[]> {
    if (element) return element.getChildren();
    try {
      const snapshots = await this.service.getSnapshots();
      this.ensureWorkspaceContext(snapshots);
      if (snapshots.length === 0) {
        return [
          new MessageNode(
            this,
            t('No agents available'),
            t('Check the extension installation state.'),
            'warning'
          ),
        ];
      }
      const currentProjectOnly = this.currentProjectOnlyEnabled();
      const visible = currentProjectOnly
        ? snapshots.filter(
            (snapshot) =>
              Boolean(snapshot.error) ||
              snapshot.projects.some((project) =>
                this.projectMatchesWorkspace(project)
              )
          )
        : snapshots;
      if (visible.length === 0) {
        const folders = vscode.workspace.workspaceFolders ?? [];
        return [
          new MessageNode(
            this,
            t('No sessions for the current project'),
            folders.length === 0
              ? t('Open a folder to filter by the current project.')
              : t(
                  'Turn off current-project filtering to show sessions from other folders.'
                ),
            'filter'
          ),
        ];
      }
      const ordered = [...visible].sort((a, b) => {
        const aCurrent = this.agentHasCurrentProject(a) ? 1 : 0;
        const bCurrent = this.agentHasCurrentProject(b) ? 1 : 0;
        return bCurrent - aCurrent;
      });
      return ordered.map((snapshot) => new AgentNode(this, snapshot));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`[tree] failed to load: ${message}`);
      return [
        new MessageNode(this, t('Failed to load'), message, 'error'),
      ];
    }
  }
}
