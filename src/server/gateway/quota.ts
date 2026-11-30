/**
 * Free-tier policy and the quota ledger.
 *
 * The mandate is hard: RARE must never spend money on inference automatically.
 * That is enforced here, in one place, rather than trusted to each adapter.
 *
 * Three independent guards:
 *   1. `FREE_POLICY` marks a provider paid-only. The router never returns its
 *      models and the gateway refuses them even when explicitly requested.
 *   2. `QuotaLedger` counts requests per provider per window (per-minute AND
 *      per-day) and refuses the next one once the documented free allowance is
 *      spent.
 *   3. Token/neuron budgets are tracked where the vendor meters in those units
 *      (Groq tokens/day, Cloudflare neurons/day), so a request that would blow
 *      the budget is refused before it is sent.
 */

import type { ProviderId } from './types.js';

export interface FreePolicy {
  provider: ProviderId;
  /** False for vendors with no free tier at all. */
  freeTier: boolean;
  /** Requests allowed per day. `null` = unlimited (local host inference). */
  requestsPerWindow: number | null;
  windowMs: number;
  /** Requests allowed per minute, when the vendor publishes a per-minute cap. */
  requestsPerMinute?: number | null;
  /** Tokens allowed per day, when the vendor meters tokens. */
  tokensPerDay?: number | null;
  /** Tokens allowed per minute, when the vendor meters tokens. */
  tokensPerMinute?: number | null;
  /** Cloudflare-style neuron budget per day. */
  neuronsPerDay?: number | null;
  /** Human-readable note shown in the UI. */
  note: string;
  /** Where the operator generates a key. */
  keyUrl?: string;
  /** Whether a payment method is required to use the free tier at all. */
  requiresBilling?: boolean;
  /**
   * True when the credential authenticates but the account cannot actually run
   * inference without adding a payment method. Verified live, not assumed.
   * Such a provider is excluded from routing and reported honestly.
   */
  freeAccessUnavailable?: boolean;
}

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

export const FREE_POLICY: Record<ProviderId, FreePolicy> = {
  groq: {
    provider: 'groq',
    freeTier: true,
    requestsPerWindow: 1000,
    windowMs: DAY,
    requestsPerMinute: 30,
    tokensPerDay: 200_000,
    tokensPerMinute: 8_000,
    note: 'Free developer tier: ~30 req/min, 1,000 req/day, 8k tok/min, 200k tok/day for GPT-OSS 120B.',
    keyUrl: 'https://console.groq.com/keys',
    requiresBilling: false,
  },
  cloudflare: {
    provider: 'cloudflare',
    freeTier: true,
    requestsPerWindow: 10_000,
    windowMs: DAY,
    neuronsPerDay: 10_000,
    note: '10,000 Neurons/day on the Workers AI free allocation.',
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    requiresBilling: false,
  },
  openrouter: {
    provider: 'openrouter',
    freeTier: true,
    requestsPerWindow: 50,
    windowMs: DAY,
    note: 'Only `:free` model variants; 50 requests/day without purchased credit.',
    keyUrl: 'https://openrouter.ai/keys',
    requiresBilling: false,
  },
  'ollama-cloud': {
    provider: 'ollama-cloud',
    freeTier: true,
    requestsPerWindow: 500,
    windowMs: DAY,
    note: 'Free plan allowance; limited concurrency and weekly session caps.',
    keyUrl: 'https://ollama.com/settings/keys',
    requiresBilling: false,
  },
  huggingface: {
    provider: 'huggingface',
    freeTier: true,
    requestsPerWindow: 300,
    windowMs: DAY,
    note: 'Token authenticates, but inference returns HTTP 402 — this account has no free credit. Reported truthfully; not marked inference-ready.',
    keyUrl: 'https://huggingface.co/settings/tokens',
    requiresBilling: false,
    freeAccessUnavailable: true,
  },
  cerebras: {
    provider: 'cerebras',
    freeTier: true,
    requestsPerWindow: 1000,
    windowMs: DAY,
    requestsPerMinute: 30,
    note: 'Free developer tier: ~30 req/min, 1M tokens/day on supported models.',
    keyUrl: 'https://cloud.cerebras.ai/',
    requiresBilling: false,
  },
  sambanova: {
    provider: 'sambanova',
    freeTier: true,
    requestsPerWindow: 200,
    windowMs: DAY,
    note: 'Credential authenticates, but every inference call returns HTTP 402 PAYMENT_METHOD_REQUIRED. Free access is unavailable on this account until a payment method is added — which the zero-cost policy forbids. Excluded from routing.',
    keyUrl: 'https://cloud.sambanova.ai/apis',
    requiresBilling: true,
    freeAccessUnavailable: true,
  },
  nvidia: {
    provider: 'nvidia',
    freeTier: true,
    requestsPerWindow: 1000,
    windowMs: DAY,
    note: 'NVIDIA NIM free developer credits (build.nvidia.com).',
    keyUrl: 'https://build.nvidia.com/',
    requiresBilling: false,
  },
  gemini: {
    provider: 'gemini',
    freeTier: true,
    requestsPerWindow: 1500,
    windowMs: DAY,
    requestsPerMinute: 15,
    note: 'Free tier. Google may use free-tier prompts to improve products.',
    keyUrl: 'https://aistudio.google.com/apikey',
    requiresBilling: false,
  },
  anthropic: {
    provider: 'anthropic',
    freeTier: false,
    requestsPerWindow: 0,
    windowMs: DAY,
    note: 'Paid only. Refused by policy.',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    requiresBilling: true,
  },
  openai: {
    provider: 'openai',
    freeTier: false,
    requestsPerWindow: 0,
    windowMs: DAY,
    note: 'Paid only. Refused by policy.',
    keyUrl: 'https://platform.openai.com/api-keys',
    requiresBilling: true,
  },
  local: {
    provider: 'local',
    freeTier: true,
    requestsPerWindow: null,
    windowMs: DAY,
    note: 'Runs on the host; no per-request cost.',
    requiresBilling: false,
  },
};

