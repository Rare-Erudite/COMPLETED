/**
 * ModelGateway — the single path to every model.
 *
 * Responsibilities, in order:
 *   1. Build the catalogue from the registered adapters.
 *   2. Ask the router for an ordered, free-only chain.
 *   3. Refuse paid models outright (never a silent downgrade).
 *   4. Walk the chain with bounded failover, recording every attempt.
 *   5. Report truthful per-provider status and health.
 *
 * It never constructs a vendor request itself — that is the adapter's job.
 */

import { AuditLog } from './audit.js';
import { QuotaLedger, FREE_POLICY } from './quota.js';
import { planRoute, isFreeEligible, PROVIDER_PRIORITY } from './router.js';
import {
  PaidModelRefusedError,
  ProviderAuthError,
  ProviderQuotaError,
  type AttemptRecord,
  type ConnectionState,
  type GatewayRequest,
  type GatewayResponse,
  type ModelDescriptor,
  type ProviderAdapter,
  type ProviderHealth,
  type ProviderId,
  type ProviderStatus,
  type StreamDelta,
} from './types.js';

export interface GatewayOptions {
  /** Maximum providers tried in one request. */
  maxAttempts?: number;
  /** Per-attempt timeout in ms. */
  attemptTimeoutMs?: number;
  audit?: AuditLog;
  quota?: QuotaLedger;
}

export class ModelGateway {
  private adapters = new Map<ProviderId, ProviderAdapter>();
  private audit: AuditLog;
  private quota: QuotaLedger;
  private maxAttempts: number;
  private attemptTimeoutMs: number;
  /** Providers that have answered at least one real request in this process. */
  private tested = new Set<ProviderId>();
  /** Providers whose last call failed auth. */
  private authFailed = new Set<ProviderId>();

  constructor(opts: GatewayOptions = {}) {
    this.audit = opts.audit ?? new AuditLog();
    this.quota = opts.quota ?? new QuotaLedger();
    this.maxAttempts = opts.maxAttempts ?? 4;
    this.attemptTimeoutMs = opts.attemptTimeoutMs ?? 60_000;
  }

