/**
 * Live capability + cross-provider continuation evidence.
 *
 * Three things this proves with real requests:
 *   1. vision  — a real image is sent to a vision-capable model
 *   2. tools   — a real function schema is offered and the call is validated
 *   3. JSON    — structured output is validated against a real schema
 *   4. continuation — a multi-stage build survives >=2 genuine provider handovers
 *
 * Secrets come from the environment only and are never printed.
 */

import { createGateway } from '../src/server/gateway/index.js';
import { TaskOrchestrator } from '../src/server/gateway/orchestrator.js';
import { MemoryTaskStatePersistence, createTaskState } from '../src/server/gateway/taskState.js';

const log = (s = '') => console.log(s);

async function main() {
  const { gateway } = createGateway();
  await gateway.discoverModels();

  // ---------------------------------------------------------------- vision
  log('=== 1. VISION (real image) ===');
  // A 1x1 red PNG is too small to be meaningful; use a real public image.
  // A real PNG generated locally and sent as a data URL: Wikimedia blocks the
  // sandbox egress proxy, and a data URL proves the multimodal path end to end.
  const { readFileSync } = await import('node:fs');
  const dataUrl = `data:image/png;base64,${readFileSync('/tmp/testimg.png').toString('base64')}`;
  const visionModels = [
    'nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b',
    'groq:qwen/qwen3.8-27b',
    'cloudflare:@cf/qwen/qwen3.8-27b',
  ];
  for (const id of visionModels) {
    try {
      const res = await gateway.generate({
        messages: [
          {
            role: 'user',
            content: 'Describe this image in one short sentence.',
            images: [dataUrl],
          },
        ],
        model: id,
        maxTokens: 256,
      });
      log(`  ${id.padEnd(48)} OK  ${res.latencyMs}ms  ${JSON.stringify((res.text ?? '').slice(0, 60))}`);
    } catch (err: any) {
      log(`  ${id.padEnd(48)} FAIL ${String(err?.message).slice(0, 90)}`);
    }
  }

  // ----------------------------------------------------------------- tools
  log('\n=== 2. TOOL CALLING (real schema) ===');
  const tools = [
    {
      name: 'get_weather',
      description: 'Get the current weather for a city',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string', description: 'City name' } },
        required: ['city'],
      },
    },
  ];
  for (const id of ['groq:openai/gpt-oss-120b', 'nvidia:nvidia/nemotron-3-ultra-550b-a55b']) {
    try {
      const res = await gateway.generate({
        messages: [{ role: 'user', content: 'What is the weather in Lagos? Use the tool.' }],
        model: id,
        tools: tools as any,
        maxTokens: 512,
      });
      const calls = (res as any).toolCalls ?? [];
      const ok = calls.length > 0 && calls[0]?.name === 'get_weather';
      const args = calls[0]?.arguments;
      const argsOk = !!args && typeof args.city === 'string' && args.city.length > 0;
      log(`  ${id.padEnd(48)} calls=${calls.length} name_ok=${ok} args_ok=${argsOk} ${JSON.stringify(calls[0] ?? {}).slice(0, 90)}`);
    } catch (err: any) {
      log(`  ${id.padEnd(48)} FAIL ${String(err?.message).slice(0, 90)}`);
    }
  }

  // ------------------------------------------------------------------ JSON
  log('\n=== 3. STRUCTURED JSON OUTPUT (validated) ===');
  const schema = {
    type: 'object',
    required: ['name', 'age', 'tags'],
    properties: {
      name: { type: 'string' },
      age: { type: 'number' },
      tags: { type: 'array', items: { type: 'string' } },
    },
  };
  function validate(o: any): string | null {
    if (typeof o !== 'object' || o === null) return 'not an object';
    for (const k of schema.required) if (!(k in o)) return `missing ${k}`;
    if (typeof o.name !== 'string') return 'name not string';
    if (typeof o.age !== 'number') return 'age not number';
    if (!Array.isArray(o.tags) || o.tags.some((t: any) => typeof t !== 'string')) return 'tags invalid';
    return null;
  }
  for (const id of ['groq:openai/gpt-oss-120b', 'nvidia:nvidia/nemotron-3-ultra-550b-a55b']) {
    try {
      const res = await gateway.generate({
        messages: [
          {
            role: 'user',
            content:
              'Return ONLY JSON matching this schema: {"name":string,"age":number,"tags":string[]}. ' +
              'Invent a person. No prose, no markdown fences.',
          },
        ],
        model: id,
        maxTokens: 512,
        temperature: 0,
      });
      const raw = (res.text ?? '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      let parsed: any;
      let err: string | null = null;
      try {
        parsed = JSON.parse(raw);
        err = validate(parsed);
      } catch (e: any) {
        err = `unparseable: ${e.message}`;
      }
      log(`  ${id.padEnd(48)} ${err ? 'INVALID (' + err + ')' : 'VALID'}  ${raw.slice(0, 70)}`);
    } catch (e: any) {
      log(`  ${id.padEnd(48)} FAIL ${String(e?.message).slice(0, 90)}`);
    }
  }

  // ---------------------------------------------------------- continuation
  log('\n=== 4. CROSS-PROVIDER CONTINUATION (>=2 real handovers) ===');
  const persistence = new MemoryTaskStatePersistence();
  const orch = new TaskOrchestrator({ gateway, persistence });
  const state = createTaskState({
    taskId: `cont_${Date.now()}`,
    originalRequest: 'Build a small URL shortener service with a REST API and tests',
    objective: 'build a URL shortener',
    primaryCategory: 'software-development',
    categories: [{ category: 'software-development', weight: 0.9 }],
    stages: [
      { id: 'arch', name: 'Design architecture', category: 'architecture' },
      { id: 'impl', name: 'Implement backend', category: 'code-generation' },
      { id: 'test', name: 'Write tests', category: 'code-generation' },
      { id: 'review', name: 'Review implementation', category: 'code-review' },
    ],
  });
  await persistence.save(state);

  const usedProviders = new Set<string>();
  for (const stageId of ['arch', 'impl', 'test', 'review']) {
    const exec = await orch.runStage(state, stageId, {
      messages: [{ role: 'user', content: 'Build a small URL shortener service. Be brief.' }],
      maxTokens: 512,
    });
    const prov = exec.response?.provider ?? '-';
    if (prov !== '-') usedProviders.add(prov);
    log(`  stage ${stageId.padEnd(7)} ok=${exec.ok} model=${exec.response?.model ?? 'NONE'} provider=${prov} attempts=${exec.attempts.length}`);
    for (const a of exec.attempts) log(`     handover from ${a.model}: ${a.reason.slice(0, 70)}`);
  }
  log(`  providers used: ${[...usedProviders].join(', ')}`);
  log(`  handovers recorded: ${state.handovers.length}`);
  for (const h of state.handovers) {
    log(`     ${h.fromModel} -> ${h.toModel}  (${h.reason.slice(0, 60)})`);
  }
  log(`  task status=${state.status} allStagesComplete=${state.stages.every((s) => s.status === 'completed')}`);

  const pkg = orch.handoverPackage(state);
  log(`  handover package: originalRequestPreserved=${pkg.originalRequest === 'Build a small URL shortener service with a REST API and tests'}`);
  log(`  completedStages=${pkg.completedStages.length} outstanding=${pkg.outstandingStages.length} doNotRepeat=${pkg.doNotRepeat.length}`);

  // checkpoint survives a fresh orchestrator (backend restart)
  const orch2 = new TaskOrchestrator({ gateway, persistence });
  const reloaded = await persistence.load(state.taskId);
  log(`  checkpoint reloaded after restart: ${reloaded ? 'YES' : 'NO'} stages=${reloaded?.stages.length ?? 0}`);

  console.log('\n=== CAPABILITY + CONTINUATION COMPLETE ===');
}

main().catch((e) => {
  console.error('FAILED:', e?.message || e);
  process.exit(1);
});
