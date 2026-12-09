/**
 * 使用最小 vscode API mock 激活 dist/extension.js，验证：
 * - 激活不抛错
 * - 23 个命令全部注册
 * - 树根节点、Agent 子节点、项目/会话节点可真实构建
 *
 * 运行：pnpm smoke
 */
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { isRelatedProjectPath } from './core/util';

/* eslint-disable @typescript-eslint/no-explicit-any */

class MockTreeItem {
  id?: string;
  description?: string;
  iconPath?: unknown;
  tooltip?: unknown;
  command?: unknown;
  contextValue?: string;

  constructor(
    public label: any,
    public collapsibleState: any
  ) {}
}

class MockEventEmitter {
  event = () => ({ dispose() {} });
  fire(): void {}
  dispose(): void {}
}

class MockMarkdownString {
  value = '';
  appendMarkdown(value: string): this {
    this.value += value;
    return this;
  }
  appendText(value: string): this {
    this.value += value;
    return this;
  }
}

class MockThemeIcon {
  static File = 'file';
  static Folder = 'folder';
  constructor(public id: string) {}
}

class MockRelativePattern {
  constructor(
    public base: unknown,
    public pattern: string
  ) {}
}

const registered = new Map<string, (...args: any[]) => any>();
let capturedTreeProvider: any;
let capturedPanel: any;
const launchedTerminals: Array<{
  options: any;
  command: string;
  args: string[];
}> = [];
const executedCommands: Array<{ command: string; args: any[] }> = [];

