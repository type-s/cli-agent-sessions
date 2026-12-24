import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentService } from './core/agentService';
import { isAgentId } from './agents';
import { t } from './core/i18n';
import {
  exportClaudeProject,
  importProjectArchive,
  inspectProjectArchive,
  TransferMode,
  transferClaudeSession,
} from './core/transfer';
import { transferOpenCodeSession } from './core/opencodeTransfer';
import {
  AgentId,
  ConfigFileInfo,
  ProjectGroup,
  SessionInfo,
} from './core/types';
import {
  formatDate,
  formatDateTime,
  normalizePathKey,
  safeBasename,
  truncate,
} from './core/util';
import {
  CURRENT_PROJECT_ONLY_STATE_KEY,
  SessionsTreeProvider,
} from './views/sessionsTree';
import { AgentNode, ProjectNode, SessionNode } from './views/sessionsTree';
import {
  openAgentDataDirAction,
  openConfigFileAction,
  openProjectAction,
  openSessionFileAction,
  revealProjectAction,
  revealSessionFileAction,
  resumeSessionAction,
} from './ui/actions';
import {
  PickedSessionAction,
  pickAgent,
  pickConfigFile,
  pickDirectory,
  pickImportConflictStrategy,
  pickProject,
  pickProjectPath,
  pickSession,
} from './ui/pickers';
import { createAgentTerminal, runCommandInTerminal } from './ui/terminal';
import { TranscriptPanelManager } from './ui/transcriptPanel';

interface CommandDependencies {
  service: AgentService;
  provider: SessionsTreeProvider;
  panels: TranscriptPanelManager;
  output: vscode.OutputChannel;
  handoffDir?: string;
}

function asSession(value: unknown): SessionInfo | undefined {
  if (value instanceof SessionNode) return value.session;
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, any>;
  if (
    record.session &&
    typeof record.session === 'object' &&
    typeof record.session.id === 'string'
  ) {
    return record.session as SessionInfo;
  }
  if (
    typeof record.id === 'string' &&
    isAgentId(record.agent) &&
    typeof record.title === 'string'
  ) {
    return record as SessionInfo;
  }
  return undefined;
}

function asProject(value: unknown): ProjectGroup | undefined {
  if (value instanceof ProjectNode) return value.project;
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, any>;
  if (
    typeof record.agent === 'string' &&
    typeof record.path === 'string' &&
    Array.isArray(record.sessions)
  ) {
    return record as ProjectGroup;
  }
  return undefined;
}

function asAgentId(value: unknown): AgentId | undefined {
  if (isAgentId(value)) return value;
  if (value instanceof AgentNode) return value.snapshot.agent.id;
  if (value && typeof value === 'object') {
    const record = value as Record<string, any>;
    if (isAgentId(record.agent?.id)) return record.agent.id;
  }
  return undefined;
}

function asConfigFile(value: unknown): ConfigFileInfo | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, any>;
  if (
    record.config &&
    typeof record.config === 'object' &&
    typeof record.config.path === 'string'
  ) {
    return record.config as ConfigFileInfo;
  }
  if (
    typeof record.path === 'string' &&
    typeof record.label === 'string' &&
    typeof record.exists === 'boolean'
  ) {
    return record as ConfigFileInfo;
  }
  return undefined;
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

async function ensureProjectFolder(target: string): Promise<boolean> {
  if (isDirectory(target)) return true;
  const createLabel = t('Create Folder');
  const choice = await vscode.window.showWarningMessage(
    t('The target folder does not exist: {0}', target),
    { modal: true },
    createLabel
  );
  if (choice !== createLabel) return false;
  await fs.promises.mkdir(target, { recursive: true });
  return true;
}

function showTransferUnsupported(): void {
  void vscode.window.showInformationMessage(
    t(
      'Moving or copying sessions is supported for Claude Code and OpenCode only. Other agents use different storage formats.'
    )
  );
}

function showArchiveUnsupported(): void {
  void vscode.window.showInformationMessage(
    t(
      'Exporting and importing project history is supported for Claude Code only. Other agents use different storage formats.'
    )
  );
}

