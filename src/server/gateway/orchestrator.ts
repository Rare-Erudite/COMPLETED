/**
 * Task orchestrator — task-aware routing, category-specific failover, and
 * multi-model handover.
 *
 * This is the layer that makes RARE a unified intelligent system rather than an
 * API aggregator. It:
 *
 *   1. Classifies the request (taxonomy.ts).
 *   2. Picks the strongest *available* specialist for the dominant category
 *      (capability.ts), not the next model in a global list.
 *   3. On failure or quota exhaustion, walks DOWN THE SAME CATEGORY's ranking —
 *      a coding task never silently drops to a weak general-chat model while
 *      strong coding models remain.
 *   4. Records every handover and persists the task state so a fresh model can
 *      continue (taskState.ts).
 *   5. Distinguishes "this stage finished" from "the whole task is done".
 *
 * It never calls a provider itself — it asks the ModelGateway, which owns the
 * adapters, the quota ledger and the paid-model refusal.
 */

import type { ModelGateway } from './ModelGateway.js';
import type { GatewayRequest, GatewayResponse, ModelDescriptor, ProviderId } from './types.js';
import { classifyTask, outputBudget, type TaskCategory, type TaskClassification } from './taxonomy.js';
import { rankForCategory, profileFor, type RankedModel } from './capability.js';
import {
  buildHandoverPackage,
  renderHandoverPrompt,
  type TaskState,
  type TaskStatePersistence,
  type TaskStage,
} from './taskState.js';

export interface OrchestratorOptions {
  gateway: ModelGateway;
  persistence: TaskStatePersistence;
  /** Max models tried within one category before widening. */
  maxCategoryAttempts?: number;
}

export interface SelectionDecision {
  classification: TaskClassification;
  /** The category the router actually routed on. */
  routedCategory: TaskCategory;
  /** The full ranking for that category, best first. */
  ranking: RankedModel[];
  /** The model chosen to run first. */
  chosen: RankedModel | null;
  /** True when no model in the preferred category was available and a weaker
   *  fallback was used. Surfaced honestly, never hidden. */
  usedFallback: boolean;
  /** Human-readable explanation, shown in the UI and the audit log. */
  reason: string;
}

export interface StageExecution {
  stage: TaskStage;
  response: GatewayResponse | null;
  /** Models tried, in order, with the reason each was left. */
  attempts: Array<{ model: string; provider: ProviderId; reason: string }>;
  /** True when the stage completed; false when every specialist was exhausted. */
  ok: boolean;
  /** True when the whole task is now complete (all stages done). */
  taskComplete: boolean;
  /** Set when the task paused because no free specialist could continue. */
  paused: boolean;
  pauseReason?: string;
}

export class TaskOrchestrator {
  private gateway: ModelGateway;
  private persistence: TaskStatePersistence;
  private maxCategoryAttempts: number;

  constructor(opts: OrchestratorOptions) {
    this.gateway = opts.gateway;
    this.persistence = opts.persistence;
    this.maxCategoryAttempts = opts.maxCategoryAttempts ?? 3;
  }

  /**
   * Decide which model should run a request, and why.
   *
   * Pure with respect to the network: it reads the gateway's catalogue and
   * status but sends nothing.
   */
  decide(req: GatewayRequest): SelectionDecision {
    const text = req.messages.map((m) => m.content).join('\n');
    const hasImages = req.messages.some((m) => (m.images?.length ?? 0) > 0);
    const classification = classifyTask(text, req.task, hasImages);

    const catalogue = this.gateway.catalogue();
    const statuses = this.gateway.status();
    const availableProviders = new Set(
      statuses
        .filter((s) => s.state !== 'requires_credentials' && s.state !== 'paid_blocked' && s.state !== 'auth_failed' && s.state !== 'quota_exhausted')
        .map((s) => s.provider as string),
    );
    const unhealthyProviders = new Set(
      statuses.filter((s) => s.state === 'auth_failed' || s.state === 'configured_unavailable').map((s) => s.provider as string),
    );

    // Walk the weighted categories in order; the first one with an available
    // specialist wins. This is what makes routing task-aware rather than global.
    for (const { category } of classification.categories) {
      const ranking = rankForCategory(category, catalogue, {
        availableProviders,
        unhealthyProviders,
        requireCapabilities: classification.requiredCapabilities.filter((c) => c !== 'streaming'),
      });
      const available = ranking.filter((r) => r.available);
      if (available.length > 0) {
        return {
          classification,
          routedCategory: category,
          ranking,
          chosen: available[0],
          usedFallback: false,
          reason: `Task "${category}" → ${available[0].model.id} (${available[0].reason}).`,
        };
      }
    }

    // No specialist available in any preferred category. Widen to any free
    // model, and say so — never pretend a weak fallback is equivalent.
    const anyRanking = rankForCategory(classification.primary, catalogue, {
      availableProviders,
      unhealthyProviders,
    });
    const anyAvailable = anyRanking.filter((r) => r.available);
    if (anyAvailable.length > 0) {
      return {
        classification,
        routedCategory: classification.primary,
        ranking: anyRanking,
        chosen: anyAvailable[0],
        usedFallback: true,
        reason: `No specialist available for "${classification.primary}"; using lower-capability fallback ${anyAvailable[0].model.id}.`,
      };
    }

    return {
      classification,
      routedCategory: classification.primary,
      ranking: anyRanking,
      chosen: null,
      usedFallback: true,
      reason: 'No free model is currently available for this task.',
    };
  }

