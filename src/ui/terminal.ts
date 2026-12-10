import * as vscode from 'vscode';
import { TerminalOpenLocation } from '../core/types';
import { buildCommandLine } from '../core/util';

export function createAgentTerminal(
  name: string,
  cwd: string,
  icon: string,
  openLocation: TerminalOpenLocation = 'editorActive'
): vscode.Terminal {
  const location =
    openLocation === 'panel'
      ? vscode.TerminalLocation.Panel
      : openLocation === 'editorActive'
        ? vscode.TerminalLocation.Editor
        : { viewColumn: vscode.ViewColumn.Beside };
  return vscode.window.createTerminal({
    name,
    cwd: vscode.Uri.file(cwd),
    iconPath: new vscode.ThemeIcon(icon),
    location,
    isTransient: false,
  });
}

export interface RunCommandOptions {
  /** Close the terminal when the agent process exits (requires Shell Integration) */
  closeOnExit?: boolean;
}

/** When Shell Integration is unavailable, append a shell exit command so the terminal closes when the agent exits */
function shellExitSuffix(): string {
  const shell = (vscode.env.shell || '').toLowerCase();
  return /(^|[\\/])cmd\.exe$/.test(shell) ? ' & exit' : '; exit';
}

function watchExecutionEnd(
  terminal: vscode.Terminal,
  execution: vscode.TerminalShellExecution
): void {
  let endListener: vscode.Disposable | undefined;
  let closeListener: vscode.Disposable | undefined;
  const cleanup = (): void => {
    endListener?.dispose();
    closeListener?.dispose();
  };

  endListener = vscode.window.onDidEndTerminalShellExecution((event) => {
    if (event.terminal !== terminal) return;
    if (event.execution !== execution) return;
    cleanup();
    terminal.dispose();
  });
  closeListener = vscode.window.onDidCloseTerminal((closed) => {
    if (closed !== terminal) return;
    cleanup();
  });
}

/**
 * Prefer parameterized execution through shell integration to avoid cross-shell quoting issues;
 * fall back to sendText when the terminal is not ready or the host does not support it.
 */
export function runCommandInTerminal(
  terminal: vscode.Terminal,
  command: string,
  args: string[],
  options: RunCommandOptions = {}
): void {
  let finished = false;

  const sendTextFallback = (): void => {
    let line = buildCommandLine(command, args, process.platform);
    if (options.closeOnExit) line += shellExitSuffix();
    terminal.sendText(line, true);
  };

  const execute = (): void => {
    if (finished) return;
    finished = true;
    const integration = terminal.shellIntegration;
    if (integration) {
      try {
        const execution = integration.executeCommand(command, args);
        if (options.closeOnExit && execution) {
          watchExecutionEnd(terminal, execution);
        }
        return;
      } catch {
        // fall back to text when Shell Integration rejects execution
      }
    }
    sendTextFallback();
  };

  if (terminal.shellIntegration) {
    execute();
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  const integrationListener = vscode.window.onDidChangeTerminalShellIntegration(
    (event) => {
      if (event.terminal !== terminal) return;
      integrationListener.dispose();
      if (timer) clearTimeout(timer);
      execute();
    }
  );
  const closeListener = vscode.window.onDidCloseTerminal((closed) => {
    if (closed !== terminal) return;
    closeListener.dispose();
    integrationListener.dispose();
    if (timer) clearTimeout(timer);
    finished = true;
  });

  timer = setTimeout(() => {
    integrationListener.dispose();
    execute();
  }, 2500);
}
