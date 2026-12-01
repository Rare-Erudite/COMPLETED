/**
 * RARE — API-key connector factory
 *
 * Most real services RARE can connect to authenticate with a static key or
 * token rather than OAuth: Notion, Linear, Airtable, Brave Search, Tavily,
 * Semantic Scholar, Unsplash, OpenWeather, Telegram, SendGrid, Stripe, …
 *
 * Rather than hand-writing the same auth/test/action/error plumbing for each
 * one, a service is described declaratively and this factory builds a real
 * ConnectorDefinition from it. Everything it produces makes genuine network
 * calls — there is no simulation path, and `test()` is the only thing that can
 * mark a connector connected.
 *
 * What the factory handles for every service:
 *   - credential fields and where the owner gets them
 *   - the auth header/query-param shape (bearer, custom header, query param)
 *   - a real connection test that proves the credential and returns identity
 *   - action dispatch with argument validation
 *   - HTTP error shaping, including 401/403 → permission denied and 429 →
 *     rate limited, so the registry can report the honest status
 *   - per-call timeouts, so a hung service cannot hang a request
 */

import type {
  ConnectorDefinition,
  ConnectorContext,
  ConnectorTestResult,
  ConnectorActionResult,
  ConnectorCategory,
  ConnectorAuthKind,
  ConnectorCredentialField,
  ConnectorActionDef,
} from './types.js';
import { describeFailure } from './http.js';

/** How a service expects its credential to be presented. */
export type AuthPlacement =
  | { kind: 'bearer'; field: string }
  | { kind: 'header'; field: string; header: string; prefix?: string }
  | { kind: 'query'; field: string; param: string }
  | { kind: 'basic'; userField: string; passField: string };

/** One real operation the connector can perform. */
export interface ApiAction {
  id: string;
  name: string;
  description: string;
  mutating?: boolean;
  params?: ConnectorActionDef['params'];
  /** Build the request from the caller's arguments. `__creds` carries the
   *  stored credential values, for services whose credential appears in the
   *  URL path (Telegram bot token, Twilio account SID). */
  request: (args: Record<string, unknown>) => {
    method?: string;
    path: string;
    body?: unknown;
    headers?: Record<string, string>;
  };
  /** Optional: pull a compact, useful result out of the raw response. */
  pick?: (data: any) => unknown;
}

export interface ApiKeyServiceSpec {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  docsUrl: string;
  authKind?: ConnectorAuthKind;
  integrationMethod?: string;
  /** Base URL every action path is appended to. */
  baseUrl: string;
  /** How the credential is presented. Omit for services that need no key. */
  auth?: AuthPlacement;
  credentialFields: ConnectorCredentialField[];
  /** A GET that proves the credential works. May be a function of the stored
   *  credentials, for services whose credential sits in the URL path. */
  test: {
    path: string | ((creds: Record<string, string>) => string);
    /** Dot-path into the response for a human account label. */
    accountPath?: string;
    /** Extra headers the test needs (e.g. Notion-Version). */
    headers?: Record<string, string>;
    /** HTTP method, for services whose identity endpoint is a POST. */
    method?: string;
    /** Request body, for services whose identity endpoint is a POST. */
    body?: unknown;
  };
  /** Headers sent on every request (version headers, content types). */
  defaultHeaders?: Record<string, string>;
  /** Extra query params derived from the stored credentials (e.g. Trello's
   *  token alongside its key). */
  extraQuery?: (creds: Record<string, string>) => Record<string, string>;
  actions: ApiAction[];
  /** Action ids already exercised against the live service. */
  liveTestedOperations?: string[];
}

function buildAuth(spec: ApiKeyServiceSpec, ctx: ConnectorContext): {
  headers: Record<string, string>;
  query: Record<string, string>;
} {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const query: Record<string, string> = {};
  const a = spec.auth;
  if (spec.extraQuery) Object.assign(query, spec.extraQuery(ctx.credentials));
  if (!a) return { headers, query };
  const value = (field: string) => String(ctx.credentials[field] ?? '').trim();
  switch (a.kind) {
    case 'bearer':
      if (value(a.field)) headers.Authorization = `Bearer ${value(a.field)}`;
      break;
    case 'header':
      if (value(a.field)) headers[a.header] = `${a.prefix ?? ''}${value(a.field)}`;
      break;
    case 'query':
      if (value(a.field)) query[a.param] = value(a.field);
      break;
    case 'basic':
      headers.Authorization = `Basic ${Buffer.from(`${value(a.userField)}:${value(a.passField)}`).toString('base64')}`;
      break;
  }
  return { headers, query };
}

function getPath(obj: any, path?: string): string | undefined {
  if (!path) return undefined;
  return path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
}

/**
 * Turn a failed HTTP response into a status the registry can act on.
 * 401/403 are permission problems, 429 is a rate limit, 5xx is the service's
 * fault — each is reported as itself rather than as a generic failure.
 */
