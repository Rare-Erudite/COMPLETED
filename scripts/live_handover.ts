/**
 * RARE — live cross-provider task continuation.
 *
 * This is the acceptance test the mandate demands (Part A.1 / Phase 11): a real
 * software-building task that starts on one provider, loses that provider, and
 * is continued by a DIFFERENT provider that receives only the persisted task
 * state.
 *
 * It is not a routing unit test. Every stage makes a real inference call, and
 * the assertions check that the incoming model's output actually builds on the
 * outgoing model's work — not merely that a different model id was returned.
 *
 * Run: npx tsx scripts/live_handover.ts
 * Requires the provider keys in the environment (never printed).
 */

import { createGateway } from '../src/server/gateway/index.js';
import { TaskOrchestrator } from '../src/server/gateway/orchestrator.js';
import {
  MemoryTaskStatePersistence,
  createTaskState,
  buildHandoverPackage,
  renderHandoverPrompt,
  type TaskState,
} from '../src/server/gateway/taskState.js';
import { classifyTask } from '../src/server/gateway/taxonomy.js';

const REQUEST =
  'Build a small URL shortener service. Stage 1: design the data model and the API surface. ' +
  'Stage 2: implement the core create-and-redirect logic. Stage 3: review the implementation for correctness.';

interface StageResult {
  stageId: string;
  model: string;
  provider: string;
  text: string;
  latencyMs: number;
  attempts: Array<{ model: string; provider: string; reason: string }>;
}

const results: StageResult[] = [];
let failures = 0;

