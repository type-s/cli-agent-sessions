import { AgentAdapter, AgentId } from '../core/types';
import { claudeAdapter } from './claude';
import { codexAdapter } from './codex';

export const adapters: AgentAdapter[] = [claudeAdapter, codexAdapter];

export function getAdapter(id: AgentId): AgentAdapter {
  const adapter = adapters.find((item) => item.id === id);
  if (!adapter) throw new Error(`Unknown agent: ${id}`);
  return adapter;
}

export { claudeAdapter, codexAdapter };
