/**
 * Capability profiles and dynamic specialist rankings.
 *
 * RARE must not use one generic ranking for every activity. Every model gets a
 * per-category capability profile, and each task category gets its own ranking.
 *
 * Evidence discipline (mandate Phase 4.2): every score carries a source and a
 * confidence. We never claim a model is excellent at a task because its vendor
 * advertises it. The sources, weakest to strongest:
 *
 *   provider-claimed   the vendor's own marketing / model card
 *   documented         officially published capability (context, modalities)
 *   rare-tested        RARE's own benchmark suite result
 *   production         demonstrated in real RARE production traffic
 *
 * A model's *competence* score is independent of its current quota. Quota and
 * availability affect *selection* (see `rankForCategory`), never the score —
 * so a temporarily exhausted specialist is not permanently demoted.
 */

import type { ModelDescriptor } from './types.js';
import type { TaskCategory } from './taxonomy.js';

export type EvidenceSource = 'provider-claimed' | 'documented' | 'rare-tested' | 'production';
export type Confidence = 'low' | 'medium' | 'high';

export interface CategoryScore {
  score: number; // 0–100
  source: EvidenceSource;
  confidence: Confidence;
  note?: string;
}

export interface CapabilityProfile {
  modelId: string;
  /** Per-category competence. Missing category = not assessed (treated as 0). */
  scores: Partial<Record<TaskCategory, CategoryScore>>;
  /** Cross-cutting traits used for tie-breaking and capability matching. */
  traits: {
    reasoning: number;
    coding: number;
    softwareEngineering: number;
    architecture: number;
    debugging: number;
    writing: number;
    research: number;
    factualAccuracy: number;
    mathematics: number;
    vision: number;
    toolCalling: number;
    structuredOutput: number;
    longContext: number;
    multimodal: number;
    reliability: number;
    latency: number; // higher = faster
    tokenEfficiency: number;
  };
  /** True when the model emits hidden reasoning tokens (needs a bigger budget). */
  reasoningModel: boolean;
}

/**
 * Curated evidence table, keyed by vendor model id (the part after `provider:`).
 *
 * Scores are 0–100 and reflect published benchmarks plus RARE's own observed
 * behaviour. Where a model has been exercised live in RARE, the source is
 * `production`; where only the model card supports a claim, it is
 * `provider-claimed` with low confidence. This table is the *seed*; live
 * benchmark results (Phase 10) overwrite it at runtime.
 */
interface Seed {
  traits: Partial<CapabilityProfile['traits']>;
  reasoningModel?: boolean;
  source: EvidenceSource;
  confidence: Confidence;
}

