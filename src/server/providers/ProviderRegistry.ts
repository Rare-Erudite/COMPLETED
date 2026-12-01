import { IModelProvider, ModelInfo, GenerationOptions, GenerationResult } from '../types.js';
import { OfflineCognitiveEngine } from './OfflineCognitiveEngine.js';
import { OllamaProvider } from './OllamaProvider.js';
import { LlamaCppProvider } from './LlamaCppProvider.js';
import { GeminiCoprocessorProvider } from './GeminiCoprocessorProvider.js';
import { RareIntelligenceProvider } from './RareIntelligenceProvider.js';
import { LocalTransformersServerProvider } from './LocalTransformersServerProvider.js';
import { MemoryStore } from '../storage/MemoryStore.js';
import { ToolExecutor } from '../tools/ToolExecutor.js';
import { createGateway, type ModelGateway, type LocalAdapter } from '../gateway/index.js';
import { TaskOrchestrator } from '../gateway/orchestrator.js';
import { MemoryTaskStatePersistence, DurableTaskStatePersistence, type TaskStatePersistence } from '../gateway/taskState.js';
import { SupabaseTaskStatePersistence } from '../gateway/supabaseTaskState.js';

export class ProviderRegistry {
  private offlineEngine: OfflineCognitiveEngine;
  private localTransformersProvider: LocalTransformersServerProvider;
  private ollamaProvider: OllamaProvider;
  private llamacppProvider: LlamaCppProvider;
  private geminiProvider: GeminiCoprocessorProvider;
  private rareIntelligenceProvider: RareIntelligenceProvider;
  private preferredProviderId: string = 'local-transformers';
  private lastUsed: { id: string; at: string; usedOfflineFallback: boolean; error?: string } | null = null;
  private lastLoggedProviderId = '';
  /** Central gateway: the single path to every remote model. */
  private gateway: ModelGateway;
  private gatewayLocal: LocalAdapter;
  /** Task-aware routing, category failover and multi-model handover. */
  private orchestrator: TaskOrchestrator;
  private taskPersistence: TaskStatePersistence;

  constructor(memoryStore: MemoryStore, toolExecutor: ToolExecutor) {
    this.offlineEngine = new OfflineCognitiveEngine(memoryStore, toolExecutor);
    this.localTransformersProvider = new LocalTransformersServerProvider();
    this.ollamaProvider = new OllamaProvider();
    this.llamacppProvider = new LlamaCppProvider();
    this.geminiProvider = new GeminiCoprocessorProvider();
    // Optional bridge to the companion RARE-INTELLIGENCE engine. Inert unless
    // RARE_INTELLIGENCE_URL is configured AND the engine is reachable.
    this.rareIntelligenceProvider = new RareIntelligenceProvider();

    // Central model gateway. The local adapter delegates back into this registry
    // so local inference has exactly one code path (no double invocation).
    const bundle = createGateway();
    this.gateway = bundle.gateway;
    this.gatewayLocal = bundle.local;
    this.gatewayLocal.setDelegate(async (req) => {
      const prompt = req.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
      const system = req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      const result = await this.generateLocalOnly(prompt, system || undefined, {
        temperature: req.temperature,
        maxTokens: req.maxTokens,
      });
      return { text: result.reply };
    });

    // Opt-in: set RARE_AUTOLOAD_LOCAL=1 to download/load the free local model at startup.
    if (process.env.RARE_AUTOLOAD_LOCAL === '1') {
      this.localTransformersProvider.preload();
    }

    // Task-aware orchestration. Checkpoints go to Supabase when it is
    // configured, so a long-running task survives a backend restart; otherwise
    // they stay in memory (tests, local dev).
    const supabase = SupabaseTaskStatePersistence.fromEnv();
    this.taskPersistence = supabase
      ? new DurableTaskStatePersistence(supabase, (err) =>
          console.warn('[TaskState] checkpoint persistence failed:', (err as Error)?.message),
        )
      : new MemoryTaskStatePersistence();
    this.orchestrator = new TaskOrchestrator({
      gateway: this.gateway,
      persistence: this.taskPersistence,
    });
  }

