import * as crypto from 'crypto';
import * as vscode from 'vscode';
import MarkdownIt from 'markdown-it';
import { AgentService } from '../core/agentService';
import { t } from '../core/i18n';
import {
  SessionInfo,
  TranscriptEvent,
  TranscriptResult,
} from '../core/types';
import { escapeHtml, formatDateTime, truncate } from '../core/util';
import {
  openProjectAction,
  openSessionFileAction,
  resumeSessionAction,
} from './actions';

const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
});
markdown.renderer.rules.image = (tokens, idx) => {
  const alt = tokens[idx].content || t('Image');
  return `<span class="muted">${escapeHtml(
    t('[Image: {0}]', alt)
  )}</span>`;
};

const MAX_EVENT_CHARS = 20_000;
const MAX_RENDER_CHARS = 2_000_000;

function renderMarkdownText(text: string): string {
  const clipped = truncate(
    text,
    MAX_EVENT_CHARS,
    `\n\n${t('… (content too long, truncated)')}`
  );
  return `<div class="md">${markdown.render(clipped)}</div>`;
}

function renderEvent(
  event: TranscriptEvent,
  agentName: string
): string {
  const time = event.timestamp
    ? `<span class="time">${escapeHtml(formatDateTime(event.timestamp))}</span>`
    : '';
  switch (event.kind) {
    case 'user':
      return `<section class="msg user"><div class="role">${escapeHtml(
        t('You')
      )} ${time}</div>${renderMarkdownText(event.text)}</section>`;
    case 'assistant':
      return `<section class="msg assistant"><div class="role">${escapeHtml(
        agentName
      )} ${time}</div>${renderMarkdownText(event.text)}</section>`;
    case 'thinking':
      return `<details class="card thinking"><summary>${escapeHtml(
        t('Thinking process')
      )} ${time}</summary><pre>${escapeHtml(
        event.text
      )}</pre></details>`;
    case 'tool':
      return `<details class="card tool"><summary><span class="badge">${escapeHtml(
        t('Tool')
      )}</span>${escapeHtml(
        event.toolName || t('Tool')
      )} ${time}</summary><pre>${escapeHtml(
        event.text || t('(no arguments)')
      )}</pre></details>`;
    case 'tool-result':
      return `<details class="card tool-result"><summary>${escapeHtml(
        t('Tool result')
      )} ${time}</summary><pre>${escapeHtml(
        event.text || t('(no output)')
      )}</pre></details>`;
    case 'system':
      return `<div class="system">${escapeHtml(event.text)}</div>`;
    default:
      return '';
  }
}

function nonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

