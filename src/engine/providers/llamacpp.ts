/**
 * RARE-INTELLIGENCE — llama.cpp Local Runtime Adapter
 *
 * Connects to a locally hosted `llama-server` (llama.cpp) instance, which
 * exposes an OpenAI-compatible Chat Completions API at `/v1/chat/completions`
 * and a model list at `/v1/models`.
 *
 * Why this exists alongside the Ollama adapter
 * --------------------------------------------
 * Ollama is the easiest way to run an open-weight model on a desktop, but it is
 * a heavyweight daemon. llama.cpp's `llama-server` is a single self-contained
 * binary that runs a GGUF file directly, which is the realistic path on a
 * constrained host (and inside Termux on Android). Both speak a compatible
 * enough API that RARE can treat them as interchangeable local runtimes, so the
 * engine registers both and picks whichever is actually reachable.
 *
 * BUDGET POLICY: this adapter only ever talks to a loopback/local endpoint. It
 * never spends money and never falls back to a paid service. If no local server
 * is reachable it reports itself unavailable truthfully and the engine routes
 * elsewhere.
 */

import { IModelProvider } from './base.js';
import {
  LocalInstalledModel,
  ModelGenerationConfig,
  ModelGenerationResult,
  ModelMessage,
  ModelProviderInfo,
  ModelProviderType,
} from '../types.js';
import { ILocalInferenceRuntime, LocalModelManager } from './local-runtime.js';
import { logger } from '../security/logger.js';

export class LlamaCppModelProvider implements IModelProvider, ILocalInferenceRuntime {
  public readonly id: ModelProviderType = 'llama-cpp';
  public readonly name = 'llama.cpp (llama-server, local GGUF)';
  public readonly runtimeType = 'llama_cpp' as const;
  public readonly modelIdentifier: string;
  private hostUrl: string;

  constructor(model: string = 'qwen2.5-0.5b-instruct-q4_k_m.gguf', hostUrl?: string) {
    this.modelIdentifier = model;
    // llama-server's default port is 8080; RARE's own dev server also uses 8080,
    // so the documented RARE default is 8081 to avoid a collision.
    this.hostUrl = (hostUrl || process.env.LLAMACPP_HOST || 'http://127.0.0.1:8081').replace(/\/+$/, '');
    LocalModelManager.getInstance().registerRuntime(this);
  }

  public get endpointUrl(): string {
    return this.hostUrl;
  }

  public getHostUrl(): string {
    return this.hostUrl;
  }

  public setHostUrl(url: string): void {
    this.hostUrl = url.replace(/\/+$/, '');
  }

  public async isReachable(): Promise<boolean> {
    return this.pingServer();
  }

  private async pingServer(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1200);
      if (typeof timeoutId.unref === 'function') timeoutId.unref();
      const res = await fetch(`${this.hostUrl}/v1/models`, { signal: controller.signal });
      clearTimeout(timeoutId);
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * llama-server exposes the loaded GGUF as a single model in `/v1/models`.
   * There is no "pull" concept — the operator starts the server with a model
   * file — so this reports what the running server actually has loaded.
   */
  public async getInstalledModels(): Promise<LocalInstalledModel[]> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      if (typeof timeoutId.unref === 'function') timeoutId.unref();
      const res = await fetch(`${this.hostUrl}/v1/models`, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (!res.ok) return [];
      const data: any = await res.json();
      const list: any[] = Array.isArray(data?.data) ? data.data : [];
      return list.map((m) => ({
        name: String(m?.id || this.modelIdentifier),
        sizeBytes: 0,
        format: 'GGUF',
        quantization: 'GGUF (operator-supplied)',
        paramSize: 'unknown',
        modifiedAt: Date.now(),
      })) as LocalInstalledModel[];
    } catch {
      return [];
    }
  }

  public async checkAvailability(forceLiveProbe = false): Promise<ModelProviderInfo> {
    const reachable = await this.pingServer();
    const base: ModelProviderInfo = {
      id: this.id,
      name: this.name,
      modelIdentifier: this.modelIdentifier,
      isAvailable: reachable,
      isConfigured: reachable,
      supportsFunctionCalling: false,
      supportsStreaming: true,
      license: 'Open-Weights / Self-Hosted GGUF (100% free local compute)',
      freeTierStatus: {
        isFree: true,
        quotaNotes: reachable
          ? 'Local llama-server reachable — hardware bound, zero network cost.'
          : `No llama-server detected at ${this.hostUrl}.`,
        rateLimitNotes: 'Hardware bound; offline capable',
      },
      statusMessage: reachable
        ? `Operational: llama-server responded at ${this.hostUrl}.`
        : `llama-server not reachable at ${this.hostUrl}. Start it with: llama-server -m <model>.gguf --port 8081`,
    };
    if (forceLiveProbe) {
      logger.info('LlamaCppModelProvider', base.statusMessage);
    }
    return base;
  }

  public async generate(
    prompt: string | ModelMessage[],
    config?: ModelGenerationConfig
  ): Promise<ModelGenerationResult> {
    const startTime = Date.now();
    if (!(await this.pingServer())) {
      throw new Error(`LlamaCppModelProvider: no llama-server reachable at ${this.hostUrl}.`);
    }

    const messages: Array<{ role: string; content: string }> = [];
    if (config?.systemInstruction) {
      messages.push({ role: 'system', content: config.systemInstruction });
    }
    if (typeof prompt === 'string') {
      messages.push({ role: 'user', content: prompt });
    } else {
      for (const m of prompt) {
        messages.push({ role: m.role === 'model' ? 'assistant' : m.role, content: m.content });
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    if (typeof timer.unref === 'function') timer.unref();

    let res: Response;
    try {
      res = await fetch(`${this.hostUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.modelIdentifier,
          messages,
          temperature: config?.temperature ?? 0.7,
          top_p: config?.topP,
          max_tokens: config?.maxOutputTokens,
          stream: false,
        }),
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`LlamaCppModelProvider: HTTP ${res.status} from ${this.hostUrl}. ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content?.trim() || '';

    return {
      text,
      provider: this.id,
      model: this.modelIdentifier,
      latencyMs: Date.now() - startTime,
      tokenUsage: {
        promptTokens: data.usage?.prompt_tokens ?? 0,
        completionTokens: data.usage?.completion_tokens ?? 0,
        totalTokens: data.usage?.total_tokens ?? 0,
      },
      isSimulated: false,
      costEstimateUSD: 0,
    };
  }
}