  /** Swap in a durable task-state store (e.g. Supabase) after construction. */
  public setTaskPersistence(persistence: TaskStatePersistence): void {
    this.taskPersistence = persistence;
    this.orchestrator = new TaskOrchestrator({
      gateway: this.gateway,
      persistence,
    });
  }

  /** The task-aware orchestrator (specialist routing, handover, checkpoints). */
  public getOrchestrator(): TaskOrchestrator {
    return this.orchestrator;
  }

  public setPreferredProvider(id: string): void {
    this.preferredProviderId = id;
  }

  public getPreferredProvider(): string {
    return this.preferredProviderId;
  }

  /** Which brain answered the most recent chat request (for status/debugging). */
  public getLastUsed() {
    return this.lastUsed;
  }

  public async getAllProviders(): Promise<ModelInfo[]> {
    const list = await Promise.all([
      this.localTransformersProvider.getInfo(),
      this.offlineEngine.getInfo(),
      this.ollamaProvider.getInfo(),
      this.llamacppProvider.getInfo(),
      this.geminiProvider.getInfo(),
      this.rareIntelligenceProvider.getInfo(),
    ]);
    return list;
  }

  public async getActiveProvider(): Promise<{ provider: IModelProvider; info: ModelInfo }> {
    // 0. If local neural transformers model is preferred or available
    if (this.preferredProviderId === 'local-transformers' && (await this.localTransformersProvider.isAvailable())) {
      return {
        provider: this.localTransformersProvider,
        info: await this.localTransformersProvider.getInfo(),
      };
    }

    // 1. If user explicitly preferred local Ollama or Ollama is online and preferred
    if (this.preferredProviderId === 'local-ollama' && (await this.ollamaProvider.isAvailable())) {
      return {
        provider: this.ollamaProvider,
        info: await this.ollamaProvider.getInfo(),
      };
    }

    // 1b. If user explicitly preferred llama.cpp (llama-server)
    if (this.preferredProviderId === 'local-llamacpp' && (await this.llamacppProvider.isAvailable())) {
      return {
        provider: this.llamacppProvider,
        info: await this.llamacppProvider.getInfo(),
      };
    }

    // 2. If user explicitly preferred Gemini coprocessor
    if (this.preferredProviderId === 'gemini-coprocessor' && (await this.geminiProvider.isAvailable())) {
      return {
        provider: this.geminiProvider,
        info: await this.geminiProvider.getInfo(),
      };
    }

    // 2b. Explicit preference for the RARE-INTELLIGENCE engine bridge
    if (this.preferredProviderId === 'rare-intelligence' && this.rareIntelligenceProvider.isConfigured() && (await this.rareIntelligenceProvider.isAvailable())) {
      return {
        provider: this.rareIntelligenceProvider,
        info: await this.rareIntelligenceProvider.getInfo(),
      };
    }

    // 3. Genuine Cloud AI inference via Gemini Coprocessor (when GEMINI_API_KEY is present)
    if (await this.geminiProvider.isAvailable()) {
      return {
        provider: this.geminiProvider,
        info: await this.geminiProvider.getInfo(),
      };
    }

    // 4. Check if local neural transformers model is available (has weights)
    if (await this.localTransformersProvider.isAvailable()) {
      return {
        provider: this.localTransformersProvider,
        info: await this.localTransformersProvider.getInfo(),
      };
    }

    // 5. Check if local Ollama daemon is detected and available
    if (await this.ollamaProvider.isAvailable()) {
      return {
        provider: this.ollamaProvider,
        info: await this.ollamaProvider.getInfo(),
      };
    }

    // 5b. Check if a local llama.cpp llama-server is detected and available
    if (await this.llamacppProvider.isAvailable()) {
      return {
        provider: this.llamacppProvider,
        info: await this.llamacppProvider.getInfo(),
      };
    }

    // 6. RARE-INTELLIGENCE engine bridge — used when configured and reachable
    if (this.rareIntelligenceProvider.isConfigured() && (await this.rareIntelligenceProvider.isAvailable())) {
      return {
        provider: this.rareIntelligenceProvider,
        info: await this.rareIntelligenceProvider.getInfo(),
      };
    }

    // 7. Last resort: rule-based offline engine (not a language model).
    return {
      provider: this.offlineEngine,
      info: await this.offlineEngine.getInfo(),
    };
  }

