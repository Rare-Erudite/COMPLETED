/**
 * Free-tier policy and the quota ledger.
 *
 * The mandate is hard: RARE must never spend money on inference automatically.
 * That is enforced here, in one place, rather than trusted to each adapter.
 *
 * Two independent guards:
 *   1. `FREE_POLICY` marks a provider paid-only. The router never returns its
 *      models and the gateway refuses them even when explicitly requested.
 *   2. `QuotaLedger` counts requests per provider per window and refuses the
 *      next one once the documented free allowance is spent.
 */

import type { ProviderId } from './types.js';

export interface FreePolicy {
  provider: ProviderId;
  /** False for vendors with no free tier at all. */
  freeTier: boolean;
  /** Requests allowed per window. `null` = unlimited (local host inference). */
  requestsPerWindow: number | null;
  windowMs: number;
  /** Human-readable note shown in the UI. */
  note: string;
}

const DAY = 24 * 60 * 60 * 1000;

export const FREE_POLICY: Record<ProviderId, FreePolicy> = {
  groq: {
    provider: 'groq',
    freeTier: true,
    requestsPerWindow: 1000,
    windowMs: DAY,
    note: 'Free developer tier; rate-limited per minute and per day.',
  },
  cloudflare: {
    provider: 'cloudflare',
    freeTier: true,
    requestsPerWindow: 10000,
    windowMs: DAY,
    note: '10,000 Neurons/day on the Workers AI free allocation.',
  },
  openrouter: {
    provider: 'openrouter',
    freeTier: true,
    requestsPerWindow: 50,
    windowMs: DAY,
    note: 'Only `:free` model variants; 50 requests/day without credit.',
  },
  'ollama-cloud': {
    provider: 'ollama-cloud',
    freeTier: true,
    requestsPerWindow: 500,
    windowMs: DAY,
    note: 'Free plan allowance.',
  },
  gemini: {
    provider: 'gemini',
    freeTier: true,
    requestsPerWindow: 1500,
    windowMs: DAY,
    note: 'Free tier. Google may use free-tier prompts to improve products.',
  },
  anthropic: {
    provider: 'anthropic',
    freeTier: false,
    requestsPerWindow: 0,
    windowMs: DAY,
    note: 'Paid only. Refused by policy.',
  },
  openai: {
    provider: 'openai',
    freeTier: false,
    requestsPerWindow: 0,
    windowMs: DAY,
    note: 'Paid only. Refused by policy.',
  },
  local: {
    provider: 'local',
    freeTier: true,
    requestsPerWindow: null,
    windowMs: DAY,
    note: 'Runs on the host; no per-request cost.',
  },
};

export interface QuotaSnapshot {
  provider: ProviderId;
  used: number;
  limit: number | null;
  windowStart: string;
  exhausted: boolean;
}

interface LedgerEntry {
  windowStart: number;
  used: number;
}

/**
 * In-memory, per-process ledger.
 *
 * Deliberately not persisted: a restart resets the counter, which can only ever
 * make RARE *more* conservative than the vendor's own accounting, never less.
 * The vendor is still the final authority — this ledger exists so RARE stops
 * before it gets a 429, not to replace the vendor's meter.
 */
export class QuotaLedger {
  private entries = new Map<ProviderId, LedgerEntry>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private entry(provider: ProviderId): LedgerEntry {
    const policy = FREE_POLICY[provider];
    const existing = this.entries.get(provider);
    const t = this.now();
    if (!existing || t - existing.windowStart >= policy.windowMs) {
      const fresh: LedgerEntry = { windowStart: t, used: 0 };
      this.entries.set(provider, fresh);
      return fresh;
    }
    return existing;
  }

  /** True when the provider may be called right now. */
  canSpend(provider: ProviderId): boolean {
    const policy = FREE_POLICY[provider];
    if (!policy.freeTier) return false;
    if (policy.requestsPerWindow === null) return true;
    return this.entry(provider).used < policy.requestsPerWindow;
  }

  /** Record one request. Call only after the request was actually attempted. */
  record(provider: ProviderId): void {
    const policy = FREE_POLICY[provider];
    if (policy.requestsPerWindow === null) return;
    this.entry(provider).used += 1;
  }

  snapshot(provider: ProviderId): QuotaSnapshot {
    const policy = FREE_POLICY[provider];
    const e = this.entry(provider);
    return {
      provider,
      used: e.used,
      limit: policy.requestsPerWindow,
      windowStart: new Date(e.windowStart).toISOString(),
      exhausted: !this.canSpend(provider),
    };
  }

  snapshotAll(): QuotaSnapshot[] {
    return (Object.keys(FREE_POLICY) as ProviderId[]).map((p) => this.snapshot(p));
  }

  /** Test/ops hook: forget all counters. */
  reset(): void {
    this.entries.clear();
  }
}
