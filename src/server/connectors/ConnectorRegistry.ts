/**
 * RARE — Connector Registry
 *
 * Owns the catalogue of connectors, per-owner credential storage, the OAuth2
 * authorization-code flow, connection tests and action dispatch.
 *
 * Storage model: credentials and OAuth tokens live in the owner-scoped
 * persistent store under `connector_connections`. Secrets are never returned
 * by the API — only which fields are present.
 *
 * Honesty model: a connector is `connected` only after a real test() call
 * succeeded. An OAuth connector with no token is `needs_oauth`; a token
 * connector with no credentials is `needs_credentials`. Nothing is ever
 * reported as working on the strength of a static flag.
 */

import crypto from 'crypto';
import type { PersistentJsonStore } from '../storage/PersistentJsonStore.js';
import type {
  ConnectorDefinition,
  ConnectorView,
  ConnectorStatus,
  ConnectorCategory,
  ConnectorAuthKind,
  ConnectorConnectionRecord,
  ConnectorCredentials,
  ConnectorContext,
  ConnectorTestResult,
  ConnectorActionResult,
} from './types.js';
import { fetchJson } from './http.js';
import { githubConnector } from './github.js';
import { vercelConnector } from './vercel.js';
import { supabaseConnector } from './supabase.js';
import { huggingfaceConnector } from './huggingface.js';
import { geminiConnector } from './gemini.js';
import { KEY_SERVICE_CONNECTORS } from './keyServices.js';
import { OAUTH_SERVICES, makeOAuthConnector } from './oauth.js';

const STATE_KEY = 'connector_connections';

/** The token-based connectors verified end-to-end against the real service. */
const TOKEN_CONNECTORS: ConnectorDefinition[] = [
  githubConnector,
  vercelConnector,
  supabaseConnector,
  huggingfaceConnector,
  geminiConnector,
  ...KEY_SERVICE_CONNECTORS,
];

/**
 * All connectors: verified token connectors first, then the OAuth catalogue.
 *
 * A service can appear in both lists — Notion, Trello, Discord and Telegram
 * have a real key/bot adapter AND a generic OAuth entry. The real adapter wins:
 * it has specific operations, whereas the OAuth entry only offers a generic
 * `api_call`. Without this dedupe the catalogue listed the same service twice
 * and the counts were inflated.
 */
const ALL_CONNECTORS: ConnectorDefinition[] = (() => {
  const seen = new Set<string>();
  const out: ConnectorDefinition[] = [];
  for (const def of [...TOKEN_CONNECTORS, ...OAUTH_SERVICES.map((spec) => makeOAuthConnector(spec))]) {
    if (seen.has(def.id)) continue;
    seen.add(def.id);
    out.push(def);
  }
  return out;
})();

/**
 * Services that are real and worth connecting, but for which RARE has no
 * adapter yet. They are listed so the owner can see the roadmap, and they are
 * reported as `available_in_catalogue` — never as connected, never counted as
 * an integration. Each carries the auth method the real service uses.
 */
export interface CatalogueOnlyEntry {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  docsUrl: string;
  authKind: ConnectorAuthKind;
  integrationMethod: string;
}