  /** Other genuine language models to try (in order) if the first choice errors out. */
  private async getRealFallbacks(exclude: IModelProvider): Promise<IModelProvider[]> {
    const out: IModelProvider[] = [];
    const candidates: IModelProvider[] = [
      this.geminiProvider,
      this.localTransformersProvider,
      this.ollamaProvider,
      this.llamacppProvider,
    ];
    for (const candidate of candidates) {
      if (candidate === exclude) continue;
      try {
        if (await candidate.isAvailable()) out.push(candidate);
      } catch {
        // ignore availability errors
      }
    }
    if (
      (this.rareIntelligenceProvider as IModelProvider) !== exclude &&
      this.rareIntelligenceProvider.isConfigured()
    ) {
      try {
        if (await this.rareIntelligenceProvider.isAvailable()) out.push(this.rareIntelligenceProvider);
      } catch {
        // ignore
      }
    }
    return out;
  }

  public async generate(
    prompt: string,
    context?: string,
    options?: GenerationOptions
  ): Promise<GenerationResult> {
    const { provider, info } = await this.getActiveProvider();

    if (this.lastLoggedProviderId !== info.id) {
      console.log(`[ProviderRegistry] Chat is now answered by: ${info.id} (${info.name})`);
      this.lastLoggedProviderId = info.id;
    }

    let firstError = '';
    try {
      const result = await provider.generate(prompt, context, options);
      this.lastUsed = { id: info.id, at: new Date().toISOString(), usedOfflineFallback: info.id === 'rare-offline-cognitive' };
      return result;
    } catch (err: any) {
      firstError = err?.message || String(err);
      console.error(`[ProviderRegistry] Provider "${info.id}" failed: ${firstError}`);
    }

    // Try any other real language model before giving up on genuine AI.
    for (const alt of await this.getRealFallbacks(provider)) {
      try {
        const result = await alt.generate(prompt, context, options);
        const altInfo = await alt.getInfo();
        console.warn(`[ProviderRegistry] Recovered using "${altInfo.id}" after "${info.id}" failed.`);
        this.lastUsed = { id: altInfo.id, at: new Date().toISOString(), usedOfflineFallback: false, error: firstError };
        return result;
      } catch (altErr: any) {
        console.error(`[ProviderRegistry] Fallback provider failed: ${altErr?.message || altErr}`);
      }
    }

    console.warn('[ProviderRegistry] No language model could answer. Using the rule-based offline engine.');
    const fallbackResult = await this.offlineEngine.generate(prompt, context, options);
    this.lastUsed = { id: 'rare-offline-cognitive', at: new Date().toISOString(), usedOfflineFallback: true, error: firstError };
    return {
      ...fallbackResult,
      thought: `[Primary provider failed (${firstError || 'Error'}); fell back to OfflineCognitiveEngine] ${fallbackResult.thought || ''}`.trim(),
      modelUsed: 'offline-cognitive-engine / RARE Native Cognitive Engine',
      providerType: 'offline_cognitive',
    };
  }

