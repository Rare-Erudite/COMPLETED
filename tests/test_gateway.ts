import assert from 'node:assert/strict';

import { ModelGateway } from '../src/server/gateway/ModelGateway.js';
import { QuotaLedger, FREE_POLICY } from '../src/server/gateway/quota.js';
import { redactSecrets } from '../src/server/gateway/audit.js';
import { planRoute } from '../src/server/gateway/router.js';
import {
  PaidModelRefusedError,
  ProviderAuthError,
  ProviderQuotaError,
  type GatewayRequest,
  type ModelDescriptor,
  type ProviderAdapter,
  type ProviderHealth,
  type ProviderId,
} from '../src/server/gateway/types.js';

/**
 * Central Model Gateway tests.
 *
 * These are pure-logic tests: they use fake adapters, so they prove routing,
 * failover, quota and the paid-model refusal without needing a real credential
 * or a network. Live provider inference is a separate, credential-gated concern.
 */

interface FakeOptions {
  id: ProviderId;
  models: ModelDescriptor[];
  configured?: boolean;
  failWith?: Error;
  reply?: string;
  calls?: { count: number };
}

function fakeAdapter(opts: FakeOptions): ProviderAdapter {
  const calls = opts.calls ?? { count: 0 };
  return {
    id: opts.id,
    displayName: opts.id,
    requiredEnv: [`${opts.id.toUpperCase()}_KEY`],
    isConfigured: () => opts.configured ?? true,
    listModels: () => opts.models,
    async complete() {
      calls.count += 1;
      if (opts.failWith) throw opts.failWith;
      return { text: opts.reply ?? `reply from ${opts.id}` };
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

function model(
  provider: ProviderId,
  id: string,
  caps: ModelDescriptor['capabilities'],
  priority = 0,
  freeEligible = true,
): ModelDescriptor {
  return {
    id,
    provider,
    vendorModel: id,
    displayName: id,
    capabilities: caps,
    freeEligible,
    priority,
  };
}

const req = (over: Partial<GatewayRequest> = {}): GatewayRequest => ({
  messages: [{ role: 'user', content: 'hello' }],
  task: 'chat',
  ...over,
});

export async function runGatewayTests(): Promise<void> {
  console.log('\n[central-model-gateway]');

  // 1. Reasoning task routes to the reasoning model.
  {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [
          model('groq', 'groq:chat', ['text'], 0),
          model('groq', 'groq:reason', ['text', 'reasoning'], 1),
        ],
      }),
    );
    const res = await gw.generate(req({ task: 'reasoning' }));
    assert.equal(res.model, 'groq:reason');
    console.log('  ✓ a reasoning task routes to the reasoning model');
  }

  // 2. Vision request routes to a vision model.
  {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'gemini',
        models: [
          model('gemini', 'gemini:text', ['text'], 0),
          model('gemini', 'gemini:vision', ['text', 'vision'], 1),
        ],
      }),
    );
    const res = await gw.generate(req({ task: 'vision' }));
    assert.equal(res.model, 'gemini:vision');
    console.log('  ✓ a vision request routes to a vision model');
  }

  // 3. Explicit model selection is honoured.
  {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq', 'groq:a', ['text'], 0), model('groq', 'groq:b', ['text'], 1)],
      }),
    );
    const res = await gw.generate(req({ model: 'groq:b' }));
    assert.equal(res.model, 'groq:b');
    console.log('  ✓ explicit model selection is honoured');
  }

  // 4. Provider priority orders the chain.
  {
    const catalogue = [
      model('openrouter', 'openrouter:x', ['text']),
      model('groq', 'groq:x', ['text']),
      model('cloudflare', 'cloudflare:x', ['text']),
    ];
    const plan = planRoute({ request: req(), catalogue, usableProviders: new Set() });
    assert.deepEqual(
      plan.chain.map((m) => m.provider),
      ['groq', 'cloudflare', 'openrouter'],
    );
    console.log('  ✓ provider priority orders the chain');
  }

  // 5. Failover reaches the next free provider and is reported.
  {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq', 'groq:x', ['text'])],
        failWith: new Error('boom'),
      }),
    );
    gw.register(fakeAdapter({ id: 'cloudflare', models: [model('cloudflare', 'cf:x', ['text'])] }));
    const res = await gw.generate(req());
    assert.equal(res.provider, 'cloudflare');
    assert.equal(res.attempts.length, 2);
    assert.equal(res.attempts[0].ok, false);
    assert.equal(res.attempts[1].ok, true);
    console.log('  ✓ failover reaches the next free provider and is reported');
  }

  // 6. A paid model is refused even when requested; the adapter is never called.
  {
    const calls = { count: 0 };
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'openai',
        models: [model('openai', 'openai:gpt', ['text'], 0, false)],
        calls,
      }),
    );
    await assert.rejects(() => gw.generate(req({ model: 'openai:gpt' })), PaidModelRefusedError);
    assert.equal(calls.count, 0, 'a paid adapter must never be called');
    console.log('  ✓ a paid model is refused even when requested (adapter never called)');
  }

  // 7. Quota exhaustion stops a provider; the adapter is never called.
  {
    const calls = { count: 0 };
    const quota = new QuotaLedger();
    const gw = new ModelGateway({ quota });
    gw.register(
      fakeAdapter({ id: 'openrouter', models: [model('openrouter', 'or:x', ['text'])], calls }),
    );
    for (let i = 0; i < FREE_POLICY.openrouter.requestsPerWindow!; i += 1) quota.record('openrouter');
    await assert.rejects(() => gw.generate(req()));
    assert.equal(calls.count, 0, 'an exhausted provider must never be called');
    console.log('  ✓ quota exhaustion stops a provider (adapter never called)');
  }

  // 8. Tool calls are normalised through the response.
  {
    const gw = new ModelGateway();
    const adapter = fakeAdapter({ id: 'groq', models: [model('groq', 'groq:t', ['text', 'tools'])] });
    adapter.complete = async () => ({
      text: '',
      toolCalls: [{ id: 'c1', name: 'READ_FILE', arguments: { path: 'a.txt' } }],
    });
    gw.register(adapter);
    const res = await gw.generate(req({ task: 'tools' }));
    assert.equal(res.toolCalls?.[0].name, 'READ_FILE');
    assert.deepEqual(res.toolCalls?.[0].arguments, { path: 'a.txt' });
    console.log('  ✓ tool calls are normalised through the response');
  }

  // 9. Streaming deltas are delivered in order.
  {
    const gw = new ModelGateway();
    const adapter = fakeAdapter({ id: 'groq', models: [model('groq', 'groq:s', ['text', 'streaming'])] });
    adapter.stream = async (_m, _r, onDelta) => {
      for (const d of ['a', 'b', 'c']) onDelta(d);
      return { text: 'abc' };
    };
    gw.register(adapter);
    const deltas: string[] = [];
    for await (const d of gw.stream(req())) {
      if (!d.done) deltas.push(d.delta);
    }
    assert.deepEqual(deltas, ['a', 'b', 'c']);
    console.log('  ✓ streaming deltas are delivered in order');
  }

  // 10. An unconfigured provider reports requires_credentials + the exact env var.
  {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({ id: 'groq', models: [model('groq', 'groq:x', ['text'])], configured: false }),
    );
    const status = gw.status().find((s) => s.provider === 'groq')!;
    assert.equal(status.state, 'requires_credentials');
    assert.deepEqual(status.requiredEnv, ['GROQ_KEY']);
    console.log('  ✓ an unconfigured provider reports requires_credentials + exact env var');
  }

  // 11. A paid provider reports paid_blocked.
  {
    const gw = new ModelGateway();
    gw.register(fakeAdapter({ id: 'anthropic', models: [model('anthropic', 'a:x', ['text'], 0, false)] }));
    const status = gw.status().find((s) => s.provider === 'anthropic')!;
    assert.equal(status.state, 'paid_blocked');
    console.log('  ✓ a paid provider reports paid_blocked');
  }

  // 12. The quota ledger can never let a paid-only provider spend.
  {
    const quota = new QuotaLedger();
    assert.equal(quota.canSpend('openai'), false);
    assert.equal(quota.canSpend('anthropic'), false);
    assert.equal(quota.canSpend('groq'), true);
    console.log('  ✓ the quota ledger can never let a paid-only provider spend');
  }

  // 13. Secret redaction removes key-shaped strings.
  {
    const raw =
      'Authorization: Bearer gsk_abcdefghijklmnop1234 and key=AIzaSyABCDEFGH12345678 plus sk-proj-abcdefgh12345678';
    const clean = redactSecrets(raw);
    assert.ok(!clean.includes('gsk_abcdefghijklmnop1234'));
    assert.ok(!clean.includes('AIzaSyABCDEFGH12345678'));
    assert.ok(!clean.includes('sk-proj-abcdefgh12345678'));
    assert.ok(clean.includes('[REDACTED]'));
    console.log('  ✓ secret redaction removes key-shaped strings');
  }

  // Extra: auth failure is remembered so the provider is not retried blindly.
  {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq', 'groq:x', ['text'])],
        failWith: new ProviderAuthError('bad key'),
      }),
    );
    await assert.rejects(() => gw.generate(req()));
    assert.equal(gw.status().find((s) => s.provider === 'groq')!.state, 'auth_failed');
    console.log('  ✓ a rejected credential is recorded as auth_failed');
  }

  // Extra: quota error burns the window.
  {
    const quota = new QuotaLedger();
    const gw = new ModelGateway({ quota });
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq', 'groq:x', ['text'])],
        failWith: new ProviderQuotaError('429'),
      }),
    );
    await assert.rejects(() => gw.generate(req()));
    assert.equal(quota.canSpend('groq'), false);
    console.log('  ✓ a 429 burns the remaining free window');
  }

  // 14. Per-minute cap stops a provider before the daily cap is reached.
  {
    const quota = new QuotaLedger();
    const perMinute = FREE_POLICY.groq.requestsPerMinute!;
    for (let i = 0; i < perMinute; i += 1) quota.record('groq');
    assert.equal(quota.canSpend('groq'), false, 'per-minute cap must stop the provider');
    const snap = quota.snapshot('groq');
    assert.equal(snap.usedPerMinute, perMinute);
    assert.equal(snap.limitPerMinute, perMinute);
    console.log('  ✓ the per-minute cap stops a provider before the daily cap');
  }

  // 15. Token budget is enforced independently of the request count.
  {
    const quota = new QuotaLedger();
    quota.record('groq', FREE_POLICY.groq.tokensPerDay!);
    assert.equal(quota.canSpend('groq'), false, 'token budget must stop the provider');
    console.log('  ✓ the daily token budget is enforced independently');
  }

  // 16. A new day window resets the counters.
  {
    let now = 1_000_000;
    const quota = new QuotaLedger(() => now);
    for (let i = 0; i < FREE_POLICY.openrouter.requestsPerWindow!; i += 1) quota.record('openrouter');
    assert.equal(quota.canSpend('openrouter'), false);
    now += 24 * 60 * 60 * 1000 + 1;
    assert.equal(quota.canSpend('openrouter'), true, 'a new day must reset the window');
    console.log('  ✓ a new day window resets the counters');
  }

  // 17. Every new free provider is registered and free-eligible.
  {
    const { createGateway } = await import('../src/server/gateway/index.js');
    const { gateway } = createGateway();
    const ids = gateway.status().map((s) => s.provider);
    for (const p of ['groq', 'cerebras', 'cloudflare', 'sambanova', 'nvidia', 'openrouter', 'huggingface', 'ollama-cloud', 'gemini', 'anthropic', 'openai', 'local']) {
      assert.ok(ids.includes(p as any), `provider ${p} must be registered`);
    }
    const freeModels = gateway.catalogue().filter((m) => m.freeEligible);
    assert.ok(freeModels.length >= 15, `expected a broad free catalogue, got ${freeModels.length}`);
    console.log(`  ✓ all 12 providers registered; ${freeModels.length} free-eligible models in the catalogue`);
  }

  // 18. The mandated Groq model ids are present.
  {
    const { createGateway } = await import('../src/server/gateway/index.js');
    const { gateway } = createGateway();
    const ids = gateway.catalogue().map((m) => m.id);
    assert.ok(ids.includes('groq:openai/gpt-oss-120b'), 'GPT-OSS 120B must be the primary Groq model');
    assert.ok(ids.includes('groq:qwen/qwen3.8-27b'), 'Qwen 3.8 27B must be present');
    console.log('  ✓ GPT-OSS 120B and Qwen 3.8 27B are in the Groq catalogue');
  }

  // 19. A vision request never lands on a text-only model.
  {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq', 'groq:text', ['text'], 0)],
      }),
    );
    gw.register(
      fakeAdapter({
        id: 'gemini',
        models: [model('gemini', 'gemini:vision', ['text', 'vision'], 0)],
      }),
    );
    const res = await gw.generate(req({ task: 'vision' }));
    assert.equal(res.model, 'gemini:vision');
    console.log('  ✓ a vision request skips a text-only provider');
  }

  // 20. Streaming fails over to the next free provider.
  {
    const gw = new ModelGateway();
    const bad = fakeAdapter({ id: 'groq', models: [model('groq', 'groq:s', ['text', 'streaming'])] });
    bad.stream = async () => {
      throw new Error('stream exploded');
    };
    gw.register(bad);
    const good = fakeAdapter({ id: 'cloudflare', models: [model('cloudflare', 'cf:s', ['text', 'streaming'])] });
    good.stream = async (_m, _r, onDelta) => {
      onDelta('fallback');
      return { text: 'fallback' };
    };
    gw.register(good);
    const deltas: string[] = [];
    let provider = '';
    for await (const d of gw.stream(req())) {
      if (!d.done) deltas.push(d.delta);
      else provider = d.provider;
    }
    assert.deepEqual(deltas, ['fallback']);
    assert.equal(provider, 'cloudflare');
    console.log('  ✓ streaming fails over to the next free provider');
  }

  // 21. A preferred model is used when the caller does not pin one, and a paid
  //     preferred model is refused at selection time.
  {
    const gw = new ModelGateway();
    gw.register(
      fakeAdapter({
        id: 'groq',
        models: [model('groq', 'groq:a', ['text'], 0), model('groq', 'groq:b', ['text'], 1)],
      }),
    );
    gw.register(fakeAdapter({ id: 'openai', models: [model('openai', 'openai:gpt', ['text'], 0, false)] }));
    assert.equal(gw.setPreferredModel('openai:gpt').ok, false, 'a paid model must not be selectable');
    assert.equal(gw.setPreferredModel('groq:b').ok, true);
    const res = await gw.generate(req());
    assert.equal(res.model, 'groq:b');
    console.log('  ✓ a preferred model is honoured and a paid one is refused at selection');
  }

  // 22. testProvider proves a single provider with one real request.
  {
    const gw = new ModelGateway();
    gw.register(fakeAdapter({ id: 'groq', models: [model('groq', 'groq:x', ['text'])], reply: 'ok' }));
    const result = await gw.testProvider('groq');
    assert.equal(result.ok, true);
    assert.equal(result.text, 'ok');
    assert.equal(gw.status().find((s) => s.provider === 'groq')!.state, 'connected_tested');
    console.log('  ✓ testProvider proves a provider and marks it connected_tested');
  }

  // 23. An unhealthy provider sinks below a healthy one in the chain.
  {
    const catalogue = [
      model('groq', 'groq:x', ['text']),
      model('cloudflare', 'cloudflare:x', ['text']),
    ];
    const plan = planRoute({
      request: req(),
      catalogue,
      usableProviders: new Set(['groq', 'cloudflare'] as any),
      unhealthyProviders: new Set(['groq'] as any),
    });
    assert.equal(plan.chain[0].provider, 'cloudflare');
    console.log('  ✓ an unhealthy provider sinks below a healthy one');
  }

  // 24. health() and status() must agree on a provider that has answered a real
  //     request. Before this fix, health() returned the adapter's raw
  //     `connected_untested` while status() returned `connected_tested`, so the
  //     same provider showed two different states on two endpoints.
  {
    const gw = new ModelGateway();
    gw.register(fakeAdapter({ id: 'groq', models: [model('groq', 'groq:x', ['text'])], reply: 'ok' }));
    // A real request succeeds, which records the provider as tested.
    await gw.generate(req());
    assert.equal(gw.status().find((s) => s.provider === 'groq')!.state, 'connected_tested');
    const health = await gw.health();
    const groqHealth = health.find((h) => h.provider === 'groq')!;
    assert.equal(
      groqHealth.state,
      'connected_tested',
      'health() must report connected_tested once a real request has succeeded',
    );
    console.log('  ✓ health() and status() agree on connected_tested after a real request');
  }
}
