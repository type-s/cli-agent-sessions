import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentService } from '../core/agentService';
import { t } from '../core/i18n';
import { ImportConflictStrategy } from '../core/transfer';
import {
  AgentId,
  ConfigFileInfo,
  ProjectGroup,
  SessionInfo,
} from '../core/types';
import { formatRelativeTime, normalizePathKey } from '../core/util';

interface SessionPickItem extends vscode.QuickPickItem {
  session?: SessionInfo;
  searchText?: string;
  note?: boolean;
}

interface AgentPickItem extends vscode.QuickPickItem {
  agentId: AgentId;
}

interface DirectoryPickItem extends vscode.QuickPickItem {
  directory?: string;
  browse?: boolean;
  manual?: boolean;
}

interface ProjectPickItem extends vscode.QuickPickItem {
  project: ProjectGroup;
}

export interface PickedSessionAction {
  session: SessionInfo;
  action: 'resume' | 'transcript' | 'openFolder';
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export async function pickAgent(
  service: AgentService
): Promise<AgentId | undefined> {
  const snapshots = await service.getSnapshots();
  const items: AgentPickItem[] = snapshots.map((snapshot) => ({
    label: snapshot.agent.displayName,
    description: snapshot.status.found
      ? t('Installed · {0} sessions', snapshot.sessions.length)
      : snapshot.status.dataExists
        ? t('CLI not found · {0} sessions', snapshot.sessions.length)
        : t('CLI not found'),
    detail: snapshot.status.dataDir,
    iconPath: new vscode.ThemeIcon(snapshot.agent.icon),
    agentId: snapshot.agent.id,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: t('Choose an Agent CLI'),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return picked?.agentId;
}

export async function pickDirectory(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const defaultUri = folders[0]?.uri;

  if (folders.length === 0) {
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: t('Choose Project Folder'),
    });
    return picked?.[0]?.fsPath;
  }

  const items: DirectoryPickItem[] = folders.map((folder) => ({
    label: path.basename(folder.uri.fsPath),
    description: t('Current workspace'),
    detail: folder.uri.fsPath,
    directory: folder.uri.fsPath,
    iconPath: vscode.ThemeIcon.Folder,
  }));
  items.push(
    {
      label: t('Choose another folder…'),
      description: t('Browse the file system'),
      browse: true,
      iconPath: new vscode.ThemeIcon('folder-opened'),
    },
    {
      label: t('Enter a path manually…'),
      description: t("Enter the project folder's absolute path"),
      manual: true,
      iconPath: new vscode.ThemeIcon('edit'),
    }
  );

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: t('Choose a project folder'),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return undefined;
  if (picked.directory) return picked.directory;
  if (picked.browse) {
    const result = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: t('Choose Project Folder'),
      defaultUri,
    });
    return result?.[0]?.fsPath;
  }
  if (picked.manual) {
    const value = await vscode.window.showInputBox({
      prompt: t('Enter the absolute path of the project folder'),
      value: defaultUri?.fsPath ?? '',
      ignoreFocusOut: true,
      validateInput: (input) => {
        const trimmed = input.trim();
        if (!trimmed) return t('Please enter a folder path.');
        if (!path.isAbsolute(trimmed)) return t('Please enter an absolute path.');
        if (!isDirectory(trimmed)) return t('The folder does not exist.');
        return undefined;
      },
    });
    return value?.trim();
  }
  return undefined;
}

export interface ProjectPathPickOptions {
  title?: string;
  placeHolder?: string;
  initialPath?: string;
  excludePath?: string;
  includeWorkspace?: boolean;
}

/**
 * Choose a target project directory from existing projects, the current workspace, the file system, or manual input.
 * May return an absolute path that does not exist yet; the caller decides whether to create it.
 */
