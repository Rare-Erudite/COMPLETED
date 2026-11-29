/**
 * RARE — llama.cpp chat provider (llama-server, OpenAI-compatible)
 *
 * The chat layer's counterpart to OllamaProvider. It talks to a locally hosted
 * `llama-server` (llama.cpp) instance over its OpenAI-compatible API, so RARE
 * can answer with a real open-weight GGUF model at zero cost and with no paid
 * provider. It is selectable at runtime from the Provider Hub and is used
 * automatically when it is reachable and preferred.
 *
 * Honesty: isAvailable() performs a real probe of `/v1/models`. If no server is
 * reachable the provider reports itself unavailable and the registry falls
 * through to the next provider — it never fabricates a reply.
 */

import { IModelProvider, ModelInfo, GenerationOptions, GenerationResult } from '../types.js';
import { buildPersonaSystemInstruction } from '../../engine/persona.js';

export class LlamaCppProvider implements IModelProvider {
  private baseUrl: string;
  private modelName: string;

  constructor(baseUrl = process.env.LLAMACPP_HOST || 'http://127.0.0.1:8081', modelName = process.env.LLAMACPP_MODEL || 'qwen2.5-0.5b-instruct-q4_k_m.gguf') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.modelName = modelName;
  }

  public async getInfo(): Promise<ModelInfo> {
    const available = await this.isAvailable();
    return {
      id: 'local-llamacpp',
      name: `llama.cpp (${this.modelName})`,
      version: 'llama-server',
      architecture: 'Open-Weight GGUF (llama.cpp runtime)',
      type: 'local_llamacpp',
      requires_api_key: false,
      is_available: available,
      active: available,
      weights_location: available ? `Local GGUF served by llama-server at ${this.baseUrl}` : 'No llama-server reachable',
      execution_environment: available ? 'Local CPU/GPU via llama.cpp' : 'llama-server not running',
      notes: 'Runs a self-contained GGUF model through llama.cpp. Zero cost, no paid provider. Start with: llama-server -m <model>.gguf --port 8081',
    };
  }

  public async isAvailable(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1200);
      const res = await fetch(`${this.baseUrl}/v1/models`, { signal: controller.signal });
      clearTimeout(timeoutId);
      return res.ok;
    } catch {
      return false;
    }
  }

  public async generate(
    prompt: string,
    context?: string,
    options?: GenerationOptions
  ): Promise<GenerationResult> {
    if (!(await this.isAvailable())) {
      throw new Error(`llama-server is not responding at ${this.baseUrl}`);
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000);
    try {
      const personaTone = buildPersonaSystemInstruction(options?.persona);
      const systemPrompt = `${options?.systemPrompt || 'You are RARE, a helpful personal assistant and software builder.'}\n${personaTone}${context ? `\n\nRelevant user memory:\n${context}` : ''}`;
      const history = (options?.conversationHistory || []).map((message) => ({
        role: message.role,
        content: message.content,
      }));
      const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.modelName,
          messages: [
            { role: 'system', content: systemPrompt },
            ...history,
            { role: 'user', content: prompt },
          ],
          stream: false,
          temperature: options?.temperature ?? 0.2,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        throw new Error(`llama.cpp generation failed: HTTP ${res.status}`);
      }

      const data: any = await res.json();
      const reply = data?.choices?.[0]?.message?.content || 'No response generated.';

      return {
        reply,
        thought: `[Local GGUF Model: ${this.modelName}] Generated on local hardware via llama.cpp.`,
        modelUsed: `llama.cpp (${this.modelName})`,
        providerType: 'local_llamacpp',
      };
    } catch (err: any) {
      clearTimeout(timeoutId);
      throw err;
    }
  }
}
