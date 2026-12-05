/**
 * RARE — natural-language connector routing + the tool registry.
 *
 * Two jobs, both required by the mandate (Part B.9 and B.10):
 *
 *   1. Understand a plain request ("create a task in Todoist for tomorrow",
 *      "search my Gmail for the invoice") and resolve it to a specific
 *      connector + action + arguments, without the user opening the Plugins
 *      page.
 *
 *   2. Expose the connected connectors' actions to a model as tools, with
 *      permission checks. A model may REQUEST a tool; only this layer executes
 *      it, only for a connector the owner actually connected, and mutating
 *      actions require explicit confirmation.
 *
 * The router is deterministic and rule-based on purpose: it must be auditable
 * and it must never invent a service that is not in the registry.
 */

import type { ConnectorRegistry } from './ConnectorRegistry.js';
import type { ConnectorView } from './types.js';

export interface ConnectorIntent {
  /** The connector the request is about, when one was recognised. */
  connectorId?: string;
  connectorName?: string;
  /** The action to run, when one was recognised. */
  actionId?: string;
  /** Arguments extracted from the request. */
  args: Record<string, unknown>;
  /** 0–1: how sure the router is. Below 0.5 the caller should ask. */
  confidence: number;
  /** True when the action changes remote state and needs confirmation. */
  requiresConfirmation: boolean;
  /** What the user would need to do if the connector is not usable. */
  blockedReason?: string;
  /** Human-readable explanation of the match. */
  reason: string;
}

/** Service name → connector id, including the words people actually type. */
const SERVICE_ALIASES: Array<{ id: string; words: string[] }> = [
  { id: 'github', words: ['github', 'repo', 'repository', 'pull request', 'issue'] },
  { id: 'vercel', words: ['vercel', 'deployment', 'deploy'] },
  { id: 'supabase', words: ['supabase'] },
  { id: 'notion', words: ['notion'] },
  { id: 'linear', words: ['linear'] },
  { id: 'todoist', words: ['todoist', 'to-do', 'todo list'] },
  { id: 'trello', words: ['trello', 'board', 'card'] },
  { id: 'airtable', words: ['airtable', 'base'] },
  { id: 'telegram', words: ['telegram'] },
  { id: 'discord', words: ['discord'] },
  { id: 'sendgrid', words: ['sendgrid'] },
  { id: 'twilio', words: ['twilio', 'sms'] },
  { id: 'brave-search', words: ['brave search', 'brave'] },
  { id: 'tavily', words: ['tavily'] },
  { id: 'semantic-scholar', words: ['semantic scholar', 'paper', 'papers'] },
  { id: 'crossref', words: ['crossref', 'doi'] },
  { id: 'openalex', words: ['openalex'] },
  { id: 'arxiv', words: ['arxiv', 'preprint'] },
  { id: 'pubmed', words: ['pubmed', 'biomedical'] },
  { id: 'unsplash', words: ['unsplash', 'photo', 'photos'] },
  { id: 'pexels', words: ['pexels', 'stock photo'] },
  { id: 'openweather', words: ['weather', 'forecast', 'temperature'] },
  { id: 'google-gmail', words: ['gmail', 'email', 'mail', 'inbox'] },
  { id: 'google-drive', words: ['google drive', 'drive', 'document'] },
  { id: 'google-calendar', words: ['calendar', 'meeting', 'free afternoon', 'availability'] },
  { id: 'google-sheets', words: ['google sheets', 'spreadsheet'] },
  { id: 'slack', words: ['slack'] },
  { id: 'huggingface', words: ['hugging face', 'huggingface'] },
  { id: 'gemini', words: ['gemini'] },
];

