/**
 * SambaNova Cloud — OpenAI-compatible inference.
 *
 * Free developer tier with a daily request cap. Hosts large open-weight models
 * (Llama 3.3 70B, DeepSeek) at high throughput.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.SAMBANOVA_BASE_URL?.trim() || 'https://api.sambanova.ai/v1';

const MODELS: ModelDescriptor[] = [
  {
    id: 'sambanova:Meta-Llama-3.3-70B-Instruct',
    provider: 'sambanova',
    vendorModel: 'Meta-Llama-3.3-70B-Instruct',
    displayName: 'Llama 3.3 70B (SambaNova)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Llama 3.3 Community',
    parametersB: 70,
  },
  {
    id: 'sambanova:Meta-Llama-3.1-8B-Instruct',
    provider: 'sambanova',
    vendorModel: 'Meta-Llama-3.1-8B-Instruct',
    displayName: 'Llama 3.1 8B (SambaNova)',
    capabilities: ['text', 'streaming'],
    contextWindow: 16384,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Llama 3.1 Community',
    parametersB: 8,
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
