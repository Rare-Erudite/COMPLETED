/**
 * Google Gemini — REST `generateContent` / `streamGenerateContent`.
 *
 * Free tier, with the documented caveat that Google may use free-tier prompts
 * to improve its products. That caveat is surfaced in the provider note.
 *
 * Supports text, vision (inline image parts), function calling and streaming.
 */

import {
  ProviderAuthError,
  ProviderQuotaError,
  type GatewayRequest,
  type ModelDescriptor,
  type ProviderAdapter,
  type ProviderHealth,
  type ProviderId,
  type ToolCallRequest,
} from '../types.js';
import { isPlaceholder } from './openai-compatible-base.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Free-tier Gemini models, newest first.
 *
 * Google retires model ids for new users without warning — `gemini-2.5-flash`
 * now returns 404 "no longer available to new users". The list is therefore
 * ordered newest-first and `discoverModels()` can refresh it from the live
 * `/models` endpoint, so a retirement degrades to the next model instead of
 * failing the request.
 */
/*
 * Re-verified 2026-12-04 against this account's live `/v1beta/models` list:
 *
 *   REMOVED  gemini-2.5-flash        -> retired for new users (404)
 *   REMOVED  gemini-3-flash-preview  -> not in the account's catalogue
 *   REMOVED  gemini-2.5-flash-lite   -> not in the account's catalogue
 *
 * Only ids that appear in the live catalogue are kept here, so the curated
 * order cannot name a model the account has no access to. `discoverModels()`
 * still refreshes the list at runtime as a second line of defence.
 */
const FREE_MODEL_IDS = [
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
];

function descriptor(vendorModel: string, priority: number): ModelDescriptor {
  const lite = /lite/i.test(vendorModel);
  return {
    id: `gemini:${vendorModel}`,
    provider: 'gemini',
    vendorModel,
    displayName: `Gemini ${vendorModel.replace(/^gemini-/, '').replace(/-/g, ' ')}`,
    capabilities: lite ? ['text', 'vision', 'streaming'] : ['text', 'vision', 'tools', 'streaming'],
    contextWindow: 1048576,
    freeEligible: true,
    priority,
    licence: 'proprietary',
    vision: true,
    parallelTools: !lite,
    structuredOutput: true,
  };
}

const MODELS: ModelDescriptor[] = FREE_MODEL_IDS.map((id, i) => descriptor(id, i));

/** Convert a data URL / https URL into a Gemini inlineData or fileData part. */
function imagePart(url: string): Record<string, any> {
  const m = /^data:([^;]+);base64,(.*)$/.exec(url);
  if (m) return { inlineData: { mimeType: m[1], data: m[2] } };
  return { fileData: { fileUri: url } };
}

export class GeminiAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'gemini';
  readonly displayName = 'Google Gemini';
  readonly requiredEnv = ['GEMINI_API_KEY'];
  /** Live model list, refreshed from `/models` when a 404 is seen. */
  private models: ModelDescriptor[] = MODELS;
  private lastDiscovery = 0;

  isConfigured(): boolean {
    return !isPlaceholder(process.env.GEMINI_API_KEY);
  }

  listModels(): ModelDescriptor[] {
    return this.models;
  }

  /**
   * Refresh the model list from the live `/models` endpoint.
   *
   * Only models that advertise `generateContent` are kept, and only ids that
   * look like free-tier Flash/Gemma models are marked free-eligible. Anything
   * else is dropped rather than guessed at, so discovery can never introduce a
   * paid model into the catalogue.
   */
  async discoverModels(): Promise<ModelDescriptor[]> {
    const key = process.env.GEMINI_API_KEY?.trim() ?? '';
    if (!key) return this.models;
    try {
      const res = await fetch(`${BASE}/models?key=${key}&pageSize=200`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return this.models;
      const json: any = await res.json();
      const live: string[] = (json?.models ?? [])
        .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
        .map((m: any) => String(m.name ?? '').replace(/^models\//, ''))
        .filter((id: string) => /^gemini-[\d.]+-flash/.test(id) || /^gemma-/.test(id));

      if (live.length === 0) return this.models;

      // Keep the curated order for ids we know, then append newly discovered
      // ones after them so a brand-new model is usable without a deploy.
      const ordered = [
        ...FREE_MODEL_IDS.filter((id) => live.includes(id)),
        ...live.filter((id) => !FREE_MODEL_IDS.includes(id)),
      ];
      this.models = ordered.map((id, i) => descriptor(id, i));
      this.lastDiscovery = Date.now();
      return this.models;
    } catch {
      return this.models;
    }
  }

  /** True when discovery has not run in the last hour. */
  needsDiscovery(): boolean {
    return Date.now() - this.lastDiscovery > 60 * 60 * 1000;
  }

  private buildBody(model: ModelDescriptor, req: GatewayRequest) {
    const system = req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const contents = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [
          ...(m.content ? [{ text: m.content }] : []),
          ...(m.images ?? []).map(imagePart),
        ],
      }));

    const body: Record<string, any> = {
      contents,
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      generationConfig: {
        ...(typeof req.temperature === 'number' ? { temperature: req.temperature } : {}),
        ...(typeof req.maxTokens === 'number' ? { maxOutputTokens: req.maxTokens } : {}),
        ...(req.jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    };
    if (req.tools?.length) {
      body.tools = [
        {
          functionDeclarations: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
    }
    void model;
    return body;
  }

  private classify(status: number, text: string): Error {
    if (status === 401 || status === 403) return new ProviderAuthError('gemini rejected the credential.');
    if (status === 429) return new ProviderQuotaError('gemini free tier rate limit reached (429).');
    return new Error(`gemini request failed (${status}): ${text.slice(0, 200)}`);
  }

  async complete(model: ModelDescriptor, req: GatewayRequest) {
    const key = process.env.GEMINI_API_KEY?.trim() ?? '';
    const res = await fetch(`${BASE}/models/${model.vendorModel}:generateContent?key=${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(this.buildBody(model, req)),
    });
    const text = await res.text();
    if (!res.ok) throw this.classify(res.status, text);

    const json = JSON.parse(text);
    const parts = json?.candidates?.[0]?.content?.parts ?? [];
    const reply = parts.map((p: any) => p?.text ?? '').join('');
    const toolCalls: ToolCallRequest[] = parts
      .filter((p: any) => p?.functionCall)
      .map((p: any, i: number) => ({
        id: `call_${i}`,
        name: p.functionCall.name,
        arguments: p.functionCall.args ?? {},
      }));

    return {
      text: reply,
      toolCalls: toolCalls.length ? toolCalls : undefined,
      usage: json?.usageMetadata
        ? {
            promptTokens: json.usageMetadata.promptTokenCount,
            completionTokens: json.usageMetadata.candidatesTokenCount,
            totalTokens: json.usageMetadata.totalTokenCount,
          }
        : undefined,
    };
  }

  async stream(model: ModelDescriptor, req: GatewayRequest, onDelta: (d: string) => void) {
    const key = process.env.GEMINI_API_KEY?.trim() ?? '';
    const res = await fetch(
      `${BASE}/models/${model.vendorModel}:streamGenerateContent?alt=sse&key=${key}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildBody(model, req)),
      },
    );
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw this.classify(res.status, text);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const json = JSON.parse(payload);
          const parts = json?.candidates?.[0]?.content?.parts ?? [];
          for (const p of parts) {
            if (typeof p?.text === 'string' && p.text) {
              full += p.text;
              onDelta(p.text);
            }
          }
        } catch {
          // skip malformed frame
        }
      }
    }
    return { text: full };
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
