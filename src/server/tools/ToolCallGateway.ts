/**
 * Tool-call gateway.
 *
 * The model may *propose* a tool call; this module decides whether it runs.
 * Every call passes through the same ordered gates, and each gate's outcome is
 * written to an audit record that is returned to the caller and persisted:
 *
 *   1. KNOWN        the tool exists in the registry
 *   2. SCHEMA       the arguments validate against the tool's JSON schema
 *   3. AUTHORISED   the calling user is allowed to run this tool
 *   4. CONFIRMED    a sensitive tool needs an explicit, per-call confirmation
 *   5. EXECUTED     run with a hard timeout; a timeout is a failure, not a hang
 *   6. RECOVERED    a transient failure is retried once, then reported honestly
 *
 * Nothing here trusts the model. A tool the model invents is refused at gate 1;
 * arguments it hallucinates are refused at gate 2; a sensitive action it tries
 * to take on the user's behalf is refused at gate 4 until the user confirms.
 */

import crypto from 'crypto';
import type { ToolSpec, ToolExecutionResult } from '../types.js';

export type ToolGate =
  | 'known'
  | 'schema'
  | 'authorised'
  | 'confirmed'
  | 'executed'
  | 'recovered';

export interface ToolCallAudit {
  id: string;
  at: string;
  ownerId: string;
  tool: string;
  /** Arguments after redaction — never the raw secret-bearing payload. */
  arguments: Record<string, any>;
  gates: Array<{ gate: ToolGate; ok: boolean; detail?: string }>;
  outcome: 'executed' | 'refused' | 'failed' | 'needs_confirmation';
  error?: string;
  durationMs: number;
}

export interface ToolCallRequest {
  tool: string;
  arguments: Record<string, any>;
  /** Set by the client after the user approves a sensitive action. */
  confirmed?: boolean;
}

export interface ToolCallContext {
  ownerId: string;
  isDeveloper: boolean;
  /** Tools this user may run. Defaults to every non-developer tool. */
  allowedTools?: Set<string>;
  /** Per-call timeout in ms. */
  timeoutMs?: number;
}

export interface ToolCallOutcome {
  ok: boolean;
  status: 'executed' | 'refused' | 'failed' | 'needs_confirmation';
  tool: string;
  result?: ToolExecutionResult;
  /** Present when status is needs_confirmation. */
  confirmation?: { prompt: string; risk: string };
  error?: string;
  audit: ToolCallAudit;
}

/** Tools whose effect is not trivially reversible and need explicit consent. */
const SENSITIVE_TOOLS = new Set<string>([
  'RUN_COMMAND',
  'WRITE_FILE',
  'DELETE_FILE',
  'SELF_MODIFY',
  'DEPLOY',
  'PUBLISH',
]);

/** Keys whose values must never be written to an audit record. */
const SECRET_KEY_PATTERN = /(api[_-]?key|token|secret|password|passwd|authorization|bearer|cookie|credential|private[_-]?key)/i;

