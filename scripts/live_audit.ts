/**
 * Live audit of the model intelligence ecosystem.
 *
 * Produces the evidence for the final verification report: the eight distinct
 * catalogue counts, the specialist rankings with their evidence columns, and
 * real benchmarks. Uses real credentials from the environment only; never
 * prints a secret value.
 */

import { createGateway } from '../src/server/gateway/index.js';
import { isFreeEligible } from '../src/server/gateway/router.js';
import { FREE_POLICY } from '../src/server/gateway/quota.js';
import { specialistRankings, rankForCategory } from '../src/server/gateway/capability.js';
import { runBenchmark } from '../src/server/gateway/benchmark.js';
import { ALL_CATEGORIES, CATEGORY_LABELS } from '../src/server/gateway/taxonomy.js';

const out: string[] = [];
function log(s = '') {
  console.log(s);
  out.push(s);
}

async function main() {
  const { gateway } = createGateway();
  await gateway.discoverModels();

  const catalogue = gateway.catalogue();
  const statuses = gateway.status();
  const usable = new Set(
    statuses
      .filter((s) => s.state === 'connected_tested' || s.state === 'connected_untested')
      .map((s) => s.provider as string),
  );

  log('=== 1. CATALOGUE COUNTS (distinct, never combined) ===');
  const discovered = catalogue;
  const providerClaimedFree = catalogue.filter((m) => m.freeEligible);
  const accountVerifiedFree = catalogue.filter((m) => isFreeEligible(m));
  const authenticated = catalogue.filter((m) => usable.has(m.provider));
  const routable = accountVerifiedFree.filter((m) => usable.has(m.provider));
  const paidBlocked = catalogue.filter((m) => !FREE_POLICY[m.provider]?.freeTier);
  const freeUnavailable = catalogue.filter(
    (m) => FREE_POLICY[m.provider]?.freeTier && FREE_POLICY[m.provider]?.freeAccessUnavailable,
  );
  const awaiting = accountVerifiedFree.filter((m) => !usable.has(m.provider));

  log(`  discovered (in catalogue)        : ${discovered.length}`);
  log(`  provider-claimed free            : ${providerClaimedFree.length}`);
  log(`  account-verified free            : ${accountVerifiedFree.length}`);
  log(`  authenticated (provider usable)  : ${authenticated.length}`);
  log(`  actively routable                : ${routable.length}`);
  log(`  awaiting credentials             : ${awaiting.length}`);
  log(`  free access unavailable (402)    : ${freeUnavailable.length} -> ${[...new Set(freeUnavailable.map((m) => m.provider))].join(', ') || 'none'}`);
  log(`  paid-blocked                     : ${paidBlocked.length} -> ${[...new Set(paidBlocked.map((m) => m.provider))].join(', ') || 'none'}`);

  log('\n  --- routable model ids ---');
  for (const m of routable) log(`    ${m.provider.padEnd(12)} ${m.id}`);

  log('\n=== 2. PROVIDER STATES ===');
  for (const s of statuses) {
    log(`  ${s.provider.padEnd(14)} ${s.state.padEnd(24)} models=${String(s.models.length).padStart(2)} freeTier=${s.freeTier}`);
  }

  log('\n=== 3. LIVE INFERENCE PER PROVIDER ===');
  const liveVerified: string[] = [];
  for (const p of ['groq', 'nvidia', 'openrouter', 'cloudflare', 'gemini'] as const) {
    const st = statuses.find((s) => s.provider === p);
    if (!st || (st.state !== 'connected_tested' && st.state !== 'connected_untested')) {
      log(`  ${p.padEnd(12)} SKIP (${st?.state ?? 'not registered'})`);
      continue;
    }
    const r = await gateway.testProvider(p as any);
    if (r.ok) {
      liveVerified.push(p);
      log(`  ${p.padEnd(12)} OK   model=${r.model}  ${r.latencyMs}ms  reply=${JSON.stringify((r.text ?? '').slice(0, 40))}`);
    } else {
      log(`  ${p.padEnd(12)} FAIL ${(r.error ?? '').slice(0, 110)}`);
    }
  }
  log(`  live-inference-verified providers: ${liveVerified.join(', ') || 'none'}`);

  log('\n=== 4. SPECIALIST RANKINGS (with evidence columns) ===');
  const availableProviders = new Set([...usable]);
  const unhealthy = new Set(
    statuses.filter((s) => s.state === 'auth_failed' || s.state === 'configured_unavailable').map((s) => s.provider as string),
  );
  const rankings = specialistRankings(ALL_CATEGORIES, catalogue, { availableProviders, unhealthyProviders: unhealthy });
  for (const r of rankings) {
    log(`\n  [${r.category}] ${CATEGORY_LABELS[r.category]}`);
    for (const e of r.ranked.slice(0, 5)) {
      const m = e.model;
      log(
        `    ${String(e.score).padStart(3)}  ${m.provider.padEnd(12)} ${m.id.padEnd(46)} ` +
          `free=${isFreeEligible(m) ? 'Y' : 'N'} avail=${e.available ? 'Y' : 'N'} ` +
          `src=${e.source.padEnd(16)} conf=${e.confidence}`,
      );
    }
  }

  log('\n=== 5. REAL BENCHMARKS (routable models, live mode) ===');
  const benchTargets = routable.slice(0, 5);
  for (const m of benchTargets) {
    try {
      const rep = await runBenchmark(gateway, m, { mode: 'live' });
      const cats = Object.entries(rep.byCategory)
        .map(([c, v]) => `${c} ${v.passed}/${v.total}`)
        .join('  ');
      log(`  ${m.id.padEnd(46)} overall ${rep.overall.passed}/${rep.overall.total}  ${cats}`);
    } catch (err: any) {
      log(`  ${m.id.padEnd(46)} ERROR ${String(err?.message).slice(0, 70)}`);
    }
  }

  log('\n=== 6. ZERO-COST ENFORCEMENT ===');
  log(`  paid-blocked models: ${paidBlocked.map((m) => m.id).join(', ') || 'none'}`);
  log(`  isFreeEligible(paid model) must be false: ${paidBlocked.every((m) => !isFreeEligible(m))}`);
  log(`  sambanova state: ${statuses.find((s) => s.provider === 'sambanova')?.state}`);
  log(`  huggingface state: ${statuses.find((s) => s.provider === 'huggingface')?.state}`);

  log('\n=== 7. STALE GROQ MODELS ===');
  const groq = catalogue.filter((m) => m.provider === 'groq').map((m) => m.vendorModel);
  log(`  groq models: ${groq.join(', ')}`);
  log(`  llama-3.3-70b-versatile present: ${groq.includes('llama-3.3-70b-versatile')}`);
  log(`  llama-3.1-8b-instant present: ${groq.includes('llama-3.1-8b-instant')}`);

  console.log('\n=== AUDIT COMPLETE ===');
}

main().catch((e) => {
  console.error('AUDIT FAILED:', e?.message || e);
  process.exit(1);
});
