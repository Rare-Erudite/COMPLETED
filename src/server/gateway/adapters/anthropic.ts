/**
 * Anthropic Claude — Messages API. PAID ONLY.
 *
 * Declared so the catalogue is complete and the UI can show the provider
 * truthfully as `paid_blocked`. Every model here has `freeEligible: false`, so
 * the router never returns one and the gateway refuses it even when requested.
 */

import {
  ProviderAuthError,
  type GatewayRequest,
  type ModelDescriptor,
  type ProviderAdapter,
  type ProviderHealth,
  type ProviderId,
} from '../types.js';
import { isPlaceholder } from './openai-compatible-base.js';

const MODELS: ModelDescriptor[] = [
  {
    id: 'anthropic:claude-sonnet-4-5',
    provider: 'anthropic',
    vendorModel: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    capabilities: ['text', 'reasoning', 'vision', 'tools', 'streaming'],
    contextWindow: 200000,
    freeEligible: false,
    priority: 0,
    licence: 'proprietary',
    vision: true,
    parallelTools: true,
    structuredOutput: true,
  },
];

export class AnthropicAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'anthropic';
  readonly displayName = 'Anthropic Claude';
  readonly requiredEnv = ['ANTHROPIC_API_KEY'];

  isConfigured(): boolean {
    return !isPlaceholder(process.env.ANTHROPIC_API_KEY);
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
  }

  async complete(model: ModelDescriptor, req: GatewayRequest) {
    const key = process.env.ANTHROPIC_API_KEY?.trim() ?? '';
    const system = req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const messages = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: model.vendorModel,
        max_tokens: req.maxTokens ?? 1024,
        ...(system ? { system } : {}),
        messages,
      }),
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new ProviderAuthError('anthropic rejected the credential.');
    if (!res.ok) throw new Error(`anthropic request failed (${res.status}): ${text.slice(0, 200)}`);

    const json = JSON.parse(text);
    const reply = (json?.content ?? []).map((c: any) => c?.text ?? '').join('');
    return {
      text: reply,
      usage: json?.usage
        ? { promptTokens: json.usage.input_tokens, completionTokens: json.usage.output_tokens }
        : undefined,
    };
  }

  async healthCheck(): Promise<ProviderHealth> {
    return {
      provider: 'anthropic',
      state: 'paid_blocked',
      reachable: false,
      detail: 'Paid-only provider; not probed.',
      checkedAt: new Date().toISOString(),
    };
  }
}
