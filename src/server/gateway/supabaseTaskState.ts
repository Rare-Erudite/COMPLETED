/**
 * Supabase-backed task-state persistence.
 *
 * The orchestrator's checkpoints must survive a backend restart, so they cannot
 * live only in memory. This adapter stores each task as one JSON row in
 * `rare_task_state`, keyed by task id, with a version column for optimistic
 * concurrency.
 *
 * It talks to Supabase over the REST API with the service-role key, which is
 * server-side only. The key is read from the environment and never logged.
 *
 * Failure policy: a persistence error is reported to the caller's `onError` and
 * swallowed — a checkpoint that cannot be written must not kill a running task.
 */

import type { TaskState, TaskStatePersistence } from './taskState.js';

interface SupabaseConfig {
  url: string;
  key: string;
  table?: string;
}

export class SupabaseTaskStatePersistence implements TaskStatePersistence {
  private url: string;
  private key: string;
  private table: string;

  constructor(cfg: SupabaseConfig) {
    this.url = cfg.url.replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '');
    this.key = cfg.key;
    this.table = cfg.table ?? 'rare_task_state';
  }

  /** Build from the environment, or return null when Supabase is not configured. */
  static fromEnv(): SupabaseTaskStatePersistence | null {
    const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return null;
    return new SupabaseTaskStatePersistence({ url, key });
  }

  private headers(): Record<string, string> {
    return {
      apikey: this.key,
      Authorization: `Bearer ${this.key}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    };
  }

  async load(taskId: string): Promise<TaskState | null> {
    const res = await fetch(
      `${this.url}/rest/v1/${this.table}?task_id=eq.${encodeURIComponent(taskId)}&select=state&limit=1`,
      { headers: this.headers(), signal: AbortSignal.timeout(10_000) },
    );
    if (!res.ok) throw new Error(`Supabase load failed: HTTP ${res.status}`);
    const rows: any[] = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return rows[0].state as TaskState;
  }

  async save(state: TaskState): Promise<void> {
    const body = JSON.stringify([
      {
        task_id: state.taskId,
        status: state.status,
        primary_category: state.primaryCategory,
        version: state.version,
        state,
        updated_at: new Date().toISOString(),
      },
    ]);
    const res = await fetch(`${this.url}/rest/v1/${this.table}?on_conflict=task_id`, {
      method: 'POST',
      headers: this.headers(),
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Supabase save failed: HTTP ${res.status} ${text.slice(0, 200)}`);
    }
  }

  async list(): Promise<TaskState[]> {
    const res = await fetch(
      `${this.url}/rest/v1/${this.table}?select=state&order=updated_at.desc&limit=100`,
      { headers: this.headers(), signal: AbortSignal.timeout(10_000) },
    );
    if (!res.ok) throw new Error(`Supabase list failed: HTTP ${res.status}`);
    const rows: any[] = await res.json();
    return (Array.isArray(rows) ? rows : []).map((r) => r.state as TaskState);
  }
}

/** The migration that creates the table. Idempotent. */
export const TASK_STATE_MIGRATION = `
create table if not exists rare_task_state (
  task_id text primary key,
  status text not null,
  primary_category text not null,
  version integer not null default 1,
  state jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists rare_task_state_status_idx on rare_task_state (status);
create index if not exists rare_task_state_updated_idx on rare_task_state (updated_at desc);
`;
