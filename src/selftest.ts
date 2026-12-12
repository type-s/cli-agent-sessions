/**
 * Headless self-test: build Claude and Codex fixtures in temporary directories and verify session scanning,
 * title parsing, transcript parsing, deletion and command construction; then scan real local data read-only.
 *
 * Run: pnpm selftest
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { claudeAdapter } from './agents/claude';
import { codexAdapter } from './agents/codex';
import { antigravityAdapter } from './agents/antigravity';
import { copilotAdapter } from './agents/copilot';
import { kimiAdapter } from './agents/kimi';
import { openclaudeAdapter } from './agents/openclaude';
import { qoderAdapter } from './agents/qoder';
import { traeAdapter } from './agents/trae';
import { groupSessionsByProject } from './core/grouping';
import {
  claimResumeHandoff,
  createResumeHandoff,
  RESUME_HANDOFF_TTL_MS,
} from './core/handoff';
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
