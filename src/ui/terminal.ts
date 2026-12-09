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

/**
 * 优先使用 shell integration 的参数化执行，避免跨 shell 的引号转义问题；
 * 终端尚未就绪或宿主不支持时退回 sendText。
 */
export function runCommandInTerminal(
  terminal: vscode.Terminal,
  command: string,
  args: string[]
): void {
  let finished = false;

  const execute = (): void => {
    if (finished) return;
    finished = true;
    const integration = terminal.shellIntegration;
    if (integration) {
      try {
        integration.executeCommand(command, args);
        return;
      } catch {
        // Shell Integration 拒绝执行时退回文本方式
      }
    }
    terminal.sendText(buildCommandLine(command, args, process.platform), true);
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