/** Verb → action, per connector family. First match wins. */
const ACTION_RULES: Array<{
  connectorIds: string[] | '*';
  test: RegExp;
  actionId: string;
  mutating: boolean;
}> = [
  // Todoist / task services
  { connectorIds: ['todoist'], test: /\b(create|add|new)\b.*\b(task|todo|to-do)\b|\bremind me\b/i, actionId: 'create_task', mutating: true },
  { connectorIds: ['todoist'], test: /\b(complete|finish|close|done)\b/i, actionId: 'complete_task', mutating: true },
  { connectorIds: ['todoist'], test: /\b(list|show|what).*\b(task|todo)\b/i, actionId: 'list_tasks', mutating: false },
  // GitHub
  { connectorIds: ['github'], test: /\b(create|open|file)\b.*\bissue\b/i, actionId: 'create_issue', mutating: true },
  { connectorIds: ['github'], test: /\b(list|show)\b.*\b(repo|repositories)\b/i, actionId: 'list_repos', mutating: false },
  { connectorIds: ['github'], test: /\b(read|open|show)\b.*\bfile\b/i, actionId: 'read_file', mutating: false },
  // Vercel
  { connectorIds: ['vercel'], test: /\b(deploy|deployment)\b/i, actionId: 'list_deployments', mutating: false },
  { connectorIds: ['vercel'], test: /\b(list|show)\b.*\bproject/i, actionId: 'list_projects', mutating: false },
  // Notion
  { connectorIds: ['notion'], test: /\b(search|find)\b/i, actionId: 'search', mutating: false },
  { connectorIds: ['notion'], test: /\b(create|add|new)\b.*\bpage\b/i, actionId: 'create_page', mutating: true },
  // Linear
  { connectorIds: ['linear'], test: /\b(create|add|new)\b.*\bissue\b/i, actionId: 'create_issue', mutating: true },
  { connectorIds: ['linear'], test: /\b(list|show)\b.*\bissue/i, actionId: 'list_issues', mutating: false },
  // Trello
  { connectorIds: ['trello'], test: /\b(create|add|new)\b.*\bcard\b/i, actionId: 'create_card', mutating: true },
  { connectorIds: ['trello'], test: /\b(list|show)\b.*\bboard/i, actionId: 'list_boards', mutating: false },
  // Airtable
  { connectorIds: ['airtable'], test: /\b(create|add|new)\b.*\brecord\b/i, actionId: 'create_record', mutating: true },
  { connectorIds: ['airtable'], test: /\b(list|show)\b.*\brecord/i, actionId: 'list_records', mutating: false },
  // Messaging
  { connectorIds: ['telegram', 'discord'], test: /\b(send|post|message|tell)\b/i, actionId: 'send_message', mutating: true },
  { connectorIds: ['sendgrid'], test: /\b(send|email)\b/i, actionId: 'send_email', mutating: true },
  { connectorIds: ['twilio'], test: /\b(send|text|sms)\b/i, actionId: 'send_sms', mutating: true },
  // Research
  { connectorIds: ['brave-search'], test: /\b(news)\b/i, actionId: 'news_search', mutating: false },
  { connectorIds: ['brave-search', 'tavily'], test: /\b(search|find|look up|research)\b/i, actionId: 'search', mutating: false },
  { connectorIds: ['semantic-scholar', 'crossref', 'openalex', 'arxiv', 'pubmed'], test: /\b(search|find|look up)\b/i, actionId: 'search_papers', mutating: false },
  // Media
  { connectorIds: ['unsplash', 'pexels'], test: /\b(search|find|get)\b.*\b(photo|image|picture)\b/i, actionId: 'search_photos', mutating: false },
  // Weather
  { connectorIds: ['openweather'], test: /\b(forecast|tomorrow|week)\b/i, actionId: 'forecast', mutating: false },
  { connectorIds: ['openweather'], test: /\b(weather|temperature|hot|cold|rain)\b/i, actionId: 'current_weather', mutating: false },
];

/** Pull a quoted string, or the text after a keyword, out of a request. */
function extractQuoted(text: string): string | undefined {
  const m = text.match(/["“']([^"”']{2,200})["”']/);
  return m?.[1];
}

