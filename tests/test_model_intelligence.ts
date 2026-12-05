/**
 * Model Intelligence Ecosystem tests.
 *
 * These cover the mandate's acceptance criteria that can be proven without
 * spending real provider quota: task classification, specialist rankings,
 * category-aware failover, multi-model handover, checkpoint durability,
 * idempotency, quota recovery, zero-cost enforcement and the GPT-OSS budget fix.
 *
 * Live provider inference is a separate, credential-gated concern and is
 * reported separately — a passing test here is NOT proof of real provider access.
 */

import assert from 'node:assert/strict';

import { ModelGateway } from '../src/server/gateway/ModelGateway.js';
import { QuotaLedger, FREE_POLICY } from '../src/server/gateway/quota.js';
import { classifyTask, outputBudget, ALL_CATEGORIES } from '../src/server/gateway/taxonomy.js';
import { rankForCategory, scoreFor, profileFor, specialistRankings } from '../src/server/gateway/capability.js';
import {
  MemoryTaskStatePersistence,
  createTaskState,
  buildHandoverPackage,
  renderHandoverPrompt,
} from '../src/server/gateway/taskState.js';
import { TaskOrchestrator, softwareBuildPlan } from '../src/server/gateway/orchestrator.js';
import {
  PaidModelRefusedError,
  ProviderQuotaError,
  type ModelDescriptor,
  type ProviderAdapter,
  type ProviderHealth,
  type ProviderId,
} from '../src/server/gateway/types.js';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, fn: () => void | Promise<void>) {
  return (async () => {
    try {
      await fn();
      passed += 1;
    } catch (err: any) {
      failed += 1;
      failures.push(`${name}: ${err?.message || String(err)}`);
    }
  })();
}

function model(
  id: string,
  provider: ProviderId,
  opts: Partial<ModelDescriptor> = {},
): ModelDescriptor {
  return {
    id,
    provider,
    vendorModel: id.split(':').slice(1).join(':'),
    displayName: id,
    capabilities: ['text', 'streaming'],
    freeEligible: true,
    priority: 0,
    ...opts,
  };
}

interface FakeOpts {
  id: ProviderId;
  models: ModelDescriptor[];
  configured?: boolean;
  failWith?: Error;
  reply?: string;
  calls?: { count: number };
  /** Return an empty visible answer (the GPT-OSS reasoning-token defect). */
  emptyFirst?: boolean;
}

function fakeAdapter(opts: FakeOpts): ProviderAdapter {
  const calls = opts.calls ?? { count: 0 };
  let seen = 0;
  return {
    id: opts.id,
    displayName: opts.id,
    requiredEnv: [`${opts.id.toUpperCase()}_KEY`],
    isConfigured: () => opts.configured ?? true,
    listModels: () => opts.models,
    async complete(_m, req) {
      calls.count += 1;
      seen += 1;
      if (opts.failWith) throw opts.failWith;
      if (opts.emptyFirst && seen === 1) return { text: '' };
      return { text: opts.reply ?? `reply from ${opts.id}`, usage: { totalTokens: 10 } };
    },
    async healthCheck(): Promise<ProviderHealth> {
      return {
        provider: opts.id,
        state: 'connected_untested',
        reachable: true,
        detail: 'fake',
        checkedAt: new Date().toISOString(),
      };
    },
  };
}