  /** Generate only from a real, reachable model provider. HTTP callers use this
   * to ensure a deterministic offline heuristic can never masquerade as AI. */
  public async generateOnline(
    prompt: string,
    context?: string,
    options?: GenerationOptions
  ): Promise<GenerationResult> {
    // 1. The central gateway is the single path to every remote model. It only
    //    ever returns a free-eligible model, and it refuses paid ones outright.
    //    When no remote provider is configured it throws, and we fall through to
    //    the registry's own local chain below — so local inference still works
    //    with no credentials at all.
    const gatewayResult = await this.tryGateway(prompt, context, options);
    if (gatewayResult) return gatewayResult;

    const active = await this.getActiveProvider();
    const preferred = this.preferredProviderId === 'gemini-coprocessor' ? this.geminiProvider
      : this.preferredProviderId === 'local-ollama' ? this.ollamaProvider
      : this.preferredProviderId === 'local-llamacpp' ? this.llamacppProvider
      : this.preferredProviderId === 'rare-intelligence' ? this.rareIntelligenceProvider
      : this.localTransformersProvider;
    const candidates = [
      active.provider,
      preferred,
      this.geminiProvider,
      this.localTransformersProvider,
      this.ollamaProvider,
      this.llamacppProvider,
      this.rareIntelligenceProvider,
    ].filter((provider, index, all) =>
      provider !== this.offlineEngine && all.indexOf(provider) === index,
    );

    for (const provider of candidates) {
      let available = provider === active.provider;
      if (!available) {
        try {
          available = await provider.isAvailable();
        } catch {
          available = false;
        }
      }
      if (!available) continue;

      try {
        const result = await provider.generate(prompt, context, options);
        if (result.providerType === 'offline_cognitive' || !result.reply?.trim()) {
          console.warn(`[ProviderRegistry] Online provider ${provider.constructor.name} returned no usable model response.`);
          continue;
        }
        return result;
      } catch {
        // Provider exceptions can contain request URLs or credentials. Keep the
        // log useful for operations without exposing error payloads or secrets.
        console.warn(`[ProviderRegistry] Online provider ${provider.constructor.name} failed; trying the next available provider.`);
      }
    }

    throw Object.assign(new Error('No online AI provider returned a usable response.'), {
      statusCode: 503,
      code: 'ONLINE_PROVIDER_UNAVAILABLE',
    });
  }

  /**
   * Route one request through the central gateway.
   *
   * Returns null when the gateway has nothing free to try (no remote credential
   * configured, or every free provider is exhausted), so the caller can fall
   * back to the registry's local chain. A paid-model refusal is re-thrown: that
   * is a policy decision, not a reason to silently use something else.
   */
  private async tryGateway(
    prompt: string,
    context?: string,
    options?: GenerationOptions,
  ): Promise<GenerationResult | null> {
    // The gateway exists to reach *remote* models. Local inference is the
    // registry's own chain below, and running it here as well would attempt the
    // same local provider twice for one request. So: no configured remote
    // provider means no gateway call at all.
    const hasRemote = this.gateway
      .status()
      .some((s) => s.provider !== 'local' && s.state !== 'requires_credentials' && s.state !== 'paid_blocked');
    if (!hasRemote) return null;

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
    if (options?.systemPrompt) messages.push({ role: 'system', content: options.systemPrompt });
    if (context) messages.push({ role: 'system', content: context });
    for (const turn of options?.conversationHistory ?? []) {
      messages.push({ role: turn.role, content: turn.content });
    }
    messages.push({ role: 'user', content: prompt });

    try {
      const response = await this.gateway.generate({
        messages,
        // A caller that pins a model must actually get that model. Without
        // this the pin was silently dropped and every request went to the
        // preferred provider — so asking for a Cloudflare model returned a
        // Groq answer while reporting success.
        ...(options?.model ? { model: options.model } : {}),
        task: options?.thinkHarder ? 'reasoning' : 'chat',
        temperature: options?.temperature,
        maxTokens: options?.maxTokens,
      });
      if (!response.text?.trim()) return null;
      this.lastUsed = {
        id: response.model,
        at: new Date().toISOString(),
        usedOfflineFallback: false,
      };
      return {
        reply: response.text,
        modelUsed: response.model,
        providerType: 'openai_compatible',
        toolCalls: response.toolCalls?.map((tc) => ({ tool: tc.name, arguments: tc.arguments })),
      };
    } catch (err: any) {
      if (err?.name === 'PaidModelRefusedError') throw err;
      // No free remote provider available — let the local chain handle it.
      return null;
    }
  }