const baseStyles = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0 20px 48px;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: transparent;
    line-height: 1.55;
  }
  .header { padding: 20px 0 10px; border-bottom: 1px solid var(--vscode-panel-border); }
  .header h1 { margin: 0 0 6px; font-size: 1.35em; font-weight: 600; word-break: break-word; }
  .meta { color: var(--vscode-descriptionForeground); font-size: 12px; word-break: break-all; }
  .toolbar {
    position: sticky; top: 0; z-index: 10;
    display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
    padding: 10px 0; margin-bottom: 8px;
    background: var(--vscode-editor-background);
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  button {
    background: var(--vscode-button-secondaryBackground, var(--vscode-button-background));
    color: var(--vscode-button-secondaryForeground, var(--vscode-button-foreground));
    border: 1px solid transparent;
    padding: 5px 10px; border-radius: 4px; cursor: pointer;
    font-family: inherit; font-size: 12px;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-hoverBackground)); }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  .spacer { flex: 1; }
  .banner {
    margin: 10px 0; padding: 8px 12px; border-radius: 4px;
    background: var(--vscode-inputValidation-warningBackground);
    border: 1px solid var(--vscode-inputValidation-warningBorder);
    color: var(--vscode-foreground); font-size: 12px;
  }
  .msg {
    margin: 14px 0; padding: 10px 14px; border-radius: 6px;
    border-left: 3px solid var(--vscode-panel-border);
    background: var(--vscode-textBlockQuote-background);
  }
  .msg.user { border-left-color: var(--vscode-charts-blue); }
  .msg.assistant { border-left-color: var(--vscode-charts-green); }
  .role { font-size: 12px; font-weight: 600; color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
  .time { font-weight: 400; margin-left: 6px; }
  details.card {
    margin: 10px 0; padding: 6px 12px; border-radius: 4px;
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-editorWidget-background);
  }
  details.card summary { cursor: pointer; color: var(--vscode-descriptionForeground); font-size: 12px; }
  details.card summary:hover { color: var(--vscode-foreground); }
  .badge {
    display: inline-block; padding: 0 5px; margin-right: 4px;
    border-radius: 3px; font-size: 11px;
    background: var(--vscode-badge-background); color: var(--vscode-badge-foreground);
  }
  pre {
    white-space: pre-wrap; word-break: break-word;
    margin: 8px 0 4px; padding: 10px;
    background: var(--vscode-textCodeBlock-background);
    border-radius: 4px; overflow: auto;
    font-family: var(--vscode-editor-font-family);
    font-size: 12px; line-height: 1.45;
  }
  .system {
    margin: 18px 0; text-align: center;
    color: var(--vscode-descriptionForeground); font-size: 12px;
  }
  .md > :first-child { margin-top: 0; }
  .md > :last-child { margin-bottom: 0; }
  .md pre { background: var(--vscode-textCodeBlock-background); }
  .md code {
    font-family: var(--vscode-editor-font-family);
    background: var(--vscode-textCodeBlock-background);
    padding: 1px 4px; border-radius: 3px; font-size: 0.92em;
  }
  .md pre code { padding: 0; background: transparent; }
  .md blockquote {
    margin: 8px 0; padding: 0 12px;
    border-left: 2px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground);
  }
  .md table { border-collapse: collapse; margin: 8px 0; }
  .md th, .md td { border: 1px solid var(--vscode-panel-border); padding: 4px 8px; }
  .md a { color: var(--vscode-textLink-foreground); }
  .md img { max-width: 100%; }
  .muted { color: var(--vscode-descriptionForeground); }
  .empty { padding: 40px 0; text-align: center; color: var(--vscode-descriptionForeground); }
  .error {
    margin: 20px 0; padding: 14px 16px; border-radius: 6px;
    border: 1px solid var(--vscode-inputValidation-errorBorder);
    background: var(--vscode-inputValidation-errorBackground);
  }
  .spinner {
    width: 22px; height: 22px; margin: 80px auto 12px;
    border: 2px solid var(--vscode-panel-border);
    border-top-color: var(--vscode-progressBar-background);
    border-radius: 50%; animation: spin 0.9s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  .loading-text { text-align: center; color: var(--vscode-descriptionForeground); }
`;

const script = `
  (function() {
    const vscode = acquireVsCodeApi();
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element
        ? event.target.closest('button[data-action]')
        : null;
      if (!target) return;
      const action = target.getAttribute('data-action');
      if (action === 'top') { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      if (action === 'bottom') { window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); return; }
      if (action === 'toggle') {
        const open = !document.body.classList.contains('expand-tools');
        document.body.classList.toggle('expand-tools', open);
        document.querySelectorAll('details.card').forEach((el) => { el.open = open; });
        target.textContent = open
          ? target.getAttribute('data-collapse-label')
          : target.getAttribute('data-expand-label');
        return;
      }
      vscode.postMessage({ command: action });
    });
    window.scrollTo(0, document.body.scrollHeight);
  })();
`;

function htmlDocument(
  title: string,
  body: string,
  cspSource: string
): string {
  const nonceValue = nonce();
  const language = vscode.env.language
    .toLowerCase()
    .startsWith('zh-cn')
    ? 'zh-CN'
    : 'en';
  return `<!DOCTYPE html>
