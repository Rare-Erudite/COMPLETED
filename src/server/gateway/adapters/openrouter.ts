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

const MODELS: ModelDescriptor[] = [
  {
    id: 'openrouter:meta-llama/llama-3.3-70b-instruct:free',
    provider: 'openrouter',
    vendorModel: 'meta-llama/llama-3.3-70b-instruct:free',
    displayName: 'Llama 3.3 70B (OpenRouter free)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Llama 3.3 Community',
    parametersB: 70,
  },
  {
    id: 'openrouter:qwen/qwen-2.5-72b-instruct:free',
    provider: 'openrouter',
    vendorModel: 'qwen/qwen-2.5-72b-instruct:free',
    displayName: 'Qwen 2.5 72B (OpenRouter free)',
    capabilities: ['text', 'streaming'],
    contextWindow: 32768,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 72,
  },
  {
    id: 'openrouter:google/gemma-3-27b-it:free',
    provider: 'openrouter',
    vendorModel: 'google/gemma-3-27b-it:free',
    displayName: 'Gemma 3 27B (OpenRouter free)',
    capabilities: ['text', 'vision', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 2,
    licence: 'open-weight',
    licenceName: 'Gemma Terms',
    parametersB: 27,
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
