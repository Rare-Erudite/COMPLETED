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

let MODELS: ModelDescriptor[] = [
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
  // NOTE: `llama-3.3-70b-versatile` and `llama-3.1-8b-instant` were removed.
  // Groq returned HTTP 404 model_not_found for both on 2026-11-30 — they are no
  // longer served. Keeping them cost one wasted attempt each before failover.
  // The ids below are the ones the live /models endpoint actually returns.
  {
    id: 'groq:openai/gpt-oss-20b',
    provider: 'groq',
    vendorModel: 'openai/gpt-oss-20b',
    displayName: 'GPT-OSS 20B (Groq)',
    capabilities: ['text', 'reasoning', 'tools', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 2,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 21,
    parallelTools: true,
    structuredOutput: true,
  },
  {
    id: 'groq:openai/gpt-oss-safeguard-20b',
    provider: 'groq',
    vendorModel: 'openai/gpt-oss-safeguard-20b',
    displayName: 'GPT-OSS Safeguard 20B (Groq)',
    capabilities: ['text', 'reasoning', 'streaming'],
    contextWindow: 131072,
    freeEligible: true,
    priority: 3,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 21,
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

  /**
   * Refresh the catalogue from Groq's live `/models` endpoint.
   *
   * Only chat-capable ids are kept; audio/guard models are dropped. A curated
   * model that the live list no longer contains is removed from active routing
   * (its historical usage records are untouched — those live in the audit log).
   */
  async discoverModels(): Promise<void> {
    const live = await this.base.fetchModelIds();
    if (!live || live.length === 0) return;
    const liveSet = new Set(live);
    const kept = MODELS.filter((m) => liveSet.has(m.vendorModel));
    // Add any live chat model we do not already declare, so a new Groq model is
    // usable without a code change.
    const known = new Set(kept.map((m) => m.vendorModel));
    let priority = kept.length;
    for (const id of live) {
      if (known.has(id)) continue;
      if (/whisper|orpheus|guard|tts|embed/i.test(id)) continue;
      kept.push({
        id: `groq:${id}`,
        provider: 'groq',
        vendorModel: id,
        displayName: `${id} (Groq)`,
        capabilities: ['text', 'streaming'],
        contextWindow: 131072,
        freeEligible: true,
        priority: priority++,
        licence: 'open-weight',
      });
    }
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