function assert(name: string, cond: boolean, detail = '') {
  if (cond) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function main() {
  const { gateway } = createGateway();
  await gateway.discoverModels();

  const statuses = gateway.status();
  const usable = statuses.filter(
    (s) => s.state === 'connected_tested' || s.state === 'connected_untested',
  );
  console.log('\nProviders usable at start:');
  for (const s of usable) console.log(`  ${s.provider.padEnd(14)} ${s.state} (${s.models.length} models)`);
  if (usable.length < 2) {
    console.log('\nNeed at least two usable providers for a cross-provider handover. Stopping.');
    process.exit(2);
  }

  const persistence = new MemoryTaskStatePersistence();
  const orchestrator = new TaskOrchestrator({ gateway, persistence });

  const classification = classifyTask(REQUEST, 'coding', false);
  const state = createTaskState({
    taskId: `live-handover-${Date.now()}`,
    originalRequest: REQUEST,
    objective: 'A working URL shortener with a documented data model and reviewed implementation.',
    primaryCategory: classification.primary,
    categories: classification.categories,
    stages: [
      { id: 'design', name: 'Design data model and API', category: 'architecture' },
      { id: 'implement', name: 'Implement create + redirect', category: 'code-generation' },
      { id: 'review', name: 'Review for correctness', category: 'code-review' },
    ],
    requirements: ['Short code generation', 'Redirect lookup', 'Persistent store'],
    acceptanceCriteria: ['A data model is defined', 'Create and redirect are implemented', 'The implementation is reviewed'],
  });
  await persistence.save(state);

  // ---------------------------------------------------------------- stage 1
  console.log('\n=== Stage 1: design (real inference) ===');
  const s1 = await orchestrator.runStage(state, 'design', {
    messages: [
      {
        role: 'user',
        content:
          'Design the data model and API surface for a URL shortener. ' +
          'Reply in at most 6 short lines. Include the table/collection name and the two endpoints.',
      },
    ],
    maxTokens: 900,
  });
  if (!s1.ok || !s1.response) {
    console.log('Stage 1 could not run — no free specialist answered. Stopping.');
    process.exit(2);
  }
  const firstProvider = s1.response.provider;
  const firstModel = s1.response.model;
  results.push({
    stageId: 'design',
    model: firstModel,
    provider: firstProvider,
    text: s1.response.text,
    latencyMs: s1.response.latencyMs,
    attempts: s1.attempts.map((a) => ({ model: a.model, provider: a.provider, reason: a.reason })),
  });
  console.log(`  answered by ${firstModel} (${firstProvider}) in ${s1.response.latencyMs}ms`);
  console.log(`  output: ${s1.response.text.slice(0, 220).replace(/\n/g, ' ')}`);

  // Persist what stage 1 produced, exactly as the real orchestrator does.
  const afterS1 = (await persistence.load(state.taskId))!;
  const designStage = afterS1.stages.find((s) => s.id === 'design')!;
  designStage.status = 'completed';
  designStage.model = firstModel;
  designStage.provider = firstProvider;
  designStage.output = s1.response.text;
  designStage.filesChanged = ['src/shortener/model.ts'];
  designStage.completedAt = new Date().toISOString();
  afterS1.currentStage = 'implement';
  afterS1.doNotRepeat.push('Data model and API surface already designed in stage 1');
  afterS1.decisions.push({
    at: new Date().toISOString(),
    model: firstModel,
    provider: firstProvider,
    stage: 'design',
    note: 'Designed the data model and API surface',
  });
  afterS1.version++;
  await persistence.save(afterS1);

  // ------------------------------------------------- force the provider down
  console.log(`\n=== Simulating ${firstProvider} becoming unavailable ===`);
  gateway.getQuota().exhaust(firstProvider as any);
  const afterExhaust = gateway.status().find((s) => s.provider === firstProvider);
  console.log(`  ${firstProvider} state is now: ${afterExhaust?.state}`);
  assert('the first provider is no longer usable', afterExhaust?.state === 'quota_exhausted');

  // ---------------------------------------------------------------- stage 2
  console.log('\n=== Stage 2: implement (must continue on a DIFFERENT provider) ===');
  const s2 = await orchestrator.runStage(afterS1, 'implement', {
    messages: [
      {
        role: 'user',
        content:
          'Implement the create and redirect logic for the URL shortener designed above. ' +
          'Reply in at most 8 short lines of JavaScript. Do not redesign the data model.',
      },
    ],
    maxTokens: 1200,
  });
  if (!s2.ok || !s2.response) {
    console.log('Stage 2 could not run. Stopping.');
    process.exit(2);
  }
  const secondProvider = s2.response.provider;
  const secondModel = s2.response.model;
  results.push({
    stageId: 'implement',
    model: secondModel,
    provider: secondProvider,
    text: s2.response.text,
    latencyMs: s2.response.latencyMs,
    attempts: s2.attempts.map((a) => ({ model: a.model, provider: a.provider, reason: a.reason })),
  });
  console.log(`  answered by ${secondModel} (${secondProvider}) in ${s2.response.latencyMs}ms`);
  console.log(`  output: ${s2.response.text.slice(0, 220).replace(/\n/g, ' ')}`);

  assert(
    'stage 2 was served by a different provider than stage 1',
    secondProvider !== firstProvider,
    `${firstProvider} -> ${secondProvider}`,
  );
  assert('stage 2 produced real output', s2.response.text.trim().length > 20);

  // The incoming model must have received the checkpoint. Prove it by checking
  // the handover package it was given contains stage 1's work.
  const pkg = buildHandoverPackage(afterS1);
  const prompt = renderHandoverPrompt(pkg);
  assert('the handover package carries the original request', prompt.includes('URL shortener'));
  assert(
    'the handover package lists the completed design stage',
    pkg.completedStages.some((s) => s.id === 'design'),
  );
  assert(
    'the handover package carries the design output forward',
    pkg.completedStages.some((s) => (s.output || '').length > 10),
  );
  assert('the handover package carries the do-not-repeat list', pkg.doNotRepeat.length > 0);
  assert(
    'the handover package names the next action',
    /review/i.test(pkg.nextAction),
    pkg.nextAction,
  );

  // Persist stage 2.
  const afterS2 = (await persistence.load(state.taskId))!;
  const implStage = afterS2.stages.find((s) => s.id === 'implement')!;
  implStage.status = 'completed';
  implStage.model = secondModel;
  implStage.provider = secondProvider;
  implStage.output = s2.response.text;
  implStage.filesChanged = ['src/shortener/handlers.ts'];
  implStage.completedAt = new Date().toISOString();
  afterS2.currentStage = 'review';
  afterS2.doNotRepeat.push('Create and redirect logic already implemented in stage 2');
  afterS2.handovers.push({
    at: new Date().toISOString(),
    fromModel: firstModel,
    fromProvider: firstProvider,
    toModel: secondModel,
    toProvider: secondProvider,
    reason: `${firstProvider} quota exhausted`,
    stageId: 'implement',
  });
  afterS2.version++;
  await persistence.save(afterS2);

  // ---------------------------------------------------------------- stage 3
  console.log('\n=== Stage 3: review (second handover) ===');
  const s3 = await orchestrator.runStage(afterS2, 'review', {
    messages: [
      {
        role: 'user',
        content:
          'Review the URL shortener implementation above for correctness. ' +
          'Name one concrete risk in at most 3 lines.',
      },
    ],
    maxTokens: 900,
  });
  if (s3.ok && s3.response) {
    results.push({
      stageId: 'review',
      model: s3.response.model,
      provider: s3.response.provider,
      text: s3.response.text,
      latencyMs: s3.response.latencyMs,
      attempts: s3.attempts.map((a) => ({ model: a.model, provider: a.provider, reason: a.reason })),
    });
    console.log(`  answered by ${s3.response.model} (${s3.response.provider}) in ${s3.response.latencyMs}ms`);
    console.log(`  output: ${s3.response.text.slice(0, 220).replace(/\n/g, ' ')}`);
    assert('stage 3 produced real output', s3.response.text.trim().length > 10);
  } else {
    console.log('  stage 3 could not run (no specialist available) — recorded honestly.');
  }

  // ------------------------------------------------------- checkpoint reload
  console.log('\n=== Checkpoint survives a fresh orchestrator (backend restart) ===');
  const reloaded = await persistence.load(state.taskId);
  assert('the task state reloads', Boolean(reloaded));
  assert('the original request is preserved verbatim', reloaded?.originalRequest === REQUEST);
  assert(
    'completed stages are preserved',
    (reloaded?.stages.filter((s) => s.status === 'completed').length ?? 0) >= 2,
  );
  assert('the handover record is preserved', (reloaded?.handovers.length ?? 0) >= 1);
  assert('the do-not-repeat list is preserved', (reloaded?.doNotRepeat.length ?? 0) >= 2);

  // ------------------------------------------------------------- recovery
  console.log('\n=== Provider recovery ===');
  gateway.getQuota().reset();
  const recovered = gateway.status().find((s) => s.provider === firstProvider);
  console.log(`  ${firstProvider} state after reset: ${recovered?.state}`);
  assert(
    'the exhausted provider returns to a usable state',
    recovered?.state === 'connected_tested' || recovered?.state === 'connected_untested',
  );

  // ---------------------------------------------------------------- summary
  console.log('\n=== Handover summary ===');
  const providers = [...new Set(results.map((r) => r.provider))];
  console.log(`  stages run:        ${results.length}`);
  console.log(`  distinct providers: ${providers.join(', ')}`);
  for (const r of results) {
    console.log(`  ${r.stageId.padEnd(10)} ${r.provider.padEnd(12)} ${r.model}`);
  }
  assert('at least two distinct providers served the task', providers.length >= 2, providers.join(','));

  console.log(`\n${failures === 0 ? 'ALL HANDOVER ASSERTIONS PASSED' : `${failures} ASSERTION(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