  /**
   * Run one stage of a task with category-specific failover.
   *
   * The chain is the category ranking, best first. Each model is tried; a model
   * that fails or is exhausted is recorded and the next-best *in the same
   * category* is tried. Only when the whole category is exhausted does the
   * orchestrator widen — and it marks that honestly.
   */
  async runStage(
    state: TaskState,
    stageId: string,
    req: Omit<GatewayRequest, 'model'>,
  ): Promise<StageExecution> {
    const stage = state.stages.find((s) => s.id === stageId);
    if (!stage) throw new Error(`Unknown stage "${stageId}".`);

    // Idempotency: a stage that already completed is never re-run.
    if (stage.status === 'completed') {
      return {
        stage,
        response: null,
        attempts: [],
        ok: true,
        taskComplete: state.stages.every((s) => s.status === 'completed'),
        paused: false,
      };
    }

    const catalogue = this.gateway.catalogue();
    const statuses = this.gateway.status();
    const availableProviders = new Set(
      statuses
        .filter((s) => s.state !== 'requires_credentials' && s.state !== 'paid_blocked' && s.state !== 'auth_failed' && s.state !== 'quota_exhausted')
        .map((s) => s.provider as string),
    );
    const unhealthyProviders = new Set(
      statuses.filter((s) => s.state === 'auth_failed' || s.state === 'configured_unavailable').map((s) => s.provider as string),
    );

    const classification = classifyTask(state.originalRequest, undefined, false);
    const ranking = rankForCategory(stage.category, catalogue, {
      availableProviders,
      unhealthyProviders,
    });
    const chain = ranking.filter((r) => r.available).slice(0, this.maxCategoryAttempts);
    // The gateway's own failover must stay inside this category. Without this,
    // a coding stage that fails would fall through to the gateway's global
    // provider order and could land on a general-chat model.
    const allowedModels = chain.map((r) => r.model.id);

    stage.status = 'running';
    stage.startedAt = new Date().toISOString();
    await this.save(state);

    const attempts: StageExecution['attempts'] = [];

    // Inject the task-state package (Phase 7).
    //
    // Without this a continuing model receives only the current stage's prompt
    // and has no idea what was already built — in a live run the review stage
    // answered "no implementation was provided above to review". The package is
    // prepended as a system message so the incoming model knows the original
    // request, what is done, what must not be repeated, and the next action.
    const priorWork = state.stages.some((s) => s.status === 'completed');
    const stageRequest: Omit<GatewayRequest, 'model'> = priorWork
      ? {
          ...req,
          messages: [
            { role: 'system', content: renderHandoverPrompt(buildHandoverPackage(state)) },
            ...req.messages,
          ],
        }
      : req;

    for (const candidate of chain) {
      const model = candidate.model;
      const budget = outputBudget(classification, {
        reasoningModel: profileFor(model).reasoningModel,
        requested: req.maxTokens,
      });
      try {
        const response = await this.gateway.generate({
          ...stageRequest,
          model: model.id,
          maxTokens: budget,
          allowedModels,
        });
        // A blank visible answer is a failure, not a success (Phase 9).
        if (!response.text?.trim()) {
          attempts.push({ model: model.id, provider: model.provider, reason: 'empty visible response' });
          continue;
        }
        // The gateway may have failed over internally (still inside this
        // category). Record each of those as a handover so the history is
        // complete and the UI can show which models were tried.
        for (const a of response.attempts ?? []) {
          if (a.ok) continue;
          attempts.push({ model: a.model, provider: a.provider, reason: a.error ?? 'failed' });
          state.handovers.push({
            at: new Date().toISOString(),
            fromModel: a.model,
            fromProvider: a.provider,
            toModel: response.model,
            toProvider: response.provider,
            reason: a.error ?? 'failed',
            stageId: stage.id,
          });
        }
        stage.status = 'completed';
        stage.model = response.model;
        stage.provider = response.provider;
        stage.completedAt = new Date().toISOString();
        stage.output = response.text.slice(0, 2000);
        state.decisions.push({
          at: new Date().toISOString(),
          model: response.model,
          provider: response.provider,
          stage: stage.id,
          note: `Completed "${stage.name}" (${candidate.reason}).`,
        });
        state.doNotRepeat.push(`Stage "${stage.name}" already completed by ${response.model}.`);
        this.advance(state);
        await this.save(state);
        return {
          stage,
          response,
          attempts,
          ok: true,
          taskComplete: state.stages.every((s) => s.status === 'completed'),
          paused: false,
        };
      } catch (err: any) {
        const reason = err?.message || String(err);
        attempts.push({ model: model.id, provider: model.provider, reason });
        // Record the handover so the next model knows what was tried.
        state.handovers.push({
          at: new Date().toISOString(),
          fromModel: model.id,
          fromProvider: model.provider,
          toModel: chain[chain.indexOf(candidate) + 1]?.model.id ?? '(none)',
          toProvider: (chain[chain.indexOf(candidate) + 1]?.model.provider ?? 'local') as ProviderId,
          reason,
          stageId: stage.id,
        });
      }
    }

    // Every specialist in this category failed. Pause honestly rather than
    // pretending the stage succeeded.
    stage.status = 'failed';
    stage.error = attempts.map((a) => `${a.model}: ${a.reason}`).join('; ') || 'no specialist available';
    state.status = 'paused';
    state.pauseReason = `No free specialist could complete stage "${stage.name}". Tried: ${attempts.map((a) => a.model).join(', ') || 'none available'}.`;
    await this.save(state);
    return {
      stage,
      response: null,
      attempts,
      ok: false,
      taskComplete: false,
      paused: true,
      pauseReason: state.pauseReason,
    };
  }