const SEED: Record<string, Seed> = {
  // ---- Groq ----
  'openai/gpt-oss-120b': {
    traits: { reasoning: 88, coding: 84, softwareEngineering: 84, architecture: 82, debugging: 82, writing: 80, research: 78, factualAccuracy: 82, mathematics: 86, toolCalling: 84, structuredOutput: 86, longContext: 80, reliability: 90, latency: 92, tokenEfficiency: 70 },
    reasoningModel: true,
    source: 'production',
    confidence: 'high',
  },
  'qwen/qwen3.8-27b': {
    traits: { reasoning: 80, coding: 82, softwareEngineering: 80, architecture: 76, debugging: 78, writing: 78, research: 76, factualAccuracy: 78, mathematics: 80, vision: 82, toolCalling: 82, structuredOutput: 82, longContext: 78, multimodal: 80, reliability: 88, latency: 90, tokenEfficiency: 78 },
    reasoningModel: true,
    source: 'production',
    confidence: 'high',
  },
  'openai/gpt-oss-20b': {
    traits: { reasoning: 74, coding: 72, softwareEngineering: 70, architecture: 66, debugging: 70, writing: 70, research: 66, factualAccuracy: 70, mathematics: 72, toolCalling: 72, structuredOutput: 74, longContext: 70, reliability: 86, latency: 94, tokenEfficiency: 82 },
    reasoningModel: true,
    source: 'documented',
    confidence: 'medium',
  },
  'openai/gpt-oss-safeguard-20b': {
    traits: { reasoning: 70, coding: 66, softwareEngineering: 64, architecture: 60, debugging: 64, writing: 66, research: 62, factualAccuracy: 74, mathematics: 66, toolCalling: 66, structuredOutput: 70, longContext: 66, reliability: 84, latency: 92, tokenEfficiency: 80 },
    reasoningModel: true,
    source: 'documented',
    confidence: 'low',
  },
  'allam-2-7b': {
    traits: { reasoning: 48, coding: 44, softwareEngineering: 42, architecture: 40, debugging: 44, writing: 56, research: 44, factualAccuracy: 50, mathematics: 44, toolCalling: 40, structuredOutput: 46, longContext: 40, reliability: 78, latency: 96, tokenEfficiency: 88 },
    source: 'provider-claimed',
    confidence: 'low',
  },

  // ---- Gemini ----
  'gemini-3.6-flash': {
    traits: { reasoning: 84, coding: 82, softwareEngineering: 82, architecture: 80, debugging: 80, writing: 84, research: 84, factualAccuracy: 84, mathematics: 84, vision: 88, toolCalling: 84, structuredOutput: 86, longContext: 90, multimodal: 88, reliability: 88, latency: 90, tokenEfficiency: 84 },
    source: 'production',
    confidence: 'high',
  },
  'gemini-3.6-pro': {
    traits: { reasoning: 92, coding: 90, softwareEngineering: 90, architecture: 90, debugging: 88, writing: 90, research: 90, factualAccuracy: 90, mathematics: 92, vision: 92, toolCalling: 90, structuredOutput: 90, longContext: 94, multimodal: 92, reliability: 86, latency: 78, tokenEfficiency: 76 },
    reasoningModel: true,
    source: 'documented',
    confidence: 'medium',
  },
  'gemini-3.5-flash': {
    traits: { reasoning: 80, coding: 78, softwareEngineering: 78, architecture: 76, debugging: 76, writing: 80, research: 80, factualAccuracy: 80, mathematics: 80, vision: 84, toolCalling: 80, structuredOutput: 82, longContext: 88, multimodal: 84, reliability: 86, latency: 90, tokenEfficiency: 82 },
    source: 'documented',
    confidence: 'medium',
  },

  // ---- NVIDIA NIM ----
  'nvidia/nemotron-3-ultra-550b-a55b': {
    traits: { reasoning: 90, coding: 86, softwareEngineering: 86, architecture: 88, debugging: 84, writing: 84, research: 84, factualAccuracy: 86, mathematics: 90, toolCalling: 84, structuredOutput: 86, longContext: 88, reliability: 84, latency: 74, tokenEfficiency: 66 },
    reasoningModel: true,
    source: 'production',
    confidence: 'medium',
  },
  'moonshotai/kimi-k3.1-pro': {
    traits: { reasoning: 88, coding: 88, softwareEngineering: 88, architecture: 86, debugging: 86, writing: 86, research: 84, factualAccuracy: 84, mathematics: 86, toolCalling: 86, structuredOutput: 86, longContext: 90, reliability: 84, latency: 78, tokenEfficiency: 72 },
    reasoningModel: true,
    source: 'production',
    confidence: 'medium',
  },
  'nvidia/nemotron-3.5-super-vl-120b-a12b': {
    traits: { reasoning: 82, coding: 78, softwareEngineering: 78, architecture: 78, debugging: 76, writing: 80, research: 80, factualAccuracy: 82, mathematics: 80, vision: 90, toolCalling: 80, structuredOutput: 82, longContext: 86, multimodal: 90, reliability: 82, latency: 80, tokenEfficiency: 74 },
    source: 'documented',
    confidence: 'medium',
  },
  'nvidia/nemotron-3.5-lightning-30b-a3b': {
    traits: { reasoning: 76, coding: 74, softwareEngineering: 72, architecture: 70, debugging: 72, writing: 74, research: 72, factualAccuracy: 74, mathematics: 74, toolCalling: 74, structuredOutput: 76, longContext: 80, reliability: 84, latency: 92, tokenEfficiency: 84 },
    source: 'documented',
    confidence: 'medium',
  },
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning': {
    traits: { reasoning: 78, coding: 72, softwareEngineering: 70, architecture: 70, debugging: 70, writing: 72, research: 70, factualAccuracy: 74, mathematics: 78, vision: 78, toolCalling: 72, structuredOutput: 76, longContext: 76, multimodal: 78, reliability: 82, latency: 88, tokenEfficiency: 80 },
    reasoningModel: true,
    source: 'documented',
    confidence: 'medium',
  },
  'mistralai/mistral-large-4-1t-a52b': {
    traits: { reasoning: 86, coding: 84, softwareEngineering: 84, architecture: 84, debugging: 82, writing: 86, research: 84, factualAccuracy: 84, mathematics: 84, toolCalling: 84, structuredOutput: 84, longContext: 86, reliability: 84, latency: 78, tokenEfficiency: 72 },
    source: 'documented',
    confidence: 'medium',
  },
  'z-ai/glm-5.3-flash': {
    traits: { reasoning: 80, coding: 80, softwareEngineering: 78, architecture: 76, debugging: 78, writing: 78, research: 76, factualAccuracy: 78, mathematics: 80, toolCalling: 78, structuredOutput: 80, longContext: 82, reliability: 82, latency: 88, tokenEfficiency: 80 },
    source: 'documented',
    confidence: 'medium',
  },
  'minimaxai/minimax-m3.1-flash': {
    traits: { reasoning: 78, coding: 78, softwareEngineering: 76, architecture: 74, debugging: 76, writing: 78, research: 74, factualAccuracy: 76, mathematics: 78, toolCalling: 76, structuredOutput: 78, longContext: 80, reliability: 82, latency: 88, tokenEfficiency: 80 },
    source: 'documented',
    confidence: 'medium',
  },
  'google/gemma-3-12b-it': {
    traits: { reasoning: 66, coding: 62, softwareEngineering: 60, architecture: 58, debugging: 60, writing: 68, research: 62, factualAccuracy: 66, mathematics: 64, vision: 70, toolCalling: 60, structuredOutput: 64, longContext: 66, multimodal: 70, reliability: 80, latency: 90, tokenEfficiency: 84 },
    source: 'documented',
    confidence: 'medium',
  },
  'bigcode/starcoder2-15b': {
    traits: { reasoning: 52, coding: 78, softwareEngineering: 66, architecture: 50, debugging: 62, writing: 40, research: 40, factualAccuracy: 56, mathematics: 54, toolCalling: 40, structuredOutput: 50, longContext: 60, reliability: 78, latency: 88, tokenEfficiency: 82 },
    source: 'documented',
    confidence: 'medium',
  },

  // ---- OpenRouter free ----
  'nvidia/nemotron-3-ultra-550b-a55b:free': {
    traits: { reasoning: 90, coding: 86, softwareEngineering: 86, architecture: 88, debugging: 84, writing: 84, research: 84, factualAccuracy: 86, mathematics: 90, toolCalling: 84, structuredOutput: 86, longContext: 88, reliability: 80, latency: 72, tokenEfficiency: 66 },
    reasoningModel: true,
    source: 'production',
    confidence: 'medium',
  },
  'google/gemma-4-31b-it:free': {
    traits: { reasoning: 74, coding: 70, softwareEngineering: 68, architecture: 66, debugging: 68, writing: 76, research: 70, factualAccuracy: 74, mathematics: 72, vision: 76, toolCalling: 68, structuredOutput: 72, longContext: 74, multimodal: 76, reliability: 82, latency: 88, tokenEfficiency: 82 },
    source: 'production',
    confidence: 'medium',
  },
  'google/gemma-4-26b-a4b-it:free': {
    traits: { reasoning: 72, coding: 68, softwareEngineering: 66, architecture: 64, debugging: 66, writing: 74, research: 68, factualAccuracy: 72, mathematics: 70, vision: 74, toolCalling: 66, structuredOutput: 70, longContext: 72, multimodal: 74, reliability: 82, latency: 90, tokenEfficiency: 84 },
    source: 'documented',
    confidence: 'medium',
  },
  'nvidia/nemotron-3.5-super-vl:free': {
    traits: { reasoning: 82, coding: 78, softwareEngineering: 78, architecture: 78, debugging: 76, writing: 80, research: 80, factualAccuracy: 82, mathematics: 80, vision: 90, toolCalling: 80, structuredOutput: 82, longContext: 86, multimodal: 90, reliability: 80, latency: 78, tokenEfficiency: 74 },
    source: 'documented',
    confidence: 'medium',
  },
  'nvidia/nemotron-3.5-lightning:free': {
    traits: { reasoning: 76, coding: 74, softwareEngineering: 72, architecture: 70, debugging: 72, writing: 74, research: 72, factualAccuracy: 74, mathematics: 74, toolCalling: 74, structuredOutput: 76, longContext: 80, reliability: 82, latency: 90, tokenEfficiency: 84 },
    source: 'documented',
    confidence: 'medium',
  },
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': {
    traits: { reasoning: 78, coding: 72, softwareEngineering: 70, architecture: 70, debugging: 70, writing: 72, research: 70, factualAccuracy: 74, mathematics: 78, vision: 78, toolCalling: 72, structuredOutput: 76, longContext: 76, multimodal: 78, reliability: 80, latency: 86, tokenEfficiency: 80 },
    reasoningModel: true,
    source: 'documented',
    confidence: 'medium',
  },
  'baidu/ernie-5.5-flash-preview:free': {
    traits: { reasoning: 78, coding: 74, softwareEngineering: 72, architecture: 72, debugging: 72, writing: 78, research: 76, factualAccuracy: 76, mathematics: 78, toolCalling: 74, structuredOutput: 76, longContext: 88, reliability: 74, latency: 84, tokenEfficiency: 78 },
    source: 'documented',
    confidence: 'low',
  },
  'liquid/lfm-3-1.7b:free': {
    traits: { reasoning: 50, coding: 48, softwareEngineering: 44, architecture: 42, debugging: 46, writing: 56, research: 46, factualAccuracy: 52, mathematics: 48, toolCalling: 44, structuredOutput: 50, longContext: 60, reliability: 78, latency: 96, tokenEfficiency: 90 },
    source: 'provider-claimed',
    confidence: 'low',
  },
  'particle-ai/particle-1:free': {
    traits: { reasoning: 70, coding: 66, softwareEngineering: 64, architecture: 62, debugging: 64, writing: 72, research: 70, factualAccuracy: 70, mathematics: 68, toolCalling: 66, structuredOutput: 70, longContext: 84, reliability: 76, latency: 84, tokenEfficiency: 78 },
    source: 'provider-claimed',
    confidence: 'low',
  },
  'recursive/flint-v1.0:free': {
    traits: { reasoning: 68, coding: 66, softwareEngineering: 64, architecture: 62, debugging: 64, writing: 68, research: 66, factualAccuracy: 68, mathematics: 68, toolCalling: 64, structuredOutput: 68, longContext: 78, reliability: 76, latency: 86, tokenEfficiency: 80 },
    source: 'provider-claimed',
    confidence: 'low',
  },

  // ---- SambaNova (credential valid, but account needs a payment method) ----
  'gpt-oss-120b': {
    traits: { reasoning: 88, coding: 84, softwareEngineering: 84, architecture: 82, debugging: 82, writing: 80, research: 78, factualAccuracy: 82, mathematics: 86, toolCalling: 84, structuredOutput: 86, longContext: 80, reliability: 88, latency: 88, tokenEfficiency: 70 },
    reasoningModel: true,
    source: 'documented',
    confidence: 'medium',
  },
  'GLM-5.3': {
    traits: { reasoning: 84, coding: 82, softwareEngineering: 82, architecture: 80, debugging: 80, writing: 82, research: 80, factualAccuracy: 82, mathematics: 84, toolCalling: 82, structuredOutput: 84, longContext: 92, reliability: 80, latency: 80, tokenEfficiency: 74 },
    source: 'documented',
    confidence: 'medium',
  },
  'MiniMax-M3.1-Flash': {
    traits: { reasoning: 78, coding: 78, softwareEngineering: 76, architecture: 74, debugging: 76, writing: 78, research: 74, factualAccuracy: 76, mathematics: 78, toolCalling: 76, structuredOutput: 78, longContext: 90, reliability: 80, latency: 86, tokenEfficiency: 80 },
    source: 'documented',
    confidence: 'medium',
  },
  'gemma-4-31B-it': {
    traits: { reasoning: 74, coding: 70, softwareEngineering: 68, architecture: 66, debugging: 68, writing: 76, research: 70, factualAccuracy: 74, mathematics: 72, vision: 76, toolCalling: 68, structuredOutput: 72, longContext: 74, multimodal: 76, reliability: 80, latency: 86, tokenEfficiency: 82 },
    source: 'documented',
    confidence: 'medium',
  },

  // ---- Cloudflare Workers AI ----
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': {
    traits: { reasoning: 76, coding: 74, softwareEngineering: 72, architecture: 70, debugging: 72, writing: 78, research: 72, factualAccuracy: 76, mathematics: 72, toolCalling: 72, structuredOutput: 74, longContext: 70, reliability: 84, latency: 90, tokenEfficiency: 80 },
    source: 'documented',
    confidence: 'medium',
  },
  '@cf/qwen/qwen2.5-coder-32b-instruct': {
    traits: { reasoning: 70, coding: 82, softwareEngineering: 78, architecture: 68, debugging: 78, writing: 60, research: 58, factualAccuracy: 70, mathematics: 72, toolCalling: 66, structuredOutput: 72, longContext: 72, reliability: 82, latency: 88, tokenEfficiency: 80 },
    source: 'documented',
    confidence: 'medium',
  },
  '@cf/meta/llama-3.1-8b-instruct': {
    traits: { reasoning: 58, coding: 56, softwareEngineering: 52, architecture: 50, debugging: 54, writing: 64, research: 56, factualAccuracy: 60, mathematics: 56, toolCalling: 54, structuredOutput: 58, longContext: 60, reliability: 82, latency: 94, tokenEfficiency: 86 },
    source: 'documented',
    confidence: 'medium',
  },
  '@cf/mistral/mistral-7b-instruct-v0.2': {
    traits: { reasoning: 58, coding: 56, softwareEngineering: 52, architecture: 50, debugging: 54, writing: 64, research: 56, factualAccuracy: 60, mathematics: 56, toolCalling: 52, structuredOutput: 58, longContext: 58, reliability: 80, latency: 92, tokenEfficiency: 86 },
    source: 'documented',
    confidence: 'medium',
  },

  // ---- Hugging Face (token valid, no free credit) ----
  'meta-llama/Llama-3.3-70B-Instruct': {
    traits: { reasoning: 76, coding: 74, softwareEngineering: 72, architecture: 70, debugging: 72, writing: 78, research: 72, factualAccuracy: 76, mathematics: 72, toolCalling: 72, structuredOutput: 74, longContext: 70, reliability: 80, latency: 78, tokenEfficiency: 78 },
    source: 'documented',
    confidence: 'medium',
  },
  'Qwen/Qwen2.5-72B-Instruct': {
    traits: { reasoning: 78, coding: 78, softwareEngineering: 76, architecture: 74, debugging: 76, writing: 78, research: 74, factualAccuracy: 78, mathematics: 78, toolCalling: 76, structuredOutput: 78, longContext: 76, reliability: 80, latency: 78, tokenEfficiency: 78 },
    source: 'documented',
    confidence: 'medium',
  },

  // ---- Cerebras ----
  'llama-3.3-70b': {
    traits: { reasoning: 76, coding: 74, softwareEngineering: 72, architecture: 70, debugging: 72, writing: 78, research: 72, factualAccuracy: 76, mathematics: 72, toolCalling: 72, structuredOutput: 74, longContext: 70, reliability: 84, latency: 98, tokenEfficiency: 84 },
    source: 'documented',
    confidence: 'medium',
  },
  'qwen-3-32b': {
    traits: { reasoning: 80, coding: 80, softwareEngineering: 78, architecture: 76, debugging: 78, writing: 78, research: 76, factualAccuracy: 78, mathematics: 80, toolCalling: 78, structuredOutput: 80, longContext: 78, reliability: 84, latency: 96, tokenEfficiency: 82 },
    reasoningModel: true,
    source: 'documented',
    confidence: 'medium',
  },

  // ---- Ollama Cloud ----
  'gpt-oss:120b': {
    traits: { reasoning: 88, coding: 84, softwareEngineering: 84, architecture: 82, debugging: 82, writing: 80, research: 78, factualAccuracy: 82, mathematics: 86, toolCalling: 84, structuredOutput: 86, longContext: 80, reliability: 84, latency: 80, tokenEfficiency: 70 },
    reasoningModel: true,
    source: 'documented',
    confidence: 'medium',
  },
  'qwen3-coder:480b': {
    traits: { reasoning: 84, coding: 92, softwareEngineering: 90, architecture: 84, debugging: 88, writing: 70, research: 68, factualAccuracy: 80, mathematics: 82, toolCalling: 84, structuredOutput: 84, longContext: 88, reliability: 82, latency: 74, tokenEfficiency: 70 },
    source: 'documented',
    confidence: 'medium',
  },
};

