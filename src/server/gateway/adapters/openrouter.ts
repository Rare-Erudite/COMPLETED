/**
 * OpenRouter — free `:free` model variants only.
 *
 * OpenRouter's paid models are reachable with the same key, so the free
 * restriction is enforced by only ever declaring `:free` variants here. A paid
 * variant is never in the catalogue, so the router cannot pick one.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.OPENROUTER_BASE_URL?.trim() || 'https://openrouter.ai/api/v1';

/*
 * Curated `:free` ids, re-verified 2026-12-04 against `GET /api/v1/models`
 * and a real completion on this account.
 *
 *   REMOVED  meta-llama/llama-3.3-70b-instruct:free -> 404 "unavailable for free"
 *   REMOVED  qwen/qwen-2.5-72b-instruct:free         -> not in the free catalogue
 *   REMOVED  google/gemma-3-27b-it:free              -> not in the free catalogue
 *
 * `nvidia/nemotron-3.5-lightning:free` answered 200 with a real completion.
 * The Gemma 4 free variant is listed second because it was rate-limited (429)
 * upstream at probe time; it is still a genuine free model and is retried.
 */
const MODELS: ModelDescriptor[] = [
  {
    id: 'openrouter:nvidia/nemotron-3.5-lightning:free',
    provider: 'openrouter',
    vendorModel: 'nvidia/nemotron-3.5-lightning:free',
    displayName: 'Nemotron 3.5 Lightning (OpenRouter free)',
    capabilities: ['text', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
  },
  {
    id: 'openrouter:google/gemma-4-31b-it:free',
    provider: 'openrouter',
    vendorModel: 'google/gemma-4-31b-it:free',
    displayName: 'Gemma 4 31B (OpenRouter free)',
    capabilities: ['text', 'vision', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Gemma Terms',
    parametersB: 31,
    vision: true,
  },
];

export class OpenRouterAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'openrouter';
  readonly displayName = 'OpenRouter';
  readonly requiredEnv = ['OPENROUTER_API_KEY'];
  private base: OpenAICompatibleBase;

  constructor() {
    this.base = new OpenAICompatibleBase({
      id: 'openrouter',
      displayName: 'OpenRouter',
      baseUrl: BASE_URL,
      apiKey: process.env.OPENROUTER_API_KEY?.trim() ?? '',
      requiredEnv: ['OPENROUTER_API_KEY'],
      extraHeaders: {
        // OpenRouter asks for attribution headers; harmless when unset.
        'HTTP-Referer': process.env.RARE_PUBLIC_URL?.trim() || 'https://rare-erudite.com',
        'X-Title': 'RARE',
      },
    });
  }

  isConfigured(): boolean {
    return !isPlaceholder(process.env.OPENROUTER_API_KEY);
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
  }

  complete(model: ModelDescriptor, req: any) {
    return this.base.complete(model, req);
  }

  stream(model: ModelDescriptor, req: any, onDelta: (d: string) => void) {
    return this.base.stream(model, req, onDelta);
  }

  healthCheck() {
    return this.base.healthCheck();
  }
}