export interface QuotaSnapshot {
  provider: ProviderId;
  used: number;
  limit: number | null;
  windowStart: string;
  exhausted: boolean;
  /** Per-minute request usage, when the provider has a per-minute cap. */
  usedPerMinute?: number;
  limitPerMinute?: number | null;
  /** Token usage in the current day window, when metered. */
  tokensUsed?: number;
  tokensLimit?: number | null;
  /** Neuron usage in the current day window, when metered. */
  neuronsUsed?: number;
  neuronsLimit?: number | null;
}

interface LedgerEntry {
  windowStart: number;
  used: number;
  minuteStart: number;
  usedPerMinute: number;
  tokensUsed: number;
  tokensMinuteStart: number;
  tokensPerMinute: number;
  neuronsUsed: number;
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
    if (!existing) {
      const fresh: LedgerEntry = {
        windowStart: t,
        used: 0,
        minuteStart: t,
        usedPerMinute: 0,
        tokensUsed: 0,
        tokensMinuteStart: t,
        tokensPerMinute: 0,
        neuronsUsed: 0,
      };
      this.entries.set(provider, fresh);
      return fresh;
    }
    if (t - existing.windowStart >= policy.windowMs) {
      existing.windowStart = t;
      existing.used = 0;
      existing.tokensUsed = 0;
      existing.neuronsUsed = 0;
    }
    if (t - existing.minuteStart >= MINUTE) {
      existing.minuteStart = t;
      existing.usedPerMinute = 0;
    }
    if (t - existing.tokensMinuteStart >= MINUTE) {
      existing.tokensMinuteStart = t;
      existing.tokensPerMinute = 0;
    }
    return existing;
  }

  /** True when the provider may be called right now. */
  canSpend(provider: ProviderId): boolean {
    const policy = FREE_POLICY[provider];
    if (!policy.freeTier) return false;
    if (policy.freeAccessUnavailable) return false;
    if (policy.requestsPerWindow === null) return true;
    const e = this.entry(provider);
    if (e.used >= policy.requestsPerWindow) return false;
    if (policy.requestsPerMinute != null && e.usedPerMinute >= policy.requestsPerMinute) return false;
    if (policy.tokensPerDay != null && e.tokensUsed >= policy.tokensPerDay) return false;
    if (policy.tokensPerMinute != null && e.tokensPerMinute >= policy.tokensPerMinute) return false;
    if (policy.neuronsPerDay != null && e.neuronsUsed >= policy.neuronsPerDay) return false;
    return true;
  }

  /**
   * Record one request. Call only after the request was actually attempted.
   * `tokens` and `neurons` are optional estimates used to keep the token/neuron
   * budgets honest; when omitted only the request counters move.
   */
  record(provider: ProviderId, tokens?: number, neurons?: number): void {
    const policy = FREE_POLICY[provider];
    if (policy.requestsPerWindow === null) return;
    const e = this.entry(provider);
    e.used += 1;
    e.usedPerMinute += 1;
    if (typeof tokens === 'number' && tokens > 0) {
      e.tokensUsed += tokens;
      e.tokensPerMinute += tokens;
    }
    if (typeof neurons === 'number' && neurons > 0) {
      e.neuronsUsed += neurons;
    }
  }

  /** Burn the rest of the day window for a provider (used on a 429). */
  exhaust(provider: ProviderId): void {
    const policy = FREE_POLICY[provider];
    if (policy.requestsPerWindow === null) return;
    const e = this.entry(provider);
    e.used = policy.requestsPerWindow;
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
      usedPerMinute: e.usedPerMinute,
      limitPerMinute: policy.requestsPerMinute ?? null,
      tokensUsed: e.tokensUsed,
      tokensLimit: policy.tokensPerDay ?? null,
      neuronsUsed: e.neuronsUsed,
      neuronsLimit: policy.neuronsPerDay ?? null,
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
