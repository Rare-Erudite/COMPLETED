/**
 * NVIDIA NIM — OpenAI-compatible inference from build.nvidia.com.
 *
 * Free developer credits on the NIM catalogue. The base URL is the hosted
 * integrate endpoint; a self-hosted NIM container can be pointed at with
 * NVIDIA_BASE_URL.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.NVIDIA_BASE_URL?.trim() || 'https://integrate.api.nvidia.com/v1';

const MODELS: ModelDescriptor[] = [
  {
    id: 'nvidia:meta/llama-3.3-70b-instruct',
    provider: 'nvidia',
    vendorModel: 'meta/llama-3.3-70b-instruct',
    displayName: 'Llama 3.3 70B (NVIDIA NIM)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Llama 3.3 Community',
    parametersB: 70,
  },
  {
    id: 'nvidia:qwen/qwen2.5-coder-32b-instruct',
    provider: 'nvidia',
    vendorModel: 'qwen/qwen2.5-coder-32b-instruct',
    displayName: 'Qwen 2.5 Coder 32B (NVIDIA NIM)',
    capabilities: ['text', 'streaming'],
    contextWindow: 32768,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 32,
  },
];

export class NvidiaAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'nvidia';
  readonly displayName = 'NVIDIA NIM';
  readonly requiredEnv = ['NVIDIA_API_KEY'];
  private base: OpenAICompatibleBase;

  constructor() {
    this.base = new OpenAICompatibleBase({
      id: 'nvidia',
      displayName: 'NVIDIA NIM',
      baseUrl: BASE_URL,
      apiKey: process.env.NVIDIA_API_KEY?.trim() ?? '',
      requiredEnv: ['NVIDIA_API_KEY'],
    });
  }

  isConfigured(): boolean {
    return !isPlaceholder(process.env.NVIDIA_API_KEY);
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
