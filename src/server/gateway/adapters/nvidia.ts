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

// Verified against the live /models endpoint on 2026-11-30. The previous
// `meta/llama-3.3-70b-instruct` id returned HTTP 410 (end of life 2026-08-26)
// and `qwen/qwen2.5-coder-32b-instruct` is no longer listed.
let MODELS: ModelDescriptor[] = [
  {
    id: 'nvidia:nvidia/nemotron-3-ultra-550b-a55b',
    provider: 'nvidia',
    vendorModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    displayName: 'Nemotron 3 Ultra 550B (NVIDIA NIM)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
    parametersB: 550,
    parallelTools: true,
    structuredOutput: true,
  },
  {
    id: 'nvidia:moonshotai/kimi-k3.1-pro',
    provider: 'nvidia',
    vendorModel: 'moonshotai/kimi-k3.1-pro',
    displayName: 'Kimi K3.1 Pro (NVIDIA NIM)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 262144,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Modified MIT',
    parallelTools: true,
    structuredOutput: true,
  },
  {
    id: 'nvidia:mistralai/mistral-large-4-1t-a52b',
    provider: 'nvidia',
    vendorModel: 'mistralai/mistral-large-4-1t-a52b',
    displayName: 'Mistral Large 4 (NVIDIA NIM)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 2,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parallelTools: true,
    structuredOutput: true,
  },
  {
    id: 'nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b',
    provider: 'nvidia',
    vendorModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    displayName: 'Nemotron 3.5 Super VL 120B (NVIDIA NIM)',
    capabilities: ['text', 'vision', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 3,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
    parametersB: 120,
    vision: true,
    structuredOutput: true,
  },
  {
    id: 'nvidia:nvidia/nemotron-3.5-lightning-30b-a3b',
    provider: 'nvidia',
    vendorModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    displayName: 'Nemotron 3.5 Lightning 30B (NVIDIA NIM)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 4,
    licence: 'open-weight',
    licenceName: 'NVIDIA Open Model License',
    parametersB: 30,
    structuredOutput: true,
  },
  {
    id: 'nvidia:z-ai/glm-5.3-flash',
    provider: 'nvidia',
    vendorModel: 'z-ai/glm-5.3-flash',
    displayName: 'GLM 5.3 Flash (NVIDIA NIM)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 5,
    licence: 'open-weight',
    licenceName: 'MIT',
    structuredOutput: true,
  },
  {
    id: 'nvidia:minimaxai/minimax-m3.1-flash',
    provider: 'nvidia',
    vendorModel: 'minimaxai/minimax-m3.1-flash',
    displayName: 'MiniMax M3.1 Flash (NVIDIA NIM)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 6,
    licence: 'open-weight',
    licenceName: 'MiniMax License',
    structuredOutput: true,
  },
  {
    id: 'nvidia:google/gemma-3-12b-it',
    provider: 'nvidia',
    vendorModel: 'google/gemma-3-12b-it',
    displayName: 'Gemma 3 12B (NVIDIA NIM)',
    capabilities: ['text', 'vision', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 7,
    licence: 'open-weight',
    licenceName: 'Gemma Terms',
    parametersB: 12,
    vision: true,
  },
  {
    id: 'nvidia:bigcode/starcoder2-15b',
    provider: 'nvidia',
    vendorModel: 'bigcode/starcoder2-15b',
    displayName: 'StarCoder2 15B (NVIDIA NIM)',
    capabilities: ['text', 'streaming'],
    contextWindow: 16384,
    freeEligible: true,
    priority: 8,
    licence: 'open-weight',
    licenceName: 'BigCode OpenRAIL-M',
    parametersB: 15,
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

  /** Refresh from NVIDIA's live `/models` endpoint; drop retired ids. */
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
