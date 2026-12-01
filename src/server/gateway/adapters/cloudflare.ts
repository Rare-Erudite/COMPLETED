/**
 * Cloudflare Workers AI — `/ai/run` wire format.
 *
 * Not OpenAI-compatible: the model id is in the path and the response is
 * `{ result: { response } }`. Free allocation is 10,000 Neurons/day.
 */

import {
  ProviderAuthError,
  ProviderQuotaError,
  type GatewayRequest,
  type ModelDescriptor,
  type ProviderAdapter,
  type ProviderHealth,
  type ProviderId,
} from '../types.js';
import { isPlaceholder } from './openai-compatible-base.js';

const MODELS: ModelDescriptor[] = [
  {
    id: 'cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    provider: 'cloudflare',
    vendorModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    displayName: 'Llama 3.3 70B (Cloudflare)',
    capabilities: ['text', 'streaming', 'tools'],
    contextWindow: 24000,
    freeEligible: true,
    priority: 0,
    licence: 'open-weight',
    licenceName: 'Llama 3.3 Community',
    parametersB: 70,
  },
  {
    id: 'cloudflare:@cf/qwen/qwen3.8-27b',
    provider: 'cloudflare',
    vendorModel: '@cf/qwen/qwen3.8-27b',
    displayName: 'Qwen 3.8 27B (Cloudflare)',
    capabilities: ['text', 'streaming', 'tools', 'reasoning', 'vision'],
    contextWindow: 32768,
    freeEligible: true,
    priority: 1,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 27,
  },
  {
    id: 'cloudflare:@cf/mistralai/mistral-small-3.1-24b-instruct',
    provider: 'cloudflare',
    vendorModel: '@cf/mistralai/mistral-small-3.1-24b-instruct',
    displayName: 'Mistral Small 3.1 24B (Cloudflare)',
    capabilities: ['text', 'streaming', 'tools', 'vision'],
    contextWindow: 128000,
    freeEligible: true,
    priority: 2,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 24,
  },
  {
    id: 'cloudflare:@cf/qwen/qwen2.5-coder-32b-instruct',
    provider: 'cloudflare',
    vendorModel: '@cf/qwen/qwen2.5-coder-32b-instruct',
    displayName: 'Qwen 2.5 Coder 32B (Cloudflare)',
    capabilities: ['text'],
    contextWindow: 32768,
    freeEligible: true,
    priority: 3,
    licence: 'open-weight',
    licenceName: 'Apache-2.0',
    parametersB: 32,
  },
];

export class CloudflareAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'cloudflare';
  readonly displayName = 'Cloudflare Workers AI';
  readonly requiredEnv = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'];

  isConfigured(): boolean {
    return !isPlaceholder(process.env.CLOUDFLARE_API_TOKEN) && !isPlaceholder(process.env.CLOUDFLARE_ACCOUNT_ID);
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
  }

  private url(model: ModelDescriptor): string {
    const account = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? '';
    return `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model.vendorModel}`;
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN?.trim() ?? ''}`,
    };
  }

  async complete(model: ModelDescriptor, req: GatewayRequest) {
    const res = await fetch(this.url(model), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        messages: req.messages.map((m) => {
          // Workers AI accepts the OpenAI multimodal content array. Without
          // this the model never sees the image and politely asks for one —
          // which is exactly what happened before this was added.
          if (m.images?.length) {
            return {
              role: m.role,
              content: [
                ...(m.content ? [{ type: 'text', text: m.content }] : []),
                ...m.images.map((url) => ({ type: 'image_url', image_url: { url } })),
              ],
            };
          }
          return { role: m.role, content: m.content };
        }),
        ...(typeof req.maxTokens === 'number' ? { max_tokens: req.maxTokens } : {}),
        ...(typeof req.temperature === 'number' ? { temperature: req.temperature } : {}),
      }),
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) {
      throw new ProviderAuthError('cloudflare rejected the credential.');
    }
    if (res.status === 429) {
      throw new ProviderQuotaError('cloudflare free allocation reached (429).');
    }
    if (!res.ok) throw new Error(`cloudflare request failed (${res.status}): ${text.slice(0, 200)}`);

    const json = JSON.parse(text);
    const reply = json?.result?.response ?? json?.result?.choices?.[0]?.message?.content ?? '';
    return { text: typeof reply === 'string' ? reply : '' };
  }

  async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    try {
      const account = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? '';
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/models/search`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 401 || res.status === 403) {
        return { provider: 'cloudflare', state: 'auth_failed', reachable: true, detail: `Credential rejected (${res.status}).`, checkedAt };
      }
      if (!res.ok) {
        return { provider: 'cloudflare', state: 'configured_unavailable', reachable: true, detail: `Models endpoint returned ${res.status}.`, checkedAt };
      }
      return { provider: 'cloudflare', state: 'connected_untested', reachable: true, detail: 'Credential accepted by the models endpoint.', checkedAt };
    } catch (err: any) {
      return { provider: 'cloudflare', state: 'configured_unavailable', reachable: false, detail: `Unreachable: ${err?.message || String(err)}`, checkedAt };
    }
  }
}