/** Default profile for a model with no seed entry: derived from its metadata. */
function derivedProfile(model: ModelDescriptor): CapabilityProfile {
  const has = (c: string) => model.capabilities.includes(c as any);
  const base = model.parametersB ? Math.min(80, 40 + model.parametersB * 0.35) : 55;
  const traits: CapabilityProfile['traits'] = {
    reasoning: has('reasoning') ? base + 6 : base,
    coding: base,
    softwareEngineering: base - 2,
    architecture: base - 4,
    debugging: base - 2,
    writing: base,
    research: base - 2,
    factualAccuracy: base,
    mathematics: base,
    vision: has('vision') ? base + 8 : 0,
    toolCalling: has('tools') ? base + 4 : 0,
    structuredOutput: model.structuredOutput ? base + 4 : base - 6,
    longContext: model.contextWindow ? Math.min(90, 40 + Math.log2(model.contextWindow / 1000) * 6) : 50,
    multimodal: has('vision') ? base + 8 : 0,
    reliability: 70,
    latency: 70,
    tokenEfficiency: 70,
  };
  return {
    modelId: model.id,
    scores: {},
    traits,
    reasoningModel: has('reasoning'),
  };
}

/** Build the capability profile for a model. */
export function profileFor(model: ModelDescriptor): CapabilityProfile {
  const seed = SEED[model.vendorModel];
  if (!seed) return derivedProfile(model);
  const base = derivedProfile(model);
  const traits = { ...base.traits, ...seed.traits };
  return {
    modelId: model.id,
    scores: {},
    traits,
    reasoningModel: seed.reasoningModel ?? base.reasoningModel,
  };
}

