import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentService } from '../core/agentService';
import {
  createResumeHandoff,
  removeResumeHandoff,
} from '../core/handoff';
import { t } from '../core/i18n';
import { ConfigFileInfo, SessionInfo } from '../core/types';
import { isRelatedProjectPath, truncate } from '../core/util';
import { createAgentTerminal, runCommandInTerminal } from './terminal';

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

function terminalTitle(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim();
  return truncate(clean || t('Session'), 40);
}

function log(output: vscode.OutputChannel, message: string): void {
  output.appendLine(`[${new Date().toISOString()}] ${message}`);
}

async function ensureWorkingDirectory(
  session: SessionInfo
): Promise<string | undefined> {
  if (session.projectPath && isDirectory(session.projectPath)) {
    return session.projectPath;
  }
  const message = session.projectPath
    ? t(
        'The session project folder does not exist or is not accessible: {0}',
        session.projectPath
      )
    : t("Unable to determine the session's project folder.");
  const chooseFolder = t('Choose Folder…');
  const choice = await vscode.window.showWarningMessage(
    `${message} ${t('Please choose a working directory to resume the session.')}`,
    chooseFolder,
    t('Cancel')
  );
  if (choice !== chooseFolder) return undefined;
  const defaultUri = vscode.workspace.workspaceFolders?.[0]?.uri;
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: t('Choose working directory'),
    defaultUri,
  });
  return picked?.[0]?.fsPath;
}

export interface ResumeSessionOptions {
  /** Storage directory for cross-window resume requests (extension globalStorage) */
  handoffDir?: string;
  /** Whether to hand off to a new window when the project is outside the current window (disabled in the target window) */
  allowProjectHandoff?: boolean;
}

function isProjectInCurrentWindow(projectPath: string): boolean {
  const folders = vscode.workspace.workspaceFolders ?? [];
  return folders.some((folder) =>
    isRelatedProjectPath(
      projectPath,
      folder.uri.fsPath,
      process.platform
    )
  );
}

export async function resumeSessionAction(
  session: SessionInfo,
  service: AgentService,
  output: vscode.OutputChannel,
  options: ResumeSessionOptions = {}
): Promise<void> {
  const adapter = service.adapterFor(session.agent);
  const opts = service.optionsFor(session.agent);
  const snapshot = await service.getSnapshot(session.agent);

  // If the requested session was merged into a newer continued session, always resume the latest one.
  const latest = snapshot?.sessions.find(
    (candidate) =>
      candidate.id === session.id ||
      candidate.continuedFrom?.includes(session.id)
  );
  const activeSession: SessionInfo = latest
    ? {
        ...latest,
        title: latest.title || session.title,
        projectPath: latest.projectPath || session.projectPath,
      }
    : session;

  const cwd = await ensureWorkingDirectory(activeSession);
  if (!cwd) return;
  const targetSession: SessionInfo =
    cwd === activeSession.projectPath
      ? activeSession
      : { ...activeSession, projectPath: cwd };

  // Project is outside the current window: write a one-shot handoff request and open the project in a new VS Code window,
  // the new window reads the request on startup and resumes the session in the correct project context.
  if (
    options.allowProjectHandoff !== false &&
    service.resumeProjectInNewWindow &&
    options.handoffDir &&
    !isProjectInCurrentWindow(cwd)
  ) {
    const handoffFile = await createResumeHandoff(
      options.handoffDir,
      targetSession
    );
    try {
      await openProjectAction(cwd, true);
    } catch (error) {
      await removeResumeHandoff(handoffFile);
      throw error;
    }
    log(
      output,
      `handoff ${adapter.id} session=${targetSession.id} cwd=${cwd} file=${handoffFile}`
    );
    vscode.window.setStatusBarMessage(
      t('Opening the project in a new window and resuming the session…'),
      5000
    );
    return;
  }

  if (snapshot && !snapshot.status.found) {
    const runAnyway = t('Run anyway');
    const openSettings = t('Open Settings');
    const choice = await vscode.window.showWarningMessage(
      t(
        'Could not find `{0}` in PATH. Specify the executable path in setting cliAgents.{1}.binaryPath, or try running anyway.',
        opts.binaryPath,
        activeSession.agent
      ),
      runAnyway,
      openSettings
    );
    if (choice === openSettings) {
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        `cliAgents.${activeSession.agent}.binaryPath`
      );
      return;
    }
    if (choice !== runAnyway) return;
  }

  const terminal = createAgentTerminal(
    `${adapter.displayName} · ${terminalTitle(targetSession.title)}`,
    cwd,
    adapter.icon,
    service.terminalOpenLocation
  );
  terminal.show();
  const command = adapter.resumeCommand(targetSession, opts);
  runCommandInTerminal(terminal, command.command, command.args, {
    closeOnExit: service.closeTerminalOnAgentExit,
  });
  log(
    output,
    `resume ${adapter.id} session=${targetSession.id} cwd=${cwd} command=${command.command} ${command.args.join(' ')}`
  );
}

