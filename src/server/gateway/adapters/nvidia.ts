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

/*
 * Curated model ids, verified against `GET /v1/models` and a real chat
 * completion on 2026-12-04.
 *
 * `meta/llama-3.3-70b-instruct` was removed: the endpoint answered HTTP 410
 * with "has reached its end of life on 2026-08-26". `qwen/qwen2.5-coder-32b-
 * instruct` is not in the account's catalogue. Both were replaced by ids that
 * actually answered (200 + non-empty completion) on this account.
 */
const MODELS: ModelDescriptor[] = [
  {
    id: 'nvidia:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    provider: 'nvidia',
    vendorModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    displayName: 'Nemotron 3 Nano Omni 30B (NVIDIA NIM)',
    capabilities: ['text', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
    parametersB: 30,
  },
  {
    id: 'nvidia:mistralai/mistral-large-4-1t-a52b',
    provider: 'nvidia',
    vendorModel: 'mistralai/mistral-large-4-1t-a52b',
    displayName: 'Mistral Large 4 (NVIDIA NIM)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 1,
    licence: 'proprietary',
    parametersB: 52,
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
