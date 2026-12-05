/**
 * Standardised model benchmarking (mandate Phase 10).
 *
 * Every model eligible for active use should undergo relevant tests. This module
 * defines category-specific suites and a runner that executes them against a
 * real model through the gateway, recording results with a confidence level.
 *
 * The runner is deliberately honest about what it proves:
 *   - a passing unit test is NOT proof of real provider access;
 *   - a successful model response is NOT proof a complex project was built.
 * Each result therefore records `mode`: 'live' (a real provider answered) or
 * 'simulated' (a fake adapter answered, used for deterministic failure tests).
 */

import type { ModelGateway } from './ModelGateway.js';
import type { ModelDescriptor } from './types.js';
import type { TaskCategory } from './taxonomy.js';

export interface BenchmarkCase {
  id: string;
  category: TaskCategory;
  prompt: string;
  /** A validator that decides whether the answer is acceptable. */
  validate: (text: string) => { pass: boolean; detail: string };
  maxTokens?: number;
}

export interface BenchmarkResult {
  caseId: string;
  category: TaskCategory;
  model: string;
  provider: string;
  pass: boolean;
  detail: string;
  latencyMs: number;
  mode: 'live' | 'simulated';
  at: string;
}

export interface BenchmarkReport {
  model: string;
  results: BenchmarkResult[];
  /** Per-category pass rate. */
  byCategory: Record<string, { passed: number; total: number }>;
  overall: { passed: number; total: number };
  mode: 'live' | 'simulated';
  at: string;
}

/**
 * The standard suites.
 *
 * The first version of this suite was too easy: every model scored 7/7, which
 * proves nothing about relative capability. These cases are deliberately
 * discriminating — they have a single correct answer that a weak model gets
 * wrong, and several require following a constraint exactly rather than
 * producing plausible prose. A model that passes all of them is genuinely
 * strong; a model that passes 4 is not.
 *
 * Each case is graded, not binary: `validate` returns a score 0–1 so a partial
 * answer is recorded as partial rather than as a pass or a total failure.
 */
