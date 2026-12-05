/**
 * Shared `/chat/completions` wire format.
 *
 * Groq, OpenRouter, Ollama Cloud, Cerebras, SambaNova, NVIDIA NIM, Hugging Face
 * and OpenAI all speak the same shape, so the request building, SSE parsing,
 * tool-call normalisation and error classification live here once. A vendor
 * adapter supplies its base URL, its credential and its model list.
 */

import {
  ProviderAuthError,
  ProviderQuotaError,
  type GatewayRequest,
  type ModelDescriptor,
  type ProviderHealth,
  type ProviderId,
  type ToolCallRequest,
  type Usage,
} from '../types.js';

export interface OpenAICompatibleConfig {
  id: ProviderId;
  displayName: string;
  baseUrl: string;
  apiKey: string;
  requiredEnv: string[];
  /** Extra headers a vendor needs (e.g. OpenRouter attribution). */
  extraHeaders?: Record<string, string>;
  /** Path appended to baseUrl. Defaults to `/chat/completions`. */
  completionsPath?: string;
  /** Path used by the health probe. Defaults to `/models`. */
  modelsPath?: string;
}

export interface CompletionResult {
  text: string;
  toolCalls?: ToolCallRequest[];
  usage?: Usage;
}

export function isPlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const v = value.trim();
  if (!v) return true;
  return /^(your[_-]?|changeme|placeholder|xxx+|<.*>|todo|none|null)$/i.test(v);
}

export class OpenAICompatibleBase {
  protected config: OpenAICompatibleConfig;

  constructor(config: OpenAICompatibleConfig) {
    this.config = config;
  }