export function redactArguments(value: any, depth = 0): any {
  if (depth > 6) return '[depth-limit]';
  if (value == null) return value;
  if (typeof value === 'string') {
    // Redact anything that looks like a bearer token or a long opaque secret.
    return value
      .replace(/(sk-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9]{8,}|hf_[A-Za-z0-9]{8,}|nvapi-[A-Za-z0-9_-]{8,}|AQ\.[A-Za-z0-9_-]{8,})/g, '***')
      .slice(0, 4000);
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactArguments(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_PATTERN.test(k) ? '***' : redactArguments(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Minimal JSON-schema validator for the subset the tool specs use:
 * type, required, properties, enum, and primitive types. It is deliberately
 * strict about `required` and `type` because those are the two mistakes a model
 * actually makes.
 */
export function validateAgainstSchema(
  schema: any,
  args: any,
): { ok: boolean; error?: string } {
  if (!schema || typeof schema !== 'object') return { ok: true };
  if (schema.type === 'object') {
    if (args == null || typeof args !== 'object' || Array.isArray(args)) {
      return { ok: false, error: 'arguments must be an object' };
    }
    for (const key of schema.required ?? []) {
      if (!(key in args) || args[key] === undefined || args[key] === null) {
        return { ok: false, error: `missing required argument "${key}"` };
      }
    }
    for (const [key, propSchema] of Object.entries<any>(schema.properties ?? {})) {
      if (!(key in args) || args[key] === undefined) continue;
      const v = args[key];
      const t = propSchema?.type;
      if (t === 'string' && typeof v !== 'string') return { ok: false, error: `argument "${key}" must be a string` };
      if (t === 'number' && typeof v !== 'number') return { ok: false, error: `argument "${key}" must be a number` };
      if (t === 'boolean' && typeof v !== 'boolean') return { ok: false, error: `argument "${key}" must be a boolean` };
      if (t === 'array' && !Array.isArray(v)) return { ok: false, error: `argument "${key}" must be an array` };
      if (t === 'object' && (typeof v !== 'object' || Array.isArray(v) || v === null)) {
        return { ok: false, error: `argument "${key}" must be an object` };
      }
      if (Array.isArray(propSchema?.enum) && !propSchema.enum.includes(v)) {
        return { ok: false, error: `argument "${key}" must be one of: ${propSchema.enum.join(', ')}` };
      }
    }
  }
  return { ok: true };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error(`${label} timed out after ${ms}ms`), { code: 'TOOL_TIMEOUT' })), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export interface ToolGatewayDeps {
  /** Look up a tool spec by name. */
  getSpec(name: string): ToolSpec | undefined;
  /** Execute a validated tool call. */
  execute(name: string, args: Record<string, any>, ctx: { isDeveloperAuth: boolean; ownerId: string }): Promise<ToolExecutionResult>;
  /** Persist an audit record (best-effort; never blocks the result). */
  recordAudit?(audit: ToolCallAudit): Promise<void> | void;
}

export class ToolCallGateway {
  constructor(private deps: ToolGatewayDeps) {}

  async call(request: ToolCallRequest, ctx: ToolCallContext): Promise<ToolCallOutcome> {
    const started = Date.now();
    const audit: ToolCallAudit = {
      id: `tool_${crypto.randomUUID()}`,
      at: new Date().toISOString(),
      ownerId: ctx.ownerId,
      tool: String(request.tool || ''),
      arguments: redactArguments(request.arguments ?? {}),
      gates: [],
      outcome: 'failed',
      durationMs: 0,
    };
    const finish = async (outcome: ToolCallOutcome): Promise<ToolCallOutcome> => {
      audit.durationMs = Date.now() - started;
      audit.outcome = outcome.status;
      if (outcome.error) audit.error = outcome.error;
      try { await this.deps.recordAudit?.(audit); } catch { /* audit must not fail the call */ }
      return { ...outcome, audit };
    };

    // Gate 1 — known.
    const spec = this.deps.getSpec(audit.tool);
    if (!spec) {
      audit.gates.push({ gate: 'known', ok: false, detail: 'no such tool' });
      return finish({ ok: false, status: 'refused', tool: audit.tool, error: `Unknown tool "${audit.tool}".`, audit });
    }
    audit.gates.push({ gate: 'known', ok: true });

    // Gate 2 — schema.
    const schemaCheck = validateAgainstSchema(spec.inputSchema, request.arguments ?? {});
    if (!schemaCheck.ok) {
      audit.gates.push({ gate: 'schema', ok: false, detail: schemaCheck.error });
      return finish({ ok: false, status: 'refused', tool: audit.tool, error: `Invalid arguments: ${schemaCheck.error}`, audit });
    }
    audit.gates.push({ gate: 'schema', ok: true });

    // Gate 3 — authorised.
    const allowed = ctx.allowedTools ? ctx.allowedTools.has(audit.tool) : true;
    if (!allowed) {
      audit.gates.push({ gate: 'authorised', ok: false, detail: 'not in the caller\'s allowlist' });
      return finish({ ok: false, status: 'refused', tool: audit.tool, error: `You are not authorised to run "${audit.tool}".`, audit });
    }
    if (spec.requiresDeveloperAuth && !ctx.isDeveloper) {
      audit.gates.push({ gate: 'authorised', ok: false, detail: 'developer passkey required' });
      return finish({ ok: false, status: 'refused', tool: audit.tool, error: `"${audit.tool}" requires the developer passkey.`, audit });
    }
    audit.gates.push({ gate: 'authorised', ok: true });

    // Gate 4 — confirmation for sensitive tools.
    if (SENSITIVE_TOOLS.has(audit.tool) && !request.confirmed) {
      audit.gates.push({ gate: 'confirmed', ok: false, detail: 'awaiting user confirmation' });
      return finish({
        ok: false,
        status: 'needs_confirmation',
        tool: audit.tool,
        confirmation: {
          prompt: `RARE wants to run "${audit.tool}" (${spec.risk} risk). Approve this action?`,
          risk: spec.risk,
        },
        audit,
      });
    }
    audit.gates.push({ gate: 'confirmed', ok: true });

    // Gate 5 — execute with a hard timeout, one retry on a transient failure.
    const timeoutMs = ctx.timeoutMs ?? 30_000;
    let lastError: any;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const result = await withTimeout(
          this.deps.execute(audit.tool, request.arguments ?? {}, { isDeveloperAuth: ctx.isDeveloper, ownerId: ctx.ownerId }),
          timeoutMs,
          `Tool "${audit.tool}"`,
        );
        audit.gates.push({ gate: 'executed', ok: result.success, detail: result.success ? undefined : result.error });
        if (result.success) {
          return finish({ ok: true, status: 'executed', tool: audit.tool, result, audit });
        }
        // A tool that ran and reported failure is a real failure — do not retry
        // a deterministic error, only a thrown/transient one.
        return finish({ ok: false, status: 'failed', tool: audit.tool, result, error: result.error, audit });
      } catch (err: any) {
        lastError = err;
        const transient = err?.code === 'TOOL_TIMEOUT' || /ECONNRESET|ETIMEDOUT|EAI_AGAIN/.test(String(err?.code || err?.message || ''));
        if (attempt === 1 && transient) {
          audit.gates.push({ gate: 'recovered', ok: false, detail: `attempt 1 failed (${err?.message}); retrying once` });
          continue;
        }
        break;
      }
    }
    audit.gates.push({ gate: 'executed', ok: false, detail: lastError?.message });
    return finish({ ok: false, status: 'failed', tool: audit.tool, error: lastError?.message || 'Tool execution failed.', audit });
  }
}
