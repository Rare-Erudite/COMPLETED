/**
 * Per-user model preference.
 *
 * The requirement is precise: a normal user's choice must change the model that
 * actually answers, persist across logout/login and server restart, and never be
 * a process-global setting. This module is the only place a preference is read
 * or written, and it is always keyed by the authenticated account id.
 *
 * Storage: the user's own `settings` blob (`model_preference`), which is already
 * owner-scoped by the persistent store and survives restarts because it lives in
 * Postgres. Nothing here caches across users.
 *
 * Enforcement: a preference is validated against the live gateway catalogue on
 * every write AND on every read. A paid model, an unknown id, or a model on a
 * provider that refused this deployment's credentials is refused — so a stale
 * preference written before a provider went unavailable cannot be used to route
 * to it later.
 */

import type { ModelDescriptor } from '../gateway/types.js';
import { isFreeEligible } from '../gateway/router.js';
import { isProviderUnavailable, unavailabilityReason } from '../gateway/availability.js';

export interface ModelPreference {
  /** `provider:model` id, or null for "let RARE route by task". */
  modelId: string | null;
  updatedAt: string;
}

export interface PreferenceValidation {
  ok: boolean;
  /** The model that will actually be used, when ok. */
  model?: ModelDescriptor;
  /** Why the preference was refused, when not ok. */
  error?: string;
  /** Machine-readable refusal code for the API. */
  code?: 'UNKNOWN_MODEL' | 'PAID_MODEL_REFUSED' | 'PROVIDER_UNAVAILABLE';
}

const SETTINGS_KEY = 'settings';
const PREFERENCE_FIELD = 'model_preference';

/** Minimal shape of the owner-scoped store this module needs. */
export interface OwnedStateStore {
  getOwnedState<T>(ownerId: string, stateKey: string, initialValue: T): Promise<T>;
  updateOwnedState<T>(
    ownerId: string,
    stateKey: string,
    initialValue: T,
    updater: (current: T) => T,
  ): Promise<T>;
}

/**
 * Validate a requested model id against the live catalogue.
 *
 * Order matters: an unavailable provider is reported as such (so the user learns
 * the real reason), then a paid model is refused, then an unknown id.
 */
export function validateModelSelection(
  modelId: string | null | undefined,
  catalogue: ModelDescriptor[],
): PreferenceValidation {
  if (!modelId) return { ok: true };

  const model = catalogue.find((m) => m.id === modelId);
  if (!model) {
    return {
      ok: false,
      code: 'UNKNOWN_MODEL',
      error: `Unknown model "${modelId}". Choose one from the model list.`,
    };
  }
  if (isProviderUnavailable(model.provider)) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      error: `Model "${modelId}" is on an unavailable provider — ${unavailabilityReason(model.provider)}`,
    };
  }
  if (!isFreeEligible(model)) {
    return {
      ok: false,
      code: 'PAID_MODEL_REFUSED',
      error: `Model "${modelId}" is paid-only and cannot be selected on the free tier.`,
    };
  }
  return { ok: true, model };
}

/** Read the stored preference for one account. Never throws on a missing blob. */
export async function readModelPreference(
  store: OwnedStateStore,
  ownerId: string,
): Promise<ModelPreference> {
  const settings = await store.getOwnedState<Record<string, any>>(ownerId, SETTINGS_KEY, {});
  const raw = settings?.[PREFERENCE_FIELD];
  if (raw && typeof raw === 'object' && typeof raw.modelId === 'string') {
    return { modelId: raw.modelId, updatedAt: String(raw.updatedAt || '') };
  }
  return { modelId: null, updatedAt: '' };
}

/**
 * Resolve the model id to send to the gateway for this request.
 *
 * Returns `undefined` when the user has no preference (route by task) OR when
 * the stored preference no longer validates (a provider went unavailable, a
 * model was retired). A stale preference degrades to task routing rather than
 * failing the user's message — but it is never silently used.
 */
export async function resolveRequestedModel(
  store: OwnedStateStore,
  ownerId: string,
  catalogue: ModelDescriptor[],
): Promise<{ requestedModel?: string; stale?: string }> {
  const pref = await readModelPreference(store, ownerId);
  if (!pref.modelId) return {};
  const check = validateModelSelection(pref.modelId, catalogue);
  if (!check.ok) return { stale: pref.modelId };
  return { requestedModel: pref.modelId };
}

/**
 * Persist a validated preference for one account.
 *
 * The caller must have already validated; this re-validates defensively so a
 * direct API call cannot store a paid or unavailable model.
 */
export async function writeModelPreference(
  store: OwnedStateStore,
  ownerId: string,
  modelId: string | null,
  catalogue: ModelDescriptor[],
): Promise<PreferenceValidation> {
  const check = validateModelSelection(modelId, catalogue);
  if (!check.ok) return check;

  await store.updateOwnedState<Record<string, any>>(ownerId, SETTINGS_KEY, {}, (current) => ({
    ...current,
    [PREFERENCE_FIELD]: {
      modelId: modelId ?? null,
      updatedAt: new Date().toISOString(),
    },
  }));
  return { ok: true, model: check.model };
}