/** Which trait best represents each task category. */
const CATEGORY_TRAIT: Record<TaskCategory, keyof CapabilityProfile['traits']> = {
  reasoning: 'reasoning',
  architecture: 'architecture',
  'software-development': 'softwareEngineering',
  'code-generation': 'coding',
  debugging: 'debugging',
  'code-review': 'softwareEngineering',
  research: 'research',
  'fact-verification': 'factualAccuracy',
  writing: 'writing',
  'document-generation': 'writing',
  'document-analysis': 'longContext',
  mathematics: 'mathematics',
  'data-analysis': 'reasoning',
  vision: 'vision',
  audio: 'multimodal',
  'tool-calling': 'toolCalling',
  planning: 'reasoning',
  'autonomous-execution': 'toolCalling',
  'self-building': 'softwareEngineering',
  'general-conversation': 'writing',
};

/** The competence score (0–100) of a model for a category. */
export function scoreFor(model: ModelDescriptor, category: TaskCategory): CategoryScore {
  const profile = profileFor(model);
  const trait = CATEGORY_TRAIT[category];
  const raw = profile.traits[trait] ?? 0;
  const seed = SEED[model.vendorModel];
  return {
    score: Math.round(raw),
    source: seed?.source ?? 'documented',
    confidence: seed?.confidence ?? 'low',
    note: seed ? undefined : 'derived from model metadata',
  };
}