async function confirmMissingCli(
  agentId: AgentId,
  service: AgentService
): Promise<boolean> {
  const snapshot = await service.getSnapshot(agentId);
  if (!snapshot || snapshot.status.found) return true;
  const binary = service.optionsFor(agentId).binaryPath;
  const runAnyway = t('Run anyway');
  const openSettings = t('Open Settings');
  const choice = await vscode.window.showWarningMessage(
    t(
      'Could not find `{0}` in PATH. Specify the executable path in settings, or try running anyway.',
      binary
    ),
    runAnyway,
    openSettings
  );
  if (choice === openSettings) {
    await vscode.commands.executeCommand(
      'workbench.action.openSettings',
      `cliAgents.${agentId}.binaryPath`
    );
    return false;
  }
  return choice === runAnyway;
}

export function registerCommands(
  context: vscode.ExtensionContext,
  deps: CommandDependencies
): void {
  const { service, provider, panels, output, handoffDir } = deps;

  const run =
    (fn: (...args: any[]) => Promise<void>) =>
    async (...args: any[]): Promise<void> => {
      try {
        await fn(...args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(`[command] failed: ${message}`);
        const viewLogs = t('View Logs');
        const choice = await vscode.window.showErrorMessage(
          t('CLI Agent Sessions: {0}', message),
          viewLogs
        );
        if (choice === viewLogs) output.show(true);
      }
    };

  const setCurrentProjectOnly = async (enabled: boolean): Promise<void> => {
    await context.workspaceState.update(
      CURRENT_PROJECT_ONLY_STATE_KEY,
      enabled
    );
    provider.setCurrentProjectOnly(enabled);
    void vscode.commands.executeCommand(
      'setContext',
      'cliAgents.currentProjectOnly',
      enabled
    );
  };

  const dispatchPicked = async (
    picked: PickedSessionAction
  ): Promise<void> => {
    if (picked.action === 'resume') {
      await resumeSessionAction(picked.session, service, output, {
        handoffDir,
      });
    } else if (picked.action === 'transcript') {
      await panels.show(picked.session);
    } else {
      await openProjectAction(
        picked.session.projectPath,
        service.openFolderTarget === 'newWindow'
      );
    }
  };

  const openTranscript = async (arg?: unknown): Promise<void> => {
    const session = asSession(arg);
    if (session) {
      await panels.show(session);
      return;
    }
    if ((await service.allSessions()).length === 0) {
      void vscode.window.showInformationMessage(t('No session history yet.'));
      return;
    }
    const picked = await pickSession(service, 'transcript');
    if (picked) await dispatchPicked(picked);
  };

  const resumeSession = async (arg?: unknown): Promise<void> => {
    const session = asSession(arg);
    if (session) {
      await resumeSessionAction(session, service, output, { handoffDir });
      return;
    }
    if ((await service.allSessions()).length === 0) {
      void vscode.window.showInformationMessage(t('No session history yet.'));
      return;
    }
    const picked = await pickSession(service, 'resume');
    if (picked) await dispatchPicked(picked);
  };

  const openProject = async (
    arg?: unknown,
    forceNewWindow?: boolean
  ): Promise<void> => {
    let targetPath = asProject(arg)?.path || asSession(arg)?.projectPath || '';
    if (!targetPath) {
      if (arg !== undefined) {
        void vscode.window.showWarningMessage(
          t('This session or project has no folder path.')
        );
        return;
      }
      const projects = (await service.allProjects()).filter(
        (project) => project.path
      );
      if (projects.length === 0) {
        void vscode.window.showInformationMessage(
          t('No project folders to open.')
        );
        return;
      }
      const picked = await pickProject(service);
      targetPath = picked?.path || '';
    }
    if (!targetPath) return;
    const force =
      typeof forceNewWindow === 'boolean'
        ? forceNewWindow
        : service.openFolderTarget === 'newWindow';
    await openProjectAction(targetPath, force);
  };

  const newSession = async (arg?: unknown): Promise<void> => {
    const projectArg = asProject(arg);
    let agentId = asAgentId(arg) || projectArg?.agent;
    let projectPath = projectArg?.path;
    if (!agentId) agentId = await pickAgent(service);
    if (!agentId) return;
    if (!projectPath || !isDirectory(projectPath)) {
      projectPath = await pickDirectory();
    }
    if (!projectPath) return;
    if (!isDirectory(projectPath)) {
      void vscode.window.showErrorMessage(
        t('Folder does not exist: {0}', projectPath)
      );
      return;
    }

    const adapter = service.adapterFor(agentId);
    if (!(await confirmMissingCli(agentId, service))) return;

    const prompt = await vscode.window.showInputBox({
      prompt: t('Launch {0} in {1}', adapter.displayName, projectPath),
      placeHolder: t(
        'Optional initial prompt. Leave empty to start interactively (Esc to cancel).'
      ),
      ignoreFocusOut: true,
    });
    if (prompt === undefined) return;

    const opts = service.optionsFor(agentId);
    const terminal = createAgentTerminal(
      `${adapter.displayName} · ${path.basename(projectPath) || projectPath}`,
      projectPath,
      adapter.icon,
      service.terminalOpenLocation
    );
    terminal.show();
    const command = adapter.newSessionCommand(opts, prompt.trim() || undefined);
    runCommandInTerminal(terminal, command.command, command.args, {
      closeOnExit: service.closeTerminalOnAgentExit,
    });
    output.appendLine(
      `[new-session] agent=${agentId} cwd=${projectPath} command=${command.command} ${command.args.join(' ')}`
    );
  };

  const deleteSession = async (arg?: unknown): Promise<void> => {
    let session = asSession(arg);
    if (!session) {
      if ((await service.allSessions()).length === 0) {
        void vscode.window.showInformationMessage(t('No session history yet.'));
        return;
      }
      const picked = await pickSession(service, 'transcript');
      if (!picked) return;
      session = picked.session;
    }
    if (service.confirmDelete) {
      const detail =
        session.agent === 'claude' ||
        session.agent === 'openclaude' ||
        session.agent === 'qoder'
          ? t(
              'This removes the transcript, subagent transcripts and the history index entry.'
            )
          : session.agent === 'codex'
            ? t(
                'This removes the rollout file and attempts to remove the Codex thread record.'
              )
            : t(
                'This removes the local session transcript and any subagent files.'
              );
      const continued = session.continuedFrom ?? [];
      const mergedNote =
        continued.length > 0
          ? ` ${t(
              'This merged session contains {0} continued segments; all of their transcripts and history index entries will be removed.',
              continued.length + 1
            )}`
          : '';
      const deleteLabel = t('Delete');
      const choice = await vscode.window.showWarningMessage(
        t(
          'Delete session "{0}"? {1} This cannot be undone.',
          truncate(session.title, 80),
          `${detail}${mergedNote}`
        ),
        { modal: true },
        deleteLabel
      );
      if (choice !== deleteLabel) return;
    }
    const adapter = service.adapterFor(session.agent);
    const opts = service.optionsFor(session.agent);
    await adapter.deleteSession(session, opts);
    panels.close(session);
    provider.refresh();
    output.appendLine(
      `[delete] agent=${session.agent} session=${session.id}`
    );
    vscode.window.setStatusBarMessage(t('Deleted session'), 3000);
  };

  const transferSessionToProject = async (
    arg: unknown,
    mode: TransferMode
  ): Promise<void> => {
    let session = asSession(arg);
    if (!session) {
      if ((await service.allSessions()).length === 0) {
        void vscode.window.showInformationMessage(t('No session history yet.'));
        return;
      }
      const picked = await pickSession(service, 'transfer');
      if (!picked) return;
      session = picked.session;
    }
    if (session.agent !== 'claude' && session.agent !== 'opencode') {
      showTransferUnsupported();
      return;
    }
    if (
      session.agent === 'claude' &&
      (!session.filePath || !isFile(session.filePath))
    ) {
      void vscode.window.showWarningMessage(
        t('This session has no transcript file to transfer.')
      );
      return;
    }

    const targetProject = await pickProjectPath(service, session.agent, {
      title:
        mode === 'move'
          ? t('Move Session to Another Project')
          : t('Copy Session to Another Project'),
      placeHolder: t('Choose the target project folder'),
      initialPath:
        mode === 'copy'
          ? session.projectPath
          : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      excludePath: mode === 'move' ? session.projectPath : undefined,
    });
    if (!targetProject) return;
    if (
      mode === 'move' &&
      session.projectPath &&
      normalizePathKey(targetProject) ===
        normalizePathKey(session.projectPath)
    ) {
      void vscode.window.showInformationMessage(
        t('The target project folder is the same as the current one.')
      );
      return;
    }

    if (mode === 'move') {
      const moveLabel = t('Move');
      const movePrompt =
        session.agent === 'opencode'
          ? t(
              'Move this session to "{0}"? Its stored project directory will be updated and subagent sessions will be moved with it. This cannot be undone.',
              targetProject
            )
          : t(
              'Move this session to "{0}"? The transcript, subagent files and history index will be moved, and the working directory recorded in the conversation will be rewritten. This cannot be undone.',
              targetProject
            );
      const choice = await vscode.window.showWarningMessage(
        movePrompt,
        { modal: true },
        moveLabel
      );
      if (choice !== moveLabel) return;
    }
    if (!(await ensureProjectFolder(targetProject))) return;

    const agentId = session.agent;
    const snapshot = await service.getSnapshot(agentId);
    const knownSessions = snapshot?.sessions ?? [];
    const opts = service.optionsFor(agentId);
    const sourceSession = session;
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title:
          mode === 'move' ? t('Moving session…') : t('Copying session…'),
        cancellable: false,
      },
      () =>
        sourceSession.agent === 'opencode'
          ? transferOpenCodeSession(
              sourceSession,
              opts,
              targetProject,
              mode
            )
          : transferClaudeSession(
              sourceSession,
              opts,
              targetProject,
              mode,
              knownSessions
            )
    );

    service.adapterFor(agentId).invalidateCaches();
    provider.refresh();
    output.appendLine(
      `[transfer] mode=${mode} session=${sourceSession.id} target=${targetProject} newId=${result.sessionId} files=${result.files} history=${result.historyEntries} sourceRemoved=${result.sourceRemoved}`
    );

    if (mode === 'move' && !result.sourceRemoved) {
      void vscode.window.showWarningMessage(
        t(
          'The session was copied to the target project, but the source files could not be removed: {0}',
          result.filePath
        )
      );
    } else if (mode === 'move') {
      vscode.window.setStatusBarMessage(
        t('Moved session to {0}', targetProject),
        4000
      );
    } else {
      void vscode.window.showInformationMessage(
        t(
          'Copied session with new ID {0} to {1}.',
          result.sessionId.slice(0, 8),
          targetProject
        )
      );
    }
    if (result.warning) {
      output.appendLine(`[transfer] history warning: ${result.warning}`);
      void vscode.window.showWarningMessage(
        t(
          'The session was transferred, but the history index could not be updated: {0}',
          result.warning
        )
      );
    }
  };

  const exportProjectHistory = async (arg?: unknown): Promise<void> => {
    const agentId = asAgentId(arg);
    if (agentId && agentId !== 'claude') {
      showArchiveUnsupported();
      return;
    }
    let project = asProject(arg);
    if (!project) {
      const picked = await pickProject(
        service,
        (candidate) =>
          candidate.agent === 'claude' &&
          candidate.sessions.some(
            (session) => Boolean(session.filePath)
          )
      );
      if (!picked) {
        void vscode.window.showInformationMessage(
          t(
            'No Claude Code sessions with transcript files are available to export.'
          )
        );
        return;
      }
      project = picked;
    }
    if (project.agent !== 'claude') {
      showArchiveUnsupported();
      return;
    }
    if (!project.path || !isDirectory(project.path)) {
      void vscode.window.showWarningMessage(
        t('The project folder does not exist or is not accessible: {0}', project.path)
      );
      return;
    }
    if (
      !project.sessions.some(
        (session) => session.filePath && isFile(session.filePath)
      )
    ) {
      void vscode.window.showInformationMessage(
        t('No Claude Code sessions with transcripts can be exported from this project.')
      );
      return;
    }

    const snapshot = await service.getSnapshot('claude');
    if (!snapshot) {
      void vscode.window.showInformationMessage(
        t('No Claude Code sessions with transcript files are available to export.')
      );
      return;
    }
    const exportTarget = project;
    const base = (safeBasename(exportTarget.path) || 'project').replace(
      /[\\/:*?"<>|\u0000-\u001f]/g,
      '-'
    );
    const defaultFile = path.join(
      os.homedir(),
      `${base}-history-${formatDate(Date.now())}.zip`
    );
    const picked = await vscode.window.showSaveDialog({
      title: t('Export Claude Code Project History'),
      saveLabel: t('Export History'),
      defaultUri: vscode.Uri.file(defaultFile),
      filters: { [t('ZIP archive')]: ['zip'] },
    });
    if (!picked) return;
    let destination = picked.fsPath;
    if (!destination.toLowerCase().endsWith('.zip')) {
      destination += '.zip';
    }

    const opts = service.optionsFor('claude');
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: t('Exporting project history…'),
        cancellable: false,
      },
      () =>
        exportClaudeProject(
          opts,
          exportTarget.path,
          snapshot.sessions,
          destination
        )
    );

    output.appendLine(
      `[export] project=${exportTarget.path} sessions=${result.sessions} files=${result.files} bytes=${result.bytes} file=${result.file}`
    );
    const reveal = t('Reveal in File Manager');
    const choice = await vscode.window.showInformationMessage(
      t(
        'Exported {0} session(s) to {1}.',
        result.sessions,
        result.file
      ),
      reveal
    );
    if (choice === reveal) {
      await vscode.commands.executeCommand(
        'revealFileInOS',
        vscode.Uri.file(result.file)
      );
    }
  };

  const importProjectHistory = async (): Promise<void> => {
    const picked = await vscode.window.showOpenDialog({
      title: t('Import Claude Code Project History'),
      openLabel: t('Import History'),
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: { [t('ZIP archive')]: ['zip'] },
    });
    if (!picked?.[0]) return;
    const archivePath = picked[0].fsPath;
    const manifest = await inspectProjectArchive(archivePath);
    const targetProject = await pickProjectPath(service, 'claude', {
      title: t('Import Project History'),
      placeHolder: t(
        'Choose the target project folder for the imported sessions'
      ),
      initialPath: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    });
    if (!targetProject) return;

    const conflict = await pickImportConflictStrategy();
    if (!conflict) return;

    const exportedAt =
      formatDateTime(Date.parse(manifest.exportedAt)) ||
      manifest.exportedAt ||
      t('Unknown');
    const detail = [
      t('Source project: {0}', manifest.sourceProject || t('Unknown')),
      t('Exported at: {0}', exportedAt),
    ].join('\n');
    const importLabel = t('Import');
    const choice = await vscode.window.showWarningMessage(
      t(
        'Import {0} session(s) into "{1}"?',
        manifest.sessions.length,
        targetProject
      ),
      { modal: true, detail },
      importLabel
    );
    if (choice !== importLabel) return;
    if (!(await ensureProjectFolder(targetProject))) return;

    const snapshot = await service.getSnapshot('claude');
    const opts = service.optionsFor('claude');
    const summary = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: t('Importing project history…'),
        cancellable: false,
      },
      () =>
        importProjectArchive(
          opts,
          archivePath,
          targetProject,
          conflict,
          snapshot?.sessions ?? []
        )
    );

    service.adapterFor('claude').invalidateCaches();
    provider.refresh();
    output.appendLine(
      `[import] archive=${archivePath} target=${targetProject} imported=${summary.imported} skipped=${summary.skipped} files=${summary.files} newIds=${summary.newSessionIds.length} history=${summary.historyEntries}`
    );
    if (summary.warning) {
      output.appendLine(`[import] history warning: ${summary.warning}`);
      void vscode.window.showWarningMessage(
        t(
          'The sessions were imported, but the history index could not be updated: {0}',
          summary.warning
        )
      );
    }

    const reveal = t('Reveal in File Manager');
    const message =
      summary.imported > 0
        ? t(
            'Imported {0} session(s) into {1}; skipped {2}.',
            summary.imported,
            targetProject,
            summary.skipped
          )
        : t(
            'No sessions were imported. {0} conflicting session(s) were skipped.',
            summary.skipped
          );
    const action = await vscode.window.showInformationMessage(
      message,
      reveal
    );
    if (action === reveal) {
      await vscode.commands.executeCommand(
        'revealFileInOS',
        vscode.Uri.file(targetProject)
      );
    }
  };

  const copySessionId = async (arg?: unknown): Promise<void> => {
    let session = asSession(arg);
    if (!session) {
      const picked = await pickSession(service, 'transcript');
      if (!picked) return;
      session = picked.session;
    }
    await vscode.env.clipboard.writeText(session.id);
    vscode.window.setStatusBarMessage(t('Copied session ID'), 2000);
  };

  const copyProjectPath = async (arg?: unknown): Promise<void> => {
    let target: string | undefined;
    const project = asProject(arg);
    if (project) {
      target = project.path;
    } else {
      const config = asConfigFile(arg);
      if (config) target = config.path;
    }
    if (!target) {
      const picked = await pickProject(service);
      target = picked?.path;
    }
    if (!target) return;
    await vscode.env.clipboard.writeText(target);
    vscode.window.setStatusBarMessage(t('Copied path'), 2000);
  };

  const openSessionFile = async (arg?: unknown): Promise<void> => {
    let session = asSession(arg);
    if (!session) {
      const picked = await pickSession(service, 'transcript');
      if (!picked) return;
      session = picked.session;
    }
    await openSessionFileAction(session);
  };

  const revealSessionFile = async (arg?: unknown): Promise<void> => {
    let session = asSession(arg);
    if (!session) {
      const picked = await pickSession(service, 'transcript');
      if (!picked) return;
      session = picked.session;
    }
    await revealSessionFileAction(session);
  };

  const revealProject = async (arg?: unknown): Promise<void> => {
    const project = asProject(arg) || (await pickProject(service));
    if (!project) return;
    await revealProjectAction(project.path);
  };

  const openAgentDataDir = async (arg?: unknown): Promise<void> => {
    const agentId = asAgentId(arg) || (await pickAgent(service));
    if (!agentId) return;
    const adapter = service.adapterFor(agentId);
    const opts = service.optionsFor(agentId);
    await openAgentDataDirAction(adapter.dataDir(opts));
  };

  const openAgentConfig = async (arg?: unknown): Promise<void> => {
    const agentId = asAgentId(arg) || (await pickAgent(service));
    if (!agentId) return;
    const adapter = service.adapterFor(agentId);
    const opts = service.optionsFor(agentId);
    const files = await adapter.listConfigFiles(opts);
    if (files.length === 0) {
      void vscode.window.showInformationMessage(
        t('This agent has no config files to open.')
      );
      return;
    }
    const picked = await pickConfigFile(
      files,
      t('Choose {0} config file', adapter.displayName)
    );
    if (picked) await openConfigFileAction(picked);
  };

  const openConfigFile = async (arg?: unknown): Promise<void> => {
    let config = asConfigFile(arg);
    if (!config) {
      const snapshots = await service.getSnapshots();
      const files = snapshots.flatMap((snapshot) =>
        snapshot.configs.map((file) => ({
          ...file,
          label: `${snapshot.agent.displayName} · ${file.label}`,
        }))
      );
      config = await pickConfigFile(files, t('Choose a config file'));
    }
    if (config) await openConfigFileAction(config);
  };

  const openProjectConfig = async (arg?: unknown): Promise<void> => {
    const project = asProject(arg) || (await pickProject(service));
    if (!project || !project.path) {
      void vscode.window.showInformationMessage(t('No project selected.'));
      return;
    }
    const files: ConfigFileInfo[] = [];
    const snapshots = await service.getSnapshots();
    for (const snapshot of snapshots) {
      const adapter = snapshot.agent;
      const opts = service.optionsFor(adapter.id);
      const all = await adapter.listConfigFiles(opts, project.path);
      for (const file of all) {
        if (file.scope !== 'project') continue;
        files.push({ ...file, label: `${adapter.displayName} · ${file.label}` });
      }
    }
    if (files.length === 0) {
      void vscode.window.showInformationMessage(
        t('No project-level config files found.')
      );
      return;
    }
    const picked = await pickConfigFile(
      files,
      t('Choose a project-level config file')
    );
    if (picked) await openConfigFileAction(picked);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'cliAgents.refresh',
      run(async () => {
        provider.refresh(true);
        output.appendLine('[refresh] refreshed');
      })
    ),
    vscode.commands.registerCommand(
      'cliAgents.searchSessions',
      run(async () => {
        if ((await service.allSessions()).length === 0) {
          void vscode.window.showInformationMessage(t('No session history yet.'));
          return;
        }
        const picked = await pickSession(service, 'resume');
        if (picked) await dispatchPicked(picked);
      })
    ),
    vscode.commands.registerCommand(
      'cliAgents.showCurrentProjectOnly',
      run(async () => setCurrentProjectOnly(true))
    ),
    vscode.commands.registerCommand(
      'cliAgents.showAllProjects',
      run(async () => setCurrentProjectOnly(false))
    ),
    vscode.commands.registerCommand('cliAgents.resumeSession', run(resumeSession)),
    vscode.commands.registerCommand(
      'cliAgents.openTranscript',
      run(openTranscript)
    ),
    vscode.commands.registerCommand('cliAgents.newSession', run(newSession)),
    vscode.commands.registerCommand(
      'cliAgents.deleteSession',
      run(deleteSession)
    ),
    vscode.commands.registerCommand(
      'cliAgents.moveSessionToProject',
      run(async (arg?: unknown) => transferSessionToProject(arg, 'move'))
    ),
    vscode.commands.registerCommand(
      'cliAgents.copySessionToProject',
      run(async (arg?: unknown) => transferSessionToProject(arg, 'copy'))
    ),
    vscode.commands.registerCommand(
      'cliAgents.exportProjectHistory',
      run(exportProjectHistory)
    ),
    vscode.commands.registerCommand(
      'cliAgents.importProjectHistory',
      run(importProjectHistory)
    ),
    vscode.commands.registerCommand(
      'cliAgents.openProject',
      run(async (arg?: unknown) => openProject(arg))
    ),
    vscode.commands.registerCommand(
      'cliAgents.openProjectCurrentWindow',
      run(async (arg?: unknown) => openProject(arg, false))
    ),
    vscode.commands.registerCommand(
      'cliAgents.openProjectNewWindow',
      run(async (arg?: unknown) => openProject(arg, true))
    ),
    vscode.commands.registerCommand(
      'cliAgents.showMoreSessions',
      run(async (key?: unknown) => {
        if (typeof key === 'string' && key) provider.showAll(key);
      })
    ),
    vscode.commands.registerCommand(
      'cliAgents.copySessionId',
      run(copySessionId)
    ),
    vscode.commands.registerCommand(
      'cliAgents.copyProjectPath',
      run(copyProjectPath)
    ),
    vscode.commands.registerCommand(
      'cliAgents.openSessionFile',
      run(openSessionFile)
    ),
    vscode.commands.registerCommand(
      'cliAgents.revealSessionFile',
      run(revealSessionFile)
    ),
    vscode.commands.registerCommand(
      'cliAgents.revealProject',
      run(revealProject)
    ),
    vscode.commands.registerCommand(
      'cliAgents.openAgentDataDir',
      run(openAgentDataDir)
    ),
    vscode.commands.registerCommand(
      'cliAgents.openAgentConfig',
      run(openAgentConfig)
    ),
    vscode.commands.registerCommand(
      'cliAgents.openConfigFile',
      run(openConfigFile)
    ),
    vscode.commands.registerCommand(
      'cliAgents.openProjectConfig',
      run(openProjectConfig)
    )
  );
}
