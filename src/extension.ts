import * as path from 'path';
import * as vscode from 'vscode';
import { AgentService } from './core/agentService';
import { claimResumeHandoff } from './core/handoff';
import { setTranslator, t } from './core/i18n';
import { registerCommands } from './commands';
import {
  CURRENT_PROJECT_ONLY_STATE_KEY,
  SessionsTreeProvider,
} from './views/sessionsTree';
import { resumeSessionAction } from './ui/actions';
import { TranscriptPanelManager } from './ui/transcriptPanel';

let output: vscode.OutputChannel | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel('CLI Agent Sessions');
  output = channel;
  context.subscriptions.push(channel);
  setTranslator((message, ...args) => vscode.l10n.t(message, ...args));

  const service = new AgentService();
  const provider = new SessionsTreeProvider(service, channel);
  const currentProjectOnly =
    context.workspaceState.get<boolean>(
      CURRENT_PROJECT_ONLY_STATE_KEY,
      false
    ) === true;
  provider.setCurrentProjectOnly(currentProjectOnly);
  void vscode.commands.executeCommand(
    'setContext',
    'cliAgents.currentProjectOnly',
    currentProjectOnly
  );
  const handoffDir = path.join(
    context.globalStorageUri.fsPath,
    'resume-handoff'
  );
  const treeView = vscode.window.createTreeView('cliAgentsSessions', {
    treeDataProvider: provider,
    showCollapseAll: true,
  });
  context.subscriptions.push(
    treeView,
    treeView.onDidExpandElement((event) => provider.noteExpand(event.element)),
    treeView.onDidCollapseElement((event) =>
      provider.noteCollapse(event.element)
    ),
    vscode.workspace.onDidChangeWorkspaceFolders(() =>
      provider.resetWorkspaceContext()
    )
  );

  const panels = new TranscriptPanelManager(service, channel, handoffDir);
  registerCommands(context, {
    service,
    provider,
    panels,
    output: channel,
    handoffDir,
  });

  const watcherDisposables: vscode.Disposable[] = [];
  let refreshTimer: NodeJS.Timeout | undefined;

  const scheduleRefresh = (): void => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      provider.refresh();
    }, 1200);
  };

  const disposeWatchers = (): void => {
    for (const disposable of watcherDisposables.splice(0)) {
      try {
        disposable.dispose();
      } catch {
        // ignore
      }
    }
  };

  const watch = (base: string, pattern: string): void => {
    try {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(base), pattern)
      );
      watcherDisposables.push(
        watcher,
        watcher.onDidChange(scheduleRefresh),
        watcher.onDidCreate(scheduleRefresh),
        watcher.onDidDelete(scheduleRefresh)
      );
    } catch (error) {
      channel.appendLine(
        `[watch] cannot watch ${base} (${pattern}): ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  };

  const setupWatchers = (): void => {
    disposeWatchers();

    const watchData = (agentId: 'claude' | 'codex' | 'antigravity' | 'copilot' |
      'openclaude' | 'qoder' | 'kimi' | 'trae' | 'minimax' | 'opencode', patterns: string[]): void => {
      const opts = service.optionsFor(agentId);
      const dir = service.adapterFor(agentId).dataDir(opts);
      for (const pattern of patterns) watch(dir, pattern);
    };

    watchData('claude', ['**/*.jsonl']);
    watchData('codex', ['**/*.jsonl']);
    watchData('antigravity', ['brain/**', 'history.jsonl', 'cache/**']);
    watchData('copilot', ['session-state/**', 'chats/**']);
    watchData('openclaude', ['**/*.jsonl']);
    watchData('qoder', ['**/*.jsonl']);
    watchData('kimi', ['sessions/**', 'session_index.jsonl']);
    watchData('trae', ['sessions/**', 'archived_sessions/**']);
    watchData('minimax', [
      'v2/sessions/**',
      'v2/sqlite/**',
      'sessions/**',
      'sqlite/**',
    ]);
    watchData('opencode', ['opencode.db*', 'storage/**/*.json']);

    for (const agentId of ['claude', 'openclaude', 'qoder'] as const) {
      const opts = service.optionsFor(agentId);
      const root = path.dirname(service.adapterFor(agentId).dataDir(opts));
      watch(root, 'history.jsonl');
    }

    const claudeOptions = service.optionsFor('claude');
    const codexOptions = service.optionsFor('codex');
    const codexHome = path.join(codexOptions.homeDir, '.codex');
    watch(claudeOptions.homeDir, '.claude.json');
    watch(codexHome, 'state*.sqlite*');
  };

  // The extension activates on onStartupFinished; file watchers start when the view first becomes visible,
  // so every window does not create all watchers just for cross-window resume.
  let watchersStarted = false;
  const ensureWatchers = (): void => {
    if (watchersStarted) return;
    watchersStarted = true;
    setupWatchers();
  };
  context.subscriptions.push(
    treeView.onDidChangeVisibility(() => {
      if (treeView.visible) ensureWatchers();
    })
  );
  if (treeView.visible) ensureWatchers();

  const resumeHandedOffSession = async (): Promise<void> => {
    const workspacePaths = (vscode.workspace.workspaceFolders ?? []).map(
      (folder) => folder.uri.fsPath
    );
    if (workspacePaths.length === 0) return;
    const claimed = await claimResumeHandoff(handoffDir, workspacePaths);
    if (!claimed) return;
    channel.appendLine(
      `[handoff] claimed ${claimed.session.agent} session=${claimed.session.id} project=${claimed.session.projectPath}`
    );
    try {
      const snapshot = await service.getSnapshot(claimed.session.agent);
      const current = snapshot?.sessions.find(
        (session) =>
          session.id === claimed.session.id ||
          session.continuedFrom?.includes(claimed.session.id)
      );
      const session = current
        ? { ...current, projectPath: claimed.session.projectPath }
        : claimed.session;
      await resumeSessionAction(session, service, channel, {
        handoffDir,
        allowProjectHandoff: false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      channel.appendLine(`[handoff] failed: ${message}`);
      void vscode.window.showErrorMessage(
        t('Failed to resume the handed-off session: {0}', message)
      );
    }
  };
  void resumeHandedOffSession();

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('cliAgents')) return;
      if (
        event.affectsConfiguration('cliAgents.workspace.autoExpand')
      ) {
        provider.resetWorkspaceContext();
      }
      if (watchersStarted) setupWatchers();
      provider.refresh(true);
    }),
    {
      dispose: () => {
        if (refreshTimer) clearTimeout(refreshTimer);
        disposeWatchers();
      },
    }
  );

  channel.appendLine(
    `[activate] CLI Agent Sessions activated (platform=${process.platform})`
  );
}

export function deactivate(): void {
  output?.appendLine('[deactivate] CLI Agent Sessions deactivated');
}
