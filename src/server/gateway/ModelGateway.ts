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
import { classifyTask, outputBudget } from './taxonomy.js';
import { profileFor } from './capability.js';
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
  /** Persisted preferred model id (`provider:model`), restored at boot. */
  preferredModel?: string;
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
  /** Providers whose last probe found them unreachable. */
  private unreachable = new Set<ProviderId>();
  /** Rolling average latency per provider, in ms. */
  private latency = new Map<ProviderId, number>();
  /** Last successful inference timestamp per provider. */
  private lastSuccess = new Map<ProviderId, string>();
  /** Model ids that recently timed out, with the time they should be retried. */
  private modelCooldown = new Map<string, number>();
  /** How long a timed-out model is demoted before it is tried again. */
  private static readonly COOLDOWN_MS = 10 * 60 * 1000;
  /** Whether the one-time boot discovery has run. */
  private discoveryDone = false;
  /** Operator-selected preferred model id. */
  private preferredModel?: string;

  constructor(opts: GatewayOptions = {}) {
    this.audit = opts.audit ?? new AuditLog();
    this.quota = opts.quota ?? new QuotaLedger();
    this.maxAttempts = opts.maxAttempts ?? 3;
    // 10s per attempt. Measured live on the deployed account: a healthy Gemini
    // Flash reply arrives in 0.4–1.1s, while a model id that is advertised but
    // not actually serving hangs until the timeout. At 30s one dead id consumed
    // the entire request and the user waited 30s for an answer another provider
    // could have given in under a second. At 10s the worst case over three
    // attempts is 30s and the typical case is about one second.
    this.attemptTimeoutMs = opts.attemptTimeoutMs ?? 10_000;
    this.preferredModel = opts.preferredModel;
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

  /** The operator-selected model, if any. */
  getPreferredModel(): string | undefined {
    return this.preferredModel;
  }

  /**
   * Set the preferred model. Refuses a paid or unknown model so the selection
   * can never be used to smuggle in a paid route.
   */
  setPreferredModel(modelId: string | undefined): { ok: boolean; error?: string } {
    if (!modelId) {
      this.preferredModel = undefined;
      return { ok: true };
    }
    const model = this.catalogue().find((m) => m.id === modelId);
    if (!model) return { ok: false, error: `Unknown model "${modelId}".` };
    if (!isFreeEligible(model)) {
      return { ok: false, error: `Model "${modelId}" is paid-only and cannot be selected.` };
    }
    this.preferredModel = modelId;
    return { ok: true };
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

  /**
   * Ask every adapter that supports it to refresh its model list from the
   * vendor's live `/models` endpoint.
   *
   * This matters because a curated list goes stale: Google retired
   * `gemini-2.5-flash` for new accounts, and a curated id that no longer exists
   * costs a full timeout on every request before failover. Discovery replaces
   * the guess with what the account can actually call. It is best-effort and
   * never throws — a failed refresh leaves the curated list in place.
   */
  async discoverModels(): Promise<void> {
    await Promise.all(
      [...this.adapters.values()].map(async (adapter) => {
        const refreshable = adapter as any;
        if (typeof refreshable.discoverModels !== 'function') return;
        if (typeof refreshable.needsDiscovery === 'function' && !refreshable.needsDiscovery()) return;
        try {
          await refreshable.discoverModels();
        } catch {
          // Best-effort: the curated catalogue stays usable.
        }
      }),
    );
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

  /** Providers known to be failing right now (auth or unreachable). */
  private unhealthyProviders(): Set<ProviderId> {
    const out = new Set<ProviderId>();
    for (const id of this.authFailed) out.add(id);
    for (const id of this.unreachable) out.add(id);
    return out;
  }

  private noteLatency(provider: ProviderId, ms: number): void {
    const prev = this.latency.get(provider);
    // Exponential moving average, weighted toward recent samples.
    this.latency.set(provider, prev == null ? ms : Math.round(prev * 0.7 + ms * 0.3));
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

    // Refresh the catalogue once per process before the first real request, so
    // a retired model id is replaced by one the account can actually call.
    if (!this.discoveryDone) {
      this.discoveryDone = true;
      await this.discoverModels();
    }

    // An operator-selected model is the default when the caller did not pin one.
    const effective: GatewayRequest = {
      ...req,
      model: req.model ?? this.preferredModel,
    };

    const plan = planRoute({
      request: effective,
      catalogue: this.catalogue(),
      usableProviders: this.usableProviders(),
      unhealthyProviders: this.unhealthyProviders(),
      latencyByProvider: this.latency,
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
    // A model that recently timed out is moved to the back of the chain rather
    // than dropped, so it is still tried if nothing else can answer.
    const now = Date.now();
    const allowed = req.allowedModels ? new Set(req.allowedModels) : null;
    const eligible = plan.chain.filter((m) => {
      if (allowed && !allowed.has(m.id)) return false;
      const adapter = this.adapters.get(m.provider);
      return !!adapter && adapter.isConfigured() && this.quota.canSpend(m.provider);
    });
    const chain = [
      ...eligible.filter((m) => (this.modelCooldown.get(m.id) ?? 0) <= now),
      ...eligible.filter((m) => (this.modelCooldown.get(m.id) ?? 0) > now),
    ];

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
        // Phase 9: a reasoning model spends part of its completion budget on
        // hidden reasoning tokens. A flat small cap leaves `content` empty even
        // though the model "answered". Size the budget per model and task, and
        // retry once with a larger budget if the visible answer came back blank.
        const budgeted = this.budgetedRequest(req, model);
        const timeout = this.timeoutFor(model);
        let result = await this.withTimeout(adapter.complete(model, budgeted), timeout);
        if (!result.text?.trim() && profileFor(model).reasoningModel) {
          const retry = this.budgetedRequest(req, model, (budgeted.maxTokens ?? 2048) * 2);
          result = await this.withTimeout(adapter.complete(model, retry), timeout);
        }
        // A blank visible answer is a failure, never a success.
        if (!result.text?.trim() && !result.toolCalls?.length) {
          throw new Error(`${model.id} returned an empty visible response`);
        }
        const latencyMs = Date.now() - attemptStart;
        attempts.push({ provider: model.provider, model: model.id, ok: true, latencyMs });
        this.tested.add(model.provider);
        this.authFailed.delete(model.provider);
        this.unreachable.delete(model.provider);
        this.noteLatency(model.provider, latencyMs);
        this.lastSuccess.set(model.provider, new Date().toISOString());

        // Charge the token budget from the vendor's own usage report.
        if (result.usage?.totalTokens) {
          this.quota.record(model.provider, result.usage.totalTokens);
        }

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
        } else if (err instanceof ProviderQuotaError) {
          // Burn the rest of the window so we stop asking.
          this.quota.exhaust(model.provider);
        } else if (/timed out|unreachable|fetch failed|ENOTFOUND|ECONNREFUSED/i.test(message)) {
          this.unreachable.add(model.provider);
          // A model that timed out is demoted for a while so the next request
          // does not pay the same timeout again. Observed live: gemini-3.8-flash
          // timed out at 30s on every request while 3.6-flash answered in 1.1s.
          if (/timed out/i.test(message)) {
            this.modelCooldown.set(model.id, Date.now() + ModelGateway.COOLDOWN_MS);
          }
        } else if (/\b404\b|no longer available|not found/i.test(message)) {
          // A retired model id. Ask the adapter to refresh its catalogue so the
          // next request uses a live model instead of failing the same way.
          const refreshable = adapter as any;
          if (typeof refreshable.discoverModels === 'function') {
            try {
              await refreshable.discoverModels();
            } catch {
              // Discovery is best-effort; the chain continues either way.
            }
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

  /**
   * Streaming variant with the same failover guarantees as `generate`.
   *
   * It walks the chain until one adapter produces its first delta; a provider
   * that fails before emitting anything is skipped exactly as in `generate`.
   * Adapters without `stream()` are served by a single non-streaming call.
   */
  async *stream(req: GatewayRequest): AsyncGenerator<StreamDelta> {
    const requestId = req.requestId ?? `gw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const effective: GatewayRequest = { ...req, model: req.model ?? this.preferredModel };

    const plan = planRoute({
      request: effective,
      catalogue: this.catalogue(),
      usableProviders: this.usableProviders(),
      unhealthyProviders: this.unhealthyProviders(),
      latencyByProvider: this.latency,
    });
    if (plan.refusedModel) throw new PaidModelRefusedError(plan.refusedModel);

    const chain = plan.chain.filter((m) => {
      const a = this.adapters.get(m.provider);
      return !!a && a.isConfigured() && this.quota.canSpend(m.provider) && isFreeEligible(m);
    });
    // Demote recently timed-out models, same as the non-streaming path.
    const now = Date.now();
    const ordered = [
      ...chain.filter((m) => (this.modelCooldown.get(m.id) ?? 0) <= now),
      ...chain.filter((m) => (this.modelCooldown.get(m.id) ?? 0) > now),
    ];

    if (ordered.length === 0) {
      throw Object.assign(new Error('No free model provider is configured.'), {
        statusCode: 503,
        code: 'GATEWAY_UNAVAILABLE',
      });
    }

    let lastError = '';
    for (const model of ordered.slice(0, this.maxAttempts)) {
      const adapter = this.adapters.get(model.provider)!;
      const attemptStart = Date.now();
      this.quota.record(model.provider);

      try {
        if (!adapter.stream) {
          const result = await this.withTimeout(adapter.complete(model, req), this.timeoutFor(model));
          this.tested.add(model.provider);
          this.authFailed.delete(model.provider);
          this.unreachable.delete(model.provider);
          this.noteLatency(model.provider, Date.now() - attemptStart);
          this.lastSuccess.set(model.provider, new Date().toISOString());
          yield { requestId, model: model.id, provider: model.provider, delta: result.text, done: false };
          yield { requestId, model: model.id, provider: model.provider, delta: '', done: true };
          return;
        }

        // Buffer the first delta so a provider that fails immediately can be
        // skipped without the caller having seen a partial answer.
        const buffer: string[] = [];
        let emitted = false;
        const result = await this.withTimeout(
          adapter.stream(model, req, (d) => {
            buffer.push(d);
            emitted = true;
          }),
          this.timeoutFor(model),
        );
        this.tested.add(model.provider);
        this.authFailed.delete(model.provider);
        this.unreachable.delete(model.provider);
        this.noteLatency(model.provider, Date.now() - attemptStart);
        this.lastSuccess.set(model.provider, new Date().toISOString());
        if (result.usage?.totalTokens) this.quota.record(model.provider, result.usage.totalTokens);

        for (const delta of buffer) {
          yield { requestId, model: model.id, provider: model.provider, delta, done: false };
        }
        yield { requestId, model: model.id, provider: model.provider, delta: '', done: true };
        void emitted;
        return;
      } catch (err: any) {
        const message = err?.message || String(err);
        lastError = message;
        if (err instanceof ProviderAuthError) this.authFailed.add(model.provider);
        else if (err instanceof ProviderQuotaError) this.quota.exhaust(model.provider);
        else if (/timed out|unreachable|fetch failed|ENOTFOUND|ECONNREFUSED/i.test(message)) {
          this.unreachable.add(model.provider);
          if (/timed out/i.test(message)) {
            this.modelCooldown.set(model.id, Date.now() + ModelGateway.COOLDOWN_MS);
          }
        }
        // try the next free provider
      }
    }

    throw Object.assign(new Error(`No free provider answered. Last error: ${lastError}`), {
      statusCode: 503,
      code: 'GATEWAY_UNAVAILABLE',
      requestId,
    });
  }

  /** Truthful status for every registered provider. */
  status(): ProviderStatus[] {
    const out: ProviderStatus[] = [];
    for (const id of PROVIDER_PRIORITY) {
      const adapter = this.adapters.get(id);
      if (!adapter) continue;
      const policy = FREE_POLICY[id];
      out.push({
        provider: id,
        state: this.stateFor(id, adapter),
        requiredEnv: adapter.requiredEnv,
        models: adapter.listModels(),
        detail: policy.note,
        keyUrl: policy.keyUrl,
        freeTier: policy.freeTier,
        requiresBilling: policy.requiresBilling ?? false,
        lastSuccessAt: this.lastSuccess.get(id),
        avgLatencyMs: this.latency.get(id),
      });
    }
    return out;
  }

  private stateFor(id: ProviderId, adapter: ProviderAdapter): ConnectionState {
    const policy = FREE_POLICY[id];
    if (!policy.freeTier) return 'paid_blocked';
    if (this.authFailed.has(id)) return 'auth_failed';
    if (!adapter.isConfigured()) return 'requires_credentials';
    // Credential works but the account cannot run inference without paying.
    // Reported as its own state so the UI never implies the provider is usable.
    if (policy.freeAccessUnavailable) return 'free_access_unavailable';
    if (!this.quota.canSpend(id)) return 'quota_exhausted';
    if (this.unreachable.has(id)) return 'configured_unavailable';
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
      if (FREE_POLICY[id].freeAccessUnavailable) {
        out.push({
          provider: id,
          state: 'free_access_unavailable',
          reachable: true,
          detail: FREE_POLICY[id].note,
          checkedAt: new Date().toISOString(),
        });
        continue;
      }
      const probeStart = Date.now();
      try {
        const health = await adapter.healthCheck();
        health.latencyMs = Date.now() - probeStart;
        if (health.state === 'auth_failed') this.authFailed.add(id);
        else if (health.state === 'configured_unavailable') this.unreachable.add(id);
        else {
          this.authFailed.delete(id);
          this.unreachable.delete(id);
        }
        // Reconcile with the live-verification record. An adapter's healthCheck
        // only proves the credential is accepted by a metadata endpoint; it
        // cannot know that a real inference already succeeded in this process.
        // Without this, /api/v1/gateway/health reported `connected_untested`
        // for a provider that /api/v1/gateway/status (and the catalogue counts)
        // correctly reported as `connected_tested` — the same provider showing
        // two different states on two endpoints. The tested set is the single
        // source of truth for "a real request succeeded".
        if (health.state === 'connected_untested' && this.tested.has(id)) {
          health.state = 'connected_tested';
          health.detail = `${health.detail} Live inference verified in this process.`;
        }
        out.push(health);
      } catch (err: any) {
        this.unreachable.add(id);
        out.push({
          provider: id,
          state: 'configured_unavailable',
          reachable: false,
          detail: err?.message || String(err),
          checkedAt: new Date().toISOString(),
          latencyMs: Date.now() - probeStart,
        });
      }
    }
    return out;
  }

  /**
   * Send one tiny real request to a single provider to prove inference works.
   * Used by the model-management UI's "Test provider" button. Never touches a
   * paid provider.
   */
  async testProvider(providerId: ProviderId): Promise<{
    ok: boolean;
    model?: string;
    text?: string;
    latencyMs?: number;
    error?: string;
  }> {
    const adapter = this.adapters.get(providerId);
    if (!adapter) return { ok: false, error: `Unknown provider "${providerId}".` };
    if (!FREE_POLICY[providerId].freeTier) {
      return { ok: false, error: `${providerId} is paid-only and is refused by policy.` };
    }
    if (!adapter.isConfigured()) {
      return { ok: false, error: `Missing credential: ${adapter.requiredEnv.join(', ')}` };
    }
    const model = adapter.listModels().find((m) => isFreeEligible(m));
    if (!model) return { ok: false, error: 'No free-eligible model declared.' };

    const started = Date.now();
    try {
      // A reasoning model needs headroom for hidden reasoning tokens; a 16-token
      // cap made GPT-OSS 120B return an empty visible answer and look broken.
      const probeBudget = profileFor(model).reasoningModel ? 2048 : 64;
      const result = await this.withTimeout(
        adapter.complete(model, {
          messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
          maxTokens: probeBudget,
          temperature: 0,
        }),
        this.timeoutFor(model),
      );
      const latencyMs = Date.now() - started;
      if (!result.text?.trim()) {
        return { ok: false, error: 'Provider returned an empty visible response.', latencyMs };
      }
      this.tested.add(providerId);
      this.authFailed.delete(providerId);
      this.unreachable.delete(providerId);
      this.noteLatency(providerId, latencyMs);
      this.lastSuccess.set(providerId, new Date().toISOString());
      return { ok: true, model: model.id, text: result.text.slice(0, 200), latencyMs };
    } catch (err: any) {
      const message = err?.message || String(err);
      if (err instanceof ProviderAuthError) this.authFailed.add(providerId);
      return { ok: false, error: message, latencyMs: Date.now() - started };
    }
  }

  /**
   * Size the output budget for a model and request (Phase 9).
   *
   * A reasoning model needs headroom for hidden reasoning tokens; a plain chat
   * model does not. The budget therefore depends on the model's profile and the
   * task's complexity, not on one global constant.
   */
  private budgetedRequest(req: GatewayRequest, model: ModelDescriptor, override?: number): GatewayRequest {
    const text = req.messages.map((m) => m.content).join('\n');
    const classification = classifyTask(text, req.task, req.messages.some((m) => (m.images?.length ?? 0) > 0));
    const budget = outputBudget(classification, {
      reasoningModel: profileFor(model).reasoningModel,
      requested: override ?? req.maxTokens,
    });
    return { ...req, maxTokens: budget };
  }

  /**
   * Per-attempt timeout, sized to the model.
   *
   * A small chat model answers in well under a second, so a short timeout keeps
   * a dead id from wasting the request. A large reasoning model (Nemotron 550B,
   * GPT-OSS 120B) legitimately needs longer — measured live, the 550B models
   * exceeded 10s on a real architecture prompt. Timing them out at 10s made a
   * working provider look dead and forced an unnecessary handover.
   */
  private timeoutFor(model: ModelDescriptor): number {
    const profile = profileFor(model);
    if (profile.reasoningModel) return Math.max(this.attemptTimeoutMs, 45_000);
    const params = model.parametersB ?? 0;
    if (params >= 100) return Math.max(this.attemptTimeoutMs, 30_000);
    return this.attemptTimeoutMs;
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