export function classifyHttpFailure(status: number, text: string): {
  kind: 'permission_denied' | 'rate_limited' | 'unavailable' | 'error';
  detail: string;
} {
  const detail = describeFailure(status, text);
  if (status === 401 || status === 403) return { kind: 'permission_denied', detail };
  if (status === 429) return { kind: 'rate_limited', detail };
  if (status >= 500) return { kind: 'unavailable', detail };
  return { kind: 'error', detail };
}

export function makeApiKeyConnector(spec: ApiKeyServiceSpec): ConnectorDefinition {
  const base = spec.baseUrl.replace(/\/$/, '');

  return {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    description: spec.description,
    docsUrl: spec.docsUrl,
    authKind: spec.authKind ?? 'api-key',
    integrationMethod: spec.integrationMethod ?? 'rest-api-key',
    credentialFields: spec.credentialFields,
    capabilities: spec.actions.map((a) => ({
      id: a.id,
      name: a.name,
      description: a.description,
      mutating: a.mutating,
      params: a.params,
    })),
    liveTestedOperations: spec.liveTestedOperations ?? [],

    async test(ctx: ConnectorContext): Promise<ConnectorTestResult> {
      const started = Date.now();
      const missing = spec.credentialFields
        .filter((f) => f.required && !String(ctx.credentials[f.key] ?? '').trim())
        .map((f) => f.key);
      if (missing.length) {
        return { ok: false, detail: `Missing credential: ${missing.join(', ')}`, latencyMs: 0 };
      }
      const { headers, query } = buildAuth(spec, ctx);
      const testPath = typeof spec.test.path === 'function' ? spec.test.path(ctx.credentials) : spec.test.path;
      const url = `${base}${testPath}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`;
      const res = await ctx.fetchJson<any>(url, {
        method: spec.test.method || 'GET',
        headers: { ...headers, ...(spec.defaultHeaders || {}), ...(spec.test.headers || {}) },
        ...(spec.test.body !== undefined ? { body: JSON.stringify(spec.test.body) } : {}),
        timeoutMs: 20000,
      });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        const f = classifyHttpFailure(res.status, res.text);
        return { ok: false, detail: f.detail, httpStatus: res.status, latencyMs };
      }
      const label = getPath(res.data, spec.test.accountPath) || 'authenticated account';
      return {
        ok: true,
        detail: `Authenticated as ${label}`,
        evidence: { account: label },
        httpStatus: res.status,
        latencyMs,
      };
    },

    async action(
      actionId: string,
      args: Record<string, unknown>,
      ctx: ConnectorContext,
    ): Promise<ConnectorActionResult> {
      const started = Date.now();
      const done = (r: ConnectorActionResult): ConnectorActionResult => ({
        ...r,
        latencyMs: Date.now() - started,
      });
      const action = spec.actions.find((a) => a.id === actionId);
      if (!action) {
        return done({
          ok: false,
          action: actionId,
          error: `Unknown action: ${actionId}. Available: ${spec.actions.map((a) => a.id).join(', ')}`,
        });
      }
      const missing = spec.credentialFields
        .filter((f) => f.required && !String(ctx.credentials[f.key] ?? '').trim())
        .map((f) => f.key);
      if (missing.length) {
        return done({ ok: false, action: actionId, error: `Missing credential: ${missing.join(', ')}` });
      }
      // Validate required arguments before spending a network call.
      const missingArgs = (action.params || [])
        .filter((p) => p.required && (args[p.key] === undefined || args[p.key] === ''))
        .map((p) => p.key);
      if (missingArgs.length) {
        return done({ ok: false, action: actionId, error: `Missing argument: ${missingArgs.join(', ')}` });
      }
      try {
        const built = action.request({ ...args, __creds: ctx.credentials });
        const { headers, query } = buildAuth(spec, ctx);
        const method = (built.method || 'GET').toUpperCase();
        const qs = Object.keys(query).length ? `?${new URLSearchParams(query)}` : '';
        const url = built.path.startsWith('http') ? built.path : `${base}${built.path}${qs}`;
        const init: RequestInit & { timeoutMs?: number } = {
          method,
          headers: {
            ...headers,
            ...(spec.defaultHeaders || {}),
            ...(built.headers || {}),
            ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
          },
          timeoutMs: 25000,
        };
        if (built.body !== undefined && method !== 'GET') {
          init.body = typeof built.body === 'string' ? built.body : JSON.stringify(built.body);
        }
        const res = await ctx.fetchJson<any>(url, init);
        if (!res.ok) {
          const f = classifyHttpFailure(res.status, res.text);
          return done({ ok: false, action: actionId, error: f.detail, httpStatus: res.status });
        }
        const data = action.pick ? action.pick(res.data) : (res.data ?? res.text);
        return done({ ok: true, action: actionId, httpStatus: res.status, data });
      } catch (error) {
        return done({
          ok: false,
          action: actionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}
