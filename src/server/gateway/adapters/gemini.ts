/**
 * Google Gemini — REST `generateContent`.
 *
 * Free tier, with the documented caveat that Google may use free-tier prompts
 * to improve its products. That caveat is surfaced in the provider note.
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

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

const MODELS: ModelDescriptor[] = [
  {
    id: 'gemini:gemini-2.5-flash',
    provider: 'gemini',
    vendorModel: 'gemini-2.5-flash',
    displayName: 'Gemini 2.5 Flash',
    capabilities: ['text', 'vision', 'tools', 'streaming'],
    contextWindow: 1048576,
    freeEligible: true,
    priority: 0,
  },
  {
    id: 'gemini:gemini-2.5-flash-lite',
    provider: 'gemini',
    vendorModel: 'gemini-2.5-flash-lite',
    displayName: 'Gemini 2.5 Flash Lite',
    capabilities: ['text', 'vision', 'streaming'],
    contextWindow: 1048576,
    freeEligible: true,
    priority: 1,
  },
];

export class GeminiAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'gemini';
  readonly displayName = 'Google Gemini';
  readonly requiredEnv = ['GEMINI_API_KEY'];

  isConfigured(): boolean {
    return !isPlaceholder(process.env.GEMINI_API_KEY);
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
  }

  async complete(model: ModelDescriptor, req: GatewayRequest) {
    const key = process.env.GEMINI_API_KEY?.trim() ?? '';
    const system = req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const contents = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));

    const res = await fetch(`${BASE}/models/${model.vendorModel}:generateContent?key=${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents,
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        generationConfig: {
          ...(typeof req.temperature === 'number' ? { temperature: req.temperature } : {}),
          ...(typeof req.maxTokens === 'number' ? { maxOutputTokens: req.maxTokens } : {}),
        },
      }),
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new ProviderAuthError('gemini rejected the credential.');
    if (res.status === 429) throw new ProviderQuotaError('gemini free tier rate limit reached (429).');
    if (!res.ok) throw new Error(`gemini request failed (${res.status}): ${text.slice(0, 200)}`);

    const json = JSON.parse(text);
    const parts = json?.candidates?.[0]?.content?.parts ?? [];
    const reply = parts.map((p: any) => p?.text ?? '').join('');
    return {
      text: reply,
      usage: json?.usageMetadata
        ? {
            promptTokens: json.usageMetadata.promptTokenCount,
            completionTokens: json.usageMetadata.candidatesTokenCount,
            totalTokens: json.usageMetadata.totalTokenCount,
          }
        : undefined,
    };
  }

  async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    const key = process.env.GEMINI_API_KEY?.trim() ?? '';
    try {
      const res = await fetch(`${BASE}/models?key=${key}`, { signal: AbortSignal.timeout(15_000) });
      if (res.status === 401 || res.status === 403) {
        return { provider: 'gemini', state: 'auth_failed', reachable: true, detail: `Credential rejected (${res.status}).`, checkedAt };
      }
      if (!res.ok) {
        return { provider: 'gemini', state: 'configured_unavailable', reachable: true, detail: `Models endpoint returned ${res.status}.`, checkedAt };
      }
      return { provider: 'gemini', state: 'connected_untested', reachable: true, detail: 'Credential accepted by the models endpoint.', checkedAt };
    } catch (err: any) {
      return { provider: 'gemini', state: 'configured_unavailable', reachable: false, detail: `Unreachable: ${err?.message || String(err)}`, checkedAt };
    }
  }
}
