/**
 * Central Model Gateway — shared types.
 *
 * One interface every vendor adapter implements, so routing, quota and audit
 * never need to know a vendor's wire format. Nothing in this file talks to the
 * network; it is pure shape.
 */

export type ProviderId =
  | 'groq'
  | 'cloudflare'
  | 'openrouter'
  | 'ollama-cloud'
  | 'huggingface'
  | 'cerebras'
  | 'sambanova'
  | 'nvidia'
  | 'gemini'
  | 'anthropic'
  | 'openai'
  | 'local';

/**
 * Truthful connection state. These are the only values the UI is allowed to
 * render, and each one means exactly what it says:
 *
 *  - connected_tested      credential present AND a real request succeeded
 *  - connected_untested    credential present, no successful request yet
 *  - configured_unavailable credential present but the host is unreachable
 *  - requires_credentials  no credential (or a placeholder) in the environment
 *  - quota_exhausted       free allowance spent for the current window
 *  - auth_failed           the provider rejected the credential
 *  - paid_blocked          paid-only provider, refused by policy
 *  - disconnected          not configured and not reachable
 */
export type ConnectionState =
  | 'connected_tested'
  | 'connected_untested'
  | 'configured_unavailable'
  | 'requires_credentials'
  | 'quota_exhausted'
  | 'auth_failed'
  | 'paid_blocked'
  | 'free_access_unavailable'
  | 'disconnected';

export type Capability = 'text' | 'reasoning' | 'vision' | 'tools' | 'streaming';

/** Whether a model's weights are open or the vendor's own proprietary model. */
export type ModelLicence = 'open-weight' | 'proprietary';

export interface ModelDescriptor {
  /** Stable id used in routing and in the API, e.g. `groq:openai/gpt-oss-120b`. */
  id: string;
  provider: ProviderId;
  /** The vendor's own model id, sent on the wire. */
  vendorModel: string;
  displayName: string;
  capabilities: Capability[];
  /** Context window in tokens, when the vendor publishes one. */
  contextWindow?: number;
  /**
   * Whether this model may be used without spending money. A model with
   * `freeEligible === false` is never sent a request — enforced in the router
   * and again in the gateway.
   */
  freeEligible: boolean;
  /** Lower number = tried earlier within the same provider. */
  priority: number;
  /** Open-weight vs proprietary, for the model-management catalogue. */
  licence?: ModelLicence;
  /** SPDX-ish licence label where the vendor publishes one (e.g. `Apache-2.0`). */
  licenceName?: string;
  /** Parameter count in billions, when published. */
  parametersB?: number;
  /** True when the model accepts image input. Mirrors `capabilities.includes('vision')`. */
  vision?: boolean;
  /** True when the model supports parallel tool calls. */
  parallelTools?: boolean;
  /** True when the model supports JSON/schema-constrained output. */
  structuredOutput?: boolean;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  /** Optional image parts (data URL or https URL) for vision-capable models. */
  images?: string[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface GatewayRequest {
  messages: ChatMessage[];
  /** Optional explicit model id (`provider:model`). Honoured only if free-eligible. */
  model?: string;
  /** Task hint used by the router when no model is pinned. */
  task?: 'chat' | 'reasoning' | 'vision' | 'tools' | 'summarise' | 'coding';
  temperature?: number;
  maxTokens?: number;
  tools?: ToolDefinition[];
  stream?: boolean;
  /** Caller-supplied correlation id; generated when absent. */
  requestId?: string;
  /** Reasoning effort hint for models that support it (GPT-OSS, Qwen). */
  reasoningEffort?: 'low' | 'medium' | 'high';
  /** Ask for a JSON object response where the model supports it. */
  jsonMode?: boolean;
  /**
   * Restrict failover to these model ids.
   *
   * The task orchestrator sets this to the *category* ranking so a coding task
   * that fails over stays on coding specialists instead of dropping to whatever
   * the global provider order happens to prefer. When absent, the gateway uses
   * its normal global chain.
   */
  allowedModels?: string[];
}

export interface Usage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface GatewayResponse {
  requestId: string;
  /** The model that actually answered — never the one that was merely preferred. */
  model: string;
  provider: ProviderId;
  text: string;
  toolCalls?: ToolCallRequest[];
  usage?: Usage;
  /** Providers that were tried and failed before this one answered. */
  attempts: AttemptRecord[];
  latencyMs: number;
}

export interface AttemptRecord {
  provider: ProviderId;
  model: string;
  ok: boolean;
  error?: string;
  latencyMs: number;
}

export interface StreamDelta {
  requestId: string;
  model: string;
  provider: ProviderId;
  delta: string;
  done: boolean;
}

export interface ProviderHealth {
  provider: ProviderId;
  state: ConnectionState;
  reachable: boolean;
  detail: string;
  checkedAt: string;
  /** Round-trip of the probe in ms, when it completed. */
  latencyMs?: number;
}

export interface ProviderStatus {
  provider: ProviderId;
  state: ConnectionState;
  /** Exact env var(s) the operator must supply, when state is requires_credentials. */
  requiredEnv: string[];
  models: ModelDescriptor[];
  detail: string;
  /** Where the operator generates a key, for the UI's "add credential" panel. */
  keyUrl?: string;
  /** Whether genuine free inference exists on this provider. */
  freeTier: boolean;
  /** Whether a payment method / billing activation is required. */
  requiresBilling: boolean;
  /** Last successful inference timestamp in this process, if any. */
  lastSuccessAt?: string;
  /** Rolling average latency in ms, if any request has completed. */
  avgLatencyMs?: number;
}

/**
 * The single interface every adapter implements.
 *
 * `isConfigured()` must be cheap and synchronous: it only inspects the
 * environment. `healthCheck()` is the one that may touch the network.
 */
export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly displayName: string;
  /** Env vars this adapter needs. Empty for the local bridge. */
  readonly requiredEnv: string[];
  /** True when every required env var is present and not a placeholder. */
  isConfigured(): boolean;
  /** Models this adapter can serve. Static; no network. */
  listModels(): ModelDescriptor[];
  /** One non-streaming completion. Throws on transport/auth errors. */
  complete(model: ModelDescriptor, req: GatewayRequest): Promise<{
    text: string;
    toolCalls?: ToolCallRequest[];
    usage?: Usage;
  }>;
  /** Optional streaming. Adapters without it are served non-streaming. */
  stream?(
    model: ModelDescriptor,
    req: GatewayRequest,
    onDelta: (delta: string) => void,
  ): Promise<{ text: string; usage?: Usage }>;
  /** Network reachability + credential validity, as far as it can be known. */
  healthCheck(): Promise<ProviderHealth>;
  /**
   * Optional: refresh the model list from the vendor's live `/models` endpoint.
   * Best-effort; a failure leaves the curated catalogue in place.
   */
  discoverModels?(): Promise<void | ModelDescriptor[]>;
}

/** Thrown by adapters when the vendor rejects the credential. */
export class ProviderAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderAuthError';
  }
}

/** Thrown by adapters when the vendor rate-limits or the free allowance is gone. */
export class ProviderQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderQuotaError';
  }
}

/** Thrown when a paid model is requested. Never retried, never downgraded silently. */
export class PaidModelRefusedError extends Error {
  constructor(modelId: string) {
    super(`Model "${modelId}" is paid-only and is refused by policy.`);
    this.name = 'PaidModelRefusedError';
  }
}
