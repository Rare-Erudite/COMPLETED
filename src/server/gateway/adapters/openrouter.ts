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

// Only `:free` variants are ever declared. Verified against the live /models
// endpoint on 2026-11-30: 434 models total, 10 free. The previous
// `meta-llama/llama-3.3-70b-instruct:free` and `qwen/qwen-2.5-72b-instruct:free`
// ids are no longer offered as free variants.
let MODELS: ModelDescriptor[] = [
  {
    id: 'openrouter:nvidia/nemotron-3-ultra-550b-a55b:free',
    provider: 'openrouter',
    vendorModel: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    displayName: 'Nemotron 3 Ultra 550B (OpenRouter free)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 1000000,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
    parametersB: 550,
    structuredOutput: true,
  },
  {
    id: 'openrouter:nvidia/nemotron-3.5-super-vl:free',
    provider: 'openrouter',
    vendorModel: 'nvidia/nemotron-3.5-super-vl:free',
    displayName: 'Nemotron 3.5 Super VL (OpenRouter free)',
    capabilities: ['text', 'vision', 'tools', 'streaming'],
    contextWindow: 1000000,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
    vision: true,
    structuredOutput: true,
  },
  {
    id: 'openrouter:google/gemma-4-31b-it:free',
    provider: 'openrouter',
    vendorModel: 'google/gemma-4-31b-it:free',
    displayName: 'Gemma 4 31B (OpenRouter free)',
    capabilities: ['text', 'vision', 'streaming'],
    contextWindow: 262144,
    freeEligible: true,
    priority: 2,
    licence: 'open-weight',
    licenceName: 'Gemma Terms',
    parametersB: 31,
    vision: true,
  },
  {
    id: 'openrouter:google/gemma-4-26b-a4b-it:free',
    provider: 'openrouter',
    vendorModel: 'google/gemma-4-26b-a4b-it:free',
    displayName: 'Gemma 4 26B A4B (OpenRouter free)',
    capabilities: ['text', 'vision', 'streaming'],
    contextWindow: 262144,
    freeEligible: true,
    priority: 3,
    licence: 'open-weight',
    licenceName: 'Gemma Terms',
    parametersB: 26,
    vision: true,
  },
  {
    id: 'openrouter:nvidia/nemotron-3.5-lightning:free',
    provider: 'openrouter',
    vendorModel: 'nvidia/nemotron-3.5-lightning:free',
    displayName: 'Nemotron 3.5 Lightning (OpenRouter free)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 1000000,
    freeEligible: true,
    priority: 4,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
    structuredOutput: true,
  },
  {
    id: 'openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    provider: 'openrouter',
    vendorModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    displayName: 'Nemotron 3 Nano Omni 30B (OpenRouter free)',
    capabilities: ['text', 'reasoning', 'vision', 'streaming'],
    contextWindow: 256000,
    freeEligible: true,
    priority: 5,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
    parametersB: 30,
    vision: true,
  },
  {
    id: 'openrouter:baidu/ernie-5.5-flash-preview:free',
    provider: 'openrouter',
    vendorModel: 'baidu/ernie-5.5-flash-preview:free',
    displayName: 'ERNIE 5.5 Flash (OpenRouter free)',
    capabilities: ['text', 'streaming'],
    contextWindow: 1024000,
    freeEligible: true,
    priority: 6,
    licence: 'proprietary',
    structuredOutput: true,
  },
  {
    id: 'openrouter:particle-ai/particle-1:free',
    provider: 'openrouter',
    vendorModel: 'particle-ai/particle-1:free',
    displayName: 'Particle 1 (OpenRouter free)',
    capabilities: ['text', 'streaming'],
    contextWindow: 1048576,
    freeEligible: true,
    priority: 7,
    licence: 'proprietary',
  },
  {
    id: 'openrouter:recursive/flint-v1.0:free',
    provider: 'openrouter',
    vendorModel: 'recursive/flint-v1.0:free',
    displayName: 'Flint v1.0 (OpenRouter free)',
    capabilities: ['text', 'streaming'],
    contextWindow: 262144,
    freeEligible: true,
    priority: 8,
    licence: 'proprietary',
  },
  {
    id: 'openrouter:liquid/lfm-3-1.7b:free',
    provider: 'openrouter',
    vendorModel: 'liquid/lfm-3-1.7b:free',
    displayName: 'LFM 3 1.7B (OpenRouter free)',
    capabilities: ['text', 'streaming'],
    contextWindow: 262144,
    freeEligible: true,
    priority: 9,
    licence: 'open-weight',
    licenceName: 'LFM Open License',
    parametersB: 1.7,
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

  /**
   * Refresh from OpenRouter's live `/models` endpoint.
   *
   * CRITICAL: only `:free` variants are ever kept. This is the zero-cost guard
   * for OpenRouter — a paid variant can never enter the catalogue, so the router
   * cannot select one even if the account has credit.
   */
  async discoverModels(): Promise<void> {
    const live = await this.base.fetchModelIds();
    if (!live || live.length === 0) return;
    const freeLive = live.filter((id) => id.endsWith(':free'));
    if (freeLive.length === 0) return;
    const liveSet = new Set(freeLive);
    const kept = MODELS.filter((m) => liveSet.has(m.vendorModel));
    const known = new Set(kept.map((m) => m.vendorModel));
    let priority = kept.length;
    for (const id of freeLive) {
      if (known.has(id)) continue;
      kept.push({
        id: `openrouter:${id}`,
        provider: 'openrouter',
        vendorModel: id,
        displayName: `${id.replace(':free', '')} (OpenRouter free)`,
        capabilities: ['text', 'streaming'],
        contextWindow: 131072,
        freeEligible: true,
        priority: priority++,
        licence: 'open-weight',
      });
    }
    if (kept.length > 0) MODELS = kept;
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
