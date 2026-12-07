/**
 * 无界面自检：使用临时目录构造 Claude / Codex 数据，验证会话扫描、
 * 标题解析、转录解析、删除与命令拼接；最后只读扫描本机真实数据。
 *
 * 运行：pnpm selftest
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { claudeAdapter } from './agents/claude';
import { codexAdapter } from './agents/codex';
import { groupSessionsByProject } from './core/grouping';
import { AgentOptions, SessionInfo } from './core/types';
import {
  buildCommandLine,
  decodeClaudeProjectDir,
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

  // 子代理对话目录应随会话删除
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

  // 配置清单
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

  // 命令拼接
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

  // 删除（转录 + 子代理 + history 索引）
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

  // 目录名解码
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

  // sqlite threads 索引（运行时支持 node:sqlite 时）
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
    await testHelpers();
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