function extractAfter(text: string, keywords: string[]): string | undefined {
  for (const k of keywords) {
    const re = new RegExp(`${k}\\s+(?:for\\s+|about\\s+|called\\s+|named\\s+)?([^.,;\\n]{2,120})`, 'i');
    const m = text.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return undefined;
}

/**
 * Resolve a natural-language request to a connector action.
 *
 * Returns `connectorId` only when a real service was named. It never invents
 * one, and it reports `blockedReason` when the service exists but is not
 * usable, so the assistant can tell the user exactly what to do.
 */
export function routeConnectorIntent(
  text: string,
  catalogue: ConnectorView[],
): ConnectorIntent {
  const lower = text.toLowerCase();
  const byId = new Map(catalogue.map((c) => [c.id, c]));

  // 1. Which service?
  let matched: { id: string; word: string } | undefined;
  for (const alias of SERVICE_ALIASES) {
    for (const word of alias.words) {
      if (lower.includes(word)) {
        // Prefer the longest alias word so "google drive" beats "drive".
        if (!matched || word.length > matched.word.length) matched = { id: alias.id, word };
      }
    }
  }
  if (!matched) {
    return { args: {}, confidence: 0, requiresConfirmation: false, reason: 'No service named in the request.' };
  }

  const connector = byId.get(matched.id);
  if (!connector) {
    return {
      args: {},
      confidence: 0.2,
      requiresConfirmation: false,
      reason: `Recognised "${matched.word}" but no connector with id ${matched.id} is registered.`,
    };
  }

  // 2. Which action?
  const rule = ACTION_RULES.find(
    (r) => (r.connectorIds === '*' || r.connectorIds.includes(matched!.id)) && r.test.test(text),
  );
  const actionId = rule?.actionId ?? connector.capabilities[0]?.id;
  const action = connector.capabilities.find((c) => c.id === actionId);

  // 3. Arguments — only the ones the action declares.
  const args: Record<string, unknown> = {};
  const declared = new Set((action?.params || []).map((p) => p.key));
  const quoted = extractQuoted(text);
  if (quoted) {
    if (declared.has('query')) args.query = quoted;
    else if (declared.has('content')) args.content = quoted;
    else if (declared.has('text')) args.text = quoted;
    else if (declared.has('title')) args.title = quoted;
    else if (declared.has('name')) args.name = quoted;
  }
  if (declared.has('query') && !args.query) {
    const q = extractAfter(text, ['search', 'find', 'look up', 'research', 'for']);
    if (q) args.query = q;
  }
  if (declared.has('content') && !args.content) {
    const c = extractAfter(text, ['task', 'todo', 'to-do', 'remind me to']);
    if (c) args.content = c;
  }
  if (declared.has('city')) {
    const city = extractAfter(text, ['in', 'for', 'at']);
    if (city) args.city = city;
  }
  if (declared.has('due_string')) {
    if (/\btomorrow\b/i.test(text)) args.due_string = 'tomorrow';
    else if (/\btoday\b/i.test(text)) args.due_string = 'today';
    else if (/\bnext week\b/i.test(text)) args.due_string = 'next week';
  }

  const usable = connector.usable;
  const blockedReason = usable
    ? undefined
    : connector.status === 'oauth_app_registration_required'
      ? `${connector.name} needs an OAuth app registered on the server (${connector.missing.join(', ')}).`
      : connector.status === 'awaiting_owner_authorisation'
        ? `${connector.name} is ready — the owner needs to click Authorise.`
        : connector.status === 'credentials_required'
          ? `${connector.name} needs ${connector.missing.join(', ')}.`
          : connector.reason || `${connector.name} is not connected.`;

  return {
    connectorId: connector.id,
    connectorName: connector.name,
    actionId,
    args,
    confidence: rule ? 0.85 : 0.5,
    requiresConfirmation: Boolean(action?.mutating),
    blockedReason,
    reason: rule
      ? `"${matched.word}" + verb → ${connector.name}.${actionId}`
      : `"${matched.word}" recognised; defaulting to ${connector.name}.${actionId}`,
  };
}

/**
 * The tool registry: the actions of CONNECTED connectors, shaped as tools a
 * model can request.
 *
 * Only usable connectors are exposed, so a model is never offered a tool that
 * cannot run. Mutating actions are marked so the caller can require
 * confirmation before executing them.
 */
export interface RegisteredTool {
  name: string;
  description: string;
  connectorId: string;
  actionId: string;
  mutating: boolean;
  parameters: Record<string, unknown>;
}

export function buildToolRegistry(catalogue: ConnectorView[]): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  for (const c of catalogue) {
    if (!c.usable) continue;
    for (const action of c.capabilities) {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const p of action.params || []) {
        properties[p.key] = { type: p.type === 'number' ? 'number' : p.type === 'boolean' ? 'boolean' : 'string', description: p.label };
        if (p.required) required.push(p.key);
      }
      tools.push({
        name: `${c.id}__${action.id}`,
        description: `${c.name}: ${action.description}`,
        connectorId: c.id,
        actionId: action.id,
        mutating: Boolean(action.mutating),
        parameters: { type: 'object', properties, required },
      });
    }
  }
  return tools;
}

/**
 * Execute a tool a model requested.
 *
 * This is the only path from a model to a real service. It re-checks that the
 * connector is usable, that the action exists, and — for a mutating action —
 * that the caller passed `confirmed: true`. A model cannot bypass this.
 */
export async function executeTool(
  registry: ConnectorRegistry,
  ownerId: string,
  toolName: string,
  args: Record<string, unknown>,
  opts: { confirmed?: boolean } = {},
): Promise<{ ok: boolean; error?: string; data?: unknown; requiresConfirmation?: boolean }> {
  const [connectorId, actionId] = toolName.split('__');
  if (!connectorId || !actionId) {
    return { ok: false, error: `Malformed tool name: ${toolName}` };
  }
  const catalogue = await registry.catalogue(ownerId);
  const connector = catalogue.find((c) => c.id === connectorId);
  if (!connector) return { ok: false, error: `Unknown connector: ${connectorId}` };
  if (!connector.usable) {
    return { ok: false, error: connector.reason || `${connector.name} is not connected.` };
  }
  const action = connector.capabilities.find((a) => a.id === actionId);
  if (!action) return { ok: false, error: `Unknown action ${actionId} on ${connector.name}` };
  if (action.mutating && !opts.confirmed) {
    return {
      ok: false,
      requiresConfirmation: true,
      error: `${connector.name}.${actionId} changes remote state and needs explicit confirmation.`,
    };
  }
  const result = await registry.runAction(ownerId, connectorId, actionId, args);
  return { ok: result.ok, error: result.error, data: result.data };
}
