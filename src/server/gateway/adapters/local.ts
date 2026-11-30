/**
 * Local inference bridge — ONNX / Ollama / llama.cpp on the host.
 *
 * This adapter does not implement inference itself. It delegates to whatever
 * local provider the ProviderRegistry already owns, so there is exactly one
 * local code path. That is the fix for the double-invocation defect: the
 * gateway must never run a local model a second time after the registry has.
 *
 * `isConfigured()` is false until a delegate is injected, which keeps the
 * gateway from claiming a local model it cannot actually reach.
 */

import type {
  GatewayRequest,
  ModelDescriptor,
  ProviderAdapter,
  ProviderHealth,
  ProviderId,
} from '../types.js';

export type LocalDelegate = (req: GatewayRequest) => Promise<{ text: string }>;

const MODELS: ModelDescriptor[] = [
  {
    id: 'local:host',
    provider: 'local',
    vendorModel: 'host',
    displayName: 'Local host model',
    capabilities: ['text'],
    freeEligible: true,
    priority: 0,
  },
];

export class LocalAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'local';
  readonly displayName = 'Local (host)';
  readonly requiredEnv: string[] = [];
  private delegate?: LocalDelegate;

  /** Injected by ProviderRegistry once its local providers are constructed. */
  setDelegate(delegate: LocalDelegate): void {
    this.delegate = delegate;
  }

  isConfigured(): boolean {
    return typeof this.delegate === 'function';
  }

  listModels(): ModelDescriptor[] {
    return MODELS;
  }

  async complete(_model: ModelDescriptor, req: GatewayRequest) {
    if (!this.delegate) throw new Error('local delegate not attached');
    return this.delegate(req);
  }

  async healthCheck(): Promise<ProviderHealth> {
    return {
      provider: 'local',
      state: this.delegate ? 'connected_untested' : 'disconnected',
      reachable: !!this.delegate,
      detail: this.delegate ? 'Local delegate attached.' : 'No local provider attached.',
      checkedAt: new Date().toISOString(),
    };
  }
}