  register(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  getAdapter(id: ProviderId): ProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  getAudit(): AuditLog {
    return this.audit;
  }

  getQuota(): QuotaLedger {
    return this.quota;
  }

  /** Every model from every registered adapter, in provider-priority order. */
  catalogue(): ModelDescriptor[] {
    const out: ModelDescriptor[] = [];
    for (const id of PROVIDER_PRIORITY) {
      const adapter = this.adapters.get(id);
      if (!adapter) continue;
      out.push(...adapter.listModels());
    }
    return out;
  }

  /** Providers that are configured and still inside their free allowance. */
  private usableProviders(): Set<ProviderId> {
    const usable = new Set<ProviderId>();
    for (const [id, adapter] of this.adapters) {
      if (!adapter.isConfigured()) continue;
      if (!this.quota.canSpend(id)) continue;
      if (this.authFailed.has(id)) continue;
      usable.add(id);
    }
    return usable;
  }

  /**
   * Run one request through the gateway.
   *
   * Throws `PaidModelRefusedError` when a paid model is explicitly requested,
   * and a 503-shaped error when no free provider could answer.
   */
  async generate(req: GatewayRequest): Promise<GatewayResponse> {
    const requestId = req.requestId ?? `gw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const started = Date.now();
    const attempts: AttemptRecord[] = [];

    const plan = planRoute({
      request: req,
      catalogue: this.catalogue(),
      usableProviders: this.usableProviders(),
    });

    if (plan.refusedModel) {
      this.audit.record({
        requestId,
        at: new Date().toISOString(),
        task: req.task ?? 'chat',
        requestedModel: req.model,
        attempts: [],
        totalLatencyMs: Date.now() - started,
        outcome: 'refused',
        error: plan.reason,
      });
      throw new PaidModelRefusedError(plan.refusedModel);
    }

    // Only models whose provider is configured and inside quota are attempted.
    const chain = plan.chain.filter((m) => {
      const adapter = this.adapters.get(m.provider);
      return !!adapter && adapter.isConfigured() && this.quota.canSpend(m.provider);
    });

    let lastError = '';

    for (const model of chain.slice(0, this.maxAttempts)) {
      const adapter = this.adapters.get(model.provider);
      if (!adapter) continue;

      // Second guard: a paid model must never reach an adapter, even if the
      // router were ever changed to return one.
      if (!isFreeEligible(model)) {
        attempts.push({
          provider: model.provider,
          model: model.id,
          ok: false,
          error: 'paid model refused',
          latencyMs: 0,
        });
        continue;
      }

      const attemptStart = Date.now();
      this.quota.record(model.provider);
      try {
        const result = await this.withTimeout(adapter.complete(model, req), this.attemptTimeoutMs);
        const latencyMs = Date.now() - attemptStart;
        attempts.push({ provider: model.provider, model: model.id, ok: true, latencyMs });
        this.tested.add(model.provider);
        this.authFailed.delete(model.provider);

        const response: GatewayResponse = {
          requestId,
          model: model.id,
          provider: model.provider,
          text: result.text,
          toolCalls: result.toolCalls,
          usage: result.usage,
          attempts,
          latencyMs: Date.now() - started,
        };
        this.audit.record({
          requestId,
          at: new Date().toISOString(),
          task: req.task ?? 'chat',
          requestedModel: req.model,
          answeredBy: model.id,
          provider: model.provider,
          attempts,
          totalLatencyMs: response.latencyMs,
          outcome: 'ok',
        });
        return response;
      } catch (err: any) {
        const latencyMs = Date.now() - attemptStart;
        const message = err?.message || String(err);
        lastError = message;
        attempts.push({ provider: model.provider, model: model.id, ok: false, error: message, latencyMs });

        if (err instanceof ProviderAuthError) {
          // A rejected credential will not fix itself within this request.
          this.authFailed.add(model.provider);
        }
        if (err instanceof ProviderQuotaError) {
          // Burn the rest of the window so we stop asking.
          const policy = FREE_POLICY[model.provider];
          if (policy.requestsPerWindow !== null) {
            for (let i = 0; i < policy.requestsPerWindow; i += 1) this.quota.record(model.provider);
          }
        }
        // Any other error: try the next free provider.
      }
    }

    this.audit.record({
      requestId,
      at: new Date().toISOString(),
      task: req.task ?? 'chat',
      requestedModel: req.model,
      attempts,
      totalLatencyMs: Date.now() - started,
      outcome: 'failed',
      error: lastError || 'no free provider available',
    });

    throw Object.assign(
      new Error(
        chain.length === 0
          ? 'No free model provider is configured. Supply a provider credential to enable inference.'
          : `No free provider answered. Last error: ${lastError}`,
      ),
      { statusCode: 503, code: 'GATEWAY_UNAVAILABLE', requestId, attempts },
    );
  }

  /** Streaming variant. Falls back to a single non-streaming call when the
   * chosen adapter has no `stream()` implementation. */
  async *stream(req: GatewayRequest): AsyncGenerator<StreamDelta> {
    const requestId = req.requestId ?? `gw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const plan = planRoute({
      request: req,
      catalogue: this.catalogue(),
      usableProviders: this.usableProviders(),
    });
    if (plan.refusedModel) throw new PaidModelRefusedError(plan.refusedModel);

    const model = plan.chain.find((m) => {
      const a = this.adapters.get(m.provider);
      return !!a && a.isConfigured() && this.quota.canSpend(m.provider) && isFreeEligible(m);
    });

    if (!model) {
      throw Object.assign(new Error('No free model provider is configured.'), {
        statusCode: 503,
        code: 'GATEWAY_UNAVAILABLE',
      });
    }

    const adapter = this.adapters.get(model.provider)!;
    this.quota.record(model.provider);

    if (!adapter.stream) {
      const result = await adapter.complete(model, req);
      yield { requestId, model: model.id, provider: model.provider, delta: result.text, done: false };
      yield { requestId, model: model.id, provider: model.provider, delta: '', done: true };
      return;
    }

    const buffer: string[] = [];
    const result = await adapter.stream(model, req, (d) => buffer.push(d));
    for (const delta of buffer) {
      yield { requestId, model: model.id, provider: model.provider, delta, done: false };
    }
    yield { requestId, model: model.id, provider: model.provider, delta: '', done: true };
    void result;
  }

  /** Truthful status for every registered provider. */
  status(): ProviderStatus[] {
    const out: ProviderStatus[] = [];
    for (const id of PROVIDER_PRIORITY) {
      const adapter = this.adapters.get(id);
      if (!adapter) continue;
      out.push({
        provider: id,
        state: this.stateFor(id, adapter),
        requiredEnv: adapter.requiredEnv,
        models: adapter.listModels(),
        detail: FREE_POLICY[id].note,
      });
    }
    return out;
  }

  private stateFor(id: ProviderId, adapter: ProviderAdapter): ConnectionState {
    if (!FREE_POLICY[id].freeTier) return 'paid_blocked';
    if (this.authFailed.has(id)) return 'auth_failed';
    if (!adapter.isConfigured()) return 'requires_credentials';
    if (!this.quota.canSpend(id)) return 'quota_exhausted';
    return this.tested.has(id) ? 'connected_tested' : 'connected_untested';
  }

  /** Live reachability probe. Touches the network; call on demand only. */
  async health(): Promise<ProviderHealth[]> {
    const out: ProviderHealth[] = [];
    for (const id of PROVIDER_PRIORITY) {
      const adapter = this.adapters.get(id);
      if (!adapter) continue;
      if (!FREE_POLICY[id].freeTier) {
        out.push({
          provider: id,
          state: 'paid_blocked',
          reachable: false,
          detail: 'Paid-only provider; not probed.',
          checkedAt: new Date().toISOString(),
        });
        continue;
      }
      if (!adapter.isConfigured()) {
        out.push({
          provider: id,
          state: 'requires_credentials',
          reachable: false,
          detail: `Missing: ${adapter.requiredEnv.join(', ') || 'credential'}`,
          checkedAt: new Date().toISOString(),
        });
        continue;
      }
      try {
        out.push(await adapter.healthCheck());
      } catch (err: any) {
        out.push({
          provider: id,
          state: 'configured_unavailable',
          reachable: false,
          detail: err?.message || String(err),
          checkedAt: new Date().toISOString(),
        });
      }
    }
    return out;
  }

  private withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Attempt timed out after ${ms}ms`)), ms);
      p.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }
}
