/**
 * Hugging Face Inference Providers — OpenAI-compatible router endpoint.
 *
 * HF's router (`https://router.huggingface.co/v1`) speaks the OpenAI shape and
 * fans out to whichever inference provider serves the model. The free tier is
 * credit-based and rate-limited; only models that are free-eligible are listed.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.HF_BASE_URL?.trim() || 'https://router.huggingface.co/v1';

const MODELS: ModelDescriptor[] = [
  {
    id: 'huggingface:meta-llama/Llama-3.3-70B-Instruct',
    provider: 'huggingface',
    vendorModel: 'meta-llama/Llama-3.3-70B-Instruct',
    displayName: 'Llama 3.3 70B (Hugging Face)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Llama 3.3 Community',
    parametersB: 70,
  },
  {
    id: 'huggingface:Qwen/Qwen2.5-72B-Instruct',
    provider: 'huggingface',
    vendorModel: 'Qwen/Qwen2.5-72B-Instruct',
    displayName: 'Qwen 2.5 72B (Hugging Face)',
    capabilities: ['text', 'streaming'],
    contextWindow: 32768,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 72,
  },
];

export class HuggingFaceAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'huggingface';
  readonly displayName = 'Hugging Face';
  readonly requiredEnv = ['HF_TOKEN'];
  private base: OpenAICompatibleBase;

  constructor() {
    this.base = new OpenAICompatibleBase({
      id: 'huggingface',
      displayName: 'Hugging Face',
      baseUrl: BASE_URL,
      apiKey: process.env.HF_TOKEN?.trim() ?? '',
      requiredEnv: ['HF_TOKEN'],
    });
  }

  isConfigured(): boolean {
    return !isPlaceholder(process.env.HF_TOKEN);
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
