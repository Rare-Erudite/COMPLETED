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
    licence: 'proprietary',
    vision: true,
    parallelTools: true,
    structuredOutput: true,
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
    licence: 'proprietary',
    vision: true,
    structuredOutput: true,
  },
];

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

  isConfigured(): boolean {
    return !isPlaceholder(process.env.GEMINI_API_KEY);
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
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
