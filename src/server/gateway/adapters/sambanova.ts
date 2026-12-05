/**
 * SambaNova Cloud — OpenAI-compatible inference.
 *
 * Free developer tier with a daily request cap. Hosts large open-weight models
 * (Llama 3.3 70B, DeepSeek) at high throughput.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.SAMBANOVA_BASE_URL?.trim() || 'https://api.sambanova.ai/v1';

// Verified against the live /models endpoint on 2026-11-30. The previous
// `Meta-Llama-3.3-70B-Instruct` and `Meta-Llama-3.1-8B-Instruct` ids returned
// HTTP 410 model_deprecated.
//
// IMPORTANT: this account currently returns HTTP 402 PAYMENT_METHOD_REQUIRED on
// every inference call. The models are declared so the catalogue is truthful,
// but the provider is classified `free_access_unavailable` until a payment
// method is added — which the zero-cost policy forbids us from doing.
let MODELS: ModelDescriptor[] = [
  {
    id: 'sambanova:gpt-oss-120b',
    provider: 'sambanova',
    vendorModel: 'gpt-oss-120b',
    displayName: 'GPT-OSS 120B (SambaNova)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 117,
    structuredOutput: true,
  },
  {
    id: 'sambanova:GLM-5.3',
    provider: 'sambanova',
    vendorModel: 'GLM-5.3',
    displayName: 'GLM 5.3 (SambaNova)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 1048576,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'MIT',
    structuredOutput: true,
  },
  {
    id: 'sambanova:MiniMax-M3.1-Flash',
    provider: 'sambanova',
    vendorModel: 'MiniMax-M3.1-Flash',
    displayName: 'MiniMax M3.1 Flash (SambaNova)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 1048576,
    freeEligible: true,
    priority: 2,
    licence: 'open-weight',
    licenceName: 'MiniMax License',
    structuredOutput: true,
  },
  {
    id: 'sambanova:gemma-4-31B-it',
    provider: 'sambanova',
    vendorModel: 'gemma-4-31B-it',
    displayName: 'Gemma 4 31B (SambaNova)',
    capabilities: ['text', 'vision', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 3,
    licence: 'open-weight',
    licenceName: 'Gemma Terms',
    parametersB: 31,
    vision: true,
  },
];

export class SambaNovaAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'sambanova';
  readonly displayName = 'SambaNova';
  readonly requiredEnv = ['SAMBANOVA_API_KEY'];
  private base: OpenAICompatibleBase;

  constructor() {
    this.base = new OpenAICompatibleBase({
      id: 'sambanova',
      displayName: 'SambaNova',
      baseUrl: BASE_URL,
      apiKey: process.env.SAMBANOVA_API_KEY?.trim() ?? '',
      requiredEnv: ['SAMBANOVA_API_KEY'],
    });
  }

  isConfigured(): boolean {
    return !isPlaceholder(process.env.SAMBANOVA_API_KEY);
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
  }

  /** Refresh from SambaNova's live `/models` endpoint; drop retired ids. */
  async discoverModels(): Promise<void> {
    const live = await this.base.fetchModelIds();
    if (!live || live.length === 0) return;
    const liveSet = new Set(live);
    const kept = MODELS.filter((m) => liveSet.has(m.vendorModel));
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