export interface RankedModel {
  model: ModelDescriptor;
  score: number;
  source: EvidenceSource;
  confidence: Confidence;
  /** Why this model is where it is in the ranking. */
  reason: string;
  /** True when the model is currently selectable (configured + inside quota). */
  available: boolean;
}

export interface RankOptions {
  /** Providers that are configured and inside quota right now. */
  availableProviders?: Set<string>;
  /** Providers known to be failing right now. */
  unhealthyProviders?: Set<string>;
  /** Models to exclude (e.g. retired ids). */
  exclude?: Set<string>;
  /** Only include models with these capabilities. */
  requireCapabilities?: string[];
  /** Cap on returned entries. */
  limit?: number;
}

/**
 * Rank every free-eligible model for one task category.
 *
 * Competence decides the order. Availability and health are reported alongside
 * and used only to *mark* a model, never to reorder competence — a temporarily
 * exhausted specialist keeps its rank and returns to it when its quota resets.
 * The caller (the router) walks the ranking and skips unavailable entries, which
 * is what makes failover category-aware.
 */
export function rankForCategory(
  category: TaskCategory,
  catalogue: ModelDescriptor[],
  opts: RankOptions = {},
): RankedModel[] {
  const out: RankedModel[] = [];
  for (const model of catalogue) {
    if (!model.freeEligible) continue;
    if (opts.exclude?.has(model.id)) continue;
    if (opts.requireCapabilities?.length) {
      const ok = opts.requireCapabilities.every((c) => model.capabilities.includes(c as any));
      if (!ok) continue;
    }
    const s = scoreFor(model, category);
    if (s.score <= 0) continue;
    const available =
      !opts.availableProviders || opts.availableProviders.has(model.provider);
    const healthy = !opts.unhealthyProviders?.has(model.provider);
    out.push({
      model,
      score: s.score,
      source: s.source,
      confidence: s.confidence,
      available: available && healthy,
      reason: `${CATEGORY_TRAIT[category]} ${s.score}/100 (${s.source}, ${s.confidence} confidence)`,
    });
  }
  out.sort((a, b) => b.score - a.score || a.model.priority - b.model.priority);
  return opts.limit ? out.slice(0, opts.limit) : out;
}

/** The full specialist ranking table, for the management UI. */
export function specialistRankings(
  categories: TaskCategory[],
  catalogue: ModelDescriptor[],
  opts: RankOptions = {},
): Array<{ category: TaskCategory; ranked: RankedModel[] }> {
  return categories.map((category) => ({
    category,
    ranked: rankForCategory(category, catalogue, { ...opts, limit: 8 }),
  }));
}

/** Test/ops hook: expose the seed table size for diagnostics. */
export function seedSize(): number {
  return Object.keys(SEED).length;
}