export async function openProjectAction(
  projectPath: string,
  forceNewWindow: boolean
): Promise<void> {
  if (!projectPath) {
    void vscode.window.showWarningMessage(
      t('This session has no project folder.')
    );
    return;
  }
  if (!isDirectory(projectPath)) {
    void vscode.window.showErrorMessage(
      t(
        'The project folder does not exist or is not accessible: {0}',
        projectPath
      )
    );
    return;
  }
  await vscode.commands.executeCommand(
    'vscode.openFolder',
    vscode.Uri.file(projectPath),
    { forceNewWindow }
  );
}

export async function openSessionFileAction(
  session: SessionInfo
): Promise<void> {
  if (!session.filePath || !isFile(session.filePath)) {
    void vscode.window.showWarningMessage(
      t(
        'The transcript file for this session could not be found. It may have been deleted.'
      )
    );
    return;
  }
  await vscode.window.showTextDocument(vscode.Uri.file(session.filePath), {
    preview: false,
  });
}

export async function revealSessionFileAction(
  session: SessionInfo
): Promise<void> {
  if (!session.filePath || !isFile(session.filePath)) {
    void vscode.window.showWarningMessage(
      t('The transcript file could not be found.')
    );
    return;
  }
  await vscode.commands.executeCommand(
    'revealFileInOS',
    vscode.Uri.file(session.filePath)
  );
}

export async function revealProjectAction(
  projectPath: string
): Promise<void> {
  if (!projectPath || !isDirectory(projectPath)) {
    void vscode.window.showWarningMessage(
      t('The project folder does not exist.')
    );
    return;
  }
  await vscode.commands.executeCommand(
    'revealFileInOS',
    vscode.Uri.file(projectPath)
  );
}

export async function openAgentDataDirAction(
  dataDir: string
): Promise<void> {
  if (!dataDir || !isDirectory(dataDir)) {
    void vscode.window.showWarningMessage(
      t('The data directory does not exist: {0}', dataDir)
    );
    return;
  }
  await vscode.env.openExternal(vscode.Uri.file(dataDir));
}

export async function openConfigFileAction(
  file: ConfigFileInfo
): Promise<void> {
  if (file.exists && isFile(file.path)) {
    await vscode.window.showTextDocument(vscode.Uri.file(file.path), {
      preview: false,
    });
    return;
  }
  const reveal = t('Reveal in File Manager');
  const copyPath = t('Copy Path');
  const choice = await vscode.window.showWarningMessage(
    t('The config file has not been created yet: {0}', file.path),
    reveal,
    copyPath
  );
  if (choice === copyPath) {
    await vscode.env.clipboard.writeText(file.path);
  } else if (choice === reveal) {
    await vscode.commands.executeCommand(
      'revealFileInOS',
      vscode.Uri.file(path.dirname(file.path))
    );
  }
}
