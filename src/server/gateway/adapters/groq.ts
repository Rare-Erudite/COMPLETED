/**
 * Groq — primary RARE provider.
 *
 * GPT-OSS 120B is declared the primary RARE model here and is first in the
 * routing priority. Qwen 3.8 27B is the declared secondary.
 */

import { OpenAICompatibleBase, isPlaceholder } from './openai-compatible-base.js';
import type { ModelDescriptor, ProviderAdapter, ProviderId } from '../types.js';

const BASE_URL = process.env.GROQ_BASE_URL?.trim() || 'https://api.groq.com/openai/v1';

const MODELS: ModelDescriptor[] = [
  {
    id: 'groq:openai/gpt-oss-120b',
    provider: 'groq',
    vendorModel: 'openai/gpt-oss-120b',
    displayName: 'GPT-OSS 120B (Groq)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 0,
  },
  {
    id: 'groq:qwen/qwen3-27b',
    provider: 'groq',
    vendorModel: 'qwen/qwen3-27b',
    displayName: 'Qwen 3.8 27B (Groq)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 1,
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