<html lang="${language}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonceValue}'; img-src ${cspSource} data:; font-src ${cspSource};">
  <title>${escapeHtml(title)}</title>
  <style>${baseStyles}</style>
</head>
<body>
${body}
<script nonce="${nonceValue}">${script}</script>
</body>
</html>`;
}

function toolbarHtml(): string {
  const expandLabel = t('Expand Tools');
  return `<div class="toolbar">
    <button class="primary" data-action="resume">${escapeHtml(
      t('Resume in Terminal')
    )}</button>
    <button data-action="openFolder">${escapeHtml(
      t('Open Project Folder')
    )}</button>
    <button data-action="openFile">${escapeHtml(
      t('Open Raw File')
    )}</button>
    <button data-action="copyId">${escapeHtml(
      t('Copy Session ID')
    )}</button>
    <button data-action="toggle" data-expand-label="${escapeHtml(
      expandLabel
    )}" data-collapse-label="${escapeHtml(
      t('Collapse Tools')
    )}">${escapeHtml(expandLabel)}</button>
    <button data-action="refresh">${escapeHtml(t('Refresh'))}</button>
    <span class="spacer"></span>
    <button data-action="top">${escapeHtml(t('Top'))}</button>
    <button data-action="bottom">${escapeHtml(t('Bottom'))}</button>
  </div>`;
}

function headerHtml(session: SessionInfo, agentName: string): string {
  const continued = session.continuedFrom ?? [];
  const meta = [
    agentName,
    session.projectPath || t('Unknown project'),
    formatDateTime(session.lastActive) || t('Unknown time'),
    t('ID: {0}', session.id),
    ...(continued.length > 0
      ? [t('Merged {0} segments', continued.length + 1)]
      : []),
  ].join(' · ');
  const forkNote = session.forkedFrom
    ? `<div class="meta">${escapeHtml(
        t('Forked from: {0}', session.forkedFrom)
      )}</div>`
    : '';
  const mergedNote =
    continued.length > 0
      ? `<div class="meta">${escapeHtml(
          t('Merged from: {0}', continued.join(', '))
        )}</div>`
      : '';
  return `<div class="header">
    <h1>${escapeHtml(session.title)}</h1>
    <div class="meta">${escapeHtml(meta)}</div>${forkNote}${mergedNote}
  </div>`;
}

export class TranscriptPanelManager {
  private readonly panels = new Map<string, vscode.WebviewPanel>();

  constructor(
    private readonly service: AgentService,
    private readonly output: vscode.OutputChannel,
    private readonly handoffDir?: string
  ) {}

  close(session: SessionInfo): void {
    const ids = new Set([session.id, ...(session.continuedFrom ?? [])]);
    for (const id of ids) {
      const key = `${session.agent}:${id}`;
      const panel = this.panels.get(key);
      if (!panel) continue;
      this.panels.delete(key);
      panel.dispose();
    }
  }

  async show(session: SessionInfo): Promise<void> {
    const key = `${session.agent}:${session.id}`;
    const existing = this.panels.get(key);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Active);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'cliAgents.transcript',
      t('Session · {0}', truncate(session.title, 40)),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: false,
      }
    );
    this.panels.set(key, panel);
    panel.onDidDispose(() => {
      if (this.panels.get(key) === panel) this.panels.delete(key);
    });
    panel.webview.onDidReceiveMessage((message) => {
      void this.handleMessage(session, message).catch((error) => {
        const text = error instanceof Error ? error.message : String(error);
        this.output.appendLine(
          `[transcript] message handling failed ${session.agent}/${session.id}: ${text}`
        );
        void vscode.window.showErrorMessage(
          t('CLI Agent Sessions: {0}', text)
        );
      });
    });
    panel.webview.html = this.loadingHtml(
      session,
      panel.webview.cspSource
    );
    await this.render(panel, session, key);
  }

  private async render(
    panel: vscode.WebviewPanel,
    session: SessionInfo,
    key: string
  ): Promise<void> {
    const alive = (): boolean => this.panels.get(key) === panel;
    try {
      const adapter = this.service.adapterFor(session.agent);
      const opts = this.service.optionsFor(session.agent);
      const result = await adapter.readTranscript(
        session,
        opts,
        this.service.transcriptMaxEvents
      );
      if (!alive()) return;
      const title = result.title || session.title;
      if (title) {
        panel.title = t('Session · {0}', truncate(title, 40));
      }
      panel.webview.html = this.transcriptHtml(
        session,
        adapter.displayName,
        result,
        panel.webview.cspSource
      );
    } catch (error) {
      if (!alive()) return;
      const message = error instanceof Error ? error.message : String(error);
      this.output.appendLine(
        `[transcript] ${session.agent}/${session.id} failed to read: ${message}`
      );
      panel.webview.html = this.errorHtml(
        session,
        message,
        panel.webview.cspSource
      );
    }
  }

  private transcriptHtml(
    session: SessionInfo,
    agentName: string,
    result: TranscriptResult,
    cspSource: string
  ): string {
    const pieces: string[] = [];
    let used = 0;
    let omitted = 0;
    for (const event of result.events) {
      const html = renderEvent(event, agentName);
      if (used + html.length > MAX_RENDER_CHARS) {
        omitted = result.events.length - pieces.length;
        break;
      }
      pieces.push(html);
      used += html.length;
    }
    const banners: string[] = [];
    if (result.truncated) {
      banners.push(
        t(
          'The transcript is large. Showing the most recent {0} events ({1} total).',
          result.events.length,
          result.total
        )
      );
    }
    if (omitted > 0) {
      banners.push(
        t(
          '{0} more events were not rendered because the content is too large. Open the raw JSONL file to view them.',
          omitted
        )
      );
    }
    const banner = banners
      .map((text) => `<div class="banner">${escapeHtml(text)}</div>`)
      .join('');
    const empty = `<div class="empty">${escapeHtml(
      t('No conversation content to display.')
    )}</div>`;
    const body = `${headerHtml(session, agentName)}${toolbarHtml()}${banner}${
      pieces.join('\n') || empty
    }`;
    return htmlDocument(session.title, body, cspSource);
  }

  private loadingHtml(session: SessionInfo, cspSource: string): string {
    return htmlDocument(
      session.title,
      `<div class="spinner"></div><div class="loading-text">${escapeHtml(
        t('Reading session transcript…')
      )}</div>`,
      cspSource
    );
  }

  private errorHtml(
    session: SessionInfo,
    message: string,
    cspSource: string
  ): string {
    const agentName = this.service.adapterFor(session.agent).displayName;
    const body = `${headerHtml(session, agentName)}${toolbarHtml()}<div class="error"><strong>${escapeHtml(
      t('Failed to read the session')
    )}</strong><p>${escapeHtml(message)}</p></div>`;
    return htmlDocument(session.title, body, cspSource);
  }

  private async handleMessage(
    session: SessionInfo,
    message: { command?: string }
  ): Promise<void> {
    switch (message.command) {
      case 'resume':
        await resumeSessionAction(session, this.service, this.output, {
          handoffDir: this.handoffDir,
        });
        break;
      case 'openFolder':
        await openProjectAction(
          session.projectPath,
          this.service.openFolderTarget === 'newWindow'
        );
        break;
      case 'openFile':
        await openSessionFileAction(session);
        break;
      case 'copyId':
        await vscode.env.clipboard.writeText(session.id);
        vscode.window.setStatusBarMessage(t('Copied session ID'), 2000);
        break;
      case 'refresh': {
        const key = `${session.agent}:${session.id}`;
        const panel = this.panels.get(key);
        if (panel) {
          panel.webview.html = this.loadingHtml(
            session,
            panel.webview.cspSource
          );
          await this.render(panel, session, key);
        }
        break;
      }
      default:
        break;
    }
  }
}
