#!/usr/bin/env node
/**
 * Persistence proof: a model preference survives a full server restart.
 *
 * Phase 1 (before restart): sign in, set a model, print the account id.
 * Phase 2 (after restart): sign in again with the same credentials, read the
 * preference back. If it is still there, it was persisted in Postgres, not held
 * in process memory.
 */
const BASE = process.env.RARE_BASE || 'http://127.0.0.1:4599';
const phase = process.argv[2];
const email = process.env.PROOF_EMAIL;
const password = 'Rare-Test-Pass-2026!';

class Client {
  constructor() { this.jar = {}; this.csrf = ''; }
  get cookie() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', Origin: BASE, ...(opts.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && (opts.method || 'GET').toUpperCase() !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const res = await fetch(BASE + path, { ...opts, headers });
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      this.jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
      if (pair.startsWith('rare_csrf=')) this.csrf = decodeURIComponent(pair.slice(i + 1).trim());
    }
    const h = res.headers.get('x-csrf-token'); if (h) this.csrf = h;
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body };
  }
}

const c = new Client();
if (phase === 'set') {
  const s = await c.req('/api/user/signup', { method: 'POST', body: JSON.stringify({ email, password, name: 'Proof' }) });
  if (s.status !== 200) { console.log('signup failed', s.status, JSON.stringify(s.body)); process.exit(1); }
  const m = await c.req('/api/user/model', { method: 'POST', body: JSON.stringify({ modelId: 'groq:openai/gpt-oss-120b' }) });
  console.log('set:', m.status, JSON.stringify(m.body));
  process.exit(m.status === 200 ? 0 : 1);
} else {
  const l = await c.req('/api/user/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  if (l.status !== 200) { console.log('login failed', l.status, JSON.stringify(l.body)); process.exit(1); }
  const g = await c.req('/api/user/model');
  console.log('after restart:', g.status, 'selected=', g.body?.selected);
  process.exit(g.body?.selected === 'groq:openai/gpt-oss-120b' ? 0 : 1);
}
