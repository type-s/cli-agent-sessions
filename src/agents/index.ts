import { AgentAdapter, AgentId } from '../core/types';
import { claudeAdapter } from './claude';
import { codexAdapter } from './codex';
import { copilotAdapter } from './copilot';
import { cursorAdapter } from './cursor';
import { grokAdapter } from './grok';
import { antigravityAdapter } from './antigravity';
import { kimiAdapter } from './kimi';
import { minimaxAdapter } from './minimax';
import { openclaudeAdapter } from './openclaude';
import { opencodeAdapter } from './opencode';
import { qoderAdapter } from './qoder';
import { traeAdapter } from './trae';

export const adapters: AgentAdapter[] = [
  claudeAdapter,
  codexAdapter,
  antigravityAdapter,
  copilotAdapter,
  cursorAdapter,
  grokAdapter,
  openclaudeAdapter,
  qoderAdapter,
  kimiAdapter,
  traeAdapter,
  minimaxAdapter,
  opencodeAdapter,
];

export function getAdapter(id: AgentId): AgentAdapter {
  const adapter = adapters.find((item) => item.id === id);
  if (!adapter) throw new Error(`Unknown agent: ${id}`);
  return adapter;
}

export function isAgentId(value: unknown): value is AgentId {
  return (
    typeof value === 'string' &&
    adapters.some((adapter) => adapter.id === value)
  );
}

export {
  claudeAdapter,
  codexAdapter,
  copilotAdapter,
  cursorAdapter,
  grokAdapter,
  antigravityAdapter,
  kimiAdapter,
  minimaxAdapter,
  openclaudeAdapter,
  qoderAdapter,
  traeAdapter,
  opencodeAdapter,
};
