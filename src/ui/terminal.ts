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
  /** Agent 进程退出后关闭终端（依赖 Shell Integration） */
  closeOnExit?: boolean;
}

/** 无 Shell Integration 时追加 shell 退出命令，确保 Agent 退出后终端关闭 */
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
 * 优先使用 shell integration 的参数化执行，避免跨 shell 的引号转义问题；
 * 终端尚未就绪或宿主不支持时退回 sendText。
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
        // Shell Integration 拒绝执行时退回文本方式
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
