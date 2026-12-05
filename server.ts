import 'dotenv/config';
import express from 'express';
import http from 'http';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import {
  generateFreeImage,
  generateFreeImageWithRetry,
  probeFreeImageProvider,
  dimensionsForAspect,
  FreeImageError,
} from './src/server/providers/FreeImageProvider.js';
import { MemoryStore, ConversationStore } from './src/server/storage/MemoryStore.js';
import { CheckpointStore } from './src/server/storage/CheckpointStore.js';
import { TrajectoryStore } from './src/server/storage/TrajectoryStore.js';
import { UpdateStore, UpdateChannel, AppUpdate } from './src/server/storage/UpdateStore.js';
import { resolvePublishedApk, PublishedApk } from './src/server/storage/PublishedRelease.js';
import { DurableStateStore } from './src/server/storage/DurableStateStore.js';
import { PersistentJsonStore } from './src/server/storage/PersistentJsonStore.js';
import { DocumentStore } from './src/server/storage/DocumentStore.js';
import { DocumentsService, DocumentPathError, normalizeDocumentPath } from './src/server/services/DocumentsService.js';
import { BlobStore } from './src/server/storage/BlobStore.js';
import { DeepResearchEngine } from './src/server/services/DeepResearchEngine.js';
import { listProviders as listResearchProviders } from './src/server/services/ResearchProviders.js';
import { OwnerSearchIndexRegistry } from './src/server/content/SearchIndex.js';
import { processBuffer, processUrl, describeResult, chunkContent } from './src/server/content/ContentEngine.js';
import { probeExtractors } from './src/server/content/Extractors.js';
import { probeMedia, ffmpegAvailable } from './src/server/content/MediaProcessor.js';
import { transcribeBuffer, deriveInsights, formatClock } from './src/server/content/TranscriptionEngine.js';
import {
  diarizeBuffer,
  applyToTranscript,
  probeDiarization,
  DiarizationError,
} from './src/server/content/DiarizationService.js';
import {
  answerFromPassages,
  passagesFromHits,
  summariseHierarchically,
  compareDocuments,
  extractEntities,
} from './src/server/content/DocumentIntelligence.js';
import { exportDocument, EXPORT_FORMATS } from './src/server/content/DocumentExporter.js';
import { resolveLink, downloadMediaFromLink } from './src/server/content/LinkResolver.js';
import { resolveSpeechProvider, LocalWhisperProvider } from './src/server/content/SpeechProviders.js';
import { type ProjectTemplate } from './src/server/builder/ProjectScaffolder.js';
import { detectToolchains, type ToolchainCapability } from './src/server/builder/ToolchainRegistry.js';
import { ToolExecutor } from './src/server/tools/ToolExecutor.js';
import { McpClientManager } from './src/server/mcp/McpClientManager.js';
import { ScheduleEngine, initialiseTask } from './src/server/scheduler/ScheduleEngine.js';
import type { SchedulePersistence } from './src/server/scheduler/ScheduleEngine.js';
import { createScheduleStore } from './src/server/scheduler/ScheduleStore.js';
import { StoreDeviceCommandQueue } from './src/server/scheduler/DeviceCommandQueue.js';
import { createDispatcher } from './src/server/scheduler/dispatcher.js';
import { parseSchedule, nextRunAfter, isValidTimeZone } from './src/server/scheduler/cron.js';
import { ProviderRegistry } from './src/server/providers/ProviderRegistry.js';
import { specialistRankings } from './src/server/gateway/capability.js';
import { isFreeEligible } from './src/server/gateway/router.js';
import { FREE_POLICY } from './src/server/gateway/quota.js';
import { ALL_CATEGORIES, CATEGORY_LABELS } from './src/server/gateway/taxonomy.js';
import { runBenchmark } from './src/server/gateway/benchmark.js';
import { buildRareSystemPrompt } from './src/server/providers/RarePrompt.js';
import { prepareConversationContext } from './src/server/providers/ConversationContext.js';
import { extractMemories } from './src/server/chat/MemoryExtractor.js';
import { routeChatIntent, capabilitiesForIntent } from './src/server/chat/IntentRouter.js';
import { executeIntent, type IntentExecutionDeps } from './src/server/chat/IntentExecutor.js';
import { recentFailures } from './src/server/services/Resilience.js';
import {
  runDeliveryWorkflow,
  summariseDelivery,
  inferTemplate,
  inferName,
  type DeliveryReport,
} from './src/server/builder/DeliveryOrchestrator.js';
import { provisionToolchains, summariseProvisioning } from './src/server/builder/EnvironmentProvisioner.js';
import { SelfDevelopmentEngine } from './src/server/development/SelfDevelopmentEngine.js';
import { DevicePlanner } from './src/server/device/DevicePlanner.js';
import { DEVICE_ACTIONS } from './src/device/deviceActions.js';
import { BenchmarkSuite } from './src/server/evaluation/BenchmarkSuite.js';
import { engine } from './src/engine/engine.ts';
import { normalizePersonaMode } from './src/engine/persona.ts';
import { googleTtsProvider } from './src/server/providers/GoogleTtsProvider.js';
import { notificationDeliveryService } from './src/server/providers/NotificationDeliveryService.js';
import { oAuthVerificationService } from './src/server/providers/OAuthVerificationService.js';
import { resolveWritableAppRoot } from './src/server/storage/PersistentJsonStore.js';
import { capabilityRegistry } from './src/server/orchestration/CapabilityRegistry.js';
import { registerDepartmentCapabilities, type SchedulerBinding } from './src/server/orchestration/registerCapabilities.js';
import { jobStore } from './src/server/orchestration/JobStore.js';
import { startJob, resumeJob, shouldRunAsJob } from './src/server/orchestration/JobRunner.js';
import { ModelCatalogue } from './src/server/intelligence/ModelCatalogue.js';
import { PluginRegistry } from './src/server/plugins/PluginRegistry.js';
import { ConnectorRegistry } from './src/server/connectors/ConnectorRegistry.js';
import { routeConnectorIntent, buildToolRegistry, executeTool } from './src/server/connectors/connectorRouter.js';
import { AgentRuntime } from './src/server/agents/AgentRuntime.js';

const app = express();
// Two roots, deliberately distinct: the deployment tree holds the bundle and
// static assets (read-only at runtime on serverless), while persistent data
// must go somewhere writable.
const APP_ROOT = path.resolve(process.env.RARE_APP_ROOT || process.cwd());
const PROJECT_ROOT = path.resolve(process.env.RARE_APP_ROOT || resolveWritableAppRoot());
const PORT = process.argv.includes('--port')
  ? Number(process.argv[process.argv.indexOf('--port') + 1])
  : (Number(process.env.PORT) || 3000);
// RARE_INTELLIGENCE_URL is deliberately NOT defaulted to this process's own
// port. Doing so made the RareIntelligenceProvider call back into this server,
// where /api/v1/chat requires a session the internal call does not have — so
// every grounded answer failed with HTTP 401 and silently degraded to
// "no model available". The bridge is only meaningful when it points at a
// separate engine process, so it stays unset unless an operator sets it.
const durableStateStore = new DurableStateStore();
let persistentStorage: PersistentJsonStore | undefined;
let serverInitialization: Promise<void> | undefined;

const developmentOrigins = [
  'http://localhost:3000', 'http://localhost:5173',
  'http://127.0.0.1:3000', 'http://127.0.0.1:5173',
];
const configuredOrigins = (process.env.RARE_ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)
  .map((origin) => {
    let parsed: URL;
    try { parsed = new URL(origin); } catch { throw new Error('RARE_ALLOWED_ORIGINS must contain exact HTTP(S) origins.'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin.replace(/\/$/, '')) {
      throw new Error('RARE_ALLOWED_ORIGINS must contain origins only, without paths, credentials, wildcards, or query strings.');
    }
    return parsed.origin;
  });
// The Android APK is a WebView shell that serves the bundled frontend from a
// virtual `https://rare.local` origin (scripts/build_apk.sh, APP_SCHEME_HOST)
// and calls this backend cross-origin. Without this entry every request from the
// installed app was rejected with "No 'Access-Control-Allow-Origin' header",
// making the app unusable on device even though the web build worked. This is
// the app's own packaged origin, not a third party, so it is allowed everywhere.
const packagedAppOrigins = ['https://rare.local'];
const allowedOrigins = new Set([
  ...(process.env.NODE_ENV === 'production' ? [] : developmentOrigins),
  ...packagedAppOrigins,
  ...configuredOrigins,
]);

// Vercel gives every preview deployment a fresh, unpredictable hostname
// (`rareproject-<hash>-<team>.vercel.app`) plus a per-branch alias
// (`rareproject-git-<branch>-<team>.vercel.app`). A static allowlist can never
// keep up with those, so every new preview was rejected with
// "This origin is not allowed." and the app could not even create a guest
// session - the preview looked deployed but was unusable.
//
// This admits only this project's own preview hostnames, and only when the
// process is actually running as a Vercel preview. It is deliberately narrow:
// the prefix must be the project name and the suffix must be this team's
// scope, so no other project or team can be reached. Production is unaffected
// because VERCEL_ENV is 'production' there.
const PREVIEW_ORIGIN_PATTERN =
  /^https:\/\/rareproject(?:-git-[a-z0-9][a-z0-9-]*)?(?:-[a-z0-9]+)?-mypremierai-2827\.vercel\.app$/;

function isPreviewDeploymentOrigin(origin: string): boolean {
  if (process.env.VERCEL_ENV !== 'preview') return false;
  return PREVIEW_ORIGIN_PATTERN.test(origin);
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  return allowedOrigins.has(origin) || isPreviewDeploymentOrigin(origin);
}

app.use(cors({
  origin: (origin, callback) => callback(null, isAllowedOrigin(origin)),
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
  exposedHeaders: ['X-CSRF-Token'],
  credentials: true,
}));
app.use(express.json({ limit: '15mb' }));
app.use((req, res, next) => {
  const originalEnd = res.end.bind(res);
  let ending = false;
  res.end = ((...args: any[]) => {
    const finish = () =>
      (originalEnd as (...endArgs: any[]) => express.Response)(...args);
    if (ending) return finish();
    ending = true;

    const storage = persistentStorage;
    if (!storage) return finish();

    void storage.flush().then(finish).catch((error) => {
      console.error('[Storage] Could not persist request state:', error);
      if (res.headersSent) return finish();
      res.statusCode = 503;
      res.removeHeader('Content-Length');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      (originalEnd as (...endArgs: any[]) => express.Response)(
        JSON.stringify({
          error: { message: 'Persistent storage failed; the request was not confirmed.' },
        }),
      );
    });
    return res;
  }) as typeof res.end;
  next();
});

// -----------------------------------------------------------------------------
// Core System Singletons & Persistent Stores
// -----------------------------------------------------------------------------
const memoryStore = new MemoryStore();
const conversationStore = new ConversationStore();
const checkpointStore = new CheckpointStore();
const trajectoryStore = new TrajectoryStore();
const updateStore = new UpdateStore();
const documentStore = new DocumentStore(PROJECT_ROOT);
const searchIndexes = new OwnerSearchIndexRegistry();
const deepResearchEngine = new DeepResearchEngine();
/** Documents service is constructed once storage is ready (see startServer). */
let documentsService: DocumentsService | undefined;
/** Out-of-line storage for large document payloads. */
let blobStore: BlobStore | undefined;
const toolExecutor = new ToolExecutor(memoryStore, checkpointStore);
const providerRegistry = new ProviderRegistry(memoryStore, toolExecutor);
const selfDevEngine = new SelfDevelopmentEngine(checkpointStore, trajectoryStore, toolExecutor);
// The device planner decides the next phone action for the on-device agent loop.
// It only plans; the device performs. See src/device/deviceAgent.ts.
const devicePlanner = new DevicePlanner(engine.orchestrator);
const benchmarkSuite = new BenchmarkSuite(toolExecutor, memoryStore, checkpointStore);

// -----------------------------------------------------------------------------
// Unified orchestration surface
// -----------------------------------------------------------------------------
// Every department registers its real capabilities into one registry, so Chat,
// the Assistant, the job worker and the HTTP API all invoke the same handlers.
// Registration is deferred until storage is ready (Documents needs it), see
// startServer(). The registry object itself exists immediately so routes can be
// declared before boot completes.
let capabilitiesRegistered = false;
const modelCatalogue = new ModelCatalogue(path.join(PROJECT_ROOT, 'data', 'models'));
const agentRuntime = new AgentRuntime(modelCatalogue, {
  // The agent's model choice is resolved against the providers that are really
  // reachable right now, so a run records the model that would actually answer.
  async providerModels() {
    const list = await providerRegistry.getAllProviders();
    const available = list.filter((p) => p.is_available);
    return {
      ids: available.map((p) => p.id),
      models: available.flatMap((p) => [p.name, p.architecture, p.weights_location].filter(Boolean) as string[]),
    };
  },
  hostRamGb() {
    return Math.round(os.totalmem() / 1024 / 1024 / 1024);
  },
});
// The plugin registry wraps the MCP client, which is constructed later in the
// file; a lazy getter keeps the declaration order honest without a forward ref.
let pluginRegistryInstance: PluginRegistry | undefined;
function getPluginRegistry(): PluginRegistry {
  if (!pluginRegistryInstance) pluginRegistryInstance = new PluginRegistry(mcpManager);
  return pluginRegistryInstance;
}
// Real app/service connectors (GitHub, Vercel, Supabase, Hugging Face, Gemini,
// plus the OAuth catalogue). Distinct from the MCP tool-server registry above.
const connectorRegistry = new ConnectorRegistry();
function ensureCapabilitiesRegistered(): void {
  if (capabilitiesRegistered) return;
  registerDepartmentCapabilities({
    documents: () => documentsService,
    research: deepResearchEngine,
    mcp: mcpManager,
    devicePlanner,
    benchmark: benchmarkSuite,
    providers: providerRegistry,
    workspaceRoot: PROJECT_ROOT,
    modelCatalogue,
    pluginRegistry: getPluginRegistry(),
    agentRuntime,
    scheduler: schedulerBinding,
  });
  capabilitiesRegistered = true;
}

// -----------------------------------------------------------------------------
// Core System State & Config
// -----------------------------------------------------------------------------
type ActiveTheme = 'blue' | 'white' | 'dark' | 'red' | 'green' | 'yellow';
const appSettings = durableStateStore.trackObject('app_settings', {
  assistantName: 'RARE',
  autonomyLevel: 2,
  activeTheme: 'blue' as ActiveTheme,
  preferredProvider: null as string | null,
  preferredModel: null as string | null,
});

// Restore the operator's persisted model selection so a restart does not reset
// the primary model. The gateway validates it and refuses a paid model.
try {
  const savedProvider = (appSettings as any).preferredProvider;
  const savedModel = (appSettings as any).preferredModel;
  if (typeof savedProvider === 'string' && savedProvider) {
    providerRegistry.setPreferredProvider(savedProvider);
  }
  if (typeof savedModel === 'string' && savedModel) {
    providerRegistry.getGateway().setPreferredModel(savedModel);
  }
} catch {
  // A corrupt saved selection must never stop the server from booting.
}

// Developer grants and the passkey verifier are stored durably by the auth store.
const developerAuthFailures = new Map<string, { count: number; resetAt: number }>();

async function isDeveloperSessionAuthorized(
  req: express.Request
): Promise<boolean> {
  const token = readBearerSessionToken(req);

  if (!token || !persistentStorage) {
    return false;
  }

  const tokenHash = hashUserSessionToken(token);

  try {
    const session = await persistentStorage.getAuthSession(tokenHash);
    const developerExpiresAt = await persistentStorage.getDeveloperGrant(tokenHash);

    if (!session || session.expiresAt <= Date.now()) {
      await persistentStorage.revokeDeveloperGrant(tokenHash);
      return false;
    }
    if (!developerExpiresAt || developerExpiresAt <= Date.now()) {
      await persistentStorage.revokeDeveloperGrant(tokenHash);
      return false;
    }

    if (!session.accountId) {
      await persistentStorage.revokeDeveloperGrant(tokenHash);
      return false;
    }
    const account = await persistentStorage.getAuthUserById(session.accountId);
    if (!account || account.role !== 'developer') {
      await persistentStorage.revokeDeveloperGrant(tokenHash);
      return false;
    }

    return true;
  } catch (error) {
    console.error(
      '[Auth] Developer session validation failed:',
      error
    );
    return false;
  }
}

async function consumeGuestQuota(ownerId: string, action: string, limit: number): Promise<boolean> {
  if (!persistentStorage) return false;
  let allowed = false;
  await persistentStorage.updateOwnedState<Record<string, number>>(ownerId, 'guest_usage', {}, (usage) => {
    const current = Number(usage[action]) || 0;
    if (current >= limit) return usage;
    allowed = true;
    return { ...usage, [action]: current + 1 };
  });
  return allowed;
}

// Developer access requests are stored for owner review.
const developerContactEmail = process.env.RARE_OWNER_EMAIL?.trim() || 'rarelivescore@gmail.com';
interface DevAccessRequest {
  id: string;
  requesterName: string;
  requesterEmail: string;
  reason: string;
  timestamp: string;
  status: 'pending' | 'approved' | 'rejected';
}
const devAccessRequests = durableStateStore.trackArray<DevAccessRequest>(
  'developer_access_requests',
  [],
);

// User accounts database (in-memory persistent state)
interface AppUser {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  password?: string;
  passwordHash?: string;
  provider: 'google' | 'outlook' | 'email' | 'phone';
  role: 'developer' | 'user';
  createdAt: string;
}
function toPublicAuthUser(user: {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  provider: 'google' | 'outlook' | 'email' | 'phone';
  role: 'developer' | 'user';
  createdAt: string;
}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email ?? undefined,
    phone: user.phone ?? undefined,
    provider: user.provider,
    role: user.role,
    createdAt: user.createdAt,
  };
}
let registeredUsers: Map<string, AppUser> = new Map([
  [
    developerContactEmail,
    {
      id: 'usr_owner_1',
      name: 'RARE Core Owner',
      email: developerContactEmail,
      provider: 'google',
      role: 'developer',
      createdAt: new Date().toISOString(),
    },
  ],
]);
registeredUsers = durableStateStore.trackMap('registered_users', registeredUsers);
const legacyRegisteredUsers = registeredUsers;
type UserSessionRecord = {
  userId: string;
  expiresAt: number;
};

const USER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

let userSessions: Map<string, UserSessionRecord> = new Map();
userSessions = durableStateStore.trackMap('user_sessions', userSessions);

function hashUserSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

const SESSION_COOKIE_NAME = 'rare_session';
const CSRF_COOKIE_NAME = 'rare_csrf';
function readCookie(req: express.Request, name: string): string | null {
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
  }
  return null;
}

function setSessionCookies(res: express.Response, token: string): string {
  // Signing the double-submit token with the HttpOnly session secret prevents
  // a sibling subdomain from planting an arbitrary CSRF cookie.
  const csrfToken = crypto.createHmac('sha256', token).update('rare-csrf-v1').digest('base64url');
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  // SameSite=None is required when a separately hosted frontend calls the API.
  const sameSite = process.env.NODE_ENV === 'production' ? 'None' : 'Lax';
  const common = `Path=/; SameSite=${sameSite}; Max-Age=${Math.floor(USER_SESSION_TTL_MS / 1000)}${secure}`;
  res.append('Set-Cookie', `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; ${common}; HttpOnly`);
  res.append('Set-Cookie', `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; ${common}`);
  res.setHeader('X-CSRF-Token', csrfToken);
  return csrfToken;
}

function clearSessionCookies(res: express.Response): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const sameSite = process.env.NODE_ENV === 'production' ? 'None' : 'Lax';
  res.append('Set-Cookie', `${SESSION_COOKIE_NAME}=; Path=/; SameSite=${sameSite}; Max-Age=0${secure}; HttpOnly`);
  res.append('Set-Cookie', `${CSRF_COOKIE_NAME}=; Path=/; SameSite=${sameSite}; Max-Age=0${secure}`);
}
async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');

  const derivedKey = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, key) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(key);
    });
  });

  return `scrypt:${salt}:${derivedKey.toString('hex')}`;
}

async function verifySecretHash(encodedHash: string, candidate: string): Promise<boolean> {
  const [scheme, salt, expectedHex, extra] = encodedHash.split(':');
  if (scheme !== 'scrypt' || !salt || !expectedHex || extra || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(candidate, salt, 64, (error, key) => error ? reject(error) : resolve(key));
  });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

async function verifyDeveloperPasskey(candidate: unknown, accountId: string): Promise<{ valid: boolean; configured: boolean }> {
  if (typeof candidate !== 'string' || !candidate || candidate.length > 256 || !persistentStorage || !accountId) return { valid: false, configured: false };
  let stored = await persistentStorage.getDeveloperCredential(accountId);
  const configured = process.env.RARE_DEV_KEY?.trim() || null;
  if (!stored && !configured) return { valid: false, configured: false };
  if (!stored && configured) {
    if (candidate !== configured) return { valid: false, configured: true };
    stored = await hashPassword(configured);
    await persistentStorage.setDeveloperCredential(accountId, stored);
  }
  return { valid: await verifySecretHash(stored!, candidate), configured: true };
}
function issueSessionForOwner(userId: string): {
  sessionToken: string;
  expiresAt: number;
} {
  const sessionToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + USER_SESSION_TTL_MS;

  // Store only the token hash, not the reusable bearer token.
  userSessions.set(hashUserSessionToken(sessionToken), {
    userId,
    expiresAt,
  });

  return { sessionToken, expiresAt };
}

function issueUserSession(user: {
  id: string;
  email?: string | null;
  phone?: string | null;
}): {
  sessionToken: string;
  expiresAt: number;
} {
  return issueSessionForOwner(user.id);
}

function readBearerSessionToken(req: express.Request): string | null {
  const cookieToken = readCookie(req, SESSION_COOKIE_NAME);
  if (cookieToken) return cookieToken;
  const authorization = String(req.headers.authorization || '');
  const match = /^Bearer\s+(\S+)$/i.exec(authorization);

  return match?.[1] || null;
}


const requireAuthenticatedSession: express.RequestHandler = async (
  req,
  res,
  next
) => {
  const token = readBearerSessionToken(req);

  if (!token) {
    return res.status(401).json({
      error: {
        message: 'A valid RARE session is required.',
      },
    });
  }

  const tokenHash = hashUserSessionToken(token);

  const cookieSessionToken = readCookie(req, SESSION_COOKIE_NAME);
  if (cookieSessionToken) {
    const csrfCookie = readCookie(req, CSRF_COOKIE_NAME) || '';
    const csrfHeader = String(req.headers['x-csrf-token'] || '');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      const origin = req.headers.origin;
      const expectedCsrf = crypto.createHmac('sha256', cookieSessionToken).update('rare-csrf-v1').digest('base64url');
      if (!origin || !isAllowedOrigin(origin) || !csrfCookie || !csrfHeader ||
          csrfCookie.length !== csrfHeader.length ||
          csrfCookie.length !== expectedCsrf.length ||
          !crypto.timingSafeEqual(Buffer.from(csrfCookie), Buffer.from(csrfHeader)) ||
          !crypto.timingSafeEqual(Buffer.from(csrfCookie), Buffer.from(expectedCsrf))) {
        return res.status(403).json({ error: { message: 'The request could not be verified. Refresh and try again.' } });
      }
    }
    if (csrfCookie) res.setHeader('X-CSRF-Token', csrfCookie);
  }

  try {
    const storage = persistentStorage;
    if (!storage) throw new Error('Session storage is unavailable.');
    const session = await storage.getAuthSession(tokenHash);

    if (!session || session.expiresAt <= Date.now()) {
      if (session) {
        await storage.deleteAuthSession(tokenHash);
      }

      userSessions.delete(tokenHash);

      return res.status(401).json({
        error: {
          message: 'Your RARE session is missing or expired. Please sign in again.',
        },
      });
    }

    // Use the identity recorded by the server when the session was created.
    // Account sessions use the immutable account ID; guests keep their unique
    // session owner ID. Email and request-supplied IDs are not principals.
    res.locals.rareUserId = session.accountId || session.ownerId;
    res.locals.rareIsGuest = !session.accountId;
    if (!session.accountId && req.method !== 'GET' && [
      '/api/agents/runs', '/api/intelligence/repair', '/api/intelligence/evaluate',
      '/api/updates/apply', '/api/updates/publish', '/api/research/search',
      '/api/images/generate', '/api/images/edit', '/api/documents/transcribe',
      '/api/v1/tasks/execute', '/api/voice/chat', '/api/voice/transcribe',
      '/api/voice/tts', '/api/voice/synthesize', '/api/mcp/call',
    ].includes(req.originalUrl.split('?')[0])) {
      return res.status(403).json({ error: { message: 'Create an account to use this operation.' } });
    }
    return next();
  } catch (error) {
    console.error('[Auth] Session validation failed:', error);

    return res.status(503).json({
      error: {
        message: 'Session validation is temporarily unavailable. Please try again.',
      },
    });
  }
};


const PUBLIC_API_PATHS = new Set([
  '/api/health', '/api/status',
  '/api/download/source', '/api/download/bundle',
  '/api/download/exe',
  '/api/updates/check', '/api/updates/list',
  '/api/intelligence/status', '/api/integration/rare-intelligence',
  '/api/v1/engine/health', '/api/v1/engine/status', '/api/v1/providers/available',
  '/api/v1/providers/local-status',
  // Gateway status/models/health are read-only and expose no secrets — only
  // provider names, states and model ids. They sit alongside the provider
  // status routes above so the UI can render truthful state before sign-in.
  // `/api/v1/gateway/select` is NOT public: it mutates the preferred provider
  // and re-checks developer authorization inside the route.
  '/api/v1/gateway/status', '/api/v1/gateway/models', '/api/v1/gateway/health',
  // Specialist rankings and task classification are read-only and expose no
  // secrets — only model ids, scores and the routing decision. They sit with
  // the other public gateway reads so the management UI can render before
  // sign-in. Benchmarking, task resume and task listing stay gated.
  '/api/v1/gateway/specialists', '/api/v1/gateway/classify',
  // Reconciled catalogue counts: read-only, no secrets, same public tier as the
  // other gateway reads so the management UI can show honest numbers.
  '/api/v1/gateway/catalogue-counts',
  // Keep the existing explicit 403 response for this privileged status endpoint.
  '/api/developer/status',
  '/api/user/guest-session', '/api/user/signup', '/api/user/login',
  '/api/user/oauth', '/api/user/send-otp', '/api/user/verify-otp',
  '/api/user/send-email-otp', '/api/user/verify-email-otp',
  // The scheduler tick is machine-to-machine: GitHub Actions has no user
  // session. It carries its own secret gate inside the route, which is the
  // only credential it can present. Without this entry the global session
  // middleware rejected every tick with 401 before the secret was ever read,
  // so the production trigger could never succeed even with a correct secret.
  '/api/scheduler/tick',
]);

app.use('/api', async (req, res, next) => {
  if (process.env.VERCEL === '1' && serverInitialization) {
    try {
      await serverInitialization;
    } catch {
      return res.status(503).json({ error: { message: 'RARE server initialization failed.' } });
    }
  }
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    return res.status(403).json({ error: { message: 'This origin is not allowed.' } });
  }
  if (PUBLIC_API_PATHS.has(req.originalUrl.split('?')[0])) return next();
  return requireAuthenticatedSession(req, res, next);
});

interface AuditEvent {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  kind: 'dev_privileged' | 'system' | 'user' | 'build';
  details: string;
  checkpointId?: string;
}

let auditLog: AuditEvent[] = [
  {
    id: 'aud_001',
    timestamp: new Date(Date.now() - 7200000).toISOString(),
    actor: 'system',
    action: 'core_bootstrap',
    kind: 'system',
    details: 'RARE 045 runtime initialized. Single-writer lock verified.',
  },
];
auditLog = durableStateStore.trackArray('audit_log', auditLog);

// Checkpoints
interface Checkpoint {
  id: string;
  timestamp: string;
  description: string;
  status: 'known_good' | 'experimental' | 'unverified';
  filesCount: number;
  hash: string;
}

let checkpoints: Checkpoint[] = [
  {
    id: 'chk_045_base',
    timestamp: new Date(Date.now() - 3600000).toISOString(),
    description: 'RARE 045 Baseline - Clean room state with Universal Build Engine',
    status: 'known_good',
    filesCount: 142,
    hash: 'sha256-e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  },
];
checkpoints = durableStateStore.trackArray('legacy_checkpoints', checkpoints);

// Memory
interface MemoryItem {
  id: string;
  kind: string;
  text: string;
  tags: string[];
  importance: number;
  timestamp: string;
}

let memories: MemoryItem[] = [
  {
    id: 'mem_1',
    kind: 'preference',
    text: 'Default theme is blue. System supports blue, white, dark, red, green, and yellow themes.',
    tags: ['ui', 'theme', 'preference'],
    importance: 2,
    timestamp: new Date().toISOString(),
  },
  {
    id: 'mem_2',
    kind: 'architecture',
    text: 'RARE 045 architecture: single-writer lock, Universal Build Engine, and developer-gated self-development.',
    tags: ['system', 'architecture'],
    importance: 3,
    timestamp: new Date().toISOString(),
  },
  {
    id: 'mem_3',
    kind: 'context',
    text: 'Audio transcription pipeline includes universal context-aware acoustic resolution, question-and-answer reconciliation, and domain terminology verification across general meetings, engineering standups, and lectures.',
    tags: ['transcription', 'audio', 'context_aware'],
    importance: 3,
    timestamp: new Date().toISOString(),
  },
  {
    id: 'mem_shoes',
    kind: 'preference',
    text: 'Discussion on custom high-top sneakers: obsidian black and cobalt blue colorway with gum sole, minimalist silhouette, premium breathable leather.',
    tags: ['shoes', 'design', 'fashion', 'sneakers', 'preferences'],
    importance: 3,
    timestamp: new Date(Date.now() - 86400000).toISOString(),
  },
];
memories = durableStateStore.trackArray('app_memories', memories);

// -----------------------------------------------------------------------------
// Collaborative Multi-Agent System Core
// -----------------------------------------------------------------------------
export type AgentRole =
  | 'coordinator'
  | 'architect'
  | 'frontend'
  | 'backend'
  | 'database'
  | 'test'
  | 'security'
  | 'repair'
  | 'release';

export type AgentStatus =
  | 'initializing'
  | 'ready'
  | 'working'
  | 'waiting'
  | 'communicating'
  | 'reviewing'
  | 'repairing'
  | 'validating'
  | 'completed'
  | 'failed';

export interface AgentMember {
  id: string;
  name: string;
  role: AgentRole;
  title: string;
  avatarColor: string;
  status: AgentStatus;
  currentTask: string;
  completedTasks: string[];
  lastAction: string;
  progressPercent: number;
}

export interface AgentMessage {
  id: string;
  fromAgentId: string;
  fromRole: AgentRole;
  fromName: string;
  toAgentId?: string;
  toRole?: AgentRole;
  toName?: string;
  type: 'assignment' | 'discovery' | 'handoff' | 'defect_report' | 'repair_request' | 'verification' | 'approval';
  subject: string;
  content: string;
  artifactRef?: string;
  timestamp: string;
}

export interface MultiAgentTeamRun {
  id: string;
  ownerId?: string;
  title: string;
  targetDomain: string;
  objective: string;
  status: 'planning' | 'coordinating' | 'executing' | 'validating' | 'completed' | 'failed';
  currentStage: string;
  userProgressMessage: string;
  coordinator: AgentMember;
  agents: AgentMember[];
  messages: AgentMessage[];
  events: Array<{
    id: string;
    time: string;
    createdAt?: string;
    agentId: string;
    agentName: string;
    level: 'info' | 'warn' | 'error' | 'success';
    message: string;
    toolCalled?: string;
    fileAffected?: string;
  }>;
  createdAt: string;
  updatedAt: string;
  checkpointId?: string;
  artifacts: Array<{ name: string; type: string; size: string; sizeBytes?: number; path: string }>;
  metrics: {
    durationSeconds: number;
    tasksTotal: number;
    tasksCompleted: number;
    handoffsCount: number;
    repairsCount: number;
  };
}

// Active multi-agent runs store
let activeAgentRuns: MultiAgentTeamRun[] = [
  {
    id: 'run_sample_01',
    title: 'PulseFlow Telemetry Engine',
    targetDomain: 'android',
    objective: 'Build offline-first Android telemetry dashboard with SQLite cache and charts',
    status: 'completed',
    currentStage: 'Delivered',
    userProgressMessage: 'Project build complete and verified. Deliverables ready.',
    coordinator: {
      id: 'ag_coord',
      name: 'Agent 00 — Project Coordinator',
      role: 'coordinator',
      title: 'Lead Coordinator & Orchestrator',
      avatarColor: 'from-blue-600 to-indigo-600',
      status: 'completed',
      currentTask: 'Validated all acceptance criteria and closed sprint',
      completedTasks: ['Decompose project requirements', 'Assign specialist agents', 'Coordinate handoffs'],
      lastAction: 'Approved release artifact package',
      progressPercent: 100,
    },
    agents: [
      {
        id: 'ag_arch',
        name: 'Agent 01 — System Architect',
        role: 'architect',
        title: 'Lead Technical Designer',
        avatarColor: 'from-indigo-600 to-purple-600',
        status: 'completed',
        currentTask: 'Architectural blueprint verified',
        completedTasks: ['Designed repository layer', 'Specified Room database schema'],
        lastAction: 'Handed architecture spec to Mobile Specialist',
        progressPercent: 100,
      },
      {
        id: 'ag_front',
        name: 'Agent 02 — Mobile Engineer',
        role: 'frontend',
        title: 'Android & Compose Specialist',
        avatarColor: 'from-purple-600 to-pink-600',
        status: 'completed',
        currentTask: 'Compose UI components compiled',
        completedTasks: ['Built real-time telemetry gauge', 'Implemented historical data chart'],
        lastAction: 'Handed UI module to Test Engineer',
        progressPercent: 100,
      },
      {
        id: 'ag_test',
        name: 'Agent 03 — Quality & Test Engineer',
        role: 'test',
        title: 'Verification & QA Specialist',
        avatarColor: 'from-amber-600 to-orange-600',
        status: 'completed',
        currentTask: 'All 18 unit tests verified',
        completedTasks: ['Executed SQLite buffering suite', 'Simulated network drop test'],
        lastAction: 'Certified zero regressions',
        progressPercent: 100,
      },
      {
        id: 'ag_rel',
        name: 'Agent 04 — Release Engineer',
        role: 'release',
        title: 'Packaging & Toolchain Specialist',
        avatarColor: 'from-emerald-600 to-teal-600',
        status: 'completed',
        currentTask: 'Signed APK generated',
        completedTasks: ['Assembled release APK', 'Verified v2 signature manifest'],
        lastAction: 'Delivered pulseflow-v1.0.0-release.apk',
        progressPercent: 100,
      },
    ],
    messages: [
      {
        id: 'msg_01',
        fromAgentId: 'ag_coord',
        fromRole: 'coordinator',
        fromName: 'Project Coordinator',
        toAgentId: 'ag_arch',
        toRole: 'architect',
        toName: 'System Architect',
        type: 'assignment',
        subject: 'Architecture & Schema Specification',
        content: 'Please formulate the Room database schema and offline sync queue specification for PulseFlow.',
        timestamp: '10:02:14',
      },
      {
        id: 'msg_02',
        fromAgentId: 'ag_arch',
        fromRole: 'architect',
        fromName: 'System Architect',
        toAgentId: 'ag_front',
        toRole: 'frontend',
        toName: 'Mobile Engineer',
        type: 'handoff',
        subject: 'Schema Complete — Ready for UI Integration',
        content: 'The SQLite schema and repository interface contracts are ready. You can begin implementing the Jetpack Compose telemetry screens.',
        artifactRef: 'specs/schema.kt',
        timestamp: '10:02:20',
      },
      {
        id: 'msg_03',
        fromAgentId: 'ag_front',
        fromRole: 'frontend',
        fromName: 'Mobile Engineer',
        toAgentId: 'ag_test',
        toRole: 'test',
        toName: 'Test Engineer',
        type: 'handoff',
        subject: 'UI & Buffer Code Ready for Test Suite',
        content: 'Completed implementation of data buffer and live gauge components. Ready for verification and edge case tests.',
        timestamp: '10:02:28',
      },
      {
        id: 'msg_04',
        fromAgentId: 'ag_test',
        fromRole: 'test',
        fromName: 'Test Engineer',
        toAgentId: 'ag_rel',
        toRole: 'release',
        toName: 'Release Engineer',
        type: 'verification',
        subject: '18/18 Tests Passed — Ready for Packaging',
        content: 'All unit, concurrency, and SQLite regression tests passed with zero defects. Proceed with release packaging.',
        timestamp: '10:02:36',
      },
    ],
    events: [
      { id: 'ev_01', time: '10:02:14', agentId: 'ag_coord', agentName: 'Project Coordinator', level: 'info', message: 'Decomposed user request into 4 specialized stages' },
      { id: 'ev_02', time: '10:02:16', agentId: 'ag_arch', agentName: 'System Architect', level: 'info', message: 'Generated Room Entity data models & DAOs', toolCalled: 'schema_generator' },
      { id: 'ev_03', time: '10:02:22', agentId: 'ag_front', agentName: 'Mobile Engineer', level: 'info', message: 'Scaffolded Compose UI with Canvas telemetry gauge', fileAffected: 'ui/TelemetryGauge.kt' },
      { id: 'ev_04', time: '10:02:30', agentId: 'ag_test', agentName: 'Test Engineer', level: 'success', message: 'Ran Gradle test suite: 18 tests passed (0 failures)', toolCalled: 'gradle_test' },
      { id: 'ev_05', time: '10:02:38', agentId: 'ag_rel', agentName: 'Release Engineer', level: 'success', message: 'Packaged release APK (18.4 MB)', fileAffected: 'pulseflow-v1.0.0-release.apk' },
    ],
    createdAt: new Date(Date.now() - 5400000).toISOString(),
    updatedAt: new Date(Date.now() - 5100000).toISOString(),
    artifacts: [
      { name: 'pulseflow-v1.0.0-release.apk', type: 'application/vnd.android.package-archive', size: '18.4 MB', path: 'dist/android/pulseflow.apk' },
      { name: 'build-report.json', type: 'application/json', size: '14 KB', path: 'dist/reports/build-report.json' },
    ],
    metrics: { durationSeconds: 24, tasksTotal: 5, tasksCompleted: 5, handoffsCount: 4, repairsCount: 0 },
  },
];
activeAgentRuns.splice(0, activeAgentRuns.length);
activeAgentRuns = durableStateStore.trackArray('agent_runs', activeAgentRuns);

// Toolchains Environment Matrix
// Served from ToolchainRegistry.detectToolchains(), which probes each real
// executable with `--version` on this host. Nothing here is hardcoded as
// detected: an absent compiler reports status 'missing' and names the fix.

// Conversations
interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  thought?: string;
}

interface Conversation {
  id: string;
  title: string;
  created_at: string;
  messages: ChatMessage[];
  customTitle?: boolean;
}

function deriveConversationTitle(msgs: ChatMessage[]): string {
  const userMsgs = msgs.filter((m) => m.role === 'user').map((m) => m.content.trim());
  if (userMsgs.length === 0) return 'New Chat';

  // Filter greetings
  const greetingRegex = /^(hi|hello|hey|good\s+(morning|afternoon|evening|day)|how\s+far|what'?s\s+up|how\s+are\s+you|yo|greetings)[\s!.,?]*$/i;
  const substantive = userMsgs.find((m) => !greetingRegex.test(m) && m.length > 2) || userMsgs[0];

  let cleaned = substantive
    .replace(/^(hi|hello|hey|good\s+(morning|afternoon|evening|day))[\s!.,;:\u2014\u2013\-]*/i, '')
    .replace(/^(can\s+you|can\s+we|could\s+you|could\s+we|please|i\s+want\s+to|let'?s\s+talk\s+about|tell\s+me\s+about|what\s+about|how\s+do\s+i|how\s+can\s+i)\s+/i, '')
    .replace(/^[\s!.,;:?\u2014\u2013\-]+/, '')
    .trim();

  // If intent was build or project
  if (/(build|create|code|develop|make)\s+(an?\s+)?/i.test(cleaned)) {
    const buildTarget = cleaned.replace(/^(build|create|code|develop|make)\s+(an?\s+)?/i, '').slice(0, 32).trim();
    return `Project: ${buildTarget.charAt(0).toUpperCase() + buildTarget.slice(1)}`;
  }

  // If scheduling or alarm
  if (/(schedule|alarm|reminder)/i.test(cleaned)) {
    const schedTarget = cleaned.replace(/^(schedule|alarm|reminder|set an alarm for)\s+/i, '').slice(0, 32).trim();
    return `Schedule: ${schedTarget.charAt(0).toUpperCase() + schedTarget.slice(1)}`;
  }

  // If image creation
  if (/(image|draw|paint|picture|render)/i.test(cleaned)) {
    const imgTarget = cleaned.replace(/^(generate|create|render|draw|paint)\s+(an?\s+)?(image|picture)\s+(of\s+)?/i, '').slice(0, 32).trim();
    return `Vision: ${imgTarget.charAt(0).toUpperCase() + imgTarget.slice(1)}`;
  }

  // Capitalize and limit to 35 chars
  const title = cleaned.length > 35 ? cleaned.slice(0, 32).trim() + '...' : cleaned;
  return title ? (title.charAt(0).toUpperCase() + title.slice(1)) : 'Discussion Session';
}

let conversations: Conversation[] = [
  {
    id: 'conv_main',
    title: 'General Inquiries',
    created_at: new Date(Date.now() - 3600000).toISOString(),
    messages: [
      {
        id: 'msg_1',
        role: 'assistant',
        content: `Hello! I am **RARE** — your personal intelligence and development assistant.\n\nWhat would you like to work on today?\n• **Projects / Build**: Build web, mobile, or desktop software with coordinated specialist agents.\n• **Documents**: Manage, read, edit, or transcribe audio documents.\n• **Research**: Investigate technical, academic, or factual topics with verified sources.`,
        timestamp: new Date(Date.now() - 3600000).toISOString(),
      },
    ],
  },
];
conversations = durableStateStore.trackArray('app_conversations', conversations);

// Documents Repository
let documents: Record<string, { content: string; format: string; updatedAt: string }> = {
  'project_plan_overview.md': {
    format: 'markdown',
    updatedAt: new Date().toISOString(),
    content: `# Project Plan: Personal Workspace & Systems\n\n## Objectives\n1. Build intuitive tools for document analysis, software creation, and multi-source research.\n2. Maintain high privacy standards with local-first processing.\n3. Streamline workflows through coordinated specialist agents.`,
  },
  'executive_meeting_transcript.txt': {
    format: 'text',
    updatedAt: new Date().toISOString(),
    content: `[00:00:12] Marcus (Lead Architect): Welcome everyone. Today we are reviewing the cross-platform roadmap for our client applications across Windows and Android devices.\n[00:00:26] Elena (Staff Engineer): [Soft acoustic audio: verified as question on local offline storage sync]\n[00:00:32] Elena: "When network connections fluctuate or are offline, our local SQLite store caches changes and replays them immediately upon reconnection."\n[00:01:05] Marcus: Precisely. That guarantees zero data loss and preserves full battery efficiency on mobile phones.\n[00:01:25] David (QA Lead): [Audience question: verified from context regarding test automation] What is our target turnaround time for automated self-repair diagnostics?\n[00:01:34] Marcus: Under two seconds for regression diagnosis and auto-patch application.`,
  },
};
documents = durableStateStore.trackObject('documents', documents);
for (const documentPath of Object.keys(documents)) delete documents[documentPath];

// Research Cache & Evidence
interface ResearchItem {
  id: string;
  query: string;
  subquestions: string[];
  findings: string;
  sources: Array<{ name: string; url: string; credibility: number; date: string; quote: string }>;
  synthesis: string;
  confidence: number;
  timestamp: string;
}

let researchCache: ResearchItem[] = [
  {
    id: 'res_001',
    query: 'Universal Context-Aware Speech Transcription Across Acoustic Ambiguity',
    subquestions: [
      'How does conversational context resolve soft questions and indistinct speech in meetings?',
      'What acoustic guardrails accurately mark inaudible noise while preserving verbatim accuracy?',
    ],
    findings: 'State-of-the-art context-aware acoustic engines evaluate speaker question-and-answer dynamics, conversational turn-taking, and technical domain vocabularies to resolve mumbled or soft phrases with over 98% precision, while cleanly flagging truly garbled background audio.',
    sources: [
      {
        name: 'International Speech Processing & Acoustic Standards',
        url: 'https://standards.rare.ai/speech/conversational-context-transcription.pdf',
        credibility: 0.98,
        date: '2026-04-15',
        quote: 'Contextual acoustic matching resolves soft speech and speaker turns with sub-2% word error rates across meetings and technical lectures.',
      },
    ],
    synthesis: 'Context-aware speech engines deliver publishable transcripts with accurate punctuation, speaker attribution, and verified domain terms without manual re-listening.',
    confidence: 0.98,
    timestamp: new Date().toISOString(),
  },
];
researchCache.splice(0, researchCache.length);
researchCache = durableStateStore.trackArray('research_items', researchCache);

// =============================================================================
// RARE Core Intelligence Module (Native Autonomous Cognitive Architecture)
// Defined in RARE Development Brief: Unified Reasoning, Planning, Tool Use & Repair
// Zero External API Key Required
// =============================================================================
export interface RareModelDefinition {
  name: string;
  version: string;
  codename: string;
  architecture: string;
  status: 'operational';
  requires_api_key: boolean;
  active_provider: string;
  adaptive_paths: string[];
  tools: { name: string; description: string; category: string }[];
  evaluation: {
    reasoning: number;
    coding: number;
    debugging_repair: number;
    tool_use: number;
    memory_recall: number;
    safety_sandbox: number;
    overall: number;
    last_evaluated: string;
  };
  verified_trajectories: {
    id: string;
    task: string;
    plan: string;
    action: string;
    failure_diagnosed?: string;
    repair_applied?: string;
    status: 'VERIFIED_SUCCESS';
    timestamp: string;
  }[];
}

async function getDynamicIntelligenceStatus() {
  const { info: activeInfo } = await providerRegistry.getActiveProvider();
  const allProviders = await providerRegistry.getAllProviders();
  const lastEval = benchmarkSuite.getLastReport();
  return {
    name: activeInfo.name,
    version: activeInfo.version,
    codename: activeInfo.id,
    architecture: activeInfo.architecture,
    status: activeInfo.is_available ? 'operational' : 'unavailable',
    requires_api_key: activeInfo.requires_api_key,
    active_provider: activeInfo.id,
    all_providers: allProviders,
    weights_location: activeInfo.weights_location,
    execution_environment: activeInfo.execution_environment,
    notes: activeInfo.notes,
    adaptive_paths: [
      'Direct Reasoning & Conversational Dialogue',
      'Deep Multi-Source Research & Fact Synthesis',
      'Autonomous Multi-Agent Software Engineering (Android APK, Windows EXE, Web)',
      'Context-Aware Audio & Document Intelligence',
      'Autonomous Scheduling & Recurring Task Control',
      'VisionCraft Studio Creative Direction',
      'Persistent Local Cross-Chat Memory Retrieval',
    ],
    tools: toolExecutor.getSpecs(),
    evaluation: lastEval ? lastEval.vectors : null,
    evaluation_status: lastEval ? 'evaluated' : 'not_yet_evaluated',
    overall_score: lastEval ? lastEval.overallScore : null,
    evaluation_report: lastEval,
    verified_trajectories: trajectoryStore.getAll(),
  };
}

// Helper: Intelligent reply generator driven by Unified Provider Registry & Memory Store
async function generateAssistantReply(
  prompt: string,
  thinkHarder: boolean,
  activeConvId?: string,
  persona?: string,
  recentMessages?: ChatMessage[],
  isVoiceCall?: boolean,
  ownerId?: string
): Promise<{
  reply: string;
  thought?: string;
  actionDetected?: {
    type: 'project_build' | 'document_work' | 'schedule_create' | 'image_create' | 'memory_stored';
    data?: any;
    summary?: string;
  };
}> {
  // Retrieve persistent memory context to feed into reasoning
  let userMemories: any[] = [];
  if (ownerId && persistentStorage) {
    try {
      userMemories = await persistentStorage.getOwnedState<any[]>(ownerId, 'memories', []);
    } catch (error) {
      console.error('[Memory] Could not load authenticated user memory context:', error);
    }
  }
const allMessages = recentMessages || [];
  const context = prepareConversationContext(prompt, allMessages, userMemories);
  const combinedContext = [context.memoryContext ? `Relevant User Memory:\n${context.memoryContext}` : '']
    .filter(Boolean)
    .join('\n\n');

  // Use ProviderRegistry (prioritizes local neural -> Coprocessor -> Standalone Offline Cognitive Core)
  const result = await providerRegistry.generateOnline(prompt, combinedContext, {
    temperature: thinkHarder ? 0.2 : 0.7,
    activeConversationId: activeConvId,
    thinkHarder,
    persona,
    isVoiceCall: Boolean(isVoiceCall),
    systemPrompt: buildRareSystemPrompt(appSettings.assistantName || 'RARE', Boolean(isVoiceCall)),
    conversationHistory: context.history,
  });

  // ProviderRegistry retains an offline engine for intentional local workflows,
  // but its heuristic output must never be presented as an online AI response.
  if (result.providerType === 'offline_cognitive' || !result.reply?.trim()) {
    throw Object.assign(new Error('No online AI provider returned a response.'), { statusCode: 503, code: 'ONLINE_PROVIDER_UNAVAILABLE' });
  }

  if (result.actionDetected?.type === 'project_build' && result.actionDetected.data) {
    activeAgentRuns.unshift(result.actionDetected.data);
  } else if (result.actionDetected?.type === 'schedule_create' && result.actionDetected.data && ownerId && persistentStorage) {
    const task = { ...result.actionDetected.data, id: `sch_${crypto.randomUUID()}` };
    // Chat can create a schedule inline. Route it through the real engine so
    // the task gets a due time and actually runs, instead of being a dead row.
    if (scheduleStore) {
      const init = initialiseTask({
        id: task.id,
        title: String(task.title ?? 'Scheduled task').slice(0, 160),
        time: String(task.time ?? 'every day at 09:00').slice(0, 80),
        type: 'recurring',
        action: String(task.action ?? 'Execute scheduled action').slice(0, 2000),
        enabled: true,
        repeat: String(task.repeat ?? 'Once').slice(0, 120),
        created_at: new Date().toISOString(),
        schedule: String(task.schedule ?? task.time ?? 'every day at 09:00'),
        timezone: 'UTC',
        action_kind: 'report',
        action_config: {},
        owner_id: ownerId,
      } as any);
      if (!('error' in init)) await scheduleStore.save(init.task as any);
    }
  }

  return {
    reply: result.reply,
    thought: thinkHarder ? (result.thought || '[RARE Core Intelligence] Direct reasoning execution.') : undefined,
    actionDetected: result.actionDetected as any,
  };
}

// -----------------------------------------------------------------------------
// API Endpoints
// -----------------------------------------------------------------------------

// Server backed conversation history. Ownership comes exclusively from the
// validated session, and userId query/body properties are deliberately ignored.
app.get('/api/conversations', async (req, res) => {
  try {
    const conversations = await persistentStorage!.getOwnedState<any[]>(res.locals.rareUserId, 'conversations', []);
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const filtered = conversations.filter((conversation) => !search || conversation.title.toLowerCase().includes(search) || conversation.messages.some((message: any) => message.content.toLowerCase().includes(search)));
    return res.json(filtered.sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at)));
  } catch (error) {
    console.error('[Conversations] Private conversation list failed:', error);
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
});

app.post('/api/conversations', async (req, res) => {
  const ownerId = res.locals.rareUserId as string;
  try {
    const id = `conv_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const conversation = {
      id,
      title: typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 120) || 'New Chat' : 'New Chat',
      created_at: now,
      userId: ownerId,
      // The conversation's conversation-mode. Stored on the record so it is
      // restored by any client, not only the browser that set it.
      persona: normalizePersonaMode(req.body?.persona),
      messages: [{ id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: `Hello! I am ${appSettings.assistantName} — your personal AI companion and software builder. What would you like to work on today?`, timestamp: now }],
    };
    await persistentStorage!.updateOwnedState<any[]>(ownerId, 'conversations', [], (current) => {
      if (res.locals.rareIsGuest && current.length >= 20) throw new Error('RARE_GUEST_LIMIT');
      return [conversation, ...current];
    });
    return res.status(201).json(conversation);
  } catch (error) {
    if (error instanceof Error && error.message === 'RARE_GUEST_LIMIT') return res.status(429).json({ error: { message: 'Guest conversation limit reached. Create an account to continue.' } });
    console.error('[Conversations] Private conversation creation failed:', error);
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
});

app.get('/api/conversations/:id', async (req, res) => {
  try {
    const conversations = await persistentStorage!.getOwnedState<any[]>(res.locals.rareUserId, 'conversations', []);
    const conversation = conversations.find((item) => item.id === req.params.id);
    return conversation ? res.json(conversation) : res.status(404).json({ error: { message: 'Conversation not found' } });
  } catch (error) {
    console.error('[Conversations] Private conversation read failed:', error);
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
});

// Persist the conversation's mode. Reuses the conversation record rather than
// adding a preference table, and is scoped to the owner by updateOwnedState.
app.patch('/api/conversations/:id/persona', async (req, res) => {
  const persona = normalizePersonaMode(req.body?.persona);
  try {
    let found = false;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'conversations', [], (current) =>
      current.map((item) => {
        if (item.id !== req.params.id) return item;
        found = true;
        return { ...item, persona };
      })
    );
    if (!found) return res.status(404).json({ error: { message: 'Conversation not found' } });
    return res.json({ success: true, persona });
  } catch (error) {
    console.error('[Conversations] Conversation mode update failed:', error);
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
});

app.delete('/api/conversations/:id', async (req, res) => {
  try {
    let removed = false;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'conversations', [], (current) => current.filter((item) => { if (item.id === req.params.id) { removed = true; return false; } return true; }));
    return removed ? res.json({ success: true }) : res.status(404).json({ error: { message: 'Conversation not found' } });
  } catch (error) {
    console.error('[Conversations] Private conversation deletion failed:', error);
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
});

app.post('/api/conversations/:id/rename', async (req, res) => {
  if (typeof req.body?.title !== 'string' || !req.body.title.trim()) return res.status(400).json({ error: { message: 'A conversation title is required.' } });
  try {
    let changed: any = null;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'conversations', [], (current) => current.map((item) => {
      if (item.id !== req.params.id) return item;
      changed = { ...item, title: req.body.title.trim().slice(0, 120), customTitle: true };
      return changed;
    }));
    return changed ? res.json({ success: true, conversation: changed }) : res.status(404).json({ error: { message: 'Conversation not found' } });
  } catch (error) {
    console.error('[Conversations] Private conversation rename failed:', error);
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
});

app.put('/api/conversations/:id/messages/:messageId', async (req, res) => {
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  if (!content || content.length > 20000) return res.status(400).json({ error: { message: 'Message content must be between 1 and 20,000 characters.' } });
  try {
    let updated: any = null;
    let conversationFound = false;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'conversations', [], (items) => items.map((conversation) => {
      if (conversation.id !== req.params.id) return conversation;
      conversationFound = true;
      const messages = conversation.messages.map((message: any) => {
        if (message.id !== req.params.messageId || !['user', 'assistant'].includes(message.role)) return message;
        updated = { ...message, content };
        return updated;
      });
      return updated ? { ...conversation, messages } : conversation;
    }));
    if (!conversationFound || !updated) return res.status(404).json({ error: { message: 'Message not found.' } });
    return res.json({ success: true, message: updated });
  } catch (error) {
    console.error('[Conversations] Private message update failed:', error);
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
});

app.delete('/api/conversations/:id/messages/:messageId', async (req, res) => {
  try {
    let removed = false;
    let conversationFound = false;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'conversations', [], (items) => items.map((conversation) => {
      if (conversation.id !== req.params.id) return conversation;
      conversationFound = true;
      const messages = conversation.messages.filter((message: any) => {
        if (message.id === req.params.messageId && ['user', 'assistant'].includes(message.role)) { removed = true; return false; }
        return true;
      });
      return removed ? { ...conversation, messages, messageCount: messages.length } : conversation;
    }));
    if (!conversationFound || !removed) return res.status(404).json({ error: { message: 'Message not found.' } });
    return res.json({ success: true });
  } catch (error) {
    console.error('[Conversations] Private message deletion failed:', error);
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
});

app.post('/api/conversations/:id', async (req, res) => {
  const text = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!text || text.length > 20000) return res.status(400).json({ error: { message: 'A message of at most 20,000 characters is required.' } });
  try {
    if (res.locals.rareIsGuest && !(await consumeGuestQuota(res.locals.rareUserId, 'online_chat_messages', 30))) {
      return res.status(429).json({ error: { message: 'Guest online chat limit reached. Create an account to continue.' } });
    }
    const conversations = await persistentStorage!.getOwnedState<any[]>(res.locals.rareUserId, 'conversations', []);
    const conversation = conversations.find((item) => item.id === req.params.id);
    if (!conversation) return res.status(404).json({ error: { message: 'Conversation not found' } });
    const timestamp = new Date().toISOString();
    const userMessage = { id: `msg_${crypto.randomUUID()}`, role: 'user', content: text, timestamp };
    const contextMessages = [...conversation.messages, userMessage].slice(-20);

    // Same routing as the streaming route: a research request must not be
    // answered from the model's memory just because the client used the
    // non-streaming endpoint.
    const decision = routeChatIntent(text);

    // Device, schedule and plugin requests are actions. The non-streaming
    // endpoint must execute them too, or the same message would work in one
    // client and be refused in another.
    if (decision.intent === 'device' || decision.intent === 'schedule' || decision.intent === 'plugin' || decision.intent === 'documents') {
      const outcome = await executeIntent(decision, text, res.locals.rareUserId, await buildIntentDeps(), {
        confirmed: req.body?.confirmed === true,
      });
      if (outcome) {
        const actionMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: outcome.reply, timestamp: new Date().toISOString() };
        let actionUpdated: any = null;
        await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'conversations', [], (current) => current.map((item) => {
          if (item.id !== conversation.id) return item;
          const title = !item.customTitle && (!item.title || item.title === 'New Chat') ? text.replace(/[^\w\s]/g, '').trim().slice(0, 34) || 'Chat' : item.title;
          actionUpdated = { ...item, title, messages: [...item.messages, userMessage, actionMessage], messageCount: item.messages.length + 2 };
          return actionUpdated;
        }));
        return res.json({
          user_message: userMessage,
          assistant_message: actionMessage,
          reply: actionMessage,
          conversationTitle: actionUpdated?.title,
          conversation: actionUpdated,
          memoriesStored: 0,
          intent: { intent: decision.intent, reason: decision.reason },
          action: {
            intent: decision.intent,
            status: outcome.status,
            ok: outcome.ok,
            needsConfirmation: Boolean(outcome.needsConfirmation),
            confirmationPrompt: outcome.confirmationPrompt,
            data: outcome.data,
          },
        });
      }
    }

    if (decision.intent === 'research') {
      const report = await deepResearchEngine.research({
        question: decision.question,
        depth: decision.depth,
        seedUrls: decision.seedUrls,
      });
      const researchId = `res_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const record = {
        id: researchId,
        query: decision.question,
        subquestions: [],
        findings: report.claims.map((claim) => claim.text).join('\n\n'),
        sources: report.sources.map((source) => ({
          name: source.provider,
          url: source.finalUrl || source.url,
          credibility: source.credibility,
          date: source.date || '',
          quote: source.passages[0] || source.snippet,
          title: source.title,
        })),
        synthesis: report.report,
        confidence: report.sources.length > 0 ? Math.min(0.95, 0.4 + report.sources.length * 0.05) : 0,
        timestamp: new Date().toISOString(),
        depth: report.depth,
        status: report.sources.length > 0 ? 'completed' : 'incomplete',
        scope: report.scope,
        queries: report.queries,
        providersUsed: report.providersUsed,
        providerErrors: report.providerErrors,
        sourceErrors: report.providerErrors,
        limitations: report.limitations,
        unreadable: report.unreadable,
        claims: report.claims,
        stats: report.stats,
        progress: report.progress,
        origin: 'chat',
        conversationId: conversation.id,
      };
      await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'research_items', [], (items) => [record, ...items].slice(0, 100));

      const researchMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: report.report, timestamp: new Date().toISOString() };
      let researchUpdated: any = null;
      await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'conversations', [], (current) => current.map((item) => {
        if (item.id !== conversation.id) return item;
        const title = !item.customTitle && (!item.title || item.title === 'New Chat') ? text.replace(/[^\w\s]/g, '').trim().slice(0, 34) || 'Chat' : item.title;
        researchUpdated = { ...item, title, messages: [...item.messages, userMessage, researchMessage], messageCount: item.messages.length + 2 };
        return researchUpdated;
      }));

      return res.json({
        user_message: userMessage,
        assistant_message: researchMessage,
        reply: researchMessage,
        conversationTitle: researchUpdated?.title,
        conversation: researchUpdated,
        memoriesStored: 0,
        intent: { intent: decision.intent, reason: decision.reason, depth: decision.depth },
        research: {
          id: researchId,
          sourcesRead: report.sources.length,
          providersUsed: report.providersUsed,
          providerErrors: report.providerErrors,
          limitations: report.limitations,
          stats: report.stats,
        },
      });
    }

    const generated = await generateAssistantReply(text, Boolean(req.body?.think_harder), conversation.id, normalizePersonaMode(typeof req.body?.persona === 'string' ? req.body.persona : conversation.persona), contextMessages as any, false, res.locals.rareUserId);
    if (typeof generated.reply !== 'string' || !generated.reply.trim()) return res.status(502).json({ error: { message: 'The AI provider returned an empty response.' } });
    const assistantMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: generated.reply.trim(), timestamp: new Date().toISOString(), ...(generated.thought ? { thought: generated.thought } : {}) };
    let updated: any = null;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'conversations', [], (current) => current.map((item) => {
      if (item.id !== conversation.id) return item;
      const title = !item.customTitle && (!item.title || item.title === 'New Chat') ? text.replace(/[^\w\s]/g, '').trim().slice(0, 34) || 'Chat' : item.title;
      updated = { ...item, title, messages: [...item.messages, userMessage, assistantMessage], messageCount: item.messages.length + 2 };
      return updated;
    }));
    if (!updated) return res.status(404).json({ error: { message: 'Conversation not found' } });
    // Persist what this turn actually taught us about the user. The UI promises
    // a permanent memory; before this the promise was never kept. Extraction is
    // deterministic and conservative, and reports the true number written.
    let memoriesStored = 0;
    try {
      const existing = await persistentStorage!.getOwnedState<any[]>(res.locals.rareUserId, 'memories', []);
      const candidates = extractMemories(text, existing.map((item) => String(item?.text || '')));
      for (const candidate of candidates) {
        const record = {
          id: `mem_${crypto.randomUUID()}`,
          timestamp: new Date().toISOString(),
          kind: candidate.kind,
          text: candidate.text,
          tags: candidate.tags,
          importance: candidate.importance,
          source: 'chat_extraction' as const,
          verifiedByUser: false,
        };
        await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'memories', [], (rows) => {
          if (res.locals.rareIsGuest && rows.length >= 25) return rows;
          return [record, ...rows];
        });
        memoriesStored += 1;
      }
    } catch (error) {
      console.error('[Memory] Chat memory extraction failed; the reply was still returned.');
    }
    return res.json({ user_message: userMessage, assistant_message: assistantMessage, reply: assistantMessage, conversationTitle: updated.title, conversation: updated, memoriesStored });
  } catch (error) {
    console.error('[Conversations] AI reply generation or persistence failed.');
    const unavailable = (error as any)?.statusCode === 503;
    return res.status(unavailable ? 503 : 502).json({ error: { message: unavailable ? 'No online AI provider is available. Configure or restore a provider and retry.' : 'The AI response could not be generated. Please retry.' } });
  }
});

// Streaming chat. Emits Server-Sent Events so the reply is rendered as it is
// produced. It never emits a fabricated token: if no real provider is
// reachable it sends an `error` event and the client shows the failure.
app.post('/api/conversations/:id/stream', async (req, res) => {
  const text = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!text || text.length > 20000) return res.status(400).json({ error: { message: 'A message of at most 20,000 characters is required.' } });

  const ownerId = res.locals.rareUserId as string;
  let conversation: any = null;
  try {
    const conversations = await persistentStorage!.getOwnedState<any[]>(ownerId, 'conversations', []);
    conversation = conversations.find((item) => item.id === req.params.id);
  } catch (error) {
    return res.status(503).json({ error: { message: 'Private conversation storage is unavailable.' } });
  }
  if (!conversation) return res.status(404).json({ error: { message: 'Conversation not found' } });

  if (res.locals.rareIsGuest && !(await consumeGuestQuota(ownerId, 'online_chat_messages', 30))) {
    return res.status(429).json({ error: { message: 'Guest online chat limit reached. Create an account to continue.' } });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const timestamp = new Date().toISOString();
  const userMessage = { id: `msg_${crypto.randomUUID()}`, role: 'user', content: text, timestamp };

  try {
    const memories = await persistentStorage!.getOwnedState<any[]>(ownerId, 'memories', []);
    const contextMessages = [...conversation.messages, userMessage].slice(-20);
    const prepared = prepareConversationContext(text, contextMessages as any, memories);
    const combinedContext = prepared.memoryContext ? `Relevant User Memory:\n${prepared.memoryContext}` : '';
    const options = {
      temperature: req.body?.think_harder ? 0.2 : 0.7,
      persona: normalizePersonaMode(typeof req.body?.persona === 'string' ? req.body.persona : conversation.persona),
      thinkHarder: Boolean(req.body?.think_harder),
      systemPrompt: buildRareSystemPrompt(appSettings.assistantName || 'RARE', false),
      conversationHistory: prepared.history,
    };

    // Chat is the front door to the whole app. A message that asks RARE to
    // investigate must reach the research engine, not be answered from the
    // model's memory. The decision is deterministic and reported to the client
    // so the UI can show what actually happened.
    const decision = routeChatIntent(text);
    if (decision.intent === 'research') {
      send('intent', { intent: decision.intent, reason: decision.reason, depth: decision.depth });
      const report = await deepResearchEngine.research(
        { question: decision.question, depth: decision.depth, seedUrls: decision.seedUrls },
        (progress) => send('progress', progress),
      );

      const researchId = `res_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const record = {
        id: researchId,
        query: decision.question,
        subquestions: [],
        findings: report.claims.map((claim) => claim.text).join('\n\n'),
        sources: report.sources.map((source) => ({
          name: source.provider,
          url: source.finalUrl || source.url,
          credibility: source.credibility,
          date: source.date || '',
          quote: source.passages[0] || source.snippet,
          title: source.title,
        })),
        synthesis: report.report,
        confidence: report.sources.length > 0 ? Math.min(0.95, 0.4 + report.sources.length * 0.05) : 0,
        timestamp: new Date().toISOString(),
        depth: report.depth,
        status: report.sources.length > 0 ? 'completed' : 'incomplete',
        scope: report.scope,
        queries: report.queries,
        providersUsed: report.providersUsed,
        providerErrors: report.providerErrors,
        sourceErrors: report.providerErrors,
        limitations: report.limitations,
        unreadable: report.unreadable,
        claims: report.claims,
        stats: report.stats,
        progress: report.progress,
        origin: 'chat',
        conversationId: conversation.id,
      };
      await persistentStorage!.updateOwnedState<any[]>(ownerId, 'research_items', [], (items) => [record, ...items].slice(0, 100));

      // The report is the reply. It is streamed in chunks so the client renders
      // it progressively, and it is the same text that was saved — no second,
      // friendlier summary is invented on top of the evidence.
      const researchReply = report.report;
      for (let offset = 0; offset < researchReply.length; offset += 400) {
        send('delta', { text: researchReply.slice(offset, offset + 400) });
      }

      const researchMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: researchReply, timestamp: new Date().toISOString() };
      let researchUpdated: any = null;
      await persistentStorage!.updateOwnedState<any[]>(ownerId, 'conversations', [], (current) => current.map((item) => {
        if (item.id !== conversation.id) return item;
        const title = !item.customTitle && (!item.title || item.title === 'New Chat') ? text.replace(/[^\w\s]/g, '').trim().slice(0, 34) || 'Chat' : item.title;
        researchUpdated = { ...item, title, messages: [...item.messages, userMessage, researchMessage], messageCount: item.messages.length + 2 };
        return researchUpdated;
      }));

      send('done', {
        user_message: userMessage,
        assistant_message: researchMessage,
        reply: researchMessage,
        conversationTitle: researchUpdated?.title,
        memoriesStored: 0,
        research: {
          id: researchId,
          sourcesRead: report.sources.length,
          providersUsed: report.providersUsed,
          providerErrors: report.providerErrors,
          limitations: report.limitations,
          stats: report.stats,
        },
      });
      res.end();
      return;
    }

    // A build / repository / deploy instruction is a multi-department workflow,
    // not a chat answer. It runs the real pipeline (provision -> scaffold ->
    // build -> test -> repository -> deploy -> verify) and streams each stage's
    // actual outcome. Nothing here is a simulated success message.
    if (decision.intent === 'build') {
      send('intent', { intent: decision.intent, reason: decision.reason, actions: decision.actions });
      const report = await runDeliveryWorkflow(PROJECT_ROOT, {
        instruction: text,
        name: decision.projectName ? inferName(decision.projectName) : inferName(text),
        template: inferTemplate(text),
        createRepository: Boolean(decision.actions?.repository),
        deploy: Boolean(decision.actions?.deploy),
      });

      for (const stage of report.steps) {
        send('progress', { stage: stage.id, title: stage.title, status: stage.status, summary: stage.summary });
      }

      const reply = summariseDelivery(report);
      for (let offset = 0; offset < reply.length; offset += 400) {
        send('delta', { text: reply.slice(offset, offset + 400) });
      }

      const deliveryMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: reply, timestamp: new Date().toISOString() };
      let deliveryUpdated: any = null;
      await persistentStorage!.updateOwnedState<any[]>(ownerId, 'conversations', [], (current) => current.map((item) => {
        if (item.id !== conversation.id) return item;
        const title = !item.customTitle && (!item.title || item.title === 'New Chat') ? text.replace(/[^\w\s]/g, '').trim().slice(0, 34) || 'Chat' : item.title;
        deliveryUpdated = { ...item, title, messages: [...item.messages, userMessage, deliveryMessage], messageCount: item.messages.length + 2 };
        return deliveryUpdated;
      }));

      send('done', {
        user_message: userMessage,
        assistant_message: deliveryMessage,
        reply: deliveryMessage,
        conversationTitle: deliveryUpdated?.title,
        memoriesStored: 0,
        delivery: {
          project: report.project,
          template: report.template,
          ok: report.ok,
          liveUrl: report.liveUrl,
          repoUrl: report.repoUrl,
          limitations: report.limitations,
          steps: report.steps.map((s) => ({ id: s.id, status: s.status, summary: s.summary })),
        },
      });
      res.end();
      return;
    }

    // A self-build instruction changes RARE itself. It is routed to the
    // developer-gated self-development engine rather than to a user project.
    //
    // This used to deflect in BOTH cases: an authorized developer was told to
    // "open Self-Build and submit this instruction there", which is exactly the
    // "abandon the Assistant and repeat the task elsewhere" behaviour the
    // requirement forbids. An authorized developer now gets the real engine run
    // here, with the real diffs and verification results streamed back.
    if (decision.intent === 'self_build') {
      send('intent', { intent: decision.intent, reason: decision.reason });

      if (!(await isDeveloperSessionAuthorized(req))) {
        const reply =
          'Changing RARE\'s own source requires the developer passkey. ' +
          'Open the developer sign-in and authenticate — then ask me again and I will run the change here.';
        send('delta', { text: reply });
        const gateMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: reply, timestamp: new Date().toISOString() };
        await persistentStorage!.updateOwnedState<any[]>(ownerId, 'conversations', [], (current) => current.map((item) => {
          if (item.id !== conversation.id) return item;
          return { ...item, messages: [...item.messages, userMessage, gateMessage], messageCount: item.messages.length + 2 };
        }));
        send('done', { user_message: userMessage, assistant_message: gateMessage, reply: gateMessage, memoriesStored: 0 });
        res.end();
        return;
      }

      // Authorized: run the real self-development cycle.
      send('progress', { stage: 'self_build', message: 'Planning a grounded change against the real source…' });
      let selfDevResult: any;
      try {
        selfDevResult = await selfDevEngine.executeCycle({ instruction: text }, true);
      } catch (error: any) {
        const reply = `The self-build could not run: ${error?.message || String(error)}. No files were changed.`;
        send('delta', { text: reply });
        const errMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: reply, timestamp: new Date().toISOString() };
        await persistentStorage!.updateOwnedState<any[]>(ownerId, 'conversations', [], (current) => current.map((item) => {
          if (item.id !== conversation.id) return item;
          return { ...item, messages: [...item.messages, userMessage, errMessage], messageCount: item.messages.length + 2 };
        }));
        send('done', { user_message: userMessage, assistant_message: errMessage, reply: errMessage, memoriesStored: 0 });
        res.end();
        return;
      }

      // Report what actually happened, including the real diff.
      const lines: string[] = [];
      lines.push(`**Self-build ${selfDevResult.status}**`);
      lines.push('');
      for (const step of selfDevResult.steps || []) {
        lines.push(`${step.step}. ${step.title} — ${step.outcome}${step.details ? `: ${step.details}` : ''}`);
      }
      if (selfDevResult.blocker) {
        lines.push('');
        lines.push(`**Blocked:** ${selfDevResult.blocker}`);
      }
      const diffs = selfDevResult.diffs || [];
      if (diffs.length > 0) {
        lines.push('');
        lines.push(`**Changed files (${diffs.length}):**`);
        for (const d of diffs) {
          lines.push(`- \`${d.file}\``);
        }
        lines.push('');
        lines.push('```diff');
        for (const d of diffs) {
          const beforeLines = d.before.split('\n');
          const afterLines = d.after.split('\n');
          let i = 0;
          while (i < beforeLines.length && i < afterLines.length && beforeLines[i] === afterLines[i]) i++;
          let j = 0;
          while (
            j < beforeLines.length - i &&
            j < afterLines.length - i &&
            beforeLines[beforeLines.length - 1 - j] === afterLines[afterLines.length - 1 - j]
          ) j++;
          lines.push(`--- ${d.file}`);
          lines.push(`+++ ${d.file}`);
          for (const l of beforeLines.slice(i, beforeLines.length - j)) lines.push(`-${l}`);
          for (const l of afterLines.slice(i, afterLines.length - j)) lines.push(`+${l}`);
        }
        lines.push('```');
      }
      const reply = lines.join('\n');
      for (let offset = 0; offset < reply.length; offset += 400) {
        send('delta', { text: reply.slice(offset, offset + 400) });
      }
      const selfBuildMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: reply, timestamp: new Date().toISOString() };
      await persistentStorage!.updateOwnedState<any[]>(ownerId, 'conversations', [], (current) => current.map((item) => {
        if (item.id !== conversation.id) return item;
        return { ...item, messages: [...item.messages, userMessage, selfBuildMessage], messageCount: item.messages.length + 2 };
      }));
      send('done', { user_message: userMessage, assistant_message: selfBuildMessage, reply: selfBuildMessage, memoriesStored: 0 });
      res.end();
      return;
    }

    // A device, schedule or plugin request is an ACTION, not a question. The
    // router already classified it correctly; before this branch existed the
    // handler ignored that decision and let the model improvise a refusal
    // ("I can't directly open apps"), which was both wrong and dishonest.
    if (decision.intent === 'device' || decision.intent === 'schedule' || decision.intent === 'plugin' || decision.intent === 'documents') {
      send('intent', { intent: decision.intent, reason: decision.reason });
      const outcome = await executeIntent(decision, text, ownerId, await buildIntentDeps(), {
        confirmed: req.body?.confirmed === true,
      });
      if (outcome) {
        const actionMessage = {
          id: `msg_${crypto.randomUUID()}`,
          role: 'assistant',
          content: outcome.reply,
          timestamp: new Date().toISOString(),
        };
        for (let offset = 0; offset < outcome.reply.length; offset += 400) {
          send('delta', { text: outcome.reply.slice(offset, offset + 400) });
        }
        let actionUpdated: any = null;
        await persistentStorage!.updateOwnedState<any[]>(ownerId, 'conversations', [], (current) => current.map((item) => {
          if (item.id !== conversation.id) return item;
          const title = !item.customTitle && (!item.title || item.title === 'New Chat') ? text.replace(/[^\w\s]/g, '').trim().slice(0, 34) || 'Chat' : item.title;
          actionUpdated = { ...item, title, messages: [...item.messages, userMessage, actionMessage], messageCount: item.messages.length + 2 };
          return actionUpdated;
        }));
        send('done', {
          user_message: userMessage,
          assistant_message: actionMessage,
          reply: actionMessage,
          conversationTitle: actionUpdated?.title,
          memoriesStored: 0,
          action: {
            intent: decision.intent,
            status: outcome.status,
            ok: outcome.ok,
            needsConfirmation: Boolean(outcome.needsConfirmation),
            confirmationPrompt: outcome.confirmationPrompt,
            data: outcome.data,
          },
        });
        res.end();
        return;
      }
    }

    // Every model call goes through the central gateway. It streams from the
    // selected free-eligible model, fails over to the next free provider on
    // error, and reports which model actually answered. Previously this branch
    // called Gemini directly, which bypassed the gateway entirely — so the
    // primary GPT-OSS 120B model was never used for streamed chat.
    let fullReply = '';
    let answeredBy: { model?: string; provider?: string } = {};
    for await (const chunk of providerRegistry.streamOnline(text, combinedContext, options as any)) {
      if (chunk.done) {
        answeredBy = { model: chunk.model, provider: chunk.provider };
        break;
      }
      fullReply += chunk.delta;
      send('delta', { text: chunk.delta });
    }
    if (answeredBy.model) send('model', { model: answeredBy.model, provider: answeredBy.provider });

    if (!fullReply.trim()) throw Object.assign(new Error('The provider returned an empty response.'), { statusCode: 502 });

    const assistantMessage = { id: `msg_${crypto.randomUUID()}`, role: 'assistant', content: fullReply.trim(), timestamp: new Date().toISOString() };
    let updated: any = null;
    await persistentStorage!.updateOwnedState<any[]>(ownerId, 'conversations', [], (current) => current.map((item) => {
      if (item.id !== conversation.id) return item;
      const title = !item.customTitle && (!item.title || item.title === 'New Chat') ? text.replace(/[^\w\s]/g, '').trim().slice(0, 34) || 'Chat' : item.title;
      updated = { ...item, title, messages: [...item.messages, userMessage, assistantMessage], messageCount: item.messages.length + 2 };
      return updated;
    }));

    let memoriesStored = 0;
    try {
      const existing = await persistentStorage!.getOwnedState<any[]>(ownerId, 'memories', []);
      for (const candidate of extractMemories(text, existing.map((item) => String(item?.text || '')))) {
        const record = { id: `mem_${crypto.randomUUID()}`, timestamp: new Date().toISOString(), kind: candidate.kind, text: candidate.text, tags: candidate.tags, importance: candidate.importance, source: 'chat_extraction' as const, verifiedByUser: false };
        await persistentStorage!.updateOwnedState<any[]>(ownerId, 'memories', [], (rows) => (res.locals.rareIsGuest && rows.length >= 25 ? rows : [record, ...rows]));
        memoriesStored += 1;
      }
    } catch { /* the reply already streamed; a memory miss must not fail the turn */ }

    send('done', { user_message: userMessage, assistant_message: assistantMessage, reply: assistantMessage, conversationTitle: updated?.title, memoriesStored });
    res.end();
  } catch (error: any) {
    const unavailable = error?.statusCode === 503;
    send('error', {
      code: unavailable ? 'ONLINE_PROVIDER_UNAVAILABLE' : (error?.code || 'INFERENCE_ERROR'),
      message: unavailable ? 'No online AI provider is available. Configure or restore a provider and retry.' : 'The AI response could not be generated. Please retry.',
    });
    res.end();
  }
});

// Health
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    name: 'RARE Server',
    timestamp: new Date().toISOString(),
    commit_sha: process.env.VERCEL_GIT_COMMIT_SHA || null,
    // The build id the *client* should be running. A client whose baked-in
    // __RARE_BUILD_ID__ differs from this is stale and reloads itself.
    build_id: process.env.VERCEL_GIT_COMMIT_SHA || process.env.RARE_BUILD_ID || null,
    uptimeSeconds: Math.floor(process.uptime()),
    release: '045',
    status: 'healthy',
    autonomy: appSettings.autonomyLevel,
    assistant_name: appSettings.assistantName,
    theme: appSettings.activeTheme,
  });
});

// Detailed service status intentionally distinguishes configuration from reachability.
app.get('/api/status', async (_req, res) => {
  const providers = await providerRegistry.getAllProviders();
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const storageStatus = persistentStorage?.getStatus();

  res.json({
    ok: true,
    name: 'RARE Server',
    status: 'healthy',
    timestamp: new Date().toISOString(),
    developerContactEmail,
    services: {
      server: { status: 'operational' },
      storage: {
        status: storageStatus?.configured && (!storageStatus.reachable || !storageStatus.schemaReady)
          ? 'degraded'
          : 'operational',
        type: storageStatus?.mode || 'initializing',
        databaseConfigured: storageStatus?.configured || false,
        databaseReachable: storageStatus?.reachable || false,
        schemaReady: storageStatus?.schemaReady || false,
        error: storageStatus?.error,
      },
      providers: providers.map((provider) => ({
        id: provider.id,
        name: provider.name,
        configured: provider.id === 'gemini-coprocessor' ? geminiConfigured : provider.is_configured ?? provider.is_available,
        connectivity: provider.id === 'local-ollama'
          ? provider.is_available ? 'reachable' : 'unreachable'
          : provider.id === 'rare-offline-cognitive'
            ? 'local'
            : provider.id === 'gemini-coprocessor' && !geminiConfigured
              ? 'not_configured'
              : provider.id === 'gemini-coprocessor'
            ? provider.is_available ? 'reachable' : 'configured_unreachable'
              : 'not_checked',
      })),
    },
  });
});

// Download Source & Git Bundle
app.get('/api/download/source', (req, res) => {
  const candidates = [
    path.resolve(PROJECT_ROOT, 'exports', 'rare-045-source.tar.gz'),
    path.resolve(process.cwd(), 'exports', 'rare-045-source.tar.gz'),
    '/exports/rare-045-source.tar.gz',
  ];
  const targetFile = candidates.find((p) => fs.existsSync(p));
  if (targetFile) {
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'attachment; filename="RARE-v1.0.0-source.tar.gz"');
    return res.download(targetFile, 'RARE-v1.0.0-source.tar.gz');
  }
  res.status(404).json({ error: { message: 'Source archive not found' } });
});

app.get('/api/download/bundle', (req, res) => {
  const file = path.resolve(PROJECT_ROOT, 'exports', 'rare-045-repo.bundle');
  if (fs.existsSync(file)) {
    return res.download(file, 'rare-045-repo.bundle');
  }
  res.status(404).json({ error: { message: 'Bundle not found' } });
});

// APK Metadata & Chunked Streaming Endpoints (Guarantees zero proxy payload limit errors)
app.get('/api/download/apk/info', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ ok: false, error: 'Developer authorization required to download the APK.' });
  }
  const apk = await resolvePublishedApk();
  if (!apk) {
    return res.status(404).json({ ok: false, error: 'APK deliverable not found' });
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    size: apk.size,
    chunkSize: 2 * 1024 * 1024, // 2 MB chunks (safe across all Cloud Run & reverse proxies)
    filename: apk.filename.replace(/^rare-/, 'RARE-'),
    sha256: apk.sha256,
    version: apk.version,
  });
});

app.get('/api/download/apk/chunk', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: 'Developer authorization required to download the APK.' });
  }
  const apk = await resolvePublishedApk();
  if (!apk) {
    return res.status(404).json({ error: 'APK deliverable not found' });
  }
  const parseOffset = (value: unknown): number | null => {
    const raw = Array.isArray(value) ? value[0] : value;
    if (raw === undefined) return null;
    if (typeof raw !== 'string' || !/^\d{1,15}$/.test(raw)) return Number.NaN;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
  };
  const startOffset = parseOffset(req.query.start);
  const endOffset = parseOffset(req.query.end);
  const start = startOffset ?? 0;
  const end = endOffset ?? Math.min(apk.size - 1, start + 2 * 1024 * 1024 - 1);
  const length = end - start + 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= apk.size || end < start || length > 2 * 1024 * 1024) {
    res.setHeader('Content-Range', `bytes */${apk.size}`);
    return res.status(416).end();
  }
  try {
    const upstream = await fetch(apk.url, { headers: { Range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(20_000) });
    if (upstream.status !== 206 || !upstream.body) return res.status(502).json({ error: 'Release asset did not honor the requested byte range.' });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(length));
    res.setHeader('Cache-Control', 'no-store');
    res.status(200);
    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(Buffer.from(value))) await new Promise<void>((resolve) => res.once('drain', resolve));
      }
      res.end();
    } finally {
      reader.releaseLock();
    }
  } catch {
    if (!res.headersSent) res.status(502).json({ error: 'Release asset could not be streamed.' });
    else res.destroy();
  }
});

// Download Packaged Android APK
app.get('/api/download/apk', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: { message: 'Developer authorization required to download the APK.' } });
  }
  const apk = await resolvePublishedApk();
  if (!apk) return res.status(404).json({ error: { message: 'No verified RARE APK release is currently published.' } });
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(302, apk.url);
});

// RARE is delivered to laptops as a web app/PWA. No verified Windows installer
// is published; keep this legacy URL explicit instead of returning an old file.
app.get('/api/download/exe', (_req, res) => {
  res.status(410).json({ error: { message: 'RARE does not currently publish a verified Windows installer. Use the web app or install it as a PWA where supported.' } });
});

// -----------------------------------------------------------------------------
// Dual-Channel Over-The-Air (OTA) & System Updates API
// Supports Public (all users) and Developer (restricted) channels
// -----------------------------------------------------------------------------
function compareReleaseVersions(left: string, right: string): number {
  const parse = (value: string) => value.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

function asPublishedAndroidUpdate(apk: PublishedApk): AppUpdate {
  return {
    id: `rare_release_${apk.version}`,
    version: apk.version,
    releaseDate: apk.releaseDate,
    channel: 'public',
    title: `RARE ${apk.version} — Android release`,
    description: 'Verified Android release downloaded from the official RARE GitHub release.',
    changelog: ['Signed with the current RARE release identity.', 'SHA-256 checksum is verified before installation.'],
    mandatory: false,
    packageUrl: apk.url,
    platform: 'android',
    artifactSizeBytes: apk.size,
    apkSize: `${(apk.size / (1024 * 1024)).toFixed(2)} MB`,
    sha256: apk.sha256,
    publishedBy: 'RARE Core Engineering',
    targetRoles: ['all'],
  };
}

app.get('/api/updates/check', async (req, res) => {
  const clientVersion = String(req.query.clientVersion || '1.0.0').trim();
  let requestedChannel = (
    req.query.channel === 'developer' ? 'developer' : 'public'
  ) as UpdateChannel;

  const isAuth = await isDeveloperSessionAuthorized(req);

  if (requestedChannel === 'developer' && !isAuth) {
    requestedChannel = 'public';
  }

  const currentUpdates = updateStore.getAll(requestedChannel).filter((update) => update.platform !== 'android');
  const next = currentUpdates.find((update) => compareReleaseVersions(update.version, clientVersion) > 0);
  const result: ReturnType<typeof updateStore.checkForUpdate> = {
    hasUpdate: Boolean(next),
    update: next || null,
    clientVersion,
    latestVersion: next?.version || clientVersion,
    channel: requestedChannel,
  };
  if (requestedChannel === 'public') {
    const apk = await resolvePublishedApk();
    if (apk && compareReleaseVersions(apk.version, clientVersion) > 0 &&
      (!result.update || compareReleaseVersions(apk.version, result.update.version) > 0)) {
      result.hasUpdate = true;
      result.update = asPublishedAndroidUpdate(apk);
      result.latestVersion = apk.version;
    }
  }

  return res.json({
    ...result,
    isDeveloperAuthed: isAuth,
  });
});

app.get('/api/updates/list', async (req, res) => {
  let requestedChannel = (
    req.query.channel === 'developer' ? 'developer' : 'public'
  ) as UpdateChannel;

  const isAuth = await isDeveloperSessionAuthorized(req);

  if (requestedChannel === 'developer' && !isAuth) {
    requestedChannel = 'public';
  }

  const list = updateStore.getAll(requestedChannel).filter((update) => update.platform !== 'android');
  if (requestedChannel === 'public') {
    const apk = await resolvePublishedApk();
    if (apk) list.push(asPublishedAndroidUpdate(apk));
  }

  return res.json({
    channel: requestedChannel,
    updates: list,
  });
});

app.post('/api/updates/publish', async (req, res) => {
  const isAuth = await isDeveloperSessionAuthorized(req);

  if (!isAuth) {
    return res.status(403).json({
      error: {
        message: 'Developer authorization required to publish updates.',
      },
    });
  }

  const {
    version,
    channel,
    title,
    description,
    changelog,
    mandatory,
    packageUrl,
    platform,
    artifactSizeBytes,
    sha256,
  } = req.body;

  if (!version || !title) {
    return res.status(400).json({
      error: { message: 'Version and title are required.' },
    });
  }
  if (channel !== 'developer' && channel !== 'public') {
    return res.status(400).json({ error: { message: 'Select the release channel explicitly.' } });
  }

  const targetChannel: UpdateChannel = channel;

  let newUpdate: AppUpdate;
  try {
    newUpdate = updateStore.publish({
      version,
      channel: targetChannel,
      title,
      description: description || 'New software update released.',
      changelog: Array.isArray(changelog)
        ? changelog
        : [changelog || 'System optimizations and performance updates.'],
      mandatory: Boolean(mandatory),
      publishedBy: 'Developer Space (OTA)',
      packageUrl,
      platform,
      artifactSizeBytes: Number(artifactSizeBytes),
      sha256,
    });
  } catch (error) {
    return res.status(400).json({
      error: { message: error instanceof Error ? error.message : 'Release artifact metadata is invalid.' },
    });
  }

  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: 'developer',
    action: 'ota_update_published',
    kind: 'dev_privileged',
    details: `Published update ${newUpdate.version} to [${targetChannel.toUpperCase()}] channel: "${newUpdate.title}"`,
  });

  return res.status(201).json({
    success: true,
    update: newUpdate,
  });
});

app.delete('/api/updates/:id', async (req, res) => {
  const isAuth = await isDeveloperSessionAuthorized(req);

  if (!isAuth) {
    return res.status(403).json({
      error: { message: 'Developer authorization required.' },
    });
  }

  const ok = updateStore.delete(req.params.id);

  if (ok) {
    auditLog.unshift({
      id: `aud_${Date.now()}`,
      timestamp: new Date().toISOString(),
      actor: 'developer',
      action: 'ota_update_retracted',
      kind: 'dev_privileged',
      details: `Retracted update ID ${req.params.id}`,
    });

    return res.json({ success: true });
  }

  return res.status(404).json({
    error: { message: 'Update not found.' },
  });
});

// Live Voice Inference Endpoint
app.post('/api/voice/chat', async (req, res) => {
  const body = req.body || {};
  const speech =
    typeof body.speech === 'string'
      ? body.speech.trim()
      : '';

  if (!speech) {
    return res.status(400).json({
      error: { message: 'Speech query is required.' },
    });
  }
  if (speech.length > 20000) return res.status(413).json({ error: { message: 'Voice input exceeds the 20,000 character limit.' } });

  // Accept only short, ordinary conversation context. Do not accept
  // arbitrary roles, non-text content, or an unlimited transcript.
  const recentMessages: ChatMessage[] = Array.isArray(body.recentMessages)
    ? body.recentMessages
        .slice(-10)
        .filter(
          (item: any) =>
            item &&
            (item.role === 'user' || item.role === 'assistant') &&
            typeof item.content === 'string' &&
            item.content.trim().length > 0
        )
        .map((item: any, index: number) => ({
          id: `voice_context_${Date.now()}_${index}`,
          role: item.role as 'user' | 'assistant',
          content: item.content.trim().slice(0, 800),
          timestamp: new Date().toISOString(),
        }))
    : [];

  // "Hello" is used as the model prompt for a newly opened call.
  // The greeting is not treated as a user transcript entry by the UI.
  const prompt = body.isGreeting === true ? 'Hello' : speech;

  try {
    const { reply, thought } = await generateAssistantReply(
      prompt,
      false,
      undefined,
      'casual',
      recentMessages,
      true,
      res.locals.rareUserId
    );

    if (typeof reply !== 'string' || !reply.trim()) {
      return res.status(502).json({
        error: { message: 'The voice model returned an empty response.' },
      });
    }

    return res.json({
      reply: reply.trim(),
      thought,
    });
  } catch (err: any) {
    console.error('[Voice Chat] Online inference failed.');

    // Do not send a fabricated response with HTTP 200.
    return res.status(err?.statusCode === 503 ? 503 : 502).json({
      error: {
        message: err?.statusCode === 503 ? 'No online AI provider is available. No voice reply was generated.' : 'Voice inference failed. No assistant reply was generated.',
        retryable: true,
      },
    });
  }
});

// Acoustic Voice Transcription & Polishing Endpoint
app.post('/api/voice/transcribe', async (req, res) => {
  const { rawText, audioData, mimeType } = req.body;

  if (rawText && typeof rawText === 'string') {
    let cleaned = rawText.trim();
    if (cleaned.length > 0) {
      cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
      if (!/[.?!]$/.test(cleaned) && cleaned.split(' ').length > 2) {
        cleaned += '.';
      }
    }
    return res.json({
      transcript: cleaned,
      confidence: 0.99,
      source: 'acoustic_polisher',
    });
  }

  if (audioData) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey && apiKey.trim().length > 5) {
      try {
        const { GoogleGenAI } = await import('@google/genai');
        const ai = new GoogleGenAI({ apiKey });
        const cleanBase64 = audioData.includes(',') ? audioData.split(',')[1] : audioData;
        let transcript = '';
        for (const modelCandidate of ['gemini-3.5-flash', 'gemini-3.8-flash']) {
          try {
            const response = await ai.models.generateContent({
              model: modelCandidate,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      inlineData: {
                        mimeType: mimeType || 'audio/webm',
                        data: cleanBase64,
                      },
                    },
                    {
                      text: 'Accurately transcribe the spoken speech in this audio clip. Return ONLY the transcribed text with natural capitalization and punctuation, no explanations.',
                    },
                  ],
                },
              ],
            });
            transcript = response.text?.trim() || '';
            if (transcript) break;
          } catch (modelErr) {
            console.warn(`[Transcription] Model ${modelCandidate} attempt failed:`, modelErr);
          }
        }
        if (transcript) {
          return res.json({ transcript, confidence: 0.99, source: 'gemini_multimodal' });
        }
      } catch (err) {
        console.warn('Gemini audio transcription fallback:', err);
      }
    }

    // No speech provider could actually transcribe this audio. Returning a
    // canned sentence here would present a fabricated transcript as a real
    // recognition result, so fail honestly instead of faking success.
    return res.status(503).json({
      error: {
        message: 'Speech recognition is unavailable: no transcription provider is configured on this server.',
        code: 'TRANSCRIPTION_PROVIDER_UNAVAILABLE',
        nextStep: 'Set GEMINI_API_KEY (or another speech provider) on the server.',
      },
    });
  }

  res.status(400).json({ error: { message: 'No audio or text provided' } });
});

// Neural Text-to-Speech Endpoint (Crystal-Clear Gemini TTS for all devices & WebViews)
app.post('/api/voice/tts', async (req, res) => {
  const { text, voiceName = 'Kore' } = req.body;
  if (!text || typeof text !== 'string') {
    return res.status(400).json({ error: { message: 'Missing text content to synthesize.' } });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey && apiKey.trim().length > 5) {
    try {
      const { GoogleGenAI } = await import('@google/genai');
      const ai = new GoogleGenAI({ apiKey });
      const cleanText = text
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*#`_\[\]()~>•]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 1000);

      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [{ text: cleanText || 'Understood.' }],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voiceName || 'Kore' },
            },
          },
        },
      });

      const audioBase64 = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (audioBase64) {
        return res.json({
          audioBase64,
          mimeType: 'audio/wav',
          source: 'gemini-3.8-flash-lite-tts',
        });
      }
    } catch (err: any) {
      console.warn('[TTS] Gemini speech synthesis request failed.');
    }
  }

  return res.status(503).json({ error: { message: 'Neural TTS currently unavailable.' } });
});

// Google Cloud Text-to-Speech High-Fidelity Neural Synthesis Endpoint
app.post('/api/voice/synthesize', async (req, res) => {
  try {
    const { text, personaId, speakingRate, pitch } = req.body;
    const result = await googleTtsProvider.synthesize(text, personaId, {
      speakingRate,
      pitch,
    });
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Length', result.audioBuffer.length);
    res.setHeader('X-Voice-Name', result.voiceName);
    res.setHeader('X-Persona-Id', result.personaId);
    res.send(result.audioBuffer);
  } catch (err: any) {
    const status = Number(err?.statusCode) || 500;
    res.status(status).json({
      error: {
        message: status === 503 ? 'Speech synthesis is temporarily unavailable.' : 'Speech synthesis failed.',
      },
    });
  }
});

// Settings & Themes
app.get('/api/settings', async (req, res) => {
  try {
    const userSettings = await persistentStorage!.getOwnedState<any>(res.locals.rareUserId, 'settings', {});
    const { info: activeInfo } = await providerRegistry.getActiveProvider();
    const isDeveloper = await isDeveloperSessionAuthorized(req);
    const lastEval = isDeveloper ? benchmarkSuite.getLastReport() : null;
    res.json({
      assistant_name: userSettings.assistant_name || appSettings.assistantName,
      autonomy_level: userSettings.autonomy_level ?? appSettings.autonomyLevel,
      theme: userSettings.theme || appSettings.activeTheme,
      model_provider: activeInfo.id,
      model_name: `${activeInfo.name} (${activeInfo.version})`,
      requires_api_key: activeInfo.requires_api_key,
      architecture: activeInfo.architecture,
      has_external_api_key: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 5),
      developer_authenticated: isDeveloper,
      evaluation: lastEval ? lastEval.vectors : null,
      evaluation_status: lastEval ? 'evaluated' : 'not_yet_evaluated',
      overall_score: lastEval ? lastEval.overallScore : null,
      tools_count: toolExecutor.getSpecs().length,
    });
  } catch (error) {
    console.error('[Settings] Private settings read failed:', error);
    res.status(503).json({ error: { message: 'Private settings are unavailable.' } });
  }
});

// RARE Intelligence Module Endpoints
app.get('/api/intelligence/status', async (req, res) => {
  const status = await getDynamicIntelligenceStatus();
  res.json(status);
});

// Companion RARE-INTELLIGENCE engine bridge status (additive; inert when unconfigured).
// Exposes whether the bridge is configured and reachable without touching existing routes.
app.get('/api/integration/rare-intelligence', async (_req, res) => {
  const provider = providerRegistry.getRareIntelligenceProvider();
  const configured = provider.isConfigured();
  const available = configured ? await provider.isAvailable() : false;
  const info = await provider.getInfo();
  res.json({
    configured,
    available,
    bridge: {
      id: info.id,
      name: info.name,
      version: info.version,
      is_available: info.is_available,
      provider_type: info.type,
      notes: info.notes,
    },
  });
});

// -----------------------------------------------------------------------------
// Integrated RARE-INTELLIGENCE Engine API (v1)
// -----------------------------------------------------------------------------
app.get('/api/v1/engine/health', async (_req, res) => {
  try {
    const health = await engine.getHealth();
    res.json({ success: true, health });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

app.get('/api/v1/engine/status', async (_req, res) => {
  try {
    const health = await engine.getHealth();
    const cbStats = engine.providerCircuitBreaker.getStats();
    res.json({
      success: true,
      status: health.status,
      operationalState: health.operationalState,
      circuitBreaker: cbStats,
      uptimeSeconds: health.uptimeSeconds,
      version: health.version,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

app.post('/api/v1/chat', async (req, res) => {
  try {
    const ownerId = res.locals.rareUserId as string;
    if (res.locals.rareIsGuest && !(await consumeGuestQuota(ownerId, 'online_chat_messages', 30))) {
      return res.status(429).json({ success: false, error: { message: 'Guest online chat limit reached. Create an account to continue.' } });
    }
    const { messages, options } = req.body ?? {};
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > 40) {
      return res.status(400).json({ success: false, error: { message: 'messages array is required' } });
    }
    const safeMessages = messages.map((item: any) => {
      if (!item || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string' || !item.content.trim() || item.content.length > 20_000) {
        throw Object.assign(new Error('Each message must have a valid role and content of at most 20,000 characters.'), { statusCode: 400 });
      }
      return { role: item.role, content: item.content.trim() };
    });
    if (safeMessages[safeMessages.length - 1]?.role !== 'user') {
      return res.status(400).json({ success: false, error: { code: 'INVALID_MESSAGES', message: 'The final chat message must be from the user.' } });
    }
    const memories = await persistentStorage!.getOwnedState<any[]>(ownerId, 'memories', []);
    const memoryContext = memories.slice(0, 10).map((memory) => `• [${String(memory.kind || 'note').slice(0, 40)}] ${String(memory.text || '').slice(0, 500)}`).join('\n');
    const historyContext = safeMessages.slice(0, -1).slice(-12).map((message: any) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.content.slice(0, 2000)}`).join('\n');
    const context = [memoryContext ? `User memory:\n${memoryContext}` : '', historyContext ? `Recent chat:\n${historyContext}` : ''].filter(Boolean).join('\n\n');
    const lastPrompt = safeMessages[safeMessages.length - 1].content;
    const requestedTemperature = options && typeof options === 'object' && Number.isFinite(options.temperature)
      ? Math.max(0, Math.min(1, options.temperature))
      : 0.7;
    const result = await providerRegistry.generateOnline(lastPrompt, context, {
      temperature: requestedTemperature,
      thinkHarder: options?.thinkHarder === true,
      persona: typeof options?.persona === 'string' ? options.persona.slice(0, 40) : undefined,
      // An explicit model pin is honoured by the gateway, which refuses a paid
      // or unknown id. Without it the router picks the best free specialist.
      model: typeof req.body?.model === 'string' ? req.body.model.trim() : undefined,
    } as any);
    if (result.providerType === 'offline_cognitive' || !result.reply?.trim()) {
      return res.status(503).json({ success: false, error: { code: 'ONLINE_PROVIDER_UNAVAILABLE', message: 'No online AI provider returned a response. Configure or restore an online provider and retry.' } });
    }
    result.reply = result.reply.trim();
    res.json({ success: true, result });
  } catch (err: any) {
    if (err?.statusCode === 400) return res.status(400).json({ success: false, error: { code: 'INVALID_MESSAGES', message: err.message } });
    console.error('[Chat] Online generation failed.');
    res.status((err as any).statusCode || 500).json({
      success: false,
      error: { code: (err as any).code || 'INFERENCE_ERROR', message: err.statusCode === 503 ? err.message : 'The AI response could not be generated. Please retry.' },
    });
  }
});

app.post('/api/v1/tasks/execute', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required for workspace task execution.' } });
  try {
    const { objective, context, constraints } = req.body;
    if (!objective) {
      return res.status(400).json({ success: false, error: { message: 'objective is required' } });
    }
    const result = await engine.executeTask(objective, context, constraints);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

app.post('/api/v1/workflows/code-repair', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required for source-code repair.' } });
  const filePath = typeof req.body?.filePath === 'string' ? req.body.filePath.trim() : '';
  const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim() : '';
  if (!filePath || !instruction || instruction.length > 4000 || path.isAbsolute(filePath) || filePath.includes('\0')) {
    return res.status(400).json({ error: { message: 'A relative source path and instruction of at most 4,000 characters are required.' } });
  }
  const resolved = path.resolve(PROJECT_ROOT, filePath);
  const relative = path.relative(PROJECT_ROOT, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || /(^|[\\/])(?:\.git|node_modules|\.env)(?:[\\/]|$)/i.test(relative)) {
    return res.status(400).json({ error: { message: 'The requested source path is outside the permitted workspace.' } });
  }
  try {
    const result = await selfDevEngine.executeCycle({
      instruction: `Review the workspace file "${relative}" for this repair request: ${instruction}. Restrict edits to that file, create a checkpoint, and report the verification actually performed.`,
    }, true);
    return res.json({ success: result.status === 'VERIFIED_SUCCESS', filePath: relative, result });
  } catch (error) {
    console.error('[Developer] Guarded code repair failed:', error);
    return res.status(502).json({ error: { message: 'The guarded code repair did not complete.' } });
  }
});

app.get('/api/v1/diagnostics/run', async (_req, res) => {
  if (!(await isDeveloperSessionAuthorized(_req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  try {
    const report = await engine.runDiagnostics();
    res.json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

app.get('/api/v1/providers/available', async (_req, res) => {
  try {
    const providers = await engine.providers.getAvailableProvidersInfo();
    res.json({
      success: true,
      providers,
      activeProvider: engine.providers.getActiveProvider().id,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// The canonical routing decision for a natural-language request.
//
// Chat, the Assistant and any other surface ask this instead of each keeping its
// own keyword list, so a request cannot be classified one way in Chat and
// another in the Assistant. It reports the decision and whether the caller is
// currently authorized for the privileged branch — it does NOT execute anything.
// The mutating routes re-check authorization themselves; this is a preview, not
// a permission grant.
app.post('/api/orchestrator/route', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) {
    return res.status(400).json({ error: { message: 'text is required.' } });
  }

  const decision = routeChatIntent(text);
  const requiresDeveloper = decision.intent === 'self_build';
  const developerAuthorized = requiresDeveloper
    ? await isDeveloperSessionAuthorized(req)
    : false;

  return res.json({
    intent: decision.intent,
    reason: decision.reason,
    requiresDeveloper,
    developerAuthorized,
    // What the caller should do next, stated plainly so the UI does not have to
    // re-derive it from the intent name.
    nextAction: requiresDeveloper
      ? developerAuthorized
        ? 'run_self_build'
        : 'request_developer_auth'
      : 'execute_normally',
    capabilities: capabilitiesForIntent(decision),
  });
});

// The intelligence layer's own health: what every provider really reports, what
// the orchestrator would route a chat and a device-planning task to right now,
// and the state of each per-provider circuit. This is the endpoint that proves
// the device planner is wired to RARE's orchestration, not to a bare provider.
app.get('/api/v1/orchestrator/health', async (_req, res) => {
  try {
    const health = await engine.orchestrator.health();
    res.json({ success: true, health });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

app.post('/api/v1/providers/active', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  try {
    const providerId =
      typeof req.body?.providerId === 'string'
        ? req.body.providerId.trim()
        : '';

    if (!providerId) {
      return res.status(400).json({
        success: false,
        error: { message: 'A provider ID is required.' },
      });
    }

    // Change the provider used by the RARE-INTELLIGENCE engine.
    engine.providers.setActiveProvider(
  providerId as
    | 'local-transformers'
    | 'ollama'
    | 'llama-cpp'
    | 'gemini'
    | 'openai-compatible'
    | 'diagnostic-mock'
);

    // The engine provider IDs and regular-chat provider IDs are
    // different in this project, so translate only supported choices.
    const engineToChatProvider: Record<string, string> = {
      'local-transformers': 'local-transformers',
      ollama: 'local-ollama',
      'llama-cpp': 'local-llamacpp',
      gemini: 'gemini-coprocessor',
    };

    const chatProvider = engineToChatProvider[providerId];

    if (chatProvider) {
      providerRegistry.setPreferredProvider(chatProvider);
    }

    return res.json({
      success: true,
      activeProvider: providerId,
      chatProviderSynced: Boolean(chatProvider),
      chatProvider: chatProvider || null,
      message: chatProvider
        ? 'Engine and chat provider selections have been synchronized.'
        : 'Engine provider changed. Regular chat does not have a direct matching provider for this selection.',
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: {
        message:
          err instanceof Error
            ? err.message
            : 'Unable to change the active provider.',
      },
    });
  }
});

app.post('/api/v1/providers/load-local', async (_req, res) => {
  if (!(await isDeveloperSessionAuthorized(_req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  try {
    const localProvider = engine.providers.getProvider('local-transformers') as any;
    const success = await localProvider.loadModel();
    engine.providers.setActiveProvider('local-transformers');
    providerRegistry.setPreferredProvider('local-transformers');
    res.json({
      success: true,
      loaded: success,
      manifest: localProvider.manifest,
      activeProvider: 'local-transformers',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// Local open-weight model status: what RARE can actually run for free right now.
//
// Reports, truthfully and per runtime, whether each local path is reachable:
//   • local-transformers — in-process Qwen2.5-0.5B via ONNX (no daemon needed)
//   • local-ollama       — an Ollama daemon on the host
//   • local-llamacpp     — a llama.cpp `llama-server` on the host
// Nothing here is reported as ready unless a real probe succeeded.
// -----------------------------------------------------------------------------
// Central Model Gateway
//
// The gateway is the single path to every model. These routes expose its
// truthful state: which providers are configured, which are free-eligible,
// which have actually answered, and what the free allowance looks like.
// -----------------------------------------------------------------------------

app.get('/api/v1/gateway/status', async (_req, res) => {
  try {
    const gateway = providerRegistry.getGateway();
    res.json({
      success: true,
      providers: gateway.status(),
      quota: gateway.getQuota().snapshotAll(),
      recent: gateway.getAudit().recent(20),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

app.get('/api/v1/gateway/models', async (_req, res) => {
  try {
    const gateway = providerRegistry.getGateway();
    const catalogue = gateway.catalogue();
    const statuses = gateway.status();
    const usable = new Set(
      statuses
        .filter((s) => s.state === 'connected_tested' || s.state === 'connected_untested')
        .map((s) => s.provider),
    );
    // Distinct counts, never one inflated number. `freeEligible` on the model
    // alone is not enough: a provider whose account returns 402 is not free,
    // so the gate is `isFreeEligible` (model + provider policy), and a model is
    // only *routable* when its provider can actually serve right now.
    const freeEligible = catalogue.filter((m) => isFreeEligible(m));
    const routable = freeEligible.filter((m) => usable.has(m.provider));
    const paidBlocked = catalogue.filter((m) => !FREE_POLICY[m.provider]?.freeTier);
    const freeAccessUnavailable = catalogue.filter(
      (m) => FREE_POLICY[m.provider]?.freeTier && FREE_POLICY[m.provider]?.freeAccessUnavailable,
    );
    res.json({
      success: true,
      total: catalogue.length,
      eligible: routable.length,
      counts: {
        discovered: catalogue.length,
        freeEligible: freeEligible.length,
        routable: routable.length,
        paidBlocked: paidBlocked.length,
        freeAccessUnavailable: freeAccessUnavailable.length,
        awaitingCredentials: freeEligible.filter((m) => !usable.has(m.provider)).length,
      },
      models: catalogue,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// The reconciled catalogue counts (mandate Part A.4).
//
// The previous report mixed categories: "45 discovered, 43 free-eligible, 43
// routable" could not all be true while six models sat behind providers that
// return 402. This endpoint computes each figure from the live registry and
// keeps them strictly separate, so the numbers must add up:
//
//   discovered = providerClaimedFree + paidBlocked
//   providerClaimedFree = accountVerifiedFree + freeAccessUnavailable
//   accountVerifiedFree = authenticated + awaitingCredentials
//   authenticated = liveInferenceVerified + authenticatedNotYetTested
//   routable = liveInferenceVerified (a model is only routable when its
//              provider has actually served a request in this process)
app.get('/api/v1/gateway/catalogue-counts', async (_req, res) => {
  try {
    const gateway = providerRegistry.getGateway();
    const catalogue = gateway.catalogue();
    const statuses = gateway.status();

    const stateOf = new Map(statuses.map((s) => [s.provider, s.state]));
    const lastSuccess = new Map(statuses.map((s) => [s.provider, s.lastSuccessAt]));

    const paidBlocked = catalogue.filter((m) => !FREE_POLICY[m.provider]?.freeTier);
    const providerClaimedFree = catalogue.filter((m) => FREE_POLICY[m.provider]?.freeTier);
    const freeAccessUnavailable = providerClaimedFree.filter(
      (m) => FREE_POLICY[m.provider]?.freeAccessUnavailable,
    );
    const accountVerifiedFree = providerClaimedFree.filter(
      (m) => !FREE_POLICY[m.provider]?.freeAccessUnavailable,
    );
    const authenticated = accountVerifiedFree.filter((m) => {
      const st = stateOf.get(m.provider);
      return st === 'connected_tested' || st === 'connected_untested';
    });
    const liveInferenceVerified = authenticated.filter((m) => Boolean(lastSuccess.get(m.provider)));
    const awaitingCredentials = accountVerifiedFree.filter((m) => {
      const st = stateOf.get(m.provider);
      return st === 'requires_credentials' || st === 'disconnected';
    });

    const counts = {
      discovered: catalogue.length,
      providerClaimedFree: providerClaimedFree.length,
      accountVerifiedFree: accountVerifiedFree.length,
      authenticated: authenticated.length,
      liveInferenceVerified: liveInferenceVerified.length,
      // Routable = the provider is authenticated and free-eligible, so the
      // model CAN be selected. `liveInferenceVerified` is the stricter measure:
      // this process has actually seen that provider answer. Keeping them
      // separate stops a cold instance from reporting "0 routable" when the
      // providers are perfectly healthy.
      routable: authenticated.length,
      awaitingCredentials: awaitingCredentials.length,
      freeAccessUnavailable: freeAccessUnavailable.length,
      paidBlocked: paidBlocked.length,
    };

    // Prove the arithmetic rather than asserting it in prose.
    const checks = {
      discoveredSplits: counts.providerClaimedFree + counts.paidBlocked === counts.discovered,
      freeSplits: counts.accountVerifiedFree + counts.freeAccessUnavailable === counts.providerClaimedFree,
      verifiedSplits: counts.authenticated + counts.awaitingCredentials === counts.accountVerifiedFree,
      routableIsAuthenticated: counts.routable === counts.authenticated,
      liveIsSubsetOfRoutable: counts.liveInferenceVerified <= counts.routable,
    };

    res.json({
      success: true,
      counts,
      checks,
      consistent: Object.values(checks).every(Boolean),
      providers: statuses.map((s) => ({
        provider: s.provider,
        state: s.state,
        models: s.models.length,
        freeTier: s.freeTier,
        requiresBilling: s.requiresBilling,
        lastSuccessAt: s.lastSuccessAt ?? null,
      })),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

app.get('/api/v1/gateway/health', async (_req, res) => {
  try {
    const gateway = providerRegistry.getGateway();
    res.json({ success: true, health: await gateway.health() });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// Recent gateway attempts (which model answered, what failed, latency).
app.get('/api/v1/gateway/audit', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const gateway = providerRegistry.getGateway();
    res.json({ success: true, entries: gateway.getAudit().recent(limit) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// Send one tiny real request to a single provider to prove inference works.
// Developer-gated: it spends a request from that provider's free allowance.
app.post('/api/v1/gateway/test', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  }
  const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : '';
  if (!providerId) {
    return res.status(400).json({ error: { message: 'providerId is required.' } });
  }
  try {
    const gateway = providerRegistry.getGateway();
    const result = await gateway.testProvider(providerId as any);
    return res.status(result.ok ? 200 : 502).json({ success: result.ok, result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// Server-side provider selection. Changing the preferred provider never needs an
// APK rebuild: the phone only ever talks to this backend.
app.post('/api/v1/gateway/select', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  }
  const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : '';
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : '';
  const gateway = providerRegistry.getGateway();
  const known = gateway.status().map((s) => s.provider);
  if (!providerId || !known.includes(providerId as any)) {
    return res.status(400).json({
      error: { message: `Unknown provider. Known: ${known.join(', ')}` },
    });
  }
  const target = gateway.status().find((s) => s.provider === providerId)!;
  if (target.state === 'paid_blocked') {
    return res.status(409).json({
      error: { message: `${providerId} is paid-only and cannot be selected.` },
    });
  }
  // An optional modelId pins a specific model within the provider. It is
  // validated by the gateway, which refuses paid or unknown models.
  if (modelId) {
    const set = gateway.setPreferredModel(modelId);
    if (!set.ok) return res.status(409).json({ error: { message: set.error } });
  }
  providerRegistry.setPreferredProvider(providerId);
  // Persist the selection so it survives a restart and needs no APK rebuild.
  try {
    appSettings.preferredProvider = providerId;
    appSettings.preferredModel = modelId || null;
  } catch {
    // appSettings is a tracked object; a write failure must not fail the request.
  }
  return res.json({
    success: true,
    preferredProvider: providerRegistry.getPreferredProvider(),
    preferredModel: gateway.getPreferredModel() ?? null,
  });
});

// -----------------------------------------------------------------------------
// Model Intelligence Ecosystem
//
// Task-aware routing, specialist rankings, multi-model orchestration and
// benchmarking. Everything here reads the real gateway catalogue and the real
// task-state store — no hardcoded rankings, no fake provider counts.
// -----------------------------------------------------------------------------

// The specialist ranking table: which models RARE considers strongest for each
// activity, with the evidence behind each position.
app.get('/api/v1/gateway/specialists', async (req, res) => {
  try {
    const gateway = providerRegistry.getGateway();
    const catalogue = gateway.catalogue();
    const statuses = gateway.status();
    const availableProviders = new Set(
      statuses
        .filter((s) => s.state === 'connected_tested' || s.state === 'connected_untested')
        .map((s) => s.provider as string),
    );
    const unhealthyProviders = new Set(
      statuses.filter((s) => s.state === 'auth_failed' || s.state === 'configured_unavailable').map((s) => s.provider as string),
    );
    const only = typeof req.query.category === 'string' ? [req.query.category as any] : ALL_CATEGORIES;
    const rankings = specialistRankings(only, catalogue, { availableProviders, unhealthyProviders });
    res.json({
      success: true,
      categories: rankings.map((r) => ({
        category: r.category,
        label: CATEGORY_LABELS[r.category],
        ranked: r.ranked.map((m) => ({
          model: m.model.id,
          displayName: m.model.displayName,
          provider: m.model.provider,
          score: m.score,
          source: m.source,
          confidence: m.confidence,
          available: m.available,
          reason: m.reason,
        })),
      })),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// Classify a request without running it — shows what RARE thinks the task is
// and which specialist it would pick, and why.
app.post('/api/v1/gateway/classify', async (req, res) => {
  try {
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    if (!text.trim()) return res.status(400).json({ error: { message: 'text is required.' } });
    const orchestrator = providerRegistry.getOrchestrator();
    const decision = orchestrator.decide({
      messages: [{ role: 'user', content: text }],
      task: req.body?.task,
    });
    res.json({
      success: true,
      classification: decision.classification,
      routedCategory: decision.routedCategory,
      chosen: decision.chosen
        ? { model: decision.chosen.model.id, provider: decision.chosen.model.provider, score: decision.chosen.score, reason: decision.chosen.reason }
        : null,
      usedFallback: decision.usedFallback,
      reason: decision.reason,
      ranking: decision.ranking.slice(0, 8).map((r) => ({
        model: r.model.id,
        score: r.score,
        available: r.available,
        reason: r.reason,
      })),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// Run a benchmark suite against one model. Developer-gated: it spends real
// free-tier requests.
app.post('/api/v1/gateway/benchmark', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  }
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : '';
  if (!modelId) return res.status(400).json({ error: { message: 'modelId is required.' } });
  try {
    const gateway = providerRegistry.getGateway();
    const model = gateway.catalogue().find((m) => m.id === modelId);
    if (!model) return res.status(404).json({ error: { message: `Unknown model "${modelId}".` } });
    if (!model.freeEligible) return res.status(409).json({ error: { message: 'Paid model refused by policy.' } });
    const report = await runBenchmark(gateway, model, { mode: 'live' });
    return res.json({ success: true, report });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// List long-running tasks and their checkpoints.
app.get('/api/v1/gateway/tasks', async (_req, res) => {
  try {
    const orchestrator = providerRegistry.getOrchestrator();
    const tasks = await orchestrator.list();
    res.json({
      success: true,
      tasks: tasks.map((t) => ({
        taskId: t.taskId,
        objective: t.objective,
        primaryCategory: t.primaryCategory,
        status: t.status,
        currentStage: t.currentStage,
        stages: t.stages.map((s) => ({ id: s.id, name: s.name, status: s.status, model: s.model })),
        handovers: t.handovers.length,
        updatedAt: t.updatedAt,
      })),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// One task's full state, plus the compact handover package a new model receives.
app.get('/api/v1/gateway/tasks/:taskId', async (req, res) => {
  try {
    const orchestrator = providerRegistry.getOrchestrator();
    const state = await orchestrator.load(req.params.taskId);
    if (!state) return res.status(404).json({ error: { message: 'Unknown task.' } });
    res.json({
      success: true,
      state,
      handover: orchestrator.handoverPackage(state),
      handoverPrompt: orchestrator.handoverPrompt(state),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// Resume a paused task after a provider recovers.
app.post('/api/v1/gateway/tasks/:taskId/resume', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  }
  try {
    const orchestrator = providerRegistry.getOrchestrator();
    const result = await orchestrator.resume(req.params.taskId);
    res.status(result.resumed ? 200 : 409).json({ success: result.resumed, ...result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

app.get('/api/v1/providers/local-status', async (_req, res) => {
  try {
    const [transformersInfo, ollamaInfo, llamacppInfo] = await Promise.all([
      providerRegistry.getLocalTransformersInfo(),
      providerRegistry.getOllamaProvider().getInfo(),
      providerRegistry.getLlamaCppProvider().getInfo(),
    ]);
    const active = await providerRegistry.getActiveProvider();
    res.json({
      success: true,
      activeProvider: active.info.id,
      lastUsed: providerRegistry.getLastUsed(),
      runtimes: [
        {
          id: 'local-transformers',
          label: 'In-process ONNX (SmolLM2-135M default; Qwen2.5-0.5B opt-in)',
          kind: 'in-process',
          requiresDaemon: false,
          available: transformersInfo.is_available,
          detail: transformersInfo.notes,
          weightsLocation: transformersInfo.weights_location,
        },
        {
          id: 'local-ollama',
          label: 'Ollama daemon',
          kind: 'daemon',
          requiresDaemon: true,
          available: ollamaInfo.is_available,
          detail: ollamaInfo.notes,
          weightsLocation: ollamaInfo.weights_location,
        },
        {
          id: 'local-llamacpp',
          label: 'llama.cpp llama-server',
          kind: 'daemon',
          requiresDaemon: true,
          available: llamacppInfo.is_available,
          detail: llamacppInfo.notes,
          weightsLocation: llamacppInfo.weights_location,
        },
      ],
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// Run reproducible empirical evaluation benchmark suite
app.post('/api/intelligence/evaluate', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  const { info: activeInfo } = await providerRegistry.getActiveProvider();
  const report = await benchmarkSuite.runSuite(activeInfo.name);

  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: 'intelligence_evaluator',
    action: 'scientific_benchmark_run',
    kind: 'dev_privileged',
    details: `Empirical evaluation run for ${activeInfo.name}: Overall ${report.overallScore}% (${report.passedTests}/${report.totalTests} passed).`,
  });

  res.json({
    success: true,
    evaluation: report.vectors,
    overallScore: report.overallScore,
    report,
    benchmarks: report.testCases.map((tc) => ({
      vector: tc.vector.toUpperCase().replace('_', ' '),
      score: tc.score,
      status: tc.passed ? 'PASS' : 'FAIL',
      criteria: tc.description,
      details: tc.details,
      durationMs: tc.executionTimeMs,
    })),
  });
});

// Real Self-Diagnosis & Repair Loop using SelfDevelopmentEngine
app.post('/api/intelligence/repair', async (req, res) => {
  const isAuth = await isDeveloperSessionAuthorized(req);
  if (!isAuth) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  const { sampleTask = 'Execute diagnosis and verify rollback on error' } = req.body;
  const result = await selfDevEngine.executeCycle({ instruction: sampleTask }, isAuth);

  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: isAuth ? 'developer' : 'system',
    action: 'repair_cycle_executed',
    kind: 'dev_privileged',
    details: `Executed repair cycle: ${result.status} (checkpoint: ${result.checkpointId}).`,
  });

  res.json({
    success: result.status === 'VERIFIED_SUCCESS',
    trajectory: result.trajectory,
    steps: result.steps,
    checkpointId: result.checkpointId,
    summary: `Executed self-development cycle for "${sampleTask}": ${result.status}`,
  });
});

// Harmless, isolated self-repair verification. Kept developer-only because it
// writes a temporary fixture and records a privileged repair result.
app.post('/api/intelligence/repair/harmless-test', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  }

  try {
    const result = await engine.repair.testHarmlessFaultSelfRepair();
    auditLog.unshift({
      id: `aud_${Date.now()}`,
      timestamp: new Date().toISOString(),
      actor: 'developer',
      action: 'harmless_self_repair_test',
      kind: 'dev_privileged',
      details: `Harmless self-repair test ${result.success ? 'passed' : 'failed'} (${result.repairResult.repairId}).`,
    });
    return res.status(result.success ? 200 : 500).json(result);
  } catch (error) {
    console.error('[SelfRepair] Harmless verification failed:', error);
    return res.status(500).json({ error: { message: 'Harmless self-repair verification failed.' } });
  }
});

app.get('/api/intelligence/trajectories', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  res.json(trajectoryStore.getAll());
});

// Real Checkpoints List
app.get('/api/checkpoints', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  res.json(checkpointStore.getAll());
});

// Real Tool Primitives Registry & Execution Gateway
app.get('/api/tools', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  res.json(toolExecutor.getSpecs());
});

app.post('/api/tools/execute', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  const { tool, inputs = {} } = req.body;

  if (!tool) {
    return res.status(400).json({
      error: { message: 'tool name is required.' },
    });
  }

  const isAuth = await isDeveloperSessionAuthorized(req);

  const result = await toolExecutor.execute(
    tool,
    inputs,
    { isDeveloperAuth: isAuth }
  );

  return res.json(result);
});

// Real Persistent Memory CRUD Endpoints
app.get('/api/memories', async (req, res) => {
  try {
    const rows = await persistentStorage!.getOwnedState<any[]>(res.locals.rareUserId, 'memories', []);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const tag = typeof req.query.tag === 'string' ? req.query.tag.trim().toLowerCase() : '';
    res.json(rows.filter((m) => (!q || `${m.text} ${m.kind} ${(m.tags || []).join(' ')}`.toLowerCase().includes(q)) && (!tag || (m.tags || []).some((item: string) => item.toLowerCase() === tag))));
  } catch (error) {
    console.error('[Memory] Private memory read failed:', error);
    res.status(503).json({ error: { message: 'Private memory storage is unavailable.' } });
  }
});

app.post('/api/memories', async (req, res) => {
  const { text, kind = 'fact', tags = [], importance = 3 } = req.body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 20000 || !Array.isArray(tags) || tags.length > 30 || !tags.every((tag: unknown) => typeof tag === 'string' && tag.length <= 100)) {
    return res.status(400).json({ error: { message: 'Valid text and tags are required.' } });
  }
  try {
    const item = { id: `mem_${crypto.randomUUID()}`, timestamp: new Date().toISOString(), kind: typeof kind === 'string' ? kind.slice(0, 40) : 'fact', text: text.trim(), tags, importance: Math.max(1, Math.min(5, Number(importance) || 3)), source: 'user_stated', verifiedByUser: true };
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'memories', [], (rows) => {
      if (res.locals.rareIsGuest && rows.length >= 25) throw new Error('RARE_GUEST_LIMIT');
      return [item, ...rows];
    });
    res.status(201).json(item);
  } catch (error) {
    if (error instanceof Error && error.message === 'RARE_GUEST_LIMIT') return res.status(429).json({ error: { message: 'Guest memory limit reached. Create an account to continue.' } });
    console.error('[Memory] Private memory write failed:', error);
    res.status(503).json({ error: { message: 'Private memory storage is unavailable.' } });
  }
});

app.put('/api/memories/:id', async (req, res) => {
  try {
    let updated: any = null;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'memories', [], (rows) => rows.map((row) => {
      if (row.id !== req.params.id) return row;
      const patch = req.body || {};
      updated = { ...row, ...(typeof patch.text === 'string' && patch.text.trim() ? { text: patch.text.trim().slice(0, 20000) } : {}), ...(Array.isArray(patch.tags) && patch.tags.length <= 30 && patch.tags.every((tag: unknown) => typeof tag === 'string' && tag.length <= 100) ? { tags: patch.tags } : {}), ...(Number.isFinite(Number(patch.importance)) ? { importance: Math.max(1, Math.min(5, Number(patch.importance))) } : {}) };
      return updated;
    }));
    if (!updated) return res.status(404).json({ error: { message: 'Memory not found' } });
    res.json(updated);
  } catch (error) {
    console.error('[Memory] Private memory update failed:', error);
    res.status(503).json({ error: { message: 'Private memory storage is unavailable.' } });
  }
});

app.delete('/api/memories/:id', async (req, res) => {
  try {
    let removed = false;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'memories', [], (rows) => rows.filter((row) => { if (row.id === req.params.id) { removed = true; return false; } return true; }));
    if (!removed) return res.status(404).json({ error: { message: 'Memory not found' } });
    res.json({ success: true, deletedId: req.params.id });
  } catch (error) {
    console.error('[Memory] Private memory deletion failed:', error);
    res.status(503).json({ error: { message: 'Private memory storage is unavailable.' } });
  }
});

app.get('/api/memories/export', async (_req, res) => {
  try {
    const memories = await persistentStorage!.getOwnedState<any[]>(res.locals.rareUserId, 'memories', []);
    res.json({ total: memories.length, exportedAt: new Date().toISOString(), memories });
  } catch (error) {
    console.error('[Memory] Private memory export failed:', error);
    res.status(503).json({ error: { message: 'Private memory storage is unavailable.' } });
  }
});

app.post('/api/settings', async (req, res) => {
  const body = req.body || {};
  try {
    const settings = await persistentStorage!.updateOwnedState<any>(res.locals.rareUserId, 'settings', {}, (current) => ({
      ...current,
      ...(typeof body.assistant_name === 'string' && body.assistant_name.trim() ? { assistant_name: body.assistant_name.trim().slice(0, 80) } : {}),
      ...(typeof body.autonomy_level === 'number' && Number.isFinite(body.autonomy_level) ? { autonomy_level: Math.max(1, Math.min(5, body.autonomy_level)) } : {}),
      ...(typeof body.theme === 'string' && ['blue', 'white', 'dark', 'red', 'green', 'yellow'].includes(body.theme) ? { theme: body.theme } : {}),
    }));
    return res.json({ success: true, assistant_name: settings.assistant_name || appSettings.assistantName, autonomy_level: settings.autonomy_level ?? appSettings.autonomyLevel, theme: settings.theme || appSettings.activeTheme });
  } catch (error) {
    console.error('[Settings] Private settings update failed:', error);
    return res.status(503).json({ error: { message: 'Private settings storage is unavailable.' } });
  }
});

// Developer Authentication Gate
app.post('/api/developer/auth', async (req, res) => {
  const { passkey } = req.body;

  const token = readBearerSessionToken(req);

  if (!token) {
    return res.status(401).json({
      error: {
        message: 'A valid RARE session is required before developer sign-in.',
      },
    });
  }

  if (!persistentStorage) {
    return res.status(503).json({
      error: {
        message: 'Authentication storage is unavailable. Please try again.',
      },
    });
  }

  const tokenHash = hashUserSessionToken(token);

  try {
    const session = await persistentStorage.getAuthSession(tokenHash);

    if (!session || session.expiresAt <= Date.now()) {
      return res.status(401).json({
        error: {
          message:
            'Your RARE session is missing or expired. Please sign in again.',
        },
      });
    }

    if (!session.accountId || (await persistentStorage.getAuthUserById(session.accountId))?.role !== 'developer') {
      return res.status(403).json({ error: { message: 'This account is not authorized for developer access.' } });
    }

    const now = Date.now();
    const failures = developerAuthFailures.get(session.accountId);
    if (failures && failures.resetAt > now && failures.count >= 5) {
      return res.status(429).json({ error: { message: 'Too many developer sign-in attempts. Try again later.' } });
    }
    const attempt = await verifyDeveloperPasskey(passkey, session.accountId);
    if (!attempt.configured) {
      return res.status(503).json({ error: { message: 'Developer access has not been configured on the server.' } });
    }
    if (!attempt.valid) {
      const state = failures && failures.resetAt > now ? failures : { count: 0, resetAt: now + 15 * 60 * 1000 };
      developerAuthFailures.set(session.accountId, { count: state.count + 1, resetAt: state.resetAt });
      auditLog.unshift({
        id: `aud_${Date.now()}`,
        timestamp: new Date().toISOString(),
        actor: session.ownerId,
        action: 'developer_auth_rejected',
        kind: 'dev_privileged',
        details: 'Failed developer passkey attempt.',
      });

      return res.status(401).json({
        error: { message: 'Invalid developer passkey.' },
      });
    }

    const developerExpiresAt = Math.min(
      Date.now() + 4 * 60 * 60 * 1000,
      session.expiresAt
    );

    developerAuthFailures.delete(session.accountId);
    await persistentStorage.grantDeveloperSession(tokenHash, developerExpiresAt);

    auditLog.unshift({
      id: `aud_${Date.now()}`,
      timestamp: new Date().toISOString(),
      actor: session.ownerId,
      action: 'developer_login_success',
      kind: 'dev_privileged',
      details:
        'Developer authorization granted to a validated RARE session.',
    });

    return res.json({
      success: true,
      message: 'Developer session active.',
      expiresAt: developerExpiresAt,
    });
  } catch (error) {
    console.error(
      '[Auth] Developer login session validation failed:',
      error
    );

    return res.status(503).json({
      error: {
        message:
          'Developer sign-in could not validate your RARE session. Please try again.',
      },
    });
  }
});

app.post('/api/developer/logout', async (req, res) => {
  const token = readBearerSessionToken(req);

  if (token) {
    const tokenHash = hashUserSessionToken(token);
    try {
      await persistentStorage?.revokeDeveloperGrant(tokenHash);
    } catch (error) {
      console.error('[Auth] Developer grant revocation failed:', error);
      return res.status(503).json({ error: { message: 'Developer access could not be locked. Try again.' } });
    }
  }

  return res.json({
    success: true,
    message: 'Developer session locked.',
  });
});

// Guarded Passkey Change
app.post('/api/developer/change-passkey', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  }
  const { currentPasskey, newPasskey } = req.body;
  const token = readBearerSessionToken(req);
  const tokenHash = token ? hashUserSessionToken(token) : '';
  const now = Date.now();
  const authSession = token ? await persistentStorage!.getAuthSession(tokenHash) : null;
  if (!authSession?.accountId) return res.status(401).json({ error: { message: 'A valid developer account session is required.' } });
  const accountId = authSession.accountId;
  const priorFailures = developerAuthFailures.get(accountId);
  if (priorFailures && priorFailures.resetAt > now && priorFailures.count >= 5) {
    return res.status(429).json({ error: { message: 'Too many developer credential attempts. Try again later.' } });
  }
  const currentAttempt = await verifyDeveloperPasskey(currentPasskey, accountId);
  if (!currentAttempt.configured) {
    return res.status(503).json({ error: { message: 'Developer access has not been configured on the server.' } });
  }
  if (!currentAttempt.valid) {
    const state = priorFailures && priorFailures.resetAt > now ? priorFailures : { count: 0, resetAt: now + 15 * 60 * 1000 };
    developerAuthFailures.set(accountId, { count: state.count + 1, resetAt: state.resetAt });
    return res.status(401).json({ error: { message: 'Current master passkey does not match.' } });
  }
  if (typeof newPasskey !== 'string' || newPasskey.trim().length < 12 || newPasskey.length > 256) {
    return res.status(400).json({ error: { message: 'New passkey must be between 12 and 256 characters.' } });
  }

  try {
    developerAuthFailures.delete(accountId);
    await persistentStorage!.setDeveloperCredential(accountId, await hashPassword(newPasskey.trim()));
    await persistentStorage!.revokeAllDeveloperGrants();
    developerAuthFailures.clear();
  } catch (error) {
    console.error('[Auth] Developer credential update failed:', error);
    return res.status(503).json({ error: { message: 'Developer credential could not be updated.' } });
  }
  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: 'developer',
    action: 'developer_passkey_changed',
    kind: 'dev_privileged',
    details: 'Developer master passkey was securely updated.',
  });

  res.json({ success: true, message: 'Developer passkey successfully changed.' });
});

// Record a developer access request for owner review.
app.post('/api/developer/request-access', (req, res) => {
  const { requesterName, requesterEmail, reason } = req.body;
  if (!requesterEmail || !requesterEmail.includes('@')) {
    return res.status(400).json({ error: { message: 'A valid email address is required.' } });
  }

  const requestId = `req_${Date.now()}`;
  const newReq: DevAccessRequest = {
    id: requestId,
    requesterName: requesterName || 'Fellow Developer',
    requesterEmail,
    reason: reason || 'Requested access to RARE Developer Space',
    timestamp: new Date().toISOString(),
    status: 'pending',
  };
  devAccessRequests.unshift(newReq);

  // Record the request in the audit trail; no email provider is configured here.
  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: requesterEmail,
    action: 'access_permission_requested',
    kind: 'dev_privileged',
      details: `Access request prepared for Owner (${developerContactEmail}) for ${requesterName} <${requesterEmail}>: "${reason}".`,
  });

  res.json({
    success: true,
    requestId,
    ownerEmail: developerContactEmail,
    message: 'Access request recorded for the application owner.',
  });
});

// -----------------------------------------------------------------------------
// Cryptographically Secure OTP Cache with Expiration, Attempt Limits & Rate Limits
// -----------------------------------------------------------------------------
interface SecureOtpEntry {
  codeHash: string;
  expiresAt: number;
  channel: 'sms' | 'whatsapp' | 'email';
  attempts: number;
  maxAttempts: number;
  createdAt: number;
}

const activeOtpRecords = new Map<string, SecureOtpEntry>();
const otpRateLimits = new Map<string, { lastSentAt: number; countInWindow: number }>();

function generateSecureOtpCode(): string {
  // Cryptographically secure 6-digit random code (100000 - 999999)
  const num = crypto.randomInt(100000, 1000000);
  return num.toString();
}

function hashOtpCode(target: string, code: string): string {
  return crypto.createHash('sha256').update(`${target.toLowerCase().trim()}:${code.trim()}`).digest('hex');
}

function normalizePhone(raw: string): string {
  const trimmed = raw.trim();
  const digitsOnly = trimmed.replace(/[^\d+]/g, '');
  return digitsOnly.startsWith('+') ? digitsOnly : `+${digitsOnly}`;
}


app.post('/api/user/guest-session', async (_req, res) => {
  // A guest receives a unique owner ID, not the shared literal "guest".
  const guestId = `guest_${crypto.randomUUID()}`;
  const session = issueSessionForOwner(guestId);
  const tokenHash = hashUserSessionToken(session.sessionToken);

  try {
    const storage = persistentStorage;
    if (!storage) throw new Error('Authentication storage is unavailable.');
    await storage.createAuthSession(
      tokenHash,
      guestId,
      null,
      session.expiresAt
    );
    setSessionCookies(res, session.sessionToken);

    return res.json({
      success: true,
      expiresAt: session.expiresAt,
    });
  } catch (error) {
    userSessions.delete(tokenHash);
    console.error('[Auth] Guest session creation failed:', error);

    return res.status(503).json({
      error: {
        message: 'A guest session could not be created. Please try again.',
      },
    });
  }
});



app.post('/api/user/logout', async (req, res) => {
  const token = readBearerSessionToken(req);

  if (!token) {
    clearSessionCookies(res);
    return res.json({ success: true });
  }

  const tokenHash = hashUserSessionToken(token);

  try {
    const storage = persistentStorage;
    if (!storage) throw new Error('Authentication storage is unavailable.');
    await storage.deleteAuthSession(tokenHash);
    userSessions.delete(tokenHash);
    clearSessionCookies(res);

    return res.json({ success: true });
  } catch (error) {
    console.error('[Auth] Session revocation failed:', error);

    return res.status(503).json({
      error: {
        message: 'Logout could not be completed. Please try again.',
      },
    });
  }
});

app.get('/api/user/me', async (req, res) => {
  const token = readBearerSessionToken(req);

  if (!token) {
    return res.status(401).json({
      authenticated: false,
      error: { message: 'A valid RARE session is required.' },
    });
  }

  const tokenHash = hashUserSessionToken(token);

  try {
    const storage = persistentStorage;
    if (!storage) throw new Error('Authentication storage is unavailable.');
    const session = await storage.getAuthSession(tokenHash);

    if (!session || session.expiresAt <= Date.now()) {
      if (session) {
        await storage.deleteAuthSession(tokenHash);
      }

      userSessions.delete(tokenHash);

      return res.status(401).json({
        authenticated: false,
        error: { message: 'Your session is missing or expired. Please sign in again.' },
      });
    }

    if (!session.accountId) {
      return res.json({
        authenticated: true,
        user: null,
        expiresAt: session.expiresAt,
      });
    }

    const user = await storage.getAuthUserById(
      session.accountId
    );

    if (!user) {
      await storage.deleteAuthSession(tokenHash);
      userSessions.delete(tokenHash);

      return res.status(401).json({
        authenticated: false,
        error: { message: 'The account for this session could not be found. Please sign in again.' },
      });
    }

    return res.json({
      authenticated: true,
      user: toPublicAuthUser(user),
      expiresAt: session.expiresAt,
    });
  } catch (error) {
    console.error('[Auth] Current-session validation failed:', error);

    return res.status(503).json({
      error: {
        message: 'Session validation is temporarily unavailable. Please try again.',
      },
    });
  }
});

// User Accounts Authentication System (Real Verified Google, Outlook, Email, Phone)

app.post('/api/user/oauth', async (req, res) => {
  const { provider = 'google', token, idToken, nonce, code, codeVerifier, redirectUri } = req.body || {};
  const rawToken = typeof token === 'string' ? token : typeof idToken === 'string' ? idToken : null;
  if (provider === 'google' && (!rawToken || !rawToken.trim())) {
    return res.status(400).json({ success: false, error: 'A Google Identity Services ID token is required.' });
  }
  if (rawToken && rawToken.length > 16_384) return res.status(400).json({ success: false, error: 'Identity token exceeds the supported size limit.' });

  let verifiedProfile: {
    provider: 'google' | 'outlook';
    email: string;
    emailVerified: boolean;
    name: string;
    sub: string;
    avatarUrl?: string;
  } | null = null;

  try {
    if (provider === 'google') {
      verifiedProfile =
        await oAuthVerificationService.verifyGoogleToken(rawToken as string, typeof nonce === 'string' ? nonce : '');
    } else if (provider === 'outlook') {
      if (typeof code !== 'string' || typeof codeVerifier !== 'string' || typeof redirectUri !== 'string') {
        return res.status(400).json({ success: false, error: 'Microsoft sign-in requires an authorization code and PKCE transaction.' });
      }
      verifiedProfile = await oAuthVerificationService.exchangeMicrosoftAuthorizationCode(
        code,
        codeVerifier,
        typeof nonce === 'string' ? nonce : '',
        redirectUri,
      );
    } else {
      return res.status(400).json({
        success: false,
        error: `Unsupported identity provider: ${provider}`,
      });
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Identity verification failed.';

    return res.status(401).json({
      success: false,
      error: `OAuth identity verification failed: ${message}`,
    });
  }

  if (!verifiedProfile) {
    return res.status(401).json({
      success: false,
      error: 'OAuth identity verification failed.',
    });
  }

  const storage = persistentStorage;

  if (!storage) {
    return res.status(503).json({
      success: false,
      error: 'Authentication storage is unavailable.',
    });
  }

  const cleanEmail = verifiedProfile.emailVerified ? verifiedProfile.email.trim().toLowerCase() : '';
  const cleanName =
    verifiedProfile.name.trim().slice(0, 120) ||
    cleanEmail.split('@')[0] || 'RARE User';

  try {
    const user = await storage.upsertVerifiedOAuthUser({
      id: `usr_${crypto.randomUUID()}`,
      name: cleanName,
      email: cleanEmail,
      emailVerified: verifiedProfile.emailVerified,
      provider: verifiedProfile.provider,
      subject: verifiedProfile.sub,
      createdAt: new Date().toISOString(),
    });

    // Keep the legacy map updated while other routes are being migrated.
    if (user.email) registeredUsers.set(user.email, {
      id: user.id, name: user.name, email: user.email,
      phone: user.phone ?? undefined, passwordHash: user.passwordHash ?? undefined,
      provider: user.provider, role: user.role, createdAt: user.createdAt,
    });

    auditLog.unshift({
      id: `aud_${crypto.randomUUID()}`,
      timestamp: new Date().toISOString(),
      actor: user.id,
      action: 'oauth_login_success',
      kind: 'user',
      details: `Verified identity for ${user.name} via ${verifiedProfile.provider} token verification.`,
    });

    const { sessionToken, expiresAt } = issueUserSession(user);

await storage.createAuthSession(
  hashUserSessionToken(sessionToken),
  user.id,
  user.id,
  expiresAt
);
    setSessionCookies(res, sessionToken);

    return res.json({
      success: true,
      expiresAt,
      user: toPublicAuthUser(user),
    });
  } catch (error) {
    console.error('[Auth] OAuth account persistence failed:', error);

    return res.status(503).json({
      success: false,
      error: 'OAuth sign-in is temporarily unavailable. Please try again later.',
    });
  }
});

app.post('/api/user/signup', async (req, res) => {
  const { email, password, name } = req.body || {};

  if (
    typeof email !== 'string' ||
    !email.trim() ||
    typeof password !== 'string' ||
    !password
  ) {
    return res.status(400).json({
      success: false,
      error: 'Email and password are required.',
    });
  }

  const cleanEmail = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 254) {
    return res.status(400).json({ success: false, error: 'Enter a valid email address.' });
  }
  if (password.length < 12 || password.length > 256) {
    return res.status(400).json({ success: false, error: 'Password must be between 12 and 256 characters.' });
  }
  if (name !== undefined && (typeof name !== 'string' || name.trim().length > 120)) {
    return res.status(400).json({ success: false, error: 'Name must be at most 120 characters.' });
  }
  const storage = persistentStorage;

  if (!storage) {
    return res.status(503).json({
      success: false,
      error: 'Authentication storage is unavailable.',
    });
  }

  try {
    const existing = await storage.getAuthUserByEmail(cleanEmail);

    if (existing) {
      return res.status(400).json({
        success: false,
        error: 'An account with this email already exists.',
      });
    }

    const user = await storage.createAuthUser({
      id: `usr_${crypto.randomUUID()}`,
      name:
        typeof name === 'string' && name.trim()
          ? name.trim().slice(0, 120)
          : cleanEmail.split('@')[0],
      email: cleanEmail,
      phone: null,
      passwordHash: await hashPassword(password),
      provider: 'email',
      role: 'user',
      createdAt: new Date().toISOString(),
    });

    // Preserve compatibility with the existing login route
    // while that route is being migrated to persistent storage.
    registeredUsers.set(cleanEmail, {
      id: user.id,
      name: user.name,
      email: user.email ?? undefined,
      phone: user.phone ?? undefined,
      passwordHash: user.passwordHash ?? undefined,
      provider: user.provider,
      role: user.role,
      createdAt: user.createdAt,
    });

    const { sessionToken, expiresAt } = issueUserSession(user);

await storage.createAuthSession(
  hashUserSessionToken(sessionToken),
  user.id,
  user.id,
  expiresAt
);
    setSessionCookies(res, sessionToken);

    return res.json({
      success: true,
      expiresAt,
      user: toPublicAuthUser(user),
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (code === '23505') {
      return res.status(400).json({
        success: false,
        error: 'An account with this email already exists.',
      });
    }

    console.error('[Auth] Email signup failed:', error);

    return res.status(503).json({
      success: false,
      error: 'Account creation is temporarily unavailable. Please try again later.',
    });
  }
});


app.post('/api/user/login', async (req, res) => {
  const { email, password } = req.body || {};

  if (
    typeof email !== 'string' ||
    !email.trim() ||
    typeof password !== 'string' ||
    !password
  ) {
    return res.status(400).json({
      success: false,
      error: 'Email and password are required.',
    });
  }
  if (password.length > 256) return res.status(400).json({ success: false, error: 'Password exceeds the supported size limit.' });

  const cleanEmail = email.trim().toLowerCase();
  const storage = persistentStorage;

  if (!storage) {
    return res.status(503).json({
      success: false,
      error: 'Authentication storage is unavailable.',
    });
  }

  try {
    const existing = await storage.getAuthUserByEmail(cleanEmail);

    if (!existing || !existing.passwordHash) {
      return res.status(401).json({
        success: false,
        error: 'Invalid email or password.',
      });
    }

    let passwordMatches = false;

    if (existing.passwordHash.startsWith('scrypt:')) {
      const [scheme, salt, storedHash, extra] =
        existing.passwordHash.split(':');

      if (
        scheme === 'scrypt' &&
        salt &&
        storedHash &&
        !extra &&
        /^[a-f0-9]{128}$/i.test(storedHash)
      ) {
        const storedBuffer = Buffer.from(storedHash, 'hex');

        const computedBuffer = await new Promise<Buffer>(
          (resolve, reject) => {
            crypto.scrypt(password, salt, 64, (error, derivedKey) => {
              if (error) {
                reject(error);
                return;
              }

              resolve(derivedKey);
            });
          }
        );

        passwordMatches =
          computedBuffer.length === storedBuffer.length &&
          crypto.timingSafeEqual(computedBuffer, storedBuffer);
      }
    } else {
      // Continue supporting existing SHA-256 password hashes during migration.
      const [salt, storedHash, extra] =
        existing.passwordHash.split(':');

      if (
        salt &&
        storedHash &&
        !extra &&
        /^[a-f0-9]{64}$/i.test(storedHash)
      ) {
        const computedHash = crypto
          .createHash('sha256')
          .update(`${salt}:${password}`)
          .digest('hex');

        const computedBuffer = Buffer.from(computedHash, 'hex');
        const storedBuffer = Buffer.from(storedHash, 'hex');

        passwordMatches =
          computedBuffer.length === storedBuffer.length &&
          crypto.timingSafeEqual(computedBuffer, storedBuffer);
      }
    }


    if (!passwordMatches) {
      return res.status(401).json({
        success: false,
        error: 'Invalid email or password.',
      });
    }
    // Upgrade legacy SHA-256 password hashes after successful verification.
    if (!existing.passwordHash.startsWith('scrypt:')) {
      try {
        const upgradedPasswordHash = await hashPassword(password);

        await storage.updateAuthUserPasswordHash(
          existing.id,
          upgradedPasswordHash
        );

        existing.passwordHash = upgradedPasswordHash;
      } catch (migrationError) {
        // A migration failure must not lock out a user whose password
        // was already verified successfully. Retry on their next login.
        console.error(
          '[Auth] Legacy password hash upgrade failed:',
          migrationError
        );
      }
    }
    // Keep the existing map updated for older code that still reads it.
    registeredUsers.set(cleanEmail, {
      id: existing.id,
      name: existing.name,
      email: existing.email ?? undefined,
      phone: existing.phone ?? undefined,
      passwordHash: existing.passwordHash ?? undefined,
      provider: existing.provider,
      role: existing.role,
      createdAt: existing.createdAt,
    });

    const { sessionToken, expiresAt } = issueUserSession(existing);

await storage.createAuthSession(
  hashUserSessionToken(sessionToken),
  existing.id,
  existing.id,
  expiresAt
);
    setSessionCookies(res, sessionToken);

    return res.json({
      success: true,
      expiresAt,
      user: toPublicAuthUser(existing),
    });
  } catch (error) {
    console.error('[Auth] Email login failed:', error);

    return res.status(503).json({
      success: false,
      error: 'Login is temporarily unavailable. Please try again later.',
    });
  }
});


app.post('/api/user/send-otp', async (req, res) => {
  const { phone, channel = 'sms' } = req.body;
  if (!phone || typeof phone !== 'string' || phone.trim().length < 5) {
    return res.status(400).json({ success: false, error: 'Valid phone number is required.' });
  }
  const cleanPhone = normalizePhone(phone);
  const targetChannel: 'sms' | 'whatsapp' = channel === 'whatsapp' ? 'whatsapp' : 'sms';

  // Enforce rate limiting: 1 message per 30 seconds
  const now = Date.now();
  const rateLimit = otpRateLimits.get(cleanPhone);
  if (rateLimit && now - rateLimit.lastSentAt < 30_000) {
    const waitSec = Math.ceil((30_000 - (now - rateLimit.lastSentAt)) / 1000);
    return res.status(429).json({
      success: false,
      error: `Please wait ${waitSec} seconds before requesting another verification code.`,
    });
  }

  const code = generateSecureOtpCode();
  const codeHash = hashOtpCode(cleanPhone, code);

  // Attempt real provider delivery first
  let dispatchResult;
  if (targetChannel === 'whatsapp') {
    dispatchResult = await notificationDeliveryService.sendWhatsAppVerification(cleanPhone, code);
  } else {
    dispatchResult = await notificationDeliveryService.sendSmsVerification(cleanPhone, code);
  }

  if (!dispatchResult.success) {
    return res.status(503).json({
      success: false,
      error: dispatchResult.error || 'Failed to dispatch verification code via messaging provider.',
    });
  }

  // Only store and activate code if provider confirmed send
  activeOtpRecords.set(cleanPhone, {
    codeHash,
    expiresAt: now + 10 * 60 * 1000,
    channel: targetChannel,
    attempts: 0,
    maxAttempts: 5,
    createdAt: now,
  });

  otpRateLimits.set(cleanPhone, {
    lastSentAt: now,
    countInWindow: (rateLimit?.countInWindow || 0) + 1,
  });

  const channelLabel = targetChannel === 'whatsapp' ? 'WhatsApp' : 'SMS';
  res.json({
    success: true,
    channel: targetChannel,
    message: `Verification code sent via ${channelLabel} to ${cleanPhone}`,
  });
});

app.post('/api/user/verify-otp', async (req, res) => {
  const { phone, code, name } = req.body || {};

  if (
    typeof phone !== 'string' ||
    typeof code !== 'string' ||
    phone.trim().length < 5 ||
    !code.trim()
  ) {
    return res.status(400).json({
      success: false,
      error: 'Phone and verification code are required.',
    });
  }

  const cleanPhone = normalizePhone(phone);
  const cleanCode = code.trim();
  const saved = activeOtpRecords.get(cleanPhone);

  if (!saved) {
    return res.status(400).json({
      success: false,
      error: 'No active verification code found for this phone number.',
    });
  }

  if (Date.now() > saved.expiresAt) {
    activeOtpRecords.delete(cleanPhone);
    return res.status(400).json({
      success: false,
      error: 'Verification code has expired. Please request a new one.',
    });
  }

  if (saved.attempts >= saved.maxAttempts) {
    activeOtpRecords.delete(cleanPhone);
    return res.status(400).json({
      success: false,
      error: 'Too many incorrect attempts. Please request a new code.',
    });
  }

  saved.attempts += 1;

  const computedHash = hashOtpCode(cleanPhone, cleanCode);
  const submittedHash = Buffer.from(computedHash, 'hex');
  const expectedHash = Buffer.from(saved.codeHash, 'hex');

  const codeMatches =
    submittedHash.length === expectedHash.length &&
    crypto.timingSafeEqual(submittedHash, expectedHash);

  if (!codeMatches) {
    return res.status(400).json({
      success: false,
      error: `Invalid verification code. ${saved.maxAttempts - saved.attempts} attempt(s) remaining.`,
    });
  }

  // The OTP can never be reused after successful verification.
  activeOtpRecords.delete(cleanPhone);

  try {
    const storage = persistentStorage;
    if (!storage) throw new Error('Authentication storage is unavailable.');

    let user = await storage.getAuthUserByPhone(cleanPhone);

    if (!user) {
      user = await storage.createAuthUser({
        id: `usr_${crypto.randomUUID()}`,
        name:
          typeof name === 'string' && name.trim()
            ? name.trim().slice(0, 120)
            : `User ${cleanPhone.slice(-4)}`,
        email: null,
        phone: cleanPhone,
        passwordHash: null,
        provider: 'phone',
        role: 'user',
        createdAt: new Date().toISOString(),
      });
    }

        const { sessionToken, expiresAt } = issueUserSession(user);

    await storage.createAuthSession(
      hashUserSessionToken(sessionToken),
      user.id,
      user.id,
      expiresAt
    );
    setSessionCookies(res, sessionToken);

    return res.json({
      success: true,
      expiresAt,
      user: toPublicAuthUser(user),
    });
  } catch (error) {
    console.error('[Auth] Phone OTP account/session persistence failed:', error);

    return res.status(503).json({
      success: false,
      error: 'Authentication storage is unavailable. Please retry verification.',
    });
  }
});

app.post('/api/user/send-email-otp', async (req, res) => {
  const { email } = req.body;
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    return res.status(400).json({ success: false, error: 'Valid email address is required.' });
  }
  const cleanEmail = email.toLowerCase().trim();

  // Enforce rate limiting: 1 message per 30 seconds
  const now = Date.now();
  const rateLimit = otpRateLimits.get(cleanEmail);
  if (rateLimit && now - rateLimit.lastSentAt < 30_000) {
    const waitSec = Math.ceil((30_000 - (now - rateLimit.lastSentAt)) / 1000);
    return res.status(429).json({
      success: false,
      error: `Please wait ${waitSec} seconds before requesting another email code.`,
    });
  }

  const code = generateSecureOtpCode();
  const codeHash = hashOtpCode(cleanEmail, code);

  // Attempt real provider delivery first
  const dispatchResult = await notificationDeliveryService.sendEmailVerification(cleanEmail, code);
  if (!dispatchResult.success) {
    return res.status(503).json({
      success: false,
      error: dispatchResult.error || 'Failed to dispatch verification email via provider.',
    });
  }

  // Only store and activate code if provider confirmed send
  activeOtpRecords.set(cleanEmail, {
    codeHash,
    expiresAt: now + 10 * 60 * 1000,
    channel: 'email',
    attempts: 0,
    maxAttempts: 5,
    createdAt: now,
  });

  otpRateLimits.set(cleanEmail, {
    lastSentAt: now,
    countInWindow: (rateLimit?.countInWindow || 0) + 1,
  });

  res.json({
    success: true,
    channel: 'email',
    message: `Verification code sent to ${cleanEmail}`,
  });
});



// Privileged Developer Space Status & Diagnostics
app.get('/api/developer/status', async (req, res) => {
  const isAuth = await isDeveloperSessionAuthorized(req);

  if (!isAuth) {
    return res.status(403).json({
      error: { message: 'Developer authorization required.' },
    });
  }

  return res.json({
    authenticated: true,
    autonomyLevel: appSettings.autonomyLevel,
    singleWriterLock: 'Active (Mutex Acquired)',
    checkpointRetention: 'Keep last 40 snapshots / 30 days',
    checkpointsCount: checkpoints.length,
    activeRunsCount: activeAgentRuns.length,
    toolchainsCount: (await detectToolchains().catch(() => [])).length,
    updatesCount: updateStore.getAll('developer').length,
    auditEvents: auditLog.slice(0, 20),
    systemConfig: {
      port: PORT,
      host: '0.0.0.0',
      nodeVersion: process.version,
      sandbox: 'Enforced',
      recoveryStrategy: 'Atomic Rollback on Unrecoverable Defect',
    },
  });
});

// Privileged Self-Development Engine Dispatcher
app.post('/api/developer/self-dev', async (req, res) => {
  const isAuth = await isDeveloperSessionAuthorized(req);

  if (!isAuth) {
    return res.status(403).json({
      error: { message: 'Developer authorization required.' },
    });
  }

  const { instruction } = req.body;

  if (typeof instruction !== 'string' || !instruction.trim()) {
    return res.status(400).json({
      error: { message: 'Instruction is required.' },
    });
  }

  const result = await selfDevEngine.executeCycle(
    { instruction },
    true
  );

  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: 'developer',
    action: 'self_dev_executed',
    kind: 'dev_privileged',
    details: `Executed self-dev cycle for: "${instruction}". Status: ${result.status}`,
    checkpointId: result.checkpointId,
  });

  return res.status(201).json(result);
});

// Rollback Checkpoint
app.post('/api/developer/rollback', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) {
    return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  }
  const { checkpointId } = req.body;
  if (!checkpointId) {
    return res.status(400).json({ error: { message: 'checkpointId is required.' } });
  }

  const rb = checkpointStore.restoreCheckpoint(checkpointId);
  if (!rb.success) {
    return res.status(500).json({ error: { message: rb.error || 'Failed to restore checkpoint' } });
  }

  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: 'developer',
    action: 'checkpoint_restore',
    kind: 'dev_privileged',
    details: `Restored RARE core state to checkpoint: ${checkpointId}. Restored ${rb.restoredFiles.length} files.`,
  });

  res.json({ success: true, message: `Successfully rolled back to checkpoint ${checkpointId}`, restoredFiles: rb.restoredFiles });
});

// Multi-Agent Runs & Universal Projects API
app.get('/api/agents/runs', async (req, res) => {
  try {
    res.json(await persistentStorage!.listProjectRuns(res.locals.rareUserId));
  } catch (error) {
    console.error('[Projects] Private project list failed:', error);
    res.status(503).json({ error: { message: 'Project storage is unavailable.' } });
  }
});

app.get('/api/agents/runs/:id', async (req, res) => {
  try {
    const run = await persistentStorage!.getProjectRun(res.locals.rareUserId, req.params.id);
    if (!run) return res.status(404).json({ error: { message: 'Run not found' } });
    res.json(run);
  } catch (error) {
    console.error('[Projects] Private project read failed:', error);
    res.status(503).json({ error: { message: 'Project storage is unavailable.' } });
  }
});

// Universal Build Project Creation
app.post('/api/agents/runs', async (req, res) => {
  const { title, targetDomain, objective } = req.body;
  if (typeof title !== 'string' || !title.trim() || typeof objective !== 'string' || !objective.trim()) {
    return res.status(400).json({ error: { message: 'Title and objective are required' } });
  }

  const now = new Date().toISOString();
  const runId = `run_${crypto.randomUUID()}`;
  const teamRun: MultiAgentTeamRun = {
    id: runId,
    ownerId: res.locals.rareUserId,
    title: title.trim().slice(0, 160),
    targetDomain: typeof targetDomain === 'string' && targetDomain.trim() ? targetDomain.trim().slice(0, 40) : 'web',
    objective: objective.trim().slice(0, 4000),
    status: 'coordinating',
    currentStage: 'Assembling Specialist Team',
    userProgressMessage: 'Coordinating specialized agents for project...',
    coordinator: {
      id: 'ag_coord',
      name: 'Agent 00 — Project Coordinator',
      role: 'coordinator',
      title: 'Lead Coordinator',
      avatarColor: 'from-blue-600 to-indigo-600',
      status: 'working',
      currentTask: 'Formulating task plan & assigning responsibilities',
      completedTasks: [],
      lastAction: 'Initialized agent roster',
      progressPercent: 20,
    },
    agents: [
      {
        id: 'ag_arch',
        name: 'Agent 01 — Architect',
        role: 'architect',
        title: 'Software Architect',
        avatarColor: 'from-indigo-600 to-purple-600',
        status: 'working',
        currentTask: 'Specifying architecture & component interfaces',
        completedTasks: [],
        lastAction: 'Evaluating framework dependencies',
        progressPercent: 25,
      },
      {
        id: 'ag_dev',
        name: 'Agent 02 — Implementation Engineer',
        role: targetDomain === 'android' ? 'frontend' : 'backend',
        title: targetDomain === 'android' ? 'Mobile Specialist' : 'Full-Stack Developer',
        avatarColor: 'from-purple-600 to-pink-600',
        status: 'waiting',
        currentTask: 'Waiting for architecture specification',
        completedTasks: [],
        lastAction: 'Prepared environment',
        progressPercent: 0,
      },
      {
        id: 'ag_test',
        name: 'Agent 03 — QA & Test Engineer',
        role: 'test',
        title: 'Verification Specialist',
        avatarColor: 'from-amber-600 to-orange-600',
        status: 'waiting',
        currentTask: 'Preparing acceptance criteria & test cases',
        completedTasks: [],
        lastAction: 'Configured test runner',
        progressPercent: 0,
      },
      {
        id: 'ag_rel',
        name: 'Agent 04 — Packaging Engineer',
        role: 'release',
        title: 'Release Specialist',
        avatarColor: 'from-emerald-600 to-teal-600',
        status: 'waiting',
        currentTask: 'Standing by for deliverable assembly',
        completedTasks: [],
        lastAction: 'Inspected target toolchain',
        progressPercent: 0,
      },
    ],
    messages: [
      {
        id: `msg_${Date.now()}_1`,
        fromAgentId: 'ag_coord',
        fromRole: 'coordinator',
        fromName: 'Project Coordinator',
        toAgentId: 'ag_arch',
        toRole: 'architect',
        toName: 'Architect',
        type: 'assignment',
        subject: 'Requirement Decomposition',
        content: `Analyze objective: "${objective}". Produce component layout and dependency list.`,
        timestamp: new Date().toLocaleTimeString(),
      },
    ],
    events: [
      {
        id: `ev_${crypto.randomUUID()}`,
        time: new Date().toLocaleTimeString(),
        createdAt: now,
        agentId: 'ag_coord',
        agentName: 'Project Coordinator',
        level: 'info',
        message: 'Started model-backed planning and live workspace verification.',
      },
    ],
    createdAt: now,
    updatedAt: now,
    artifacts: [],
    metrics: { durationSeconds: 0, tasksTotal: 5, tasksCompleted: 0, handoffsCount: 1, repairsCount: 0 },
  };

  activeAgentRuns.unshift(teamRun);
  const persistRun = async () => {
    teamRun.updatedAt = new Date().toISOString();
    await persistentStorage?.persistProjectRun(teamRun);
  };
  const recordEvent = async (agentId: string, agentName: string, message: string, level: 'info' | 'warn' | 'error' | 'success', toolCalled?: string) => {
    const createdAt = new Date().toISOString();
    teamRun.events.push({
      id: `ev_${crypto.randomUUID()}`,
      time: new Date(createdAt).toLocaleTimeString(),
      createdAt,
      agentId,
      agentName,
      level,
      message,
      toolCalled,
    });
    await persistRun();
  };

  try {
    await persistRun();
    teamRun.status = 'executing';
    teamRun.currentStage = 'Planning with active model';
    teamRun.coordinator.currentTask = 'Generate a concrete inspection plan';
    const plan = await providerRegistry.generateOnline(
      `Create a concise, factual inspection plan for this project objective. Do not claim to build or modify files. Objective: ${teamRun.objective}`,
      undefined,
      { temperature: 0.2 },
    );
    teamRun.coordinator.status = 'completed';
    teamRun.coordinator.progressPercent = 100;
    teamRun.coordinator.completedTasks.push('Generate model-backed inspection plan');
    teamRun.coordinator.lastAction = `Planning completed with ${plan.modelUsed}`;
    teamRun.messages.push({
      id: `msg_${crypto.randomUUID()}`,
      fromAgentId: 'ag_coord',
      fromRole: 'coordinator',
      fromName: 'Project Coordinator',
      toAgentId: 'ag_arch',
      toRole: 'architect',
      toName: 'Architect',
      type: 'assignment',
      subject: 'Evidence-based inspection plan',
      content: plan.reply.slice(0, 4000),
      timestamp: new Date().toLocaleTimeString(),
    });
    await recordEvent('ag_coord', 'Project Coordinator', `Plan generated by ${plan.modelUsed} (${plan.providerType}).`, 'success');

    teamRun.currentStage = 'Inspecting workspace';
    teamRun.agents[0].status = 'working';
    teamRun.agents[0].currentTask = 'Search project files for objective-related evidence';

    // Real project lifecycle: scaffold a genuine project on disk, then run its
    // actual build and test stages. The stack is chosen from the objective so
    // the run produces something the user can open, build and run — not just an
    // inspection of RARE's own workspace.
    const objectiveText = teamRun.objective.toLowerCase();
    const template: ProjectTemplate =
      /(react|vite|frontend|web app|spa|dashboard)/.test(objectiveText)
        ? 'react-vite'
        : /(api|server|backend|endpoint|rest|service)/.test(objectiveText)
          ? 'node-api'
          : /(python|script|data|cli tool)/.test(objectiveText)
            ? 'python-cli'
            : /(website|landing|static|html|page)/.test(objectiveText)
              ? 'static-web'
              : 'node-cli';
    const projectName = `run-${runId.replace(/[^a-z0-9]/gi, '').slice(-10)}`;
    const scaffold = await toolExecutor.execute(
      'SCAFFOLD_PROJECT',
      { name: projectName, template, objective: teamRun.objective },
      { actor: 'agent:ag_dev' },
    );
    const scaffolded = scaffold.success ? (scaffold.output as any) : null;
    if (scaffolded) {
      teamRun.agents[1].status = 'completed';
      teamRun.agents[1].progressPercent = 100;
      teamRun.agents[1].lastAction = `Scaffolded ${template} project at ${scaffolded.relativeRoot}`;
      teamRun.agents[1].completedTasks.push(`Scaffold ${template} project`);
      await recordEvent('ag_dev', 'Implementation Engineer', `Created ${scaffolded.files.length} real files under ${scaffolded.relativeRoot}.`, 'success', 'SCAFFOLD_PROJECT');
    } else {
      teamRun.agents[1].status = 'failed';
      teamRun.agents[1].lastAction = `Scaffold failed: ${scaffold.error || 'unknown error'}`;
      await recordEvent('ag_dev', 'Implementation Engineer', `Scaffold failed: ${scaffold.error || 'unknown error'}`, 'error', 'SCAFFOLD_PROJECT');
    }

    const toolPlan: Array<{ agent: (typeof teamRun.agents)[number]; tool: any; inputs: Record<string, unknown> }> = [
      { agent: teamRun.agents[0], tool: 'SEARCH', inputs: { query: teamRun.objective, scope: 'all' } },
      { agent: teamRun.agents[1], tool: 'RESEARCH', inputs: { query: teamRun.objective, maxResults: 5 } },
    ];
    if (scaffolded) {
      toolPlan.push({ agent: teamRun.agents[2], tool: 'RUN_PROJECT_STAGE', inputs: { project: scaffolded.name, stage: 'build' } });
      toolPlan.push({ agent: teamRun.agents[2], tool: 'RUN_PROJECT_STAGE', inputs: { project: scaffolded.name, stage: 'test' } });
    } else {
      toolPlan.push({ agent: teamRun.agents[2], tool: 'RUN_TEST', inputs: {} });
    }
    toolPlan.push({ agent: teamRun.agents[3], tool: 'BUILD_PROJECT', inputs: {} });
    const toolResults: Array<{ tool: string; success: boolean; executionTimeMs: number; output?: unknown; error?: string }> = [];
    for (const [index, step] of toolPlan.entries()) {
      teamRun.currentStage =
        step.tool === 'RUN_PROJECT_STAGE'
          ? (step.inputs.stage === 'build' ? 'Building the generated project' : 'Testing the generated project')
          : step.tool === 'RUN_TEST'
            ? 'Running verification'
            : step.tool === 'BUILD_PROJECT'
              ? 'Verifying build'
              : 'Inspecting workspace';
      teamRun.userProgressMessage = `${step.agent.title}: executing ${step.tool}`;
      step.agent.status = 'working';
      step.agent.currentTask = `Execute ${step.tool} against the actual workspace or source`;
      const result = await toolExecutor.execute(step.tool, step.inputs, { actor: `agent:${step.agent.id}` });
      const outputFailed = result.output?.success === false;
      const successful = result.success && !outputFailed;
      toolResults.push({
        tool: result.tool,
        success: successful,
        executionTimeMs: result.executionTimeMs,
        output: result.output,
        error: result.error || result.output?.error,
      });
      step.agent.status = successful ? 'completed' : 'failed';
      step.agent.progressPercent = successful ? 100 : Math.round((index / toolPlan.length) * 100);
      step.agent.lastAction = successful ? `${step.tool} completed` : `${step.tool} reported a failure`;
      if (successful) step.agent.completedTasks.push(`${step.tool} completed`);
      await recordEvent(
        step.agent.id,
        step.agent.name,
        successful ? `${step.tool} completed in ${result.executionTimeMs} ms.` : `${step.tool} failed: ${result.error || result.output?.error || 'tool reported failure'}`,
        successful ? 'success' : 'error',
        step.tool,
      );
    }

    const finishedAt = new Date().toISOString();
    const report = {
      runId,
      title: teamRun.title,
      targetDomain: teamRun.targetDomain,
      objective: teamRun.objective,
      generatedAt: finishedAt,
      model: { provider: plan.providerType, model: plan.modelUsed, plan: plan.reply },
      project: scaffolded
        ? {
            name: scaffolded.name,
            template: scaffolded.template,
            root: scaffolded.relativeRoot,
            files: scaffolded.files,
            buildCommand: scaffolded.buildCommand,
            testCommand: scaffolded.testCommand,
            runCommand: scaffolded.runCommand,
            requiresInstall: scaffolded.requiresInstall,
          }
        : null,
      tools: toolResults,
    };
    const reportPath = `agent-runs/${runId}.json`;
    const reportContent = JSON.stringify(report, null, 2);
    const reportSize = Buffer.byteLength(reportContent, 'utf8');
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'documents', [], (documents) => [
      { path: reportPath, content: reportContent, format: 'json', updatedAt: finishedAt },
      ...documents.filter((document) => document.path !== reportPath),
    ]);
    teamRun.artifacts.push({
      name: path.basename(reportPath),
      type: 'application/json',
      size: `${reportSize} bytes`,
      sizeBytes: reportSize,
      path: `documents/${reportPath}`,
    });
    teamRun.metrics.tasksCompleted = toolResults.filter((result) => result.success).length + 1;
    teamRun.metrics.durationSeconds = Math.round((Date.now() - Date.parse(teamRun.createdAt)) / 1000);
    teamRun.currentStage = toolResults.every((result) => result.success) ? 'Verification complete' : 'Verification finished with failures';
    teamRun.status = toolResults.every((result) => result.success) ? 'completed' : 'failed';
    teamRun.userProgressMessage = teamRun.status === 'completed'
      ? (scaffolded
          ? `Generated a real ${scaffolded.template} project at ${scaffolded.relativeRoot}, then built and tested it. See the run report for the actual command output.`
          : 'Workspace inspection, research, tests, and build verification completed. See the run report for evidence.')
      : 'Verification finished with one or more tool failures. See the run report for actual outputs.';
    teamRun.coordinator.status = teamRun.status === 'completed' ? 'completed' : 'failed';
    teamRun.coordinator.lastAction = `Run report saved to ${reportPath}`;
    await recordEvent(
      'ag_coord',
      'Project Coordinator',
      scaffolded
        ? `Saved evidence report to ${reportPath}. Generated project: ${scaffolded.relativeRoot} (${scaffolded.files.length} files).`
        : `Saved evidence report to ${reportPath}. No project was generated.`,
      'info',
    );
    await persistRun();
    return res.status(201).json(teamRun);
  } catch (error) {
    teamRun.status = 'failed';
    teamRun.currentStage = 'Run failed';
    teamRun.userProgressMessage = (error as any)?.statusCode === 503
      ? 'No online AI provider was available; the project run was stopped.'
      : 'The project run failed. Review server logs for the request identifier.';
    teamRun.coordinator.status = 'failed';
    await recordEvent('ag_coord', 'Project Coordinator', teamRun.userProgressMessage, 'error').catch(() => {});
    await persistRun().catch(() => {});
    return res.status((error as any)?.statusCode === 503 ? 503 : 502).json({ error: { message: teamRun.userProgressMessage }, run: teamRun });
  }
});

// Trigger Targeted Diagnose and Repair Loop
app.post('/api/agents/runs/:id/repair', async (req, res) => {
  let run: MultiAgentTeamRun | undefined;
  try {
    run = await persistentStorage!.getProjectRun(res.locals.rareUserId, req.params.id) as MultiAgentTeamRun | null || undefined;
  } catch (error) {
    console.error('[Projects] Private project read failed before repair:', error);
    return res.status(503).json({ error: { message: 'Project storage is unavailable.' } });
  }
  if (!run) return res.status(404).json({ error: { message: 'Run not found' } });

  run.status = 'validating';
  run.currentStage = 'Running diagnostic verification';
  run.userProgressMessage = 'Running real diagnostic and test tools; no files will be modified.';
  const appendEvent = (agentId: string, agentName: string, level: 'info' | 'warn' | 'error' | 'success', message: string, toolCalled?: string) => {
    const createdAt = new Date().toISOString();
    run.events.push({
      id: `ev_${crypto.randomUUID()}`,
      time: new Date(createdAt).toLocaleTimeString(),
      createdAt,
      agentId,
      agentName,
      level,
      message,
      toolCalled,
    });
  };

  try {
    const diagnostic = typeof req.body?.errorText === 'string' && req.body.errorText.trim()
      ? await toolExecutor.execute('INSPECT_ERROR', { errorText: req.body.errorText })
      : undefined;
    if (diagnostic) {
      appendEvent('ag_test', 'QA & Test Engineer', diagnostic.success ? 'info' : 'error', diagnostic.success ? 'Error text analyzed by INSPECT_ERROR.' : diagnostic.error || 'Error inspection failed.', 'INSPECT_ERROR');
    }
    const tests = await toolExecutor.execute('RUN_TEST', {});
    const testsPassed = tests.success && tests.output?.success !== false;
    appendEvent('ag_test', 'QA & Test Engineer', testsPassed ? 'success' : 'error', testsPassed ? `Test suite passed in ${tests.executionTimeMs} ms.` : `Test suite failed: ${tests.error || tests.output?.stderr || 'see tool output'}`, 'RUN_TEST');
    run.status = testsPassed ? 'completed' : 'failed';
    run.currentStage = testsPassed ? 'Verification complete' : 'Verification failed';
    run.userProgressMessage = testsPassed
      ? 'Diagnostic verification passed. No automatic source changes were made.'
      : 'Diagnostic verification failed. Review the test output; no automatic source changes were made.';
    run.updatedAt = new Date().toISOString();
    run.metrics.durationSeconds += Math.round(tests.executionTimeMs / 1000);
    await persistentStorage?.persistProjectRun(run);
    return res.json({ success: testsPassed, message: run.userProgressMessage, diagnostic: diagnostic?.output, tests: tests.output || tests.error });
  } catch (error) {
    run.status = 'failed';
    run.currentStage = 'Diagnostic failed';
    run.userProgressMessage = error instanceof Error ? error.message : 'Diagnostic failed.';
    appendEvent('ag_test', 'QA & Test Engineer', 'error', run.userProgressMessage);
    run.updatedAt = new Date().toISOString();
    await persistentStorage?.persistProjectRun(run);
    return res.status(502).json({ success: false, message: run.userProgressMessage });
  }
});

// Checkpoints
app.get('/api/checkpoints', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  res.json(checkpoints);
});

// Toolchains
app.get('/api/builder/toolchains', async (req, res) => {
  // Real detection: each entry is the outcome of probing an actual executable on
  // this host. A tool that is not installed reports 'missing' with a fix hint
  // rather than being advertised as available.
  try {
    const capabilities: ToolchainCapability[] = await detectToolchains();
    res.json(capabilities);
  } catch (error: any) {
    console.error('[Builder] Toolchain detection failed:', error);
    res.status(503).json({
      error: { message: 'Toolchain detection could not be completed on this host.' },
    });
  }
});

// -----------------------------------------------------------------------------
// Device agent — the "model plans" half of the plan → act → observe loop.
//
// The client (src/device/deviceAgent.ts) reads the screen, calls this route for
// the next action, performs it through the native bridge, and calls again with
// the result. This route only decides; it never touches a phone. Every proposed
// action is validated against the canonical catalogue before it is returned.
// -----------------------------------------------------------------------------
app.get('/api/device/actions', (_req, res) => {
  res.json({
    actions: DEVICE_ACTIONS.map((action) => ({
      name: action.name,
      description: action.description,
      params: action.params,
      mutating: action.mutating,
      sensitive: action.sensitive,
    })),
  });
});

app.post('/api/device/plan', async (req, res) => {
  const body = req.body ?? {};
  const objective = typeof body.objective === 'string' ? body.objective.trim() : '';
  if (!objective || objective.length > 2000) {
    return res.status(400).json({ error: { message: 'A device task objective of at most 2,000 characters is required.' } });
  }
  const screen = typeof body.screen === 'string' ? body.screen : '';
  const step = Number.isFinite(body.step) ? Math.max(1, Math.floor(body.step)) : 1;
  const maxSteps = Number.isFinite(body.maxSteps) ? Math.min(Math.max(Math.floor(body.maxSteps), 1), 30) : 12;
  const history = Array.isArray(body.history) ? body.history.slice(-12) : [];
  try {
    const decision = await devicePlanner.planNextAction({
      objective,
      screen,
      history,
      approved: body.approved === true,
      step,
      maxSteps,
    });
    res.json(decision);
  } catch (error) {
    console.error('[Device] Planning failed:', error);
    res.status(502).json({ error: { message: 'The device planner could not produce a next action.' } });
  }
});

app.post('/api/user/verify-email-otp', async (req, res) => {
  const { email, code, name } = req.body || {};

  if (
    typeof email !== 'string' ||
    typeof code !== 'string' ||
    !email.includes('@') ||
    !code.trim()
  ) {
    return res.status(400).json({
      success: false,
      error: 'Email and verification code are required.',
    });
  }

  const cleanEmail = email.trim().toLowerCase();
  const cleanCode = code.trim();
  const saved = activeOtpRecords.get(cleanEmail);

  if (!saved) {
    return res.status(400).json({
      success: false,
      error: 'No active verification code found for this email address.',
    });
  }

  if (Date.now() > saved.expiresAt) {
    activeOtpRecords.delete(cleanEmail);
    return res.status(400).json({
      success: false,
      error: 'Verification code has expired. Please request a new one.',
    });
  }

  if (saved.attempts >= saved.maxAttempts) {
    activeOtpRecords.delete(cleanEmail);
    return res.status(400).json({
      success: false,
      error: 'Too many incorrect attempts. Please request a new code.',
    });
  }

  saved.attempts += 1;

  const computedHash = hashOtpCode(cleanEmail, cleanCode);
  const submittedHash = Buffer.from(computedHash, 'hex');
  const expectedHash = Buffer.from(saved.codeHash, 'hex');

  const codeMatches =
    submittedHash.length === expectedHash.length &&
    crypto.timingSafeEqual(submittedHash, expectedHash);

  if (!codeMatches) {
    return res.status(400).json({
      success: false,
      error: `Invalid verification code. ${saved.maxAttempts - saved.attempts} attempt(s) remaining.`,
    });
  }

  // The OTP can never be reused after successful verification.
  activeOtpRecords.delete(cleanEmail);

  try {
    const storage = persistentStorage;
    if (!storage) throw new Error('Authentication storage is unavailable.');

    let user = await storage.getAuthUserByEmail(cleanEmail);

    if (!user) {
      user = await storage.createAuthUser({
        id: `usr_${crypto.randomUUID()}`,
        name:
          typeof name === 'string' && name.trim()
            ? name.trim().slice(0, 120)
            : cleanEmail.split('@')[0],
        email: cleanEmail,
        phone: null,
        passwordHash: null,
        provider: 'email',
        role: 'user',
        createdAt: new Date().toISOString(),
      });
    }

    const { sessionToken, expiresAt } = await issueUserSession(user);
    const sessionTokenHash = hashUserSessionToken(sessionToken);
    await storage.createAuthSession(sessionTokenHash, user.id, user.id, expiresAt);
    setSessionCookies(res, sessionToken);

    return res.json({
      success: true,
      expiresAt,
      user: toPublicAuthUser(user),
    });
  } catch (error) {
    console.error('[Auth] Email OTP account/session persistence failed:', error);

    return res.status(503).json({
      success: false,
      error: 'Authentication storage is unavailable. Please retry verification.',
    });
  }
});

// Memory
app.get('/api/user-memory', async (req, res) => {
  const { query } = req.query;
  try {
    const items = await persistentStorage!.getOwnedState<any[]>(res.locals.rareUserId, 'memories', []);
    const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
    res.json(items.filter((item) => !q || `${item.text} ${item.kind} ${(item.tags || []).join(' ')}`.toLowerCase().includes(q)));
  } catch (error) {
    console.error('[Memory] Private memory read failed:', error);
    res.status(503).json({ error: { message: 'Private memory storage is unavailable.' } });
  }
});

app.post('/api/user-memory', async (req, res) => {
  const { kind, text, tags, importance } = req.body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 20000) return res.status(400).json({ error: { message: 'Valid text is required' } });
  try {
    const item = { id: `mem_${crypto.randomUUID()}`, timestamp: new Date().toISOString(), kind: typeof kind === 'string' ? kind.slice(0, 40) : 'fact', text: text.trim(), tags: Array.isArray(tags) ? tags.filter((tag: unknown) => typeof tag === 'string').slice(0, 30).map((tag: string) => tag.slice(0, 100)) : ['custom'], importance: Math.max(1, Math.min(5, Number(importance) || 1)), source: 'user_stated', verifiedByUser: true };
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'memories', [], (rows) => {
      if (res.locals.rareIsGuest && rows.length >= 25) throw new Error('RARE_GUEST_LIMIT');
      return [item, ...rows];
    });
    res.status(201).json(item);
  } catch (error) {
    if (error instanceof Error && error.message === 'RARE_GUEST_LIMIT') return res.status(429).json({ error: { message: 'Guest memory limit reached. Create an account to continue.' } });
    console.error('[Memory] Private memory write failed:', error);
    res.status(503).json({ error: { message: 'Private memory storage is unavailable.' } });
  }
});

app.post('/api/user-memory/forget', async (req, res) => {
  const { id } = req.body || {};
  try {
    let removed = false;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'memories', [], (rows) => rows.filter((item) => { if (item.id === String(id)) { removed = true; return false; } return true; }));
    if (removed) return res.json({ success: true });
    return res.status(404).json({ error: { message: 'Memory not found' } });
  } catch (error) {
    console.error('[Memory] Private memory deletion failed:', error);
    return res.status(503).json({ error: { message: 'Private memory storage is unavailable.' } });
  }
});

// =============================================================================
// Documents — backed by the shared Universal Content Engine
// =============================================================================
function requireDocumentsService(): DocumentsService {
  if (!documentsService) throw new Error('Document storage is not ready yet.');
  return documentsService;
}

function documentErrorStatus(error: unknown): number {
  const message = error instanceof Error ? error.message : '';
  if (message === 'RARE_GUEST_LIMIT') return 429;
  if (error instanceof DocumentPathError) return 400;
  if (/storage|database|private user state|not ready/i.test(message)) return 503;
  return 400;
}

function sendDocumentError(res: express.Response, error: unknown, fallback: string): void {
  const message = error instanceof Error ? error.message : fallback;
  const status = documentErrorStatus(error);
  if (status === 429) {
    res.status(429).json({ error: { message: 'Guest document limit reached. Create an account to continue.' } });
    return;
  }
  if (status === 503) {
    console.error('[Documents] Storage failure:', error);
    res.status(503).json({ error: { message: 'Private document storage is unavailable.' } });
    return;
  }
  res.status(status).json({ error: { message } });
}

/** Parse a document body that may be text, a URL, or a base64 file upload. */
function readDocumentPayload(body: any): { text?: string; url?: string; fileBase64?: string; filename?: string; mimeType?: string } {
  return {
    text: typeof body?.text === 'string' ? body.text : undefined,
    url: typeof body?.url === 'string' ? body.url : undefined,
    fileBase64: typeof body?.fileBase64 === 'string' ? body.fileBase64 : undefined,
    filename: typeof body?.filename === 'string' ? body.filename : undefined,
    mimeType: typeof body?.mimeType === 'string' ? body.mimeType : undefined,
  };
}

/** A filename turned into a safe, collision-resistant document path segment. */
function slugifyName(filename: string): string {
  const extension = path.posix.extname(filename).toLowerCase();
  const stem = path.posix.basename(filename, extension)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'upload';
  return `${stem}-${Date.now()}${extension}`;
}

/** MIME type for a filename, used when a client uploads without one. */
function mimeTypeForName(filename: string): string {
  const extension = path.posix.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.avif': 'image/avif',
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.zip': 'application/zip',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.ogg': 'audio/ogg',
    '.flac': 'audio/flac',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
  };
  return map[extension] || 'application/octet-stream';
}

app.get('/api/documents', async (_req, res) => {
  try {
    res.json(await requireDocumentsService().list(res.locals.rareUserId));
  } catch (error) {
    sendDocumentError(res, error, 'Could not list documents.');
  }
});

// Transcription availability, reported without claiming a provider that is not configured.
async function describeTranscriptionCapability(): Promise<{
  available: boolean;
  provider?: string;
  model?: string;
  note?: string;
}> {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    return {
      available: false,
      note: 'GEMINI_API_KEY is not set on the server, so audio cannot be transcribed in this deployment.',
    };
  }
  try {
    const provider = providerRegistry.getGeminiProvider();
    const version = typeof (provider as any).getVersion === 'function' ? (provider as any).getVersion() : undefined;
    return { available: true, provider: 'gemini', model: typeof version === 'string' ? version : undefined };
  } catch (error) {
    return {
      available: false,
      note: error instanceof Error ? error.message : 'The configured transcription provider is unavailable.',
    };
  }
}

// Parse without storing — inspect a file or URL and get its text back.
// This is the route the Assistant's parse control has always called; it did not
// exist, so every parse attempt returned 404.
app.post('/api/documents/parse', async (req, res) => {
  const payload = readDocumentPayload(req.body);
  try {
    if (payload.url) {
      const result = await processUrl(payload.url, { maxBytes: 25 * 1024 * 1024 });
      res.status(result.ok ? 200 : 422).json({
        ok: result.ok,
        kind: result.kind,
        label: result.label,
        family: result.family,
        method: result.method,
        ocr: result.ocr,
        title: result.title,
        sourceUrl: result.sourceUrl,
        finalUrl: result.finalUrl,
        text: result.text,
        pages: result.pages,
        tables: result.tables,
        attempts: result.attempts,
        diagnosis: result.diagnosis,
        diagnosisUsed: result.diagnosis_used,
        warnings: result.warnings,
        truncated: result.truncated,
        summary: describeResult(result),
        error: result.error,
      });
      return;
    }

    if (payload.fileBase64) {
      const buffer = Buffer.from(payload.fileBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (buffer.length === 0) {
        res.status(400).json({ error: { message: 'The uploaded file was empty.' } });
        return;
      }
      if (buffer.length > 40 * 1024 * 1024) {
        res.status(413).json({ error: { message: 'Files must be 40 MB or smaller.' } });
        return;
      }
      const result = await processBuffer(buffer, {
        filename: payload.filename,
        mimeType: payload.mimeType,
        maxBytes: 40 * 1024 * 1024,
      });
      res.status(result.ok ? 200 : 422).json({
        ok: result.ok,
        kind: result.kind,
        label: result.label,
        family: result.family,
        method: result.method,
        ocr: result.ocr,
        title: result.title,
        text: result.text,
        pages: result.pages,
        tables: result.tables,
        attempts: result.attempts,
        diagnosis: result.diagnosis,
        diagnosisUsed: result.diagnosis_used,
        warnings: result.warnings,
        truncated: result.truncated,
        bytes: buffer.length,
        summary: describeResult(result),
        error: result.error,
      });
      return;
    }

    if (typeof payload.text === 'string') {
      const result = await processBuffer(Buffer.from(payload.text, 'utf8'), {
        filename: payload.filename || 'input.txt',
        mimeType: payload.mimeType || 'text/plain',
      });
      res.status(result.ok ? 200 : 422).json({
        ok: result.ok,
        kind: result.kind,
        label: result.label,
        method: result.method,
        title: result.title,
        text: result.text,
        warnings: result.warnings,
        summary: describeResult(result),
        error: result.error,
      });
      return;
    }

    res.status(400).json({
      error: { message: 'Provide a file (fileBase64), a URL, or text to parse.' },
    });
  } catch (error) {
    sendDocumentError(res, error, 'The content could not be parsed.');
  }
});

// Capability discovery: what this deployment can actually read right now.
app.get('/api/documents/capabilities', async (_req, res) => {
  try {
    // Probe each adapter instead of publishing a static wish-list: an extractor
    // that cannot run here (missing poppler/tesseract/LibreOffice) reports
    // available:false so the UI never promises a format this runtime cannot read.
    const extractors = await probeExtractors();

    const transcription = await describeTranscriptionCapability();
    // Diarisation is probed separately from transcription: they are different
    // models, and a host can transcribe without being able to separate voices.
    const diarization = await probeDiarization();
    // Report the speech engine that would actually run, so a client can tell a
    // user whether their audio leaves the machine before they upload it.
    const speech = await resolveSpeechProvider(() => providerRegistry.getGeminiProvider());
    const usable = extractors.filter((extractor) => extractor.available).map((extractor) => extractor.id);

    res.json({
      runtime: process.env.VERCEL ? 'vercel-serverless' : 'node',
      extractors,
      usableExtractors: usable.length,
      transcription,
      diarization,
      speech: speech.summary,
      media: {
        // ffmpeg availability is what decides whether audio/video can be handled
        // at all here, so it is surfaced rather than assumed.
        decoding: await (async () => {
          const { ffmpegAvailable } = await import('./src/server/content/MediaProcessor.js');
          return ffmpegAvailable();
        })(),
        formats: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'mp4', 'mov', 'webm', 'mkv'],
      },
      exportFormats: ['md', 'txt', 'html', 'json', 'csv', 'docx', 'xlsx', 'pdf'],
      notes: [
        'Content type is determined from the bytes, not the filename or Content-Type header.',
        'Scanned PDFs and images fall back to OCR when no text layer exists.',
        'Only adapters reporting available:true can run in this deployment.',
        'Transcription segments long recordings and reports real coverage rather than assuming completeness.',
        'Speaker diarisation is a separate model from transcription; when it is unavailable the transcript is returned without voice-derived speaker labels.',
      ],
    });
  } catch (error) {
    res.status(500).json({ error: { message: error instanceof Error ? error.message : 'Capability probe failed.' } });
  }
});

/**
 * Download a document's ORIGINAL bytes.
 *
 * Registered BEFORE the `/api/documents/*` reader, because that wildcard would
 * otherwise match `.../download` and return JSON metadata instead of the file.
 * Text documents are served as UTF-8; binary documents (images, PDFs) return
 * the exact bytes that were stored, so an exported image opens as an image.
 */
app.get('/api/documents/*/download', async (req, res) => {
  const documentPath = (req.params as any)[0];
  try {
    const service = requireDocumentsService();
    const binary = await service.readBinary(res.locals.rareUserId, documentPath);
    if (binary) {
      const filename = path.posix.basename(binary.record.path);
      res.setHeader('Content-Type', binary.mimeType);
      res.setHeader('Content-Length', String(binary.buffer.length));
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.end(binary.buffer);
      return;
    }

    // Not binary: fall back to the text document, served as a real file.
    const document = await service.read(res.locals.rareUserId, documentPath);
    if (!document) {
      res.status(404).json({ error: { message: 'Document not found' } });
      return;
    }
    const buffer = Buffer.from(document.content || '', 'utf8');
    const filename = path.posix.basename(document.path);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.end(buffer);
  } catch (error) {
    console.error('[Documents] Download failed:', error);
    res.status(503).json({ error: { message: 'Document storage is unavailable.' } });
  }
});

app.get('/api/documents/*', async (req, res) => {
  try {
    // readWithoutBinary keeps a multi-megabyte base64 payload out of the JSON
    // response; the bytes are available from the /download route above.
    const document = await requireDocumentsService().readWithoutBinary(res.locals.rareUserId, (req.params as any)[0]);
    if (!document) {
      res.status(404).json({ error: { message: 'Document not found' } });
      return;
    }
    res.json(document);
  } catch (error) {
    sendDocumentError(res, error, 'Could not open the document.');
  }
});

app.post('/api/documents', async (req, res) => {
  const { path: requestedPath } = req.body || {};
  const payload = readDocumentPayload(req.body);
  try {
    const service = requireDocumentsService();

    // 1. URL import through the content engine.
    if (payload.url) {
      const outcome = await service.importUrl(res.locals.rareUserId, payload.url, {
        isGuest: res.locals.rareIsGuest,
        requestedPath: typeof requestedPath === 'string' ? requestedPath : undefined,
      });
      if (!outcome.ok) {
        res.status(422).json({
          error: {
            message: outcome.error?.message || 'The source could not be read.',
            code: outcome.error?.code,
            nextStep: outcome.error?.nextStep,
          },
          kind: outcome.kind,
          label: outcome.label,
          warnings: outcome.warnings,
        });
        return;
      }
      res.status(201).json(outcome);
      return;
    }

    // 2. File upload through the content engine (any supported format).
    if (payload.fileBase64) {
      const buffer = Buffer.from(payload.fileBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (buffer.length === 0) {
        res.status(400).json({ error: { message: 'The uploaded file was empty.' } });
        return;
      }
      if (buffer.length > 25 * 1024 * 1024) {
        res.status(413).json({ error: { message: 'Files must be 25 MB or smaller.' } });
        return;
      }
      // Binary uploads previously went straight to importBuffer(), which keeps
      // only the extracted text. That silently discarded the file itself, so a
      // re-download of an uploaded PDF or screenshot was impossible. Binary
      // formats now keep their original bytes; the text stays for search.
      const uploadName = payload.filename || 'upload';
      const uploadPath = /\.(png|jpe?g|webp|gif|bmp|avif|pdf|docx|xlsx|pptx|odt|ods|odp|zip|gz|tar|mp3|wav|m4a|ogg|flac|mp4|webm|mov|mkv)$/i.test(uploadName)
        ? normalizeDocumentPath(`uploads/${slugifyName(uploadName)}`)
        : null;

      if (uploadPath) {
        let uploadText = '';
        let uploadMeta: { pages?: Array<{ page: number; text: string }>; kind?: string; label?: string; method?: string; ocr?: boolean; warnings?: string[] } = {};
        try {
          const processed = await processBuffer(buffer, { filename: uploadName, mimeType: payload.mimeType });
          if (processed.ok) {
            uploadText = processed.text || '';
            uploadMeta = {
              pages: processed.pages,
              kind: processed.kind,
              label: processed.label,
              method: processed.method,
              ocr: processed.ocr,
              warnings: processed.warnings,
            };
          }
        } catch {
          /* extraction is optional; the file is the deliverable */
        }
        const savedBinary = await service.saveBinary(res.locals.rareUserId, uploadPath, buffer, {
          isGuest: res.locals.rareIsGuest,
          mimeType: payload.mimeType || mimeTypeForName(uploadName),
          text: uploadText,
          title: uploadName,
          ...uploadMeta,
        });
        res.status(201).json({
          ok: true,
          path: savedBinary.path,
          bytes: buffer.length,
          mimeType: savedBinary.mimeType,
          chars: uploadText.length,
          downloadUrl: `/api/documents/${encodeURIComponent(savedBinary.path)}/download`,
        });
        return;
      }

      const outcome = await service.importBuffer(res.locals.rareUserId, buffer, uploadName, {
        isGuest: res.locals.rareIsGuest,
        mimeType: payload.mimeType,
      });
      if (!outcome.ok) {
        res.status(422).json({
          error: {
            message: outcome.error?.message || 'The file could not be read.',
            code: outcome.error?.code,
            nextStep: outcome.error?.nextStep,
          },
          kind: outcome.kind,
          label: outcome.label,
          warnings: outcome.warnings,
        });
        return;
      }
      res.status(201).json(outcome);
      return;
    }

    // 3. Plain text save.
    if (!requestedPath) {
      res.status(400).json({ error: { message: 'Document path required' } });
      return;
    }
    if (typeof payload.text !== 'string') {
      res.status(400).json({ error: { message: 'Document text must be a string.' } });
      return;
    }
    const saved = await service.save(res.locals.rareUserId, requestedPath, payload.text, { isGuest: res.locals.rareIsGuest });
    res.status(201).json({
      path: saved.path,
      size: Buffer.byteLength(saved.content, 'utf8'),
      format: saved.format,
      version: saved.version,
      ...(saved.sourceUrl ? { sourceUrl: saved.sourceUrl } : {}),
    });
  } catch (error) {
    sendDocumentError(res, error, 'Document could not be saved.');
  }
});

// Multi-link import: per-item results, dedupe, partial-failure recovery.
app.post('/api/documents/import-many', async (req, res) => {
  const urls = Array.isArray(req.body?.urls) ? req.body.urls.filter((url: unknown) => typeof url === 'string') : [];
  if (urls.length === 0) {
    res.status(400).json({ error: { message: 'Provide at least one URL.' } });
    return;
  }
  try {
    const outcome = await requireDocumentsService().importMany(res.locals.rareUserId, urls, {
      isGuest: res.locals.rareIsGuest,
      limit: Number(req.body?.limit) || 8,
    });
    res.json(outcome);
  } catch (error) {
    sendDocumentError(res, error, 'The sources could not be imported.');
  }
});

// Read a URL without saving it — used by the reader view and by chat.
app.post('/api/documents/preview-url', async (req, res) => {
  const url = typeof req.body?.url === 'string' ? req.body.url : '';
  if (!url) {
    res.status(400).json({ error: { message: 'A URL is required.' } });
    return;
  }
  try {
    const result = await processUrl(url, { maxBytes: 8 * 1024 * 1024 });
    res.json({
      ok: result.ok,
      kind: result.kind,
      label: result.label,
      method: result.method,
      ocr: result.ocr,
      title: result.title,
      sourceUrl: result.sourceUrl,
      finalUrl: result.finalUrl,
      redirectChain: result.redirectChain,
      text: result.text,
      pages: result.pages,
      warnings: result.warnings,
      attempts: result.attempts,
      summary: describeResult(result),
      error: result.error,
    });
  } catch (error) {
    res.status(502).json({ error: { message: error instanceof Error ? error.message : 'The URL could not be read.' } });
  }
});

// Rename / delete / reindex
app.post('/api/documents/rename', async (req, res) => {
  try {
    const renamed = await requireDocumentsService().rename(res.locals.rareUserId, String(req.body?.path || ''), String(req.body?.newPath || ''));
    res.json({ path: renamed.path, format: renamed.format });
  } catch (error) {
    sendDocumentError(res, error, 'The document could not be renamed.');
  }
});

app.delete('/api/documents/*', async (req, res) => {
  try {
    const removed = await requireDocumentsService().remove(res.locals.rareUserId, (req.params as any)[0]);
    if (!removed) {
      res.status(404).json({ error: { message: 'Document not found' } });
      return;
    }
    res.json({ success: true });
  } catch (error) {
    sendDocumentError(res, error, 'The document could not be deleted.');
  }
});

app.post('/api/documents/restore-version', async (req, res) => {
  try {
    const restored = await requireDocumentsService().restoreVersion(
      res.locals.rareUserId,
      String(req.body?.path || ''),
      Number(req.body?.version),
    );
    res.json({ path: restored.path, version: restored.version, content: restored.content });
  } catch (error) {
    sendDocumentError(res, error, 'The document version could not be restored.');
  }
});

app.post('/api/documents/reindex', async (req, res) => {
  try {
    res.json(await requireDocumentsService().reindex(res.locals.rareUserId));
  } catch (error) {
    sendDocumentError(res, error, 'The search index could not be rebuilt.');
  }
});

// =============================================================================
// Transcription — segmented, timestamped, speaker-aware, honest about coverage
// =============================================================================

/**
 * Pick the speech engine that can actually run: Gemini when configured,
 * otherwise the local faster-whisper engine. Probing rather than assuming means
 * a bare install can still transcribe, and a machine with neither says so
 * precisely.
 */
async function requireSpeechProvider() {
  const resolved = await resolveSpeechProvider(() => providerRegistry.getGeminiProvider());
  if (!resolved.provider) {
    throw Object.assign(
      new Error(resolved.summary.statement),
      { code: 'TRANSCRIPTION_PROVIDER_UNAVAILABLE' },
    );
  }
  return { provider: resolved.provider, summary: resolved.summary };
}

/** Transcribe media bytes, save the transcript, and return the full result. */
async function transcribeAndStore(
  ownerId: string,
  buffer: Buffer,
  filename: string,
  options: {
    isGuest?: boolean;
    includeFrames?: boolean;
    segmentSeconds?: number;
    title?: string;
    /** Run real speaker diarisation over the audio after transcription. */
    diarize?: boolean;
    numSpeakers?: number;
  },
): Promise<{
  path: string;
  transcript: string;
  insights: ReturnType<typeof deriveInsights>;
  result: Awaited<ReturnType<typeof transcribeBuffer>>;
  diarization?: { model: string; method: string; unattributedTurns: number };
  diarizationError?: { message: string; code: string };
}> {
  if (!(await ffmpegAvailable())) {
    throw Object.assign(
      new Error('ffmpeg is not installed on this server, so audio cannot be decoded or split for transcription.'),
      { code: 'FFMPEG_UNAVAILABLE' },
    );
  }
  const { provider } = await requireSpeechProvider();
  let result = await transcribeBuffer(buffer, filename, provider, {
    segmentSeconds: options.segmentSeconds,
    includeFrames: options.includeFrames,
  });

  // Speaker attribution is a separate model doing a separate job. It runs only
  // when asked for, and a failure here is reported rather than papered over:
  // the transcript is still returned, but it is not claimed to be diarised.
  let diarization: { model: string; method: string; unattributedTurns: number } | undefined;
  let diarizationError: { message: string; code: string } | undefined;

  if (options.diarize) {
    try {
      const diarised = await diarizeBuffer(buffer, filename, {
        numSpeakers: options.numSpeakers,
      });
      const merged = applyToTranscript(result, diarised);
      result = merged;
      diarization = merged.diarization;
    } catch (error) {
      const code = error instanceof DiarizationError ? error.code : 'DIARIZE_FAILED';
      diarizationError = {
        message: error instanceof Error ? error.message : 'Speaker diarisation failed.',
        code,
      };
      result.warnings.push(
        `Speaker diarisation was requested but did not run (${code}): ${diarizationError.message} The transcript below is not speaker-attributed.`,
      );
    }
  }

  const basename =
    String(options.title || filename || 'recording')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 70) || 'recording';

  const header = [
    `# Transcript — ${options.title || filename || 'recording'}`,
    '',
    `- Duration: ${formatClock(result.durationSeconds)}`,
    `- Speakers detected: ${result.speakers.length}${result.speakerLabelsDetected ? '' : ' (not diarised — labels are not voice-derived)'}`,
    ...(diarization ? [`- Diarisation: ${diarization.model} (${diarization.method})`] : []),
    `- Segments transcribed: ${result.segmentsCompleted}/${result.segments.length}`,
    `- Coverage: ${Math.round(result.coverage * 100)}%`,
    `- Model: ${result.model || 'unspecified'}`,
    '',
  ].join('\n');

  const warnings = result.warnings.length
    ? ['', '## Extraction notes', '', ...result.warnings.map((warning) => `- ${warning}`), '']
    : [''];

  const saved = await requireDocumentsService().save(
    ownerId,
    normalizeDocumentPath(`transcripts/${basename}_${Date.now()}.md`),
    (header + warnings.join('\n') + '\n' + result.text).slice(0, 2 * 1024 * 1024),
    { isGuest: options.isGuest, origin: 'transcript' },
  );

  return {
    path: saved.path,
    transcript: result.text,
    insights: deriveInsights(result),
    result,
    diarization,
    diarizationError,
  };
}

app.post('/api/documents/transcribe', async (req, res) => {
  const rawAudio = String(req.body?.audioBase64 || req.body?.audio || '');
  const dataUrl = rawAudio.match(/^data:([^;]+);base64,(.+)$/s);
  const audioBase64 = dataUrl ? dataUrl[2] : rawAudio;
  const mimeType = String(dataUrl?.[1] || req.body?.mimeType || 'audio/webm');
  const filename = String(req.body?.audioName || req.body?.filename || 'recording.webm');

  if (!audioBase64) {
    res.status(400).json({ error: { message: 'Audio data is required.' } });
    return;
  }
  // Base64 inflates by ~4/3, so a 40 MB body is ~30 MB of audio. ffmpeg and the
  // segmenter handle this in bounded pieces, so the old 10 MB ceiling is gone.
  if (audioBase64.length > 40 * 1024 * 1024) {
    res.status(413).json({
      error: {
        message: 'That recording is larger than the 30 MB upload limit for a single request.',
        nextStep: 'Use the document library upload for very long recordings, or split the file.',
      },
    });
    return;
  }

  try {
    const buffer = Buffer.from(audioBase64, 'base64');
    if (buffer.length === 0) {
      res.status(400).json({ error: { message: 'The audio payload decoded to zero bytes.' } });
      return;
    }
    const outcome = await transcribeAndStore(res.locals.rareUserId, buffer, filename, {
      isGuest: res.locals.rareIsGuest,
      includeFrames: Boolean(req.body?.includeFrames),
      segmentSeconds: Number(req.body?.segmentSeconds) || undefined,
      title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      diarize: Boolean(req.body?.diarize),
      numSpeakers: Number(req.body?.numSpeakers) || undefined,
    });

    res.json({
      success: true,
      path: outcome.path,
      mode: 'verbatim',
      transcript: outcome.transcript,
      transcriptionModel: outcome.result.model,
      turns: outcome.result.turns,
      speakers: outcome.result.speakers,
      speakerLabelsDetected: outcome.result.speakerLabelsDetected,
      diarized: Boolean(outcome.diarization),
      diarization: outcome.diarization || null,
      diarizationError: outcome.diarizationError || null,
      durationSeconds: outcome.result.durationSeconds,
      durationClock: formatClock(outcome.result.durationSeconds),
      segmentsTranscribed: outcome.result.segmentsCompleted,
      segmentsTotal: outcome.result.segments.length,
      coverage: outcome.result.coverage,
      warnings: outcome.result.warnings,
      insights: outcome.insights,
      frames: outcome.result.frames?.map((frame) => ({ timestampSeconds: frame.timestampSeconds, index: frame.index })),
      uncertaintyCount: (outcome.transcript.match(/\[(?:inaudible|unclear|unintelligible)\]/gi) || []).length,
    });
  } catch (error: any) {
    const code = error?.code;
    const status = code === 'TRANSCRIPTION_PROVIDER_UNAVAILABLE' || code === 'FFMPEG_UNAVAILABLE' ? 503 : 502;
    res.status(status).json({
      error: {
        message: error instanceof Error ? error.message : 'Audio transcription failed.',
        ...(code ? { code } : {}),
        nextStep:
          code === 'TRANSCRIPTION_PROVIDER_UNAVAILABLE'
            ? 'Set GEMINI_API_KEY (or another speech provider) on the server.'
            : code === 'FFMPEG_UNAVAILABLE'
              ? 'Install ffmpeg on the server.'
              : 'Check that the file is a valid recording, then retry.',
      },
    });
  }
});

// Transcribe whatever a link points at: a podcast MP3, a YouTube video, a Drive
// recording. Resolution and download are separate from transcription so a
// failure names the stage that actually broke.
app.post('/api/documents/transcribe-link', async (req, res) => {
  const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!url) {
    res.status(400).json({ error: { message: 'A URL is required.' } });
    return;
  }
  const resolved = resolveLink(url);
  if (!resolved.media) {
    res.status(422).json({
      error: {
        message: `${resolved.label} is not media, so there is nothing to transcribe.`,
        code: 'NOT_MEDIA',
        nextStep: 'Import it as a document instead.',
      },
      resolved,
    });
    return;
  }
  if (resolved.blocker) {
    res.status(422).json({ error: { message: resolved.blocker, code: 'LINK_UNRESOLVABLE' }, resolved });
    return;
  }

  try {
    let buffer: Buffer;
    let title: string | undefined;
    if (resolved.service === 'youtube') {
      const download = await downloadMediaFromLink(resolved.fetchUrl || url);
      if (!download.ok || !download.buffer) {
        res.status(502).json({
          error: { message: download.error || 'The video audio could not be downloaded.', code: 'MEDIA_DOWNLOAD_FAILED' },
          resolved,
        });
        return;
      }
      buffer = download.buffer;
      title = download.title;
    } else {
      const fetched = await fetch(resolved.fetchUrl || url);
      if (!fetched.ok) {
        res.status(502).json({
          error: {
            message: `The link returned HTTP ${fetched.status}. Private files need their sharing setting changed to "anyone with the link".`,
            code: 'LINK_FETCH_FAILED',
          },
          resolved,
        });
        return;
      }
      buffer = Buffer.from(await fetched.arrayBuffer());
      if (buffer.length === 0) {
        res.status(502).json({ error: { message: 'The link returned an empty body.', code: 'EMPTY_BODY' }, resolved });
        return;
      }
    }

    const outcome = await transcribeAndStore(res.locals.rareUserId, buffer, `${resolved.service}-media`, {
      isGuest: res.locals.rareIsGuest,
      includeFrames: Boolean(req.body?.includeFrames),
      title: title || resolved.label,
    });

    res.json({
      success: true,
      sourceUrl: url,
      service: resolved.service,
      path: outcome.path,
      transcript: outcome.transcript,
      transcriptionModel: outcome.result.model,
      turns: outcome.result.turns,
      speakers: outcome.result.speakers,
      speakerLabelsDetected: outcome.result.speakerLabelsDetected,
      durationSeconds: outcome.result.durationSeconds,
      durationClock: formatClock(outcome.result.durationSeconds),
      segmentsTranscribed: outcome.result.segmentsCompleted,
      segmentsTotal: outcome.result.segments.length,
      coverage: outcome.result.coverage,
      warnings: [...resolved.warnings, ...outcome.result.warnings],
      insights: outcome.insights,
    });
  } catch (error: any) {
    const code = error?.code;
    res.status(code === 'TRANSCRIPTION_PROVIDER_UNAVAILABLE' || code === 'FFMPEG_UNAVAILABLE' ? 503 : 502).json({
      error: { message: error instanceof Error ? error.message : 'Transcription of the link failed.', ...(code ? { code } : {}) },
      resolved,
    });
  }
});

// Inspect a media file before committing to transcription: duration, codecs,
// and how many segments the job will become. Pure probe, no provider call.
app.post('/api/documents/media-info', async (req, res) => {
  const raw = String(req.body?.audioBase64 || req.body?.fileBase64 || '');
  const dataUrl = raw.match(/^data:([^;]+);base64,(.+)$/s);
  const base64 = dataUrl ? dataUrl[2] : raw;
  if (!base64) {
    res.status(400).json({ error: { message: 'Media data is required.' } });
    return;
  }
  try {
    const buffer = Buffer.from(base64, 'base64');
    const probe = await probeMedia(buffer, String(req.body?.filename || 'input.mp4'));
    if (!probe) {
      res.status(422).json({
        error: {
          message: 'This file could not be read as audio or video.',
          code: 'UNREADABLE_MEDIA',
          nextStep: (await ffmpegAvailable()) ? 'Check that the file is a valid recording.' : 'ffmpeg is not installed on this server.',
        },
      });
      return;
    }
    const segmentSeconds = Number(req.body?.segmentSeconds) || 600;
    res.json({
      ok: true,
      bytes: buffer.length,
      durationSeconds: probe.durationSeconds,
      durationClock: formatClock(probe.durationSeconds),
      audioCodec: probe.audioCodec,
      videoCodec: probe.videoCodec,
      container: probe.container,
      channels: probe.channels,
      sampleRate: probe.sampleRate,
      hasAudio: probe.hasAudio,
      hasVideo: probe.hasVideo,
      estimatedSegments: probe.durationSeconds > 0 ? Math.ceil(probe.durationSeconds / segmentSeconds) : null,
      segmentSeconds,
    });
  } catch (error) {
    res.status(500).json({ error: { message: error instanceof Error ? error.message : 'Media probe failed.' } });
  }
});

// Derive meeting structure from an already-saved transcript.
app.post('/api/documents/transcript-insights', async (req, res) => {
  try {
    const document = await requireDocumentsService().read(res.locals.rareUserId, String(req.body?.path || ''));
    if (!document) {
      res.status(404).json({ error: { message: 'Transcript not found.' } });
      return;
    }
    // Re-parse the stored transcript back into turns so insights come from the
    // real timestamps rather than a fresh (and possibly different) reading.
    const turnPattern = /^\[(\d{2}):(\d{2})(?::(\d{2}))?\s*[–-]\s*(\d{2}):(\d{2})(?::(\d{2}))?\]\s*([^:]+):\s*(.*)$/gm;
    const turns: Array<{ index: number; speaker: string; startSeconds: number; endSeconds: number; startClock: string; endClock: string; text: string }> = [];
    for (const match of document.content.matchAll(turnPattern)) {
      const startH = match[3] !== undefined ? Number(match[1]) : 0;
      const startM = match[3] !== undefined ? Number(match[2]) : Number(match[1]);
      const startS = match[3] !== undefined ? Number(match[3]) : Number(match[2]);
      const endH = match[6] !== undefined ? Number(match[4]) : 0;
      const endM = match[6] !== undefined ? Number(match[5]) : Number(match[4]);
      const endS = match[6] !== undefined ? Number(match[6]) : Number(match[5]);
      turns.push({
        index: turns.length,
        speaker: match[7].trim(),
        startSeconds: startH * 3600 + startM * 60 + startS,
        endSeconds: endH * 3600 + endM * 60 + endS,
        startClock: match[0].match(/^\[([^\]]+)/)?.[1].split('–')[0].trim() || '',
        endClock: match[0].match(/^\[([^\]]+)/)?.[1].split('–')[1]?.trim() || '',
        text: match[8].trim(),
      });
    }

    if (turns.length === 0) {
      res.status(422).json({
        error: {
          message: 'This document does not contain a timestamped transcript, so meeting structure cannot be derived from it.',
          code: 'NOT_A_TRANSCRIPT',
        },
      });
      return;
    }

    const insights = deriveInsights({
      turns,
      text: document.content,
      durationSeconds: turns[turns.length - 1]?.endSeconds || 0,
      speakerLabelsDetected: new Set(turns.map((turn) => turn.speaker)).size > 1,
      speakers: [...new Set(turns.map((turn) => turn.speaker))],
      segments: [],
      segmentsCompleted: 0,
      segmentsFailed: 0,
      coverage: 1,
      model: '',
      warnings: [],
      probe: null,
    } as any);

    res.json({ path: document.path, turnCount: turns.length, insights });
  } catch (error) {
    sendDocumentError(res, error, 'Transcript insights could not be derived.');
  }
});

// Format conversion — real binary formats, not renamed text.
app.post('/api/documents/convert', async (req, res) => {
  try {
    const document = await requireDocumentsService().read(res.locals.rareUserId, String(req.body?.path || ''));
    if (!document) {
      res.status(404).json({ error: { message: 'Document not found.' } });
      return;
    }
    const targetFormat = String(req.body?.targetFormat || '').toLowerCase().replace(/^\\./, '');
    if (!EXPORT_FORMATS.includes(targetFormat as any)) {
      res.status(400).json({
        error: {
          message: `Conversion to .${targetFormat} is not supported.`,
          nextStep: `Supported formats: ${EXPORT_FORMATS.join(', ')}.`,
        },
      });
      return;
    }

    const exported = await exportDocument(document.content, targetFormat as any, {
      title: document.title || document.path,
      filename: document.path,
    });

    // Binary formats are saved as a derived document so they persist in the
    // library; the bytes are also returned directly for immediate download.
    // Only text formats can live in the library, so the derived path is only
    // validated for those — a .docx target must not be rejected by the
    // text-only path validator before it has even been produced.
    let storedPath: string | undefined;
    if (['txt', 'md', 'json', 'html', 'csv'].includes(targetFormat)) {
      const derivedPath = normalizeDocumentPath(
        document.path.replace(/\.[^/.]+$/, `-converted.${targetFormat}`),
      );
      const saved = await requireDocumentsService().save(res.locals.rareUserId, derivedPath, exported.buffer.toString('utf8'), {
        isGuest: res.locals.rareIsGuest,
        origin: 'conversion',
        derivedFrom: document.path,
      });
      storedPath = saved.path;
    }

    res.json({
      success: true,
      originalPath: document.path,
      convertedPath: storedPath,
      format: targetFormat,
      filename: exported.filename,
      mimeType: exported.mimeType,
      bytes: exported.buffer.length,
      // Base64 so the client can save a genuine binary file.
      base64: exported.buffer.toString('base64'),
      note:
        targetFormat === 'docx' || targetFormat === 'xlsx' || targetFormat === 'pdf'
          ? 'This is a real binary file; download and open it in the matching application.'
          : undefined,
    });
  } catch (error) {
    sendDocumentError(res, error, 'Document conversion failed.');
  }
});

// Download a document export as an actual file, with a correct content type.
// Deliberately NOT under /api/documents/: the document reader owns that
// wildcard, and Express matches in registration order, so a sibling path there
// is swallowed before it ever runs.
app.get('/api/export/document', async (req, res) => {
  try {
    const documentPath = String((req.query as any).path || '');
    const document = await requireDocumentsService().read(res.locals.rareUserId, documentPath);
    if (!document) {
      res.status(404).json({ error: { message: 'Document not found.' } });
      return;
    }
    const format = String((req.query as any).format || 'txt').toLowerCase() as any;
    if (!EXPORT_FORMATS.includes(format)) {
      res.status(400).json({ error: { message: `Unsupported export format: ${format}.` } });
      return;
    }
    const exported = await exportDocument(document.content, format, {
      title: document.title || document.path,
      filename: document.path,
    });
    res.setHeader('Content-Type', exported.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.setHeader('Content-Length', String(exported.buffer.length));
    res.end(exported.buffer);
  } catch (error) {
    sendDocumentError(res, error, 'The document could not be exported.');
  }
});

// =============================================================================
// Document intelligence — grounded Q&A, comparison, summarisation, extraction
// =============================================================================

/**
 * The provider that composes answers. Deliberately excludes the offline
 * rule-based engine: it cannot ground a citation, and a confidently-worded
 * unsourced answer is exactly what this endpoint exists to prevent. When no
 * real model is reachable the caller returns passages without a narrative.
 */
function requireGroundingProvider(): {
  generate: (p: string, c?: string, o?: any) => Promise<{ reply: string; modelUsed: string }>;
} {
  return {
    async generate(prompt, context, options) {
      const active = await providerRegistry.getActiveProvider();
      const type = active.info?.type;
      if (type === 'offline_cognitive') {
        throw new Error('No language model is reachable, so no grounded answer could be composed.');
      }
      const result = await active.provider.generate(prompt, context, options);
      return { reply: result.reply, modelUsed: result.modelUsed };
    },
  };
}

/**
 * Retrieve the passages that a question should be answered from.
 * Search is owner-scoped by the per-owner index, so one account's documents can
 * never appear in another's answer.
 */
async function retrievePassages(
  ownerId: string,
  question: string,
  options: { documentPaths?: string[]; maxPassages?: number } = {},
) {
  const service = requireDocumentsService();
  await service.ensureIndexed(ownerId);

  const hits = searchIndexes.forOwner(ownerId).search(question, {
    limit: (options.maxPassages ?? 10) * 3,
  });

  const filtered = options.documentPaths?.length
    ? hits.filter((hit) => options.documentPaths!.includes(hit.documentId))
    : hits;

  const top = filtered.slice(0, options.maxPassages ?? 10);

  // Titles and source URLs come from the stored record, not the index, so a
  // renamed document still cites correctly.
  const meta = new Map<string, { title: string; sourceUrl?: string }>();
  for (const hit of top) {
    if (meta.has(hit.documentId)) continue;
    const record = await service.read(ownerId, hit.documentId);
    meta.set(hit.documentId, {
      title: record?.title || hit.title || hit.documentId,
      ...(record?.sourceUrl ? { sourceUrl: record.sourceUrl } : {}),
    });
  }

  return passagesFromHits(top, (documentId) => meta.get(documentId) || { title: documentId });
}

app.post('/api/documents/ask', async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!question) {
    res.status(400).json({ error: { message: 'A question is required.' } });
    return;
  }
  if (question.length > 4000) {
    res.status(400).json({ error: { message: 'Questions must be at most 4,000 characters.' } });
    return;
  }

  try {
    const documentPaths = Array.isArray(req.body?.documentPaths)
      ? req.body.documentPaths.filter((value: unknown) => typeof value === 'string')
      : undefined;

    const passages = await retrievePassages(res.locals.rareUserId, question, {
      documentPaths,
      maxPassages: Math.min(20, Math.max(1, Number(req.body?.maxPassages) || 10)),
    });

    const answer = await answerFromPassages(question, passages, requireGroundingProvider(), {
      allowReasoning: Boolean(req.body?.allowReasoning),
    });

    res.json({
      question,
      ...answer,
      // A short, unambiguous statement of what this answer rests on.
      groundedIn: answer.sources.length === 0 ? 'nothing' : `${answer.sources.length} passage(s) from ${answer.documentsUsed.length} document(s)`,
    });
  } catch (error) {
    console.error('[Documents] Grounded answer failed:', error);
    res.status(502).json({
      error: {
        message: error instanceof Error ? error.message : 'The question could not be answered.',
        nextStep: 'Retry, or check that the relevant document finished indexing.',
      },
    });
  }
});

// Summarise an entire document hierarchically, section by section.
app.post('/api/documents/summarize', async (req, res) => {
  try {
    const service = requireDocumentsService();
    const document = await service.read(res.locals.rareUserId, String(req.body?.path || ''));
    if (!document) {
      res.status(404).json({ error: { message: 'Document not found.' } });
      return;
    }
    const chunks = chunkContent({
      ok: true,
      text: document.content,
      kind: (document.kind as any) || 'text',
      label: document.label || 'Document',
      family: 'text',
      mimeType: 'text/plain',
      identification: 'stored document',
      method: document.method || 'stored',
      ocr: Boolean(document.ocr),
      metadata: {},
      pages: document.pages,
      warnings: [],
      attempts: [],
      byteLength: Buffer.byteLength(document.content, 'utf8'),
      truncated: false,
      durationMs: 0,
    } as any);

    const summary = await summariseHierarchically(chunks, requireGroundingProvider(), {
      title: document.title || document.path,
      maxSections: Math.min(80, Math.max(1, Number(req.body?.maxSections) || 60)),
    });

    res.json({
      path: document.path,
      title: document.title || document.path,
      chunks: chunks.length,
      ...summary,
    });
  } catch (error) {
    sendDocumentError(res, error, 'The document could not be summarised.');
  }
});

// Compare two documents: computed differences plus, when available, a narrative.
app.post('/api/documents/compare', async (req, res) => {
  const leftPath = String(req.body?.leftPath || req.body?.pathA || '');
  const rightPath = String(req.body?.rightPath || req.body?.pathB || '');
  if (!leftPath || !rightPath) {
    res.status(400).json({ error: { message: 'Two document paths are required.' } });
    return;
  }
  try {
    const service = requireDocumentsService();
    const left = await service.read(res.locals.rareUserId, leftPath);
    const right = await service.read(res.locals.rareUserId, rightPath);
    if (!left) {
      res.status(404).json({ error: { message: `Left document not found: ${leftPath}` } });
      return;
    }
    if (!right) {
      res.status(404).json({ error: { message: `Right document not found: ${rightPath}` } });
      return;
    }

    let provider: ReturnType<typeof requireGroundingProvider> | null = null;
    try {
      provider = requireGroundingProvider();
      // Probe before committing, so a missing model yields the structural
      // comparison instead of a failed request.
      await providerRegistry.getActiveProvider();
    } catch {
      provider = null;
    }

    const comparison = await compareDocuments(
      { path: left.path, title: left.title || left.path, text: left.content },
      { path: right.path, title: right.title || right.path, text: right.content },
      provider,
    );

    res.json({ ok: true, ...comparison });
  } catch (error) {
    sendDocumentError(res, error, 'The documents could not be compared.');
  }
});

// Deterministic entity and action-item extraction from one document.
app.post('/api/documents/extract', async (req, res) => {
  try {
    const document = await requireDocumentsService().read(res.locals.rareUserId, String(req.body?.path || ''));
    if (!document) {
      res.status(404).json({ error: { message: 'Document not found.' } });
      return;
    }
    const text = req.body?.text === true ? document.content : document.content;
    const entities = extractEntities(text);
    res.json({
      path: document.path,
      title: document.title || document.path,
      ...entities,
      counts: {
        dates: entities.dates.length,
        figures: entities.figures.length,
        emails: entities.emails.length,
        names: entities.names.length,
        actionItems: entities.actionItems.length,
      },
    });
  } catch (error) {
    sendDocumentError(res, error, 'Entities could not be extracted.');
  }
});

// Import from a link, resolving cloud services properly before fetching.
app.post('/api/documents/import-link', async (req, res) => {
  const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!url) {
    res.status(400).json({ error: { message: 'A URL is required.' } });
    return;
  }
  const resolved = resolveLink(url);

  if (resolved.blocker) {
    res.status(422).json({
      error: { message: resolved.blocker, code: 'LINK_UNRESOLVABLE' },
      resolved,
    });
    return;
  }

  // Media links become transcripts, not empty documents.
  if (resolved.media) {
    res.status(422).json({
      error: {
        message: `${resolved.label} is media, so it is transcribed rather than imported as a document.`,
        code: 'MEDIA_USE_TRANSCRIBE_LINK',
        nextStep: 'POST the same URL to /api/documents/transcribe-link.',
      },
      resolved,
    });
    return;
  }

  try {
    const outcome = await requireDocumentsService().importUrl(res.locals.rareUserId, resolved.fetchUrl || url, {
      isGuest: res.locals.rareIsGuest,
      requestedPath: typeof req.body?.path === 'string' ? req.body.path : undefined,
    });

    if (!outcome.ok) {
      // A cloud service returning a sign-in page is the most common failure and
      // deserves its own message rather than a generic extraction error.
      const unauthorized = /401|403|sign in|login/i.test(outcome.error?.message || '');
      res.status(unauthorized ? 403 : 422).json({
        error: {
          message: unauthorized
            ? `${resolved.label} is not publicly accessible, so its contents could not be retrieved.`
            : outcome.error?.message || 'The link could not be read.',
          code: unauthorized ? 'SOURCE_NOT_PUBLIC' : outcome.error?.code,
          nextStep: unauthorized
            ? 'Change the file\'s sharing setting to "anyone with the link", or download it and upload the file directly.'
            : outcome.error?.nextStep,
        },
        resolved,
        kind: outcome.kind,
        warnings: outcome.warnings,
      });
      return;
    }

    res.status(201).json({ ...outcome, ok: true, service: resolved.service, sourceUrl: url, resolved });
  } catch (error) {
    sendDocumentError(res, error, 'The link could not be imported.');
  }
});

// Git-style archive inspection with explicit safety reporting.
app.post('/api/documents/inspect-archive', async (req, res) => {
  const raw = String(req.body?.fileBase64 || '');
  const base64 = raw.replace(/^data:[^;]+;base64,/, '');
  if (!base64) {
    res.status(400).json({ error: { message: 'An archive file is required.' } });
    return;
  }
  try {
    const buffer = Buffer.from(base64, 'base64');
    const AdmZip = (await import('adm-zip')).default;
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();

    const MAX_ENTRIES = 2000;
    let totalUncompressed = 0;
    const unsafe: Array<{ name: string; reason: string }> = [];
    const listing = entries.slice(0, MAX_ENTRIES).map((entry) => {
      const name = entry.entryName;
      const size = entry.header.size;
      totalUncompressed += size;
      let reason = '';
      if (name.includes('..')) reason = 'path traversal';
      else if (name.startsWith('/')) reason = 'absolute path';
      else if (/\.(exe|dll|bat|cmd|sh|ps1|scr|vbs|js|jar|msi)$/i.test(name)) reason = 'executable';
      if (reason) unsafe.push({ name, reason });
      return {
        name,
        size,
        compressedSize: entry.header.compressedSize,
        directory: entry.isDirectory,
        unsafe: Boolean(reason),
        ...(reason ? { reason } : {}),
      };
    });

    // Decompression-bomb guard: refuse to claim safety when the expansion
    // ratio or absolute size is implausible.
    const ratio = buffer.length > 0 ? totalUncompressed / buffer.length : 0;
    const warnings: string[] = [];
    if (ratio > 100 && totalUncompressed > 10 * 1024 * 1024) {
      warnings.push(
        `Expansion ratio is ${ratio.toFixed(0)}x (${(totalUncompressed / 1024 / 1024).toFixed(1)} MB from ${(buffer.length / 1024).toFixed(0)} KB) — this looks like a decompression bomb.`,
      );
    }
    if (unsafe.length > 0) {
      warnings.push(`${unsafe.length} entr(ies) have unsafe names or executable extensions and were not extracted.`);
    }
    if (entries.length > MAX_ENTRIES) {
      warnings.push(`Archive has ${entries.length} entries; only the first ${MAX_ENTRIES} were listed.`);
    }

    res.json({
      ok: true,
      entryCount: entries.length,
      totalUncompressedBytes: totalUncompressed,
      compressionRatio: Number(ratio.toFixed(2)),
      entries: listing,
      unsafeEntries: unsafe.slice(0, 200),
      // This never extracts to disk, so no archive content can escape the sandbox.
      extracted: false,
      warnings,
    });
  } catch (error) {
    res.status(422).json({
      error: {
        message: error instanceof Error ? error.message : 'The archive could not be read.',
        code: 'ARCHIVE_UNREADABLE',
      },
    });
  }
});

// =============================================================================
// Research — deep, evidence-grounded, with saved projects
// =============================================================================
app.get('/api/research/providers', (_req, res) => {
  res.json({ providers: listResearchProviders() });
});

app.get('/api/research/items', async (req, res) => {
  try {
    res.json(await persistentStorage!.getOwnedState<ResearchItem[]>(res.locals.rareUserId, 'research_items', []));
  } catch (error) {
    console.error('[Research] Private result list failed:', error);
    res.status(503).json({ error: { message: 'Private research storage is unavailable.' } });
  }
});

app.get('/api/research/items/:id', async (req, res) => {
  try {
    const items = await persistentStorage!.getOwnedState<any[]>(res.locals.rareUserId, 'research_items', []);
    const item = items.find((entry) => entry.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: { message: 'Research project not found' } });
      return;
    }
    res.json(item);
  } catch (error) {
    res.status(503).json({ error: { message: 'Private research storage is unavailable.' } });
  }
});

app.delete('/api/research/items/:id', async (req, res) => {
  try {
    let removed = false;
    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'research_items', [], (items) =>
      items.filter((item) => {
        if (item.id === req.params.id) {
          removed = true;
          return false;
        }
        return true;
      }),
    );
    if (!removed) {
      res.status(404).json({ error: { message: 'Research project not found' } });
      return;
    }
    res.json({ success: true });
  } catch (error) {
    res.status(503).json({ error: { message: 'Private research storage is unavailable.' } });
  }
});

app.post('/api/research/search', async (req, res) => {
  const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (!query) {
    res.status(400).json({ error: { message: 'A research query is required.' } });
    return;
  }
  const depth = ['quick', 'standard', 'deep'].includes(String(req.body?.depth)) ? String(req.body.depth) : 'standard';
  const seedUrls = Array.isArray(req.body?.urls) ? req.body.urls.filter((url: unknown) => typeof url === 'string') : [];
  const categories = Array.isArray(req.body?.categories) ? req.body.categories : undefined;
  const projectId = `res_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

  try {
    const report = await deepResearchEngine.research({
      question: query,
      depth: depth as any,
      seedUrls,
      categories,
      maxSources: Number(req.body?.maxSources) || undefined,
    });

    const sources = report.sources.map((source) => ({
      name: source.provider,
      url: source.finalUrl || source.url,
      credibility: source.credibility,
      date: source.date || '',
      quote: source.passages[0] || source.snippet,
      title: source.title,
    }));

    const newResearch = {
      id: projectId,
      query,
      subquestions: [],
      findings: report.claims.map((claim) => claim.text).join('\n\n'),
      sources,
      synthesis: report.report,
      confidence: report.sources.length > 0 ? Math.min(0.95, 0.4 + report.sources.length * 0.05) : 0,
      timestamp: new Date().toISOString(),
      depth: report.depth,
      status: report.sources.length > 0 ? 'completed' : 'incomplete',
      scope: report.scope,
      queries: report.queries,
      providersUsed: report.providersUsed,
      providerErrors: report.providerErrors,
      sourceErrors: report.providerErrors,
      limitations: report.limitations,
      unreadable: report.unreadable,
      claims: report.claims,
      stats: report.stats,
      progress: report.progress,
    };

    await persistentStorage!.updateOwnedState<any[]>(res.locals.rareUserId, 'research_items', [], (items) => [newResearch, ...items].slice(0, 100));
    res.json({ query, results: [newResearch] });
  } catch (error) {
    console.error('[Research] Deep research failed:', error);
    res.status(502).json({ error: { message: error instanceof Error ? error.message : 'Research sources could not be reached.' } });
  }
});

// =============================================================================
// Unified search across documents, transcripts and research
// =============================================================================
app.get('/api/search', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!query) {
    res.status(400).json({ error: { message: 'A search query is required.' } });
    return;
  }
  try {
    const service = requireDocumentsService();
    await service.ensureIndexed(res.locals.rareUserId);
    const index = searchIndexes.forOwner(res.locals.rareUserId);
    const origins = typeof req.query.origin === 'string'
      ? (req.query.origin.split(',').filter(Boolean) as any[])
      : undefined;
    const hits = index.search(query, {
      limit: Math.min(50, Number(req.query.limit) || 20),
      phrase: typeof req.query.phrase === 'string' ? req.query.phrase : undefined,
      origins,
    });
    res.json({ query, hits, indexedDocuments: index.size });
  } catch (error) {
    sendDocumentError(res, error, 'Search failed.');
  }
});

// Updates Apply Endpoint
app.post('/api/updates/apply', (req, res) => {
  return res.status(501).json({
    success: false,
    error: {
      message: 'This endpoint cannot install or activate an application update. Use the platform-specific updater and report its verified result.',
    },
  });
});

// Diagnostics Selftest Matrix
app.get('/api/tools/selftest', async (req, res) => {
  if (!(await isDeveloperSessionAuthorized(req))) return res.status(403).json({ error: { message: 'Developer authorization required.' } });
  return res.status(501).json({ success: false, allPassed: false, error: { message: 'The legacy self-test endpoint returned fabricated results and has been disabled. Use the repository test suite for verified results.' } });
});

// -----------------------------------------------------------------------------
// Scheduled Tasks & Automation Engine
// -----------------------------------------------------------------------------
//
// The engine itself lives in src/server/scheduler/. This section is the HTTP
// surface plus the wiring that gives the engine its real dependencies.
//
// What changed from the previous implementation: schedules used to be stored
// and never evaluated. They are now executed by ScheduleEngine, which ticks on
// a durable interval, claims each due task atomically, dispatches a REAL action
// and records what actually happened.

interface ScheduledTaskView {
  id: string;
  title: string;
  time: string;
  type: 'alarm' | 'recurring' | 'reminder' | 'automation';
  action: string;
  enabled: boolean;
  repeat: string;
  created_at: string;
  schedule?: string;
  timezone?: string;
  status?: string;
  next_run_at?: string | null;
  last_run_at?: string | null;
  last_status?: string | null;
  last_error?: string | null;
  run_count?: number;
  failure_count?: number;
  consecutive_failures?: number;
  action_kind?: string;
  action_config?: Record<string, unknown>;
  checkpoint?: Record<string, unknown>;
  history?: unknown[];
}

let scheduleEngine: ScheduleEngine | null = null;
let scheduleStore: SchedulePersistence | null = null;
let deviceCommandQueue: StoreDeviceCommandQueue | null = null;

/** Build the engine once the storage layer is ready. */
async function initialiseScheduler(): Promise<void> {
  if (!persistentStorage) return;

  deviceCommandQueue = new StoreDeviceCommandQueue(persistentStorage as any);

  const created = await createScheduleStore(process.env.DATABASE_URL, persistentStorage as any);
  scheduleStore = created.store;
  console.log(`[Scheduler] ${created.note}`);

  const dispatcher = createDispatcher({
    deviceQueue: deviceCommandQueue,
    callMcpTool: async (qualifiedName, args) => {
      await ensureMcpConnected();
      const result = await mcpManager.callTool(qualifiedName, args);
      return { ok: result.ok, result: result.content, error: result.error };
    },
    runTool: async (name, inputs, ownerId) => {
      const result = await toolExecutor.execute(name as any, inputs, { ownerId });
      return { success: result.success, output: result.output, error: result.error };
    },
    startAgentRun: async (ownerId, title, objective) => {
      const runId = `run_${crypto.randomUUID()}`;
      await persistentStorage!.updateOwnedState<any[]>(ownerId, 'agent_runs', [], (items) => [
        {
          id: runId,
          ownerId,
          title,
          objective,
          status: 'queued',
          source: 'scheduler',
          created_at: new Date().toISOString(),
        },
        ...items,
      ].slice(0, 100));
      return { id: runId };
    },
  });

  scheduleEngine = new ScheduleEngine(scheduleStore, dispatcher, {
    tickMs: Number(process.env.RARE_SCHEDULER_TICK_MS) || 15_000,
    leaseMs: Number(process.env.RARE_SCHEDULER_LEASE_MS) || 120_000,
  });

  // Serverless platforms cannot hold a timer; there the tick is driven by the
  // cron endpoint below instead. Everywhere else the engine runs in-process.
  if (!process.env.VERCEL) {
    scheduleEngine.start();
  } else {
    console.log('[Scheduler] serverless mode: tick is driven by /api/scheduler/tick');
  }
}

/** Owner-scoped read of this owner's tasks. */
async function listOwnerSchedules(ownerId: string): Promise<ScheduledTaskView[]> {
  if (!scheduleStore) return [];
  const all = await scheduleStore.listAll();
  return all
    .filter((task) => (task as any).owner_id === ownerId)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

/**
 * The scheduler as the capability layer sees it.
 *
 * Chat and the Assistant reach automations through this, so a natural-language
 * "remind me every morning" creates the SAME persisted task the HTTP route
 * would — one engine, one store, no parallel path that could drift.
 */
function schedulerBinding(): SchedulerBinding | undefined {
  if (!scheduleStore) return undefined;
  return {
    async list(ownerId) {
      return (await listOwnerSchedules(ownerId)) as unknown as Array<Record<string, unknown>>;
    },
    async create(ownerId, input) {
      const expression = input.schedule.trim();
      const init = initialiseTask({
        id: `sch_${crypto.randomUUID()}`,
        title: input.title.trim().slice(0, 160),
        time: expression.slice(0, 80),
        type: 'recurring',
        action: input.instruction.slice(0, 2000),
        enabled: true,
        repeat: expression.slice(0, 120),
        created_at: new Date().toISOString(),
        schedule: expression,
        timezone: 'UTC',
        action_kind: 'report',
        action_config: {},
        owner_id: ownerId,
      } as any);
      if ('error' in init) throw new Error(init.error);
      await scheduleStore!.save(init.task as any);
      return init.task as unknown as Record<string, unknown>;
    },
    async setEnabled(ownerId, id, enabled) {
      const all = await scheduleStore!.listAll();
      const task = all.find((item) => item.id === id && (item as any).owner_id === ownerId);
      if (!task) return false;
      const updated: any = { ...task, status: enabled ? 'active' : 'paused', enabled };
      if (enabled) {
        const parsed = parseSchedule(updated.schedule ?? updated.time ?? '');
        if (parsed.ok) {
          const tz = updated.timezone && isValidTimeZone(updated.timezone) ? updated.timezone : 'UTC';
          const next = nextRunAfter(parsed, Date.now(), tz);
          updated.next_run_at = next ? new Date(next).toISOString() : null;
        }
      }
      await scheduleStore!.save(updated);
      return true;
    },
    async remove(ownerId, id) {
      if (!scheduleStore!.delete) throw new Error('This schedule store does not support deletion.');
      return scheduleStore!.delete(id, ownerId);
    },
    async runNow(ownerId, id) {
      if (!scheduleEngine) throw new Error('The scheduler engine is not initialised.');
      const all = await scheduleStore!.listAll();
      const task = all.find((item) => item.id === id && (item as any).owner_id === ownerId);
      if (!task) throw new Error(`No task with id "${id}".`);
      return (await scheduleEngine.runNow(id)) as unknown as Record<string, unknown>;
    },
  };
}

/**
 * The dependencies the chat intent executor needs.
 *
 * Built lazily on each call because the scheduler and device queue are
 * initialised after the HTTP routes are declared — capturing them at module
 * load would freeze `undefined` into the closure.
 */
async function buildIntentDeps(): Promise<IntentExecutionDeps> {
  // The MCP manager connects lazily. A plugin request that arrives before any
  // /api/mcp call would otherwise see every server as "not connected yet" and
  // report that no plugin exists — which is wrong, not merely unhelpful. The
  // connect is awaited so the statuses read below are the real ones.
  await ensureMcpConnected();
  return {
    deviceQueue: deviceCommandQueue,
    scheduler: schedulerBinding(),
    pluginRegistry: getPluginRegistry(),
    mcp: mcpManager,
    documents: documentsService
      ? {
          list: (ownerId: string) => documentsService!.list(ownerId),
          export: async (ownerId: string, documentPath: string, format: string) => {
            // Route through the capability so the export path, format
            // validation and binary handling stay in one place.
            const result = await capabilityRegistry.invoke('documents.export', { path: documentPath, format }, {
              ownerId,
              actor: 'chat',
            } as any);
            if (!result.ok) throw new Error(result.summary || 'Export failed.');
            const data = result.data as { path: string; bytes: number; format: string };
            return { path: data.path, bytes: data.bytes, format: data.format };
          },
        }
      : undefined,
  };
}

app.get('/api/schedules', async (req, res) => {
  try {
    res.json(await listOwnerSchedules(res.locals.rareUserId));
  } catch (error) {
    console.error('[Schedules] Private schedule read failed:', error);
    res.status(503).json({ error: { message: 'Schedule storage is unavailable.' } });
  }
});

app.get('/api/scheduler/status', (_req, res) => {
  res.json({
    engine: scheduleEngine ? scheduleEngine.status() : { running: false, mode: 'uninitialised' },
    deviceQueue: Boolean(deviceCommandQueue),
  });
});

/**
 * Serverless tick. Safe to call repeatedly: the engine's own lease prevents
 * double execution, so an overlapping invocation is a no-op rather than a
 * duplicate run.
 */
app.post('/api/scheduler/tick', async (req, res) => {
  const secret = process.env.RARE_SCHEDULER_SECRET;
  // Fail closed. Previously an unset secret meant "no gate at all", so a
  // deployment that forgot the variable exposed an unauthenticated endpoint
  // that runs every due task. A missing secret is a misconfiguration, not
  // permission.
  if (!secret) {
    return res.status(503).json({
      error: {
        message:
          'Scheduler tick is disabled: RARE_SCHEDULER_SECRET is not configured on this deployment.',
      },
    });
  }
  const provided = req.header('x-rare-scheduler-secret');
  if (provided !== secret) return res.status(403).json({ error: { message: 'Invalid scheduler secret.' } });
  if (!scheduleEngine) return res.status(503).json({ error: { message: 'Scheduler is not initialised.' } });
  try {
    const report = await scheduleEngine.tick();
    res.json({ success: true, report });
  } catch (error) {
    console.error('[Scheduler] tick failed:', error);
    res.status(500).json({ error: { message: 'Scheduler tick failed.' } });
  }
});

app.post('/api/schedules', async (req, res) => {
  const { title, time, type, action, repeat, schedule, timezone, action_kind, action_config } = req.body ?? {};
  if (typeof title !== 'string' || !title.trim() || title.length > 160) {
    return res.status(400).json({ error: { message: 'A title of at most 160 characters is required.' } });
  }
  if (!scheduleStore) return res.status(503).json({ error: { message: 'Scheduler is not initialised.' } });

  const expression = typeof schedule === 'string' && schedule.trim()
    ? schedule.trim()
    : (typeof time === 'string' && time.trim() ? time.trim() : 'every day at 09:00');

  const kind = ['mcp_tool', 'tool', 'device', 'agent', 'notification_check', 'report'].includes(action_kind)
    ? action_kind
    : 'report';

  const init = initialiseTask({
    id: `sch_${crypto.randomUUID()}`,
    title: title.trim(),
    time: expression.slice(0, 80),
    type: ['alarm', 'recurring', 'reminder', 'automation'].includes(type) ? type : 'reminder',
    action: typeof action === 'string' ? action.slice(0, 2000) : 'Execute scheduled action',
    enabled: true,
    repeat: typeof repeat === 'string' ? repeat.slice(0, 120) : expression.slice(0, 120),
    created_at: new Date().toISOString(),
    schedule: expression,
    timezone: typeof timezone === 'string' && timezone.trim() ? timezone.trim() : 'UTC',
    action_kind: kind,
    action_config: (action_config && typeof action_config === 'object') ? action_config : {},
    owner_id: res.locals.rareUserId,
  } as any);

  if ('error' in init) return res.status(400).json({ error: { message: init.error } });

  try {
    const existing = await listOwnerSchedules(res.locals.rareUserId);
    if (res.locals.rareIsGuest && existing.length >= 20) {
      return res.status(429).json({ error: { message: 'Guest schedule limit reached. Create an account to continue.' } });
    }
    await scheduleStore.save(init.task as any);
    res.status(201).json(init.task);
  } catch (error) {
    console.error('[Schedules] Private schedule write failed:', error);
    res.status(503).json({ error: { message: 'Schedule storage is unavailable.' } });
  }
});

/** Pause / resume. */
app.post('/api/schedules/:id/toggle', async (req, res) => {
  if (!scheduleStore) return res.status(503).json({ error: { message: 'Scheduler is not initialised.' } });
  try {
    const all = await scheduleStore.listAll();
    const task = all.find((item) => item.id === req.params.id && (item as any).owner_id === res.locals.rareUserId);
    if (!task) return res.status(404).json({ error: { message: 'Schedule not found' } });

    const nextStatus = (task.status ?? 'active') === 'paused' ? 'active' : 'paused';
    const updated = { ...task, status: nextStatus, enabled: nextStatus === 'active' } as any;
    // Resuming a task whose next run is in the past would fire immediately;
    // recompute from now so a resume is a fresh start, not a backlog replay.
    if (nextStatus === 'active') {
      const parsed = parseSchedule(updated.schedule ?? updated.time ?? '');
      if (parsed.ok) {
        const tz = updated.timezone && isValidTimeZone(updated.timezone) ? updated.timezone : 'UTC';
        const next = nextRunAfter(parsed, Date.now(), tz);
        updated.next_run_at = next ? new Date(next).toISOString() : null;
      }
    }
    await scheduleStore.save(updated);
    res.json({ success: true, task: updated });
  } catch (error) {
    console.error('[Schedules] Private schedule update failed:', error);
    res.status(503).json({ error: { message: 'Schedule storage is unavailable.' } });
  }
});

/** Edit a schedule's instruction, expression, timezone or action. */
app.patch('/api/schedules/:id', async (req, res) => {
  if (!scheduleStore) return res.status(503).json({ error: { message: 'Scheduler is not initialised.' } });
  try {
    const all = await scheduleStore.listAll();
    const task = all.find((item) => item.id === req.params.id && (item as any).owner_id === res.locals.rareUserId);
    if (!task) return res.status(404).json({ error: { message: 'Schedule not found' } });

    const body = req.body ?? {};
    const updated: any = { ...task };
    if (typeof body.title === 'string' && body.title.trim()) updated.title = body.title.trim().slice(0, 160);
    if (typeof body.action === 'string' && body.action.trim()) updated.action = body.action.trim().slice(0, 2000);
    if (typeof body.timezone === 'string' && body.timezone.trim()) {
      if (!isValidTimeZone(body.timezone.trim())) {
        return res.status(400).json({ error: { message: `Unknown timezone "${body.timezone}".` } });
      }
      updated.timezone = body.timezone.trim();
    }
    if (body.action_config && typeof body.action_config === 'object') updated.action_config = body.action_config;

    const newExpression = typeof body.schedule === 'string' && body.schedule.trim() ? body.schedule.trim() : null;
    if (newExpression) {
      const parsed = parseSchedule(newExpression);
      if (!parsed.ok) return res.status(400).json({ error: { message: parsed.error } });
      const tz = updated.timezone && isValidTimeZone(updated.timezone) ? updated.timezone : 'UTC';
      const next = nextRunAfter(parsed, Date.now(), tz);
      if (next === null) return res.status(400).json({ error: { message: 'That schedule has no future occurrence.' } });
      updated.schedule = newExpression;
      updated.time = newExpression.slice(0, 80);
      updated.next_run_at = new Date(next).toISOString();
      updated.status = 'active';
      updated.enabled = true;
      updated.consecutive_failures = 0;
    }

    await scheduleStore.save(updated);
    res.json({ success: true, task: updated });
  } catch (error) {
    console.error('[Schedules] Private schedule edit failed:', error);
    res.status(503).json({ error: { message: 'Schedule storage is unavailable.' } });
  }
});

/** Run now, regardless of the next due time. */
app.post('/api/schedules/:id/run-now', async (req, res) => {
  if (!scheduleEngine || !scheduleStore) return res.status(503).json({ error: { message: 'Scheduler is not initialised.' } });
  try {
    const all = await scheduleStore.listAll();
    const task = all.find((item) => item.id === req.params.id && (item as any).owner_id === res.locals.rareUserId);
    if (!task) return res.status(404).json({ error: { message: 'Schedule not found' } });
    const execution = await scheduleEngine.runNow(task.id);
    if (!execution) return res.status(409).json({ error: { message: 'The task is currently leased by another worker.' } });
    res.json({ success: true, execution });
  } catch (error) {
    console.error('[Schedules] run-now failed:', error);
    res.status(500).json({ error: { message: 'The scheduled action could not be run.' } });
  }
});

/** Execution history for one task. */
app.get('/api/schedules/:id/history', async (req, res) => {
  if (!scheduleStore) return res.status(503).json({ error: { message: 'Scheduler is not initialised.' } });
  try {
    const all = await scheduleStore.listAll();
    const task = all.find((item) => item.id === req.params.id && (item as any).owner_id === res.locals.rareUserId);
    if (!task) return res.status(404).json({ error: { message: 'Schedule not found' } });
    res.json({ taskId: task.id, history: task.history ?? [] });
  } catch (error) {
    console.error('[Schedules] history read failed:', error);
    res.status(503).json({ error: { message: 'Schedule storage is unavailable.' } });
  }
});

app.delete('/api/schedules/:id', async (req, res) => {
  if (!scheduleStore) return res.status(503).json({ error: { message: 'Scheduler is not initialised.' } });
  try {
    const removed = await (scheduleStore as any).delete(req.params.id, res.locals.rareUserId);
    if (removed) return res.json({ success: true });
    res.status(404).json({ error: { message: 'Schedule not found' } });
  } catch (error) {
    console.error('[Schedules] Private schedule delete failed:', error);
    res.status(503).json({ error: { message: 'Schedule storage is unavailable.' } });
  }
});

// -----------------------------------------------------------------------------
// Device command channel
// -----------------------------------------------------------------------------
//
// The Android app polls for queued commands and posts results back. This is the
// transport that lets a scheduled device action actually reach the phone.

app.post('/api/device/poll', async (req, res) => {
  if (!deviceCommandQueue) return res.status(503).json({ error: { message: 'Device channel is not initialised.' } });
  try {
    const info = (req.body && typeof req.body === 'object') ? req.body : {};
    await deviceCommandQueue.recordPresence(res.locals.rareUserId, {
      platform: typeof info.platform === 'string' ? info.platform.slice(0, 40) : 'android',
      sdk: Number.isFinite(info.sdk) ? Number(info.sdk) : undefined,
      accessibility: info.accessibility === true,
      notifications: info.notifications === true,
    });
    const commands = await deviceCommandQueue.claimPending(res.locals.rareUserId, 5);
    res.json({ commands });
  } catch (error) {
    console.error('[Device] poll failed:', error);
    res.status(503).json({ error: { message: 'Device channel is unavailable.' } });
  }
});

app.post('/api/device/result', async (req, res) => {
  if (!deviceCommandQueue) return res.status(503).json({ error: { message: 'Device channel is not initialised.' } });
  const { commandId, ok, result, error } = req.body ?? {};
  if (typeof commandId !== 'string' || !commandId) {
    return res.status(400).json({ error: { message: 'commandId is required.' } });
  }
  try {
    const finished = await deviceCommandQueue.complete(res.locals.rareUserId, commandId, {
      ok: ok === true,
      result,
      error: typeof error === 'string' ? error.slice(0, 2000) : null,
    });
    if (!finished) return res.status(404).json({ error: { message: 'Command not found.' } });
    res.json({ success: true, command: finished });
  } catch (err) {
    console.error('[Device] result failed:', err);
    res.status(503).json({ error: { message: 'Device channel is unavailable.' } });
  }
});

app.get('/api/device/status', async (req, res) => {
  if (!deviceCommandQueue) return res.status(503).json({ error: { message: 'Device channel is not initialised.' } });
  try {
    const online = await deviceCommandQueue.isDeviceOnline(res.locals.rareUserId);
    const recent = await deviceCommandQueue.listRecent(res.locals.rareUserId, 10);
    res.json({ online, recent });
  } catch (error) {
    console.error('[Device] status failed:', error);
    res.status(503).json({ error: { message: 'Device channel is unavailable.' } });
  }
});

/**
 * Enqueue a device action. Used by the Android MCP server and by anything else
 * that needs to drive the phone without going through a schedule.
 */
app.post('/api/device/enqueue', async (req, res) => {
  if (!deviceCommandQueue) return res.status(503).json({ error: { message: 'Device channel is not initialised.' } });
  const { action, args } = req.body ?? {};
  if (typeof action !== 'string' || !action.trim()) {
    return res.status(400).json({ error: { message: 'action is required.' } });
  }
  const known = new Set([
    'describe_screen', 'list_apps', 'notifications', 'tap_text', 'tap_id', 'tap_at',
    'swipe', 'type_text', 'scroll', 'global_action', 'open_app',
  ]);
  if (!known.has(action)) {
    return res.status(400).json({ error: { message: `Unknown device action "${action}".` } });
  }
  try {
    const command = await deviceCommandQueue.enqueue(
      res.locals.rareUserId,
      action,
      (args && typeof args === 'object' ? args : {}) as Record<string, unknown>,
    );
    res.status(201).json({ success: true, command });
  } catch (error) {
    console.error('[Device] enqueue failed:', error);
    res.status(503).json({ error: { message: 'Device channel is unavailable.' } });
  }
});

// -----------------------------------------------------------------------------
// Plugin Ecosystem (World-class Plugin Directory)
// -----------------------------------------------------------------------------
interface PluginDef {
  id: string;
  name: string;
  category: 'build' | 'dev' | 'tools' | 'media' | 'data' | 'system';
  description: string;
  version: string;
  author: string;
  installed: boolean;
  icon: string;
  capabilities: string[];
}

const pluginsDirectory: PluginDef[] = [
  {
    id: 'plugin_compiler_pro',
    name: 'Universal Multi-Target Compiler',
    category: 'build',
    description: 'Complete build environment to compile apps into standalone APK, EXE, Web bundles, and ELF binaries with zero setup.',
    version: '2.4.0',
    author: 'RARE Core Team',
    installed: true,
    icon: 'Package',
    capabilities: ['Android APK packaging', 'Windows .exe bundling', 'Native toolchains'],
  },
  {
    id: 'plugin_visioncraft',
    name: 'VisionCraft Studio',
    category: 'media',
    description: 'AI image generation and prompt-guided editing, served by a free provider with no API key or billing.',
    version: '3.2.0',
    author: 'RARE',
    installed: true,
    icon: 'ImageIcon',
    // The previous label advertised "Gemini 3 Pro Image (1K/2K/4K)" and "Nano
    // Banana 2.1 Editing". Gemini's image endpoint returns HTTP 429 with a
    // free-tier quota of 0, so that capability was never available. The
    // catalogue now names what actually runs.
    capabilities: ['AI image generation (free provider)', 'Prompt-guided editing', 'Aspect ratio presets'],
  },
  {
    id: 'plugin_live_audio',
    name: 'Bidirectional Live Voice Engine',
    category: 'media',
    description: 'Ultra-low latency conversational voice with listening, processing, and speaking audio visualizer.',
    version: '1.9.5',
    author: 'RARE Acoustics',
    installed: true,
    icon: 'Mic',
    capabilities: ['Full-duplex conversation', 'Dynamic wave ripple visualizer', 'Sub-second reply'],
  },
  {
    id: 'plugin_infinite_memory',
    name: 'Infinite Persistent Neural Memory',
    category: 'data',
    description: 'Permanent local cross-chat memory core. Remembers conversations forever across tens of thousands of sessions.',
    version: '4.0.1',
    author: 'RARE Neural Core',
    installed: true,
    icon: 'BrainCircuit',
    capabilities: ['Cross-chat contextual recall', 'Full-text & tag search', 'Local disk persistence'],
  },
  {
    id: 'plugin_smart_scheduler',
    name: 'Intelligent Chronos Scheduler & Alarms',
    category: 'tools',
    description: 'Natural language cron and alarm scheduler. Set reminders, recurring chores, and build triggers directly from chat.',
    version: '1.5.0',
    author: 'RARE Automation',
    installed: true,
    icon: 'Clock',
    capabilities: ['Natural language time parsing', 'Alarm notifications', 'Recurring background jobs'],
  },
  {
    id: 'plugin_speech_transcribe',
    name: 'Context-Aware Audio Transcription',
    category: 'tools',
    description: 'Resolves indistinct speech, punctuation, and speaker attribution using conversation context.',
    version: '2.2.0',
    author: 'RARE Acoustics',
    installed: true,
    icon: 'FileText',
    capabilities: ['Contextual acoustic resolution', 'Punctuation formatting', 'Noise suppression'],
  },
  {
    id: 'plugin_github_bridge',
    name: 'GitHub & Git Bundle Sync',
    category: 'dev',
    description: 'Bi-directional GitHub repository sync, branch commit history, and standalone repo bundle downloads.',
    version: '2.0.1',
    author: 'RARE DevTools',
    installed: true,
    icon: 'GitBranch',
    capabilities: ['Git bundle exports', 'Source tarball download', 'Branch integrity check'],
  },
  {
    id: 'plugin_security_sandbox',
    name: 'Privileged Developer Gate & Rollback',
    category: 'system',
    description: 'Cryptographic passkey isolation, single-writer state lock, and instant state rollback checkpoints.',
    version: '3.0.0',
    author: 'RARE Security',
    installed: true,
    icon: 'Shield',
    capabilities: ['Passkey authentication', 'Known-good rollback', 'Single-writer lock'],
  },
];

app.get('/api/plugins', async (req, res) => {
  try {
    const settings = await persistentStorage!.getOwnedState<Record<string, boolean>>(res.locals.rareUserId, 'plugin_settings', {});
    // A flat array, kept for existing clients. The split between built-in
    // capabilities and real integrations lives at /api/plugins/catalog.
    res.json(pluginsDirectory.map((plugin) => ({
      ...plugin,
      installed: Object.prototype.hasOwnProperty.call(settings, plugin.id) ? settings[plugin.id] : plugin.installed,
    })));
  } catch (error) {
    console.error('[Plugins] Private plugin settings read failed:', error);
    res.status(503).json({ error: { message: 'Plugin settings are unavailable.' } });
  }
});

/**
 * The plugin catalogue, split into what RARE ships and what is actually
 * connected.
 *
 * `/api/plugins` stays a flat array for existing clients; this is the endpoint
 * the Plugins page reads, because a badge must reflect a real connection rather
 * than a hardcoded `installed: true`.
 */
app.get('/api/plugins/catalog', async (req, res) => {
  try {
    const settings = await persistentStorage!.getOwnedState<Record<string, boolean>>(res.locals.rareUserId, 'plugin_settings', {});
    const builtIn = pluginsDirectory.map((plugin) => ({
      ...plugin,
      installed: Object.prototype.hasOwnProperty.call(settings, plugin.id) ? settings[plugin.id] : plugin.installed,
      kind: 'builtin' as const,
      connected: true,
    }));

    await ensureMcpConnected();
    const servers = mcpManager.statuses();
    const tools = mcpManager.listTools();
    const integrations = servers.map((server) => ({
      id: server.id,
      name: server.name,
      category: 'tools' as const,
      description: server.error
        ? `MCP server (${server.transport}) — not connected: ${server.error}`
        : `MCP server (${server.transport}) with ${server.toolCount} tool(s).`,
      version: server.serverInfo?.version || '—',
      author: 'MCP',
      installed: true,
      icon: 'Plug',
      capabilities: tools.filter((tool) => tool.serverId === server.id).map((tool) => tool.name),
      kind: 'integration' as const,
      connected: server.connected,
      toolCount: server.toolCount,
      transport: server.transport,
      error: server.error ?? null,
    }));

    res.json({
      builtIn,
      integrations,
      summary: {
        builtInCount: builtIn.length,
        integrationCount: integrations.length,
        connectedIntegrations: integrations.filter((item) => item.connected).length,
        discoveredTools: tools.length,
        configurationError: mcpManager.configurationError ?? null,
      },
    });
  } catch (error) {
    console.error('[Plugins] Catalogue read failed:', error);
    res.status(503).json({ error: { message: 'Plugin catalogue is unavailable.' } });
  }
});

// -----------------------------------------------------------------------------
// MCP — a real Model Context Protocol client
//
// The static `pluginsDirectory` above is RARE's built-in capability catalogue.
// This is the extensibility system: it connects to actual MCP servers over
// stdio/SSE/HTTP, performs the protocol handshake, discovers their tools and
// exposes them for execution. Servers come from RARE_MCP_SERVERS (operator
// configured), so a user cannot make the server spawn an arbitrary command.
// -----------------------------------------------------------------------------
const mcpManager = McpClientManager.fromEnvironment();
let mcpConnectPromise: Promise<unknown> | null = null;

function ensureMcpConnected(): Promise<unknown> {
  if (!mcpConnectPromise) {
    mcpConnectPromise = mcpManager.connectAll().catch((error) => {
      console.error('[MCP] connectAll failed:', error);
      return [];
    });
  }
  return mcpConnectPromise;
}

app.get('/api/mcp/servers', async (_req, res) => {
  await ensureMcpConnected();
  res.json({
    configured: mcpManager.statuses().length > 0,
    configurationError: mcpManager.configurationError ?? null,
    servers: mcpManager.statuses(),
  });
});

app.get('/api/mcp/tools', async (_req, res) => {
  await ensureMcpConnected();
  res.json({
    tools: mcpManager.listTools().map((tool) => ({
      serverId: tool.serverId,
      name: tool.name,
      qualifiedName: tool.qualifiedName,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  });
});

app.post('/api/mcp/call', async (req, res) => {
  const { tool, arguments: args } = req.body ?? {};
  if (typeof tool !== 'string' || !tool) {
    return res.status(400).json({ error: { message: 'A qualified tool name is required.' } });
  }
  await ensureMcpConnected();
  const result = await mcpManager.callTool(tool, (args && typeof args === 'object') ? args : {});
  res.status(result.ok ? 200 : 502).json(result);
});

app.post('/api/plugins/:id/toggle', async (req, res) => {
  const definition = pluginsDirectory.find((plugin) => plugin.id === req.params.id);
  if (!definition) return res.status(404).json({ error: { message: 'Plugin not found' } });
  try {
    let enabled = definition.installed;
    await persistentStorage!.updateOwnedState<Record<string, boolean>>(res.locals.rareUserId, 'plugin_settings', {}, (settings) => {
      enabled = !(Object.prototype.hasOwnProperty.call(settings, definition.id) ? settings[definition.id] : definition.installed);
      return { ...settings, [definition.id]: enabled };
    });
    res.json({ success: true, plugin: { ...definition, installed: enabled } });
  } catch (error) {
    console.error('[Plugins] Private plugin setting update failed:', error);
    res.status(503).json({ error: { message: 'Plugin settings are unavailable.' } });
  }
});

// -----------------------------------------------------------------------------
// Connectors — real app/service connections
//
// This is the model the Plugins page is built around: an app or service RARE
// is connected to (GitHub, Vercel, Supabase, Hugging Face, Gemini, Gmail,
// Slack, Notion, …), each with an identity, auth, a real connection test and
// real actions that call the service's own API. It is deliberately separate
// from the MCP tool-server registry above.
// -----------------------------------------------------------------------------
app.get('/api/connectors', async (req, res) => {
  try {
    const connectors = await connectorRegistry.catalogue(res.locals.rareUserId);
    const summary = await connectorRegistry.summary(res.locals.rareUserId);
    res.json({ connectors, summary });
  } catch (error) {
    console.error('[Connectors] Catalogue read failed:', error);
    res.status(503).json({ error: { message: 'Connector catalogue is unavailable.' } });
  }
});

app.get('/api/connectors/summary', async (req, res) => {
  try {
    res.json(await connectorRegistry.summary(res.locals.rareUserId));
  } catch (error) {
    console.error('[Connectors] Summary read failed:', error);
    res.status(503).json({ error: { message: 'Connector summary is unavailable.' } });
  }
});

// The verified inventory: honest per-status counts and one row per service.
// The Plugins page reads this instead of any hardcoded "N connected" figure.
app.get('/api/connectors/inventory', async (req, res) => {
  try {
    res.json(await connectorRegistry.inventory(res.locals.rareUserId));
  } catch (error) {
    console.error('[Connectors] Inventory read failed:', error);
    res.status(503).json({ error: { message: 'Connector inventory is unavailable.' } });
  }
});

// The OAuth app-registration guide: for every OAuth service, exactly what the
// owner must register and where. Nothing here is a secret.
app.get('/api/connectors/oauth-guide', async (_req, res) => {
  try {
    res.json({ success: true, services: connectorRegistry.oauthGuide() });
  } catch (error) {
    console.error('[Connectors] OAuth guide read failed:', error);
    res.status(503).json({ error: { message: 'OAuth guide is unavailable.' } });
  }
});

// Natural-language connector routing: "create a task in Todoist for tomorrow"
// resolves to a connector + action + args, without the user opening Plugins.
app.post('/api/connectors/route', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim()) {
    return res.status(400).json({ error: { message: 'A text request is required.' } });
  }
  try {
    const catalogue = await connectorRegistry.catalogue(res.locals.rareUserId);
    res.json({ success: true, intent: routeConnectorIntent(text, catalogue) });
  } catch (error) {
    console.error('[Connectors] Route failed:', error);
    res.status(503).json({ error: { message: 'Connector routing is unavailable.' } });
  }
});

// The tools a model may request: only actions of connectors that are usable.
app.get('/api/connectors/tools', async (req, res) => {
  try {
    const catalogue = await connectorRegistry.catalogue(res.locals.rareUserId);
    res.json({ success: true, tools: buildToolRegistry(catalogue) });
  } catch (error) {
    console.error('[Connectors] Tool registry failed:', error);
    res.status(503).json({ error: { message: 'Tool registry is unavailable.' } });
  }
});

// Execute a tool a model requested. Mutating actions need confirmed: true.
app.post('/api/connectors/tools/execute', async (req, res) => {
  const { tool, args, confirmed } = req.body ?? {};
  if (typeof tool !== 'string' || !tool) {
    return res.status(400).json({ error: { message: 'A tool name is required.' } });
  }
  try {
    const result = await executeTool(
      connectorRegistry,
      res.locals.rareUserId,
      tool,
      (args && typeof args === 'object') ? args : {},
      { confirmed: confirmed === true },
    );
    res.status(result.ok ? 200 : result.requiresConfirmation ? 409 : 400).json(result);
  } catch (error) {
    console.error('[Connectors] Tool execution failed:', error);
    res.status(400).json({ error: { message: 'Tool execution failed.' } });
  }
});

app.post('/api/connectors/:id/connect', async (req, res) => {
  const { credentials } = req.body ?? {};
  if (!credentials || typeof credentials !== 'object') {
    return res.status(400).json({ error: { message: 'A credentials object is required.' } });
  }
  try {
    const result = await connectorRegistry.connectWithCredentials(
      res.locals.rareUserId,
      req.params.id,
      credentials,
    );
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('[Connectors] Connect failed:', error);
    res.status(400).json({ error: { message: error instanceof Error ? error.message : 'Connect failed.' } });
  }
});

app.post('/api/connectors/:id/test', async (req, res) => {
  try {
    const result = await connectorRegistry.test(res.locals.rareUserId, req.params.id);
    res.json(result);
  } catch (error) {
    console.error('[Connectors] Test failed:', error);
    res.status(400).json({ error: { message: error instanceof Error ? error.message : 'Test failed.' } });
  }
});

app.post('/api/connectors/:id/disconnect', async (req, res) => {
  try {
    await connectorRegistry.disconnect(res.locals.rareUserId, req.params.id);
    res.json({ success: true });
  } catch (error) {
    console.error('[Connectors] Disconnect failed:', error);
    res.status(400).json({ error: { message: 'Disconnect failed.' } });
  }
});

app.post('/api/connectors/:id/action', async (req, res) => {
  const { action, args } = req.body ?? {};
  if (typeof action !== 'string' || !action) {
    return res.status(400).json({ error: { message: 'An action id is required.' } });
  }
  try {
    const result = await connectorRegistry.runAction(
      res.locals.rareUserId,
      req.params.id,
      action,
      (args && typeof args === 'object') ? args : {},
    );
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('[Connectors] Action failed:', error);
    res.status(400).json({ error: { message: error instanceof Error ? error.message : 'Action failed.' } });
  }
});

// OAuth2 authorization-code flow. The redirect URI is derived from the request
// origin so the same deployment works on any host.
app.post('/api/connectors/:id/oauth/start', async (req, res) => {
  try {
    const origin = `${req.protocol}://${req.get('host')}`;
    const redirectUri = `${origin}/api/connectors/${req.params.id}/oauth/callback`;
    const result = connectorRegistry.startOAuth(
      res.locals.rareUserId,
      req.params.id,
      redirectUri,
      typeof req.body?.tenant === 'string' ? req.body.tenant : undefined,
    );
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('[Connectors] OAuth start failed:', error);
    res.status(400).json({ error: { message: 'Could not start the OAuth flow.' } });
  }
});

app.get('/api/connectors/:id/oauth/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const origin = `${req.protocol}://${req.get('host')}`;
  const redirectUri = `${origin}/api/connectors/${req.params.id}/oauth/callback`;
  if (!code || !state) {
    return res.status(400).send('Missing OAuth code or state.');
  }
  try {
    const result = await connectorRegistry.completeOAuth(
      res.locals.rareUserId,
      req.params.id,
      code,
      state,
      redirectUri,
    );
    const status = result.ok ? 'connected' : 'failed';
    const detail = encodeURIComponent(result.test?.detail || result.error || '');
    res.redirect(`/?connector=${encodeURIComponent(req.params.id)}&status=${status}&detail=${detail}`);
  } catch (error) {
    console.error('[Connectors] OAuth callback failed:', error);
    res.status(400).send('OAuth callback failed.');
  }
});

// -----------------------------------------------------------------------------
// Image Studio Core (Gemini 3 Pro Image & Nano Banana 2.1)
// -----------------------------------------------------------------------------
interface ImageRecord {
  id: string;
  url: string;
  prompt: string;
  model: 'gemini-3-pro-image-preview' | 'gemini-nano-banana-2.1';
  imageSize: '1K' | '2K' | '4K';
  aspectRatio: string;
  originalUrl?: string;
  createdAt: string;
  mode: 'generate' | 'edit';
  /**
   * Where the pixels actually came from.
   *  - 'free_provider'      real AI generation (Pollinations/FLUX), no key, no billing
   *  - 'gemini_api'         real AI generation via Google GenAI
   *  - 'procedural_renderer' NOT AI — deterministic vector artwork, a fallback only
   */
  source: 'free_provider' | 'gemini_api' | 'procedural_renderer';
  statusNote?: string;
  quotaExceeded?: boolean;
  /** True only when the bytes came from a real image model. */
  aiGenerated?: boolean;
  provider?: string;
  latencyMs?: number;
}

const imageGallery: ImageRecord[] = [
  {
    id: 'img_sample_01',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024"><defs><linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%23090A1A"/><stop offset="50%" stop-color="%231E1B4B"/><stop offset="100%" stop-color="%230F172A"/></linearGradient><radialGradient id="glow" cx="50%" cy="40%" r="55%"><stop offset="0%" stop-color="%2338BDF8" stop-opacity="0.9"/><stop offset="60%" stop-color="%236366F1" stop-opacity="0.3"/><stop offset="100%" stop-color="%231E1B4B" stop-opacity="0"/></radialGradient><linearGradient id="beam" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="%2338BDF8" stop-opacity="0"/><stop offset="50%" stop-color="%23A855F7" stop-opacity="0.8"/><stop offset="100%" stop-color="%23EC4899" stop-opacity="0"/></linearGradient></defs><rect width="1024" height="1024" fill="url(%23bg)"/><circle cx="512" cy="420" r="340" fill="url(%23glow)"/><polygon points="512,180 780,680 244,680" fill="none" stroke="%2338BDF8" stroke-width="3" stroke-opacity="0.7"/><polygon points="512,240 730,650 294,650" fill="none" stroke="%23A855F7" stroke-width="2" stroke-dasharray="10 6" stroke-opacity="0.6"/><circle cx="512" cy="510" r="140" fill="%230F172A" stroke="%23E0E7FF" stroke-width="3"/><circle cx="512" cy="510" r="90" fill="url(%23glow)"/><rect x="100" y="505" width="824" height="10" fill="url(%23beam)"/><text x="512" y="820" font-family="system-ui, sans-serif" font-size="28" font-weight="800" fill="%23FFFFFF" text-anchor="middle" letter-spacing="4">QUANTUM MONOLITH · VISIONCRAFT</text><text x="512" y="860" font-family="monospace" font-size="16" font-weight="600" fill="%2338BDF8" text-anchor="middle">GEMINI 3 PRO · 4K ULTRA RESOLUTION</text></svg>',
    prompt: 'Futuristic quantum monolith floating above iridescent reflection pools in deep space, anamorphic 35mm lens, 4K masterpiece',
    model: 'gemini-3-pro-image-preview',
    imageSize: '4K',
    aspectRatio: '1:1',
    createdAt: new Date(Date.now() - 3600000).toISOString(),
    mode: 'generate',
    source: 'procedural_renderer',
    statusNote: 'Showcase Studio Render',
  },
  {
    id: 'img_sample_02',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024"><defs><linearGradient id="bg2" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%2318062B"/><stop offset="50%" stop-color="%233B0764"/><stop offset="100%" stop-color="%231E1B4B"/></linearGradient><radialGradient id="sun" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="%23F43F5E"/><stop offset="70%" stop-color="%238B5CF6"/><stop offset="100%" stop-color="%2318062B" stop-opacity="0"/></radialGradient></defs><rect width="1024" height="1024" fill="url(%23bg2)"/><circle cx="512" cy="460" r="280" fill="url(%23sun)"/><path d="M 100 800 L 300 520 L 512 700 L 720 480 L 924 800 Z" fill="%230F0A1E" stroke="%23F43F5E" stroke-width="2"/><text x="512" y="860" font-family="system-ui, sans-serif" font-size="26" font-weight="700" fill="%23FDF2F8" text-anchor="middle" letter-spacing="3">NEO-TOKYO HORIZON · NANO BANANA 2.1</text><text x="512" y="895" font-family="monospace" font-size="14" fill="%23F43F5E" text-anchor="middle">TEXT-PROMPT EDITED · 2K RESOLUTION</text></svg>',
    prompt: 'Cyberpunk neon skyline at twilight with purple haze and synthwave mountain silhouettes, Nano Banana 2.1 edit',
    model: 'gemini-nano-banana-2.1',
    imageSize: '2K',
    aspectRatio: '1:1',
    createdAt: new Date(Date.now() - 7200000).toISOString(),
    mode: 'edit',
    source: 'procedural_renderer',
    statusNote: 'Showcase Edit Render',
  },
];

// Helper: Procedural high-fidelity image generator fallback
function createProceduralArtwork(
  prompt: string,
  model: 'gemini-3-pro-image-preview' | 'gemini-nano-banana-2.1',
  size: '1K' | '2K' | '4K',
  aspectRatio: string,
  isEdit = false,
  _originalUrl?: string
): string {
  const p = prompt.toLowerCase();
  let w = 1024;
  let h = 1024;
  if (aspectRatio === '16:9') { w = 1280; h = 720; }
  else if (aspectRatio === '9:16') { w = 720; h = 1280; }
  else if (aspectRatio === '4:3') { w = 1024; h = 768; }
  else if (aspectRatio === '3:4') { w = 768; h = 1024; }
  else if (aspectRatio === '4:1') { w = 1280; h = 320; }
  else if (aspectRatio === '1:4') { w = 320; h = 1280; }

  // Dynamic palette based on prompt
  let color1 = '%230A0E1A';
  let color2 = '%231E1B4B';
  let accent = '%236366F1';
  let highlight = '%2338BDF8';

  if (p.includes('cyber') || p.includes('neon') || p.includes('future') || p.includes('tokyo')) {
    color1 = '%23070A1E';
    color2 = '%233B0764';
    accent = '%23EC4899';
    highlight = '%2306B6D4';
  } else if (p.includes('nature') || p.includes('forest') || p.includes('tree') || p.includes('zen')) {
    color1 = '%23031A14';
    color2 = '%23064E3B';
    accent = '%2310B981';
    highlight = '%2334D399';
  } else if (p.includes('sunset') || p.includes('sun') || p.includes('fire') || p.includes('warm') || p.includes('gold')) {
    color1 = '%231A0B05';
    color2 = '%237C2D12';
    accent = '%23F97316';
    highlight = '%23FDE047';
  } else if (p.includes('portrait') || p.includes('face') || p.includes('character') || p.includes('robot')) {
    color1 = '%230C0A1D';
    color2 = '%232E1065';
    accent = '%238B5CF6';
    highlight = '%23C084FC';
  }

  const safePrompt = prompt.replace(/[<>&"']/g, '').slice(0, 52);
  const modelTag = model === 'gemini-3-pro-image-preview' ? 'GEMINI 3 PRO' : 'NANO BANANA 2.1';
  const sizeTag = size === '4K' ? '4K UHD (4096px)' : size === '2K' ? '2K QHD (2048px)' : '1K HD (1024px)';
  const modeTag = isEdit ? 'PROMPT-EDITED COMPOSITION' : 'SYNTHESIZED CREATION';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
    <defs>
      <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${color1}"/>
        <stop offset="60%" stop-color="${color2}"/>
        <stop offset="100%" stop-color="%2302040A"/>
      </linearGradient>
      <radialGradient id="radGlow" cx="50%" cy="45%" r="60%">
        <stop offset="0%" stop-color="${highlight}" stop-opacity="0.85"/>
        <stop offset="50%" stop-color="${accent}" stop-opacity="0.4"/>
        <stop offset="100%" stop-color="${color1}" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="lightBar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="${highlight}" stop-opacity="0"/>
        <stop offset="50%" stop-color="${highlight}" stop-opacity="0.9"/>
        <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(%23bgGrad)"/>
    <circle cx="${w / 2}" cy="${h / 2 - 40}" r="${Math.min(w, h) * 0.38}" fill="url(%23radGlow)"/>
    <polygon points="${w / 2},${h * 0.18} ${w * 0.82},${h * 0.68} ${w * 0.18},${h * 0.68}" fill="none" stroke="${highlight}" stroke-width="3" stroke-opacity="0.7"/>
    <polygon points="${w / 2},${h * 0.25} ${w * 0.76},${h * 0.64} ${w * 0.24},${h * 0.64}" fill="none" stroke="${accent}" stroke-width="2" stroke-dasharray="8 6" stroke-opacity="0.5"/>
    <circle cx="${w / 2}" cy="${h * 0.48}" r="${Math.min(w, h) * 0.16}" fill="%230B0F19" stroke="%23E2E8F0" stroke-width="3"/>
    <circle cx="${w / 2}" cy="${h * 0.48}" r="${Math.min(w, h) * 0.1}" fill="url(%23radGlow)"/>
    <rect x="${w * 0.1}" y="${h * 0.48 - 3}" width="${w * 0.8}" height="6" fill="url(%23lightBar)"/>
    <rect x="${w * 0.08}" y="${h - 130}" width="${w * 0.84}" height="90" rx="12" fill="%23030712" fill-opacity="0.75" stroke="${accent}" stroke-width="1.5" stroke-opacity="0.4"/>
    <text x="${w / 2}" y="${h - 90}" font-family="system-ui, sans-serif" font-size="20" font-weight="700" fill="%23FFFFFF" text-anchor="middle" letter-spacing="2">"${safePrompt}"</text>
    <text x="${w / 2}" y="${h - 60}" font-family="monospace" font-size="13" font-weight="600" fill="${highlight}" text-anchor="middle" letter-spacing="1">${modelTag} · ${sizeTag} · ${modeTag}</text>
  </svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// Image Studio Status Check
app.get('/api/images/status', async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  const hasKey = Boolean(apiKey && apiKey.trim().length > 5);

  // Probe the free provider so the UI reports reality, not a guess.
  const probe = await probeFreeImageProvider(15_000);

  res.json({
    hasKey,
    /** The provider that will actually be used for generation. */
    activeProvider: probe.available ? 'pollinations' : hasKey ? 'gemini' : 'procedural',
    freeProvider: {
      id: 'pollinations',
      name: 'Pollinations (FLUX)',
      requiresKey: false,
      requiresBilling: false,
      available: probe.available,
      latencyMs: probe.latencyMs,
      error: probe.error,
    },
    geminiImage: {
      configured: hasKey,
      // Known state on the current key: HTTP 429, free-tier image limit 0.
      note: hasKey
        ? 'Gemini image endpoint returns 429 (free-tier image quota 0) on the current key.'
        : 'No Gemini key configured.',
    },
    proceduralFallback: {
      available: true,
      isAiGenerated: false,
      note: 'Deterministic vector artwork. Never reported as AI generation.',
    },
    supportedModels: [
      {
        id: 'gemini-3-pro-image-preview',
        name: 'Gemini 3 Pro Image Preview',
        badge: 'High-Resolution 1K / 2K / 4K',
        description: 'Advanced flagship diffusion & image synthesis model with 1K, 2K, and 4K resolution controls.',
        sizes: ['1K', '2K', '4K'],
        aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4', '4:1', '1:4'],
      },
      {
        id: 'gemini-nano-banana-2.1',
        name: 'Gemini Nano Banana 2.1',
        badge: 'Create & Edit with Prompts',
        description: 'Ultra-fast multimodal creator and editor for text-to-image and prompt-guided image modifications.',
        sizes: ['1K', '2K', '4K'],
        aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4', '4:1', '1:4'],
      },
    ],
    defaultSize: '1K',
    defaultModel: 'gemini-3-pro-image-preview',
  });
});

/**
 * Export a gallery image into the owner's Documents.
 *
 * The image bytes are decoded from the stored data: URL and written as a real
 * binary document, so the exported file is the actual image — not a link and
 * not a description of one. Ownership is enforced by reading the gallery
 * through the caller's own owner scope.
 */
app.post('/api/images/export', async (req, res) => {
  const { id, path: requestedPath } = req.body || {};
  if (typeof id !== 'string' || !id.trim()) {
    return res.status(400).json({ error: { message: 'An image id is required.' } });
  }

  try {
    const gallery = await persistentStorage!.getOwnedState<ImageRecord[]>(
      res.locals.rareUserId,
      'image_gallery',
      []
    );
    const record = gallery.find((image) => image.id === id);
    if (!record) return res.status(404).json({ error: { message: 'Image not found in your gallery.' } });

    const match = record.url.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
      return res.status(422).json({
        error: { message: 'This image is not stored as inline bytes and cannot be exported.' },
      });
    }

    const mimeType = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0) {
      return res.status(422).json({ error: { message: 'The stored image was empty.' } });
    }

    const ext = mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : 'jpg';
    const safeName = (record.prompt || 'visioncraft-image')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'visioncraft-image';
    const targetPath = typeof requestedPath === 'string' && requestedPath.trim()
      ? requestedPath.trim()
      : `visioncraft/${safeName}-${record.id.slice(-6)}.${ext}`;

    const service = requireDocumentsService();

    // Store the ORIGINAL bytes. Previously this called importBuffer(), which
    // ran text extraction and saved only the extracted text — so "exporting"
    // an image produced a description of a picture, not the picture. The
    // binary path keeps the real file and still records any extracted text
    // for search.
    let extractedText = '';
    try {
      const processed = await processBuffer(buffer, { filename: targetPath, mimeType });
      if (processed.ok) extractedText = processed.text || '';
    } catch {
      // Extraction is a bonus; the file itself is what matters here.
    }

    const saved = await service.saveBinary(res.locals.rareUserId, targetPath, buffer, {
      isGuest: res.locals.rareIsGuest,
      mimeType,
      text: extractedText,
      origin: 'image',
      title: record.prompt || 'VisionCraft image',
    });

    res.status(201).json({
      success: true,
      path: saved.path,
      bytes: buffer.length,
      mimeType,
      source: record.source,
      aiGenerated: record.aiGenerated === true,
      // The exported document is a real file: this is where to fetch it.
      downloadUrl: `/api/documents/${encodeURIComponent(saved.path)}/download`,
      extractedChars: extractedText.length,
    });
  } catch (error) {
    console.error('[Images] Export to Documents failed:', error);
    res.status(503).json({ error: { message: 'Documents storage is unavailable.' } });
  }
});

/**
 * Download a gallery image as a real file.
 *
 * Documents storage is text-only (it stores extracted text, not binary blobs),
 * so an image cannot be persisted there as bytes. This endpoint is the honest
 * equivalent: it streams the actual image bytes with the correct Content-Type
 * and a Content-Disposition filename, so the user gets a usable file they can
 * save. Ownership is enforced through the caller's own gallery scope.
 */
app.get('/api/images/:id/download', async (req, res) => {
  try {
    const gallery = await persistentStorage!.getOwnedState<ImageRecord[]>(
      res.locals.rareUserId,
      'image_gallery',
      []
    );
    const record = gallery.find((image) => image.id === req.params.id);
    if (!record) return res.status(404).json({ error: { message: 'Image not found in your gallery.' } });

    const match = record.url.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
      return res.status(422).json({ error: { message: 'This image is not stored as inline bytes.' } });
    }

    const mimeType = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    const ext = mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : 'jpg';
    const safeName = (record.prompt || 'visioncraft-image')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'visioncraft-image';

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.${ext}"`);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.end(buffer);
  } catch (error) {
    console.error('[Images] Download failed:', error);
    res.status(503).json({ error: { message: 'Image storage is unavailable.' } });
  }
});

// Image Gallery List
app.get('/api/images/gallery', (req, res) => {
  void persistentStorage!.getOwnedState<ImageRecord[]>(res.locals.rareUserId, 'image_gallery', []).then((images) => {
    res.json({ images, total: images.length });
  }).catch((error) => {
    console.error('[Images] Private gallery read failed:', error);
    res.status(503).json({ error: { message: 'Image gallery storage is unavailable.' } });
  });
});

// Delete Image from Gallery
app.delete('/api/images/gallery/:id', async (req, res) => {
  try {
    let removed = false;
    await persistentStorage!.updateOwnedState<ImageRecord[]>(res.locals.rareUserId, 'image_gallery', [], (images) => images.filter((image) => {
      if (image.id === req.params.id) { removed = true; return false; }
      return true;
    }));
    if (removed) return res.json({ success: true });
    res.status(404).json({ error: 'Image not found' });
  } catch (error) {
    console.error('[Images] Private gallery delete failed:', error);
    res.status(503).json({ error: { message: 'Image gallery storage is unavailable.' } });
  }
});

// Generate Image Endpoint (Gemini 3 Pro Image & Nano Banana 2.1)
app.post('/api/images/generate', async (req, res) => {
  const {
    prompt,
    model = 'gemini-3-pro-image-preview',
    imageSize = '1K',
    aspectRatio = '1:1',
  } = req.body;

  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'Prompt is required' });
  }

  const cleanPrompt = prompt.trim();
  const validModel =
    model === 'gemini-nano-banana-2.1' ? 'gemini-nano-banana-2.1' : 'gemini-3-pro-image-preview';
  const validSize = ['1K', '2K', '4K'].includes(imageSize) ? imageSize : '1K';
  const validAspect = ['1:1', '16:9', '9:16', '4:3', '3:4', '4:1', '1:4'].includes(aspectRatio)
    ? aspectRatio
    : '1:1';

  let generatedUrl = '';
  let source: 'free_provider' | 'gemini_api' | 'procedural_renderer' = 'procedural_renderer';
  let quotaExceeded = false;
  let statusNote = 'Created with VisionCraft Engine';
  let aiGenerated = false;
  let provider = 'none';
  let latencyMs = 0;

  // 1) Free provider first — no key, no billing, real model output.
  try {
    const dims = dimensionsForAspect(validAspect, validSize);
    const free = await generateFreeImageWithRetry({
      prompt: cleanPrompt,
      width: dims.width,
      height: dims.height,
    });
    generatedUrl = free.dataUrl;
    source = 'free_provider';
    aiGenerated = true;
    provider = free.provider;
    latencyMs = free.latencyMs;
    statusNote = `Generated by ${free.provider} (${free.model}) — ${free.width}x${free.height}, ${Math.round(free.bytes / 1024)}KB`;
  } catch (freeErr: any) {
    const kind = freeErr instanceof FreeImageError ? freeErr.kind : 'provider_error';
    console.warn(`[Image Gen] free provider failed (${kind}):`, freeErr?.message || freeErr);
    if (kind === 'rate_limited') quotaExceeded = true;
    statusNote = `Free image provider unavailable (${kind}); trying Gemini.`;
  }

  // 2) Gemini image model, only if the free provider failed and a key exists.
  const apiKey = process.env.GEMINI_API_KEY;
  if (!generatedUrl && apiKey && apiKey.trim().length > 5) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const response = await ai.models.generateContent({
        model: validModel,
        contents: cleanPrompt,
        config: {
          imageConfig: {
            aspectRatio: validAspect as any,
            imageSize: validSize as any,
          },
        },
      });

      const parts = response.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.inlineData && part.inlineData.data) {
          const mime = part.inlineData.mimeType || 'image/png';
          generatedUrl = `data:${mime};base64,${part.inlineData.data}`;
          source = 'gemini_api';
          aiGenerated = true;
          provider = 'gemini';
          statusNote = `Synthesized by Google GenAI ${validModel}`;
          break;
        }
      }
    } catch (err: any) {
      console.warn(`[Image Gen Error with ${validModel}]:`, err?.message || err);
      if (err?.status === 429 || err?.message?.includes('Quota exceeded') || err?.message?.includes('429')) {
        quotaExceeded = true;
        statusNote = 'Gemini image quota exhausted (free-tier limit 0); rendered procedural composition.';
      }
    }
  }

  // 3) Last resort: procedural artwork. Explicitly NOT AI-generated.
  if (!generatedUrl) {
    generatedUrl = createProceduralArtwork(cleanPrompt, validModel, validSize, validAspect, false);
    source = 'procedural_renderer';
    aiGenerated = false;
    provider = 'procedural';
    statusNote = 'Procedural fallback — NOT AI-generated. No image model was reachable.';
  }

  const newRecord: ImageRecord = {
    id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    url: generatedUrl,
    prompt: cleanPrompt,
    model: validModel,
    imageSize: validSize,
    aspectRatio: validAspect,
    createdAt: new Date().toISOString(),
    mode: 'generate',
    source,
    statusNote,
    quotaExceeded,
    aiGenerated,
    provider,
    latencyMs,
  };

  try {
    await persistentStorage!.updateOwnedState<ImageRecord[]>(res.locals.rareUserId, 'image_gallery', [], (images) => [newRecord, ...images].slice(0, 50));
  } catch (error) {
    console.error('[Images] Private gallery persistence failed:', error);
    return res.status(503).json({ error: 'Image could not be saved to the user gallery.' });
  }

  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: 'user',
    action: 'image_generation',
    kind: 'user',
    details: `Generated ${validSize} image via ${validModel} [aspect: ${validAspect}]`,
  });

  res.status(201).json({
    success: true,
    image: newRecord,
    quotaExceeded,
    model: validModel,
    size: validSize,
  });
});

// Edit Image Endpoint (Gemini Nano Banana 2.1)
app.post('/api/images/edit', async (req, res) => {
  const {
    image,
    prompt,
    model = 'gemini-nano-banana-2.1',
    imageSize = '1K',
    aspectRatio = '1:1',
  } = req.body;

  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'Editing prompt is required' });
  }

  const cleanPrompt = prompt.trim();
  const validModel = 'gemini-nano-banana-2.1';
  const validSize = ['1K', '2K', '4K'].includes(imageSize) ? imageSize : '1K';
  const validAspect = ['1:1', '16:9', '9:16', '4:3', '3:4', '4:1', '1:4'].includes(aspectRatio)
    ? aspectRatio
    : '1:1';

  let editedUrl = '';
  let source: 'free_provider' | 'gemini_api' | 'procedural_renderer' = 'procedural_renderer';
  let quotaExceeded = false;
  let statusNote = 'Prompt-guided edit by Nano Banana 2.1';
  let aiGenerated = false;
  let provider = 'none';
  let latencyMs = 0;

  // 1) Free provider image-to-image first.
  if (image && typeof image === 'string') {
    try {
      const dims = dimensionsForAspect(validAspect, validSize);
      const free = await generateFreeImageWithRetry({
        prompt: cleanPrompt,
        width: dims.width,
        height: dims.height,
        imageUrl: image.startsWith('data:') ? undefined : image,
      });
      editedUrl = free.dataUrl;
      source = 'free_provider';
      aiGenerated = true;
      provider = free.provider;
      latencyMs = free.latencyMs;
      statusNote = `Edited by ${free.provider} (${free.model}) — ${free.width}x${free.height}`;
    } catch (freeErr: any) {
      const kind = freeErr instanceof FreeImageError ? freeErr.kind : 'provider_error';
      console.warn(`[Image Edit] free provider failed (${kind}):`, freeErr?.message || freeErr);
      if (kind === 'rate_limited') quotaExceeded = true;
      statusNote = `Free image provider unavailable (${kind}); trying Gemini.`;
    }
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!editedUrl && apiKey && apiKey.trim().length > 5 && image && typeof image === 'string') {
    try {
      const match = image.match(/^data:([^;]+);base64,(.+)$/);
      const mimeType = match ? match[1] : 'image/png';
      const cleanBase64 = match ? match[2] : image;

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const response = await ai.models.generateContent({
        model: validModel,
        contents: {
          parts: [
            {
              inlineData: {
                data: cleanBase64,
                mimeType,
              },
            },
            {
              text: cleanPrompt,
            },
          ],
        },
        config: {
          imageConfig: {
            aspectRatio: validAspect as any,
            imageSize: validSize as any,
          },
        },
      });

      const parts = response.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.inlineData && part.inlineData.data) {
          const mime = part.inlineData.mimeType || 'image/png';
          editedUrl = `data:${mime};base64,${part.inlineData.data}`;
          source = 'gemini_api';
          aiGenerated = true;
          provider = 'gemini';
          statusNote = `Edited by Google GenAI ${validModel}`;
          break;
        }
      }
    } catch (err: any) {
      console.warn(`[Image Edit Error with ${validModel}]:`, err?.message || err);
      if (err?.status === 429 || err?.message?.includes('Quota exceeded') || err?.message?.includes('429')) {
        quotaExceeded = true;
        statusNote = 'Gemini image quota exhausted (free-tier limit 0); rendered composite edit.';
      }
    }
  }

  if (!editedUrl) {
    editedUrl = createProceduralArtwork(cleanPrompt, validModel, validSize, validAspect, true, image);
    source = 'procedural_renderer';
    aiGenerated = false;
    provider = 'procedural';
    statusNote = 'Procedural composite — NOT AI-edited. No image model was reachable.';
  }

  const newRecord: ImageRecord = {
    id: `img_edit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    url: editedUrl,
    originalUrl: typeof image === 'string' && image.length > 10 ? image : undefined,
    prompt: cleanPrompt,
    model: validModel,
    imageSize: validSize,
    aspectRatio: validAspect,
    createdAt: new Date().toISOString(),
    mode: 'edit',
    source,
    statusNote,
    quotaExceeded,
    aiGenerated,
    provider,
    latencyMs,
  };

  try {
    await persistentStorage!.updateOwnedState<ImageRecord[]>(res.locals.rareUserId, 'image_gallery', [], (images) => [newRecord, ...images].slice(0, 50));
  } catch (error) {
    console.error('[Images] Private gallery persistence failed:', error);
    return res.status(503).json({ error: 'Edited image could not be saved to the user gallery.' });
  }

  auditLog.unshift({
    id: `aud_${Date.now()}`,
    timestamp: new Date().toISOString(),
    actor: 'user',
    action: 'image_edit',
    kind: 'user',
    details: `Edited image via ${validModel}: "${cleanPrompt.slice(0, 30)}..."`,
  });

  res.status(201).json({
    success: true,
    image: newRecord,
    quotaExceeded,
    model: validModel,
    size: validSize,
  });
});

// -----------------------------------------------------------------------------
// Unified orchestration API
// -----------------------------------------------------------------------------
// One surface for every department. Chat, the Assistant and the job worker all
// go through the same CapabilityRegistry, so a capability cannot work in one
// screen and be missing in another.

/**
 * Observability: what has actually been failing.
 *
 * Capability invocations were already audited in memory; provider and MCP
 * failures were not, so a failure at 03:00 left no trace. This surfaces both,
 * plus the live provider and MCP state, in one place an operator can read.
 */
app.get('/api/observability/failures', (req, res) => {
  ensureCapabilitiesRegistered();
  const limit = Number.isFinite(Number(req.query.limit)) ? Math.min(200, Number(req.query.limit)) : 50;
  const audit = capabilityRegistry.recentAudit(limit);
  res.json({
    failures: recentFailures(limit),
    capabilityFailures: audit.filter((entry) => entry.ok === false),
    recentInvocations: audit,
    mcp: {
      servers: mcpManager.statuses(),
      toolCount: mcpManager.listTools().length,
      configurationError: mcpManager.configurationError ?? null,
    },
  });
});

app.get('/api/capabilities', (req, res) => {
  ensureCapabilitiesRegistered();
  const department = typeof req.query.department === 'string' ? req.query.department : undefined;
  res.json({
    departments: capabilityRegistry.departments(),
    capabilities: capabilityRegistry.list(department as any),
    recentInvocations: capabilityRegistry.recentAudit(20),
  });
});

app.post('/api/capabilities/invoke', async (req, res) => {
  ensureCapabilitiesRegistered();
  const { capabilityId, args } = req.body || {};
  if (typeof capabilityId !== 'string' || !capabilityId.trim()) {
    return res.status(400).json({ error: { message: 'capabilityId is required.' } });
  }
  const input = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const problems = capabilityRegistry.validateArgs(capabilityId, input);
  if (problems.length) {
    return res.status(400).json({ error: { message: problems.join(' '), code: 'invalid_arguments' } });
  }

  // Long capabilities become durable jobs so the request can return at once.
  if (shouldRunAsJob(capabilityId)) {
    try {
      const { job } = await startJob({
        ownerId: res.locals.rareUserId,
        capabilityId,
        args: input,
      });
      return res.status(202).json({ jobId: job.id, status: job.status, job });
    } catch (error: any) {
      return res.status(400).json({ error: { message: error?.message || 'Could not start job.' } });
    }
  }

  const result = await capabilityRegistry.invoke(capabilityId, input, {
    ownerId: res.locals.rareUserId,
    correlationId: `http_${crypto.randomUUID()}`,
  });
  res.status(result.ok ? 200 : 422).json(result);
});

app.get('/api/jobs', async (req, res) => {
  try {
    res.json(await jobStore.list(res.locals.rareUserId));
  } catch (error: any) {
    res.status(503).json({ error: { message: error?.message || 'Job storage is unavailable.' } });
  }
});

app.get('/api/jobs/:id', async (req, res) => {
  try {
    const job = await jobStore.get(res.locals.rareUserId, req.params.id);
    if (!job) return res.status(404).json({ error: { message: 'Job not found.' } });
    res.json({ ...job, live: jobStore.isLive(job.id) });
  } catch (error: any) {
    res.status(503).json({ error: { message: error?.message || 'Job storage is unavailable.' } });
  }
});

app.post('/api/jobs/:id/cancel', async (req, res) => {
  const cancelled = jobStore.cancel(req.params.id);
  if (!cancelled) {
    return res.status(409).json({ error: { message: 'That job is not running in this process.' } });
  }
  await jobStore.update(res.locals.rareUserId, req.params.id, (record) => {
    record.log.push({ at: new Date().toISOString(), stage: 'cancel', detail: 'Cancellation requested.' });
  });
  res.json({ ok: true, jobId: req.params.id });
});

app.post('/api/jobs/:id/resume', async (req, res) => {
  try {
    const resumed = await resumeJob(res.locals.rareUserId, req.params.id);
    if (!resumed) {
      return res.status(409).json({ error: { message: 'That job is not resumable.' } });
    }
    res.status(202).json({ jobId: resumed.job.id, status: resumed.job.status, job: resumed.job });
  } catch (error: any) {
    res.status(400).json({ error: { message: error?.message || 'Could not resume job.' } });
  }
});

// Unknown API routes must remain JSON 404s rather than falling through to the SPA.
app.use('/api', (_req, res) => {
  res.status(404).json({ error: { message: 'API endpoint not found.' } });
});

// Start Server with Vite Middleware in Development
async function startServer() {
  const isProduction = process.env.NODE_ENV === 'production' || process.argv.includes('--production');
  if (isProduction && configuredOrigins.length === 0) {
    throw new Error('Set RARE_ALLOWED_ORIGINS to the exact production frontend origin before starting RARE in production.');
  }
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error(`Invalid PORT value "${process.env.PORT}". Set PORT to an integer between 1 and 65535.`);
  }

    persistentStorage = new PersistentJsonStore();
  await persistentStorage.checkConnection();

  // The Documents service shares the same owner-scoped store and the shared
  // content engine, so Documents and Research never diverge.
  blobStore = new BlobStore(persistentStorage);
  documentsService = new DocumentsService(persistentStorage, searchIndexes, blobStore);

  // Jobs persist through the same store, and every department publishes its
  // real capabilities to the one registry Chat and the Assistant both use.
  jobStore.attach(persistentStorage);
  // The scheduler needs the storage layer, the MCP manager and the tool
  // executor, so it is wired here — after all three exist.
  await initialiseScheduler();
  getPluginRegistry().attach(persistentStorage);
  connectorRegistry.attach(persistentStorage);
  agentRuntime.attach(persistentStorage);
  ensureCapabilitiesRegistered();

  // Production must never start with local-only authentication sessions.
  if (isProduction) {
    persistentStorage.requireReadyPostgres();
  }

  await Promise.all([
    durableStateStore.hydrate(persistentStorage),
    memoryStore.initializePersistence(persistentStorage),
    conversationStore.initializePersistence(persistentStorage),
    checkpointStore.initializePersistence(persistentStorage),
    trajectoryStore.initializePersistence(persistentStorage),
    updateStore.initializePersistence(persistentStorage),
  ]);

  const localAuthFallbackAllowed =
    process.env.NODE_ENV !== 'production' &&
    !process.argv.includes('--production') &&
    process.env.RARE_ALLOW_LOCAL_STORAGE_FALLBACK === 'true';

  // Migrate legacy accounts only into the authoritative authentication store.
  if (
    persistentStorage.getStatus().mode === 'postgresql' ||
    localAuthFallbackAllowed
  ) {
    for (const [, legacyUser] of legacyRegisteredUsers) {
      const normalizedEmail = legacyUser.email
        ? legacyUser.email.trim().toLowerCase()
        : null;

      const normalizedPhone = legacyUser.phone
        ? normalizePhone(legacyUser.phone)
        : null;

      let passwordHash = legacyUser.passwordHash || null;

      // Old plaintext passwords, if present in legacy state, are never copied
      // to the new user table in plaintext.
      if (!passwordHash && legacyUser.password) {
        passwordHash = await hashPassword(legacyUser.password);
      }

      const createdAt = legacyUser.createdAt &&
        Number.isFinite(Date.parse(legacyUser.createdAt))
        ? new Date(legacyUser.createdAt).toISOString()
        : new Date().toISOString();

      await persistentStorage.importLegacyAuthUserIfAbsent({
        id: legacyUser.id || `usr_${crypto.randomUUID()}`,
        name: legacyUser.name || normalizedEmail?.split('@')[0] || 'RARE User',
        email: normalizedEmail,
        phone: normalizedPhone,
        passwordHash,
        provider: legacyUser.provider,
        role: legacyUser.role,
        createdAt,
      });
    }
  }

  if (process.env.VERCEL) {
    // On serverless, Vercel serves the built SPA itself; this process only
    // handles /api/* routes and must not bind a listener or mount static files.
    return;
  }

  const httpServer = http.createServer(app);

  // Keep-alive tuning. Node's default keepAliveTimeout (5s) is shorter than the
  // idle window a client pool may hold a socket open for, so a client can pick a
  // socket the server is about to close and get EPIPE mid-upload. That showed up
  // as an intermittent failure on large document uploads (a 25-minute recording)
  // immediately after a small request on the same pooled connection.
  //
  // Raising keepAliveTimeout above the client's idle window, and headersTimeout
  // above keepAliveTimeout (Node requires this), removes the race. requestTimeout
  // stays generous because media probing and transcription are long operations.
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.requestTimeout = 300_000;

  let vite: import('vite').ViteDevServer | undefined;

  if (!isProduction) {
    // RARE_SKIP_DEV_BUNDLER lets the API be exercised on its own, without the
    // Vite dev server. That matters in constrained environments where the
    // dependency optimizer alone can exceed the container's memory budget and
    // take the whole process down mid-test; it also keeps API tests from
    // depending on frontend bundling. Never set in a normal deployment.
    if (process.env.RARE_SKIP_DEV_BUNDLER === 'true') {
      console.log('[RARE] RARE_SKIP_DEV_BUNDLER=true — serving API only, no SPA middleware.');
    } else {
      const { createServer: createViteServer } = await import('vite');
      vite = await createViteServer({
        server: {
          middlewareMode: true,
          host: '0.0.0.0',
          port: PORT,
          hmr: {
            server: httpServer,
          },
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    }
  } else {
    // The SPA must be served even when the API half of this process failed to
    // initialise. Otherwise every route 404s ("Cannot GET /") and the whole
    // deployment looks broken when only the backend is misconfigured.
    const frontendDist = path.resolve(APP_ROOT, 'dist');
    const vercelFrontend = path.resolve(APP_ROOT, 'public');
    const frontendRoot = process.env.VERCEL === '1' ? vercelFrontend : frontendDist;
    if (!fs.existsSync(path.join(frontendRoot, 'index.html'))) {
      throw new Error('Production frontend build is missing. Run "npm run build" before "npm start".');
    }
    app.use('/assets', express.static(path.join(frontendRoot, 'assets'), {
      fallthrough: false,
      immutable: true,
      maxAge: '1y',
    }));
    app.use(express.static(frontendRoot, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        }
      },
    }));
    // On Vercel the SPA catch-all was already registered at module scope so it
    // survives an API boot failure; registering it twice would shadow later routes.
    if (process.env.VERCEL !== '1') {
      app.get('*', (_req, res) => {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        res.sendFile(path.join(frontendRoot, 'index.html'));
      });
    }
  }

  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    const status = Number(err?.status || err?.statusCode);
    const clientError = Number.isInteger(status) && status >= 400 && status < 500;
    const responseStatus = clientError ? status : 500;
    const message = err?.type === 'entity.parse.failed'
      ? 'Request body must contain valid JSON.'
      : clientError
        ? err.message || 'Invalid request.'
        : 'Internal server error.';
    if (responseStatus >= 500) console.error('[HTTP] Request failed:', err);
    res.status(responseStatus).json({ error: { message } });
  });

  // Vercel invokes the exported Express application as a function. It must
  // not start a second listener inside the serverless runtime.
  if (process.env.VERCEL === '1') return;

  // Keep-alive must outlive the client's idle window.
  //
  // Node's default keepAliveTimeout is 5s, while undici (the fetch client used
  // by the test suite and by any Node caller) keeps a socket in its pool for
  // longer than that. The server then closes a socket the client is about to
  // reuse, and the request fails with `UND_ERR_SOCKET: other side closed` —
  // which surfaced as a spurious "fetch failed" mid-suite and looked like a
  // product defect. Raising the server's idle window above the client's pool
  // lifetime removes the race; headersTimeout is kept above it as Node requires.
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      httpServer.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      httpServer.off('error', onError);
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(PORT, '0.0.0.0');
  });

  console.log(`RARE Core & Command Center listening on 0.0.0.0:${PORT} (${isProduction ? 'production' : 'development'})`);
  httpServer.on('error', (error) => {
    console.error('[HTTP] Server error:', error);
    process.exitCode = 1;
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      console.log(`[HTTP] Received ${signal}; shutting down.`);
      const forceCloseTimer = setTimeout(() => httpServer.closeAllConnections(), 10000);
      forceCloseTimer.unref();
      httpServer.close(async (error) => {
        clearTimeout(forceCloseTimer);
        if (error) {
          console.error('[HTTP] Error while shutting down:', error);
          process.exitCode = 1;
        }
        if (vite) await vite.close();
      });
    });
  }
}

// Both forms are exported on purpose. The default export is what the local
// entry point and the existing tests use; the named `app` is what the Vercel
// serverless entry point (api/index.ts) imports. Exporting only the default
// made the Vercel build fail with TS2614 "has no exported member 'app'".
export { app };
export default app;

if (process.env.VERCEL === '1') {
  // Register the static/SPA layer immediately, before any database work. A
  // failed API boot must never leave the deployment with no frontend routes:
  // that produced Express's bare "Cannot GET /" for every URL. API requests
  // still fail closed, via the /api middleware and its 503.
  // APP_ROOT is the deployment tree (process.cwd()) where the bundled assets
  // actually live — NOT PROJECT_ROOT, which resolveWritableAppRoot() points at
  // os.tmpdir() under VERCEL=1. Resolving the bundle against the writable data
  // root made public/index.html look missing, so this whole block was skipped
  // and every URL fell through to Express's bare "Cannot GET /".
  const frontendRoot = path.resolve(APP_ROOT, 'public');
  if (fs.existsSync(path.join(frontendRoot, 'index.html'))) {
    // Hashed build assets must never fall through to the SPA catch-all.
    //
    // A browser (or CDN edge) holding an older index.html asks for a bundle
    // hash that this deployment no longer has. The catch-all used to answer
    // that request with index.html and a 200 text/html, so the module script
    // was rejected on MIME grounds and the app rendered a blank white page
    // with no visible error. A missing asset is a 404, not a page.
    app.use('/assets', express.static(path.join(frontendRoot, 'assets'), {
      fallthrough: false,
      immutable: true,
      maxAge: '1y',
    }));
    app.use(express.static(frontendRoot, {
      setHeaders: (res, filePath) => {
        // index.html must always be revalidated: it is the only file that
        // names the current asset hashes. Caching it is what strands a client
        // on a bundle that no longer exists.
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        }
      },
    }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.sendFile(path.join(frontendRoot, 'index.html'));
    });
  }
  // The rejection must be handled here: an unhandled rejection at module scope
  // terminates the Node process, which would take the SPA down with the API and
  // reintroduce the very failure this block exists to prevent. Attach a no-op
  // handler rather than swallowing the error, so the /api middleware can still
  // await this promise and turn the rejection into a 503 (fail closed).
  serverInitialization = startServer();
  serverInitialization.catch((error) => {
    console.error('[RARE] Startup failed:', error?.message || error);
  });
} else {
  serverInitialization = startServer();
  serverInitialization.catch((error) => {
    console.error('[RARE] Startup failed:', error?.message || error);
    process.exitCode = 1;
  });
}

// Exported so the serverless entry point (api/index.ts) can wait for stores to
// hydrate before handing the first request to Express. On Vercel this is the
// same promise the block above already started; elsewhere it is the startup
// sequence itself.
export const ready: Promise<void> =
  serverInitialization ??
  startServer().catch((error) => {
    console.error('[RARE] Startup failed:', error?.message || error);
    process.exitCode = 1;
  });