const vscodeMock: any = {
  EventEmitter: MockEventEmitter,
  TreeItem: MockTreeItem,
  MarkdownString: MockMarkdownString,
  ThemeIcon: MockThemeIcon,
  RelativePattern: MockRelativePattern,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ViewColumn: { Active: -1, Beside: -2 },
  TerminalLocation: { Panel: 1, Editor: 2 },
  QuickPickItemKind: { Separator: -1, Default: 0 },
  ProgressLocation: { Notification: 15 },
  Uri: {
    file: (fsPath: string) => ({ fsPath, scheme: 'file' }),
  },
  commands: {
    registerCommand: (id: string, handler: (...args: any[]) => any) => {
      if (registered.has(id)) throw new Error(`重复注册命令: ${id}`);
      registered.set(id, handler);
      return { dispose() {} };
    },
    executeCommand: async (command: string, ...args: any[]) => {
      executedCommands.push({ command, args });
      return undefined;
    },
  },
  window: {
    createOutputChannel: () => ({
      appendLine() {},
      append() {},
      show() {},
      dispose() {},
    }),
    createTreeView: (_id: string, options: any) => {
      capturedTreeProvider = options.treeDataProvider;
      return {
        dispose() {},
        onDidChangeVisibility: () => ({ dispose() {} }),
        onDidExpandElement: () => ({ dispose() {} }),
        onDidCollapseElement: () => ({ dispose() {} }),
      };
    },
    onDidChangeTerminalShellIntegration: () => ({ dispose() {} }),
    onDidCloseTerminal: () => ({ dispose() {} }),
    createTerminal: (options: any) => {
      const launched = {
        options,
        command: '',
        args: [] as string[],
      };
      launchedTerminals.push(launched);
      return {
        show() {},
        sendText(command: string) {
          launched.command = command;
        },
        shellIntegration: {
          executeCommand(command: string, args: string[]) {
            launched.command = command;
            launched.args = args;
          },
        },
      };
    },
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => 'Run anyway',
    showErrorMessage: async () => undefined,
    showOpenDialog: async () => undefined,
    showSaveDialog: async () => undefined,
    showInputBox: async () => undefined,
    showQuickPick: async () => undefined,
    withProgress: async (_options: any, task: any) =>
      task({ report: () => undefined }, { isCancellationRequested: false }),
    createQuickPick: () => {
      throw new Error('smoke test 不应打开 QuickPick');
    },
    setStatusBarMessage: () => ({ dispose() {} }),
    createWebviewPanel: (_type: string, title: string) => {
      const panel: any = {
        title,
        webview: {
          html: '',
          cspSource: 'vscode-resource:',
          onDidReceiveMessage: () => ({ dispose() {} }),
        },
        onDidDispose: () => ({ dispose() {} }),
        reveal() {},
        dispose() {},
      };
      capturedPanel = panel;
      return panel;
    },
  },
  workspace: {
    workspaceFolders: [],
    getConfiguration: () => ({
      get: (_key: string, defaultValue: unknown) => defaultValue,
    }),
    createFileSystemWatcher: () => ({
      onDidChange: () => ({ dispose() {} }),
      onDidCreate: () => ({ dispose() {} }),
      onDidDelete: () => ({ dispose() {} }),
      dispose() {},
    }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
  },
  env: {
    language: 'en',
    clipboard: { writeText: async () => undefined },
    openExternal: async () => true,
  },
  l10n: {
    t: (message: string, ...args: any[]) =>
      message.replace(/\{(\d+)\}/g, (_match: string, index: string) =>
        String(args[Number(index)] ?? '')
      ),
  },
};

const NodeModule = require('module') as any;
const originalLoad = NodeModule._load;
NodeModule._load = function (
  request: string,
  parent: unknown,
  isMain: boolean
): any {
  if (request === 'vscode') return vscodeMock;
  return originalLoad.call(this, request, parent, isMain);
};

async function main(): Promise<void> {
  const extensionPath = path.join(__dirname, 'extension.js');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const extension = require(extensionPath) as {
    activate(context: any): void;
    deactivate(): void;
  };
  assert.strictEqual(typeof extension.activate, 'function', 'activate 导出');

  const context = {
    subscriptions: [] as any[],
    extensionUri: vscodeMock.Uri.file(path.join(__dirname, '..')),
  };
  extension.activate(context);
  assert(context.subscriptions.length > 0, '注册了 subscriptions');
  assert(capturedTreeProvider, '创建了树视图');
  assert.strictEqual(typeof capturedTreeProvider.getChildren, 'function');

  const expectedCommands = [
    'cliAgents.refresh',
    'cliAgents.searchSessions',
    'cliAgents.resumeSession',
    'cliAgents.openTranscript',
    'cliAgents.newSession',
    'cliAgents.deleteSession',
    'cliAgents.moveSessionToProject',
    'cliAgents.copySessionToProject',
    'cliAgents.exportProjectHistory',
    'cliAgents.importProjectHistory',
    'cliAgents.openProject',
    'cliAgents.openProjectCurrentWindow',
    'cliAgents.openProjectNewWindow',
    'cliAgents.showMoreSessions',
    'cliAgents.copySessionId',
    'cliAgents.copyProjectPath',
    'cliAgents.openSessionFile',
    'cliAgents.revealSessionFile',
    'cliAgents.revealProject',
    'cliAgents.openAgentDataDir',
    'cliAgents.openAgentConfig',
    'cliAgents.openConfigFile',
    'cliAgents.openProjectConfig',
  ];
  for (const command of expectedCommands) {
    assert(registered.has(command), `命令已注册: ${command}`);
  }

  const roots = (await capturedTreeProvider.getChildren()) as any[];
  assert(Array.isArray(roots), '根节点为数组');
  assert(roots.length > 0, '至少展示一个已配置的 Agent');
  assert.strictEqual(roots[0].toTreeItem().contextValue, 'cliAgent');

  let projectCount = 0;
  let sessionCount = 0;
  const allSessions: any[] = [];
  for (const root of roots) {
    const agentChildren = (await root.getChildren()) as any[];
    for (const child of agentChildren) {
      const item = child.toTreeItem();
      assert(item.label, '节点有 label');
      if (child.project) {
        projectCount += 1;
        const sessionNodes = (await child.getChildren()) as any[];
        for (const sessionNode of sessionNodes) {
          const sessionItem = sessionNode.toTreeItem();
          if (sessionItem.contextValue === 'cliSession') {
            sessionCount += 1;
            allSessions.push(sessionNode.session);
            assert(sessionItem.label, '会话节点有 label');
            assert(sessionItem.command, '会话节点带双击命令');
          }
        }
      }
    }
  }

  const chosen = allSessions
    .filter(
      (session) =>
        session.filePath &&
        session.projectPath &&
        fs.existsSync(session.filePath) &&
        fs.existsSync(session.projectPath)
    )
    .sort((a, b) => Number(a.size || 0) - Number(b.size || 0))[0];

  if (chosen) {
    const resume = registered.get('cliAgents.resumeSession');
    assert(resume, 'resumeSession 命令');
    await resume!(chosen);
    assert.strictEqual(launchedTerminals.length, 1, '恢复会话创建终端');
    const launched = launchedTerminals[0];
    assert.strictEqual(
      launched.options.cwd.fsPath,
      chosen.projectPath,
      '终端工作目录为会话项目'
    );
    assert.strictEqual(
      launched.options.location,
      2,
      '终端默认在当前编辑器组打开'
    );
    assert(launched.command, '恢复会话使用可执行命令');
    assert(
      launched.args.includes(chosen.id) ||
        launched.args.some((arg: string) => arg.includes(chosen.id)),
      '恢复参数包含会话 ID'
    );

    const openFolder = registered.get('cliAgents.openProjectCurrentWindow');
    assert(openFolder, 'openProjectCurrentWindow 命令');
    executedCommands.length = 0;
    await openFolder!(chosen);
    assert.strictEqual(executedCommands.length, 1, '打开目录调用一次');
    assert.strictEqual(executedCommands[0].command, 'vscode.openFolder');
    assert.strictEqual(
      executedCommands[0].args[0].fsPath,
      chosen.projectPath,
      '打开目录路径'
    );
    assert.strictEqual(
      executedCommands[0].args[1].forceNewWindow,
      false,
      '当前窗口打开'
    );

    const openTranscript = registered.get('cliAgents.openTranscript');
    assert(openTranscript, 'openTranscript 命令');
    await openTranscript!(chosen);
    assert(capturedPanel, '创建了 Webview');
    const html = capturedPanel.webview.html as string;
    assert(html.includes('Content-Security-Policy'), 'Webview 包含 CSP');
    assert(html.includes('class="toolbar"'), 'Webview 包含工具栏');
    assert(html.includes('data-action="resume"'), 'Webview 包含恢复按钮');
    console.log(
      `主链路验证：会话 ${String(chosen.id).slice(
        0,
        8
      )}，转录 HTML ${html.length} 字符。`
    );

    // 工作区感知：当前打开的目录应置顶并自动展开
    vscodeMock.workspace.workspaceFolders = [
      { uri: vscodeMock.Uri.file(chosen.projectPath), name: 'demo', index: 0 },
    ];
    capturedTreeProvider.resetWorkspaceContext();
    const workspaceRoots = (await capturedTreeProvider.getChildren()) as any[];
    const currentAgent = workspaceRoots.find((root: any) =>
      root.snapshot.projects.some(
        (project: any) => project.path === chosen.projectPath
      )
    );
    assert(currentAgent, '找到当前工作区对应的 Agent');
    assert.strictEqual(
      currentAgent.toTreeItem().collapsibleState,
      2,
      '当前工作区 Agent 自动展开'
    );
    const workspaceChildren = (await currentAgent.getChildren()) as any[];
    const projectNodes = workspaceChildren.filter((node: any) => node.project);
    assert(projectNodes.length > 0, '当前 Agent 有项目节点');
    const currentIndex = projectNodes.findIndex(
      (node: any) => node.project.path === chosen.projectPath
    );
    assert(currentIndex >= 0, '找到当前工作区项目节点');
    for (let i = 0; i < currentIndex; i += 1) {
      assert(
        isRelatedProjectPath(
          projectNodes[i].project.path,
          chosen.projectPath,
          process.platform
        ),
        '当前工作区项目置顶'
      );
    }
    const currentProjectNode = projectNodes[currentIndex];
    assert.strictEqual(
      currentProjectNode.toTreeItem().collapsibleState,
      2,
      '当前工作区项目自动展开'
    );
    assert(
      String(currentProjectNode.toTreeItem().description).includes(
        'Current workspace'
      ),
      '项目描述标记当前工作区'
    );
    capturedTreeProvider.noteCollapse(currentProjectNode);
    assert.strictEqual(
      currentProjectNode.toTreeItem().collapsibleState,
      1,
      '用户折叠后保持折叠'
    );
    capturedTreeProvider.noteExpand(currentProjectNode);
    assert.strictEqual(
      currentProjectNode.toTreeItem().collapsibleState,
      2,
      '重新展开后恢复'
    );
    console.log(`工作区感知：${chosen.projectPath} 自动展开并置顶。`);

    // 中文本地化：复用已激活的 translator，仅替换 l10n.t 查表实现
    const zhBundle = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, '..', 'l10n', 'bundle.l10n.zh-cn.json'),
        'utf8'
      )
    ) as Record<string, string>;
    vscodeMock.l10n.t = (message: string, ...args: any[]) => {
      const template = zhBundle[message] ?? message;
      return template.replace(/\{(\d+)\}/g, (_match: string, index: string) =>
        String(args[Number(index)] ?? '')
      );
    };
    const zhAgentDescription = String(
      currentAgent.toTreeItem().description
    );
    assert(
      zhAgentDescription.includes('已安装') ||
        zhAgentDescription.includes('未找到 CLI'),
      '中文 Agent 描述'
    );
    const zhProjectDescription = String(
      currentProjectNode.toTreeItem().description
    );
    assert(zhProjectDescription.includes('个会话'), '中文会话数量');
    assert(zhProjectDescription.includes('当前工作区'), '中文当前工作区');
    console.log('中文本地化：Agent/项目描述与占位符正确。');
  } else {
    console.log('本机无可用真实会话，跳过终端/Webview 主链路验证。');
  }

  console.log(
    `激活成功：${registered.size} 个命令，${roots.length} 个 Agent，${projectCount} 个项目，${sessionCount} 个会话节点。`
  );
  extension.deactivate();
}

main().catch((error) => {
  console.error('冒烟测试失败：', error);
  process.exitCode = 1;
});
