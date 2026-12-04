/**
 * Per-user model preference — unit tests.
 *
 * These prove the contract the requirement states, without a live provider:
 *   - a preference is stored against one account and read back for that account
 *   - two accounts never see each other's preference
 *   - a paid model is refused on write
 *   - a model on an unavailable provider is refused on write
 *   - a stale preference (provider went unavailable) degrades to task routing
 *     rather than being used
 */
import assert from 'node:assert';
import {
  validateModelSelection,
  readModelPreference,
  writeModelPreference,
  resolveRequestedModel,
} from '../src/server/models/ModelPreference.js';
import type { ModelDescriptor } from '../src/server/gateway/types.js';

/** In-memory stand-in for the owner-scoped persistent store. */
class FakeStore {
  private data = new Map<string, Record<string, any>>();
  async getOwnedState<T>(ownerId: string, key: string, initial: T): Promise<T> {
    const bucket = this.data.get(ownerId);
    return (bucket?.[key] as T) ?? initial;
  }
  async updateOwnedState<T>(ownerId: string, key: string, initial: T, updater: (c: T) => T): Promise<T> {
    const bucket = this.data.get(ownerId) ?? {};
    const next = updater((bucket[key] as T) ?? initial);
    bucket[key] = next as any;
    this.data.set(ownerId, bucket);
    return next;
  }
}

function model(provider: any, id: string, freeEligible = true): ModelDescriptor {
  return {
    id,
    provider,
    vendorModel: id.split(':')[1],
    displayName: id,
    capabilities: ['text'],
    freeEligible,
    priority: 0,
  } as ModelDescriptor;
}

export async function runPerUserModelTests() {
  console.log('\n--- Testing per-user model preference ---');
  const catalogue: ModelDescriptor[] = [
    model('groq', 'groq:openai/gpt-oss-120b'),
    model('gemini', 'gemini:gemini-3.6-flash'),
    model('openai', 'openai:gpt-4o', false), // paid
    model('sambanova', 'sambanova:GLM-5.3'), // unavailable provider
  ];

  // 1. Validation refuses paid and unavailable, accepts free.
  assert.equal(validateModelSelection('openai:gpt-4o', catalogue).code, 'PAID_MODEL_REFUSED');
  assert.equal(validateModelSelection('sambanova:GLM-5.3', catalogue).code, 'PROVIDER_UNAVAILABLE');
  assert.equal(validateModelSelection('nope:nope', catalogue).code, 'UNKNOWN_MODEL');
  assert.equal(validateModelSelection('groq:openai/gpt-oss-120b', catalogue).ok, true);
  console.log('  ✓ paid, unavailable and unknown models are refused; a free model is accepted');

  // 2. A preference is stored per account and read back for that account only.
  const store = new FakeStore();
  const write = await writeModelPreference(store, 'user_A', 'gemini:gemini-3.6-flash', catalogue);
  assert.equal(write.ok, true);
  const a = await readModelPreference(store, 'user_A');
  const b = await readModelPreference(store, 'user_B');
  assert.equal(a.modelId, 'gemini:gemini-3.6-flash');
  assert.equal(b.modelId, null, 'a second account must not inherit the first account\'s preference');
  console.log('  ✓ a preference is per-account; a second account sees none');

  // 3. Writing a paid model is refused and does not overwrite the stored value.
  const paidWrite = await writeModelPreference(store, 'user_A', 'openai:gpt-4o', catalogue);
  assert.equal(paidWrite.ok, false);
  assert.equal((await readModelPreference(store, 'user_A')).modelId, 'gemini:gemini-3.6-flash');
  console.log('  ✓ a paid model cannot be written and leaves the stored preference intact');

  // 4. resolveRequestedModel returns the stored id when it still validates.
  const resolved = await resolveRequestedModel(store, 'user_A', catalogue);
  assert.equal(resolved.requestedModel, 'gemini:gemini-3.6-flash');
  console.log('  ✓ a valid stored preference is returned for the request');

  // 5. A stale preference (its provider is now unavailable) degrades to routing.
  await writeModelPreference(store, 'user_C', 'groq:openai/gpt-oss-120b', catalogue);
  // Simulate the provider going unavailable by removing it from the catalogue.
  const shrunk = catalogue.filter((m) => m.provider !== 'groq');
  const stale = await resolveRequestedModel(store, 'user_C', shrunk);
  assert.equal(stale.requestedModel, undefined, 'a stale preference must not be sent to the gateway');
  assert.equal(stale.stale, 'groq:openai/gpt-oss-120b');
  console.log('  ✓ a stale preference degrades to task routing instead of being used');

  // 6. Clearing the preference returns to automatic routing.
  await writeModelPreference(store, 'user_A', null, catalogue);
  assert.equal((await readModelPreference(store, 'user_A')).modelId, null);
  console.log('  ✓ clearing the preference returns the account to automatic routing');

  console.log('  Per-user model preference: 6 passed, 0 failed');
}