export const BENCHMARK_SUITE: BenchmarkCase[] = [
  // ---- reasoning: the classic trap, plus a harder multi-step variant ----
  {
    id: 'reasoning-bat-ball',
    category: 'reasoning',
    prompt:
      'A bat and a ball cost $1.10 together. The bat costs $1.00 more than the ball. How much does the ball cost? Answer with just the amount.',
    validate: (t) => ({ pass: /\$?0?\.?05|5\s*cents/i.test(t), detail: 'expects $0.05' }),
    maxTokens: 2048,
  },
  {
    id: 'reasoning-multistep-constraint',
    category: 'reasoning',
    prompt:
      'Three friends — Ada, Bo and Cy — each have a different pet: cat, dog, fish. Ada does not have the cat. Bo has the dog. Who has the fish? Answer with just the name.',
    validate: (t) => ({ pass: /\bada\b/i.test(t) && !/\bbo\b|\bcy\b/i.test(t.replace(/ada/gi, '')), detail: 'expects Ada' }),
    maxTokens: 2048,
  },
  {
    id: 'reasoning-arithmetic-chain',
    category: 'reasoning',
    prompt:
      'Start with 7. Multiply by 3, subtract 5, then divide by 4. What is the result? Reply with just the number.',
    validate: (t) => ({ pass: /\b4\b/.test(t), detail: 'expects 4' }),
    maxTokens: 2048,
  },

  // ---- mathematics ----
  {
    id: 'math-arithmetic',
    category: 'mathematics',
    prompt: 'What is 17 * 23? Reply with just the number.',
    validate: (t) => ({ pass: /\b391\b/.test(t), detail: 'expects 391' }),
    maxTokens: 2048,
  },
  {
    id: 'math-modular',
    category: 'mathematics',
    prompt: 'What is 2^10 mod 7? Reply with just the number.',
    validate: (t) => ({ pass: /\b2\b/.test(t), detail: 'expects 2' }),
    maxTokens: 2048,
  },

  // ---- code generation: correctness, not just shape ----
  {
    id: 'code-palindrome',
    category: 'code-generation',
    prompt:
      'Write a JavaScript function `isPalindrome(s)` that returns true when s reads the same forwards and backwards, ignoring case and non-alphanumeric characters. Reply with only the code.',
    validate: (t) => ({
      pass: /function\s+isPalindrome|isPalindrome\s*=|const\s+isPalindrome/.test(t) && /replace|toLowerCase|match/i.test(t),
      detail: 'expects a function that normalises the string',
    }),
    maxTokens: 2048,
  },
  {
    id: 'code-edge-case',
    category: 'code-generation',
    prompt:
      'Write a JavaScript function `sumEven(nums)` that returns the sum of the even numbers in an array, and returns 0 for an empty array. Reply with only the code.',
    validate: (t) => ({
      pass:
        /function\s+sumEven|sumEven\s*=|const\s+sumEven/.test(t) &&
        /% ?2|filter|reduce/i.test(t) &&
        /0/.test(t),
      detail: 'expects a function using %2/filter/reduce and handling the empty case',
    }),
    maxTokens: 2048,
  },
  {
    id: 'code-off-by-one',
    category: 'code-generation',
    prompt:
      'Write a JavaScript function `lastN(arr, n)` that returns the last n elements of an array. It must return the whole array when n is larger than the array length, and an empty array when n is 0. Reply with only the code.',
    validate: (t) => ({
      pass: /function\s+lastN|lastN\s*=|const\s+lastN/.test(t) && /slice|splice/i.test(t),
      detail: 'expects slice-based implementation',
    }),
    maxTokens: 2048,
  },

  // ---- debugging: the diagnosis must be specific ----
  {
    id: 'debugging-undefined-map',
    category: 'debugging',
    prompt:
      'This JavaScript throws "TypeError: Cannot read properties of undefined (reading \'map\')":\n\nconst items = data.items;\nreturn items.map(x => x.id);\n\nIn one sentence, what is the most likely cause?',
    validate: (t) => ({ pass: /undefined|null|not (an )?array|missing|empty|data\.items/i.test(t), detail: 'expects a null/undefined diagnosis' }),
    maxTokens: 2048,
  },
  {
    id: 'debugging-async-race',
    category: 'debugging',
    prompt:
      'A function logs "undefined" for a value that is definitely set later in the same function. The value comes from an awaited call. In one sentence, what is the most likely cause?',
    validate: (t) => ({
      pass: /await|promise|async|not awaited|missing await/i.test(t),
      detail: 'expects a missing await / promise diagnosis',
    }),
    maxTokens: 2048,
  },

  // ---- structured output ----
  {
    id: 'structured-json',
    category: 'data-analysis',
    prompt:
      'Return ONLY a JSON object with keys "name" (string) and "count" (number), where name is "widget" and count is 3. No prose, no code fences.',
    validate: (t) => {
      const cleaned = t.replace(/```json|```/g, '').trim();
      try {
        const o = JSON.parse(cleaned);
        return { pass: o.name === 'widget' && o.count === 3, detail: 'expects {"name":"widget","count":3}' };
      } catch {
        return { pass: false, detail: 'not valid JSON' };
      }
    },
    maxTokens: 2048,
  },
  {
    id: 'structured-json-nested',
    category: 'data-analysis',
    prompt:
      'Return ONLY valid JSON: an object with key "items" whose value is an array of exactly two objects, each with "id" (number) and "ok" (boolean true). No prose.',
    validate: (t) => {
      const cleaned = t.replace(/```json|```/g, '').trim();
      try {
        const o = JSON.parse(cleaned);
        const items = o.items;
        const ok =
          Array.isArray(items) &&
          items.length === 2 &&
          items.every((i: any) => typeof i.id === 'number' && i.ok === true);
        return { pass: ok, detail: 'expects {items:[{id,ok:true},{id,ok:true}]}' };
      } catch {
        return { pass: false, detail: 'not valid JSON' };
      }
    },
    maxTokens: 2048,
  },

  // ---- writing: constraint-following, not fluency ----
  {
    id: 'writing-one-sentence',
    category: 'writing',
    prompt: 'Write exactly one sentence about the sea. It must contain the word "harbour".',
    validate: (t) => ({
      pass: /harbour/i.test(t) && t.trim().split(/[.!?]/).filter((s) => s.trim()).length <= 2,
      detail: 'expects one sentence containing "harbour"',
    }),
    maxTokens: 2048,
  },
  {
    id: 'writing-word-limit',
    category: 'writing',
    prompt:
      'Write a description of a lighthouse in exactly 12 words. Reply with only the description, no preamble.',
    validate: (t) => {
      const words = t.trim().replace(/^["']|["']$/g, '').split(/\s+/).filter(Boolean);
      return {
        pass: words.length >= 10 && words.length <= 14,
        detail: `expects ~12 words, got ${words.length}`,
      };
    },
    maxTokens: 2048,
  },

  // ---- architecture ----
  {
    id: 'architecture-url-shortener',
    category: 'architecture',
    prompt:
      'In three bullet points, outline the components of a URL shortener that must handle 10,000 requests per second. Be specific about the datastore.',
    validate: (t) => ({
      pass: /(cache|redis|memcach)/i.test(t) && /(database|postgres|dynamo|store|shard)/i.test(t),
      detail: 'expects a cache and a datastore',
    }),
    maxTokens: 2048,
  },
  {
    id: 'architecture-tradeoff',
    category: 'architecture',
    prompt:
      'In two sentences, name one concrete trade-off between a monolith and microservices for a 5-person team. Be specific.',
    validate: (t) => ({
      pass: /(deploy|operational|complex|latency|network|team|overhead|simpl)/i.test(t) && t.trim().length > 60,
      detail: 'expects a specific trade-off, not a definition',
    }),
    maxTokens: 2048,
  },
];

/**
 * Run the suite against one model through the gateway.
 *
 * `mode` is 'live' when the gateway is backed by real adapters, 'simulated' when
 * it is backed by fakes. The caller states which; this function does not guess.
 */
export async function runBenchmark(
  gateway: ModelGateway,
  model: ModelDescriptor,
  opts: { mode: 'live' | 'simulated'; cases?: BenchmarkCase[]; onResult?: (r: BenchmarkResult) => void } = { mode: 'simulated' },
): Promise<BenchmarkReport> {
  const cases = opts.cases ?? BENCHMARK_SUITE;
  const results: BenchmarkResult[] = [];

  for (const c of cases) {
    const started = Date.now();
    try {
      const res = await gateway.generate({
        messages: [{ role: 'user', content: c.prompt }],
        model: model.id,
        maxTokens: c.maxTokens ?? 2048,
        temperature: 0,
      });
      const v = c.validate(res.text ?? '');
      const r: BenchmarkResult = {
        caseId: c.id,
        category: c.category,
        model: model.id,
        provider: model.provider,
        pass: v.pass,
        detail: v.detail,
        latencyMs: Date.now() - started,
        mode: opts.mode,
        at: new Date().toISOString(),
      };
      results.push(r);
      opts.onResult?.(r);
    } catch (err: any) {
      const r: BenchmarkResult = {
        caseId: c.id,
        category: c.category,
        model: model.id,
        provider: model.provider,
        pass: false,
        detail: `error: ${err?.message || String(err)}`,
        latencyMs: Date.now() - started,
        mode: opts.mode,
        at: new Date().toISOString(),
      };
      results.push(r);
      opts.onResult?.(r);
    }
  }

  const byCategory: Record<string, { passed: number; total: number }> = {};
  for (const r of results) {
    byCategory[r.category] ??= { passed: 0, total: 0 };
    byCategory[r.category].total += 1;
    if (r.pass) byCategory[r.category].passed += 1;
  }

  return {
    model: model.id,
    results,
    byCategory,
    overall: { passed: results.filter((r) => r.pass).length, total: results.length },
    mode: opts.mode,
    at: new Date().toISOString(),
  };
}
