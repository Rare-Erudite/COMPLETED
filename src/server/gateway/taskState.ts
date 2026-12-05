/**
 * Persistent task state — how a long-running task survives model handovers.
 *
 * A user asking RARE to build a complete application may take hours and require
 * many model switches. The task must not depend on the memory of one model or
 * one provider session. This store holds everything a fresh model needs to
 * continue: the original request, the plan, which stages are done, which files
 * changed, what failed, and what must not be repeated.
 *
 * Two properties matter most:
 *
 *  1. **Idempotency.** Every stage records a stable `idempotencyKey`. Before a
 *     stage runs, the orchestrator checks whether that key already completed —
 *     so a handover after a crash never re-runs a deployment or a migration.
 *
 *  2. **Durability.** State is written through a pluggable `TaskStatePersistence`
 *     so it can live in Supabase in production and in memory in tests. A
 *     checkpoint is written after every stage transition, not only at the end.
 */

import type { TaskCategory } from './taxonomy.js';

export type StageStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface TaskStage {
  id: string;
  name: string;
  /** The specialist category this stage needs. */
  category: TaskCategory;
  status: StageStatus;
  /** Stable key proving this stage ran exactly once. */
  idempotencyKey: string;
  /** Model that performed the stage, once it has run. */
  model?: string;
  provider?: string;
  /** Files this stage created or modified. */
  filesChanged?: string[];
  /** Commands this stage executed (for the "do not repeat" list). */
  commands?: string[];
  /** Test results, when the stage ran tests. */
  testResults?: { passed: number; failed: number; detail?: string };
  /** Error text when the stage failed. */
  error?: string;
  startedAt?: string;
  completedAt?: string;
  /** Free-form output the next model should read. */
  output?: string;
}

export interface HandoverRecord {
  at: string;
  fromModel?: string;
  fromProvider?: string;
  toModel: string;
  toProvider: string;
  reason: string;
  stageId: string;
}

export interface TaskState {
  taskId: string;
  /** The user's original request, verbatim. Never summarised away. */
  originalRequest: string;
  objective: string;
  requirements: string[];
  constraints: string[];
  /** The dominant task category and the full weighted set. */
  primaryCategory: TaskCategory;
  categories: Array<{ category: TaskCategory; weight: number }>;
  /** Current stage id, or null when the task is complete. */
  currentStage: string | null;
  stages: TaskStage[];
  /** Repository / branch / commit the task is working against. */
  repo?: { branch?: string; commit?: string; files?: string[] };
  /** Conversation context the next model needs. */
  context: string[];
  /** Model decisions, for the audit trail. */
  decisions: Array<{ at: string; model: string; provider: string; stage: string; note: string }>;
  handovers: HandoverRecord[];
  /** Things that must not be repeated (already done). */
  doNotRepeat: string[];
  /** Acceptance criteria for the whole task. */
  acceptanceCriteria: string[];
  status: 'running' | 'paused' | 'completed' | 'failed';
  /** Why the task is paused, when it is. */
  pauseReason?: string;
  createdAt: string;
  updatedAt: string;
  /** Monotonic version, bumped on every save — used for optimistic concurrency. */
  version: number;
}

export interface TaskStatePersistence {
  load(taskId: string): Promise<TaskState | null>;
  save(state: TaskState): Promise<void>;
  list(): Promise<TaskState[]>;
}

/** In-memory persistence. Used by tests and as the fallback when no DB is wired. */
export class MemoryTaskStatePersistence implements TaskStatePersistence {
  private store = new Map<string, TaskState>();
  async load(taskId: string): Promise<TaskState | null> {
    const s = this.store.get(taskId);
    return s ? structuredClone(s) : null;
  }
  async save(state: TaskState): Promise<void> {
    this.store.set(state.taskId, structuredClone(state));
  }
  async list(): Promise<TaskState[]> {
    return [...this.store.values()].map((s) => structuredClone(s));
  }
}

/**
 * A persistence wrapper that writes through to a durable backend (Supabase) and
 * keeps a hot in-memory copy. A backend failure never loses the in-memory state
 * and never throws into the orchestrator — a checkpoint that cannot be persisted
 * is logged, not fatal, because the task must keep running.
 */
export class DurableTaskStatePersistence implements TaskStatePersistence {
  private hot = new Map<string, TaskState>();
  constructor(
    private backend: {
      load(taskId: string): Promise<TaskState | null>;
      save(state: TaskState): Promise<void>;
      list(): Promise<TaskState[]>;
    },
    private onError?: (err: unknown) => void,
  ) {}

  async load(taskId: string): Promise<TaskState | null> {
    const cached = this.hot.get(taskId);
    if (cached) return structuredClone(cached);
    try {
      const fromDb = await this.backend.load(taskId);
      if (fromDb) this.hot.set(taskId, fromDb);
      return fromDb;
    } catch (err) {
      this.onError?.(err);
      return null;
    }
  }

  async save(state: TaskState): Promise<void> {
    this.hot.set(state.taskId, structuredClone(state));
    try {
      await this.backend.save(state);
    } catch (err) {
      this.onError?.(err);
    }
  }

  async list(): Promise<TaskState[]> {
    try {
      const rows = await this.backend.list();
      for (const r of rows) this.hot.set(r.taskId, r);
      return rows;
    } catch (err) {
      this.onError?.(err);
      return [...this.hot.values()];
    }
  }
}