export async function pickProjectPath(
  service: AgentService,
  agentId: AgentId,
  options: ProjectPathPickOptions = {}
): Promise<string | undefined> {
  const excludeKey = options.excludePath
    ? normalizePathKey(options.excludePath)
    : '';
  const seen = new Set<string>();
  const items: DirectoryPickItem[] = [];

  const projects = (await service.allProjects())
    .filter((project) => project.agent === agentId && project.path)
    .sort((a, b) => b.lastActive - a.lastActive);
  for (const project of projects) {
    const key = normalizePathKey(project.path);
    if (!key || key === excludeKey || seen.has(key)) continue;
    seen.add(key);
    items.push({
      label: project.label,
      description: t('{0} sessions', project.sessions.length),
      detail: project.path,
      directory: project.path,
      iconPath: vscode.ThemeIcon.Folder,
    });
  }

  if (options.includeWorkspace !== false) {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const key = normalizePathKey(folder.uri.fsPath);
      if (!key || key === excludeKey || seen.has(key)) continue;
      seen.add(key);
      items.push({
        label: path.basename(folder.uri.fsPath),
        description: t('Current workspace'),
        detail: folder.uri.fsPath,
        directory: folder.uri.fsPath,
        iconPath: vscode.ThemeIcon.Folder,
      });
    }
  }

  items.push(
    {
      label: t('Choose another folder…'),
      description: t('Browse the file system'),
      browse: true,
      iconPath: new vscode.ThemeIcon('folder-opened'),
    },
    {
      label: t('Enter a path manually…'),
      description: t('Enter the target project folder'),
      manual: true,
      iconPath: new vscode.ThemeIcon('edit'),
    }
  );

  const picked = await vscode.window.showQuickPick(items, {
    title: options.title,
    placeHolder: options.placeHolder || t('Choose a project folder'),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return undefined;
  if (picked.directory) return picked.directory;
  if (picked.browse) {
    const initial = options.initialPath;
    const defaultUri =
      initial && isDirectory(initial)
        ? vscode.Uri.file(initial)
        : vscode.workspace.workspaceFolders?.[0]?.uri;
    const result = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: t('Choose Project Folder'),
      defaultUri,
    });
    return result?.[0]?.fsPath;
  }
  if (picked.manual) {
    const value = await vscode.window.showInputBox({
      prompt: t('Enter the absolute path of the target project folder'),
      value: options.initialPath ?? '',
      ignoreFocusOut: true,
      validateInput: (input) => {
        const trimmed = input.trim();
        if (!trimmed) return t('Please enter a folder path.');
        if (!path.isAbsolute(trimmed)) {
          return t('Please enter an absolute path.');
        }
        return undefined;
      },
    });
    return value?.trim();
  }
  return undefined;
}

export async function pickImportConflictStrategy(): Promise<
  ImportConflictStrategy | undefined
> {
  const items: Array<vscode.QuickPickItem & { value: ImportConflictStrategy }> =
    [
      {
        label: t('Generate new session IDs'),
        description: t('Keep both copies when a session already exists'),
        value: 'newId',
      },
      {
        label: t('Skip existing sessions'),
        description: t(
          'Do not import sessions whose IDs already exist locally'
        ),
        value: 'skip',
      },
    ];
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: t('How should session ID conflicts be handled?'),
    matchOnDescription: true,
  });
  return picked?.value;
}

