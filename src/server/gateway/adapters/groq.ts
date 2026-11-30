/**
 * Groq — primary RARE provider.
 *
 * GPT-OSS 120B is declared the primary RARE model here and is first in the
 * routing priority. Qwen 3.8 27B is the declared secondary.
 *
 * Both vendor model ids are overridable by environment variable so a vendor
 * rename can be absorbed without a code change or an APK rebuild:
 *   GROQ_PRIMARY_MODEL  (default openai/gpt-oss-120b)
 *   GROQ_QWEN_MODEL     (default qwen/qwen3.8-27b)
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.GROQ_BASE_URL?.trim() || 'https://api.groq.com/openai/v1';

const PRIMARY_MODEL = process.env.GROQ_PRIMARY_MODEL?.trim() || 'openai/gpt-oss-120b';
const QWEN_MODEL = process.env.GROQ_QWEN_MODEL?.trim() || 'qwen/qwen3.8-27b';

const MODELS: ModelDescriptor[] = [
  {
    id: `groq:${PRIMARY_MODEL}`,
    provider: 'groq',
    vendorModel: PRIMARY_MODEL,
    displayName: 'GPT-OSS 120B (Groq)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 117,
    vision: false,
    parallelTools: true,
    structuredOutput: true,
  },
  {
    id: `groq:${QWEN_MODEL}`,
    provider: 'groq',
    vendorModel: QWEN_MODEL,
    displayName: 'Qwen 3.8 27B (Groq)',
    capabilities: ['text', 'reasoning', 'vision', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 27,
    vision: true,
    parallelTools: true,
    structuredOutput: true,
  },
  {
    id: 'groq:llama-3.3-70b-versatile',
    provider: 'groq',
    vendorModel: 'llama-3.3-70b-versatile',
    displayName: 'Llama 3.3 70B (Groq)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 2,
    licence: 'open-weight',
    licenceName: 'Llama 3.3 Community',
    parametersB: 70,
    parallelTools: true,
    structuredOutput: true,
  },
  {
    id: 'groq:llama-3.1-8b-instant',
    provider: 'groq',
    vendorModel: 'llama-3.1-8b-instant',
    displayName: 'Llama 3.1 8B Instant (Groq)',
    capabilities: ['text', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 3,
    licence: 'open-weight',
    licenceName: 'Llama 3.1 Community',
    parametersB: 8,
    structuredOutput: true,
  },
];

export class GroqAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'groq';
  readonly displayName = 'Groq';
  readonly requiredEnv = ['GROQ_API_KEY'];
  private base: OpenAICompatibleBase;

  constructor() {
    this.base = new OpenAICompatibleBase({
      id: 'groq',
      displayName: 'Groq',
      baseUrl: BASE_URL,
      apiKey: process.env.GROQ_API_KEY?.trim() ?? '',
      requiredEnv: ['GROQ_API_KEY'],
    });
  }

  isConfigured(): boolean {
    return !isPlaceholder(process.env.GROQ_API_KEY);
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
