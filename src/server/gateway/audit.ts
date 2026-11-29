/**
 * Per-request audit trail with secret redaction.
 *
 * Every attempt the gateway makes is recorded — including the ones that failed —
 * so "which model answered" is always answerable after the fact. Records are
 * kept in a bounded ring buffer in memory; nothing is written to disk and no
 * prompt text is stored, only metadata.
 */

import type { AttemptRecord, ProviderId } from './types.js';

export interface AuditEntry {
  requestId: string;
  at: string;
  task: string;
  requestedModel?: string;
  answeredBy?: string;
  provider?: ProviderId;
  attempts: AttemptRecord[];
  totalLatencyMs: number;
  outcome: 'ok' | 'failed' | 'refused';
  error?: string;
}

/**
 * Redact anything that looks like a credential.
 *
 * Adapters are supposed to keep secrets out of error messages, but a vendor can
 * echo a key back in a 401 body, and a stack trace can carry a URL with a query
 * token. This is the last line of defence before a string is logged.
 */
export function redactSecrets(input: string): string {
  if (!input) return input;
  return input
    // Bearer tokens
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]{8,}/gi, '$1[REDACTED]')
    // key=value / token=value in URLs and query strings
    .replace(/((?:api[_-]?key|token|secret|password|authorization)=)[^&\s"']+/gi, '$1[REDACTED]')
    // Vendor-shaped keys: gsk_..., sk-..., AIza..., cf_..., hf_...
    .replace(/\b(gsk_|sk-|AIza|cf_|hf_|xoxb-)[A-Za-z0-9._\-]{8,}/g, '[REDACTED]')
    // Long opaque hex/base64 blobs (32+ chars) that are almost always keys
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '[REDACTED]');
}

const MAX_ENTRIES = 500;

export class AuditLog {
  private entries: AuditEntry[] = [];

  record(entry: AuditEntry): void {
    const safe: AuditEntry = {
      ...entry,
      error: entry.error ? redactSecrets(entry.error) : undefined,
      attempts: entry.attempts.map((a) => ({
        ...a,
        error: a.error ? redactSecrets(a.error) : undefined,
      })),
    };
    this.entries.push(safe);
    if (this.entries.length > MAX_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    }
  }

  /** Most recent first. */
  recent(limit = 50): AuditEntry[] {
    return this.entries.slice(-limit).reverse();
  }

  find(requestId: string): AuditEntry | undefined {
    return this.entries.find((e) => e.requestId === requestId);
  }

  clear(): void {
    this.entries = [];
  }
}