export const CATALOGUE_ONLY: CatalogueOnlyEntry[] = [
  { id: 'microsoft-outlook', name: 'Microsoft Outlook', category: 'communication', description: 'Mail, calendar and contacts via Microsoft Graph.', docsUrl: 'https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps', authKind: 'oauth2', integrationMethod: 'oauth2 (Microsoft Graph)' },
  { id: 'microsoft-teams', name: 'Microsoft Teams', category: 'communication', description: 'Channels, chats and messages via Microsoft Graph.', docsUrl: 'https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps', authKind: 'oauth2', integrationMethod: 'oauth2 (Microsoft Graph)' },
  { id: 'microsoft-onedrive', name: 'OneDrive', category: 'storage', description: 'Files and folders via Microsoft Graph.', docsUrl: 'https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps', authKind: 'oauth2', integrationMethod: 'oauth2 (Microsoft Graph)' },
  { id: 'sharepoint', name: 'SharePoint', category: 'storage', description: 'Sites, lists and documents.', docsUrl: 'https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps', authKind: 'oauth2', integrationMethod: 'oauth2 (Microsoft Graph)' },
  { id: 'box', name: 'Box', category: 'storage', description: 'Enterprise file storage and sharing.', docsUrl: 'https://app.box.com/developers/console', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'gitlab', name: 'GitLab', category: 'dev', description: 'Repositories, merge requests and pipelines.', docsUrl: 'https://gitlab.com/-/user_settings/personal_access_tokens', authKind: 'token', integrationMethod: 'personal access token' },
  { id: 'bitbucket', name: 'Bitbucket', category: 'dev', description: 'Repositories and pull requests.', docsUrl: 'https://bitbucket.org/account/settings/app-passwords/', authKind: 'basic', integrationMethod: 'app password' },
  { id: 'netlify', name: 'Netlify', category: 'dev', description: 'Sites, deploys and build logs.', docsUrl: 'https://app.netlify.com/user/applications#personal-access-tokens', authKind: 'token', integrationMethod: 'personal access token' },
  { id: 'cloudflare', name: 'Cloudflare', category: 'cloud', description: 'Zones, DNS and Workers.', docsUrl: 'https://dash.cloudflare.com/profile/api-tokens', authKind: 'token', integrationMethod: 'api token' },
  { id: 'dockerhub', name: 'Docker Hub', category: 'dev', description: 'Repositories, tags and image metadata.', docsUrl: 'https://hub.docker.com/settings/security', authKind: 'token', integrationMethod: 'personal access token' },
  { id: 'jira', name: 'Jira', category: 'dev', description: 'Issues, sprints and projects.', docsUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens', authKind: 'basic', integrationMethod: 'api token + email' },
  { id: 'postman', name: 'Postman', category: 'dev', description: 'Collections, environments and monitors.', docsUrl: 'https://web.postman.co/settings/me/api-keys', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'mongodb', name: 'MongoDB Atlas', category: 'data', description: 'Clusters, databases and collections.', docsUrl: 'https://cloud.mongodb.com/v2#/account/publicApi', authKind: 'api-key', integrationMethod: 'api key (public/private)' },
  { id: 'redis', name: 'Redis Cloud', category: 'data', description: 'Databases and keys.', docsUrl: 'https://app.redislabs.com/#/account/api-keys', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'firebase', name: 'Firebase', category: 'data', description: 'Firestore, Auth and Hosting.', docsUrl: 'https://console.firebase.google.com/', authKind: 'oauth2', integrationMethod: 'service account' },
  { id: 'neon', name: 'Neon', category: 'data', description: 'Serverless Postgres projects and branches.', docsUrl: 'https://console.neon.tech/app/settings/api-keys', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'planetscale', name: 'PlanetScale', category: 'data', description: 'Serverless MySQL databases.', docsUrl: 'https://app.planetscale.com/settings/service-tokens', authKind: 'token', integrationMethod: 'service token' },
  { id: 'pinecone', name: 'Pinecone', category: 'data', description: 'Vector indexes for embeddings.', docsUrl: 'https://app.pinecone.io/organizations/-/projects/-/keys', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'weaviate', name: 'Weaviate', category: 'data', description: 'Vector database.', docsUrl: 'https://console.weaviate.cloud/', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'qdrant', name: 'Qdrant', category: 'data', description: 'Vector similarity search.', docsUrl: 'https://cloud.qdrant.io/', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'aws', name: 'Amazon Web Services', category: 'cloud', description: 'S3, Lambda, EC2 and more.', docsUrl: 'https://console.aws.amazon.com/iam/home#/security_credentials', authKind: 'api-key', integrationMethod: 'access key + secret' },
  { id: 'azure', name: 'Microsoft Azure', category: 'cloud', description: 'Resource groups, VMs and storage.', docsUrl: 'https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps', authKind: 'oauth2', integrationMethod: 'service principal' },
  { id: 'gcp', name: 'Google Cloud', category: 'cloud', description: 'Compute, storage and BigQuery.', docsUrl: 'https://console.cloud.google.com/iam-admin/serviceaccounts', authKind: 'oauth2', integrationMethod: 'service account' },
  { id: 'stripe', name: 'Stripe', category: 'finance', description: 'Payments, customers and invoices.', docsUrl: 'https://dashboard.stripe.com/apikeys', authKind: 'api-key', integrationMethod: 'secret key' },
  { id: 'paypal', name: 'PayPal', category: 'finance', description: 'Payments and transactions.', docsUrl: 'https://developer.paypal.com/dashboard/applications', authKind: 'oauth2', integrationMethod: 'oauth2 (client credentials)' },
  { id: 'paystack', name: 'Paystack', category: 'finance', description: 'Payments across Africa.', docsUrl: 'https://dashboard.paystack.com/#/settings/developers', authKind: 'api-key', integrationMethod: 'secret key' },
  { id: 'flutterwave', name: 'Flutterwave', category: 'finance', description: 'Payments and transfers.', docsUrl: 'https://dashboard.flutterwave.com/settings/apis', authKind: 'api-key', integrationMethod: 'secret key' },
  { id: 'shopify', name: 'Shopify', category: 'commerce', description: 'Products, orders and customers.', docsUrl: 'https://partners.shopify.com/', authKind: 'oauth2', integrationMethod: 'oauth2 (per-shop)' },
  { id: 'quickbooks', name: 'QuickBooks', category: 'finance', description: 'Accounting, invoices and expenses.', docsUrl: 'https://developer.intuit.com/app/developer/dashboard', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'xero', name: 'Xero', category: 'finance', description: 'Accounting and invoicing.', docsUrl: 'https://developer.xero.com/app/manage', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'figma', name: 'Figma', category: 'media', description: 'Design files, components and comments.', docsUrl: 'https://www.figma.com/developers/api#access-tokens', authKind: 'token', integrationMethod: 'personal access token' },
  { id: 'canva', name: 'Canva', category: 'media', description: 'Designs and assets.', docsUrl: 'https://www.canva.com/developers/', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'youtube', name: 'YouTube', category: 'media', description: 'Videos, playlists and analytics.', docsUrl: 'https://console.cloud.google.com/apis/credentials', authKind: 'oauth2', integrationMethod: 'oauth2 (Google)' },
  { id: 'spotify', name: 'Spotify', category: 'media', description: 'Playlists, tracks and playback.', docsUrl: 'https://developer.spotify.com/dashboard', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'vimeo', name: 'Vimeo', category: 'media', description: 'Video hosting and metadata.', docsUrl: 'https://developer.vimeo.com/apps', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'cloudinary', name: 'Cloudinary', category: 'media', description: 'Image and video transformation.', docsUrl: 'https://console.cloudinary.com/settings/api-keys', authKind: 'api-key', integrationMethod: 'api key + secret' },
  { id: 'zapier', name: 'Zapier', category: 'automation', description: 'Trigger and manage Zaps.', docsUrl: 'https://developer.zapier.com/', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'make', name: 'Make', category: 'automation', description: 'Scenario automation.', docsUrl: 'https://www.make.com/en/help/apps', authKind: 'api-key', integrationMethod: 'api token' },
  { id: 'n8n', name: 'n8n', category: 'automation', description: 'Self-hosted workflow automation.', docsUrl: 'https://docs.n8n.io/api/', authKind: 'api-key', integrationMethod: 'api key (self-hosted)' },
  { id: 'ifttt', name: 'IFTTT', category: 'automation', description: 'Applets and webhooks.', docsUrl: 'https://ifttt.com/maker_webhooks', authKind: 'api-key', integrationMethod: 'webhook key' },
  { id: 'home-assistant', name: 'Home Assistant', category: 'automation', description: 'Smart-home entities and services.', docsUrl: 'https://developers.home-assistant.io/docs/api/rest/', authKind: 'token', integrationMethod: 'long-lived access token' },
  { id: 'philips-hue', name: 'Philips Hue', category: 'automation', description: 'Lights, scenes and groups.', docsUrl: 'https://developers.meethue.com/', authKind: 'api-key', integrationMethod: 'application key' },
  { id: 'google-maps', name: 'Google Maps', category: 'other', description: 'Places, geocoding and directions.', docsUrl: 'https://console.cloud.google.com/apis/credentials', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'amadeus', name: 'Amadeus', category: 'other', description: 'Flight offers and hotel search.', docsUrl: 'https://developers.amadeus.com/self-service', authKind: 'api-key', integrationMethod: 'api key + secret' },
  { id: 'ticktick', name: 'TickTick', category: 'productivity', description: 'Tasks, lists and due dates.', docsUrl: 'https://developer.ticktick.com/manage', authKind: 'oauth2', integrationMethod: 'oauth2 (developer app required)' },
  { id: 'clickup', name: 'ClickUp', category: 'productivity', description: 'Tasks, lists and spaces.', docsUrl: 'https://app.clickup.com/settings/apps', authKind: 'token', integrationMethod: 'personal api token' },
  { id: 'asana', name: 'Asana', category: 'productivity', description: 'Projects, tasks and teams.', docsUrl: 'https://app.asana.com/0/my-apps', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'monday', name: 'Monday.com', category: 'productivity', description: 'Boards, items and columns.', docsUrl: 'https://developer.monday.com/apps', authKind: 'api-key', integrationMethod: 'api token' },
  { id: 'coda', name: 'Coda', category: 'productivity', description: 'Docs, tables and automations.', docsUrl: 'https://coda.io/account', authKind: 'api-key', integrationMethod: 'api token' },
  { id: 'dropbox', name: 'Dropbox', category: 'storage', description: 'Files and folders.', docsUrl: 'https://www.dropbox.com/developers/apps', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'hubspot', name: 'HubSpot', category: 'commerce', description: 'Contacts, deals and marketing.', docsUrl: 'https://developers.hubspot.com/', authKind: 'oauth2', integrationMethod: 'oauth2 / private app token' },
  { id: 'salesforce', name: 'Salesforce', category: 'commerce', description: 'CRM objects and reports.', docsUrl: 'https://developer.salesforce.com/', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'zendesk', name: 'Zendesk', category: 'commerce', description: 'Support tickets and users.', docsUrl: 'https://developer.zendesk.com/', authKind: 'oauth2', integrationMethod: 'oauth2 / api token' },
  { id: 'mailchimp', name: 'Mailchimp', category: 'commerce', description: 'Audiences and campaigns.', docsUrl: 'https://us1.admin.mailchimp.com/account/api/', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'wordpress', name: 'WordPress', category: 'commerce', description: 'Posts, pages and media.', docsUrl: 'https://developer.wordpress.com/apps/', authKind: 'oauth2', integrationMethod: 'oauth2 / application password' },
  { id: 'sentry', name: 'Sentry', category: 'observability', description: 'Errors, issues and releases.', docsUrl: 'https://sentry.io/settings/account/api/auth-tokens/', authKind: 'token', integrationMethod: 'auth token' },
  { id: 'datadog', name: 'Datadog', category: 'observability', description: 'Metrics, logs and monitors.', docsUrl: 'https://app.datadoghq.com/organization-settings/api-keys', authKind: 'api-key', integrationMethod: 'api key + app key' },
  { id: 'pagerduty', name: 'PagerDuty', category: 'observability', description: 'Incidents and on-call schedules.', docsUrl: 'https://developer.pagerduty.com/', authKind: 'api-key', integrationMethod: 'api key' },
  { id: 'okta', name: 'Okta', category: 'observability', description: 'Identity and user management.', docsUrl: 'https://developer.okta.com/', authKind: 'api-key', integrationMethod: 'api token' },
  { id: 'auth0', name: 'Auth0', category: 'observability', description: 'Authentication and user management.', docsUrl: 'https://manage.auth0.com/dashboard', authKind: 'api-key', integrationMethod: 'client credentials' },
  { id: 'fitbit', name: 'Fitbit', category: 'other', description: 'Activity, sleep and heart rate.', docsUrl: 'https://dev.fitbit.com/apps', authKind: 'oauth2', integrationMethod: 'oauth2' },
  { id: 'strava', name: 'Strava', category: 'other', description: 'Activities and segments.', docsUrl: 'https://www.strava.com/settings/api', authKind: 'oauth2', integrationMethod: 'oauth2' },
];

const BY_ID = new Map(ALL_CONNECTORS.map((c) => [c.id, c]));

export interface OAuthStartResult {
  ok: boolean;
  authorizeUrl?: string;
  error?: string;
  /** True when the server lacks the client id/secret env vars. */
  needsAppRegistration?: boolean;
}

export class ConnectorRegistry {
  private storage: PersistentJsonStore | undefined;
  /** Short-lived OAuth state values, keyed by state → { connectorId, ownerId, verifier }. */
  private oauthStates = new Map<string, { connectorId: string; ownerId: string; createdAt: number; tenant?: string }>();

  attach(storage: PersistentJsonStore): void {
    this.storage = storage;
  }

  private requireStorage(): PersistentJsonStore {
    if (!this.storage) throw new Error('Connector storage is not initialised.');
    return this.storage;
  }

  list(): ConnectorDefinition[] {
    return ALL_CONNECTORS;
  }

  get(id: string): ConnectorDefinition | undefined {
    return BY_ID.get(id);
  }

  private async readAll(ownerId: string): Promise<Record<string, ConnectorConnectionRecord>> {
    return this.requireStorage().getOwnedState<Record<string, ConnectorConnectionRecord>>(
      ownerId,
      STATE_KEY,
      {},
    );
  }

  private async writeOne(ownerId: string, record: ConnectorConnectionRecord): Promise<void> {
    await this.requireStorage().updateOwnedState<Record<string, ConnectorConnectionRecord>>(
      ownerId,
      STATE_KEY,
      {},
      (current) => ({ ...current, [record.connectorId]: record }),
    );
  }

  private async removeOne(ownerId: string, connectorId: string): Promise<void> {
    await this.requireStorage().updateOwnedState<Record<string, ConnectorConnectionRecord>>(
      ownerId,
      STATE_KEY,
      {},
      (current) => {
        const next = { ...current };
        delete next[connectorId];
        return next;
      },
    );
  }

  private buildContext(ownerId: string, record?: ConnectorConnectionRecord): ConnectorContext {
    return {
      ownerId,
      credentials: (record?.credentials as ConnectorCredentials) || {},
      oauth: record?.oauth,
      fetchJson,
    };
  }

  /**
   * Derive the honest status of one connector from real signals only.
   *
   * The rule the whole system rests on: `connected` is returned ONLY when a
   * real test() call succeeded. Everything else is a truthful description of
   * what is missing. A catalogue entry with no adapter is never connected.
   */
  private deriveStatus(
    def: ConnectorDefinition,
    record: ConnectorConnectionRecord | undefined,
    oauthReady: boolean,
  ): { status: ConnectorStatus; reason?: string; connected: boolean } {
    const required = def.credentialFields.filter((f) => f.required).map((f) => f.key);
    const present = record?.fieldsPresent || [];
    const hasAllRequired = required.every((k) => present.includes(k));

    if (def.authKind === 'oauth2') {
      if (record?.oauth?.accessToken) {
        if (record.connected) {
          const tested = (def.liveTestedOperations || []).length > 0;
          return {
            status: tested ? 'functional_verified' : 'connected',
            connected: true,
          };
        }
        const detail = record.lastTestDetail || '';
        if (/HTTP 40[13]/.test(detail)) {
          return { status: 'permission_denied', connected: false, reason: detail };
        }
        if (/HTTP 5\d\d|Network error/i.test(detail)) {
          return { status: 'temporarily_unavailable', connected: false, reason: detail };
        }
        return { status: 'partially_functional', connected: false, reason: detail || 'Authorised but the last test failed.' };
      }
      if (!oauthReady) {
        return {
          status: 'oauth_app_registration_required',
          connected: false,
          reason: `The server needs ${def.oauth?.clientIdEnv} and ${def.oauth?.clientSecretEnv} — register an OAuth app with ${def.name} once.`,
        };
      }
      return {
        status: 'awaiting_owner_authorisation',
        connected: false,
        reason: 'OAuth app is registered — click Authorise to grant access.',
      };
    }

    // Token / api-key / basic connector.
    if (record?.connected) {
      const tested = (def.liveTestedOperations || []).length > 0;
      return { status: tested ? 'functional_verified' : 'connected', connected: true };
    }
    if (record && hasAllRequired) {
      const detail = record.lastTestDetail || '';
      if (/HTTP 40[13]/.test(detail)) return { status: 'permission_denied', connected: false, reason: detail };
      if (/HTTP 429/.test(detail)) return { status: 'temporarily_unavailable', connected: false, reason: detail };
      if (/HTTP 5\d\d|Network error/i.test(detail)) return { status: 'temporarily_unavailable', connected: false, reason: detail };
      return { status: 'connected_untested', connected: false, reason: detail || 'Credentials saved but the last test failed.' };
    }
    if (required.length === 0) {
      // A keyless service (e.g. arXiv) is usable without credentials.
      return { status: 'authentication_required', connected: false, reason: 'No credential required — run a test to verify.' };
    }
    return { status: 'credentials_required', connected: false, reason: `Needs ${required.join(', ')}.` };
  }

  /** The catalogue as the UI sees it, with live status per connector. */
  async catalogue(ownerId: string): Promise<ConnectorView[]> {
    const records = await this.readAll(ownerId);
    const views: ConnectorView[] = ALL_CONNECTORS.map((def) => {
      const record = records[def.id];
      const oauthReady =
        def.authKind === 'oauth2'
          ? Boolean(def.oauth && process.env[def.oauth.clientIdEnv] && process.env[def.oauth.clientSecretEnv])
          : false;
      const derived = this.deriveStatus(def, record, oauthReady);
      const required = def.credentialFields.filter((f) => f.required).map((f) => f.key);
      const present = record?.fieldsPresent || [];
      const missing: string[] = [];
      if (def.authKind === 'oauth2') {
        if (!oauthReady) missing.push(`${def.oauth?.clientIdEnv}, ${def.oauth?.clientSecretEnv}`);
        if (!record?.oauth?.accessToken) missing.push('owner authorisation');
      } else {
        for (const k of required) if (!present.includes(k)) missing.push(k);
      }
      const operationsImplemented = def.capabilities.map((c) => c.id);
      const operationsLiveTested = def.liveTestedOperations || [];
      return {
        id: def.id,
        name: def.name,
        category: def.category,
        description: def.description,
        docsUrl: def.docsUrl,
        authKind: def.authKind,
        integrationMethod: def.integrationMethod,
        credentialFields: def.credentialFields,
        capabilities: def.capabilities,
        status: derived.status,
        connected: derived.connected,
        accountLabel: record?.accountLabel,
        lastTestAt: record?.lastTestAt,
        lastTestOk: record?.lastTestOk,
        lastTestDetail: record?.lastTestDetail,
        oauthReady: def.authKind === 'oauth2' ? oauthReady : undefined,
        reason: derived.reason,
        hasAdapter: true,
        authImplemented: true,
        credentialsConfigured: def.authKind === 'oauth2' ? Boolean(record?.oauth?.accessToken) : required.every((k) => present.includes(k)),
        ownerAuthorised: def.authKind === 'oauth2' ? Boolean(record?.oauth?.accessToken) : present.length > 0,
        operationsImplemented,
        operationsLiveTested,
        missing,
        usable: derived.connected,
      };
    });

    // Catalogue-only services: real, listed, but with no adapter yet. They are
    // reported honestly as `available_in_catalogue` and are never counted as
    // integrations. A service that already has an adapter (or an OAuth entry)
    // is skipped, so nothing is listed twice.
    for (const entry of CATALOGUE_ONLY) {
      if (BY_ID.has(entry.id)) continue;
      views.push({
        id: entry.id,
        name: entry.name,
        category: entry.category,
        description: entry.description,
        docsUrl: entry.docsUrl,
        authKind: entry.authKind,
        integrationMethod: entry.integrationMethod,
        credentialFields: [],
        capabilities: [],
        status: 'available_in_catalogue',
        connected: false,
        reason: 'Listed in the catalogue; RARE has no adapter for this service yet.',
        hasAdapter: false,
        authImplemented: false,
        credentialsConfigured: false,
        ownerAuthorised: false,
        operationsImplemented: [],
        operationsLiveTested: [],
        missing: ['adapter implementation'],
        usable: false,
      });
    }
    return views;
  }

  /**
   * The verified inventory: honest counts per status, plus the rows.
   * This is what the Plugins page and the report read — never a hardcoded
   * "147 services connected" figure.
   */
  async inventory(ownerId: string): Promise<{
    counts: Record<string, number>;
    totals: {
      catalogueEntries: number;
      withAdapter: number;
      connected: number;
      functionalVerified: number;
      awaitingOwnerAction: number;
      catalogueOnly: number;
    };
    rows: ConnectorView[];
  }> {
    const rows = await this.catalogue(ownerId);
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
    const withAdapter = rows.filter((r) => r.hasAdapter).length;
    const connected = rows.filter((r) => r.connected).length;
    const functionalVerified = rows.filter((r) => r.status === 'functional_verified').length;
    const awaitingOwnerAction = rows.filter((r) =>
      ['oauth_app_registration_required', 'awaiting_owner_authorisation', 'credentials_required', 'authentication_required'].includes(r.status),
    ).length;
    return {
      counts,
      totals: {
        catalogueEntries: rows.length,
        withAdapter,
        connected,
        functionalVerified,
        awaitingOwnerAction,
        catalogueOnly: rows.filter((r) => !r.hasAdapter).length,
      },
      rows,
    };
  }

  /** Save credentials (token/api-key connectors) and immediately test them. */
  async connectWithCredentials(
    ownerId: string,
    connectorId: string,
    credentials: ConnectorCredentials,
  ): Promise<{ ok: boolean; test: ConnectorTestResult; view?: ConnectorView }> {
    const def = this.get(connectorId);
    if (!def) throw new Error(`Unknown connector: ${connectorId}`);
    if (def.authKind === 'oauth2') throw new Error('This connector uses OAuth; start the OAuth flow instead.');

    const existing = (await this.readAll(ownerId))[connectorId];
    const merged: ConnectorCredentials = { ...(existing?.credentials || {}) };
    for (const field of def.credentialFields) {
      const value = credentials[field.key];
      if (typeof value === 'string' && value.trim()) merged[field.key] = value.trim();
    }
    const fieldsPresent = def.credentialFields
      .filter((f) => merged[f.key])
      .map((f) => f.key);

    const record: ConnectorConnectionRecord = {
      connectorId,
      connected: false,
      fieldsPresent,
      credentials: merged,
      connectedAt: existing?.connectedAt,
    };

    const test = await def.test(this.buildContext(ownerId, record));
    record.connected = test.ok;
    record.lastTestAt = new Date().toISOString();
    record.lastTestOk = test.ok;
    record.lastTestDetail = test.detail;
    if (test.ok) {
      record.connectedAt = record.connectedAt || new Date().toISOString();
      record.accountLabel = (test.evidence?.login as string) || (test.evidence?.username as string) || test.detail;
    }
    await this.writeOne(ownerId, record);
    const view = (await this.catalogue(ownerId)).find((v) => v.id === connectorId);
    return { ok: test.ok, test, view };
  }

  /** Re-run the connection test for a saved connector. */
  async test(ownerId: string, connectorId: string): Promise<{ ok: boolean; test: ConnectorTestResult }> {
    const def = this.get(connectorId);
    if (!def) throw new Error(`Unknown connector: ${connectorId}`);
    const record = (await this.readAll(ownerId))[connectorId];
    if (!record) return { ok: false, test: { ok: false, detail: 'Not connected yet.' } };
    const test = await def.test(this.buildContext(ownerId, record));
    record.connected = test.ok;
    record.lastTestAt = new Date().toISOString();
    record.lastTestOk = test.ok;
    record.lastTestDetail = test.detail;
    if (test.ok) {
      record.accountLabel = (test.evidence?.login as string) || (test.evidence?.username as string) || test.detail;
    }
    await this.writeOne(ownerId, record);
    return { ok: test.ok, test };
  }

  async disconnect(ownerId: string, connectorId: string): Promise<void> {
    await this.removeOne(ownerId, connectorId);
  }

  /** Dispatch a real action against the connected service. */
  async runAction(
    ownerId: string,
    connectorId: string,
    actionId: string,
    args: Record<string, unknown>,
  ): Promise<ConnectorActionResult> {
    const def = this.get(connectorId);
    if (!def) return { ok: false, action: actionId, error: `Unknown connector: ${connectorId}` };
    const record = (await this.readAll(ownerId))[connectorId];
    if (!record) return { ok: false, action: actionId, error: 'Connector is not connected.' };
    return def.action(actionId, args, this.buildContext(ownerId, record));
  }

  // ---------------------------------------------------------------------------
  // OAuth2 authorization-code flow
  // ---------------------------------------------------------------------------

  /** Build the provider authorize URL and remember the state. */
  startOAuth(ownerId: string, connectorId: string, redirectUri: string, tenant?: string): OAuthStartResult {
    const base = this.get(connectorId);
    if (!base || base.authKind !== 'oauth2' || !base.oauth) {
      return { ok: false, error: 'This connector does not use OAuth.' };
    }
    // Tenant-hosted services need the tenant before any URL is valid.
    const spec = OAUTH_SERVICES.find((s) => s.id === connectorId);
    if (spec?.tenantPlaceholder && !(tenant || '').trim()) {
      return { ok: false, error: `Enter your ${spec.tenantLabel || 'tenant'} first.` };
    }
    const def = spec ? makeOAuthConnector(spec, tenant) : base;
    if (!def.oauth) return { ok: false, error: 'This connector does not use OAuth.' };
    const clientId = process.env[def.oauth.clientIdEnv];
    const clientSecret = process.env[def.oauth.clientSecretEnv];
    if (!clientId || !clientSecret) {
      return {
        ok: false,
        needsAppRegistration: true,
        error: `Register an OAuth app with ${def.name} and set ${def.oauth.clientIdEnv} and ${def.oauth.clientSecretEnv} on the server.`,
      };
    }
    const state = crypto.randomBytes(24).toString('base64url');
    this.oauthStates.set(state, { connectorId, ownerId, createdAt: Date.now(), tenant });
    // Prune old states.
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [k, v] of this.oauthStates) if (v.createdAt < cutoff) this.oauthStates.delete(k);

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
    });
    if (def.oauth.scopes.length) params.set('scope', def.oauth.scopes.join(' '));
    for (const [k, v] of Object.entries(def.oauth.extraAuthParams || {})) params.set(k, v);
    return { ok: true, authorizeUrl: `${def.oauth.authorizeUrl}?${params.toString()}` };
  }

  /** Exchange the authorization code for tokens and test the connection. */
  async completeOAuth(
    ownerId: string,
    connectorId: string,
    code: string,
    state: string,
    redirectUri: string,
  ): Promise<{ ok: boolean; test?: ConnectorTestResult; error?: string }> {
    const base = this.get(connectorId);
    if (!base || base.authKind !== 'oauth2' || !base.oauth) return { ok: false, error: 'Not an OAuth connector.' };
    const pending = this.oauthStates.get(state);
    if (!pending || pending.connectorId !== connectorId || pending.ownerId !== ownerId) {
      return { ok: false, error: 'Invalid or expired OAuth state. Start the flow again.' };
    }
    this.oauthStates.delete(state);
    const spec = OAUTH_SERVICES.find((s) => s.id === connectorId);
    const def = spec ? makeOAuthConnector(spec, pending.tenant) : base;
    if (!def.oauth) return { ok: false, error: 'Not an OAuth connector.' };

    const clientId = process.env[def.oauth.clientIdEnv];
    const clientSecret = process.env[def.oauth.clientSecretEnv];
    if (!clientId || !clientSecret) return { ok: false, error: 'OAuth app credentials are not configured.' };

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
    });
    const tokenRes = await fetchJson<any>(def.oauth.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    if (!tokenRes.ok || !tokenRes.data?.access_token) {
      return { ok: false, error: `Token exchange failed: HTTP ${tokenRes.status} ${tokenRes.text.slice(0, 200)}` };
    }
    const record: ConnectorConnectionRecord = {
      connectorId,
      connected: false,
      fieldsPresent: [],
      oauth: {
        accessToken: tokenRes.data.access_token,
        refreshToken: tokenRes.data.refresh_token,
        expiresAt: tokenRes.data.expires_in ? Date.now() + tokenRes.data.expires_in * 1000 : undefined,
        scope: tokenRes.data.scope,
        tokenType: tokenRes.data.token_type,
      },
    };
    const test = await def.test(this.buildContext(ownerId, record));
    record.connected = test.ok;
    record.lastTestAt = new Date().toISOString();
    record.lastTestOk = test.ok;
    record.lastTestDetail = test.detail;
    if (test.ok) {
      record.connectedAt = new Date().toISOString();
      record.accountLabel = (test.evidence?.account as string) || test.detail;
    }
    await this.writeOne(ownerId, record);
    return { ok: test.ok, test };
  }

  /**
   * The OAuth app-registration guide (mandate Part B.7).
   *
   * For every OAuth service: the official developer portal, the exact redirect
   * URI to register, the scopes RARE requests, the env var names the server
   * expects, and whether a free account is enough. This is what the owner needs
   * to register RARE as an application — nothing here is a secret, and no
   * credential is requested until the method is known.
   */
  oauthGuide(): Array<{
    id: string;
    name: string;
    portal: string;
    redirectUri: string;
    scopes: string[];
    clientIdEnv: string;
    clientSecretEnv: string;
    freeAccountSufficient: boolean;
    note: string;
  }> {
    return OAUTH_SERVICES.map((spec) => ({
      id: spec.id,
      name: spec.name,
      portal: spec.docsUrl,
      redirectUri: `/api/connectors/${spec.id}/oauth/callback`,
      scopes: spec.scopes,
      clientIdEnv: spec.clientIdEnv,
      clientSecretEnv: spec.clientSecretEnv,
      freeAccountSufficient: true,
      note: spec.tenantPlaceholder
        ? `Tenant-hosted: the owner supplies their ${spec.tenantLabel || 'tenant'} before authorising.`
        : 'Register an app at the portal, add the redirect URI, then set the two env vars.',
    }));
  }

  /** Summary counts for the Plugins badge. */
  async summary(ownerId: string): Promise<{
    total: number;
    connected: number;
    needsOAuth: number;
    needsCredentials: number;
    verifiedTokenConnectors: number;
    functionalVerified: number;
    catalogueOnly: number;
  }> {
    const views = await this.catalogue(ownerId);
    return {
      total: views.length,
      connected: views.filter((v) => v.connected).length,
      needsOAuth: views.filter((v) =>
        ['oauth_app_registration_required', 'awaiting_owner_authorisation'].includes(v.status),
      ).length,
      needsCredentials: views.filter((v) => v.status === 'credentials_required').length,
      verifiedTokenConnectors: TOKEN_CONNECTORS.length,
      functionalVerified: views.filter((v) => v.status === 'functional_verified').length,
      catalogueOnly: views.filter((v) => !v.hasAdapter).length,
    };
  }
}
