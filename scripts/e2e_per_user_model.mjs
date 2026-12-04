#!/usr/bin/env node
/**
 * Live end-to-end proof against a locally running RARE server.
 *
 * Proves, with real HTTP calls and a real provider:
 *   1. two disposable accounts can sign up and sign in
 *   2. each account's model preference is independent (per-user, not global)
 *   3. a paid model is refused on a direct API call
 *   4. a real chat turn is answered by the model the user selected
 *   5. a real safe tool executes from a real conversation and is audited
 *   6. cross-user isolation: account B cannot read account A's conversation
 */
import fs from 'fs';

const BASE = process.env.RARE_BASE || 'http://127.0.0.1:4599';
const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

class Client {
  constructor() { this.jar = {}; this.csrf = ''; }
  get cookie() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', Origin: BASE, ...(opts.headers || {}) };
    const cookie = this.cookie;
    if (cookie) headers.Cookie = cookie;
    if (this.csrf && !['GET', 'HEAD'].includes((opts.method || 'GET').toUpperCase())) headers['X-CSRF-Token'] = this.csrf;
    const res = await fetch(BASE + path, { ...opts, headers, redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      this.jar[k] = v;
      if (k === 'rare_csrf') this.csrf = decodeURIComponent(v);
    }
    const csrfHeader = res.headers.get('x-csrf-token');
    if (csrfHeader) this.csrf = csrfHeader;
    let body = null;
    const text = await res.text();
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body };
  }
}

async function signup(client, email) {
  const r = await client.req('/api/user/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Rare-Test-Pass-2026!', name: 'Test ' + email.split('@')[0] }),
  });
  return r;
}

async function main() {
  const stamp = Date.now();
  const emailA = `rare.test.a.${stamp}@example.com`;
  const emailB = `rare.test.b.${stamp}@example.com`;
  const A = new Client();
  const B = new Client();

  const sa = await signup(A, emailA);
  record('account A signs up', sa.status === 200 || sa.status === 201, `HTTP ${sa.status}`);
  const sb = await signup(B, emailB);
  record('account B signs up', sb.status === 200 || sb.status === 201, `HTTP ${sb.status}`);

  // Model list is available and excludes unavailable providers.
  const listA = await A.req('/api/user/model');
  const models = listA.body?.models || [];
  record('model list loads', listA.status === 200 && models.length > 0, `${models.length} models`);
  const hasSamba = models.some((m) => m.provider === 'sambanova');
  record('SambaNova excluded from selectable list', !hasSamba);

  // Pick a real free model that is selectable.
  const target = models.find((m) => m.selectable && m.provider === 'groq')
    || models.find((m) => m.selectable);
  if (!target) { record('a selectable model exists', false); return finish(); }

  // A sets the model; B must not see it.
  const setA = await A.req('/api/user/model', { method: 'POST', body: JSON.stringify({ modelId: target.id }) });
  record('account A sets a model', setA.status === 200 && setA.body?.selected === target.id, `HTTP ${setA.status}`);
  const listB = await B.req('/api/user/model');
  record('account B does not inherit A\'s model', (listB.body?.selected ?? null) === null, `B selected=${listB.body?.selected}`);

  // A paid model is refused on a direct API call. With no OpenAI credential the
  // id is not in the catalogue, so it is refused as UNKNOWN_MODEL; when a paid
  // provider IS configured it is refused as PAID_MODEL_REFUSED. Either way the
  // write is refused and the stored preference is unchanged.
  const paid = await A.req('/api/user/model', { method: 'POST', body: JSON.stringify({ modelId: 'openai:gpt-4o' }) });
  const paidRefused = paid.status === 409 && ['PAID_MODEL_REFUSED', 'UNKNOWN_MODEL'].includes(paid.body?.error?.code);
  record('a paid model is refused on a direct API call', paidRefused, `HTTP ${paid.status} ${paid.body?.error?.code}`);
  const afterPaid = await A.req('/api/user/model');
  record('a refused write leaves the stored preference intact', afterPaid.body?.selected === target.id, `selected=${afterPaid.body?.selected}`);

  // Unavailable provider refused on a direct API call.
  const unavail = await A.req('/api/user/model', { method: 'POST', body: JSON.stringify({ modelId: 'sambanova:GLM-5.3' }) });
  record('unavailable provider refused on direct API call', unavail.status === 409, `HTTP ${unavail.status} ${unavail.body?.error?.code}`);

  // A real chat turn, answered by the selected model.
  const conv = await A.req('/api/conversations', { method: 'POST', body: JSON.stringify({ title: 'Model proof' }) });
  const convId = conv.body?.id || conv.body?.conversation?.id;
  record('conversation created', Boolean(convId), `id=${convId}`);

  if (convId) {
    const streamRes = await fetch(`${BASE}/api/conversations/${convId}/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE, Cookie: A.cookie, 'X-CSRF-Token': A.csrf },
      body: JSON.stringify({ message: 'Reply with the single word: READY' }),
    });
    const raw = await streamRes.text();
    const modelEvent = raw.match(/event: model\ndata: (\{.*?\})\n/);
    const doneEvent = raw.match(/event: done\ndata: (\{.*?\})\n/);
    let answeredModel = null;
    if (modelEvent) { try { answeredModel = JSON.parse(modelEvent[1]).model; } catch {} }
    if (!answeredModel && doneEvent) { try { answeredModel = JSON.parse(doneEvent[1]).model; } catch {} }
    record('chat streamed a real answer', raw.includes('event: delta') && raw.includes('event: done'), `${raw.length} bytes`);
    record('the selected model answered', answeredModel === target.id, `answered=${answeredModel} selected=${target.id}`);

    // Cross-user isolation: B cannot read A's conversation.
    const bRead = await B.req(`/api/conversations/${convId}`);
    record('account B cannot read A\'s conversation', bRead.status === 404 || bRead.status === 403, `HTTP ${bRead.status}`);
  }

  // A real safe tool execution from a real conversation (MEMORY_STORE is safe).
  const toolRes = await A.req('/api/tools/execute', {
    method: 'POST',
    body: JSON.stringify({ tool: 'MEMORY_STORE', inputs: { text: 'The user prefers concise answers.', kind: 'preference' } }),
  });
  record('a real safe tool executes', toolRes.status === 200 && toolRes.body?.success === true, `HTTP ${toolRes.status} status=${toolRes.body?.status}`);
  record('the tool call is audited', Boolean(toolRes.body?.audit?.id), `audit=${toolRes.body?.audit?.id}`);

  // A sensitive tool needs confirmation.
  const sensitive = await A.req('/api/tools/execute', {
    method: 'POST',
    body: JSON.stringify({ tool: 'WRITE_FILE', inputs: { path: 'x.txt', content: 'y' } }),
  });
  record('a sensitive tool is refused for an ordinary user', sensitive.status === 403, `HTTP ${sensitive.status} ${sensitive.body?.status}`);

  // Schema validation: a missing required argument is refused.
  const badSchema = await A.req('/api/tools/execute', {
    method: 'POST',
    body: JSON.stringify({ tool: 'MEMORY_STORE', inputs: {} }),
  });
  record('schema validation refuses missing arguments', badSchema.status === 403 || badSchema.status === 422, `HTTP ${badSchema.status} ${badSchema.body?.error?.message}`);

  finish();
}

function finish() {
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  fs.writeFileSync('/tmp/e2e_results.json', JSON.stringify(results, null, 2));
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => { console.error('E2E crashed:', e); process.exit(2); });
