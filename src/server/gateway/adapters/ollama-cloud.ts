/**
 * Ollama Cloud — hosted Ollama, OpenAI-compatible endpoint.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.OLLAMA_CLOUD_BASE_URL?.trim() || 'https://ollama.com/v1';

const MODELS: ModelDescriptor[] = [
  {
    id: 'ollama-cloud:gpt-oss:120b',
    provider: 'ollama-cloud',
    vendorModel: 'gpt-oss:120b',
    displayName: 'GPT-OSS 120B (Ollama Cloud)',
    capabilities: ['text', 'reasoning', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 117,
  },
  {
    id: 'ollama-cloud:qwen3:32b',
    provider: 'ollama-cloud',
    vendorModel: 'qwen3:32b',
    displayName: 'Qwen 3 32B (Ollama Cloud)',
    capabilities: ['text', 'reasoning', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 32,
  },
];

export class OllamaCloudAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'ollama-cloud';
  readonly displayName = 'Ollama Cloud';
  readonly requiredEnv = ['OLLAMA_API_KEY'];
  private base: OpenAICompatibleBase;

  constructor() {
    this.base = new OpenAICompatibleBase({
      id: 'ollama-cloud',
      displayName: 'Ollama Cloud',
      baseUrl: BASE_URL,
      apiKey: process.env.OLLAMA_API_KEY?.trim() ?? '',
      requiredEnv: ['OLLAMA_API_KEY'],
    });
  }

  isConfigured(): boolean {
    return !isPlaceholder(process.env.OLLAMA_API_KEY);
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
