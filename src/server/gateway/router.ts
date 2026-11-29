/**
 * Routing: turn a request into an ordered list of free-eligible models.
 *
 * The router is pure — it takes the model catalogue and the set of providers
 * that are currently usable, and returns a plan. It never calls a provider and
 * never returns a paid model.
 */

import type { Capability, GatewayRequest, ModelDescriptor, ProviderId } from './types.js';
import { FREE_POLICY } from './quota.js';

/** Declared priority of providers when several can serve the same task. */
export const PROVIDER_PRIORITY: ProviderId[] = [
  'groq',
  'cloudflare',
  'openrouter',
  'ollama-cloud',
  'gemini',
  'local',
  // Paid providers are listed last and are filtered out by `isFreeEligible`.
  'anthropic',
  'openai',
];

export function isFreeEligible(model: ModelDescriptor): boolean {
  return model.freeEligible && FREE_POLICY[model.provider].freeTier;
}

function capabilitiesForTask(task: GatewayRequest['task']): Capability[] {
  switch (task) {
    case 'reasoning':
      return ['reasoning'];
    case 'vision':
      return ['vision'];
    case 'tools':
      return ['tools'];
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
}

export function planRoute({ request, catalogue, usableProviders }: RouteInput): RoutePlan {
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
      const rest = rank(free.filter((m) => m.id !== exact.id), usableProviders);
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

  const chain = rank(pool, usableProviders);
  return {
    chain,
    reason:
      matching.length > 0
        ? `Task "${request.task ?? 'chat'}" routed to ${wanted.join('+')} models.`
        : `No model declares ${wanted.join('+')}; falling back to all free text models.`,
  };
}

/**
 * Order models: provider priority first, then the model's own priority, then
 * whether the provider is currently usable (usable ones first).
 */
function rank(models: ModelDescriptor[], usable: Set<ProviderId>): ModelDescriptor[] {
  return [...models].sort((a, b) => {
    const pa = PROVIDER_PRIORITY.indexOf(a.provider);
    const pb = PROVIDER_PRIORITY.indexOf(b.provider);
    if (pa !== pb) return pa - pb;
    if (a.priority !== b.priority) return a.priority - b.priority;
    const ua = usable.has(a.provider) ? 0 : 1;
    const ub = usable.has(b.provider) ? 0 : 1;
    return ua - ub;
  });
}
