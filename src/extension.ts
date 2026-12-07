import * as path from 'path';
import * as vscode from 'vscode';
import { AgentService } from './core/agentService';
import { setTranslator } from './core/i18n';
import { registerCommands } from './commands';
import { SessionsTreeProvider } from './views/sessionsTree';
import { TranscriptPanelManager } from './ui/transcriptPanel';

let output: vscode.OutputChannel | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel('CLI Agent Sessions');
  output = channel;
  context.subscriptions.push(channel);
  setTranslator((message, ...args) => vscode.l10n.t(message, ...args));

  const service = new AgentService();
  const provider = new SessionsTreeProvider(service, channel);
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

  const panels = new TranscriptPanelManager(service, channel);
  registerCommands(context, { service, provider, panels, output: channel });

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
    const claudeOptions = service.optionsFor('claude');
    const codexOptions = service.optionsFor('codex');
    const claudeHome = path.join(claudeOptions.homeDir, '.claude');
    const codexHome = path.join(codexOptions.homeDir, '.codex');
    const claudeProjects = service.adapterFor('claude').dataDir(claudeOptions);
    const codexSessions = service.adapterFor('codex').dataDir(codexOptions);

    watch(claudeProjects, '**/*.jsonl');
    watch(claudeHome, 'history.jsonl');
    watch(claudeOptions.homeDir, '.claude.json');
    watch(codexSessions, '**/*.jsonl');
    watch(codexHome, 'state*.sqlite*');
  };

  setupWatchers();

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('cliAgents')) return;
      if (
        event.affectsConfiguration('cliAgents.workspace.autoExpand')
      ) {
        provider.resetWorkspaceContext();
      }
      setupWatchers();
      provider.refresh();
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
