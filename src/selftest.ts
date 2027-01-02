/**
 * Headless self-test: build Claude and Codex fixtures in temporary directories and verify session scanning,
 * title parsing, transcript parsing, deletion and command construction; then scan real local data read-only.
 *
 * Run: pnpm selftest
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { claudeAdapter } from './agents/claude';
import { codexAdapter } from './agents/codex';
import { antigravityAdapter } from './agents/antigravity';
import { copilotAdapter } from './agents/copilot';
import {
  cursorAdapter,
  decodeCursorProjectDir,
} from './agents/cursor';
import { grokAdapter } from './agents/grok';
import { kimiAdapter } from './agents/kimi';
import { openclaudeAdapter } from './agents/openclaude';
import { opencodeAdapter } from './agents/opencode';
import { qoderAdapter } from './agents/qoder';
import { traeAdapter } from './agents/trae';
import { minimaxAdapter } from './agents/minimax';
import { groupSessionsByProject } from './core/grouping';
import {
  claimResumeHandoff,
  createResumeHandoff,
  RESUME_HANDOFF_TTL_MS,
} from './core/handoff';
import { transferOpenCodeSession } from './core/opencodeTransfer';
import {
  exportClaudeProject,
  importProjectArchive,
  inspectProjectArchive,
  transferClaudeSession,
} from './core/transfer';
import { AgentOptions, SessionInfo } from './core/types';
import {
  buildCommandLine,
  decodeClaudeProjectDir,
  encodeClaudeProjectDir,
  isRelatedProjectPath,
  truncate,
} from './core/util';

let assertions = 0;

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`断言失败：${message}`);
  assertions += 1;
}

function assertEqual(
  actual: unknown,
  expected: unknown,
  message: string
): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`断言失败：${message}\n  期望: ${b}\n  实际: ${a}`);
  }
  assertions += 1;
}

function writeJsonl(file: string, entries: unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n',
    'utf8'
  );
}

function encodeClaudeDir(dir: string): string {
  return dir.replace(/[^A-Za-z0-9]/g, '-');
}

function kinds(session: { events: Array<{ kind: string }> }): string[] {
  return session.events.map((event) => event.kind);
}

function readJsonLines(file: string): Array<Record<string, any>> {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function transcriptValues(
  file: string,
  key: 'cwd' | 'sessionId'
): string[] {
  return readJsonLines(file)
    .map((entry) => entry[key])
    .filter((value): value is string => typeof value === 'string');
}

function transcriptWorkingDirectories(file: string): string[] {
  return readJsonLines(file)
    .map((entry) => entry.attachment?.snapshot?.workingDirectory)
    .filter((value): value is string => typeof value === 'string');
}

function writeSession(
  dir: string,
  id: string,
  cwd: string,
  userText: string,
  assistantText: string
): void {
  writeJsonl(path.join(dir, `${id}.jsonl`), [
    {
      type: 'attachment',
      sessionId: id,
      cwd,
      timestamp: '2026-02-01T03:04:04.000Z',
      attachment: {
        type: 'environment',
        snapshot: { workingDirectory: cwd },
      },
    },
    {
      type: 'user',
      sessionId: id,
      cwd,
      timestamp: '2026-02-01T03:04:05.000Z',
      origin: { kind: 'human' },
      message: { role: 'user', content: userText },
    },
    {
      type: 'assistant',
      sessionId: id,
      cwd,
      timestamp: '2026-02-01T03:04:06.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: assistantText }],
      },
    },
  ]);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cliselftest'));
const home = path.join(tmpRoot, 'home');
const demoProject = path.join(tmpRoot, 'projects', 'demo');
fs.mkdirSync(demoProject, { recursive: true });

const claudeOptions: AgentOptions = {
  homeDir: home,
  platform: process.platform,
  binaryPath: 'claude',
  extraArgs: ['--selftest-flag'],
  maxSessionsPerProject: 50,
};

const codexOptions: AgentOptions = {
  homeDir: home,
  platform: process.platform,
  binaryPath: 'codex',
  extraArgs: ['--selftest-flag'],
  maxSessionsPerProject: 50,
};

async function testClaude(): Promise<SessionInfo[]> {
  console.log('• Claude Code 适配器');
  const projectDir = path.join(
    home,
    '.claude',
    'projects',
    encodeClaudeDir(demoProject)
  );
  const s1 = '11111111-1111-4111-8111-111111111111';
  const s2 = '22222222-2222-4222-8222-222222222222';
  const s3 = '33333333-3333-4333-8333-333333333333';

  writeJsonl(path.join(projectDir, `${s1}.jsonl`), [
    { type: 'custom-title', customTitle: '自定义标题', sessionId: s1 },
    { type: 'ai-title', aiTitle: 'AI 标题', sessionId: s1 },
    {
      type: 'user',
      sessionId: s1,
      cwd: demoProject,
      timestamp: '2026-01-02T03:04:05.000Z',
      origin: { kind: 'human' },
      message: { role: 'user', content: '请修复登录问题' },
    },
    {
      type: 'assistant',
      sessionId: s1,
      timestamp: '2026-01-02T03:04:06.000Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '分析一下' },
          { type: 'text', text: '好的，我来处理。' },
          {
            type: 'tool_use',
            id: 'tool-1',
            name: 'Read',
            input: { file_path: 'a.ts' },
          },
        ],
      },
    },
    {
      type: 'user',
      sessionId: s1,
      timestamp: '2026-01-02T03:04:07.000Z',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool-1',
            content: 'file contents',
          },
        ],
      },
    },
    {
      type: 'assistant',
      sessionId: s1,
      timestamp: '2026-01-02T03:04:08.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '已修复。' }],
      },
    },
  ]);

  writeJsonl(path.join(projectDir, `${s2}.jsonl`), [
    { type: 'summary', summary: '会话摘要标题', sessionId: s2 },
    {
      type: 'user',
      sessionId: s2,
      cwd: demoProject,
      timestamp: '2026-01-03T03:04:05.000Z',
      origin: { kind: 'human' },
      message: { role: 'user', content: '第二个问题' },
    },
    {
      type: 'assistant',
      sessionId: s2,
      timestamp: '2026-01-03T03:04:06.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '第二个回答' }],
      },
    },
  ]);

  writeJsonl(path.join(projectDir, `${s3}.jsonl`), [
    {
      type: 'user',
      sessionId: s3,
      timestamp: '2026-01-04T03:04:05.000Z',
      origin: { kind: 'human' },
      message: { role: 'user', content: '第三个问题（正文）' },
    },
    {
      type: 'assistant',
      sessionId: s3,
      timestamp: '2026-01-04T03:04:06.000Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '第三个回答' }],
      },
    },
  ]);

  // The subagent conversation directory should be deleted with the session
  writeJsonl(path.join(projectDir, s2, 'subagents', 'agent-1.jsonl'), [
    { type: 'user', message: { role: 'user', content: '子代理任务' } },
  ]);

  writeJsonl(path.join(home, '.claude', 'history.jsonl'), [
    {
      display: '请修复登录问题',
      project: demoProject,
      sessionId: s1,
      timestamp: 1767322445000,
    },
    { display: '/exit', project: demoProject, sessionId: s1, timestamp: 1767322545000 },
    {
      display: '第二个问题',
      project: demoProject,
      sessionId: s2,
      timestamp: 1767409445000,
    },
    {
      display: '第三个问题（历史）',
      project: demoProject,
      sessionId: s3,
      timestamp: 1767495845000,
    },
  ]);

  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.claude', 'settings.json'),
    '{"model":"sonnet"}\n',
    'utf8'
  );
  fs.mkdirSync(path.join(demoProject, '.claude'), { recursive: true });
  fs.writeFileSync(
    path.join(demoProject, '.claude', 'settings.local.json'),
    '{}\n',
    'utf8'
  );

  const sessions = await claudeAdapter.listSessions(claudeOptions);
  assertEqual(sessions.length, 3, '应有 3 个 Claude 会话');
  const byId = new Map(sessions.map((session) => [session.id, session]));
  assertEqual(byId.get(s1)?.title, '自定义标题', 'custom-title 优先');
  assertEqual(byId.get(s1)?.titleSource, 'custom', '标题来源 custom');
  assertEqual(byId.get(s2)?.title, '会话摘要标题', 'summary 作为标题');
  assertEqual(byId.get(s3)?.title, '第三个问题（历史）', 'history 作为标题');
  for (const session of sessions) {
    assertEqual(session.projectPath, demoProject, `项目路径解析 ${session.id}`);
  }
  assertEqual(byId.get(s1)?.promptCount, 2, 'history 提示词数量');

  const groups = groupSessionsByProject('claude', sessions, process.platform);
  assertEqual(groups.length, 1, 'Claude 项目聚合为 1 组');
  assertEqual(groups[0].sessions.length, 3, '项目内会话数量');

  const transcript = await claudeAdapter.readTranscript(
    byId.get(s1)!,
    claudeOptions,
    100
  );
  assertEqual(transcript.title, '自定义标题', '转录标题');
  assertEqual(
    kinds(transcript),
    ['user', 'thinking', 'assistant', 'tool', 'tool-result', 'assistant'],
    'Claude 转录事件顺序'
  );
  assert(
    transcript.events.some((event) => event.toolName === 'Read'),
    '识别工具调用 Read'
  );
  assert(
    transcript.events.some((event) => event.text.includes('file contents')),
    '识别工具结果'
  );

  // Config list
  const userConfigs = await claudeAdapter.listConfigFiles(claudeOptions);
  assertEqual(userConfigs[0].exists, true, '用户级 settings.json 存在');
  const projectConfigs = await claudeAdapter.listConfigFiles(
    claudeOptions,
    demoProject
  );
  assert(
    projectConfigs.some(
      (file) =>
        file.scope === 'project' &&
        file.path.endsWith('settings.local.json') &&
        file.exists
    ),
    '项目级配置文件存在'
  );

  // Command construction
  const resume = claudeAdapter.resumeCommand(byId.get(s1)!, claudeOptions);
  assertEqual(
    resume,
    { command: 'claude', args: ['--resume', s1, '--selftest-flag'] },
    'Claude resume 命令'
  );
  const created = claudeAdapter.newSessionCommand(
    claudeOptions,
    'hello world'
  );
  assertEqual(
    created,
    { command: 'claude', args: ['--selftest-flag', 'hello world'] },
    'Claude 新会话命令'
  );

  // Deletion (transcript + subagents + history index)
  await claudeAdapter.deleteSession(byId.get(s2)!, claudeOptions);
  assert(!fs.existsSync(path.join(projectDir, `${s2}.jsonl`)), '删除转录文件');
  assert(!fs.existsSync(path.join(projectDir, s2)), '删除子代理目录');
  const historyText = fs.readFileSync(
    path.join(home, '.claude', 'history.jsonl'),
    'utf8'
  );
  assert(!historyText.includes(s2), '删除 history 索引条目');
  const afterDelete = await claudeAdapter.listSessions(claudeOptions);
  assertEqual(afterDelete.length, 2, '删除后剩余 2 个会话');

  // Directory name decoding
  const decoded = decodeClaudeProjectDir(
    encodeClaudeDir(demoProject),
    process.platform
  );
  assertEqual(decoded, demoProject, 'Claude 项目目录名解码');

  return afterDelete;
}

async function testCodex(): Promise<void> {
  console.log('• Codex 适配器');
  const codexId = '44444444-4444-4444-8444-444444444444';
  const rollout = path.join(
    home,
    '.codex',
    'sessions',
    '2026',
    '01',
    '02',
    `rollout-2026-01-02T03-04-05-${codexId}.jsonl`
  );
  writeJsonl(rollout, [
    {
      timestamp: '2026-01-02T03:04:05.000Z',
      type: 'session_meta',
      payload: {
        id: codexId,
        cwd: demoProject,
        originator: 'codex_cli_rs',
        cli_version: '0.50.0',
      },
    },
    {
      timestamp: '2026-01-02T03:04:06.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '实现功能 A' }],
      },
    },
    {
      timestamp: '2026-01-02T03:04:06.100Z',
      type: 'event_msg',
      payload: { type: 'user_message', message: '实现功能 A' },
    },
    {
      timestamp: '2026-01-02T03:04:07.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '开始实现' }],
      },
    },
    {
      timestamp: '2026-01-02T03:04:07.100Z',
      type: 'event_msg',
      payload: { type: 'agent_message', message: '开始实现' },
    },
    {
      timestamp: '2026-01-02T03:04:08.000Z',
      type: 'event_msg',
      payload: {
        type: 'exec_command_begin',
        command: ['npm', 'test'],
        cwd: demoProject,
      },
    },
    {
      timestamp: '2026-01-02T03:04:09.000Z',
      type: 'event_msg',
      payload: {
        type: 'exec_command_end',
        command: ['npm', 'test'],
        stdout: 'all good',
        exit_code: 0,
      },
    },
  ]);

  const sessions = await codexAdapter.listSessions(codexOptions);
  assertEqual(sessions.length, 1, 'Codex 扫描到 1 个会话');
  const session = sessions[0];
  assertEqual(session.id, codexId, 'Codex 会话 ID 来自 session_meta');
  assertEqual(session.title, '实现功能 A', 'Codex 标题来自首条用户消息');
  assertEqual(session.projectPath, demoProject, 'Codex 项目路径');
  assertEqual(session.filePath, rollout, 'Codex rollout 路径');

  const transcript = await codexAdapter.readTranscript(
    session,
    codexOptions,
    100
  );
  assertEqual(
    kinds(transcript),
    ['user', 'assistant', 'tool', 'tool-result'],
    'Codex 转录去重与事件顺序'
  );
  assert(
    transcript.events.some((event) => event.text.includes('npm test')),
    'Codex shell 命令'
  );
  assert(
    transcript.events.some((event) => event.text.includes('all good')),
    'Codex 命令输出'
  );

  const resume = codexAdapter.resumeCommand(session, codexOptions);
  assertEqual(
    resume,
    { command: 'codex', args: ['resume', '--selftest-flag', codexId] },
    'Codex resume 命令'
  );

  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.codex', 'config.toml'),
    'model = "gpt-5"\n',
    'utf8'
  );
  fs.mkdirSync(path.join(demoProject, '.codex'), { recursive: true });
  fs.writeFileSync(
    path.join(demoProject, '.codex', 'config.toml'),
    'model = "gpt-5"\n',
    'utf8'
  );
  const configs = await codexAdapter.listConfigFiles(
    codexOptions,
    demoProject
  );
  assert(
    configs.some((file) => file.scope === 'user' && file.exists),
    'Codex 用户级配置'
  );
  assert(
    configs.some((file) => file.scope === 'project' && file.exists),
    'Codex 项目级配置'
  );

  // SQLite threads index (when the runtime provides node:sqlite)
  let DatabaseSync: any;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    DatabaseSync = undefined;
  }
  if (!DatabaseSync) {
    console.log('  （当前 Node 不支持 node:sqlite，跳过 threads 索引测试）');
    return;
  }
  const dbPath = path.join(home, '.codex', 'state_1.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(
    'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, updated_at_ms INTEGER, archived INTEGER)'
  );
  const now = Date.now();
  db.prepare(
    'INSERT INTO threads (id, rollout_path, cwd, title, updated_at_ms, archived) VALUES (?, ?, ?, ?, ?, 0)'
  ).run(codexId, rollout, demoProject, '数据库线程标题', now);
  db.close();

  const sqliteSessions = await codexAdapter.listSessions(codexOptions);
  assertEqual(sqliteSessions.length, 1, 'sqlite threads 会话数');
  assertEqual(
    sqliteSessions[0].title,
    '数据库线程标题',
    'sqlite threads 标题'
  );
  assertEqual(sqliteSessions[0].lastActive, now, 'sqlite updated_at_ms');

  await codexAdapter.deleteSession(sqliteSessions[0], codexOptions);
  assert(!fs.existsSync(rollout), '删除 Codex rollout 文件');
  const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
  const remaining = verifyDb.prepare('SELECT COUNT(*) AS n FROM threads').get() as {
    n: number;
  };
  verifyDb.close();
  assertEqual(Number(remaining.n), 0, '删除 sqlite threads 行');
}

async function testTransferAndArchive(): Promise<void> {
  console.log('• 会话目录转移与项目归档');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clisetransfer'));
  try {
    const home = path.join(root, 'home');
    const projectA = path.join(root, 'project-a');
    const projectB = path.join(root, 'project-b');
    const projectC = path.join(root, 'project-c');
    for (const dir of [projectA, projectB, projectC]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const opts: AgentOptions = {
      homeDir: home,
      platform: process.platform,
      binaryPath: 'claude',
      extraArgs: [],
      maxSessionsPerProject: 50,
    };
    const projectDirA = path.join(
      home,
      '.claude',
      'projects',
      encodeClaudeProjectDir(projectA, opts.platform)
    );
    const id1 = 'aaaaaaaa-1111-4111-8111-111111111111';
    const id2 = 'bbbbbbbb-2222-4222-8222-222222222222';
    writeSession(projectDirA, id1, projectA, '第一条消息', '第一条回答');
    writeSession(projectDirA, id2, projectA, '第二条消息', '第二条回答');
    writeJsonl(path.join(projectDirA, id1, 'subagents', 'agent-1.jsonl'), [
      {
        type: 'user',
        sessionId: id1,
        cwd: projectA,
        message: { role: 'user', content: '子代理一' },
      },
    ]);
    writeJsonl(path.join(projectDirA, id2, 'subagents', 'agent-2.jsonl'), [
      {
        type: 'user',
        sessionId: id2,
        cwd: projectA,
        message: { role: 'user', content: '子代理二' },
      },
    ]);
    const historyFile = path.join(home, '.claude', 'history.jsonl');
    writeJsonl(historyFile, [
      {
        display: '第一条消息',
        project: projectA,
        sessionId: id1,
        timestamp: 1767322445000,
      },
      {
        display: '第二条消息',
        project: projectA,
        sessionId: id2,
        timestamp: 1767322545000,
      },
    ]);

    let sessions = await claudeAdapter.listSessions(opts);
    assertEqual(sessions.length, 2, '转移测试初始会话数');
    const first = sessions.find((session) => session.id === id1);
    const second = sessions.find((session) => session.id === id2);
    assert(first && second, '找到转移测试会话');

    // Move: migrate transcript, subagents and history index together
    const moved = await transferClaudeSession(
      first!,
      opts,
      projectB,
      'move',
      sessions
    );
    assertEqual(moved.sessionId, id1, '移动保留会话 ID');
    assertEqual(moved.sourceRemoved, true, '移动删除源文件');
    assert(!fs.existsSync(first!.filePath), '移动后源转录不存在');
    assert(fs.existsSync(moved.filePath), '移动后目标转录存在');
    const projectDirB = path.dirname(moved.filePath);
    assertEqual(
      path.basename(projectDirB),
      encodeClaudeProjectDir(projectB, opts.platform),
      '目标目录按项目路径编码'
    );
    assert(
      transcriptValues(moved.filePath, 'cwd').every(
        (cwd) => cwd === projectB
      ),
      '移动改写转录 cwd'
    );
    assert(
      transcriptWorkingDirectories(moved.filePath).every(
        (cwd) => cwd === projectB
      ),
      '移动改写附件工作目录'
    );
    const movedSubagent = path.join(
      projectDirB,
      id1,
      'subagents',
      'agent-1.jsonl'
    );
    assert(fs.existsSync(movedSubagent), '子代理随会话移动');
    assert(
      transcriptValues(movedSubagent, 'cwd').every(
        (cwd) => cwd === projectB
      ),
      '移动改写子代理 cwd'
    );
    let history = readJsonLines(historyFile);
    assertEqual(
      history.find((entry) => entry.sessionId === id1)?.project,
      projectB,
      '移动更新 history 索引项目'
    );

    claudeAdapter.invalidateCaches();
    sessions = await claudeAdapter.listSessions(opts);
    assertEqual(
      sessions.filter((session) => session.projectPath === projectB).length,
      1,
      '移动后目标项目会话数'
    );

    // Copy: generate a new ID and keep the source session
    const secondAgain = sessions.find((session) => session.id === id2);
    assert(secondAgain, '复制前找到第二个会话');
    const copied = await transferClaudeSession(
      secondAgain!,
      opts,
      projectB,
      'copy',
      sessions
    );
    assert(copied.sessionId !== id2, '复制生成新会话 ID');
    assert(fs.existsSync(secondAgain!.filePath), '复制保留源转录');
    assert(fs.existsSync(copied.filePath), '复制创建目标转录');
    assert(
      transcriptValues(copied.filePath, 'cwd').every(
        (cwd) => cwd === projectB
      ),
      '复制改写 cwd'
    );
    assert(
      transcriptWorkingDirectories(copied.filePath).every(
        (cwd) => cwd === projectB
      ),
      '复制改写附件工作目录'
    );
    assert(
      transcriptValues(copied.filePath, 'sessionId').every(
        (id) => id === copied.sessionId
      ),
      '复制改写转录 sessionId'
    );
    const copiedSubagent = path.join(
      projectDirB,
      copied.sessionId,
      'subagents',
      'agent-2.jsonl'
    );
    assert(fs.existsSync(copiedSubagent), '复制子代理文件');
    assert(
      transcriptValues(copiedSubagent, 'sessionId').every(
        (id) => id === copied.sessionId
      ),
      '复制改写子代理 sessionId'
    );
    history = readJsonLines(historyFile);
    assert(
      history.some(
        (entry) => entry.sessionId === id2 && entry.project === projectA
      ),
      '复制保留原 history 条目'
    );
    assert(
      history.some(
        (entry) =>
          entry.sessionId === copied.sessionId && entry.project === projectB
      ),
      '复制追加新 history 条目'
    );

    claudeAdapter.invalidateCaches();
    sessions = await claudeAdapter.listSessions(opts);
    const archiveFile = path.join(root, 'project-b-history.zip');
    const exported = await exportClaudeProject(
      opts,
      projectB,
      sessions,
      archiveFile
    );
    assertEqual(exported.sessions, 2, '导出目标项目会话数');
    assert(exported.files >= 4, '导出包含转录和子代理文件');
    assert(fs.existsSync(archiveFile), '生成项目归档文件');
    const manifest = await inspectProjectArchive(archiveFile);
    assertEqual(manifest.sessions.length, 2, '归档 manifest 会话数');
    assertEqual(manifest.sourceProject, projectB, '归档记录来源项目');

    // Import into a new project: all IDs conflict with local sessions; generate new IDs
    const imported = await importProjectArchive(
      opts,
      archiveFile,
      projectC,
      'newId',
      sessions
    );
    assertEqual(imported.imported, 2, '导入会话数');
    assertEqual(imported.skipped, 0, '导入跳过数');
    assertEqual(imported.newSessionIds.length, 2, '导入生成新 ID 数');
    assert(
      imported.files >= 4,
      '导入转录和子代理文件'
    );

    claudeAdapter.invalidateCaches();
    let afterImport = await claudeAdapter.listSessions(opts);
    const projectCSessions = afterImport.filter(
      (session) => session.projectPath === projectC
    );
    assertEqual(projectCSessions.length, 2, '导入后目标项目会话数');
    for (const session of projectCSessions) {
      assert(
        transcriptValues(session.filePath, 'cwd').every(
          (cwd) => cwd === projectC
        ),
        '导入改写 cwd'
      );
      assert(
        transcriptWorkingDirectories(session.filePath).every(
          (cwd) => cwd === projectC
        ),
        '导入改写附件工作目录'
      );
      assert(
        transcriptValues(session.filePath, 'sessionId').every(
          (id) => id === session.id
        ),
        '导入改写 sessionId'
      );
    }
    history = readJsonLines(historyFile);
    for (const id of imported.newSessionIds) {
      assert(
        history.some(
          (entry) => entry.sessionId === id && entry.project === projectC
        ),
        '导入追加 history 条目'
      );
    }

    // Repeated import: skip skips all; newId generates new copies again
    const skipped = await importProjectArchive(
      opts,
      archiveFile,
      projectC,
      'skip',
      afterImport
    );
    assertEqual(skipped.imported, 0, '重复导入 skip 新增数');
    assertEqual(skipped.skipped, 2, '重复导入 skip 跳过数');
    const duplicated = await importProjectArchive(
      opts,
      archiveFile,
      projectC,
      'newId',
      afterImport
    );
    assertEqual(duplicated.imported, 2, '重复导入 newId 新增数');
    claudeAdapter.invalidateCaches();
    afterImport = await claudeAdapter.listSessions(opts);
    assertEqual(
      afterImport.filter((session) => session.projectPath === projectC).length,
      4,
      '重复导入后目标项目会话总数'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testAdditionalAgents(): Promise<void> {
  console.log('• 其他 Agent 适配器');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clisextra'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'project');
    fs.mkdirSync(project, { recursive: true });
    const makeOptions = (binaryPath: string): AgentOptions => ({
      homeDir: home,
      platform: process.platform,
      binaryPath,
      extraArgs: [],
      maxSessionsPerProject: 50,
    });

    // Antigravity CLI
    const antigravityRoot = path.join(
      home,
      '.gemini',
      'antigravity-cli'
    );
    const antigravityId = '13e60289-9ba1-42c0-afa9-7c560b7cc201';
    const antigravityFile = path.join(
      antigravityRoot,
      'brain',
      antigravityId,
      '.system_generated',
      'logs',
      'transcript_full.jsonl'
    );
    writeJsonl(antigravityFile, [
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-01-02T03:04:05Z',
        content:
          '<USER_REQUEST>Antigravity 问题</USER_REQUEST>\n' +
          '<ADDITIONAL_METADATA>The current local time is: 2026-01-02T03:04:05Z.</ADDITIONAL_METADATA>',
      },
      {
        step_index: 1,
        source: 'SYSTEM',
        type: 'CONVERSATION_HISTORY',
        status: 'DONE',
        created_at: '2026-01-02T03:04:05Z',
      },
      {
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-01-02T03:04:06Z',
        thinking: 'Antigravity 思考',
        content: 'Antigravity 回答',
        tool_calls: [
          {
            name: 'view_file',
            args: {
              AbsolutePath: 'a.ts',
              toolAction: 'Viewing file',
              toolSummary: 'Viewing a.ts',
            },
          },
        ],
      },
      {
        step_index: 3,
        source: 'MODEL',
        type: 'VIEW_FILE',
        status: 'DONE',
        created_at: '2026-01-02T03:04:07Z',
        content:
          'File Path: `file:///project/a.ts`\nTotal Lines: 1\n1: Antigravity 工具结果',
      },
    ]);
    writeJsonl(path.join(antigravityRoot, 'history.jsonl'), [
      {
        display: 'Antigravity 问题',
        timestamp: 1767323045000,
        workspace: project,
        conversationId: antigravityId,
      },
    ]);
    const antigravityOptions = makeOptions('agy');
    const antigravitySessions = await antigravityAdapter.listSessions(
      antigravityOptions
    );
    assertEqual(
      antigravitySessions.length,
      1,
      'Antigravity 扫描到 1 个会话'
    );
    assertEqual(
      antigravitySessions[0].id,
      antigravityId,
      'Antigravity 会话 ID'
    );
    assertEqual(
      antigravitySessions[0].title,
      'Antigravity 问题',
      'Antigravity 标题'
    );
    assertEqual(
      antigravitySessions[0].projectPath,
      project,
      'Antigravity 项目路径'
    );
    const antigravityTranscript = await antigravityAdapter.readTranscript(
      antigravitySessions[0],
      antigravityOptions,
      100
    );
    assertEqual(
      kinds(antigravityTranscript),
      ['user', 'thinking', 'assistant', 'tool', 'tool-result'],
      'Antigravity 转录事件'
    );
    assert(
      antigravityTranscript.events.some((event) =>
        event.text.includes('Antigravity 工具结果')
      ),
      'Antigravity 工具结果'
    );
    assertEqual(
      antigravityAdapter.resumeCommand(
        antigravitySessions[0],
        antigravityOptions
      ),
      { command: 'agy', args: ['--conversation', antigravityId] },
      'Antigravity resume 命令'
    );
    assertEqual(
      antigravityAdapter.newSessionCommand(
        antigravityOptions,
        '继续开发'
      ),
      { command: 'agy', args: ['--prompt-interactive', '继续开发'] },
      'Antigravity 新会话命令'
    );

    // GitHub Copilot CLI adapter
    const copilotRoot = path.join(home, '.copilot');
    const copilotId = 'copilot-session-1';
    const copilotDir = path.join(
      copilotRoot,
      'session-state',
      copilotId
    );
    fs.mkdirSync(copilotDir, { recursive: true });
    fs.writeFileSync(
      path.join(copilotDir, 'workspace.yaml'),
      `id: ${copilotId}\ncwd: ${project}\nname: Copilot 标题\nupdated_at: 2026-01-02T03:04:09.000Z\n`,
      'utf8'
    );
    writeJsonl(path.join(copilotDir, 'events.jsonl'), [
      {
        type: 'session.start',
        data: { sessionId: copilotId, context: { cwd: project } },
        timestamp: '2026-01-02T03:04:05.000Z',
      },
      {
        type: 'user.message',
        data: { content: 'Copilot 问题', source: 'user' },
        timestamp: '2026-01-02T03:04:06.000Z',
      },
      {
        type: 'assistant.message',
        data: {
          content: 'Copilot 回答',
          toolRequests: [
            { name: 'read_file', arguments: { path: 'a.ts' } },
          ],
        },
        timestamp: '2026-01-02T03:04:07.000Z',
      },
      {
        type: 'tool.execution_complete',
        data: {
          toolName: 'read_file',
          result: { content: 'Copilot 工具结果' },
        },
        timestamp: '2026-01-02T03:04:08.000Z',
      },
    ]);
    const copilotOptions = makeOptions('copilot');
    const copilotSessions = await copilotAdapter.listSessions(
      copilotOptions
    );
    assertEqual(copilotSessions.length, 1, 'Copilot 扫描到 1 个会话');
    assertEqual(copilotSessions[0].id, copilotId, 'Copilot 会话 ID');
    assertEqual(copilotSessions[0].title, 'Copilot 标题', 'Copilot 标题');
    assertEqual(
      copilotSessions[0].projectPath,
      project,
      'Copilot 项目路径'
    );
    const copilotTranscript = await copilotAdapter.readTranscript(
      copilotSessions[0],
      copilotOptions,
      100
    );
    assertEqual(
      kinds(copilotTranscript),
      ['user', 'assistant', 'tool', 'tool-result'],
      'Copilot 转录事件'
    );
    assertEqual(
      copilotAdapter.resumeCommand(copilotSessions[0], copilotOptions),
      { command: 'copilot', args: [`--resume=${copilotId}`] },
      'Copilot resume 命令'
    );

    // OpenClaude and Qoder use the Claude-compatible format
    const openclaudeId = 'openclaude-session-1';
    writeSession(
      path.join(
        home,
        '.openclaude',
        'projects',
        encodeClaudeDir(project)
      ),
      openclaudeId,
      project,
      'OpenClaude 问题',
      'OpenClaude 回答'
    );
    const openclaudeOptions = makeOptions('openclaude');
    const openclaudeSessions = await openclaudeAdapter.listSessions(
      openclaudeOptions
    );
    assertEqual(openclaudeSessions.length, 1, 'OpenClaude 扫描到 1 个会话');
    assertEqual(
      openclaudeSessions[0].title,
      'OpenClaude 问题',
      'OpenClaude 标题'
    );
    assertEqual(
      openclaudeAdapter.resumeCommand(
        openclaudeSessions[0],
        openclaudeOptions
      ),
      { command: 'openclaude', args: ['--resume', openclaudeId] },
      'OpenClaude resume 命令'
    );

    const qoderId = 'qoder-session-1';
    writeSession(
      path.join(home, '.qoder', 'projects', encodeClaudeDir(project)),
      qoderId,
      project,
      'Qoder 问题',
      'Qoder 回答'
    );
    const qoderOptions = makeOptions('qoder');
    const qoderSessions = await qoderAdapter.listSessions(qoderOptions);
    assertEqual(qoderSessions.length, 1, 'Qoder 扫描到 1 个会话');
    assertEqual(qoderSessions[0].title, 'Qoder 问题', 'Qoder 标题');
    assertEqual(
      qoderAdapter.resumeCommand(qoderSessions[0], qoderOptions),
      { command: 'qoder', args: ['-r', qoderId] },
      'Qoder resume 命令'
    );

    // Kimi Code CLI
    const kimiRoot = path.join(home, '.kimi-code');
    const kimiId = 'session_kimi_1';
    const kimiDir = path.join(
      kimiRoot,
      'sessions',
      'wd_demo_1234567890ab',
      kimiId
    );
    fs.mkdirSync(path.join(kimiDir, 'agents', 'main'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(kimiDir, 'state.json'),
      JSON.stringify({
        title: 'Kimi 标题',
        workDir: project,
        updatedAt: '2026-01-02T03:04:09.000Z',
      }),
      'utf8'
    );
    writeJsonl(path.join(kimiRoot, 'session_index.jsonl'), [
      {
        sessionId: kimiId,
        sessionDir: kimiDir,
        workDir: project,
      },
    ]);
    writeJsonl(path.join(kimiDir, 'agents', 'main', 'wire.jsonl'), [
      { type: 'metadata', protocol_version: '1.4' },
      {
        type: 'turn.prompt',
        input: [{ type: 'text', text: 'Kimi 问题' }],
        origin: { kind: 'user' },
        time: 1767323045000,
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          part: { type: 'text', text: 'Kimi ' },
          turnId: '1',
          step: 1,
        },
        time: 1767323046000,
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          part: { type: 'text', text: '回答' },
          turnId: '1',
          step: 1,
        },
        time: 1767323046001,
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'tool.call',
          toolCallId: 'tool-1',
          name: 'read_file',
          args: { path: 'a.ts' },
        },
        time: 1767323047000,
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'tool.result',
          toolCallId: 'tool-1',
          output: [{ type: 'text', text: 'Kimi 工具结果' }],
        },
        time: 1767323048000,
      },
    ]);
    const kimiOptions = makeOptions('kimi');
    const kimiSessions = await kimiAdapter.listSessions(kimiOptions);
    assertEqual(kimiSessions.length, 1, 'Kimi 扫描到 1 个会话');
    assertEqual(kimiSessions[0].title, 'Kimi 标题', 'Kimi 标题');
    assertEqual(kimiSessions[0].projectPath, project, 'Kimi 项目路径');
    const kimiTranscript = await kimiAdapter.readTranscript(
      kimiSessions[0],
      kimiOptions,
      100
    );
    assertEqual(
      kinds(kimiTranscript),
      ['user', 'assistant', 'tool', 'tool-result'],
      'Kimi 转录事件'
    );
    assertEqual(
      kimiTranscript.events[1].text,
      'Kimi 回答',
      'Kimi 流式片段合并'
    );
    assertEqual(
      kimiAdapter.resumeCommand(kimiSessions[0], kimiOptions),
      { command: 'kimi', args: ['--session', kimiId] },
      'Kimi resume 命令'
    );

    // TRAE CLI
    const traeRoot = path.join(home, '.trae', 'cli');
    const traeId = '55555555-5555-4555-8555-555555555555';
    const traeFile = path.join(
      traeRoot,
      'sessions',
      '2026',
      '01',
      '02',
      `rollout-2026-01-02T03-04-05-${traeId}.jsonl`
    );
    writeJsonl(traeFile, [
      {
        type: 'session_meta',
        timestamp: '2026-01-02T03:04:05.000Z',
        payload: { id: traeId, cwd: project },
      },
      {
        type: 'response_item',
        timestamp: '2026-01-02T03:04:06.000Z',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'TRAE 问题' }],
        },
      },
      {
        type: 'event_msg',
        timestamp: '2026-01-02T03:04:06.000Z',
        payload: { type: 'user_message', message: 'TRAE 问题' },
      },
      {
        type: 'response_item',
        timestamp: '2026-01-02T03:04:07.000Z',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'TRAE 回答' }],
        },
      },
      {
        type: 'event_msg',
        timestamp: '2026-01-02T03:04:07.000Z',
        payload: { type: 'agent_message', message: 'TRAE 回答' },
      },
    ]);
    const traeOptions = makeOptions('traex');
    const traeSessions = await traeAdapter.listSessions(traeOptions);
    assertEqual(traeSessions.length, 1, 'TRAE 扫描到 1 个会话');
    assertEqual(traeSessions[0].id, traeId, 'TRAE 会话 ID');
    assertEqual(traeSessions[0].title, 'TRAE 问题', 'TRAE 标题');
    assertEqual(traeSessions[0].projectPath, project, 'TRAE 项目路径');
    const traeTranscript = await traeAdapter.readTranscript(
      traeSessions[0],
      traeOptions,
      100
    );
    assertEqual(
      kinds(traeTranscript),
      ['user', 'assistant'],
      'TRAE 转录去重'
    );
    assertEqual(
      traeAdapter.resumeCommand(traeSessions[0], traeOptions),
      { command: 'traex', args: ['resume', traeId] },
      'TRAE resume 命令'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testHelpers(): Promise<void> {
  console.log('• 通用工具');
  const winLine = buildCommandLine(
    'claude',
    ['--resume', 'abc', 'hello world'],
    'win32'
  );
  assert(winLine.includes('hello world'), 'Windows 命令保留提示词');
  const posixLine = buildCommandLine(
    'claude',
    ['--resume', 'abc', "it's"],
    'linux'
  );
  assert(posixLine.includes('it'), 'POSIX 命令转义');

  assertEqual(
    encodeClaudeProjectDir(
      'D:\\sourcecode\\code_collection\\python\\file_check',
      'win32'
    ),
    'D--sourcecode-code-collection-python-file-check',
    'Claude 项目目录编码（Windows）'
  );
  assertEqual(
    encodeClaudeProjectDir('/Users/me/my app', 'darwin'),
    '-Users-me-my-app',
    'Claude 项目目录编码（POSIX）'
  );

  const nested = path.join(demoProject, 'packages', 'app');
  assert(
    isRelatedProjectPath(demoProject, demoProject, process.platform),
    '工作区路径完全匹配'
  );
  assert(
    isRelatedProjectPath(nested, demoProject, process.platform),
    '工作区包含会话项目'
  );
  assert(
    isRelatedProjectPath(demoProject, nested, process.platform),
    '会话项目包含工作区'
  );
  assert(
    !isRelatedProjectPath(
      demoProject,
      path.join(tmpRoot, 'projects', 'other'),
      process.platform
    ),
    '无关路径不匹配'
  );
}

async function testMovedClaudeProject(): Promise<void> {
  console.log('• 手动移动后的 Claude 项目路径');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clisemove'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'projects', 'newproject');
    const oldProject = path.join(root, 'projects', 'oldproject');
    fs.mkdirSync(project, { recursive: true });
    const id = '99999999-9999-4999-8999-999999999999';
    const projectDir = path.join(
      home,
      '.claude',
      'projects',
      encodeClaudeDir(project)
    );
    const timestamp = new Date().toISOString();
    writeJsonl(path.join(projectDir, `${id}.jsonl`), [
      {
        type: 'custom-title',
        customTitle: 'Moved project session',
        sessionId: id,
      },
      {
        type: 'user',
        sessionId: id,
        cwd: oldProject,
        timestamp,
        origin: { kind: 'human' },
        message: { role: 'user', content: 'Continue after manual move' },
      },
      {
        type: 'assistant',
        sessionId: id,
        timestamp,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Continuing.' }],
        },
      },
    ]);
    writeJsonl(path.join(home, '.claude', 'history.jsonl'), [
      {
        display: 'Continue after manual move',
        timestamp: Date.now(),
        project: oldProject,
        sessionId: id,
      },
    ]);
    const options: AgentOptions = {
      homeDir: home,
      platform: process.platform,
      binaryPath: 'claude',
      extraArgs: [],
      maxSessionsPerProject: 50,
    };
    const sessions = await claudeAdapter.listSessions(options);
    assertEqual(sessions.length, 1, '手动移动后仍能扫描到会话');
    assertEqual(
      sessions[0].projectPath,
      project,
      '手动移动后优先使用实际存在的新项目目录'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testClaudeSessionCwdChanges(): Promise<void> {
  console.log('• Claude 会话中途切换 cwd 的项目归属');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clisesubcwd'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'projects', 'app');
    const nested = path.join(project, 'src-tauri');
    fs.mkdirSync(nested, { recursive: true });
    const id = '77777777-7777-4777-8777-777777777777';
    const projectDir = path.join(
      home,
      '.claude',
      'projects',
      encodeClaudeDir(project)
    );
    const timestamp = '2026-12-12T10:00:00.000Z';
    writeJsonl(path.join(projectDir, `${id}.jsonl`), [
      {
        type: 'user',
        sessionId: id,
        cwd: project,
        timestamp,
        origin: { kind: 'human' },
        message: { role: 'user', content: 'Start in the project root' },
      },
      {
        type: 'user',
        sessionId: id,
        cwd: nested,
        timestamp,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_01',
              content: 'ok',
            },
          ],
        },
      },
      {
        type: 'system',
        sessionId: id,
        cwd: nested,
        timestamp,
        subtype: 'stop_hook_summary',
      },
    ]);
    const options: AgentOptions = {
      homeDir: home,
      platform: process.platform,
      binaryPath: 'claude',
      extraArgs: [],
      maxSessionsPerProject: 50,
    };
    const sessions = await claudeAdapter.listSessions(options);
    assertEqual(sessions.length, 1, '中途切换 cwd 后仍只扫描到一个会话');
    assertEqual(
      sessions[0].projectPath,
      project,
      '会话归属启动目录而不是工具调用所在子目录'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testClaudeContinuedSessions(): Promise<void> {
  console.log('• Claude 续接会话（continued-in）');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clisecontinue'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'projects', 'file_check');
    const targetProject = path.join(root, 'projects', 'moved_project');
    const copyProject = path.join(root, 'projects', 'copied_project');
    const cycleProject = path.join(root, 'projects', 'cycle_project');
    for (const dir of [project, targetProject, copyProject, cycleProject]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const options: AgentOptions = {
      homeDir: home,
      platform: process.platform,
      binaryPath: 'claude',
      extraArgs: [],
      maxSessionsPerProject: 50,
    };
    const projectDir = path.join(
      home,
      '.claude',
      'projects',
      encodeClaudeDir(project)
    );
    const cycleDir = path.join(
      home,
      '.claude',
      'projects',
      encodeClaudeDir(cycleProject)
    );
    const a = 'a1111111-1111-4111-8111-111111111111';
    const b = 'b2222222-2222-4222-8222-222222222222';
    const c = 'c3333333-3333-4333-8333-333333333333';
    const d = 'd4444444-4444-4444-8444-444444444444';
    const p = 'e5555555-5555-4555-8555-555555555555';
    const e = 'f6666666-6666-4666-8666-666666666666';
    const f = 'a7777777-7777-4777-8777-777777777777';
    const writeConversation = (
      dir: string,
      id: string,
      sessionProject: string,
      title: string,
      text: string,
      timestamp: string,
      continuedIn?: string
    ): void => {
      const entries: Array<Record<string, any>> = [
        { type: 'ai-title', aiTitle: title, sessionId: id },
        {
          type: 'user',
          sessionId: id,
          cwd: sessionProject,
          timestamp,
          origin: { kind: 'human' },
          message: { role: 'user', content: text },
        },
        {
          type: 'assistant',
          sessionId: id,
          timestamp,
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: `${text} reply` }],
          },
        },
      ];
      if (continuedIn) {
        entries.push({
          type: 'continued-in',
          timestamp,
          sessionId: id,
          continuedInSessionId: continuedIn,
        });
      }
      writeJsonl(path.join(dir, `${id}.jsonl`), entries);
    };

    writeConversation(
      projectDir,
      a,
      project,
      '旧标题',
      '第一段问题',
      '2026-12-14T12:49:29.698Z',
      b
    );
    writeConversation(
      projectDir,
      b,
      project,
      '中间标题',
      '第二段问题',
      '2026-12-14T12:52:00.000Z',
      c
    );
    writeConversation(
      projectDir,
      c,
      project,
      '最终标题',
      '最终问题',
      '2026-12-14T13:00:00.000Z'
    );
    writeConversation(
      projectDir,
      d,
      project,
      '悬空续接',
      '目标缺失',
      '2026-12-14T14:00:00.000Z',
      'ffffffff-ffff-4fff-8fff-ffffffffffff'
    );
    writeConversation(
      projectDir,
      p,
      project,
      '独立会话',
      '独立问题',
      '2026-12-14T15:00:00.000Z'
    );
    writeConversation(
      cycleDir,
      e,
      cycleProject,
      '循环一',
      '循环问题一',
      '2026-12-14T16:00:00.000Z',
      f
    );
    writeConversation(
      cycleDir,
      f,
      cycleProject,
      '循环二',
      '循环问题二',
      '2026-12-14T16:01:00.000Z',
      e
    );

    for (const id of [a, b, c]) {
      writeJsonl(path.join(projectDir, id, 'subagents', 'agent-1.jsonl'), [
        {
          type: 'user',
          sessionId: id,
          cwd: project,
          message: { role: 'user', content: `子代理 ${id}` },
        },
      ]);
    }

    const historyFile = path.join(home, '.claude', 'history.jsonl');
    const historyEntries: Array<Record<string, any>> = [];
    const addHistory = (
      id: string,
      sessionProject: string,
      count: number
    ): void => {
      for (let index = 0; index < count; index += 1) {
        historyEntries.push({
          display: `${id} prompt ${index}`,
          project: sessionProject,
          sessionId: id,
          timestamp: 1765710000000 + index,
        });
      }
    };
    addHistory(a, project, 1);
    addHistory(b, project, 2);
    addHistory(c, project, 3);
    addHistory(d, project, 1);
    addHistory(p, project, 1);
    addHistory(e, cycleProject, 1);
    addHistory(f, cycleProject, 1);
    writeJsonl(historyFile, historyEntries);

    let sessions = await claudeAdapter.listSessions(options);
    assertEqual(sessions.length, 5, '续接会话合并后只保留最新会话及无关联会话');
    const byId = new Map(sessions.map((session) => [session.id, session]));
    assert(!byId.has(a) && !byId.has(b), '被续接的旧会话不单独展示');
    assert(byId.has(d), '续接目标缺失时保留原会话');
    assert(byId.has(p), '独立会话保持展示');
    assert(byId.has(e) && byId.has(f), '循环续接不隐藏任何会话');
    const merged = byId.get(c)!;
    assertEqual(merged.continuedFrom, [a, b], '合并按从旧到新记录续接来源');
    assertEqual(merged.promptCount, 6, '合并后汇总历史提示词数量');
    assertEqual(merged.title, '最终标题', '合并后使用最新会话标题');
    assertEqual(merged.titleSource, 'ai', '合并后标题来源来自最新会话');
    assertEqual(merged.projectPath, project, '合并后项目路径正确');
    assertEqual(
      claudeAdapter.resumeCommand(merged, options),
      { command: 'claude', args: ['--resume', c] },
      '恢复命令使用最新会话 ID'
    );

    // Move: the whole continuation chain moves together and stays merged in the target project
    const moved = await transferClaudeSession(
      merged,
      options,
      targetProject,
      'move',
      sessions
    );
    assertEqual(moved.sessionId, c, '移动合并会话保留最新 ID');
    assertEqual(moved.sourceRemoved, true, '移动合并会话删除全部源文件');
    const movedDir = path.dirname(moved.filePath);
    for (const id of [a, b, c]) {
      assert(
        fs.existsSync(path.join(movedDir, `${id}.jsonl`)),
        `移动后目标包含续接片段 ${id}`
      );
      assert(
        !fs.existsSync(path.join(projectDir, `${id}.jsonl`)),
        `移动后源目录移除续接片段 ${id}`
      );
      assert(
        !fs.existsSync(path.join(projectDir, id)),
        `移动后源目录移除子代理 ${id}`
      );
      assert(
        transcriptValues(path.join(movedDir, `${id}.jsonl`), 'cwd').every(
          (cwd) => cwd === targetProject
        ),
        `移动改写续接片段 cwd ${id}`
      );
    }
    assert(
      readJsonLines(path.join(movedDir, `${a}.jsonl`)).some(
        (entry) =>
          entry.type === 'continued-in' &&
          entry.continuedInSessionId === b
      ),
      '移动后保留续接关联'
    );
    let history = readJsonLines(historyFile);
    for (const id of [a, b, c]) {
      assert(
        history
          .filter((entry) => entry.sessionId === id)
          .every((entry) => entry.project === targetProject),
        `移动更新续接片段 history ${id}`
      );
    }

    claudeAdapter.invalidateCaches();
    sessions = await claudeAdapter.listSessions(options);
    assertEqual(sessions.length, 5, '移动后续接链仍只展示一条合并会话');
    const movedMerged = sessions.find((session) => session.id === c);
    assert(movedMerged, '移动后找到合并会话');
    assertEqual(
      movedMerged!.projectPath,
      targetProject,
      '移动后合并会话归属目标项目'
    );
    assertEqual(
      movedMerged!.continuedFrom,
      [a, b],
      '移动后合并来源保持不变'
    );
    assertEqual(movedMerged!.promptCount, 6, '移动后汇总提示词数量不变');

    // Copy: only the latest transcript is copied as a new standalone session; the source chain stays merged
    const copied = await transferClaudeSession(
      movedMerged!,
      options,
      copyProject,
      'copy',
      sessions
    );
    assert(copied.sessionId !== c, '复制合并会话生成新的 ID');
    assert(
      fs.existsSync(path.join(movedDir, `${c}.jsonl`)),
      '复制保留源合并会话'
    );
    assert(
      !fs.existsSync(path.join(path.dirname(copied.filePath), `${a}.jsonl`)),
      '复制不复制旧续接片段'
    );
    claudeAdapter.invalidateCaches();
    sessions = await claudeAdapter.listSessions(options);
    const copiedSession = sessions.find(
      (session) => session.id === copied.sessionId
    );
    assert(copiedSession, '复制后扫描到新独立会话');
    assertEqual(
      copiedSession!.projectPath,
      copyProject,
      '复制会话归属新项目'
    );
    assert(
      !copiedSession!.continuedFrom || copiedSession!.continuedFrom.length === 0,
      '复制会话不携带旧续接链'
    );
    assertEqual(sessions.length, 6, '复制后会话总数');

    // Delete: remove the merged conversation together with every continued segment
    await claudeAdapter.deleteSession(movedMerged!, options);
    for (const id of [a, b, c]) {
      assert(
        !fs.existsSync(path.join(movedDir, `${id}.jsonl`)),
        `删除合并会话移除转录 ${id}`
      );
      assert(
        !fs.existsSync(path.join(movedDir, id)),
        `删除合并会话移除子代理 ${id}`
      );
    }
    history = readJsonLines(historyFile);
    for (const id of [a, b, c]) {
      assert(
        !history.some((entry) => entry.sessionId === id),
        `删除合并会话移除 history ${id}`
      );
    }
    claudeAdapter.invalidateCaches();
    sessions = await claudeAdapter.listSessions(options);
    assertEqual(sessions.length, 5, '删除合并会话后剩余会话数');
    assert(
      sessions.some((session) => session.id === copied.sessionId),
      '删除源合并会话不影响复制出的独立会话'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testOtherAgentContinuations(): Promise<void> {
  console.log('• 其他 Agent 的续接、分段与分支');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cliseothercont'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'projects', 'app');
    fs.mkdirSync(project, { recursive: true });
    const makeOptions = (binaryPath: string): AgentOptions => ({
      homeDir: home,
      platform: process.platform,
      binaryPath,
      extraArgs: [],
      maxSessionsPerProject: 50,
    });

    // Codex CLI: forked_from_id chains with copied history merge into the newest session
    const codexRoot = path.join(home, '.codex', 'sessions', '2026', '01', '02');
    const codexA = 'a1000000-0000-4000-8000-000000000001';
    const codexB = 'b1000000-0000-4000-8000-000000000002';
    const codexC = 'c1000000-0000-4000-8000-000000000003';
    const codexD = 'd1000000-0000-4000-8000-000000000004';
    const codexE = 'e1000000-0000-4000-8000-000000000005';
    const writeCodexRollout = (
      id: string,
      stamp: string,
      prompt: string,
      fork?: { parentId?: string; historyBase?: string }
    ): string => {
      const file = path.join(
        codexRoot,
        `rollout-2026-01-02T03-04-05-${id}.jsonl`
      );
      const payload: Record<string, any> = { id, cwd: project };
      if (fork?.parentId) payload.forked_from_id = fork.parentId;
      if (fork?.historyBase) {
        payload.history_base = { thread_id: fork.historyBase };
      }
      writeJsonl(file, [
        { timestamp: stamp, type: 'session_meta', payload },
        {
          timestamp: stamp,
          type: 'event_msg',
          payload: { type: 'user_message', message: prompt },
        },
        {
          timestamp: stamp,
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: `${prompt} 回答` }],
          },
        },
      ]);
      return file;
    };
    const fileA = writeCodexRollout(
      codexA,
      '2026-01-02T03:04:05.000Z',
      '旧 Codex 问题'
    );
    const fileB = writeCodexRollout(
      codexB,
      '2026-01-02T03:05:05.000Z',
      '中间 Codex 问题',
      { parentId: codexA }
    );
    const fileC = writeCodexRollout(
      codexC,
      '2026-01-02T03:06:05.000Z',
      '最新 Codex 问题',
      { parentId: codexB }
    );
    const fileD = writeCodexRollout(
      codexD,
      '2026-01-02T03:07:05.000Z',
      '引用父历史 Codex'
    );
    const fileE = writeCodexRollout(
      codexE,
      '2026-01-02T03:08:05.000Z',
      '引用子 Codex',
      { parentId: codexD, historyBase: codexD }
    );
    const codexOptions = makeOptions('codex');
    let codexSessions = await codexAdapter.listSessions(codexOptions);
    assertEqual(codexSessions.length, 3, 'Codex fork 链合并后会话数');
    const codexById = new Map(
      codexSessions.map((session) => [session.id, session])
    );
    assert(!codexById.has(codexA) && !codexById.has(codexB), 'Codex 复制式 fork 隐藏父会话');
    assertEqual(
      codexById.get(codexC)?.continuedFrom,
      [codexA, codexB],
      'Codex fork 链记录父会话顺序'
    );
    assertEqual(
      codexById.get(codexC)?.title,
      '最新 Codex 问题',
      'Codex 合并后使用最新会话标题'
    );
    assertEqual(
      codexAdapter.resumeCommand(codexById.get(codexC)!, codexOptions),
      { command: 'codex', args: ['resume', codexC] },
      'Codex 恢复使用最新会话 ID'
    );
    assert(
      codexById.has(codexD) && codexById.has(codexE),
      'Codex 引用式 fork 保留父子会话'
    );
    assert(
      !codexById.get(codexE)?.continuedFrom,
      'Codex 引用式 fork 不隐藏父会话'
    );

    // SQLite threads path uses the same fork metadata from rollout headers
    let DatabaseSync: any;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch {
      DatabaseSync = undefined;
    }
    let dbPath = '';
    if (DatabaseSync) {
      dbPath = path.join(home, '.codex', 'state_1.sqlite');
      const db = new DatabaseSync(dbPath);
      db.exec(
        'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, updated_at_ms INTEGER, archived INTEGER)'
      );
      const insert = db.prepare(
        'INSERT INTO threads (id, rollout_path, cwd, title, updated_at_ms, archived) VALUES (?, ?, ?, ?, ?, 0)'
      );
      const rows: Array<[string, string, string]> = [
        [codexA, fileA, 'DB 旧标题'],
        [codexB, fileB, 'DB 中间标题'],
        [codexC, fileC, 'DB 最新标题'],
        [codexD, fileD, 'DB 引用父标题'],
        [codexE, fileE, 'DB 引用子标题'],
      ];
      rows.forEach(([id, file, title], index) => {
        insert.run(id, file, project, title, Date.now() + index);
      });
      db.close();
      codexAdapter.invalidateCaches();
      codexSessions = await codexAdapter.listSessions(codexOptions);
      assertEqual(codexSessions.length, 3, 'Codex SQLite 路径合并 fork 链');
      const dbC = codexSessions.find((session) => session.id === codexC);
      assert(dbC, 'Codex SQLite 路径保留最新子会话');
      assertEqual(
        dbC!.continuedFrom,
        [codexA, codexB],
        'Codex SQLite 路径记录续接来源'
      );
      await codexAdapter.deleteSession(dbC!, codexOptions);
      for (const file of [fileA, fileB, fileC]) {
        assert(!fs.existsSync(file), `Codex 删除合并会话移除 rollout ${path.basename(file)}`);
      }
      assert(fs.existsSync(fileD) && fs.existsSync(fileE), 'Codex 删除不动引用式 fork');
      const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
      const remaining = verifyDb
        .prepare('SELECT id FROM threads ORDER BY id')
        .all() as Array<{ id: string }>;
      verifyDb.close();
      assertEqual(
        remaining.map((row) => row.id),
        [codexD, codexE],
        'Codex 删除合并会话清理整条线程记录'
      );
    } else {
      await codexAdapter.deleteSession(codexById.get(codexC)!, codexOptions);
      for (const file of [fileA, fileB, fileC]) {
        assert(!fs.existsSync(file), `Codex 删除合并会话移除 rollout ${path.basename(file)}`);
      }
      assert(fs.existsSync(fileD) && fs.existsSync(fileE), 'Codex 删除不动引用式 fork');
    }

    // TRAE CLI: resumed sessions may split into multiple rollout segments with the same session ID
    const traeRoot = path.join(home, '.trae', 'cli', 'sessions', '2026', '01', '02');
    const traeSegId = '55555555-5555-4555-8555-555555555555';
    const traeTurnId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const traeSegOne = path.join(
      traeRoot,
      `rollout-2026-01-02T03-04-05-${traeSegId}.jsonl`
    );
    const traeSegTwo = path.join(
      traeRoot,
      `rollout-2026-01-02T04-00-00-${traeSegId}_${traeTurnId}.jsonl`
    );
    writeJsonl(traeSegOne, [
      {
        timestamp: '2026-01-02T03:04:05.000Z',
        type: 'session_meta',
        payload: { id: traeSegId, cwd: project },
      },
      {
        timestamp: '2026-01-02T03:04:06.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'TRAE 第一段' },
      },
      {
        timestamp: '2026-01-02T03:04:07.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'TRAE 回答一' }],
        },
      },
    ]);
    writeJsonl(traeSegTwo, [
      {
        timestamp: '2026-01-02T04:00:01.000Z',
        type: 'turn_context',
        payload: { cwd: project },
      },
      {
        timestamp: '2026-01-02T04:00:02.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'TRAE 第二段' },
      },
      {
        timestamp: '2026-01-02T04:00:03.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'TRAE 回答二' }],
        },
      },
    ]);
    const traeParentId = '61000000-0000-4000-8000-000000000001';
    const traeChildId = '62000000-0000-4000-8000-000000000002';
    const traeParentFile = path.join(
      traeRoot,
      `rollout-2026-01-02T05-00-00-${traeParentId}.jsonl`
    );
    const traeChildFile = path.join(
      traeRoot,
      `rollout-2026-01-02T06-00-00-${traeChildId}.jsonl`
    );
    writeJsonl(traeParentFile, [
      {
        timestamp: '2026-01-02T05:00:00.000Z',
        type: 'session_meta',
        payload: { id: traeParentId, cwd: project },
      },
      {
        timestamp: '2026-01-02T05:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'TRAE 父问题' },
      },
      {
        timestamp: '2026-01-02T05:00:02.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'TRAE 父回答' }],
        },
      },
    ]);
    writeJsonl(traeChildFile, [
      {
        timestamp: '2026-01-02T06:00:00.000Z',
        type: 'session_meta',
        payload: {
          id: traeChildId,
          cwd: project,
          forked_from_id: traeParentId,
        },
      },
      {
        timestamp: '2026-01-02T06:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'TRAE 子问题' },
      },
      {
        timestamp: '2026-01-02T06:00:02.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'TRAE 子回答' }],
        },
      },
    ]);
    const traeOptions = makeOptions('traex');
    let traeSessions = await traeAdapter.listSessions(traeOptions);
    assertEqual(traeSessions.length, 2, 'TRAE 分段与 fork 合并后会话数');
    const traeById = new Map(
      traeSessions.map((session) => [session.id, session])
    );
    const traeSegSession = traeById.get(traeSegId)!;
    assert(traeSegSession, 'TRAE 分段会话只展示一条');
    assertEqual(
      traeSegSession.segmentFiles?.length,
      2,
      'TRAE 分段会话记录全部 rollout 文件'
    );
    assertEqual(
      traeSegSession.promptCount,
      2,
      'TRAE 分段会话汇总提示词数量'
    );
    assertEqual(traeSegSession.title, 'TRAE 第一段', 'TRAE 分段会话沿用首段标题');
    const traeMergedSession = traeById.get(traeChildId)!;
    assert(traeMergedSession, 'TRAE fork 保留最新子会话');
    assert(!traeById.has(traeParentId), 'TRAE fork 隐藏父会话');
    assertEqual(
      traeMergedSession.continuedFrom,
      [traeParentId],
      'TRAE fork 记录父会话'
    );
    assertEqual(
      traeAdapter.resumeCommand(traeMergedSession, traeOptions),
      { command: 'traex', args: ['resume', traeChildId] },
      'TRAE fork 恢复使用最新会话 ID'
    );
    const traeSegTranscript = await traeAdapter.readTranscript(
      traeSegSession,
      traeOptions,
      100
    );
    assertEqual(
      kinds(traeSegTranscript),
      ['user', 'assistant', 'user', 'assistant'],
      'TRAE 分段转录按顺序读取全部片段'
    );
    assert(
      traeSegTranscript.events.some((event) => event.text.includes('TRAE 第二段')),
      'TRAE 分段转录包含后续片段'
    );
    await traeAdapter.deleteSession(traeMergedSession, traeOptions);
    assert(
      !fs.existsSync(traeParentFile) && !fs.existsSync(traeChildFile),
      'TRAE 删除 fork 会话移除父子 rollout'
    );
    assert(
      fs.existsSync(traeSegOne) && fs.existsSync(traeSegTwo),
      'TRAE 删除 fork 保留分段会话'
    );
    await traeAdapter.deleteSession(traeSegSession, traeOptions);
    assert(
      !fs.existsSync(traeSegOne) && !fs.existsSync(traeSegTwo),
      'TRAE 删除分段会话移除全部片段'
    );

    // Kimi Code CLI: explicit /fork records forkedFrom in state.json; keep both sessions visible and mark the fork
    const kimiRoot = path.join(home, '.kimi-code');
    const kimiParentId = 'session_kimi_parent';
    const kimiForkId = 'session_kimi_fork';
    const makeKimiSession = (
      id: string,
      title: string,
      forkedFrom?: string
    ): string => {
      const dir = path.join(kimiRoot, 'sessions', 'wd_app', id);
      fs.mkdirSync(path.join(dir, 'agents', 'main'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'state.json'),
        JSON.stringify({
          title,
          workDir: project,
          updatedAt: '2026-01-02T03:04:09.000Z',
          ...(forkedFrom ? { forkedFrom } : {}),
        }),
        'utf8'
      );
      writeJsonl(path.join(dir, 'agents', 'main', 'wire.jsonl'), [
        {
          type: 'turn.prompt',
          input: [{ type: 'text', text: `${title} 问题` }],
          origin: { kind: 'user' },
          time: 1767323045000,
        },
      ]);
      return dir;
    };
    const kimiParentDir = makeKimiSession(kimiParentId, 'Kimi 原会话');
    const kimiForkDir = makeKimiSession(kimiForkId, 'Kimi 分支会话', kimiParentId);
    writeJsonl(path.join(kimiRoot, 'session_index.jsonl'), [
      { sessionId: kimiParentId, sessionDir: kimiParentDir, workDir: project },
      { sessionId: kimiForkId, sessionDir: kimiForkDir, workDir: project },
    ]);
    const kimiSessions = await kimiAdapter.listSessions(makeOptions('kimi'));
    assertEqual(kimiSessions.length, 2, 'Kimi 显式 fork 保留两条会话');
    const kimiFork = kimiSessions.find((session) => session.id === kimiForkId);
    assertEqual(kimiFork?.forkedFrom, kimiParentId, 'Kimi 读取 forkedFrom 分支标记');
    assert(
      !kimiSessions.find((session) => session.id === kimiParentId)?.forkedFrom,
      'Kimi 原会话不带分支标记'
    );

    // GitHub Copilot CLI: /fork copies history and writes session.info(infoType=fork) with the parent id
    const copilotId = 'copilot-fork-session';
    const copilotParentId = 'copilot-parent-session';
    const copilotDir = path.join(
      home,
      '.copilot',
      'session-state',
      copilotId
    );
    fs.mkdirSync(copilotDir, { recursive: true });
    fs.writeFileSync(
      path.join(copilotDir, 'workspace.yaml'),
      `id: ${copilotId}\ncwd: ${project}\nname: Copilot 分支\nupdated_at: 2026-01-02T03:04:09.000Z\n`,
      'utf8'
    );
    writeJsonl(path.join(copilotDir, 'events.jsonl'), [
      {
        type: 'session.start',
        timestamp: '2026-01-02T03:04:05.000Z',
        data: { sessionId: copilotId, context: { cwd: project } },
      },
      {
        type: 'session.info',
        timestamp: '2026-01-02T03:04:06.000Z',
        data: {
          infoType: 'fork',
          message: `Forked from "Copilot 原会话" (${copilotParentId}) as Copilot 分支`,
        },
      },
      {
        type: 'user.message',
        timestamp: '2026-01-02T03:04:07.000Z',
        data: { source: 'user', content: 'Copilot 分支问题' },
      },
    ]);
    const copilotSessions = await copilotAdapter.listSessions(
      makeOptions('copilot')
    );
    assertEqual(copilotSessions.length, 1, 'Copilot 扫描到 fork 会话');
    assertEqual(
      copilotSessions[0].forkedFrom,
      copilotParentId,
      'Copilot 从 session.info 解析父会话 ID'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testMinimax(): Promise<void> {
  console.log('• MiniMax Code 适配器');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clisemini'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'projects', 'app');
    fs.mkdirSync(project, { recursive: true });
    const options: AgentOptions = {
      homeDir: home,
      platform: process.platform,
      binaryPath: 'mcode',
      extraArgs: ['--selftest-flag'],
      maxSessionsPerProject: 50,
    };
    const v2 = path.join(home, '.minimax', 'v2');
    const sessionsRoot = path.join(v2, 'sessions');
    const dbPath = path.join(v2, 'sqlite', 'runtime-state.sqlite');
    const idOne = 'mvs_selftest_session_one';
    const idTwo = 'mvs_selftest_session_two';
    const encodeDir = (id: string, stamp: string): string =>
      `${stamp}-session_${Buffer.from(id, 'utf8').toString('base64url')}`;
    const createdAtOne = Date.UTC(2026, 11, 13, 12, 0, 0, 0);
    const createdAtTwo = Date.UTC(2026, 11, 12, 3, 4, 5, 6);
    const dirOne = path.join(
      sessionsRoot,
      '2026',
      '12',
      '13',
      encodeDir(idOne, '12-00-00-000')
    );
    const dirTwo = path.join(
      sessionsRoot,
      '2026',
      '12',
      '12',
      encodeDir(idTwo, '03-04-05-006')
    );
    fs.mkdirSync(dirOne, { recursive: true });
    fs.mkdirSync(dirTwo, { recursive: true });

    const wrapped = '<system-reminder>内部提示</system-reminder>\n修复 MiniMax 会话';
    const wrappedStart = wrapped.indexOf('修复');
    const baseTime = createdAtOne + 1000;
    writeJsonl(path.join(dirOne, 'messages.jsonl'), [
      {
        message_id: 'msg-u1',
        turn_id: 'turn-1',
        message: {
          role: 'user',
          content: [{ type: 'text', text: wrapped }],
          timestamp: baseTime,
          canonicalTextRange: {
            startOffset: wrappedStart,
            endOffset: wrapped.length,
          },
        },
      },
      {
        message_id: 'msg-u2',
        turn_id: 'turn-2',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: '<system-reminder>x</system-reminder>' },
          ],
          genuineUserQueryText: '第二个问题',
          timestamp: baseTime + 1000,
        },
      },
      {
        message_id: 'msg-u3',
        turn_id: 'turn-3',
        message: {
          role: 'user',
          content: [{ type: 'text', text: '后台任务提示' }],
          hostMetadata: { backgroundTaskOrigin: 'cron' },
          timestamp: baseTime + 1500,
        },
      },
      {
        message_id: 'msg-a1',
        turn_id: 'turn-1',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '先检查一下' },
            { type: 'text', text: '好的，开始修复' },
            {
              type: 'toolCall',
              id: 'c1',
              name: 'read_file',
              arguments: '{"path":"src/main.ts"}',
            },
          ],
          timestamp: baseTime + 2000,
        },
      },
      {
        message_id: 'msg-t1',
        turn_id: 'turn-1',
        message: {
          role: 'toolResult',
          toolCallId: 'c1',
          toolName: 'read_file',
          content: [{ type: 'text', text: 'console.log("hi")' }],
          timestamp: baseTime + 3000,
        },
      },
      {
        message_id: 'msg-c1',
        turn_id: 'turn-1',
        message: {
          role: 'compactionSummary',
          summary: 'Earlier work',
          tokensBefore: 1000,
          timestamp: baseTime + 4000,
        },
      },
    ]);
    fs.writeFileSync(
      path.join(dirOne, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        sessionId: idOne,
        createdAtMs: createdAtOne,
        updatedAtMs: baseTime + 4000,
      }),
      'utf8'
    );
    writeJsonl(path.join(dirTwo, 'messages.jsonl'), [
      {
        message_id: 'msg2-u1',
        turn_id: 'turn-1',
        message: {
          role: 'user',
          content: '第二条会话提示',
          timestamp: createdAtTwo + 1000,
        },
      },
      {
        message_id: 'msg2-a1',
        turn_id: 'turn-1',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '收到' }],
          timestamp: createdAtTwo + 2000,
        },
      },
    ]);
    fs.writeFileSync(
      path.join(dirTwo, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        sessionId: idTwo,
        createdAtMs: createdAtTwo,
        updatedAtMs: createdAtTwo + 2000,
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(home, '.minimax', 'config.yaml'),
      'defaultModel: test\n',
      'utf8'
    );

    const configs = await minimaxAdapter.listConfigFiles(options);
    assert(
      configs.find((file) => file.label === 'config.yaml')?.exists === true,
      'MiniMax config.yaml 存在'
    );

    let DatabaseSync: any;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch {
      DatabaseSync = undefined;
    }

    let sessionOne: SessionInfo | undefined;
    if (DatabaseSync) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE local_runtime_sessions (
          session_id TEXT PRIMARY KEY,
          title TEXT,
          workspace_dir TEXT,
          project_workspace_dir TEXT,
          created_at_ms INTEGER,
          updated_at_ms INTEGER,
          archived INTEGER DEFAULT 0,
          visibility TEXT DEFAULT 'visible',
          session_kind TEXT DEFAULT 'conversation',
          purpose TEXT,
          agent_name TEXT,
          parent_session_id TEXT,
          extra_data_json TEXT,
          history_relative_dir TEXT,
          columnar_version INTEGER DEFAULT 3,
          record_json TEXT
        )
      `);
      const insert = db.prepare(`
        INSERT INTO local_runtime_sessions (
          session_id, title, workspace_dir, project_workspace_dir,
          created_at_ms, updated_at_ms, archived, visibility, session_kind,
          purpose, agent_name, parent_session_id, history_relative_dir,
          columnar_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insert.run(
        idOne,
        'MiniMax 数据库标题',
        project,
        '',
        createdAtOne,
        baseTime + 4000,
        0,
        'visible',
        'conversation',
        '',
        'mavis',
        '',
        `2026/12/13/${encodeDir(idOne, '12-00-00-000')}`,
        3
      );
      insert.run(
        idTwo,
        '',
        '',
        project,
        createdAtTwo,
        createdAtTwo + 2000,
        0,
        'visible',
        'conversation',
        '',
        'mavis',
        '',
        '',
        3
      );
      insert.run(
        'mvs_selftest_hidden',
        '隐藏会话',
        project,
        '',
        createdAtOne,
        baseTime,
        0,
        'hidden',
        'conversation',
        '',
        'mavis',
        '',
        `2026/12/13/${encodeDir(idOne, '12-00-00-000')}`,
        3
      );
      insert.run(
        'mvs_selftest_task',
        '子代理会话',
        project,
        '',
        createdAtOne,
        baseTime,
        0,
        'visible',
        'task',
        'local-task:1',
        'worker',
        idOne,
        `2026/12/13/${encodeDir(idOne, '12-00-00-000')}`,
        3
      );
      db.close();

      const sessions = await minimaxAdapter.listSessions(options);
      assertEqual(sessions.length, 2, 'MiniMax 过滤隐藏与子代理会话');
      const byId = new Map(sessions.map((session) => [session.id, session]));
      sessionOne = byId.get(idOne);
      const sessionTwo = byId.get(idTwo);
      assert(sessionOne, 'MiniMax 会话一存在');
      assert(sessionTwo, 'MiniMax 会话二存在');
      assertEqual(sessionOne!.title, 'MiniMax 数据库标题', 'MiniMax 数据库标题');
      assertEqual(sessionOne!.titleSource, 'history', 'MiniMax 数据库标题来源');
      assertEqual(sessionOne!.projectPath, project, 'MiniMax workspace_dir 项目路径');
      assertEqual(sessionOne!.promptCount, 2, 'MiniMax 提示词计数');
      assertEqual(sessionTwo!.title, '第二条会话提示', 'MiniMax 首条用户提示标题');
      assertEqual(sessionTwo!.titleSource, 'prompt', 'MiniMax 提示标题来源');
      assertEqual(sessionTwo!.projectPath, project, 'MiniMax project_workspace_dir 回退');

      const transcript = await minimaxAdapter.readTranscript(
        sessionOne!,
        options,
        100
      );
      assertEqual(
        kinds(transcript),
        ['user', 'user', 'thinking', 'assistant', 'tool', 'tool-result', 'system'],
        'MiniMax 转录事件'
      );
      assertEqual(
        transcript.events[0].text,
        '修复 MiniMax 会话',
        'MiniMax canonicalTextRange 提取'
      );
      assertEqual(
        transcript.events[1].text,
        '第二个问题',
        'MiniMax genuineUserQueryText 提取'
      );
      assertEqual(
        transcript.events[4].toolName,
        'read_file',
        'MiniMax 工具调用名称'
      );
      assert(
        transcript.events[4].text.includes('"path"'),
        'MiniMax 工具参数格式化'
      );
      assertEqual(
        minimaxAdapter.resumeCommand(sessionOne!, options),
        {
          command: 'mcode',
          args: ['--session', idOne, '--selftest-flag'],
        },
        'MiniMax 恢复命令'
      );
      assertEqual(
        minimaxAdapter.newSessionCommand(options, '新会话'),
        { command: 'mcode', args: ['--selftest-flag', '新会话'] },
        'MiniMax 新会话命令'
      );

      await minimaxAdapter.deleteSession(sessionOne!, options);
      assert(!fs.existsSync(dirOne), 'MiniMax 删除会话目录');
      const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
      const remaining = verifyDb
        .prepare('SELECT COUNT(*) AS n FROM local_runtime_sessions WHERE session_id = ?')
        .get(idOne) as { n: number };
      verifyDb.close();
      assertEqual(Number(remaining.n), 0, 'MiniMax 删除数据库行');

      for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
      }
      const fallbackSessions = await minimaxAdapter.listSessions(options);
      assertEqual(fallbackSessions.length, 1, 'MiniMax 无数据库时扫描会话目录');
      assertEqual(fallbackSessions[0].id, idTwo, 'MiniMax 回退会话 ID');
      assertEqual(
        fallbackSessions[0].title,
        '第二条会话提示',
        'MiniMax 回退会话标题'
      );
    } else {
      const sessions = await minimaxAdapter.listSessions(options);
      assertEqual(sessions.length, 2, 'MiniMax 无 node:sqlite 时扫描会话目录');
      sessionOne = sessions.find((session) => session.id === idOne);
      assert(sessionOne, 'MiniMax 回退会话一存在');
      const transcript = await minimaxAdapter.readTranscript(
        sessionOne!,
        options,
        100
      );
      assertEqual(
        kinds(transcript),
        ['user', 'user', 'thinking', 'assistant', 'tool', 'tool-result', 'system'],
        'MiniMax 回退转录事件'
      );
      await minimaxAdapter.deleteSession(sessionOne!, options);
      assert(!fs.existsSync(dirOne), 'MiniMax 回退删除会话目录');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testOpenCode(): Promise<void> {
  console.log('• OpenCode 适配器');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cliopen'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'projects', 'opencode-demo');
    fs.mkdirSync(project, { recursive: true });
    const makeOptions = (
      dataDirOverride?: string,
      binaryPath = 'opencode',
      extraArgs: string[] = []
    ): AgentOptions => ({
      homeDir: home,
      platform: process.platform,
      binaryPath,
      extraArgs,
      dataDirOverride,
      maxSessionsPerProject: 50,
    });
    const writeJson = (file: string, value: unknown): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value), 'utf8');
    };

    // Legacy JSON file store
    const legacyData = path.join(home, '.local', 'share', 'opencode');
    const legacyStorage = path.join(legacyData, 'storage');
    const legacyId = 'ses_legacy_1';
    const legacySessionFile = path.join(
      legacyStorage,
      'session',
      'proj_legacy',
      `${legacyId}.json`
    );
    writeJson(legacySessionFile, {
      id: legacyId,
      slug: 'legacy',
      projectID: 'proj_legacy',
      directory: project,
      title: 'OpenCode 旧版会话',
      version: '1.1.0',
      time: { created: 1767323045000, updated: 1767323090000 },
    });
    writeJson(
      path.join(
        legacyStorage,
        'session',
        'proj_legacy',
        'ses_legacy_child.json'
      ),
      {
        id: 'ses_legacy_child',
        projectID: 'proj_legacy',
        parentID: legacyId,
        directory: project,
        title: '子代理会话',
        time: { created: 1767323045000, updated: 1767323090000 },
      }
    );
    const legacyMessageDir = path.join(
      legacyStorage,
      'message',
      legacyId
    );
    writeJson(path.join(legacyMessageDir, 'msg_user.json'), {
      id: 'msg_user',
      sessionID: legacyId,
      role: 'user',
      time: { created: 1767323045000 },
    });
    writeJson(path.join(legacyMessageDir, 'msg_assistant.json'), {
      id: 'msg_assistant',
      sessionID: legacyId,
      role: 'assistant',
      parentID: 'msg_user',
      time: { created: 1767323046000, completed: 1767323048000 },
    });
    writeJson(
      path.join(legacyStorage, 'part', 'msg_user', '001_text.json'),
      {
        id: 'prt_user_text',
        messageID: 'msg_user',
        type: 'text',
        text: 'OpenCode 旧版问题',
      }
    );
    writeJson(
      path.join(legacyStorage, 'part', 'msg_user', '002_file.json'),
      {
        id: 'prt_user_file',
        messageID: 'msg_user',
        type: 'file',
        mime: 'image/png',
        filename: 'photo.png',
        url: 'data:image/png;base64,AAAA',
      }
    );
    writeJson(
      path.join(legacyStorage, 'part', 'msg_assistant', '001_text.json'),
      {
        id: 'prt_assistant_text',
        messageID: 'msg_assistant',
        type: 'text',
        text: 'OpenCode 旧版回答',
      }
    );
    writeJson(
      path.join(legacyStorage, 'part', 'msg_assistant', '002_reason.json'),
      {
        id: 'prt_assistant_reason',
        messageID: 'msg_assistant',
        type: 'reasoning',
        text: '旧版思考',
      }
    );
    writeJson(
      path.join(legacyStorage, 'part', 'msg_assistant', '003_tool.json'),
      {
        id: 'prt_assistant_tool',
        messageID: 'msg_assistant',
        type: 'tool',
        tool: 'read',
        callID: 'call_1',
        state: {
          status: 'completed',
          input: { filePath: 'a.ts' },
          output: 'legacy file contents',
        },
      }
    );
    writeJson(
      path.join(legacyStorage, 'part', 'msg_assistant', '004_compact.json'),
      {
        id: 'prt_assistant_compact',
        messageID: 'msg_assistant',
        type: 'compaction',
        auto: true,
      }
    );

    const legacyOptions = makeOptions(undefined, 'opencode', ['--flag']);
    let legacySessions = await opencodeAdapter.listSessions(legacyOptions);
    assertEqual(legacySessions.length, 1, 'OpenCode 旧版扫描到 1 个根会话');
    const legacySession = legacySessions[0];
    assertEqual(legacySession.id, legacyId, 'OpenCode 旧版会话 ID');
    assertEqual(legacySession.title, 'OpenCode 旧版会话', 'OpenCode 旧版标题');
    assertEqual(legacySession.projectPath, project, 'OpenCode 旧版项目路径');
    assertEqual(
      legacySession.filePath,
      legacySessionFile,
      'OpenCode 旧版会话文件路径'
    );
    const legacyTranscript = await opencodeAdapter.readTranscript(
      legacySession,
      legacyOptions,
      100
    );
    assertEqual(
      kinds(legacyTranscript),
      ['user', 'assistant', 'thinking', 'tool', 'tool-result', 'system'],
      'OpenCode 旧版转录事件'
    );
    assert(
      legacyTranscript.events[0].text.includes('OpenCode 旧版问题') &&
        legacyTranscript.events[0].text.includes('[Image: photo.png]'),
      'OpenCode 旧版用户附件'
    );
    assert(
      legacyTranscript.events[4].text.includes('legacy file contents'),
      'OpenCode 旧版工具输出'
    );
    const legacyResume = opencodeAdapter.resumeCommand(
      legacySession,
      legacyOptions
    );
    assertEqual(
      legacyResume,
      {
        command: 'opencode',
        args: ['--session', legacyId, '--flag'],
      },
      'OpenCode resume 命令'
    );
    assertEqual(
      opencodeAdapter.newSessionCommand(legacyOptions, 'hello world'),
      {
        command: 'opencode',
        args: ['--flag', '--prompt', 'hello world'],
      },
      'OpenCode 新会话命令'
    );
    const legacyDetect = await opencodeAdapter.detect(legacyOptions);
    assertEqual(legacyDetect.dataExists, true, 'OpenCode 检测到数据目录');
    writeJson(path.join(home, '.config', 'opencode', 'opencode.json'), {});
    writeJson(path.join(project, 'opencode.json'), {});
    const legacyConfigs = await opencodeAdapter.listConfigFiles(
      legacyOptions,
      project
    );
    assert(
      legacyConfigs.some(
        (file) =>
          file.scope === 'user' &&
          file.label === 'opencode.json' &&
          file.exists
      ),
      'OpenCode 用户配置存在'
    );
    assert(
      legacyConfigs.some(
        (file) =>
          file.scope === 'project' &&
          file.label === 'opencode.json' &&
          file.exists
      ),
      'OpenCode 项目配置存在'
    );
    await opencodeAdapter.deleteSession(legacySession, legacyOptions);
    assert(!fs.existsSync(legacySessionFile), 'OpenCode 删除旧版会话文件');
    assert(!fs.existsSync(legacyMessageDir), 'OpenCode 删除旧版消息目录');
    assert(
      !fs.existsSync(path.join(legacyStorage, 'part', 'msg_assistant')),
      'OpenCode 删除旧版 part 目录'
    );
    legacySessions = await opencodeAdapter.listSessions(legacyOptions);
    assertEqual(legacySessions.length, 0, 'OpenCode 旧版删除后无根会话');

    // SQLite storage (v2 and v1); requires node:sqlite in the test runtime
    let DatabaseSync: any;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch {
      DatabaseSync = undefined;
    }
    if (!DatabaseSync) {
      console.log('  （当前 Node 不支持 node:sqlite，跳过 OpenCode SQLite 测试）');
      return;
    }

    const v2Data = path.join(root, 'opencode-v2');
    fs.mkdirSync(v2Data, { recursive: true });
    const v2DbPath = path.join(v2Data, 'opencode.db');
    const v2Db = new DatabaseSync(v2DbPath);
    v2Db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        fork_session_id TEXT,
        directory TEXT,
        path TEXT,
        title TEXT,
        time_created INTEGER,
        time_updated INTEGER,
        time_archived INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        type TEXT,
        seq INTEGER,
        time_created INTEGER,
        time_updated INTEGER,
        data TEXT
      );
      CREATE TABLE session_part (
        message_id TEXT,
        session_id TEXT,
        ordinal INTEGER,
        type TEXT,
        call_id TEXT,
        time_created INTEGER,
        time_updated INTEGER,
        data TEXT,
        PRIMARY KEY (message_id, ordinal)
      );
    `);
    const v2Root = 'ses_v2_root';
    const v2Fork = 'ses_v2_fork';
    const v2Child = 'ses_v2_child';
    const v2Untitled = 'ses_v2_untitled';
    const insertV2Session = v2Db.prepare(
      'INSERT INTO session_v2 (id, parent_id, fork_session_id, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    insertV2Session.run(
      v2Root,
      null,
      null,
      project,
      'OpenCode V2 会话',
      1767323100000,
      1767323200000
    );
    insertV2Session.run(
      v2Fork,
      null,
      v2Root,
      project,
      'OpenCode V2 分支',
      1767323150000,
      1767323250000
    );
    insertV2Session.run(
      v2Child,
      v2Root,
      null,
      project,
      'OpenCode V2 子代理',
      1767323100000,
      1767323210000
    );
    insertV2Session.run(
      v2Untitled,
      null,
      null,
      project,
      null,
      1767323300000,
      1767323305000
    );
    const insertV2Message = v2Db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    insertV2Message.run(
      'msg_v2_u1',
      v2Root,
      'user',
      0,
      1767323100100,
      1767323100100,
      JSON.stringify({
        text: 'OpenCode V2 问题',
        files: [{ mime: 'image/png', filename: 'shot.png' }],
      })
    );
    insertV2Message.run(
      'msg_v2_a1',
      v2Root,
      'assistant',
      1,
      1767323101000,
      1767323102000,
      JSON.stringify({ time: { created: 1767323101000 }, content: [] })
    );
    insertV2Message.run(
      'msg_v2_a2',
      v2Root,
      'assistant',
      2,
      1767323110000,
      1767323110500,
      JSON.stringify({
        time: { created: 1767323110000 },
        content: [{ type: 'text', text: 'V2 内联回答' }],
      })
    );
    insertV2Message.run(
      'msg_v2_shell',
      v2Root,
      'shell',
      3,
      1767323120000,
      1767323120500,
      JSON.stringify({
        command: 'ls -la',
        output: { output: 'a.txt' },
      })
    );
    insertV2Message.run(
      'msg_v2_compact',
      v2Root,
      'compaction',
      4,
      1767323130000,
      1767323130500,
      JSON.stringify({ status: 'completed', summary: 'V2 压缩摘要' })
    );
    insertV2Message.run(
      'msg_v2_idle',
      v2Root,
      'idle',
      5,
      1767323140000,
      1767323140500,
      JSON.stringify({ text: 'idle words' })
    );
    insertV2Message.run(
      'msg_v2_fork',
      v2Fork,
      'user',
      0,
      1767323150100,
      1767323150100,
      JSON.stringify({ text: 'OpenCode V2 分支问题' })
    );
    insertV2Message.run(
      'msg_v2_untitled',
      v2Untitled,
      'user',
      0,
      1767323300100,
      1767323300100,
      JSON.stringify({ text: '无标题问题' })
    );
    const insertV2Part = v2Db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    insertV2Part.run(
      'msg_v2_a1',
      v2Root,
      0,
      'reasoning',
      1767323101000,
      1767323101000,
      JSON.stringify({ text: 'V2 思考' })
    );
    insertV2Part.run(
      'msg_v2_a1',
      v2Root,
      1,
      'text',
      1767323101000,
      1767323101000,
      JSON.stringify({ text: 'V2 外部回答' })
    );
    insertV2Part.run(
      'msg_v2_a1',
      v2Root,
      2,
      'tool',
      1767323101000,
      1767323101000,
      JSON.stringify({
        name: 'read',
        state: {
          status: 'completed',
          input: { path: 'a.ts' },
          content: [{ type: 'text', text: 'V2 工具输出' }],
        },
      })
    );
    insertV2Part.run(
      'msg_v2_a1',
      v2Root,
      3,
      'tool',
      1767323101000,
      1767323101000,
      JSON.stringify({
        name: 'bash',
        state: {
          status: 'error',
          input: { cmd: 'bad' },
          error: { type: 'exec', message: 'boom' },
        },
      })
    );
    v2Db.close();

    const v2Options = makeOptions(v2Data);
    let v2Sessions = await opencodeAdapter.listSessions(v2Options);
    assertEqual(v2Sessions.length, 3, 'OpenCode V2 根会话数量');
    const v2ById = new Map(
      v2Sessions.map((session) => [session.id, session])
    );
    assert(!v2ById.has(v2Child), 'OpenCode V2 子代理会话默认隐藏');
    const v2RootSession = v2ById.get(v2Root)!;
    assert(v2RootSession, 'OpenCode V2 找到根会话');
    assertEqual(
      v2RootSession.title,
      'OpenCode V2 会话',
      'OpenCode V2 标题'
    );
    assertEqual(v2RootSession.projectPath, project, 'OpenCode V2 项目路径');
    assertEqual(v2RootSession.promptCount, 1, 'OpenCode V2 提示词数量');
    assertEqual(
      v2RootSession.lastActive,
      1767323200000,
      'OpenCode V2 更新时间'
    );
    assertEqual(
      v2ById.get(v2Fork)?.forkedFrom,
      v2Root,
      'OpenCode V2 fork_session_id 分支标记'
    );
    const v2UntitledSession = v2ById.get(v2Untitled)!;
    assertEqual(
      v2UntitledSession.title,
      '无标题问题',
      'OpenCode V2 无标题回退首条用户消息'
    );
    assertEqual(
      v2UntitledSession.titleSource,
      'prompt',
      'OpenCode V2 标题来源 prompt'
    );

    const v2Transcript = await opencodeAdapter.readTranscript(
      v2RootSession,
      v2Options,
      100
    );
    assertEqual(
      kinds(v2Transcript),
      [
        'user',
        'thinking',
        'assistant',
        'tool',
        'tool-result',
        'tool',
        'tool-result',
        'assistant',
        'tool',
        'tool-result',
        'system',
        'assistant',
      ],
      'OpenCode V2 转录事件'
    );
    assert(
      v2Transcript.events[0].text.includes('OpenCode V2 问题') &&
        v2Transcript.events[0].text.includes('[Image: shot.png]'),
      'OpenCode V2 用户消息与附件'
    );
    assert(
      v2Transcript.events[4].text.includes('V2 工具输出'),
      'OpenCode V2 工具输出'
    );
    assert(
      v2Transcript.events[6].text.includes('❌') &&
        v2Transcript.events[6].text.includes('boom'),
      'OpenCode V2 工具错误'
    );
    assert(
      v2Transcript.events[11].text.includes('V2 压缩摘要'),
      'OpenCode V2 压缩摘要'
    );
    assertEqual(
      opencodeAdapter.resumeCommand(v2RootSession, v2Options),
      { command: 'opencode', args: ['--session', v2Root] },
      'OpenCode V2 resume 命令'
    );
    await opencodeAdapter.deleteSession(v2RootSession, v2Options);
    const v2Verify = new DatabaseSync(v2DbPath, { readOnly: true });
    const remainingSessions = v2Verify
      .prepare(
        'SELECT id FROM session_v2 WHERE parent_id IS NULL ORDER BY id'
      )
      .all() as Array<{ id: string }>;
    assertEqual(
      remainingSessions.map((row) => row.id).sort(),
      [v2Fork, v2Untitled].sort(),
      'OpenCode V2 删除会话并级联删除子代理'
    );
    const remainingRootMessages = v2Verify
      .prepare(
        'SELECT COUNT(*) AS n FROM session_message WHERE session_id = ?'
      )
      .get(v2Root) as { n: number };
    const remainingRootParts = v2Verify
      .prepare(
        'SELECT COUNT(*) AS n FROM session_part WHERE session_id = ?'
      )
      .get(v2Root) as { n: number };
    v2Verify.close();
    assertEqual(Number(remainingRootMessages.n), 0, 'OpenCode V2 删除消息');
    assertEqual(Number(remainingRootParts.n), 0, 'OpenCode V2 删除 parts');

    // V1 SQLite tables
    const v1Data = path.join(root, 'opencode-v1');
    fs.mkdirSync(v1Data, { recursive: true });
    const v1DbPath = path.join(v1Data, 'opencode.db');
    const v1Db2 = new DatabaseSync(v1DbPath);
    v1Db2.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        parent_id TEXT,
        directory TEXT,
        title TEXT,
        time_created INTEGER,
        time_updated INTEGER
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        time_created INTEGER,
        data TEXT
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY,
        message_id TEXT,
        data TEXT
      );
    `);
    const v1Id = 'ses_v1_root';
    v1Db2
      .prepare(
        'INSERT INTO session (id, project_id, parent_id, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(v1Id, 'p1', null, project, 'OpenCode V1 会话', 1767323400000, 1767323490000);
    v1Db2
      .prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)'
      )
      .run(
        'msg_v1_user',
        v1Id,
        1767323400100,
        JSON.stringify({ role: 'user', time: { created: 1767323400100 } })
      );
    v1Db2
      .prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)'
      )
      .run(
        'msg_v1_assistant',
        v1Id,
        1767323401000,
        JSON.stringify({
          role: 'assistant',
          time: { created: 1767323401000 },
        })
      );
    v1Db2
      .prepare('INSERT INTO part (id, message_id, data) VALUES (?, ?, ?)')
      .run(
        'prt_v1_user_text',
        'msg_v1_user',
        JSON.stringify({ type: 'text', text: 'OpenCode V1 问题' })
      );
    v1Db2
      .prepare('INSERT INTO part (id, message_id, data) VALUES (?, ?, ?)')
      .run(
        'prt_v1_assistant_text',
        'msg_v1_assistant',
        JSON.stringify({ type: 'text', text: 'OpenCode V1 回答' })
      );
    v1Db2
      .prepare('INSERT INTO part (id, message_id, data) VALUES (?, ?, ?)')
      .run(
        'prt_v1_assistant_tool',
        'msg_v1_assistant',
        JSON.stringify({
          type: 'tool',
          tool: 'bash',
          state: {
            status: 'completed',
            input: { command: 'pwd' },
            output: '/project',
          },
        })
      );
    v1Db2.close();

    const v1Options = makeOptions(v1Data);
    let v1Sessions = await opencodeAdapter.listSessions(v1Options);
    assertEqual(v1Sessions.length, 1, 'OpenCode V1 SQLite 会话数');
    assertEqual(v1Sessions[0].id, v1Id, 'OpenCode V1 会话 ID');
    assertEqual(v1Sessions[0].title, 'OpenCode V1 会话', 'OpenCode V1 标题');
    assertEqual(v1Sessions[0].promptCount, 1, 'OpenCode V1 提示词数量');
    const v1Transcript = await opencodeAdapter.readTranscript(
      v1Sessions[0],
      v1Options,
      100
    );
    assertEqual(
      kinds(v1Transcript),
      ['user', 'assistant', 'tool', 'tool-result'],
      'OpenCode V1 转录事件'
    );
    assert(
      v1Transcript.events[3].text.includes('/project'),
      'OpenCode V1 工具输出'
    );
    await opencodeAdapter.deleteSession(v1Sessions[0], v1Options);
    const v1Verify = new DatabaseSync(v1DbPath, { readOnly: true });
    const v1SessionCount = v1Verify
      .prepare('SELECT COUNT(*) AS n FROM session')
      .get() as { n: number };
    const v1MessageCount = v1Verify
      .prepare('SELECT COUNT(*) AS n FROM message')
      .get() as { n: number };
    const v1PartCount = v1Verify
      .prepare('SELECT COUNT(*) AS n FROM part')
      .get() as { n: number };
    v1Verify.close();
    assertEqual(Number(v1SessionCount.n), 0, 'OpenCode V1 删除 session');
    assertEqual(Number(v1MessageCount.n), 0, 'OpenCode V1 删除 message');
    assertEqual(Number(v1PartCount.n), 0, 'OpenCode V1 删除 part');
    v1Sessions = await opencodeAdapter.listSessions(v1Options);
    assertEqual(v1Sessions.length, 0, 'OpenCode V1 删除后无会话');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testCursor(): Promise<void> {
  console.log('• Cursor CLI 适配器');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clicursor'));
  const savedCursorDir = process.env.CURSOR_CONFIG_DIR;
  const savedXdg = process.env.XDG_CONFIG_HOME;
  delete process.env.CURSOR_CONFIG_DIR;
  delete process.env.XDG_CONFIG_HOME;
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'projects', 'cursor-demo');
    fs.mkdirSync(project, { recursive: true });
    const cursorRoot = path.join(home, '.cursor');
    const makeOptions = (
      dataDirOverride?: string,
      binaryPath = 'cursor-agent',
      extraArgs: string[] = []
    ): AgentOptions => ({
      homeDir: home,
      platform: process.platform,
      binaryPath,
      extraArgs,
      dataDirOverride,
      maxSessionsPerProject: 50,
    });
    const writeJson = (file: string, value: unknown): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value), 'utf8');
    };
    const blobId = (data: Buffer): string =>
      crypto.createHash('sha256').update(data).digest('hex');

    // 项目目录名解码
    assertEqual(
      decodeCursorProjectDir('Users-u-proj'),
      '/Users/u/proj',
      'Cursor 项目目录解码（Unix）'
    );
    assertEqual(
      decodeCursorProjectDir('Z--Sources-My-App'),
      'Z:\\Sources\\My\\App',
      'Cursor 项目目录解码（Windows）'
    );

    // 配置入口与数据目录解析
    writeJson(path.join(cursorRoot, 'cli-config.json'), { version: 1 });
    writeJson(path.join(project, '.cursor', 'cli.json'), {
      permissions: {},
    });
    const options = makeOptions();
    const status = await cursorAdapter.detect(options);
    assertEqual(
      status.dataDir,
      cursorRoot,
      'Cursor 默认数据目录 ~/.cursor'
    );
    assertEqual(
      status.dataExists,
      true,
      'Cursor 数据目录存在判定'
    );
    process.env.CURSOR_CONFIG_DIR = path.join(root, 'custom-cursor');
    assertEqual(
      cursorAdapter.dataDir(options),
      path.join(root, 'custom-cursor'),
      'CURSOR_CONFIG_DIR 优先'
    );
    delete process.env.CURSOR_CONFIG_DIR;
    process.env.XDG_CONFIG_HOME = path.join(root, 'xdg-config');
    assertEqual(
      cursorAdapter.dataDir(options),
      path.join(root, 'xdg-config', 'cursor'),
      'XDG_CONFIG_HOME/cursor 回退'
    );
    delete process.env.XDG_CONFIG_HOME;
    assertEqual(
      cursorAdapter.dataDir(makeOptions(path.join(root, 'override'))),
      path.join(root, 'override'),
      'cliAgents.cursor.dataDir 覆盖'
    );

    const userConfigs = await cursorAdapter.listConfigFiles(options);
    assertEqual(userConfigs.length, 2, 'Cursor 用户级配置数量');
    assertEqual(
      userConfigs[0].path,
      path.join(cursorRoot, 'cli-config.json'),
      'Cursor cli-config.json 路径'
    );
    assertEqual(userConfigs[0].exists, true, 'Cursor cli-config.json 存在');
    assertEqual(userConfigs[1].exists, false, 'Cursor mcp.json 未创建');
    const projectConfigs = await cursorAdapter.listConfigFiles(
      options,
      project
    );
    assertEqual(projectConfigs.length, 4, 'Cursor 含项目级配置数量');
    assertEqual(
      projectConfigs[2].path,
      path.join(project, '.cursor', 'cli.json'),
      'Cursor 项目级 cli.json 路径'
    );
    assertEqual(
      projectConfigs[2].exists,
      true,
      'Cursor 项目级 cli.json 存在'
    );
    assertEqual(
      projectConfigs[3].exists,
      false,
      'Cursor 项目级 mcp.json 未创建'
    );

    // JSONL 转录夹具（嵌套 + 平铺 + 子代理）
    const encodeSlug = (value: string): string =>
      value.replace(/^[\\/]+/, '').replace(/[^A-Za-z0-9]/g, '-');
    const slug = encodeSlug(project);
    const transcriptsRoot = path.join(
      cursorRoot,
      'projects',
      slug,
      'agent-transcripts'
    );
    const transcriptId = '33333333-3333-4333-8333-333333333333';
    const transcriptFile = path.join(
      transcriptsRoot,
      transcriptId,
      `${transcriptId}.jsonl`
    );
    writeJsonl(transcriptFile, [
      {
        role: 'user',
        message: {
          content: [
            {
              type: 'text',
              text: `<user_info>\nWorkspace Path: ${project}\n</user_info>`,
            },
          ],
        },
      },
      {
        role: 'user',
        message: {
          content: [
            {
              type: 'text',
              text: '<timestamp>Friday, Sep 11, 2026, 11:07 AM (UTC+8)</timestamp>\n<user_query>\n转录会话问题\n</user_query>',
            },
          ],
        },
      },
      {
        role: 'assistant',
        message: {
          content: [
            { type: 'text', text: '转录会话回答' },
            { type: 'tool_use', name: 'Shell', input: { command: 'ls -la' } },
          ],
        },
      },
      { type: 'turn_ended', status: 'success' },
      {
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_query>第二个问题</user_query>' }],
        },
      },
    ]);
    writeJsonl(path.join(path.dirname(transcriptFile), 'subagents', 'sub-1.jsonl'), [
      {
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_query>子代理提示</user_query>' }],
        },
      },
      { type: 'turn_ended', status: 'success' },
    ]);
    const flatId = '44444444-4444-4444-8444-444444444444';
    const flatFile = path.join(transcriptsRoot, `${flatId}.jsonl`);
    writeJsonl(flatFile, [
      {
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_query>平铺转录会话</user_query>' }],
        },
      },
      {
        role: 'assistant',
        message: { content: [{ type: 'text', text: '平铺回答' }] },
      },
    ]);

    const sessionOneId = '11111111-1111-4111-8111-111111111111';
    const sessionTwoId = '22222222-2222-4222-8222-222222222222';
    const workspaceHash = crypto
      .createHash('md5')
      .update(project)
      .digest('hex');
    let storeOnePath = '';

    let DatabaseSync: any;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch {
      DatabaseSync = undefined;
    }
    const sqliteAvailable = Boolean(DatabaseSync);
    if (!sqliteAvailable) {
      console.log(
        '  （当前 Node 不支持 node:sqlite，跳过 Cursor 聊天存储测试）'
      );
    } else {
      const pbVarint = (value: number): Buffer => {
        const bytes: number[] = [];
        let rest = value;
        while (rest >= 0x80) {
          bytes.push((rest % 0x80) | 0x80);
          rest = Math.floor(rest / 0x80);
        }
        bytes.push(rest);
        return Buffer.from(bytes);
      };
      const pbBytesField = (field: number, payload: Buffer): Buffer =>
        Buffer.concat([
          pbVarint(field * 8 + 2),
          pbVarint(payload.length),
          payload,
        ]);
      const pbVarintField = (field: number, value: number): Buffer =>
        Buffer.concat([pbVarint(field * 8), pbVarint(value)]);
      const createStore = (
        sessionId: string
      ): { dir: string; db: any; path: string } => {
        const dir = path.join(cursorRoot, 'chats', workspaceHash, sessionId);
        fs.mkdirSync(dir, { recursive: true });
        const storePath = path.join(dir, 'store.db');
        const db = new DatabaseSync(storePath);
        db.exec(
          'CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);'
        );
        return { dir, db, path: storePath };
      };
      const insertBlob = (db: any, data: Buffer): string => {
        const id = blobId(data);
        db.prepare(
          'INSERT OR REPLACE INTO blobs (id, data) VALUES (?, ?)'
        ).run(id, data);
        return id;
      };

      // 会话一：根 Blob 指定消息顺序，meta.json 提供标题与 cwd，meta 表为 hex JSON
      const storeOne = createStore(sessionOneId);
      storeOnePath = storeOne.path;
      const baseTime = 1767323045000;
      const messageObjects = [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `<user_info>\nWorkspace Path: ${project}\n</user_info>`,
            },
          ],
          createdAt: baseTime,
        },
        {
          role: 'user',
          content:
            '<timestamp>Friday, Sep 11, 2026, 11:07 AM (UTC+8)</timestamp>\n<user_query>\n修复 Cursor 会话\n</user_query>',
          createdAt: baseTime + 1000,
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '我先读取文件' },
            { type: 'reasoning', text: '分析代码结构' },
            {
              type: 'tool-call',
              toolCallId: 'call-1',
              toolName: 'Read',
              args: { path: 'src/app.ts' },
            },
          ],
          createdAt: baseTime + 2000,
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call-1',
              result: 'export const x = 1;',
            },
          ],
          createdAt: baseTime + 3000,
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: '已完成修复。' }],
          createdAt: baseTime + 4000,
        },
      ];
      const messageDigests: Buffer[] = [];
      for (const obj of messageObjects) {
        const data = Buffer.from(JSON.stringify(obj), 'utf8');
        insertBlob(storeOne.db, data);
        messageDigests.push(
          crypto.createHash('sha256').update(data).digest()
        );
      }
      const rootBytes = Buffer.concat([
        ...messageDigests.map((digest) => pbBytesField(1, digest)),
        pbBytesField(21, pbBytesField(1, Buffer.from(project, 'utf8'))),
        pbVarintField(26, baseTime + 5000),
      ]);
      const rootId = insertBlob(storeOne.db, rootBytes);
      // 未被根 Blob 引用的非 JSON Blob 不应影响解析
      insertBlob(storeOne.db, Buffer.from([0x0a, 0x02, 0xff, 0xfe]));
      const metaValue = JSON.stringify({
        agentId: sessionOneId,
        latestRootBlobId: rootId,
        name: 'Cursor 元数据名称',
        createdAt: baseTime,
        workspacePath: project,
        lastUsedModel: 'composer-2.5',
      });
      storeOne.db
        .prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
        .run('0', Buffer.from(metaValue, 'utf8').toString('hex'));
      storeOne.db.close();
      writeJson(path.join(storeOne.dir, 'meta.json'), {
        schemaVersion: 1,
        title: 'Cursor 聊天标题',
        createdAtMs: baseTime,
        updatedAtMs: baseTime + 5000,
        hasConversation: true,
        cwd: project,
      });

      // 会话二：无 meta.json、无根 Blob，meta 为明文 JSON，按 blobs 写入顺序回退
      const storeTwo = createStore(sessionTwoId);
      insertBlob(
        storeTwo.db,
        Buffer.from(
          JSON.stringify({
            role: 'user',
            content: [
              {
                type: 'text',
                text: `<user_info>\nWorkspace Path: ${project}\n</user_info>`,
              },
              { type: 'text', text: '<user_query>第二条 Cursor 会话</user_query>' },
            ],
          }),
          'utf8'
        )
      );
      insertBlob(storeTwo.db, Buffer.from([0x0a, 0x03, 0x01, 0x02, 0x03]));
      insertBlob(
        storeTwo.db,
        Buffer.from(
          JSON.stringify({
            role: 'assistant',
            content: [{ type: 'text', text: '第二条回答' }],
          }),
          'utf8'
        )
      );
      storeTwo.db
        .prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
        .run(
          '0',
          JSON.stringify({ agentId: sessionTwoId, createdAt: baseTime })
        );
      storeTwo.db.close();

      // 子代理会话与无对话会话应被隐藏
      const subagent = createStore('55555555-5555-4555-8555-555555555555');
      insertBlob(
        subagent.db,
        Buffer.from(
          JSON.stringify({
            role: 'user',
            content: '<user_query>子代理问题</user_query>',
          }),
          'utf8'
        )
      );
      subagent.db.close();
      writeJson(path.join(subagent.dir, 'meta.json'), {
        schemaVersion: 1,
        hasConversation: true,
        isSubagent: true,
      });
      const emptyStore = createStore('66666666-6666-4666-8666-666666666666');
      emptyStore.db.close();
      writeJson(path.join(emptyStore.dir, 'meta.json'), {
        schemaVersion: 1,
        hasConversation: false,
      });

      // 同 ID 的转录副本：应被聊天存储去重，删除会话时一并清理
      writeJsonl(
        path.join(transcriptsRoot, sessionOneId, `${sessionOneId}.jsonl`),
        [
          {
            role: 'user',
            message: {
              content: [
                {
                  type: 'text',
                  text: '<user_query>转录副本不应覆盖存储</user_query>',
                },
              ],
            },
          },
        ]
      );
    }

    const sessions = await cursorAdapter.listSessions(options);
    assertEqual(
      sessions.length,
      sqliteAvailable ? 4 : 2,
      'Cursor 会话数量（含去重与过滤）'
    );
    const byId = new Map(sessions.map((session) => [session.id, session]));

    if (sqliteAvailable) {
      const one = byId.get(sessionOneId);
      assert(one, 'Cursor 聊天存储会话一存在');
      assertEqual(one!.title, 'Cursor 聊天标题', 'Cursor meta.json 标题');
      assertEqual(
        one!.titleSource,
        'history',
        'Cursor meta.json 标题来源'
      );
      assertEqual(one!.projectPath, project, 'Cursor meta.json cwd 项目路径');
      assertEqual(
        one!.promptCount,
        1,
        'Cursor 提示词计数（过滤注入上下文）'
      );
      assertEqual(one!.filePath, storeOnePath, 'Cursor 会话文件指向 store.db');
      assert(one!.lastActive >= 1767323050000, 'Cursor 最近活动时间');
      assert(one!.size > 0, 'Cursor 存储大小');
      assert(
        !byId.has('55555555-5555-4555-8555-555555555555'),
        'Cursor 过滤子代理会话'
      );
      assert(
        !byId.has('66666666-6666-4666-8666-666666666666'),
        'Cursor 过滤无对话会话'
      );

      const two = byId.get(sessionTwoId);
      assert(two, 'Cursor 聊天存储会话二存在');
      assertEqual(two!.title, '第二条 Cursor 会话', 'Cursor 首条提示回退标题');
      assertEqual(two!.titleSource, 'prompt', 'Cursor 首条提示标题来源');
      assertEqual(two!.projectPath, project, 'Cursor <user_info> 工作区路径');
      assertEqual(two!.promptCount, 1, 'Cursor 会话二提示词计数');

      const transcriptOne = await cursorAdapter.readTranscript(
        one!,
        options,
        200
      );
      assertEqual(
        kinds(transcriptOne),
        ['user', 'assistant', 'thinking', 'tool', 'tool-result', 'assistant'],
        'Cursor 存储转录事件类型'
      );
      assertEqual(
        transcriptOne.events[0].text,
        '修复 Cursor 会话',
        'Cursor 用户提示剥离包装与时间标签'
      );
      assertEqual(
        transcriptOne.events[1].text,
        '我先读取文件',
        'Cursor 助手文本'
      );
      assertEqual(
        transcriptOne.events[2].text,
        '分析代码结构',
        'Cursor 思考内容'
      );
      assertEqual(
        transcriptOne.events[3].toolName,
        'Read',
        'Cursor 工具调用名称'
      );
      assert(
        transcriptOne.events[3].text.includes('"path": "src/app.ts"'),
        'Cursor 工具调用参数'
      );
      assertEqual(
        transcriptOne.events[4].toolName,
        'Read',
        'Cursor 工具结果按 toolCallId 关联名称'
      );
      assertEqual(
        transcriptOne.events[4].text,
        'export const x = 1;',
        'Cursor 工具结果内容'
      );
      assertEqual(
        transcriptOne.events[5].text,
        '已完成修复。',
        'Cursor 最终回答'
      );
      assertEqual(transcriptOne.total, 6, 'Cursor 存储转录总数');
      assertEqual(transcriptOne.truncated, false, 'Cursor 存储转录未截断');

      const transcriptTwo = await cursorAdapter.readTranscript(
        two!,
        options,
        200
      );
      assertEqual(
        kinds(transcriptTwo),
        ['user', 'assistant'],
        'Cursor 回退顺序转录事件'
      );
      assertEqual(
        transcriptTwo.events[0].text,
        '第二条 Cursor 会话',
        'Cursor 回退顺序用户消息'
      );
      assertEqual(
        transcriptTwo.events[1].text,
        '第二条回答',
        'Cursor 回退顺序助手消息'
      );
    }

    const transcriptSession = byId.get(transcriptId);
    assert(transcriptSession, 'Cursor JSONL 转录会话存在');
    assertEqual(
      transcriptSession!.title,
      '转录会话问题',
      'Cursor 转录首条提示标题'
    );
    assertEqual(
      transcriptSession!.titleSource,
      'prompt',
      'Cursor 转录标题来源'
    );
    assertEqual(transcriptSession!.promptCount, 2, 'Cursor 转录提示词计数');
    assertEqual(
      transcriptSession!.projectPath,
      project,
      'Cursor 转录 Workspace Path'
    );
    assertEqual(
      transcriptSession!.filePath,
      transcriptFile,
      'Cursor 转录文件路径'
    );
    const transcriptResult = await cursorAdapter.readTranscript(
      transcriptSession!,
      options,
      200
    );
    assertEqual(
      kinds(transcriptResult),
      ['user', 'assistant', 'tool', 'user'],
      'Cursor JSONL 转录事件类型'
    );
    assertEqual(
      transcriptResult.events[0].text,
      '转录会话问题',
      'Cursor JSONL 用户提示'
    );
    assertEqual(
      transcriptResult.events[1].text,
      '转录会话回答',
      'Cursor JSONL 助手文本'
    );
    assertEqual(
      transcriptResult.events[2].toolName,
      'Shell',
      'Cursor JSONL 工具调用名称'
    );
    assert(
      transcriptResult.events[2].text.includes('ls -la'),
      'Cursor JSONL 工具调用参数'
    );
    assertEqual(
      transcriptResult.events[3].text,
      '第二个问题',
      'Cursor JSONL 第二条用户提示'
    );

    const flatSession = byId.get(flatId);
    assert(flatSession, 'Cursor 平铺 JSONL 会话存在');
    assertEqual(flatSession!.title, '平铺转录会话', 'Cursor 平铺转录标题');
    const flatTranscript = await cursorAdapter.readTranscript(
      flatSession!,
      options,
      200
    );
    assertEqual(
      flatTranscript.events[0].text,
      '平铺转录会话',
      'Cursor 平铺转录用户消息'
    );
    assertEqual(
      flatTranscript.events[1].text,
      '平铺回答',
      'Cursor 平铺转录助手消息'
    );

    // 恢复 / 新建会话命令
    const resume = cursorAdapter.resumeCommand(
      transcriptSession!,
      makeOptions(undefined, 'cursor-agent', ['--force'])
    );
    assertEqual(
      resume,
      { command: 'cursor-agent', args: ['--resume', transcriptId, '--force'] },
      'Cursor 恢复命令'
    );
    const resumeAgent = cursorAdapter.resumeCommand(
      transcriptSession!,
      makeOptions(undefined, 'agent')
    );
    assertEqual(resumeAgent.command, 'agent', 'Cursor 自定义恢复命令');
    assertEqual(
      cursorAdapter.newSessionCommand(makeOptions(), '  新会话  '),
      { command: 'cursor-agent', args: ['新会话'] },
      'Cursor 新会话命令'
    );
    assertEqual(
      cursorAdapter.newSessionCommand(makeOptions()),
      { command: 'cursor-agent', args: [] },
      'Cursor 新会话无提示词'
    );

    // 删除会话
    await cursorAdapter.deleteSession(transcriptSession!, options);
    assert(
      !fs.existsSync(path.dirname(transcriptFile)),
      'Cursor 删除嵌套转录会话目录（含 subagents）'
    );
    await cursorAdapter.deleteSession(flatSession!, options);
    assert(
      !fs.existsSync(flatFile),
      'Cursor 删除平铺转录文件'
    );
    if (sqliteAvailable) {
      const one = byId.get(sessionOneId)!;
      await cursorAdapter.deleteSession(one, options);
      assert(
        !fs.existsSync(path.dirname(storeOnePath)),
        'Cursor 删除聊天存储会话目录'
      );
      assert(
        !fs.existsSync(path.join(transcriptsRoot, sessionOneId)),
        'Cursor 删除会话时清理同 ID 转录副本'
      );
      const remaining = await cursorAdapter.listSessions(options);
      assertEqual(remaining.length, 1, 'Cursor 删除后剩余会话数');
      assertEqual(remaining[0].id, sessionTwoId, 'Cursor 删除后剩余会话二');
    }
  } finally {
    if (savedCursorDir === undefined) delete process.env.CURSOR_CONFIG_DIR;
    else process.env.CURSOR_CONFIG_DIR = savedCursorDir;
    if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedXdg;
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function testGrok(): Promise<void> {
  console.log('• Grok CLI 适配器');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cligrok'));
  const savedGrokHome = process.env.GROK_HOME;
  delete process.env.GROK_HOME;
  try {
    const home = path.join(root, 'home');
    const project = path.join(root, 'projects', 'grok-demo');
    fs.mkdirSync(project, { recursive: true });
    const grokRoot = path.join(home, '.grok');
    const makeOptions = (
      dataDirOverride?: string,
      binaryPath = 'grok',
      extraArgs: string[] = []
    ): AgentOptions => ({
      homeDir: home,
      platform: process.platform,
      binaryPath,
      extraArgs,
      dataDirOverride,
      maxSessionsPerProject: 50,
    });
    const writeJson = (file: string, value: unknown): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value), 'utf8');
    };
    const writeText = (file: string, value: string): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, value, 'utf8');
    };
    const blobId = (data: Buffer): string =>
      crypto.createHash('sha256').update(data).digest('hex');

    // 数据目录与配置入口
    fs.mkdirSync(grokRoot, { recursive: true });
    writeText(
      path.join(grokRoot, 'config.toml'),
      '[models]\ndefault = "grok-build"\n'
    );
    writeText(
      path.join(project, '.grok', 'config.toml'),
      '[permission]\n'
    );
    const options = makeOptions();
    const status = await grokAdapter.detect(options);
    assertEqual(status.dataDir, grokRoot, 'Grok 默认数据目录 ~/.grok');
    assertEqual(status.dataExists, true, 'Grok 数据目录存在判定');
    process.env.GROK_HOME = path.join(root, 'custom-grok');
    assertEqual(
      grokAdapter.dataDir(options),
      path.join(root, 'custom-grok'),
      'GROK_HOME 优先'
    );
    delete process.env.GROK_HOME;
    assertEqual(
      grokAdapter.dataDir(makeOptions(path.join(root, 'override'))),
      path.join(root, 'override'),
      'cliAgents.grok.dataDir 覆盖'
    );
    const userConfigs = await grokAdapter.listConfigFiles(options);
    assertEqual(userConfigs.length, 2, 'Grok 用户级配置数量');
    assertEqual(
      userConfigs[0].path,
      path.join(grokRoot, 'config.toml'),
      'Grok config.toml 路径'
    );
    assertEqual(userConfigs[0].exists, true, 'Grok config.toml 存在');
    assertEqual(userConfigs[1].exists, false, 'Grok sandbox.toml 未创建');
    const projectConfigs = await grokAdapter.listConfigFiles(options, project);
    assertEqual(projectConfigs.length, 4, 'Grok 含项目级配置数量');
    assertEqual(
      projectConfigs[2].path,
      path.join(project, '.grok', 'config.toml'),
      'Grok 项目级 config.toml 路径'
    );
    assertEqual(
      projectConfigs[2].exists,
      true,
      'Grok 项目级 config.toml 存在'
    );
    assertEqual(
      projectConfigs[3].exists,
      false,
      'Grok 项目级 sandbox.toml 未创建'
    );

    const baseTime = Date.UTC(2026, 5, 29, 13, 42, 28);

    // ---- 1.x 经典会话：sessions/<percent-encoded-cwd>/<uuid>/ ----
    const sessionsRoot = path.join(grokRoot, 'sessions');
    const encodedProject = encodeURIComponent(project).replace(/\//g, '%2F');
    const classicGroup = path.join(sessionsRoot, encodedProject);
    const classicId = 'a0000000-0000-4000-8000-000000000001';
    const classicDir = path.join(classicGroup, classicId);
    writeJson(path.join(classicDir, 'summary.json'), {
      info: { id: classicId, cwd: project },
      generated_title: 'Grok 经典会话标题',
      session_summary: '经典会话摘要',
      created_at: '2026-06-29T13:42:28.471164872Z',
      updated_at: '2026-06-29T13:42:38.962052050Z',
      num_messages: 7,
      num_chat_messages: 5,
      current_model_id: 'grok-4.7',
      chat_format_version: 1,
      session_kind: 'headless',
    });
    writeJsonl(path.join(classicDir, 'chat_history.jsonl'), [
      { type: 'system', content: 'you are grok' },
      {
        type: 'user',
        synthetic_reason: 'system_reminder',
        content: 'bootstrap reminder',
      },
      {
        type: 'user',
        content: [
          { type: 'text', text: '<user_query>请修复 Grok 经典会话</user_query>' },
        ],
        prompt_index: 0,
      },
      {
        type: 'reasoning',
        summary: [{ type: 'summary_text', text: '先分析问题' }],
        encrypted_content: 'opaque',
        status: 'completed',
      },
      {
        type: 'assistant',
        content: '我来查看文件',
        tool_calls: [
          {
            id: 'call-1',
            name: 'Read',
            arguments: JSON.stringify({ path: 'src/app.ts' }),
          },
        ],
        model_id: 'grok-4.7',
      },
      { type: 'tool_result', tool_call_id: 'call-1', content: 'export const a = 1;' },
      { type: 'assistant', content: '已完成。', model_id: 'grok-4.7' },
    ]);

    const classicSubagentId = 'a0000000-0000-4000-8000-000000000002';
    const classicSubagentDir = path.join(classicGroup, classicSubagentId);
    writeJson(path.join(classicSubagentDir, 'summary.json'), {
      info: { id: classicSubagentId, cwd: project },
      generated_title: '子代理经典会话',
      session_kind: 'subagent',
      created_at: '2026-06-29T13:42:28.000Z',
      updated_at: '2026-06-29T13:42:38.000Z',
    });
    writeJsonl(path.join(classicSubagentDir, 'chat_history.jsonl'), [
      {
        type: 'user',
        content: [{ type: 'text', text: '<user_query>子代理问题</user_query>' }],
      },
    ]);

    const classicUpdatesId = 'a0000000-0000-4000-8000-000000000003';
    const classicUpdatesDir = path.join(classicGroup, classicUpdatesId);
    writeJson(path.join(classicUpdatesDir, 'summary.json'), {
      info: { id: classicUpdatesId, cwd: project },
      created_at: '2026-06-29T14:00:00.000Z',
      updated_at: '2026-06-29T14:01:00.000Z',
      session_kind: 'headless',
    });
    writeJsonl(path.join(classicUpdatesDir, 'updates.jsonl'), [
      {
        timestamp: 1,
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: '<user_query>回退更新日志问题</user_query>' },
          },
        },
      },
      {
        timestamp: 2,
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: '先思考' },
          },
        },
      },
      {
        timestamp: 3,
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '回退回答' },
          },
        },
      },
      {
        timestamp: 4,
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 't1',
            title: 'Shell',
            rawInput: { command: 'ls' },
          },
        },
      },
      {
        timestamp: 5,
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't1',
            status: 'completed',
            content: { type: 'text', text: 'file1' },
          },
        },
      },
      {
        timestamp: 6,
        method: 'session/update',
        params: { update: { sessionUpdate: 'turn_completed' } },
      },
    ]);

    // ---- 2.0 agent-host 会话存储（session.sqlite + meta.json） ----
    const hostRoot = path.join(grokRoot, 'agent-host');
    const hostSessionsDir = path.join(hostRoot, 'sessions');
    const hostId = 'b0000000-0000-4000-8000-000000000001';
    const hostArchivedId = 'b0000000-0000-4000-8000-000000000002';
    const hostSubagentId = 'b0000000-0000-4000-8000-000000000003';
    const parentTranscriptId = 'c0000000-0000-4000-8000-000000000002';
    let hostDuplicateTranscript = '';

    let DatabaseSync: any;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch {
      DatabaseSync = undefined;
    }
    const sqliteAvailable = Boolean(DatabaseSync);
    if (!sqliteAvailable) {
      console.log(
        '  （当前 Node 不支持 node:sqlite，跳过 Grok agent-host SQLite 测试）'
      );
    } else {
      const pbVarint = (value: number): Buffer => {
        const bytes: number[] = [];
        let rest = value;
        while (rest >= 0x80) {
          bytes.push((rest % 0x80) | 0x80);
          rest = Math.floor(rest / 0x80);
        }
        bytes.push(rest);
        return Buffer.from(bytes);
      };
      const pbBytesField = (field: number, payload: Buffer): Buffer =>
        Buffer.concat([
          pbVarint(field * 8 + 2),
          pbVarint(payload.length),
          payload,
        ]);
      const pbVarintField = (field: number, value: number): Buffer =>
        Buffer.concat([pbVarint(field * 8), pbVarint(value)]);

      const hostDir = path.join(hostSessionsDir, hostId);
      fs.mkdirSync(hostDir, { recursive: true });
      const dbPath = path.join(hostDir, 'session.sqlite');
      const db = new DatabaseSync(dbPath);
      db.exec(
        'CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB); CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);'
      );
      const insertKv = (data: Buffer): string => {
        const id = blobId(data);
        db.prepare(
          'INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?, ?)'
        ).run(`agentKv:blob:${id}`, data);
        return id;
      };
      const hostMessages = [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `<user_info>\nWorkspace Path: ${project}\n</user_info>`,
            },
          ],
          createdAt: baseTime + 100,
        },
        {
          role: 'user',
          content:
            '<timestamp>Friday, Sep 11, 2026, 11:07 AM (UTC+8)</timestamp>\n<user_query>修复 Grok 主机会话</user_query>',
          createdAt: baseTime + 1000,
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '主机回答' },
            { type: 'reasoning', text: '主机思考' },
            {
              type: 'tool-call',
              toolCallId: 'hcall-1',
              toolName: 'Read',
              args: { path: 'src/main.ts' },
            },
          ],
          createdAt: baseTime + 2000,
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'hcall-1',
              toolName: 'Read',
              result: 'export const b = 2;',
            },
          ],
          createdAt: baseTime + 3000,
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: '主机完成。' }],
          createdAt: baseTime + 4000,
        },
      ];
      const digests: Buffer[] = [];
      for (const msg of hostMessages) {
        const data = Buffer.from(JSON.stringify(msg), 'utf8');
        insertKv(data);
        digests.push(crypto.createHash('sha256').update(data).digest());
      }
      const rootBytes = Buffer.concat([
        ...digests.map((digest) => pbBytesField(1, digest)),
        pbBytesField(21, pbBytesField(1, Buffer.from(project, 'utf8'))),
        pbVarintField(26, baseTime + 5000),
      ]);
      const rootId = insertKv(rootBytes);
      db.prepare(
        'INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)'
      ).run(
        'agentHost:sessionManifest',
        Buffer.from(JSON.stringify({ latestRootBlobIdHex: rootId }), 'utf8')
      );
      db.prepare(
        'INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)'
      ).run(
        'agentHost:turnModel',
        Buffer.from(JSON.stringify({ modelId: 'grok-4.7' }), 'utf8')
      );
      db.close();
      writeJson(path.join(hostDir, 'meta.json'), {
        schemaVersion: 1,
        sessionId: hostId,
        origin: 'host-native',
        createdAtMs: baseTime + 500,
        updatedAtMs: baseTime + 6000,
        title: 'Grok 主机会话标题',
        isArchived: false,
        workspacePaths: [project],
        latestRootBlobIdHex: rootId,
      });
      hostDuplicateTranscript = path.join(
        hostRoot,
        'projects',
        'bucket-a',
        'agent-transcripts',
        hostId,
        `${hostId}.jsonl`
      );
      writeJsonl(hostDuplicateTranscript, [
        {
          role: 'user',
          message: {
            content: [
              { type: 'text', text: '<user_query>转录副本不应覆盖存储</user_query>' },
            ],
          },
        },
      ]);

      const archivedDir = path.join(hostSessionsDir, hostArchivedId);
      writeJson(path.join(archivedDir, 'meta.json'), {
        sessionId: hostArchivedId,
        isArchived: true,
        title: '归档会话',
        latestRootBlobIdHex: rootId,
        workspacePaths: [project],
      });

      const subagentDir = path.join(hostSessionsDir, hostSubagentId);
      writeJson(path.join(subagentDir, 'meta.json'), {
        sessionId: hostSubagentId,
        title: '子代理主机会话',
        latestRootBlobIdHex: rootId,
        workspacePaths: [project],
      });
      writeJsonl(
        path.join(
          hostRoot,
          'projects',
          'bucket-a',
          'agent-transcripts',
          parentTranscriptId,
          'subagents',
          `${hostSubagentId}.jsonl`
        ),
        [
          {
            role: 'user',
            message: {
              content: [{ type: 'text', text: '<user_query>子代理提示</user_query>' }],
            },
          },
        ]
      );
    }

    // 父会话转录（与 subagents/ 同目录）
    const parentTranscriptFile = path.join(
      hostRoot,
      'projects',
      'bucket-a',
      'agent-transcripts',
      parentTranscriptId,
      `${parentTranscriptId}.jsonl`
    );
    writeJsonl(parentTranscriptFile, [
      {
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_query>父会话转录</user_query>' }],
        },
      },
      {
        role: 'assistant',
        message: { content: [{ type: 'text', text: '父会话回答' }] },
      },
    ]);

    // agent-host 转录回退（无 session.sqlite）
    const transcriptId = 'c0000000-0000-4000-8000-000000000001';
    const transcriptFile = path.join(
      hostRoot,
      'projects',
      'bucket-b',
      'agent-transcripts',
      transcriptId,
      `${transcriptId}.jsonl`
    );
    writeJsonl(transcriptFile, [
      {
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_info>\nrules bootstrap\n</user_info>' }],
        },
      },
      {
        role: 'user',
        message: {
          content: [
            {
              type: 'text',
              text: '<timestamp>Friday, Sep 11, 2026, 11:07 AM (UTC+8)</timestamp>\n<user_query>Grok 转录会话</user_query>',
            },
          ],
        },
      },
      {
        role: 'assistant',
        message: {
          content: [
            { type: 'text', text: '转录回答' },
            { type: 'tool_use', name: 'Shell', input: { command: 'pwd' } },
          ],
        },
      },
      { type: 'turn_ended', status: 'success' },
      {
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_query>第二个问题</user_query>' }],
        },
      },
    ]);

    // agent-host-daemon 平铺转录
    const daemonFlatId = 'd0000000-0000-4000-8000-000000000001';
    const daemonFlatFile = path.join(
      grokRoot,
      'agent-host-daemon',
      'projects',
      'bucket-c',
      'agent-transcripts',
      `${daemonFlatId}.jsonl`
    );
    writeJsonl(daemonFlatFile, [
      {
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_query>守护进程转录</user_query>' }],
        },
      },
      {
        role: 'assistant',
        message: { content: [{ type: 'text', text: '守护进程回答' }] },
      },
    ]);

    const sessions = await grokAdapter.listSessions(options);
    assertEqual(sessions.length, 6, 'Grok 会话数量（含去重与过滤）');
    const byId = new Map(sessions.map((session) => [session.id, session]));

    const classic = byId.get(classicId);
    assert(classic, 'Grok 经典会话存在');
    assertEqual(classic!.title, 'Grok 经典会话标题', 'Grok 经典标题');
    assertEqual(classic!.titleSource, 'ai', 'Grok 经典标题来源');
    assertEqual(classic!.projectPath, project, 'Grok 经典 summary cwd');
    assertEqual(
      classic!.promptCount,
      1,
      'Grok 经典提示词计数（跳过合成消息）'
    );
    assertEqual(
      classic!.filePath,
      path.join(classicDir, 'chat_history.jsonl'),
      'Grok 经典会话文件路径'
    );
    const classicResult = await grokAdapter.readTranscript(
      classic!,
      options,
      200
    );
    assertEqual(
      kinds(classicResult),
      ['user', 'thinking', 'assistant', 'tool', 'tool-result', 'assistant'],
      'Grok 经典转录事件类型'
    );
    assertEqual(
      classicResult.events[0].text,
      '请修复 Grok 经典会话',
      'Grok 经典用户提示'
    );
    assertEqual(
      classicResult.events[1].text,
      '先分析问题',
      'Grok 经典思考内容'
    );
    assertEqual(
      classicResult.events[2].text,
      '我来查看文件',
      'Grok 经典助手文本'
    );
    assertEqual(
      classicResult.events[3].toolName,
      'Read',
      'Grok 经典工具调用名称'
    );
    assert(
      classicResult.events[3].text.includes('"path": "src/app.ts"'),
      'Grok 经典工具参数 JSON 字符串解析'
    );
    assertEqual(
      classicResult.events[4].toolName,
      'Read',
      'Grok 经典工具结果按 id 关联名称'
    );
    assertEqual(
      classicResult.events[4].text,
      'export const a = 1;',
      'Grok 经典工具结果内容'
    );
    assertEqual(classicResult.events[5].text, '已完成。', 'Grok 经典最终回答');

    assert(!byId.has(classicSubagentId), 'Grok 过滤经典子代理会话');

    const updatesSession = byId.get(classicUpdatesId);
    assert(updatesSession, 'Grok updates.jsonl 回退会话存在');
    const updatesResult = await grokAdapter.readTranscript(
      updatesSession!,
      options,
      200
    );
    assertEqual(
      kinds(updatesResult),
      ['user', 'thinking', 'assistant', 'tool', 'tool-result'],
      'Grok updates 回退转录事件类型'
    );
    assertEqual(
      updatesResult.events[0].text,
      '回退更新日志问题',
      'Grok updates 用户提示'
    );
    assertEqual(updatesResult.events[2].text, '回退回答', 'Grok updates 助手文本');
    assertEqual(
      updatesResult.events[3].toolName,
      'Shell',
      'Grok updates 工具调用名称'
    );
    assertEqual(updatesResult.events[4].text, 'file1', 'Grok updates 工具结果');

    const host = byId.get(hostId);
    assert(host, 'Grok 主机会话存在');
    assertEqual(host!.title, 'Grok 主机会话标题', 'Grok 主机 meta.title 标题');
    assertEqual(host!.titleSource, 'history', 'Grok 主机标题来源');
    assertEqual(host!.projectPath, project, 'Grok 主机 workspacePaths 项目路径');
    assertEqual(
      host!.filePath,
      path.join(hostSessionsDir, hostId, 'session.sqlite'),
      'Grok 主机会话文件路径'
    );
    assert(!byId.has(hostArchivedId), 'Grok 过滤归档主机会话');
    assert(!byId.has(hostSubagentId), 'Grok 过滤子代理主机会话');
    if (sqliteAvailable) {
      assertEqual(
        host!.promptCount,
        1,
        'Grok 主机提示词计数（过滤注入上下文）'
      );
      const hostResult = await grokAdapter.readTranscript(
        host!,
        options,
        200
      );
      assertEqual(
        kinds(hostResult),
        ['user', 'assistant', 'thinking', 'tool', 'tool-result', 'assistant'],
        'Grok 主机存储转录事件类型'
      );
      assertEqual(hostResult.events[0].text, '修复 Grok 主机会话', 'Grok 主机用户提示');
      assertEqual(hostResult.events[1].text, '主机回答', 'Grok 主机助手文本');
      assertEqual(hostResult.events[2].text, '主机思考', 'Grok 主机思考内容');
      assertEqual(hostResult.events[3].toolName, 'Read', 'Grok 主机工具调用名称');
      assert(
        hostResult.events[3].text.includes('"path": "src/main.ts"'),
        'Grok 主机工具调用参数'
      );
      assertEqual(
        hostResult.events[4].text,
        'export const b = 2;',
        'Grok 主机工具结果内容'
      );
      assertEqual(hostResult.events[5].text, '主机完成。', 'Grok 主机最终回答');
      assertEqual(hostResult.total, 6, 'Grok 主机转录总数');
    }

    const parentSession = byId.get(parentTranscriptId);
    assert(parentSession, 'Grok 父会话转录存在');
    assertEqual(parentSession!.title, '父会话转录', 'Grok 父会话转录标题');
    const parentResult = await grokAdapter.readTranscript(
      parentSession!,
      options,
      200
    );
    assertEqual(kinds(parentResult), ['user', 'assistant'], 'Grok 父会话转录事件');
    assertEqual(parentResult.events[0].text, '父会话转录', 'Grok 父会话用户消息');

    const transcriptSession = byId.get(transcriptId);
    assert(transcriptSession, 'Grok 转录回退会话存在');
    assertEqual(transcriptSession!.title, 'Grok 转录会话', 'Grok 转录回退标题');
    assertEqual(transcriptSession!.titleSource, 'prompt', 'Grok 转录回退标题来源');
    assertEqual(transcriptSession!.promptCount, 2, 'Grok 转录提示词计数');
    assertEqual(transcriptSession!.filePath, transcriptFile, 'Grok 转录文件路径');
    const transcriptResult = await grokAdapter.readTranscript(
      transcriptSession!,
      options,
      200
    );
    assertEqual(
      kinds(transcriptResult),
      ['user', 'assistant', 'tool', 'user'],
      'Grok 转录事件类型'
    );
    assertEqual(transcriptResult.events[0].text, 'Grok 转录会话', 'Grok 转录首条用户提示');
    assertEqual(transcriptResult.events[1].text, '转录回答', 'Grok 转录助手文本');
    assertEqual(
      transcriptResult.events[2].toolName,
      'Shell',
      'Grok 转录工具调用名称'
    );
    assertEqual(transcriptResult.events[3].text, '第二个问题', 'Grok 转录第二条用户提示');

    const daemonSession = byId.get(daemonFlatId);
    assert(daemonSession, 'Grok agent-host-daemon 平铺转录会话存在');
    assertEqual(daemonSession!.title, '守护进程转录', 'Grok 守护进程转录标题');
    const daemonResult = await grokAdapter.readTranscript(
      daemonSession!,
      options,
      200
    );
    assertEqual(daemonResult.events[1].text, '守护进程回答', 'Grok 守护进程转录回答');

    // 恢复 / 新建会话命令
    const resume = grokAdapter.resumeCommand(
      host!,
      makeOptions(undefined, 'grok', ['--always-approve'])
    );
    assertEqual(
      resume,
      { command: 'grok', args: ['--resume', hostId, '--always-approve'] },
      'Grok 恢复命令'
    );
    assertEqual(
      grokAdapter.resumeCommand(host!, makeOptions(undefined, 'grok-build')).command,
      'grok-build',
      'Grok 自定义恢复命令'
    );
    assertEqual(
      grokAdapter.newSessionCommand(makeOptions(), '  新会话  '),
      { command: 'grok', args: ['新会话'] },
      'Grok 新会话命令'
    );
    assertEqual(
      grokAdapter.newSessionCommand(makeOptions()),
      { command: 'grok', args: [] },
      'Grok 新会话无提示词'
    );

    // 删除会话
    await grokAdapter.deleteSession(transcriptSession!, options);
    assert(!fs.existsSync(path.dirname(transcriptFile)), 'Grok 删除 agent-host 转录会话目录');
    await grokAdapter.deleteSession(classic!, options);
    assert(!fs.existsSync(classicDir), 'Grok 删除经典会话目录');
    await grokAdapter.deleteSession(host!, options);
    assert(!fs.existsSync(path.join(hostSessionsDir, hostId)), 'Grok 删除主机会话目录');
    if (sqliteAvailable) {
      assert(
        !fs.existsSync(path.dirname(hostDuplicateTranscript)),
        'Grok 删除会话时清理同 ID 转录副本'
      );
    }
    const remaining = await grokAdapter.listSessions(options);
    assertEqual(remaining.length, 3, 'Grok 删除后剩余会话数');
    assert(
      !remaining.some(
        (session) =>
          session.id === transcriptId ||
          session.id === classicId ||
          session.id === hostId
      ),
      'Grok 删除后不再列出已删除会话'
    );
  } finally {
    if (savedGrokHome === undefined) delete process.env.GROK_HOME;
    else process.env.GROK_HOME = savedGrokHome;
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function testOpenCodeTransfer(): Promise<void> {
  console.log('• OpenCode 会话迁移');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cliopenmove'));
  try {
    const home = path.join(root, 'home');
    const projectA = path.join(root, 'projects', 'opencode-a');
    const projectB = path.join(root, 'projects', 'opencode-b');
    const projectC = path.join(root, 'projects', 'opencode-c');
    const projectB2 = path.join(root, 'projects', 'opencode-b2');
    for (const dir of [projectA, projectB, projectC, projectB2]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const makeOptions = (dataDirOverride: string): AgentOptions => ({
      homeDir: home,
      platform: process.platform,
      binaryPath: 'opencode',
      extraArgs: [],
      dataDirOverride,
      maxSessionsPerProject: 50,
    });
    const writeJson = (file: string, value: unknown): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value), 'utf8');
    };

    let DatabaseSync: any;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch {
      DatabaseSync = undefined;
    }
    if (!DatabaseSync) {
      console.log('  （当前 Node 不支持 node:sqlite，跳过 OpenCode SQLite 迁移测试）');
      return;
    }

    // V2 SQLite copy and move
    const v2Data = path.join(root, 'opencode-v2');
    fs.mkdirSync(v2Data, { recursive: true });
    const v2DbPath = path.join(v2Data, 'opencode.db');
    const v2Db = new DatabaseSync(v2DbPath);
    v2Db.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT);
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        parent_id TEXT,
        fork_session_id TEXT,
        fork_boundary TEXT,
        directory TEXT,
        path TEXT,
        title TEXT,
        workspace_id TEXT,
        time_created INTEGER,
        time_updated INTEGER,
        time_archived INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        type TEXT,
        seq INTEGER,
        time_created INTEGER,
        time_updated INTEGER,
        data TEXT
      );
      CREATE TABLE session_part (
        message_id TEXT,
        session_id TEXT,
        ordinal INTEGER,
        type TEXT,
        time_created INTEGER,
        time_updated INTEGER,
        data TEXT,
        PRIMARY KEY (message_id, ordinal)
      );
    `);
    v2Db.prepare('INSERT INTO project (id, worktree) VALUES (?, ?)').run(
      'proj_b',
      projectB
    );
    const v2Root = 'ses_v2_move_root';
    const v2Child = 'ses_v2_move_child';
    const v2OldUser = 'msg_v2_move_user';
    const v2OldAssistant = 'msg_v2_move_assistant';
    const insertV2Session = v2Db.prepare(
      'INSERT INTO session_v2 (id, project_id, parent_id, directory, path, title, workspace_id, time_created, time_updated, time_archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insertV2Session.run(
      v2Root,
      'proj_a',
      null,
      projectA,
      '',
      'V2 待迁移会话',
      'ws_a',
      1767324000000,
      1767324100000,
      null
    );
    insertV2Session.run(
      v2Child,
      'proj_a',
      v2Root,
      projectA,
      '',
      'V2 迁移子代理',
      'ws_a',
      1767324001000,
      1767324002000,
      null
    );
    const insertV2Message = v2Db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    insertV2Message.run(
      v2OldUser,
      v2Root,
      'user',
      0,
      1767324000100,
      1767324000100,
      JSON.stringify({ text: 'V2 迁移问题' })
    );
    insertV2Message.run(
      v2OldAssistant,
      v2Root,
      'assistant',
      1,
      1767324001000,
      1767324001100,
      JSON.stringify({
        parentID: v2OldUser,
        content: [],
      })
    );
    v2Db
      .prepare(
        'INSERT INTO session_part (message_id, session_id, ordinal, type, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        v2OldAssistant,
        v2Root,
        0,
        'text',
        1767324001000,
        1767324001000,
        JSON.stringify({ text: 'V2 迁移回答', messageID: v2OldAssistant })
      );
    v2Db.close();

    const v2Options = makeOptions(v2Data);
    const v2BeforeCopy = Date.now();
    const v2Input: SessionInfo = {
      agent: 'opencode',
      id: v2Root,
      title: 'V2 待迁移会话',
      titleSource: 'custom',
      projectPath: projectA,
      filePath: '',
      lastActive: 1767324100000,
      size: 0,
      promptCount: 1,
    };
    const v2Copied = await transferOpenCodeSession(
      v2Input,
      v2Options,
      projectB,
      'copy'
    );
    assert(
      v2Copied.sessionId.startsWith('ses_') && v2Copied.sessionId !== v2Root,
      'OpenCode V2 复制生成新会话 ID'
    );
    let verifyDb = new DatabaseSync(v2DbPath, { readOnly: true });
    const copiedRootRow = verifyDb
      .prepare('SELECT * FROM session_v2 WHERE id = ?')
      .get(v2Copied.sessionId) as Record<string, any>;
    assert(copiedRootRow, 'OpenCode V2 复制写入新会话行');
    assertEqual(copiedRootRow.directory, projectB, 'OpenCode V2 复制目标目录');
    assertEqual(copiedRootRow.path, '', 'OpenCode V2 复制 path 归零');
    assertEqual(copiedRootRow.project_id, 'proj_b', 'OpenCode V2 复制项目 ID');
    assertEqual(copiedRootRow.parent_id, null, 'OpenCode V2 复制根会话父 ID');
    assertEqual(
      copiedRootRow.workspace_id,
      null,
      'OpenCode V2 复制清理 workspace'
    );
    assert(
      Number(copiedRootRow.time_created) >= v2BeforeCopy,
      'OpenCode V2 复制更新时间'
    );
    const copiedChildRow = verifyDb
      .prepare('SELECT * FROM session_v2 WHERE id = ?')
      .get(v2Child) as Record<string, any> | undefined;
    const copiedChildren = verifyDb
      .prepare(
        'SELECT * FROM session_v2 WHERE parent_id = ? ORDER BY id'
      )
      .all(v2Copied.sessionId) as Array<Record<string, any>>;
    assert(
      copiedChildren.length === 1 || copiedChildRow?.parent_id === v2Root,
      'OpenCode V2 复制保留原父子关系'
    );
    assert(
      copiedChildren.length === 1 &&
        copiedChildren[0].directory === projectB &&
        copiedChildren[0].project_id === 'proj_b',
      'OpenCode V2 复制迁移子代理会话'
    );
    const copiedMessages = verifyDb
      .prepare(
        'SELECT * FROM session_message WHERE session_id = ? ORDER BY seq'
      )
      .all(v2Copied.sessionId) as Array<Record<string, any>>;
    assertEqual(copiedMessages.length, 2, 'OpenCode V2 复制消息数');
    assert(
      copiedMessages[0].id !== v2OldUser &&
        copiedMessages[1].id !== v2OldAssistant,
      'OpenCode V2 复制生成新消息 ID'
    );
    const copiedAssistantData = JSON.parse(copiedMessages[1].data);
    assertEqual(
      copiedAssistantData.parentID,
      copiedMessages[0].id,
      'OpenCode V2 复制重写消息 parentID'
    );
    const copiedParts = verifyDb
      .prepare('SELECT * FROM session_part WHERE session_id = ?')
      .all(v2Copied.sessionId) as Array<Record<string, any>>;
    assertEqual(copiedParts.length, 1, 'OpenCode V2 复制 parts');
    assertEqual(
      copiedParts[0].message_id,
      copiedMessages[1].id,
      'OpenCode V2 复制重写 part message_id'
    );
    const copiedPartData = JSON.parse(copiedParts[0].data);
    assertEqual(
      copiedPartData.messageID,
      copiedMessages[1].id,
      'OpenCode V2 复制重写 part 数据 messageID'
    );
    verifyDb.close();

    let v2Sessions = await opencodeAdapter.listSessions(v2Options);
    const listCopied = v2Sessions.find(
      (session) => session.id === v2Copied.sessionId
    );
    assert(listCopied, 'OpenCode V2 复制后列表可见');
    assertEqual(listCopied!.projectPath, projectB, 'OpenCode V2 复制列表项目');
    const copiedTranscript = await opencodeAdapter.readTranscript(
      listCopied!,
      v2Options,
      100
    );
    assertEqual(
      kinds(copiedTranscript),
      ['user', 'assistant'],
      'OpenCode V2 复制后可读取转录'
    );
    assertEqual(
      copiedTranscript.events[0].text,
      'V2 迁移问题',
      'OpenCode V2 复制转录内容'
    );

    const movedV2 = await transferOpenCodeSession(
      v2Input,
      v2Options,
      projectB,
      'move'
    );
    assertEqual(movedV2.sessionId, v2Root, 'OpenCode V2 移动保留会话 ID');
    verifyDb = new DatabaseSync(v2DbPath, { readOnly: true });
    const movedRootRow = verifyDb
      .prepare('SELECT * FROM session_v2 WHERE id = ?')
      .get(v2Root) as Record<string, any>;
    const movedChildRow = verifyDb
      .prepare('SELECT * FROM session_v2 WHERE id = ?')
      .get(v2Child) as Record<string, any>;
    assertEqual(movedRootRow.directory, projectB, 'OpenCode V2 移动更新目录');
    assertEqual(movedRootRow.path, '', 'OpenCode V2 移动归零 path');
    assertEqual(movedRootRow.project_id, 'proj_b', 'OpenCode V2 移动更新项目 ID');
    assertEqual(movedChildRow.directory, projectB, 'OpenCode V2 移动子代理目录');
    verifyDb.close();

    // Move the copy to a project without a project row; fall back to sha1("directory:" + path)
    const v2CopyInput: SessionInfo = {
      agent: 'opencode',
      id: v2Copied.sessionId,
      title: 'V2 待迁移会话',
      titleSource: 'custom',
      projectPath: projectB,
      filePath: '',
      lastActive: 1767324100000,
      size: 0,
      promptCount: 1,
    };
    await transferOpenCodeSession(v2CopyInput, v2Options, projectC, 'move');
    const expectedProjectId = crypto
      .createHash('sha1')
      .update(`directory:${path.resolve(projectC)}`)
      .digest('hex');
    verifyDb = new DatabaseSync(v2DbPath, { readOnly: true });
    const movedToCRow = verifyDb
      .prepare('SELECT * FROM session_v2 WHERE id = ?')
      .get(v2Copied.sessionId) as Record<string, any>;
    assertEqual(
      movedToCRow.project_id,
      expectedProjectId,
      'OpenCode V2 新项目回退计算目录项目 ID'
    );
    assertEqual(movedToCRow.directory, projectC, 'OpenCode V2 移动到新项目目录');
    verifyDb.close();

    // Legacy JSON storage copy and move
    const legacyData = path.join(root, 'opencode-legacy');
    const legacyStorage = path.join(legacyData, 'storage');
    writeJson(path.join(legacyStorage, 'project', 'proj_b_legacy.json'), {
      id: 'proj_b_legacy',
      worktree: projectB,
      vcs: 'git',
    });
    const legacyOldId = 'ses_legacy_move';
    const legacyOldMsgUser = 'msg_legacy_move_user';
    const legacyOldMsgAssistant = 'msg_legacy_move_assistant';
    const legacySessionFile = path.join(
      legacyStorage,
      'session',
      'proj_a_legacy',
      `${legacyOldId}.json`
    );
    writeJson(legacySessionFile, {
      id: legacyOldId,
      projectID: 'proj_a_legacy',
      directory: projectA,
      path: 'subdir',
      title: '旧版待迁移会话',
      time: { created: 1767324200000, updated: 1767324300000 },
    });
    const legacyMessageDir = path.join(
      legacyStorage,
      'message',
      legacyOldId
    );
    writeJson(path.join(legacyMessageDir, `${legacyOldMsgUser}.json`), {
      id: legacyOldMsgUser,
      sessionID: legacyOldId,
      role: 'user',
      time: { created: 1767324200100 },
    });
    writeJson(path.join(legacyMessageDir, `${legacyOldMsgAssistant}.json`), {
      id: legacyOldMsgAssistant,
      sessionID: legacyOldId,
      role: 'assistant',
      parentID: legacyOldMsgUser,
      time: { created: 1767324201000 },
    });
    writeJson(
      path.join(legacyStorage, 'part', legacyOldMsgUser, 'prt_legacy_u.json'),
      {
        id: 'prt_legacy_u',
        sessionID: legacyOldId,
        messageID: legacyOldMsgUser,
        type: 'text',
        text: '旧版迁移问题',
      }
    );
    writeJson(
      path.join(
        legacyStorage,
        'part',
        legacyOldMsgAssistant,
        'prt_legacy_a.json'
      ),
      {
        id: 'prt_legacy_a',
        sessionID: legacyOldId,
        messageID: legacyOldMsgAssistant,
        type: 'text',
        text: '旧版迁移回答',
      }
    );
    const legacyOptions = makeOptions(legacyData);
    const legacySessions = await opencodeAdapter.listSessions(legacyOptions);
    assertEqual(legacySessions.length, 1, 'OpenCode 旧版迁移前会话数');
    const legacyInput = legacySessions[0];
    const legacyCopied = await transferOpenCodeSession(
      legacyInput,
      legacyOptions,
      projectB,
      'copy'
    );
    assert(
      legacyCopied.sessionId.startsWith('ses_') &&
        legacyCopied.sessionId !== legacyOldId,
      'OpenCode 旧版复制生成新 ID'
    );
    const legacyCopyFile = path.join(
      legacyStorage,
      'session',
      'proj_b_legacy',
      `${legacyCopied.sessionId}.json`
    );
    assert(fs.existsSync(legacyCopyFile), 'OpenCode 旧版复制写入目标会话文件');
    assert(fs.existsSync(legacySessionFile), 'OpenCode 旧版复制保留源会话');
    const legacyCopyInfo = JSON.parse(
      fs.readFileSync(legacyCopyFile, 'utf8')
    );
    assertEqual(legacyCopyInfo.id, legacyCopied.sessionId, 'OpenCode 旧版复制会话 ID');
    assertEqual(legacyCopyInfo.projectID, 'proj_b_legacy', 'OpenCode 旧版复制项目 ID');
    assertEqual(legacyCopyInfo.directory, projectB, 'OpenCode 旧版复制目录');
    assertEqual(legacyCopyInfo.path, '', 'OpenCode 旧版复制 path 归零');
    const legacyCopyMessageDir = path.join(
      legacyStorage,
      'message',
      legacyCopied.sessionId
    );
    const legacyCopyMessages = fs
      .readdirSync(legacyCopyMessageDir)
      .filter((name) => name.endsWith('.json'));
    assertEqual(legacyCopyMessages.length, 2, 'OpenCode 旧版复制消息文件');
    const legacyCopyMsgFiles = legacyCopyMessages.map((name) =>
      JSON.parse(
        fs.readFileSync(path.join(legacyCopyMessageDir, name), 'utf8')
      )
    );
    const copiedUser = legacyCopyMsgFiles.find((item) => item.role === 'user');
    const copiedAssistant = legacyCopyMsgFiles.find(
      (item) => item.role === 'assistant'
    );
    assert(copiedUser && copiedAssistant, 'OpenCode 旧版复制消息角色');
    assert(
      copiedUser.id !== legacyOldMsgUser &&
        copiedAssistant.id !== legacyOldMsgAssistant,
      'OpenCode 旧版复制生成新消息 ID'
    );
    assertEqual(
      copiedAssistant.parentID,
      copiedUser.id,
      'OpenCode 旧版复制重写 parentID'
    );
    assertEqual(
      copiedUser.sessionID,
      legacyCopied.sessionId,
      'OpenCode 旧版复制重写 sessionID'
    );
    assert(
      fs.existsSync(
        path.join(legacyStorage, 'part', copiedUser.id, 'prt_legacy_u.json')
      ) ||
        fs.readdirSync(path.join(legacyStorage, 'part', copiedUser.id)).length === 1,
      'OpenCode 旧版复制 part 文件'
    );
    const legacyAfterCopy = await opencodeAdapter.listSessions(legacyOptions);
    assertEqual(legacyAfterCopy.length, 2, 'OpenCode 旧版复制后会话数');
    const legacyCopySession = legacyAfterCopy.find(
      (item) => item.id === legacyCopied.sessionId
    );
    assertEqual(
      legacyCopySession?.projectPath,
      projectB,
      'OpenCode 旧版复制会话归属目标项目'
    );
    const legacyCopyTranscript = await opencodeAdapter.readTranscript(
      legacyCopySession!,
      legacyOptions,
      100
    );
    assertEqual(
      kinds(legacyCopyTranscript),
      ['user', 'assistant'],
      'OpenCode 旧版复制后可读转录'
    );
    assertEqual(
      legacyCopyTranscript.events[0].text,
      '旧版迁移问题',
      'OpenCode 旧版复制转录内容'
    );

    const legacyMoved = await transferOpenCodeSession(
      legacyInput,
      legacyOptions,
      projectB,
      'move'
    );
    assertEqual(legacyMoved.sessionId, legacyOldId, 'OpenCode 旧版移动保留 ID');
    const legacyMovedFile = path.join(
      legacyStorage,
      'session',
      'proj_b_legacy',
      `${legacyOldId}.json`
    );
    assert(fs.existsSync(legacyMovedFile), 'OpenCode 旧版移动到目标项目目录');
    assert(!fs.existsSync(legacySessionFile), 'OpenCode 旧版移动删除源会话文件');
    const legacyMovedInfo = JSON.parse(
      fs.readFileSync(legacyMovedFile, 'utf8')
    );
    assertEqual(legacyMovedInfo.directory, projectB, 'OpenCode 旧版移动更新目录');
    assertEqual(legacyMovedInfo.projectID, 'proj_b_legacy', 'OpenCode 旧版移动更新项目 ID');
    assertEqual(legacyMovedInfo.path, '', 'OpenCode 旧版移动 path 归零');
    const legacyAfterMove = await opencodeAdapter.listSessions(legacyOptions);
    assert(
      legacyAfterMove.every((item) => item.projectPath === projectB),
      'OpenCode 旧版移动后会话归属目标项目'
    );

    // V1 SQLite copy and move (project id from .git/opencode)
    const v1Data = path.join(root, 'opencode-v1');
    fs.mkdirSync(v1Data, { recursive: true });
    fs.mkdirSync(path.join(projectB2, '.git'), { recursive: true });
    fs.writeFileSync(
      path.join(projectB2, '.git', 'opencode'),
      'proj_v1_target',
      'utf8'
    );
    const v1DbPath = path.join(v1Data, 'opencode.db');
    const v1Db = new DatabaseSync(v1DbPath);
    v1Db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        parent_id TEXT,
        directory TEXT,
        path TEXT,
        title TEXT,
        time_created INTEGER,
        time_updated INTEGER
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        time_created INTEGER,
        data TEXT
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY,
        message_id TEXT,
        data TEXT
      );
    `);
    const v1SessionId = 'ses_v1_move';
    v1Db
      .prepare(
        'INSERT INTO session (id, project_id, parent_id, directory, path, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        v1SessionId,
        'proj_a',
        null,
        projectA,
        '',
        'V1 待迁移会话',
        1767324400000,
        1767324500000
      );
    v1Db
      .prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)'
      )
      .run(
        'msg_v1_move_user',
        v1SessionId,
        1767324400100,
        JSON.stringify({ role: 'user', time: { created: 1767324400100 } })
      );
    v1Db
      .prepare(
        'INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)'
      )
      .run(
        'msg_v1_move_assistant',
        v1SessionId,
        1767324401000,
        JSON.stringify({
          role: 'assistant',
          parentID: 'msg_v1_move_user',
          time: { created: 1767324401000 },
        })
      );
    v1Db
      .prepare('INSERT INTO part (id, message_id, data) VALUES (?, ?, ?)')
      .run(
        'prt_v1_move_user',
        'msg_v1_move_user',
        JSON.stringify({ type: 'text', text: 'V1 迁移问题' })
      );
    v1Db
      .prepare('INSERT INTO part (id, message_id, data) VALUES (?, ?, ?)')
      .run(
        'prt_v1_move_assistant',
        'msg_v1_move_assistant',
        JSON.stringify({ type: 'text', text: 'V1 迁移回答' })
      );
    v1Db.close();
    const v1Options = makeOptions(v1Data);
    const v1Input: SessionInfo = {
      agent: 'opencode',
      id: v1SessionId,
      title: 'V1 待迁移会话',
      titleSource: 'custom',
      projectPath: projectA,
      filePath: '',
      lastActive: 1767324500000,
      size: 0,
      promptCount: 1,
    };
    const v1Copied = await transferOpenCodeSession(
      v1Input,
      v1Options,
      projectB2,
      'copy'
    );
    assert(v1Copied.sessionId.startsWith('ses_'), 'OpenCode V1 复制生成新 ID');
    let v1Verify = new DatabaseSync(v1DbPath, { readOnly: true });
    const v1CopiedRow = v1Verify
      .prepare('SELECT * FROM session WHERE id = ?')
      .get(v1Copied.sessionId) as Record<string, any>;
    assert(v1CopiedRow, 'OpenCode V1 复制写入 session');
    assertEqual(v1CopiedRow.directory, projectB2, 'OpenCode V1 复制目录');
    assertEqual(v1CopiedRow.project_id, 'proj_v1_target', 'OpenCode V1 复制项目 ID');
    const v1CopiedMessages = v1Verify
      .prepare('SELECT * FROM message WHERE session_id = ? ORDER BY time_created')
      .all(v1Copied.sessionId) as Array<Record<string, any>>;
    assertEqual(v1CopiedMessages.length, 2, 'OpenCode V1 复制消息数');
    assertEqual(
      JSON.parse(v1CopiedMessages[1].data).parentID,
      v1CopiedMessages[0].id,
      'OpenCode V1 复制重写 parentID'
    );
    const v1CopiedParts = v1Verify
      .prepare(
        'SELECT p.* FROM part p JOIN message m ON p.message_id = m.id WHERE m.session_id = ?'
      )
      .all(v1Copied.sessionId) as Array<Record<string, any>>;
    assertEqual(v1CopiedParts.length, 2, 'OpenCode V1 复制 parts');
    v1Verify.close();
    const v1CopiedSession = (
      await opencodeAdapter.listSessions(v1Options)
    ).find((item) => item.id === v1Copied.sessionId);
    assertEqual(v1CopiedSession?.projectPath, projectB2, 'OpenCode V1 复制列表项目');
    assertEqual(
      kinds(
        await opencodeAdapter.readTranscript(
          v1CopiedSession!,
          v1Options,
          100
        )
      ),
      ['user', 'assistant'],
      'OpenCode V1 复制后可读转录'
    );
    await transferOpenCodeSession(v1Input, v1Options, projectB2, 'move');
    v1Verify = new DatabaseSync(v1DbPath, { readOnly: true });
    const v1MovedRow = v1Verify
      .prepare('SELECT * FROM session WHERE id = ?')
      .get(v1SessionId) as Record<string, any>;
    assertEqual(v1MovedRow.directory, projectB2, 'OpenCode V1 移动目录');
    assertEqual(v1MovedRow.project_id, 'proj_v1_target', 'OpenCode V1 移动项目 ID');
    v1Verify.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function testResumeHandoff(): Promise<void> {
  console.log('• 跨窗口恢复交接');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clihandoff'));
  try {
    const now = Date.now();
    const session: SessionInfo = {
      agent: 'claude',
      id: 'handoff-session-id',
      title: 'Handoff session',
      titleSource: 'id',
      projectPath: demoProject,
      filePath: '',
      lastActive: now,
      size: 0,
      promptCount: 0,
    };
    const file = await createResumeHandoff(root, session, now);
    assert(fs.existsSync(file), '写入跨窗口恢复请求');

    const unrelated = await claimResumeHandoff(
      root,
      [path.join(tmpRoot, 'projects', 'other')],
      now
    );
    assert(!unrelated, '其他项目窗口不认领请求');
    assert(fs.existsSync(file), '非匹配窗口保留请求');

    const claimed = await claimResumeHandoff(
      root,
      [path.join(demoProject, 'packages')],
      now
    );
    assert(claimed, '匹配项目窗口认领请求');
    assertEqual(claimed!.session.id, session.id, '交接请求保留会话 ID');
    assertEqual(claimed!.session.projectPath, demoProject, '交接请求保留项目路径');
    assert(!fs.existsSync(file), '认领后删除请求文件');

    const staleFile = await createResumeHandoff(
      root,
      session,
      now - RESUME_HANDOFF_TTL_MS - 1000
    );
    const stale = await claimResumeHandoff(root, [demoProject], now);
    assert(!stale, '过期请求不认领');
    assert(!fs.existsSync(staleFile), '过期请求被清理');

    const brokenFile = path.join(root, 'resume-broken.json');
    fs.writeFileSync(brokenFile, '{not-json', 'utf8');
    const broken = await claimResumeHandoff(root, [demoProject], now);
    assert(!broken, '损坏请求被忽略');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function scanRealData(): Promise<void> {
  console.log('• 本机真实数据（只读）');
  try {
    const realOptions: AgentOptions = {
      homeDir: os.homedir(),
      platform: process.platform,
      binaryPath: 'claude',
      extraArgs: [],
      maxSessionsPerProject: 50,
    };
    const status = await claudeAdapter.detect(realOptions);
    console.log(
      `  CLI: found=${status.found} resolved=${status.resolvedPath ?? '-'} data=${status.dataExists}`
    );
    const sessions = await claudeAdapter.listSessions(realOptions);
    const groups = groupSessionsByProject(
      'claude',
      sessions,
      process.platform
    );
    console.log(
      `  读取 ${sessions.length} 个会话，${groups.length} 个项目`
    );
    const mergedCount = sessions.filter(
      (session) => (session.continuedFrom?.length ?? 0) > 0
    ).length;
    if (mergedCount > 0) {
      console.log(`  其中 ${mergedCount} 个会话已合并续接片段`);
    }
    for (const session of sessions.slice(0, 3)) {
      console.log(
        `  - [${session.titleSource}] ${truncate(
          session.title,
          60
        )} @ ${session.projectPath}`
      );
    }
    if (sessions[0]) {
      const transcript = await claudeAdapter.readTranscript(
        sessions[0],
        realOptions,
        200
      );
      console.log(
        `  转录样例：${transcript.events.length}/${transcript.total} 条事件`
      );
    }
  } catch (error) {
    console.log(
      `  （真实数据扫描失败，不影响自检结论）${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

async function main(): Promise<void> {
  try {
    await testClaude();
    await testCodex();
    await testAdditionalAgents();
    await testTransferAndArchive();
    await testHelpers();
    await testMovedClaudeProject();
    await testClaudeSessionCwdChanges();
    await testClaudeContinuedSessions();
    await testOtherAgentContinuations();
    await testMinimax();
    await testOpenCode();
    await testCursor();
    await testGrok();
    await testOpenCodeTransfer();
    await testResumeHandoff();
    await scanRealData();
    console.log(`\n全部通过：${assertions} 项断言。`);
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((error) => {
  console.error('\n自检失败：', error);
  process.exitCode = 1;
});
