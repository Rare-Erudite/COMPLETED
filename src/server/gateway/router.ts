/**
 * Routing: turn a request into an ordered list of free-eligible models.
 *
 * The router is pure — it takes the model catalogue, the set of providers that
 * are currently usable, and optional health/latency signals, and returns a
 * plan. It never calls a provider and never returns a paid model.
 *
 * Ranking, in order of precedence:
 *   1. Provider priority (Groq first — it hosts the primary GPT-OSS 120B).
 *   2. Capability match (a vision request never lands on a text-only model).
 *   3. Provider health (a provider that just failed auth or is unreachable sinks).
 *   4. Observed latency (faster providers win ties).
 *   5. The model's own declared priority.
 */

import type { Capability, GatewayRequest, ModelDescriptor, ProviderId } from './types.js';
import { FREE_POLICY } from './quota.js';

/** Declared priority of providers when several can serve the same task. */
export const PROVIDER_PRIORITY: ProviderId[] = [
  'groq',
  'cerebras',
  'cloudflare',
  'sambanova',
  'nvidia',
  'openrouter',
  'huggingface',
  'ollama-cloud',
  'gemini',
  'local',
  // Paid providers are listed last and are filtered out by `isFreeEligible`.
  'anthropic',
  'openai',
];

/**
 * True when a model may be sent a request at all.
 *
 * This is the zero-cost gate, and it must fail closed. Three things have to
 * hold, and the third was missing until now:
 *
 *   1. the model itself is marked free-eligible;
 *   2. its provider has a free tier at all (OpenAI/Anthropic do not);
 *   3. the provider's free access is actually usable — a provider whose
 *      credential authenticates but whose account returns 402 (SambaNova,
 *      Hugging Face) is NOT free-eligible, however open-weight its models are.
 *
 * Without (3) the catalogue counted 42 "free-eligible" models while only 23
 * could be routed, and the two 402 providers' models were advertised as
 * available. An open-weight licence does not prove a hosted endpoint is free.
 */
export function isFreeEligible(model: ModelDescriptor): boolean {
  const policy = FREE_POLICY[model.provider];
  if (!policy) return false;
  if (!model.freeEligible) return false;
  if (!policy.freeTier) return false;
  if (policy.freeAccessUnavailable) return false;
  return true;
}

function capabilitiesForTask(task: GatewayRequest['task']): Capability[] {
  switch (task) {
    case 'reasoning':
      return ['reasoning'];
    case 'vision':
      return ['vision'];
    case 'tools':
      return ['tools'];
    case 'coding':
      return ['text'];
    case 'summarise':
      return ['text'];
    case 'chat':
    default:
      return ['text'];
  }
}

export interface RoutePlan {
  /** Ordered models to try. Empty means nothing free can serve this request. */
  chain: ModelDescriptor[];
  /** Why the chain looks the way it does — surfaced in the audit log. */
  reason: string;
  /** Set when an explicitly requested model was refused. */
  refusedModel?: string;
}

export interface RouteInput {
  request: GatewayRequest;
  /** Every model the gateway knows about. */
  catalogue: ModelDescriptor[];
  /** Providers that are configured and not quota-exhausted. */
  usableProviders: Set<ProviderId>;
  /** Providers whose last probe/call failed (auth, unreachable). */
  unhealthyProviders?: Set<ProviderId>;
  /** Rolling average latency per provider, in ms. */
  latencyByProvider?: Map<ProviderId, number>;
}

export function planRoute({
  request,
  catalogue,
  usableProviders,
  unhealthyProviders,
  latencyByProvider,
}: RouteInput): RoutePlan {
  const free = catalogue.filter(isFreeEligible);

  // 1. Explicit model selection. Honoured only when it is free-eligible.
  if (request.model) {
    const exact = catalogue.find((m) => m.id === request.model);
    if (exact && !isFreeEligible(exact)) {
      return {
        chain: [],
        reason: `Requested model "${request.model}" is paid-only; refused by policy.`,
        refusedModel: request.model,
      };
    }
    if (exact) {
      const rest = rank(
        free.filter((m) => m.id !== exact.id),
        usableProviders,
        unhealthyProviders,
        latencyByProvider,
      );
      return {
        chain: [exact, ...rest],
        reason: `Explicit selection "${exact.id}" first, then free fallbacks.`,
      };
    }
    // Unknown id: fall through to task routing rather than failing the request.
  }

  // 2. Task/capability routing.
  const wanted = capabilitiesForTask(request.task);
  const matching = free.filter((m) => wanted.every((c) => m.capabilities.includes(c)));
  const pool = matching.length > 0 ? matching : free;

  const chain = rank(pool, usableProviders, unhealthyProviders, latencyByProvider);
  return {
    chain,
    reason:
      matching.length > 0
        ? `Task "${request.task ?? 'chat'}" routed to ${wanted.join('+')} models.`
        : `No model declares ${wanted.join('+')}; falling back to all free text models.`,
  };
}

/**
 * Order models: provider priority first, then capability fit, then health,
 * then observed latency, then the model's own priority.
 */
function rank(
  models: ModelDescriptor[],
  usable: Set<ProviderId>,
  unhealthy?: Set<ProviderId>,
  latency?: Map<ProviderId, number>,
): ModelDescriptor[] {
  return [...models].sort((a, b) => {
    // Health first: a provider known to be failing must never be preferred over
    // a healthy one, even if it has a higher declared priority. This is what
    // makes failover actually fail over instead of retrying a dead provider.
    const ha = unhealthy?.has(a.provider) ? 1 : 0;
    const hb = unhealthy?.has(b.provider) ? 1 : 0;
    if (ha !== hb) return ha - hb;

    const pa = PROVIDER_PRIORITY.indexOf(a.provider);
    const pb = PROVIDER_PRIORITY.indexOf(b.provider);
    if (pa !== pb) return pa - pb;

    // Usable (configured + inside quota) before unusable.
    const ua = usable.has(a.provider) ? 0 : 1;
    const ub = usable.has(b.provider) ? 0 : 1;
    if (ua !== ub) return ua - ub;

    // Observed latency: faster first, but only when both have a measurement.
    const la = latency?.get(a.provider);
    const lb = latency?.get(b.provider);
    if (la != null && lb != null && Math.abs(la - lb) > 250) return la - lb;

    if (a.priority !== b.priority) return a.priority - b.priority;
    return 0;
  });
}
