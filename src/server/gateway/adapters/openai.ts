/**
 * OpenAI — `/chat/completions`. PAID ONLY.
 *
 * Declared for completeness and truthful status. `freeEligible: false` on every
 * model means the router never returns one and the gateway refuses it.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1';

const MODELS: ModelDescriptor[] = [
  {
    id: 'openai:gpt-4o-mini',
    provider: 'openai',
    vendorModel: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    displayName: 'GPT-4o mini',
    capabilities: ['text', 'vision', 'tools', 'streaming'],
    contextWindow: 128000,
    freeEligible: false,
    priority: 0,
    licence: 'proprietary',
    vision: true,
    parallelTools: true,
    structuredOutput: true,
  },
];

export class OpenAIAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'openai';
  readonly displayName = 'OpenAI';
  readonly requiredEnv = ['OPENAI_API_KEY'];
  private base: OpenAICompatibleBase;

  constructor() {
    this.base = new OpenAICompatibleBase({
      id: 'openai',
      displayName: 'OpenAI',
      baseUrl: BASE_URL,
      apiKey: process.env.OPENAI_API_KEY?.trim() ?? '',
      requiredEnv: ['OPENAI_API_KEY'],
    });
  }

  isConfigured(): boolean {
    return !isPlaceholder(process.env.OPENAI_API_KEY);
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

  async healthCheck() {
    return {
      provider: 'openai' as ProviderId,
      state: 'paid_blocked' as const,
      reachable: false,
      detail: 'Paid-only provider; not probed.',
      checkedAt: new Date().toISOString(),
    };
  }
}
