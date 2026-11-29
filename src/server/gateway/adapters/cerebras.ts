/**
 * Cerebras — OpenAI-compatible inference on wafer-scale hardware.
 *
 * Free developer tier with a per-minute request cap and a daily token budget.
 * Very low latency, which makes it a strong failover for interactive chat.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.CEREBRAS_BASE_URL?.trim() || 'https://api.cerebras.ai/v1';

const MODELS: ModelDescriptor[] = [
  {
    id: 'cerebras:llama-3.3-70b',
    provider: 'cerebras',
    vendorModel: 'llama-3.3-70b',
    displayName: 'Llama 3.3 70B (Cerebras)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Llama 3.3 Community',
    parametersB: 70,
  },
  {
    id: 'cerebras:llama3.1-8b',
    provider: 'cerebras',
    vendorModel: 'llama3.1-8b',
    displayName: 'Llama 3.1 8B (Cerebras)',
    capabilities: ['text', 'streaming'],
    contextWindow: 32768,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Llama 3.1 Community',
    parametersB: 8,
  },
];

export class CerebrasAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'cerebras';
  readonly displayName = 'Cerebras';
  readonly requiredEnv = ['CEREBRAS_API_KEY'];
  private base: OpenAICompatibleBase;

  constructor() {
    this.base = new OpenAICompatibleBase({
      id: 'cerebras',
      displayName: 'Cerebras',
      baseUrl: BASE_URL,
      apiKey: process.env.CEREBRAS_API_KEY?.trim() ?? '',
      requiredEnv: ['CEREBRAS_API_KEY'],
    });
  }

  isConfigured(): boolean {
    return !isPlaceholder(process.env.CEREBRAS_API_KEY);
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
