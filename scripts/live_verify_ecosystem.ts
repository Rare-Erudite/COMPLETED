/**
 * Live verification of the model intelligence ecosystem against real providers.
 *
 * This is NOT a unit test. It uses real credentials and spends real free-tier
 * requests. It is run manually and its output is the evidence for the report.
 *
 * Secrets are read from the environment only and are never printed.
 */

import { createGateway } from '../src/server/gateway/index.js';
import { TaskOrchestrator } from '../src/server/gateway/orchestrator.js';
import { MemoryTaskStatePersistence, createTaskState } from '../src/server/gateway/taskState.js';
import { classifyTask } from '../src/server/gateway/taxonomy.js';
import { rankForCategory } from '../src/server/gateway/capability.js';

const results: string[] = [];
function log(s: string) {
  console.log(s);
  results.push(s);
}

async function main() {
  const { gateway } = createGateway();

  log('=== 1. Live model discovery ===');
  await gateway.discoverModels();
  const catalogue = gateway.catalogue();
  log(`catalogue size after discovery: ${catalogue.length}`);

  log('\n=== 2. Provider status (truthful) ===');
  for (const s of gateway.status()) {
    log(`  ${s.provider.padEnd(14)} ${s.state.padEnd(24)} models=${String(s.models.length).padStart(2)} free=${s.freeTier} billing=${s.requiresBilling}`);
  }

  log('\n=== 3. Live health probes ===');
  const health = await gateway.health();
  for (const h of health) {
    log(`  ${h.provider.padEnd(14)} ${h.state.padEnd(24)} ${h.latencyMs ?? '-'}ms  ${h.detail.slice(0, 70)}`);
  }

  log('\n=== 4. Real inference per provider ===');
  const liveProviders = ['groq', 'gemini', 'nvidia', 'openrouter'] as const;
  for (const p of liveProviders) {
    const r = await gateway.testProvider(p as any);
    if (r.ok) {
      log(`  ${p.padEnd(12)} OK   model=${r.model}  ${r.latencyMs}ms  reply=${JSON.stringify(r.text?.slice(0, 40))}`);
    } else {
      log(`  ${p.padEnd(12)} FAIL ${r.error?.slice(0, 120)}`);
    }
  }

  log('\n=== 5. Task-aware routing decisions ===');
  const orch = new TaskOrchestrator({ gateway, persistence: new MemoryTaskStatePersistence() });
  const probes = [
    'Write a function that reverses a linked list',
    'Design the architecture for a URL shortener at 10k rps',
    'Why does my code throw a TypeError on undefined?',
    'Write a short poem about the sea',
    'What is 17 * 23?',
  ];
  for (const text of probes) {
    const d = orch.decide({ messages: [{ role: 'user', content: text }] });
    log(`  "${text.slice(0, 45)}"`);
    log(`     -> category=${d.routedCategory} chosen=${d.chosen?.model.id ?? 'NONE'} fallback=${d.usedFallback}`);
  }

  log('\n=== 6. Specialist rankings (top 3 per key category) ===');
  for (const cat of ['code-generation', 'reasoning', 'writing', 'vision', 'debugging'] as const) {
    const ranked = rankForCategory(cat, catalogue, { limit: 3 });
    log(`  ${cat}:`);
    for (const r of ranked) log(`     ${r.score}  ${r.model.id}  (${r.source}/${r.confidence})`);
  }

  log('\n=== 7. Real multi-model handover (3 stages, real providers) ===');
  const persistence = new MemoryTaskStatePersistence();
  const orch2 = new TaskOrchestrator({ gateway, persistence });
  const state = createTaskState({
    taskId: `live_${Date.now()}`,
    originalRequest: 'Build a small URL shortener service',
    objective: 'build a URL shortener',
    primaryCategory: 'software-development',
    categories: [{ category: 'software-development', weight: 0.9 }],
    stages: [
      { id: 'arch', name: 'Design architecture', category: 'architecture' },
      { id: 'impl', name: 'Implement backend', category: 'code-generation' },
      { id: 'review', name: 'Review implementation', category: 'code-review' },
    ],
  });
  await persistence.save(state);
  for (const stageId of ['arch', 'impl', 'review']) {
    const exec = await orch2.runStage(state, stageId, {
      messages: [{ role: 'user', content: 'Build a small URL shortener service. Be brief.' }],
      maxTokens: 512,
    });
    log(`  stage ${stageId}: ok=${exec.ok} model=${exec.response?.model ?? 'NONE'} provider=${exec.response?.provider ?? '-'} attempts=${exec.attempts.length}`);
    if (exec.attempts.length) {
      for (const a of exec.attempts) log(`     handover from ${a.model}: ${a.reason.slice(0, 60)}`);
    }
  }
  log(`  task status=${state.status} handovers=${state.handovers.length} complete=${state.stages.every((s) => s.status === 'completed')}`);

  log('\n=== 8. Handover package (what a new model receives) ===');
  const pkg = orch2.handoverPackage(state);
  log(`  originalRequest preserved: ${pkg.originalRequest === 'Build a small URL shortener service'}`);
  log(`  completedStages=${pkg.completedStages.length} outstanding=${pkg.outstandingStages.length}`);
  log(`  doNotRepeat entries=${pkg.doNotRepeat.length}`);

  log('\n=== 9. Zero-cost enforcement ===');
  const paid = catalogue.filter((m) => !m.freeEligible);
  log(`  paid-only models declared (never routable): ${paid.length} -> ${paid.map((m) => m.id).join(', ')}`);
  const routable = catalogue.filter((m) => m.freeEligible);
  log(`  free-eligible models: ${routable.length}`);
  const samba = gateway.status().find((s) => s.provider === 'sambanova');
  log(`  sambanova state: ${samba?.state} (must be free_access_unavailable)`);
  const hf = gateway.status().find((s) => s.provider === 'huggingface');
  log(`  huggingface state: ${hf?.state} (free_access_unavailable when HF_TOKEN is set)`);

  log('\n=== 10. Stale Groq models removed ===');
  const groqModels = catalogue.filter((m) => m.provider === 'groq').map((m) => m.vendorModel);
  log(`  groq models: ${groqModels.join(', ')}`);
  log(`  llama-3.3-70b-versatile present: ${groqModels.includes('llama-3.3-70b-versatile')} (must be false)`);
  log(`  llama-3.1-8b-instant present: ${groqModels.includes('llama-3.1-8b-instant')} (must be false)`);

  console.log('\n=== LIVE VERIFICATION COMPLETE ===');
}

main().catch((err) => {
  console.error('LIVE VERIFICATION FAILED:', err?.message || err);
  process.exit(1);
});
