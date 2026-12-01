/**
 * Connector status, inventory and routing tests.
 *
 * The point of these tests is the honesty guarantee: a connector must never be
 * reported as connected without a real test() success, a catalogue entry with
 * no adapter must never count as an integration, and a model must never be able
 * to execute a mutating action without confirmation.
 */

import { ConnectorRegistry, CATALOGUE_ONLY } from '../src/server/connectors/ConnectorRegistry.js';
import { routeConnectorIntent, buildToolRegistry, executeTool } from '../src/server/connectors/connectorRouter.js';
import { classifyHttpFailure } from '../src/server/connectors/apiKeyFactory.js';
import type { ConnectorView } from '../src/server/connectors/types.js';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++;
  } else {
    failed++;
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  }
}

/** A registry backed by an empty in-memory store. */
function emptyRegistry(): ConnectorRegistry {
  const r = new ConnectorRegistry();
  r.attach({
    getOwnedState: async <T,>(_o: string, _k: string, initial: T) => initial,
    updateOwnedState: async <T,>(_o: string, _k: string, initial: T) => initial,
  } as any);
  return r;
}

async function main() {
  const registry = emptyRegistry();
  const catalogue = await registry.catalogue('test-owner');

  // --- 1. Nothing is connected without a real test -------------------------
  check('no connector is connected on an empty store', catalogue.every((c) => !c.connected));
  check('no connector is usable on an empty store', catalogue.every((c) => !c.usable));
  check(
    'no connector reports functional_verified on an empty store',
    catalogue.every((c) => c.status !== 'functional_verified'),
  );

  // --- 2. Catalogue-only entries are never integrations --------------------
  const catalogueOnly = catalogue.filter((c) => !c.hasAdapter);
  check('catalogue-only entries exist', catalogueOnly.length > 0);
  check(
    'catalogue-only entries are available_in_catalogue',
    catalogueOnly.every((c) => c.status === 'available_in_catalogue'),
  );
  check('catalogue-only entries are not usable', catalogueOnly.every((c) => !c.usable));
  check(
    'catalogue-only entries have no operations',
    catalogueOnly.every((c) => c.operationsImplemented.length === 0),
  );

  // --- 3. OAuth entries without a registered app say so --------------------
  const oauth = catalogue.filter((c) => c.authKind === 'oauth2' && c.hasAdapter);
  check('oauth connectors exist', oauth.length > 0);
  const oauthUnregistered = oauth.filter((c) => !c.oauthReady);
  check(
    'unregistered oauth connectors report oauth_app_registration_required',
    oauthUnregistered.every((c) => c.status === 'oauth_app_registration_required'),
  );
  check(
    'unregistered oauth connectors name the missing env vars',
    oauthUnregistered.every((c) => c.missing.some((m) => /CLIENT_ID|CLIENT_SECRET/.test(m))),
  );

  // --- 4. Key connectors without credentials say which field is missing ----
  const keyConnectors = catalogue.filter((c) => c.hasAdapter && c.authKind !== 'oauth2' && c.credentialFields.some((f) => f.required));
  check('key connectors exist', keyConnectors.length > 0);
  check(
    'key connectors without credentials report credentials_required',
    keyConnectors.every((c) => c.status === 'credentials_required'),
  );
  check(
    'key connectors list the missing credential field',
    keyConnectors.every((c) => c.missing.length > 0),
  );

  // --- 5. No duplicate ids -------------------------------------------------
  const ids = catalogue.map((c) => c.id);
  check('catalogue has no duplicate ids', new Set(ids).size === ids.length);

  // --- 6. Inventory totals are internally consistent -----------------------
  const inv = await registry.inventory('test-owner');
  check('inventory rows match catalogue length', inv.rows.length === catalogue.length);
  check('inventory connected count is zero on empty store', inv.totals.connected === 0);
  check(
    'inventory withAdapter + catalogueOnly = catalogueEntries',
    inv.totals.withAdapter + inv.totals.catalogueOnly === inv.totals.catalogueEntries,
  );
  const statusSum = Object.values(inv.counts).reduce((a, b) => a + b, 0);
  check('status counts sum to the catalogue size', statusSum === inv.totals.catalogueEntries);

  // --- 7. HTTP failure classification --------------------------------------
  check('401 classifies as permission_denied', classifyHttpFailure(401, 'nope').kind === 'permission_denied');
  check('403 classifies as permission_denied', classifyHttpFailure(403, 'nope').kind === 'permission_denied');
  check('429 classifies as rate_limited', classifyHttpFailure(429, 'slow down').kind === 'rate_limited');
  check('503 classifies as unavailable', classifyHttpFailure(503, 'down').kind === 'unavailable');
  check('400 classifies as error', classifyHttpFailure(400, 'bad').kind === 'error');

  // --- 8. Natural-language routing ----------------------------------------
  const todoist = routeConnectorIntent('Create a task in Todoist for tomorrow', catalogue);
  check('routes a Todoist task request', todoist.connectorId === 'todoist', todoist.reason);
  check('picks create_task', todoist.actionId === 'create_task', String(todoist.actionId));
  check('marks it as needing confirmation', todoist.requiresConfirmation === true);
  check('extracts the due date', todoist.args.due_string === 'tomorrow', JSON.stringify(todoist.args));
  check('reports why it is blocked', Boolean(todoist.blockedReason));

  const gmail = routeConnectorIntent('Search my Gmail for the invoice', catalogue);
  check('routes a Gmail search', gmail.connectorId === 'google-gmail', gmail.reason);

  const weather = routeConnectorIntent('What is the weather in Lagos?', catalogue);
  check('routes a weather request', weather.connectorId === 'openweather', weather.reason);
  check('extracts the city', String(weather.args.city || '').toLowerCase().includes('lagos'), JSON.stringify(weather.args));

  const github = routeConnectorIntent('Create an issue in GitHub', catalogue);
  check('routes a GitHub issue', github.connectorId === 'github', github.reason);
  check('picks create_issue', github.actionId === 'create_issue', String(github.actionId));

  const nothing = routeConnectorIntent('Tell me a joke about cats', catalogue);
  check('returns no connector for an unrelated request', nothing.connectorId === undefined);
  check('reports zero confidence when nothing matched', nothing.confidence === 0);

  // --- 9. Tool registry exposes only usable connectors --------------------
  const tools = buildToolRegistry(catalogue);
  check('no tools are exposed when nothing is connected', tools.length === 0);

  const fakeConnected: ConnectorView[] = [
    {
      ...catalogue.find((c) => c.id === 'todoist')!,
      status: 'functional_verified',
      connected: true,
      usable: true,
    },
  ];
  const connectedTools = buildToolRegistry(fakeConnected);
  check('a connected connector exposes its actions', connectedTools.length > 0);
  check(
    'tool names are connector__action',
    connectedTools.every((t) => t.name.includes('__')),
  );
  check(
    'mutating actions are marked',
    connectedTools.some((t) => t.mutating),
  );

  // --- 10. executeTool refuses an unconnected connector -------------------
  const refused = await executeTool(registry, 'test-owner', 'todoist__create_task', { content: 'x' });
  check('executeTool refuses an unconnected connector', refused.ok === false);
  check('executeTool explains why', Boolean(refused.error));

  const malformed = await executeTool(registry, 'test-owner', 'nonsense', {});
  check('executeTool rejects a malformed tool name', malformed.ok === false);

  // --- 11. A mutating action needs confirmation ---------------------------
  // Simulate a connected connector by stubbing the catalogue.
  const stub = new ConnectorRegistry();
  stub.attach({
    getOwnedState: async <T,>(_o: string, _k: string, initial: T) => initial,
    updateOwnedState: async <T,>(_o: string, _k: string, initial: T) => initial,
  } as any);
  (stub as any).catalogue = async () => fakeConnected;
  (stub as any).runAction = async () => ({ ok: true, action: 'create_task', data: { id: '1' } });
  const needsConfirm = await executeTool(stub, 'test-owner', 'todoist__create_task', { content: 'x' });
  check('mutating action without confirmation is refused', needsConfirm.ok === false);
  check('refusal asks for confirmation', needsConfirm.requiresConfirmation === true);
  const confirmed = await executeTool(stub, 'test-owner', 'todoist__create_task', { content: 'x' }, { confirmed: true });
  check('mutating action with confirmation runs', confirmed.ok === true);

  // --- 12. Catalogue-only list is real services ---------------------------
  check('catalogue-only list is non-empty', CATALOGUE_ONLY.length > 0);
  check(
    'every catalogue-only entry has a docs URL',
    CATALOGUE_ONLY.every((e) => /^https?:\/\//.test(e.docsUrl)),
  );

  console.log(`\nConnector status tests: ${passed} passed, ${failed} failed`);
  if (failed) {
    for (const f of failures) console.log(`  FAIL: ${f}`);
    throw new Error(`${failed} connector status test(s) failed`);
  }
}

/** Entry point for the shared test runner. */
export async function runConnectorStatusTests(): Promise<void> {
  passed = 0;
  failed = 0;
  failures.length = 0;
  await main();
}

// Allow running this file directly for a focused check.
if (process.argv[1] && process.argv[1].endsWith('test_connector_status.ts')) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