  /** Move `currentStage` to the next pending stage, or null when done. */
  private advance(state: TaskState): void {
    const next = state.stages.find((s) => s.status === 'pending');
    state.currentStage = next?.id ?? null;
    // The task is complete only when EVERY stage completed. A stage that failed
    // (and was skipped past) must not let the task report success.
    const allDone = state.stages.every((s) => s.status === 'completed');
    if (allDone) {
      state.status = 'completed';
      state.pauseReason = undefined;
    } else if (!next) {
      state.status = 'paused';
      state.pauseReason = 'Some stages did not complete.';
    }
  }

  private async save(state: TaskState): Promise<void> {
    state.updatedAt = new Date().toISOString();
    state.version += 1;
    await this.persistence.save(state);
  }

  /**
   * Resume a paused task after a provider recovers.
   *
   * Re-checks availability and, if a specialist is back, clears the pause so the
   * next `runStage` can continue from the correct checkpoint. Completed stages
   * are never re-run.
   */
  async resume(taskId: string): Promise<{ resumed: boolean; reason: string }> {
    const state = await this.persistence.load(taskId);
    if (!state) return { resumed: false, reason: `Unknown task "${taskId}".` };
    if (state.status === 'completed') return { resumed: false, reason: 'Task already complete.' };

    const failed = state.stages.find((s) => s.status === 'failed');
    if (failed) {
      // Reset the failed stage to pending so it is retried from its checkpoint.
      failed.status = 'pending';
      failed.error = undefined;
      state.currentStage = failed.id;
    }
    state.status = 'running';
    state.pauseReason = undefined;
    await this.save(state);
    return { resumed: true, reason: `Resumed at stage "${state.currentStage}".` };
  }

  /** The compact package an incoming model receives. */
  handoverPackage(state: TaskState) {
    return buildHandoverPackage(state);
  }

  /** The system prompt an incoming model receives. */
  handoverPrompt(state: TaskState): string {
    return renderHandoverPrompt(buildHandoverPackage(state));
  }

  /** Load a task's state. */
  async load(taskId: string): Promise<TaskState | null> {
    return this.persistence.load(taskId);
  }

  /** All known tasks, for the management UI. */
  async list(): Promise<TaskState[]> {
    return this.persistence.list();
  }
}

/**
 * A default multi-stage plan for a software-building task (Phase 5.3 / 11).
 *
 * The stages map onto specialist categories so each is routed to the right kind
 * of model: architecture → architecture specialist, implementation → coding
 * specialist, and so on.
 */
export function softwareBuildPlan(): Array<{ id: string; name: string; category: TaskCategory }> {
  return [
    { id: 'requirements', name: 'Analyse requirements', category: 'planning' },
    { id: 'architecture', name: 'Design architecture', category: 'architecture' },
    { id: 'backend', name: 'Implement backend', category: 'code-generation' },
    { id: 'frontend', name: 'Implement frontend', category: 'code-generation' },
    { id: 'database', name: 'Add database integration', category: 'code-generation' },
    { id: 'tests', name: 'Write tests', category: 'code-generation' },
    { id: 'debug', name: 'Debug failures', category: 'debugging' },
    { id: 'review', name: 'Review implementation', category: 'code-review' },
    { id: 'docs', name: 'Produce documentation', category: 'document-generation' },
  ];
}