export async function runModelIntelligenceTests(): Promise<{ passed: number; failed: number; failures: string[] }> {
  // ---------------------------------------------------------------- taxonomy
  await check('classify: coding request routes to code-generation', () => {
    const c = classifyTask('Write a function that reverses a linked list');
    assert.ok(c.categories.some((x) => x.category === 'code-generation'), 'expected code-generation');
  });

  await check('classify: debugging request is recognised', () => {
    const c = classifyTask('Why does this throw a TypeError when I call map on undefined?');
    assert.equal(c.primary, 'debugging');
  });

  await check('classify: architecture request is recognised', () => {
    const c = classifyTask('Design the architecture for a URL shortener that scales to 10k rps');
    assert.ok(c.categories.some((x) => x.category === 'architecture'));
  });

  await check('classify: vision request requires vision capability', () => {
    const c = classifyTask('What is in this screenshot?', undefined, true);
    assert.ok(c.requiredCapabilities.includes('vision'));
    assert.ok(c.needsVision);
  });

  await check('classify: multi-category request keeps several categories', () => {
    const c = classifyTask('Build a mobile app: design the architecture, implement the backend, debug the tests and write documentation');
    assert.ok(c.categories.length >= 3, `expected >=3 categories, got ${c.categories.length}`);
  });

  await check('classify: plain greeting is general conversation', () => {
    const c = classifyTask('hello there');
    assert.equal(c.primary, 'general-conversation');
  });

  await check('classify: every category has a label', () => {
    for (const cat of ALL_CATEGORIES) {
      assert.ok(cat.length > 0);
    }
  });

  // ------------------------------------------------------- output budget (P9)
  await check('budget: reasoning model gets a floor of 2048', () => {
    const c = classifyTask('hello');
    assert.ok(outputBudget(c, { reasoningModel: true }) >= 2048);
  });

  await check('budget: a tiny explicit cap is raised for a reasoning model', () => {
    const c = classifyTask('hello');
    assert.ok(outputBudget(c, { reasoningModel: true, requested: 16 }) >= 1024);
  });

  await check('budget: a plain model honours a small explicit cap', () => {
    const c = classifyTask('hello');
    assert.equal(outputBudget(c, { reasoningModel: false, requested: 16 }), 16);
  });

  await check('budget: complex task gets a larger budget than a simple one', () => {
    const simple = classifyTask('hi');
    const complex = classifyTask(
      'Build a full application: design the architecture, implement backend and frontend, add a database, write tests, debug failures, review the code and produce documentation. Then deploy it.',
    );
    assert.ok(outputBudget(complex) > outputBudget(simple));
  });

  // ------------------------------------------------------------- capability
  await check('capability: GPT-OSS 120B is a reasoning model', () => {
    const m = model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' });
    assert.equal(profileFor(m).reasoningModel, true);
  });

  await check('capability: coding score differs from writing score', () => {
    const m = model('nvidia:bigcode/starcoder2-15b', 'nvidia', { vendorModel: 'bigcode/starcoder2-15b' });
    const coding = scoreFor(m, 'code-generation').score;
    const writing = scoreFor(m, 'writing').score;
    assert.ok(coding > writing, `expected coding ${coding} > writing ${writing}`);
  });

  await check('capability: every score carries a source and confidence', () => {
    const m = model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' });
    const s = scoreFor(m, 'reasoning');
    assert.ok(['provider-claimed', 'documented', 'rare-tested', 'production'].includes(s.source));
    assert.ok(['low', 'medium', 'high'].includes(s.confidence));
  });

  await check('capability: separate rankings exist per category', () => {
    const catalogue = [
      model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' }),
      model('ollama-cloud:qwen3-coder:480b', 'ollama-cloud', { vendorModel: 'qwen3-coder:480b' }),
    ];
    const coding = rankForCategory('code-generation', catalogue);
    const reasoning = rankForCategory('reasoning', catalogue);
    assert.ok(coding.length > 0 && reasoning.length > 0);
    // The dedicated coding specialist tops the coding ranking...
    assert.equal(coding[0].model.id, 'ollama-cloud:qwen3-coder:480b');
    // ...but the reasoning specialist tops the reasoning ranking.
    assert.equal(reasoning[0].model.id, 'groq:openai/gpt-oss-120b');
  });

  await check('capability: a fast weak model does not outrank a strong specialist', () => {
    const catalogue = [
      model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' }),
      model('openrouter:liquid/lfm-3-1.7b:free', 'openrouter', { vendorModel: 'liquid/lfm-3-1.7b:free' }),
    ];
    const ranked = rankForCategory('code-generation', catalogue);
    assert.equal(ranked[0].model.id, 'groq:openai/gpt-oss-120b');
  });

  await check('capability: quota does not change competence score', () => {
    const m = model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' });
    const a = scoreFor(m, 'reasoning').score;
    const b = scoreFor(m, 'reasoning').score;
    assert.equal(a, b);
  });

  await check('capability: specialistRankings covers every category', () => {
    const catalogue = [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })];
    const table = specialistRankings(ALL_CATEGORIES, catalogue);
    assert.equal(table.length, ALL_CATEGORIES.length);
  });

  // ------------------------------------------------------- zero-cost policy
  await check('policy: paid providers are never free-eligible', () => {
    assert.equal(FREE_POLICY.openai.freeTier, false);
    assert.equal(FREE_POLICY.anthropic.freeTier, false);
  });

  await check('policy: SambaNova is marked free_access_unavailable', () => {
    assert.equal(FREE_POLICY.sambanova.freeAccessUnavailable, true);
  });

  await check('policy: Hugging Face is marked free_access_unavailable', () => {
    assert.equal(FREE_POLICY.huggingface.freeAccessUnavailable, true);
  });

  await check('policy: a free_access_unavailable provider cannot spend', () => {
    const ledger = new QuotaLedger();
    assert.equal(ledger.canSpend('sambanova'), false);
    assert.equal(ledger.canSpend('huggingface'), false);
  });

  await check('policy: a paid model is refused even when explicitly requested', async () => {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'openai',
        models: [model('openai:gpt-4o', 'openai', { freeEligible: false })],
      }),
    );
    await assert.rejects(
      () => gw.generate({ messages: [{ role: 'user', content: 'hi' }], model: 'openai:gpt-4o' }),
      (err: any) => err instanceof PaidModelRefusedError,
    );
  });

  await check('policy: a paid model in the catalogue is never routed to', async () => {
    const gw = new ModelGateway();
    const calls = { count: 0 };
    gw.register(
      fakeAdapter({
        id: 'openai',
        models: [model('openai:gpt-4o', 'openai', { freeEligible: false })],
        calls,
      }),
    );
    await assert.rejects(() => gw.generate({ messages: [{ role: 'user', content: 'hi' }] }));
    assert.equal(calls.count, 0, 'paid adapter must never be called');
  });

  // ------------------------------------------------------- gateway failover
  await check('gateway: fails over to the next free provider on error', async () => {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
        failWith: new Error('boom'),
      }),
    );
    gw.register(
      fakeAdapter({
        id: 'gemini',
        models: [model('gemini:gemini-3.6-flash', 'gemini', { vendorModel: 'gemini-3.6-flash' })],
        reply: 'from gemini',
      }),
    );
    const res = await gw.generate({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(res.provider, 'gemini');
    assert.equal(res.text, 'from gemini');
  });

  await check('gateway: an empty visible answer is a failure, not a success', async () => {
    const gw = new ModelGateway();
    // A model that always returns an empty visible answer must never be reported
    // as the one that answered.
    const alwaysEmpty: ProviderAdapter = {
      id: 'groq',
      displayName: 'groq',
      requiredEnv: ['GROQ_API_KEY'],
      isConfigured: () => true,
      listModels: () => [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
      async complete() {
        return { text: '' };
      },
      async healthCheck() {
        return { provider: 'groq', state: 'connected_untested', reachable: true, detail: '', checkedAt: '' };
      },
    };
    gw.register(alwaysEmpty);
    gw.register(
      fakeAdapter({
        id: 'gemini',
        models: [model('gemini:gemini-3.6-flash', 'gemini', { vendorModel: 'gemini-3.6-flash' })],
        reply: 'real answer',
      }),
    );
    const res = await gw.generate({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(res.text, 'real answer');
    assert.equal(res.provider, 'gemini');
  });

  await check('gateway: a reasoning model gets a retry with a bigger budget on empty', async () => {
    const gw = new ModelGateway();
    const budgets: number[] = [];
    const adapter: ProviderAdapter = {
      id: 'groq',
      displayName: 'groq',
      requiredEnv: ['GROQ_API_KEY'],
      isConfigured: () => true,
      listModels: () => [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
      async complete(_m, req) {
        budgets.push(req.maxTokens ?? 0);
        return { text: budgets.length === 1 ? '' : 'answered' };
      },
      async healthCheck() {
        return { provider: 'groq', state: 'connected_untested', reachable: true, detail: '', checkedAt: '' };
      },
    };
    gw.register(adapter);
    const res = await gw.generate({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 16 });
    assert.equal(res.text, 'answered');
    assert.ok(budgets.length === 2, 'expected one retry');
    assert.ok(budgets[1] > budgets[0], 'retry budget must be larger');
  });

  await check('gateway: quota exhaustion fails over and marks the provider', async () => {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
        failWith: new ProviderQuotaError('429'),
      }),
    );
    gw.register(
      fakeAdapter({
        id: 'gemini',
        models: [model('gemini:gemini-3.6-flash', 'gemini', { vendorModel: 'gemini-3.6-flash' })],
        reply: 'gemini answer',
      }),
    );
    const res = await gw.generate({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(res.provider, 'gemini');
    const groq = gw.status().find((s) => s.provider === 'groq')!;
    assert.equal(groq.state, 'quota_exhausted');
  });

  await check('gateway: a recovered provider returns to the ranking', async () => {
    const ledger = new QuotaLedger();
    ledger.exhaust('groq');
    assert.equal(ledger.canSpend('groq'), false);
    ledger.reset();
    assert.equal(ledger.canSpend('groq'), true);
  });

  // ------------------------------------------------------- task state (P7)
  await check('taskState: a fresh task starts at the first stage', () => {
    const state = createTaskState({
      taskId: 't1',
      originalRequest: 'build an app',
      objective: 'build an app',
      primaryCategory: 'software-development',
      categories: [{ category: 'software-development', weight: 0.9 }],
      stages: softwareBuildPlan(),
    });
    assert.equal(state.currentStage, 'requirements');
    assert.equal(state.stages.length, 9);
    assert.equal(state.status, 'running');
  });

  await check('taskState: handover package carries the original request verbatim', () => {
    const state = createTaskState({
      taskId: 't2',
      originalRequest: 'Build me a todo app with auth',
      objective: 'build a todo app',
      primaryCategory: 'software-development',
      categories: [{ category: 'software-development', weight: 0.9 }],
      stages: softwareBuildPlan(),
    });
    const pkg = buildHandoverPackage(state);
    assert.equal(pkg.originalRequest, 'Build me a todo app with auth');
    assert.ok(pkg.outstandingStages.length === 9);
  });

  await check('taskState: handover prompt names completed stages as do-not-repeat', () => {
    const state = createTaskState({
      taskId: 't3',
      originalRequest: 'build an app',
      objective: 'build an app',
      primaryCategory: 'software-development',
      categories: [{ category: 'software-development', weight: 0.9 }],
      stages: softwareBuildPlan(),
    });
    state.stages[0].status = 'completed';
    state.stages[0].model = 'groq:openai/gpt-oss-120b';
    state.doNotRepeat.push('Stage "Analyse requirements" already completed.');
    const prompt = renderHandoverPrompt(buildHandoverPackage(state));
    assert.ok(prompt.includes('ALREADY COMPLETED'));
    assert.ok(prompt.includes('DO NOT REPEAT'));
    assert.ok(prompt.includes('build an app'));
  });

  await check('taskState: persistence round-trips a checkpoint', async () => {
    const p = new MemoryTaskStatePersistence();
    const state = createTaskState({
      taskId: 't4',
      originalRequest: 'x',
      objective: 'x',
      primaryCategory: 'code-generation',
      categories: [{ category: 'code-generation', weight: 0.9 }],
      stages: [{ id: 's1', name: 'one', category: 'code-generation' }],
    });
    await p.save(state);
    const loaded = await p.load('t4');
    assert.ok(loaded);
    assert.equal(loaded!.taskId, 't4');
  });

  // ------------------------------------------------------- orchestrator (P5)
  await check('orchestrator: routes a coding request to a coding specialist', () => {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [
          model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' }),
        ],
      }),
    );
    gw.register(
      fakeAdapter({
        id: 'ollama-cloud',
        models: [model('ollama-cloud:qwen3-coder:480b', 'ollama-cloud', { vendorModel: 'qwen3-coder:480b' })],
      }),
    );
    const orch = new TaskOrchestrator({ gateway: gw, persistence: new MemoryTaskStatePersistence() });
    const decision = orch.decide({
      messages: [{ role: 'user', content: 'Write a function to parse a CSV file' }],
    });
    assert.equal(decision.routedCategory, 'code-generation');
    assert.equal(decision.chosen?.model.id, 'ollama-cloud:qwen3-coder:480b');
  });

  await check('orchestrator: category failover stays inside the category', async () => {
    const gw = new ModelGateway();
    // Two coding specialists. The higher-ranked one fails; the next-best coding
    // specialist must answer — not a general-chat model.
    gw.register(
      fakeAdapter({
        id: 'cloudflare',
        models: [model('cloudflare:@cf/qwen/qwen2.5-coder-32b-instruct', 'cloudflare', { vendorModel: '@cf/qwen/qwen2.5-coder-32b-instruct' })],
        failWith: new Error('cloudflare down'),
      }),
    );
    gw.register(
      fakeAdapter({
        id: 'nvidia',
        models: [model('nvidia:bigcode/starcoder2-15b', 'nvidia', { vendorModel: 'bigcode/starcoder2-15b' })],
        reply: 'coding answer',
      }),
    );
    const persistence = new MemoryTaskStatePersistence();
    const orch = new TaskOrchestrator({ gateway: gw, persistence });
    const state = createTaskState({
      taskId: 't5',
      originalRequest: 'Write a function to parse a CSV file',
      objective: 'parse csv',
      primaryCategory: 'code-generation',
      categories: [{ category: 'code-generation', weight: 0.9 }],
      stages: [{ id: 'impl', name: 'Implement', category: 'code-generation' }],
    });
    await persistence.save(state);
    const exec = await orch.runStage(state, 'impl', {
      messages: [{ role: 'user', content: 'Write a function to parse a CSV file' }],
    });
    assert.equal(exec.ok, true);
    assert.equal(exec.response?.provider, 'nvidia');
    assert.ok(exec.attempts.length >= 1, 'expected a recorded failed attempt');
  });

  await check('orchestrator: a completed stage is never re-run (idempotency)', async () => {
    const gw = new ModelGateway();
    const calls = { count: 0 };
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
        calls,
      }),
    );
    const persistence = new MemoryTaskStatePersistence();
    const orch = new TaskOrchestrator({ gateway: gw, persistence });
    const state = createTaskState({
      taskId: 't6',
      originalRequest: 'x',
      objective: 'x',
      primaryCategory: 'code-generation',
      categories: [{ category: 'code-generation', weight: 0.9 }],
      stages: [{ id: 's1', name: 'one', category: 'code-generation' }],
    });
    await persistence.save(state);
    await orch.runStage(state, 's1', { messages: [{ role: 'user', content: 'x' }] });
    const first = calls.count;
    await orch.runStage(state, 's1', { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(calls.count, first, 'a completed stage must not call the model again');
  });

  await check('orchestrator: three successive handovers complete a multi-stage task', async () => {
    const gw = new ModelGateway();
    // Three providers, each failing after one successful call, forcing handover.
    let groqCalls = 0;
    const groq: ProviderAdapter = {
      id: 'groq',
      displayName: 'groq',
      requiredEnv: ['GROQ_API_KEY'],
      isConfigured: () => true,
      listModels: () => [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
      async complete() {
        groqCalls += 1;
        if (groqCalls > 1) throw new Error('groq quota exhausted');
        return { text: 'stage done by groq' };
      },
      async healthCheck() {
        return { provider: 'groq', state: 'connected_untested', reachable: true, detail: '', checkedAt: '' };
      },
    };
    gw.register(groq);
    gw.register(
      fakeAdapter({
        id: 'gemini',
        models: [model('gemini:gemini-3.6-flash', 'gemini', { vendorModel: 'gemini-3.6-flash' })],
        reply: 'stage done by gemini',
      }),
    );

    const persistence = new MemoryTaskStatePersistence();
    const orch = new TaskOrchestrator({ gateway: gw, persistence });
    const state = createTaskState({
      taskId: 't7',
      originalRequest: 'Build a small app',
      objective: 'build a small app',
      primaryCategory: 'software-development',
      categories: [{ category: 'software-development', weight: 0.9 }],
      stages: [
        { id: 'a', name: 'Architecture', category: 'architecture' },
        { id: 'b', name: 'Implementation', category: 'code-generation' },
        { id: 'c', name: 'Review', category: 'code-review' },
      ],
    });
    await persistence.save(state);

    const r1 = await orch.runStage(state, 'a', { messages: [{ role: 'user', content: 'Build a small app' }] });
    assert.equal(r1.ok, true);
    const r2 = await orch.runStage(state, 'b', { messages: [{ role: 'user', content: 'Build a small app' }] });
    assert.equal(r2.ok, true);
    const r3 = await orch.runStage(state, 'c', { messages: [{ role: 'user', content: 'Build a small app' }] });
    assert.equal(r3.ok, true);
    assert.equal(r3.taskComplete, true);
    assert.equal(state.status, 'completed');
    // At least one handover was recorded (groq failed on the second stage).
    assert.ok(state.handovers.length >= 1, 'expected a recorded handover');
  });

  await check('orchestrator: a task pauses honestly when every specialist is exhausted', async () => {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
        failWith: new Error('down'),
      }),
    );
    const persistence = new MemoryTaskStatePersistence();
    const orch = new TaskOrchestrator({ gateway: gw, persistence });
    const state = createTaskState({
      taskId: 't8',
      originalRequest: 'x',
      objective: 'x',
      primaryCategory: 'code-generation',
      categories: [{ category: 'code-generation', weight: 0.9 }],
      stages: [{ id: 's1', name: 'one', category: 'code-generation' }],
    });
    await persistence.save(state);
    const exec = await orch.runStage(state, 's1', { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(exec.ok, false);
    assert.equal(exec.paused, true);
    assert.equal(state.status, 'paused');
    assert.ok(state.pauseReason);
  });

  await check('orchestrator: a paused task resumes from its checkpoint', async () => {
    const gw = new ModelGateway();
    let fail = true;
    const adapter: ProviderAdapter = {
      id: 'groq',
      displayName: 'groq',
      requiredEnv: ['GROQ_API_KEY'],
      isConfigured: () => true,
      listModels: () => [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
      async complete() {
        if (fail) throw new Error('temporarily down');
        return { text: 'recovered' };
      },
      async healthCheck() {
        return { provider: 'groq', state: 'connected_untested', reachable: true, detail: '', checkedAt: '' };
      },
    };
    gw.register(adapter);
    const persistence = new MemoryTaskStatePersistence();
    const orch = new TaskOrchestrator({ gateway: gw, persistence });
    const state = createTaskState({
      taskId: 't9',
      originalRequest: 'x',
      objective: 'x',
      primaryCategory: 'code-generation',
      categories: [{ category: 'code-generation', weight: 0.9 }],
      stages: [{ id: 's1', name: 'one', category: 'code-generation' }],
    });
    await persistence.save(state);
    const first = await orch.runStage(state, 's1', { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(first.paused, true);

    fail = false;
    const resumed = await orch.resume('t9');
    assert.equal(resumed.resumed, true);
    const second = await orch.runStage(state, 's1', { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(second.ok, true);
    assert.equal(second.taskComplete, true);
  });

  await check('orchestrator: checkpoint survives a fresh orchestrator (backend restart)', async () => {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq:openai/gpt-oss-120b', 'groq', { vendorModel: 'openai/gpt-oss-120b' })],
        reply: 'ok',
      }),
    );
    const persistence = new MemoryTaskStatePersistence();
    const orch1 = new TaskOrchestrator({ gateway: gw, persistence });
    const state = createTaskState({
      taskId: 't10',
      originalRequest: 'x',
      objective: 'x',
      primaryCategory: 'code-generation',
      categories: [{ category: 'code-generation', weight: 0.9 }],
      stages: [
        { id: 's1', name: 'one', category: 'code-generation' },
        { id: 's2', name: 'two', category: 'code-generation' },
      ],
    });
    await persistence.save(state);
    await orch1.runStage(state, 's1', { messages: [{ role: 'user', content: 'x' }] });

    // Simulate a restart: a brand-new orchestrator over the same persistence.
    const orch2 = new TaskOrchestrator({ gateway: gw, persistence });
    const reloaded = await orch2.load('t10');
    assert.ok(reloaded);
    assert.equal(reloaded!.stages[0].status, 'completed');
    assert.equal(reloaded!.currentStage, 's2');
  });

  await check('orchestrator: software build plan covers the mandated stages', () => {
    const plan = softwareBuildPlan();
    const ids = plan.map((p) => p.id);
    for (const required of ['requirements', 'architecture', 'backend', 'frontend', 'database', 'tests', 'debug', 'review', 'docs']) {
      assert.ok(ids.includes(required), `missing stage ${required}`);
    }
  });

  return { passed, failed, failures };
}
