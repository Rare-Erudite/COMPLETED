/**
 * Task taxonomy — what kind of intelligence does this request need?
 *
 * RARE must not use one generic ranking for every activity. This module turns a
 * request (its text, its declared task hint, its attachments) into a set of task
 * categories, each with a weight. The specialist rankings in `capability.ts`
 * are keyed by exactly these categories.
 *
 * A request may belong to several categories at once — building a mobile app
 * needs architecture, coding, debugging, tool execution and testing. The router
 * uses the weighted set, not a single label.
 */

export type TaskCategory =
  | 'reasoning'
  | 'architecture'
  | 'software-development'
  | 'code-generation'
  | 'debugging'
  | 'code-review'
  | 'research'
  | 'fact-verification'
  | 'writing'
  | 'document-generation'
  | 'document-analysis'
  | 'mathematics'
  | 'data-analysis'
  | 'vision'
  | 'audio'
  | 'tool-calling'
  | 'planning'
  | 'autonomous-execution'
  | 'self-building'
  | 'general-conversation';

export const ALL_CATEGORIES: TaskCategory[] = [
  'reasoning',
  'architecture',
  'software-development',
  'code-generation',
  'debugging',
  'code-review',
  'research',
  'fact-verification',
  'writing',
  'document-generation',
  'document-analysis',
  'mathematics',
  'data-analysis',
  'vision',
  'audio',
  'tool-calling',
  'planning',
  'autonomous-execution',
  'self-building',
  'general-conversation',
];

export const CATEGORY_LABELS: Record<TaskCategory, string> = {
  reasoning: 'Deep reasoning & problem solving',
  architecture: 'Software architecture',
  'software-development': 'Software development & project building',
  'code-generation': 'Code generation',
  debugging: 'Debugging & error resolution',
  'code-review': 'Code review & security analysis',
  research: 'Research & information retrieval',
  'fact-verification': 'Fact verification & source analysis',
  writing: 'Writing & editing',
  'document-generation': 'Document generation',
  'document-analysis': 'PDF / Word / Excel / PowerPoint analysis',
  mathematics: 'Mathematical reasoning',
  'data-analysis': 'Data analysis',
  vision: 'Image & vision understanding',
  audio: 'Audio & transcription',
  'tool-calling': 'Tool calling & agent execution',
  planning: 'Multi-step planning',
  'autonomous-execution': 'Autonomous project execution',
  'self-building': 'RARE self-building & system maintenance',
  'general-conversation': 'General conversation',
};

export interface TaskClassification {
  /** Weighted categories, highest weight first. Never empty. */
  categories: Array<{ category: TaskCategory; weight: number; evidence: string }>;
  /** The single dominant category, for display and for the primary ranking. */
  primary: TaskCategory;
  /** Capabilities the request requires of a model. */
  requiredCapabilities: Array<'text' | 'reasoning' | 'vision' | 'tools' | 'streaming'>;
  /** Rough complexity 1–5, used to size the output budget. */
  complexity: number;
  /** True when the request needs tool/function calling to be done properly. */
  needsTools: boolean;
  /** True when the request carries image input. */
  needsVision: boolean;
}

