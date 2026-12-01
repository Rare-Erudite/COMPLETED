/**
 * RARE — Connector Framework: types
 *
 * A "connector" is a real app or service RARE can be connected to — GitHub,
 * Gmail, Slack, Notion, Supabase, Vercel, Hugging Face, Gemini, and so on.
 * This is deliberately NOT the MCP tool-server model: an MCP server is a
 * protocol endpoint that exposes tools, whereas a connector is an identity
 * (an account) plus an auth method plus a set of real actions that call that
 * service's own public API.
 *
 * The contract every connector must satisfy:
 *   - identity:      who/what it connects to (id, name, category, docs URL)
 *   - auth:          how it authenticates (token, api-key, oauth2, none)
 *   - test():        a real call that proves the credential works
 *   - capabilities:  the actions it can actually perform
 *   - action():      dispatch a named action against the real service
 *
 * A connector is only ever reported as `connected` when a real test() call
 * succeeded. Nothing here claims a service works when it does not.
 */

export type ConnectorAuthKind = 'token' | 'api-key' | 'oauth2' | 'basic' | 'none';

export type ConnectorCategory =
  | 'dev'
  | 'cloud'
  | 'data'
  | 'ai'
  | 'productivity'
  | 'communication'
  | 'media'
  | 'finance'
  | 'automation'
  | 'search'
  | 'storage'
  | 'observability'
  | 'commerce'
  | 'other';

/** One credential field a connector needs from the user. */
export interface ConnectorCredentialField {
  key: string;
  label: string;
  /** Never echo a secret back to the client. */
  secret: boolean;
  required: boolean;
  placeholder?: string;
  help?: string;
}

/** A single action a connector can perform against the real service. */
export interface ConnectorActionDef {
  id: string;
  name: string;
  description: string;
  /** JSON-schema-ish description of the arguments, for the UI to render. */
  params?: Array<{
    key: string;
    label: string;
    type: 'string' | 'number' | 'boolean' | 'json';
    required: boolean;
    placeholder?: string;
  }>;
  /** True when the action changes remote state (write). */
  mutating?: boolean;
}

export interface ConnectorTestResult {
  ok: boolean;
  /** Human-readable proof, e.g. "Authenticated as Rare-Erudite (id 324266131)". */
  detail: string;
  /** Optional structured evidence (account name, counts, latency). */
  evidence?: Record<string, unknown>;
  latencyMs?: number;
  /** HTTP status of the proving call, when there was one. */
  httpStatus?: number;
}

export interface ConnectorActionResult {
  ok: boolean;
  action: string;
  data?: unknown;
  error?: string;
  httpStatus?: number;
  latencyMs?: number;
}

/** Stored credential material for one connector, per owner. */
export interface ConnectorCredentials {
  [fieldKey: string]: string;
}

/** Persisted connection record (never contains the raw secret in API output). */
export interface ConnectorConnectionRecord {
  connectorId: string;
  connected: boolean;
  /** Which credential fields are present (values are never returned). */
  fieldsPresent: string[];
  /** Stored credential values. Never serialised to the client. */
  credentials?: ConnectorCredentials;
  /** Account identity discovered by the last successful test. */
  accountLabel?: string;
  connectedAt?: string;
  lastTestAt?: string;
  lastTestOk?: boolean;
  lastTestDetail?: string;
  /** OAuth state, when the connector uses OAuth. */
  oauth?: {
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number;
    scope?: string;
    tokenType?: string;
  };
}

/** The runtime context handed to a connector's test/action implementation. */
export interface ConnectorContext {
  credentials: ConnectorCredentials;
  oauth?: ConnectorConnectionRecord['oauth'];
  /** Owner id, for connectors that need to scope storage. */
  ownerId: string;
  /** Fetch with a timeout, so a hung service cannot hang the request. */
  fetchJson: <T = unknown>(
    url: string,
    init?: RequestInit & { timeoutMs?: number },
  ) => Promise<{ ok: boolean; status: number; data: T | null; text: string }>;
}

/**
 * The interface every connector implements. `test` and `action` are real
 * network calls — there is no simulation path.
 */