/** Build a fresh task state from a classified request. */
export function createTaskState(input: {
  taskId: string;
  originalRequest: string;
  objective: string;
  primaryCategory: TaskCategory;
  categories: Array<{ category: TaskCategory; weight: number }>;
  stages: Array<{ id: string; name: string; category: TaskCategory }>;
  requirements?: string[];
  constraints?: string[];
  acceptanceCriteria?: string[];
  repo?: TaskState['repo'];
}): TaskState {
  const now = new Date().toISOString();
  return {
    taskId: input.taskId,
    originalRequest: input.originalRequest,
    objective: input.objective,
    requirements: input.requirements ?? [],
    constraints: input.constraints ?? [],
    primaryCategory: input.primaryCategory,
    categories: input.categories,
    currentStage: input.stages[0]?.id ?? null,
    stages: input.stages.map((s) => ({
      id: s.id,
      name: s.name,
      category: s.category,
      status: 'pending' as StageStatus,
      idempotencyKey: `${input.taskId}:${s.id}`,
    })),
    repo: input.repo,
    context: [],
    decisions: [],
    handovers: [],
    doNotRepeat: [],
    acceptanceCriteria: input.acceptanceCriteria ?? [],
    status: 'running',
    createdAt: now,
    updatedAt: now,
    version: 1,
  };
}

/**
 * The compact package handed to an incoming model.
 *
 * Deliberately compact: a model that receives the entire history wastes its
 * context. This carries exactly what it needs to continue correctly.
 */
export interface HandoverPackage {
  taskId: string;
  originalRequest: string;
  objective: string;
  primaryCategory: TaskCategory;
  currentStage: { id: string; name: string; category: TaskCategory } | null;
  completedStages: Array<{ id: string; name: string; model?: string; output?: string }>;
  outstandingStages: Array<{ id: string; name: string; category: TaskCategory }>;
  filesChanged: string[];
  doNotRepeat: string[];
  lastError?: string;
  nextAction: string;
  acceptanceCriteria: string[];
  context: string[];
}

export function buildHandoverPackage(state: TaskState): HandoverPackage {
  const current = state.stages.find((s) => s.id === state.currentStage) ?? null;
  const completed = state.stages.filter((s) => s.status === 'completed');
  const outstanding = state.stages.filter((s) => s.status === 'pending' || s.status === 'running');
  const filesChanged = [...new Set(state.stages.flatMap((s) => s.filesChanged ?? []))];
  const lastFailed = [...state.stages].reverse().find((s) => s.status === 'failed');

  return {
    taskId: state.taskId,
    originalRequest: state.originalRequest,
    objective: state.objective,
    primaryCategory: state.primaryCategory,
    currentStage: current ? { id: current.id, name: current.name, category: current.category } : null,
    completedStages: completed.map((s) => ({ id: s.id, name: s.name, model: s.model, output: s.output })),
    outstandingStages: outstanding.map((s) => ({ id: s.id, name: s.name, category: s.category })),
    filesChanged,
    doNotRepeat: state.doNotRepeat,
    lastError: lastFailed?.error,
    nextAction: current
      ? `Continue stage "${current.name}" (${current.category}).`
      : 'All stages complete — verify acceptance criteria.',
    acceptanceCriteria: state.acceptanceCriteria,
    context: state.context,
  };
}

/** Render a handover package as the system prompt an incoming model receives. */
export function renderHandoverPrompt(pkg: HandoverPackage): string {
  const lines: string[] = [];
  lines.push('You are continuing a long-running task that another model started.');
  lines.push('');
  lines.push(`ORIGINAL USER REQUEST:\n${pkg.originalRequest}`);
  lines.push('');
  lines.push(`OBJECTIVE: ${pkg.objective}`);
  lines.push(`PRIMARY TASK CATEGORY: ${pkg.primaryCategory}`);
  if (pkg.currentStage) {
    lines.push(`CURRENT STAGE: ${pkg.currentStage.name} (${pkg.currentStage.category})`);
  }
  if (pkg.completedStages.length) {
    lines.push('');
    lines.push('ALREADY COMPLETED (do NOT repeat these):');
    for (const s of pkg.completedStages) {
      lines.push(`  - ${s.name}${s.model ? ` [by ${s.model}]` : ''}${s.output ? `: ${s.output.slice(0, 200)}` : ''}`);
    }
  }
  if (pkg.outstandingStages.length) {
    lines.push('');
    lines.push('STILL OUTSTANDING:');
    for (const s of pkg.outstandingStages) lines.push(`  - ${s.name} (${s.category})`);
  }
  if (pkg.filesChanged.length) {
    lines.push('');
    lines.push(`FILES ALREADY CHANGED: ${pkg.filesChanged.join(', ')}`);
  }
  if (pkg.doNotRepeat.length) {
    lines.push('');
    lines.push('DO NOT REPEAT:');
    for (const d of pkg.doNotRepeat) lines.push(`  - ${d}`);
  }
  if (pkg.lastError) {
    lines.push('');
    lines.push(`LAST ERROR: ${pkg.lastError}`);
  }
  if (pkg.acceptanceCriteria.length) {
    lines.push('');
    lines.push('ACCEPTANCE CRITERIA:');
    for (const a of pkg.acceptanceCriteria) lines.push(`  - ${a}`);
  }
  lines.push('');
  lines.push(`NEXT ACTION: ${pkg.nextAction}`);
  return lines.join('\n');
}