/** Keyword → category signals. Ordered so the strongest signal wins ties. */
const SIGNALS: Array<{ category: TaskCategory; weight: number; patterns: RegExp[] }> = [
  {
    category: 'self-building',
    weight: 1.0,
    patterns: [/\bself[- ]?build/i, /\bimprove (yourself|your own)\b/i, /\bmaintain (the|your) system\b/i, /\brare (itself|system)\b/i],
  },
  {
    category: 'architecture',
    weight: 0.95,
    patterns: [/\barchitect(ure|ural)?\b/i, /\bsystem design\b/i, /\bdesign (the|a) (system|schema|api|database)\b/i, /\bscalab/i, /\bmicroservice/i, /\bdata model\b/i],
  },
  {
    category: 'debugging',
    weight: 0.95,
    patterns: [/\bdebug/i, /\bfix (the|this) (bug|error|issue|failure)\b/i, /\bstack ?trace\b/i, /\bwhy (does|is) .* (fail|break|crash)/i, /\bnot working\b/i, /\bregression\b/i, /\btroubleshoot/i, /\bthrow(s|ing)?\b/i, /\b(TypeError|ReferenceError|SyntaxError|RangeError)\b/i, /\bexception\b/i, /\bcrash(es|ed|ing)?\b/i],
  },
  {
    category: 'code-review',
    weight: 0.9,
    patterns: [/\bcode review\b/i, /\breview (this|the) (code|pr|pull request|diff)\b/i, /\bsecurity (audit|review|analysis)\b/i, /\bvulnerab/i, /\bstatic analysis\b/i],
  },
  {
    category: 'code-generation',
    weight: 0.9,
    patterns: [/\bwrite (a|the) (function|class|component|script|module|endpoint)\b/i, /\bimplement\b/i, /\brefactor\b/i, /\bgenerate code\b/i, /\badd (a|an) (feature|endpoint|route|component)\b/i],
  },
  {
    category: 'software-development',
    weight: 0.9,
    patterns: [/\bbuild (a|an|the) (app|application|website|service|api|backend|frontend|project)\b/i, /\bcreate (a|an|the) (app|application|website|service|project)\b/i, /\bdevelop\b/i, /\bcodebase\b/i, /\brepository\b/i, /\bdeploy\b/i],
  },
  {
    category: 'mathematics',
    weight: 0.9,
    patterns: [/\bcalculat/i, /\bsolve\b/i, /\bequation\b/i, /\bderivative\b/i, /\bintegral\b/i, /\bprobability\b/i, /\bmatrix\b/i, /\bmath/i, /\d+\s*[+\-*/^]\s*\d+/],
  },
  {
    category: 'data-analysis',
    weight: 0.85,
    patterns: [/\banaly[sz]e (the|this) (data|dataset|csv|numbers|metrics)\b/i, /\bstatistic/i, /\btrend/i, /\bcorrelat/i, /\bchart\b/i, /\bvisuali[sz]/i, /\bspreadsheet\b/i],
  },
  {
    category: 'document-analysis',
    weight: 0.85,
    patterns: [/\b(pdf|docx?|xlsx?|pptx?|powerpoint|excel|word document)\b/i, /\bextract (the|from) (table|text|data)\b/i, /\bocr\b/i, /\binvoice\b/i, /\breceipt\b/i],
  },
  {
    category: 'document-generation',
    weight: 0.8,
    patterns: [/\bwrite (a|the) (report|document|memo|proposal|spec|plan)\b/i, /\bgenerate (a|the) (report|document|deck|presentation)\b/i, /\bslides?\b/i, /\bpresentation\b/i],
  },
  {
    category: 'vision',
    weight: 0.95,
    patterns: [/\b(image|photo|picture|screenshot|diagram|chart image)\b/i, /\blook at (this|the) (image|picture|screenshot)\b/i, /\bwhat('s| is) in (this|the) (image|picture)\b/i, /\bdescribe (this|the) (image|photo)\b/i],
  },
  {
    category: 'audio',
    weight: 0.95,
    patterns: [/\btranscri(be|ption|pt)\b/i, /\baudio\b/i, /\bvoice ?(note|memo|recording)\b/i, /\bspeech\b/i, /\bpodcast\b/i],
  },
  {
    category: 'research',
    weight: 0.85,
    patterns: [/\bresearch\b/i, /\bfind (out|information) about\b/i, /\bsearch (the web|for)\b/i, /\blook up\b/i, /\bwhat('s| is) the latest\b/i, /\bcompare\b/i, /\bsources?\b/i],
  },
  {
    category: 'fact-verification',
    weight: 0.85,
    patterns: [/\bverify\b/i, /\bfact[- ]?check\b/i, /\bis (it|this) true\b/i, /\bconfirm (that|whether)\b/i, /\bcross[- ]?check\b/i, /\bevidence\b/i],
  },
  {
    category: 'writing',
    weight: 0.8,
    patterns: [/\bwrite (a|an|the) (email|message|post|article|essay|blog|copy|letter)\b/i, /\brewrite\b/i, /\bedit (this|the) (text|copy|paragraph)\b/i, /\bsummar(y|ise|ize)\b/i, /\bdraft\b/i, /\btone\b/i],
  },
  {
    category: 'planning',
    weight: 0.8,
    patterns: [/\bplan\b/i, /\broadmap\b/i, /\bbreak (this|it) down\b/i, /\bstep[- ]by[- ]step\b/i, /\bstrategy\b/i, /\bmilestone/i],
  },
  {
    category: 'autonomous-execution',
    weight: 0.9,
    patterns: [/\bautonomous/i, /\bend[- ]to[- ]end\b/i, /\bdo (it|this) (all|entirely)\b/i, /\bwithout (asking|interruption)\b/i, /\bcomplete (the|this) (task|project)\b/i],
  },
  {
    category: 'tool-calling',
    weight: 0.85,
    patterns: [/\buse (the|a) tool\b/i, /\bcall (the|an) api\b/i, /\brun (the|a) command\b/i, /\bexecute\b/i, /\bfunction call/i, /\bagent\b/i],
  },
  {
    category: 'reasoning',
    weight: 0.75,
    patterns: [/\bthink (hard|carefully|step by step)\b/i, /\breason(ing)?\b/i, /\bprove\b/i, /\blogic/i, /\bdeduce\b/i, /\bwhy\b/i, /\bexplain (why|how)\b/i],
  },
];

/** Declared task hints map straight onto categories with high confidence. */
const HINT_MAP: Record<string, TaskCategory> = {
  chat: 'general-conversation',
  reasoning: 'reasoning',
  vision: 'vision',
  tools: 'tool-calling',
  summarise: 'writing',
  coding: 'code-generation',
};

/**
 * Classify a request.
 *
 * `text` is the concatenated user-visible content. `hint` is the caller's
 * declared task (from `GatewayRequest.task`). `hasImages` is set when any
 * message carries image parts.
 */
export function classifyTask(
  text: string,
  hint?: string,
  hasImages = false,
): TaskClassification {
  const scores = new Map<TaskCategory, { weight: number; evidence: string }>();

  const add = (category: TaskCategory, weight: number, evidence: string) => {
    const prev = scores.get(category);
    if (!prev || weight > prev.weight) scores.set(category, { weight, evidence });
  };

  // A declared hint is strong evidence but not absolute — a "coding" hint on a
  // request that is plainly a vision question should not win outright.
  if (hint && HINT_MAP[hint]) {
    add(HINT_MAP[hint], 0.7, `declared task hint "${hint}"`);
  }

  for (const signal of SIGNALS) {
    for (const pattern of signal.patterns) {
      const match = pattern.exec(text);
      if (match) {
        add(signal.category, signal.weight, `matched "${match[0].slice(0, 40)}"`);
        break;
      }
    }
  }

  if (hasImages) add('vision', 1.0, 'request carries image input');

  // Nothing matched: this is ordinary conversation.
  if (scores.size === 0) {
    add('general-conversation', 0.5, 'no specialist signal detected');
  }

  const categories = [...scores.entries()]
    .map(([category, v]) => ({ category, weight: v.weight, evidence: v.evidence }))
    .sort((a, b) => b.weight - a.weight);

  const requiredCapabilities: TaskClassification['requiredCapabilities'] = ['text'];
  if (hasImages || categories.some((c) => c.category === 'vision')) requiredCapabilities.push('vision');
  if (categories.some((c) => c.category === 'reasoning' || c.category === 'mathematics' || c.category === 'architecture')) {
    requiredCapabilities.push('reasoning');
  }
  const needsTools = categories.some((c) =>
    ['tool-calling', 'autonomous-execution', 'software-development', 'self-building', 'data-analysis'].includes(c.category),
  );
  if (needsTools) requiredCapabilities.push('tools');

  // Complexity: how many distinct specialist areas, plus length and explicit
  // multi-step language. 1 = trivial, 5 = a full project.
  const distinct = categories.filter((c) => c.weight >= 0.8).length;
  const long = text.length > 1200 ? 1 : text.length > 400 ? 0.5 : 0;
  const multiStep = /\b(then|after that|finally|first.*second|step \d)\b/i.test(text) ? 1 : 0;
  const complexity = Math.max(1, Math.min(5, Math.round(1 + distinct * 0.7 + long + multiStep)));

  return {
    categories,
    primary: categories[0].category,
    requiredCapabilities: [...new Set(requiredCapabilities)],
    complexity,
    needsTools,
    needsVision: hasImages || categories.some((c) => c.category === 'vision'),
  };
}

/**
 * Output-token budget for a request.
 *
 * This is the Phase 9 fix. A reasoning model spends part of its completion
 * budget on hidden reasoning tokens; a flat small cap leaves `content` empty
 * even though the model "answered". The budget therefore scales with the task
 * and is raised further for models known to reason.
 */
export function outputBudget(
  classification: TaskClassification,
  opts: { reasoningModel?: boolean; requested?: number } = {},
): number {
  if (typeof opts.requested === 'number' && opts.requested > 0) {
    // Honour an explicit caller budget, but never let it starve a reasoning
    // model below the floor where it would return an empty visible answer.
    return opts.reasoningModel ? Math.max(opts.requested, 1024) : opts.requested;
  }
  const base = [512, 1024, 2048, 4096, 8192][Math.min(4, classification.complexity - 1)];
  return opts.reasoningModel ? Math.max(base, 2048) : base;
}