  /**
   * Streaming generation through the central gateway.
   *
   * This is the path the chat SSE handler uses. It streams from whichever
   * free-eligible model the gateway selects, and reports the model that
   * actually answered so the UI can show it. When no remote provider is
   * configured it falls back to a single non-streaming local answer, so the
   * chat still works offline.
   */
  public async *streamOnline(
    prompt: string,
    context?: string,
    options?: GenerationOptions,
  ): AsyncGenerator<{ delta: string; model?: string; provider?: string; done: boolean }> {
    const hasRemote = this.gateway
      .status()
      .some((s) => s.provider !== 'local' && s.state !== 'requires_credentials' && s.state !== 'paid_blocked');

    if (hasRemote) {
      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
      if (options?.systemPrompt) messages.push({ role: 'system', content: options.systemPrompt });
      if (context) messages.push({ role: 'system', content: context });
      for (const turn of options?.conversationHistory ?? []) {
        messages.push({ role: turn.role, content: turn.content });
      }
      messages.push({ role: 'user', content: prompt });

      try {
        let model: string | undefined;
        let provider: string | undefined;
        for await (const chunk of this.gateway.stream({
          messages,
          task: options?.thinkHarder ? 'reasoning' : 'chat',
          temperature: options?.temperature,
          maxTokens: options?.maxTokens,
        })) {
          model = chunk.model;
          provider = chunk.provider;
          if (chunk.done) {
            this.lastUsed = { id: chunk.model, at: new Date().toISOString(), usedOfflineFallback: false };
            yield { delta: '', model, provider, done: true };
            return;
          }
          if (chunk.delta) yield { delta: chunk.delta, model, provider, done: false };
        }
        return;
      } catch (err: any) {
        if (err?.name === 'PaidModelRefusedError') throw err;
        // Fall through to the local chain below.
      }
    }

    // No remote provider: answer once from the local chain.
    const result = await this.generateOnline(prompt, context, options);
    if (result.providerType === 'offline_cognitive' || !result.reply?.trim()) {
      throw Object.assign(new Error('No online AI provider returned a response.'), { statusCode: 503 });
    }
    yield { delta: result.reply.trim(), model: result.modelUsed, provider: 'local', done: false };
    yield { delta: '', model: result.modelUsed, provider: 'local', done: true };
  }

  /** The central model gateway (status, health, selection, audit). */
  public getGateway(): ModelGateway {
    return this.gateway;
  }

  /**
   * Local-only generation, used by the gateway's local adapter.
   *
   * Deliberately narrow: it never touches a remote provider, so the gateway can
   * call it as a last resort without re-entering the gateway itself.
   *
   * It also never falls back to the rule-based offline engine. That engine is
   * not a language model, and letting it answer here would make an "online"
   * request look successful when no model ran at all — the exact defect this
   * method exists to avoid. When no real local model is available it throws, and
   * the caller reports unavailability honestly.
   */
  private async generateLocalOnly(
    prompt: string,
    context?: string,
    options?: GenerationOptions,
  ): Promise<GenerationResult> {
    const locals: IModelProvider[] = [
      this.localTransformersProvider,
      this.ollamaProvider,
      this.llamacppProvider,
    ].filter((provider, index, all) => all.indexOf(provider) === index);
    for (const provider of locals) {
      try {
        if (!(await provider.isAvailable())) continue;
        const result = await provider.generate(prompt, context, options);
        if (result.reply?.trim()) return result;
      } catch {
        // try the next local provider
      }
    }
    throw Object.assign(new Error('No local language model is available.'), {
      code: 'LOCAL_MODEL_UNAVAILABLE',
    });
  }

  public getOfflineEngine(): OfflineCognitiveEngine {
    return this.offlineEngine;
  }

  public getGeminiProvider(): GeminiCoprocessorProvider {
    return this.geminiProvider;
  }

  public getRareIntelligenceProvider(): RareIntelligenceProvider {
    return this.rareIntelligenceProvider;
  }

  public getLlamaCppProvider(): LlamaCppProvider {
    return this.llamacppProvider;
  }

  public getOllamaProvider(): OllamaProvider {
    return this.ollamaProvider;
  }

  public getLocalTransformersInfo(): Promise<ModelInfo> {
    return this.localTransformersProvider.getInfo();
  }
}
