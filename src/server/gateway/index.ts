/**
 * Gateway factory.
 *
 * Registers every adapter once and returns a ready ModelGateway. Callers get a
 * single object; they never construct adapters themselves.
 */

import { ModelGateway, type GatewayOptions } from './ModelGateway.js';
import { GroqAdapter } from './adapters/groq.js';
import { CloudflareAdapter } from './adapters/cloudflare.js';
import { OpenRouterAdapter } from './adapters/openrouter.js';
import { OllamaCloudAdapter } from './adapters/ollama-cloud.js';
import { HuggingFaceAdapter } from './adapters/huggingface.js';
import { CerebrasAdapter } from './adapters/cerebras.js';
import { SambaNovaAdapter } from './adapters/sambanova.js';
import { NvidiaAdapter } from './adapters/nvidia.js';
import { GeminiAdapter } from './adapters/gemini.js';
import { AnthropicAdapter } from './adapters/anthropic.js';
import { OpenAIAdapter } from './adapters/openai.js';
import { LocalAdapter } from './adapters/local.js';

export * from './types.js';
export { ModelGateway } from './ModelGateway.js';
export { QuotaLedger, FREE_POLICY } from './quota.js';
export { AuditLog, redactSecrets } from './audit.js';
export { planRoute, PROVIDER_PRIORITY, isFreeEligible } from './router.js';
export { LocalAdapter } from './adapters/local.js';
export * from './taxonomy.js';
export * from './capability.js';
export * from './taskState.js';
export * from './orchestrator.js';
export * from './benchmark.js';

export interface GatewayBundle {
  gateway: ModelGateway;
  local: LocalAdapter;
}

export function createGateway(opts: GatewayOptions = {}): GatewayBundle {
  const gateway = new ModelGateway(opts);
  const local = new LocalAdapter();

  gateway.register(new GroqAdapter());
  gateway.register(new CerebrasAdapter());
  gateway.register(new CloudflareAdapter());
  gateway.register(new SambaNovaAdapter());
  gateway.register(new NvidiaAdapter());
  gateway.register(new OpenRouterAdapter());
  gateway.register(new HuggingFaceAdapter());
  gateway.register(new OllamaCloudAdapter());
  gateway.register(new GeminiAdapter());
  gateway.register(new AnthropicAdapter());
  gateway.register(new OpenAIAdapter());
  gateway.register(local);

  return { gateway, local };
}