export interface ConnectorDefinition {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  /** Where a user gets credentials / authorises the app. */
  docsUrl: string;
  authKind: ConnectorAuthKind;
  /** Credential fields for token/api-key/basic connectors. */
  credentialFields: ConnectorCredentialField[];
  /** OAuth configuration, when authKind === 'oauth2'. */
  oauth?: {
    authorizeUrl: string;
    tokenUrl: string;
    scopes: string[];
    /** Env var names holding the client id/secret. */
    clientIdEnv: string;
    clientSecretEnv: string;
    /** Extra authorize params (e.g. access_type=offline). */
    extraAuthParams?: Record<string, string>;
  };
  capabilities: ConnectorActionDef[];
  /**
   * How this service is integrated: 'rest-api-key', 'oauth2', 'bot-token',
   * 'personal-access-token', 'service-account', 'mcp'. Shown in the UI so the
   * owner knows what they are being asked for.
   */
  integrationMethod?: string;
  /**
   * Action ids that have actually been exercised against the live service.
   * An action absent from this list is implemented but NOT live-verified, and
   * the UI must not present it as tested.
   */
  liveTestedOperations?: string[];
  /** Real connection test. Must make a genuine call to the service. */
  test: (ctx: ConnectorContext) => Promise<ConnectorTestResult>;
  /** Real action dispatch. */
  action: (
    actionId: string,
    args: Record<string, unknown>,
    ctx: ConnectorContext,
  ) => Promise<ConnectorActionResult>;
}

/**
 * The honest status of one integration. Every value means exactly what it says,
 * and the UI renders the value the backend computed — never a static flag.
 *
 *   available_in_catalogue          listed, but no adapter is wired yet
 *   implementation_in_progress      an adapter exists but is not finished
 *   authentication_required         adapter ready, no credential supplied
 *   oauth_app_registration_required the server lacks the OAuth client id/secret
 *   credentials_required            a required credential field is missing
 *   awaiting_owner_authorisation    OAuth app registered, owner has not consented
 *   connected                       a real test() succeeded
 *   connected_untested              credential present, no successful test yet
 *   functional_verified             connected AND at least one action live-tested
 *   partially_functional            connected, but some operations are unverified
 *   permission_denied               the service rejected the credential's scope
 *   temporarily_unavailable         the service is unreachable right now
 *   disconnected                    previously connected, now removed
 *   unsupported                     the service has no usable public API
 */
export type ConnectorStatus =
  | 'available_in_catalogue'
  | 'implementation_in_progress'
  | 'authentication_required'
  | 'oauth_app_registration_required'
  | 'credentials_required'
  | 'awaiting_owner_authorisation'
  | 'connected'
  | 'connected_untested'
  | 'functional_verified'
  | 'partially_functional'
  | 'permission_denied'
  | 'temporarily_unavailable'
  | 'disconnected'
  | 'unsupported';

/** What the API returns for one connector in the catalogue. */
export interface ConnectorView {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  docsUrl: string;
  authKind: ConnectorAuthKind;
  integrationMethod?: string;
  credentialFields: Array<Omit<ConnectorCredentialField, 'secret'> & { secret: boolean }>;
  capabilities: ConnectorActionDef[];
  /** Live state. */
  status: ConnectorStatus;
  connected: boolean;
  accountLabel?: string;
  lastTestAt?: string;
  lastTestOk?: boolean;
  lastTestDetail?: string;
  /** True when the server has the OAuth client id/secret to start a flow. */
  oauthReady?: boolean;
  /** Why it is not connected, when it is not. */
  reason?: string;
  // --- Verified-inventory fields (mandate Part B.1) -------------------------
  /** True when a real adapter implementation exists for this service. */
  hasAdapter: boolean;
  /** True when the adapter implements authentication. */
  authImplemented: boolean;
  /** True when every required credential field is present in the store. */
  credentialsConfigured: boolean;
  /** True when the owner has authorised the service (OAuth token or saved key). */
  ownerAuthorised: boolean;
  /** Action ids the adapter implements. */
  operationsImplemented: string[];
  /** Action ids actually exercised against the live service. */
  operationsLiveTested: string[];
  /** Exactly what is missing before this can work. */
  missing: string[];
  /** True only when the service is genuinely usable right now. */
  usable: boolean;
}
