/**
 * On-device ONNX path verification.
 *
 * Loads the real Qwen2.5-0.5B-Instruct ONNX (q4) weights through the same
 * @huggingface/transformers pipeline the app uses, runs a few real prompts, and
 * measures load time, per-prompt latency and peak RSS. The sandbox has 2 GB of
 * RAM — the same ceiling as the owner's Infinix Smart 8 — so this is a genuine
 * memory-feasibility test, not a simulation.
 *
 * Run: npx tsx scripts/verify_onnx_local.ts
 */

import { LocalTransformersProvider } from '../src/engine/providers/transformers-local.js';

function rssMB(): number {
  return Math.round(process.memoryUsage().rss / 1024 / 1024);
}

async function main() {
  const provider = new LocalTransformersProvider();
  const report: any = {
    model: provider.modelIdentifier,
    manifest: provider.manifest,
    rssBeforeMB: rssMB(),
  };

  const loadStart = Date.now();
  try {
    const ok = await provider.loadModel((pct, status) => {
      if (pct % 25 === 0) console.error(`  [load ${pct}%] ${status}`);
    });
    report.loadSucceeded = ok;
    report.loadMs = Date.now() - loadStart;
    report.rssAfterLoadMB = rssMB();
  } catch (err: any) {
    report.loadSucceeded = false;
    report.loadMs = Date.now() - loadStart;
    report.loadError = err.message;
    report.rssAfterLoadMB = rssMB();
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const prompts = [
    'In one sentence, what is the capital of France?',
    'Write a haiku about the ocean.',
    'What is 17 multiplied by 3? Answer with just the number.',
  ];
  report.prompts = [];
  for (const p of prompts) {
    const t0 = Date.now();
    try {
      const res = await provider.generate(p, { maxOutputTokens: 48, temperature: 0.2 });
      report.prompts.push({
        prompt: p,
        latencyMs: Date.now() - t0,
        output: res.text.slice(0, 300),
        isSimulated: res.isSimulated,
        costEstimateUSD: res.costEstimateUSD,
      });
    } catch (err: any) {
      report.prompts.push({ prompt: p, error: err.message });
    }
  }
  report.rssAfterInferenceMB = rssMB();
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('ONNX HARNESS ERROR:', err);
  process.exit(1);
});
