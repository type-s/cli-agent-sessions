import { AgentAdapter, AgentId } from '../core/types';
import { claudeAdapter } from './claude';
import { codexAdapter } from './codex';
import { copilotAdapter } from './copilot';
import { geminiAdapter } from './gemini';
import { kimiAdapter } from './kimi';
import { openclaudeAdapter } from './openclaude';
import { qoderAdapter } from './qoder';
import { traeAdapter } from './trae';

export const adapters: AgentAdapter[] = [
  claudeAdapter,
  codexAdapter,
  geminiAdapter,
  copilotAdapter,
  openclaudeAdapter,
  qoderAdapter,
  kimiAdapter,
  traeAdapter,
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
  geminiAdapter,
  kimiAdapter,
  openclaudeAdapter,
  qoderAdapter,
  traeAdapter,
};
