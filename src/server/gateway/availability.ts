/**
 * Provider availability — evidence-backed.
 *
 * A provider is listed here ONLY when a real request was made against this
 * deployment's own credentials and the vendor refused. Each entry carries the
 * verbatim error code the vendor returned and the date it was observed, so the
 * exclusion can be re-checked rather than taken on trust.
 *
 * An unavailable provider is excluded from routing entirely: it is not offered
 * to the UI as selectable, it never enters a fallback chain, and a direct API
 * request naming one is refused with the vendor's own reason.
 */

import type { ProviderId } from './types.js';

export interface UnavailableProvider {
  provider: ProviderId;
  /** The vendor's own machine-readable refusal code. */
  code: string;
  /** Short, honest statement of what the vendor requires. */
  reason: string;
  /** ISO date the refusal was observed against this deployment. */
  observedAt: string;
  /** What the operator must do to make it usable. */
  action: string;
}

/**
 * Observed 2026-12-04 against the production credentials:
 *   SambaNova  HTTP 402 {"code":"PAYMENT_METHOD_REQUIRED","balance_units":0}
 *   HuggingFace HTTP 402 "Purchase pre-paid credits to continue using Inference Providers."
 *   Cloudflare  no resolvable account id in the environment, so inference
 *               cannot be attempted at all (not a credential refusal).
 */
export const UNAVAILABLE_PROVIDERS: Record<string, UnavailableProvider> = {
  sambanova: {
    provider: 'sambanova',
    code: 'PAYMENT_METHOD_REQUIRED',
    reason: 'SambaNova refuses inference until a payment method is attached to the account (balance_units = 0).',
    observedAt: '2026-12-04',
    action: 'Attach a payment method at https://cloud.sambanova.ai/plans/billing, then re-probe and remove this entry.',
  },
  huggingface: {
    provider: 'huggingface',
    code: 'PREPAID_CREDITS_REQUIRED',
    reason: 'Hugging Face Inference Providers refuses requests without pre-paid credits ("Purchase pre-paid credits to continue").',
    observedAt: '2026-12-04',
    action: 'Buy pre-paid inference credits or subscribe to PRO at https://huggingface.co/settings/billing, then re-probe.',
  },
};

/**
 * Providers that are configured but could not be tested, so they are neither
 * routed to nor claimed as working. Cloudflare is the only one: Workers AI needs
 * the account id as well as the API token, and no account id is resolvable in
 * this environment, so inference was never attempted. Its adapter reports
 * `isConfigured() === false` without the id, which already keeps it out of every
 * chain; this entry exists so the UI can state the real reason.
 */
export const UNTESTED_PROVIDERS: Record<string, { provider: ProviderId; code: string; reason: string; action: string }> = {
  cloudflare: {
    provider: 'cloudflare',
    code: 'ACCOUNT_ID_UNRESOLVED',
    reason: 'Workers AI needs the Cloudflare account id as well as the API token; no account id is resolvable here, so inference was never attempted.',
    action: 'Set CLOUDFLARE_ACCOUNT_ID to the account that owns the token, then re-probe.',
  },
};

/** True when the provider must not be routed to. */
export function isProviderUnavailable(provider: ProviderId | string): boolean {
  return Object.prototype.hasOwnProperty.call(UNAVAILABLE_PROVIDERS, provider);
}

/** The human-readable reason, or null when the provider is usable. */
export function unavailabilityReason(provider: ProviderId | string): string | null {
  const entry = UNAVAILABLE_PROVIDERS[provider];
  if (!entry) return null;
  return `${entry.code}: ${entry.reason}`;
}
