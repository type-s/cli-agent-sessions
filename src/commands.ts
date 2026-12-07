import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentService } from './core/agentService';
import { t } from './core/i18n';
import {
  AgentId,
  ConfigFileInfo,
  ProjectGroup,
  SessionInfo,
} from './core/types';
import { truncate } from './core/util';
import { SessionsTreeProvider } from './views/sessionsTree';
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
  pickProject,
  pickSession,
} from './ui/pickers';
import { createAgentTerminal, runCommandInTerminal } from './ui/terminal';
import { TranscriptPanelManager } from './ui/transcriptPanel';

interface CommandDependencies {
  service: AgentService;
  provider: SessionsTreeProvider;
  panels: TranscriptPanelManager;
  output: vscode.OutputChannel;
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
    (record.agent === 'claude' || record.agent === 'codex') &&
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
  if (value === 'claude' || value === 'codex') return value;
  if (value instanceof AgentNode) return value.snapshot.agent.id;
  if (value && typeof value === 'object') {
    const record = value as Record<string, any>;
    if (record.agent?.id === 'claude' || record.agent?.id === 'codex') {
      return record.agent.id;
    }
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
  const { service, provider, panels, output } = deps;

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

  const dispatchPicked = async (
    picked: PickedSessionAction
  ): Promise<void> => {
    if (picked.action === 'resume') {
      await resumeSessionAction(picked.session, service, output);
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
      await resumeSessionAction(session, service, output);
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
      adapter.icon
    );
    terminal.show();
    const command = adapter.newSessionCommand(opts, prompt.trim() || undefined);
    runCommandInTerminal(terminal, command.command, command.args);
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
        session.agent === 'claude'
          ? t(
              'This removes the transcript, subagent transcripts and the history index entry.'
            )
          : t(
              'This removes the rollout file and attempts to remove the Codex thread record.'
            );
      const deleteLabel = t('Delete');
      const choice = await vscode.window.showWarningMessage(
        t(
          'Delete session "{0}"? {1} This cannot be undone.',
          truncate(session.title, 80),
          detail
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
    for (const agentId of ['claude', 'codex'] as AgentId[]) {
      const adapter = service.adapterFor(agentId);
      const opts = service.optionsFor(agentId);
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
        provider.refresh();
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
