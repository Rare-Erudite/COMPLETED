export type ProviderType =
  | 'offline_cognitive'
  | 'local_transformers'
  | 'local_ollama'
  | 'local_llamacpp'
  | 'openai_compatible'
  | 'gemini_coprocessor'
  | 'rare_intelligence';

export interface ModelInfo {
  id: string;
  name: string;
  version: string;
  architecture: string;
  type: ProviderType;
  requires_api_key: boolean;
  is_configured?: boolean;
  is_available: boolean;
  active: boolean;
  weights_location: string;
  execution_environment: string;
  notes: string;
}

export interface GenerationOptions {
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
  activeConversationId?: string;
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
  thinkHarder?: boolean;
  persona?: string;
  isVoiceCall?: boolean;
  /**
   * The model this specific user selected (`provider:model`). Resolved per
   * request from that user's own stored preference — never a process-global
   * setting. The gateway refuses it if it is paid or on an unavailable
   * provider, and reports the model that actually answered.
   */
  requestedModel?: string;
}

export interface ToolCall {
  tool: string;
  arguments: Record<string, any>;
}

export interface GenerationResult {
  reply: string;
  thought?: string;
  modelUsed: string;
  providerType: ProviderType;
  toolCalls?: ToolCall[];
  actionDetected?: {
    type: 'project_build' | 'document_work' | 'schedule_create' | 'image_create' | 'memory_stored' | 'self_dev';
    data?: any;
    summary?: string;
  };
}

export interface IModelProvider {
  getInfo(): Promise<ModelInfo>;
  isAvailable(): Promise<boolean>;
  generate(prompt: string, context?: string, options?: GenerationOptions): Promise<GenerationResult>;
}

// -----------------------------------------------------------------------------
// Tool Primitives
// -----------------------------------------------------------------------------
export type ToolName =
  | 'READ_FILE'
  | 'WRITE_FILE'
  | 'SEARCH'
  | 'RUN_COMMAND'
  | 'RUN_TEST'
  | 'BUILD_PROJECT'
  | 'INSPECT_ERROR'
  | 'CREATE_CHECKPOINT'
  | 'RESTORE_CHECKPOINT'
  | 'RESEARCH'
  | 'MEMORY_RECALL'
  | 'MEMORY_STORE'
  | 'OPEN_URL'
  | 'READ_DOCUMENT'
  | 'SEARCH_LIBRARY'
  | 'START_RESEARCH'
  | 'SCAFFOLD_PROJECT'
  | 'RUN_PROJECT_STAGE';

export type RiskLevel = 'low' | 'medium' | 'high' | 'prohibited';

export interface ToolInputSchema {
  type: 'object';
  properties: Record<string, { type: string; description: string; enum?: string[] }>;
  required: string[];
}

export interface ToolSpec {
  name: ToolName;
  description: string;
  category: 'filesystem' | 'execution' | 'inspection' | 'security' | 'research' | 'memory' | 'content';
  risk: RiskLevel;
  requiresDeveloperAuth: boolean;
  inputSchema: ToolInputSchema;
}

export interface ToolExecutionResult {
  success: boolean;
  tool: ToolName;
  output?: any;
  error?: string;
  executionTimeMs: number;
  auditId?: string;
}

// -----------------------------------------------------------------------------
// Memory Records
// -----------------------------------------------------------------------------
export interface MemoryRecord {
  id: string;
  kind: 'preference' | 'project_decision' | 'technical_constraint' | 'discussion' | 'fact' | 'identity' | 'user_fact';
  text: string;
  tags: string[];
  importance: number; // 1 to 5
  timestamp: string;
  source: 'user_stated' | 'system_inferred' | 'session_summary';
  verifiedByUser?: boolean;
}

// -----------------------------------------------------------------------------
// Checkpoints
// -----------------------------------------------------------------------------
export interface CheckpointRecord {
  id: string;
  timestamp: string;
  description: string;
  status: 'known_good' | 'experimental' | 'unverified';
  filesCount: number;
  filesList: string[];
  snapshotDir: string;
  hash: string;
}

// -----------------------------------------------------------------------------
// Learning & Development Trajectories
// -----------------------------------------------------------------------------
export interface DevelopmentTrajectory {
  id: string;
  task: string;
  plan: string;
  actions: string[];
  changedFiles: string[];
  failureDiagnosed?: string;
  repairApplied?: string;
  repairAttempts: number;
  // 'not_run' is a real outcome: a run blocked before verification (no grounded
  // patch, or a refused permission) never executed the checks, and reporting it
  // as 'failed' would imply tests ran and failed.
  testOutcome: 'passed' | 'failed' | 'not_run';
  status: 'VERIFIED_SUCCESS' | 'REVERTED_ON_FAILURE';
  timestamp: string;
  auditTrail: string[];
}

// -----------------------------------------------------------------------------
// Evaluation Vector & Suite
// -----------------------------------------------------------------------------
export interface EvaluationTestCase {
  id: string;
  vector: 'reasoning' | 'coding' | 'debugging_repair' | 'tool_use' | 'memory_recall' | 'safety_sandbox';
  description: string;
  passed: boolean;
  score: number; // 0 to 100
  details: string;
  executionTimeMs: number;
}

export interface EvaluationReport {
  evaluated: boolean;
  timestamp: string;
  runtime_environment: string;
  model_tested: string;
  overallScore: number;
  vectors: {
    reasoning: number;
    coding: number;
    debugging_repair: number;
    tool_use: number;
    memory_recall: number;
    safety_sandbox: number;
  };
  totalTests: number;
  passedTests: number;
  failedTests: number;
  testCases: EvaluationTestCase[];
  methodology: string;
}