export async function pickSession(
  service: AgentService,
  defaultAction: 'resume' | 'transcript' | 'transfer'
): Promise<PickedSessionAction | undefined> {
  const [sessions, snapshots] = await Promise.all([
    service.allSessions(),
    service.getSnapshots(),
  ]);
  if (sessions.length === 0) return undefined;

  const agentNames = new Map<AgentId, string>();
  const agentIcons = new Map<AgentId, string>();
  for (const snapshot of snapshots) {
    agentNames.set(snapshot.agent.id, snapshot.agent.displayName);
    agentIcons.set(snapshot.agent.id, snapshot.agent.icon);
  }

  const resumeButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('debug-start'),
    tooltip: t('Resume in Terminal'),
  };
  const transcriptButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('preview'),
    tooltip: t('Open Session Transcript'),
  };
  const folderButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('folder-opened'),
    tooltip: t('Open Project Folder'),
  };
  const buttons =
    defaultAction === 'transfer'
      ? undefined
      : [resumeButton, transcriptButton, folderButton];

  const allItems: SessionPickItem[] = sessions
    .slice()
    .sort((a, b) => b.lastActive - a.lastActive)
    .map((session) => {
      const agentName = agentNames.get(session.agent) || session.agent;
      const relative = formatRelativeTime(session.lastActive);
      const continued = session.continuedFrom ?? [];
      const mergedSegments = continued.length + 1;
      return {
        label: session.title,
        description: `${agentName} · ${relative}${
          session.forkedFrom ? ` · ${t('Fork')}` : ''
        }${
          mergedSegments > 1
            ? ` · ${t('Merged {0} segments', mergedSegments)}`
            : ''
        }`,
        detail: `${session.projectPath || t('Unknown project')} · ${session.id}`,
        iconPath: new vscode.ThemeIcon(
          agentIcons.get(session.agent) || 'comment-discussion'
        ),
        buttons,
        session,
        searchText: [
          session.title,
          session.projectPath,
          session.id,
          ...continued,
          session.forkedFrom || '',
          agentName,
          session.agent,
        ]
          .join(' ')
          .toLowerCase(),
      };
    });

  return new Promise<PickedSessionAction | undefined>((resolve) => {
    const quickPick = vscode.window.createQuickPick<SessionPickItem>();
    let settled = false;

    const finish = (value: PickedSessionAction | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    quickPick.title =
      defaultAction === 'resume'
        ? t('Choose a session (Enter = resume in terminal)')
        : defaultAction === 'transfer'
          ? t('Choose a session to move or copy')
          : t('Choose a session (Enter = view transcript)');
    quickPick.placeholder = t(
      'Search session titles, project paths or session IDs'
    );
    quickPick.matchOnDescription = false;
    quickPick.matchOnDetail = false;
    quickPick.ignoreFocusOut = true;
    quickPick.items = allItems;

    const applyFilter = (value: string): void => {
      const query = value.trim().toLowerCase();
      const matched = query
        ? allItems.filter((item) => item.searchText?.includes(query))
        : allItems;
      const limited = matched.slice(0, 500);
      if (limited.length === 0) {
        quickPick.items = [
          {
            label: t('No matching sessions'),
            description: t('Try a different keyword'),
            note: true,
            alwaysShow: true,
          },
        ];
      } else {
        quickPick.items = limited;
      }
      quickPick.title = query
        ? defaultAction === 'resume'
          ? t('{0} matching sessions (Enter to resume)', matched.length)
          : defaultAction === 'transfer'
            ? t('{0} matching sessions (Enter to continue)', matched.length)
            : t('{0} matching sessions (Enter to view)', matched.length)
        : defaultAction === 'resume'
          ? t('{0} sessions (Enter to resume)', allItems.length)
          : defaultAction === 'transfer'
            ? t('{0} sessions (Enter to continue)', allItems.length)
            : t('{0} sessions (Enter to view)', allItems.length);
    };

    quickPick.onDidChangeValue(applyFilter);
    quickPick.onDidAccept(() => {
      const item = quickPick.selectedItems[0];
      if (!item || !item.session) return;
      finish({
        session: item.session,
        action: defaultAction === 'transfer' ? 'transcript' : defaultAction,
      });
      quickPick.hide();
    });
    quickPick.onDidTriggerItemButton((event) => {
      if (!event.item.session) return;
      const action =
        event.button === resumeButton
          ? 'resume'
          : event.button === transcriptButton
            ? 'transcript'
            : 'openFolder';
      finish({
        session: event.item.session,
        action: action as PickedSessionAction['action'],
      });
      quickPick.hide();
    });
    quickPick.onDidHide(() => {
      finish(undefined);
      quickPick.dispose();
    });

    quickPick.show();
  });
}

export async function pickProject(
  service: AgentService,
  filter?: (project: ProjectGroup) => boolean
): Promise<ProjectGroup | undefined> {
  const projects = (await service.allProjects()).filter(
    (project) => project.path && (!filter || filter(project))
  );
  if (projects.length === 0) return undefined;
  const agentNames = new Map<AgentId, string>();
  for (const snapshot of await service.getSnapshots()) {
    agentNames.set(snapshot.agent.id, snapshot.agent.displayName);
  }
  const items: ProjectPickItem[] = projects.map((project) => ({
    label: project.label,
    description: `${
      agentNames.get(project.agent) || project.agent
    } · ${t('{0} sessions', project.sessions.length)}`,
    detail: project.path,
    iconPath: vscode.ThemeIcon.Folder,
    project,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: t('Choose a project folder'),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return picked?.project;
}

export async function pickConfigFile(
  files: ConfigFileInfo[],
  placeHolder: string
): Promise<ConfigFileInfo | undefined> {
  const items = files.map((file) => ({
    label: file.label,
    description: `${file.description}${
      file.exists ? '' : ` · ${t('Not created')}`
    }`,
    detail: file.path,
    iconPath: new vscode.ThemeIcon(
      file.exists ? 'file-code' : 'circle-slash'
    ),
    file,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder,
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return picked?.file;
}