  protected headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.config.apiKey}`,
      ...(this.config.extraHeaders ?? {}),
    };
  }

  protected body(model: ModelDescriptor, req: GatewayRequest, stream: boolean): Record<string, any> {
    const body: Record<string, any> = {
      model: model.vendorModel,
      messages: req.messages.map((m) => {
        // Vision: when a message carries images, emit the multimodal content
        // array shape that OpenAI-compatible vendors accept.
        if (m.images?.length) {
          return {
            role: m.role,
            content: [
              ...(m.content ? [{ type: 'text', text: m.content }] : []),
              ...m.images.map((url) => ({ type: 'image_url', image_url: { url } })),
            ],
          };
        }
        return {
          role: m.role,
          content: m.content,
          ...(m.name ? { name: m.name } : {}),
          ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        };
      }),
      stream,
    };
    if (typeof req.temperature === 'number') body.temperature = req.temperature;
    if (typeof req.maxTokens === 'number') body.max_tokens = req.maxTokens;
    if (req.tools?.length) {
      // Accept both the gateway's flat ToolDefinition and the OpenAI wire shape
      // `{ type: 'function', function: {...} }`. Callers (and the benchmark
      // harness) legitimately pass either; emitting a nameless function because
      // the caller used the wire shape produced a real 400 from Groq:
      // "'tools.0.function.name' : property 'name' is missing".
      body.tools = req.tools.map((t: any) => {
        const fn = t?.function ?? t;
        return {
          type: 'function',
          function: { name: fn.name, description: fn.description, parameters: fn.parameters },
        };
      });
    }
    if (req.jsonMode) body.response_format = { type: 'json_object' };
    // GPT-OSS / Qwen on Groq accept a reasoning_effort hint.
    if (req.reasoningEffort) body.reasoning_effort = req.reasoningEffort;
    return body;
  }

  /** Map an HTTP status + body to the right typed error. */
  protected classify(status: number, bodyText: string): Error {
    const snippet = bodyText.slice(0, 300);
    if (status === 401 || status === 403) {
      return new ProviderAuthError(`${this.config.id} rejected the credential (${status}).`);
    }
    if (status === 402) {
      // 402 means the account has no credit for this model. That is a real
      // account limitation, not a policy refusal — report it as such so the UI
      // shows "needs credit" rather than implying RARE blocked it.
      return new ProviderQuotaError(
        `${this.config.id} has no free credit for this model (402). The account needs credit or a different model.`,
      );
    }
    if (status === 429) {
      return new ProviderQuotaError(`${this.config.id} rate limit / free allowance reached (429).`);
    }
    return new Error(`${this.config.id} request failed (${status}): ${snippet}`);
  }

  async complete(model: ModelDescriptor, req: GatewayRequest): Promise<CompletionResult> {
    const path = this.config.completionsPath ?? '/chat/completions';
    const res = await fetch(`${this.config.baseUrl}${path}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(this.body(model, req, false)),
    });
    const text = await res.text();
    if (!res.ok) throw this.classify(res.status, text);

    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`${this.config.id} returned a non-JSON body.`);
    }

    const choice = json?.choices?.[0];
    const message = choice?.message ?? {};
    const toolCalls: ToolCallRequest[] = Array.isArray(message.tool_calls)
      ? message.tool_calls.map((tc: any, i: number) => ({
          id: tc.id ?? `call_${i}`,
          name: tc.function?.name ?? '',
          arguments: safeJson(tc.function?.arguments),
        }))
      : [];

    return {
      text: typeof message.content === 'string' ? message.content : '',
      toolCalls: toolCalls.length ? toolCalls : undefined,
      usage: json?.usage
        ? {
            promptTokens: json.usage.prompt_tokens,
            completionTokens: json.usage.completion_tokens,
            totalTokens: json.usage.total_tokens,
          }
        : undefined,
    };
  }

  async stream(
    model: ModelDescriptor,
    req: GatewayRequest,
    onDelta: (delta: string) => void,
  ): Promise<{ text: string; usage?: Usage }> {
    const path = this.config.completionsPath ?? '/chat/completions';
    const res = await fetch(`${this.config.baseUrl}${path}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(this.body(model, req, true)),
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw this.classify(res.status, text);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    let usage: Usage | undefined;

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
        if (payload === '[DONE]') continue;
        try {
          const json = JSON.parse(payload);
          const delta = json?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            full += delta;
            onDelta(delta);
          }
          if (json?.usage) {
            usage = {
              promptTokens: json.usage.prompt_tokens,
              completionTokens: json.usage.completion_tokens,
              totalTokens: json.usage.total_tokens,
            };
          }
        } catch {
          // A malformed SSE frame is skipped, not fatal.
        }
      }
    }
    return { text: full, usage };
  }

  /**
   * Fetch the vendor's live model list.
   *
   * Returns the raw ids the account can actually call. The adapter decides which
   * of them to keep (e.g. OpenRouter keeps only `:free`). Returns null when the
   * endpoint is unavailable, so the curated list stays in place.
   */
  async fetchModelIds(): Promise<string[] | null> {
    const path = this.config.modelsPath ?? '/models';
    try {
      const res = await fetch(`${this.config.baseUrl}${path}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      const json: any = await res.json();
      const rows = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
      return rows.map((m: any) => String(m?.id ?? '')).filter(Boolean);
    } catch {
      return null;
    }
  }

  /** Probe `GET /models` — the cheapest way to prove the credential works. */
  async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    const path = this.config.modelsPath ?? '/models';
    try {
      const res = await fetch(`${this.config.baseUrl}${path}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 401 || res.status === 403) {
        return {
          provider: this.config.id,
          state: 'auth_failed',
          reachable: true,
          detail: `Credential rejected (${res.status}).`,
          checkedAt,
        };
      }
      if (!res.ok) {
        return {
          provider: this.config.id,
          state: 'configured_unavailable',
          reachable: true,
          detail: `Models endpoint returned ${res.status}.`,
          checkedAt,
        };
      }
      return {
        provider: this.config.id,
        state: 'connected_untested',
        reachable: true,
        detail: 'Credential accepted by the models endpoint.',
        checkedAt,
      };
    } catch (err: any) {
      return {
        provider: this.config.id,
        state: 'configured_unavailable',
        reachable: false,
        detail: `Unreachable: ${err?.message || String(err)}`,
        checkedAt,
      };
    }
  }
}

function safeJson(raw: any): Record<string, any> {
  if (typeof raw !== 'string') return raw ?? {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
