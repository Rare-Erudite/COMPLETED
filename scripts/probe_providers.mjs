#!/usr/bin/env node
/**
 * Live provider probe — real inference only, no placeholders.
 *
 * Sends one small chat completion to each configured provider and records the
 * HTTP status, the model that answered and the first characters of the reply.
 * Secrets are read from the environment and never printed.
 */
import fs from 'fs';

const out = [];

function redact(s) {
  if (typeof s !== 'string') return s;
  return s.replace(/(sk-[A-Za-z0-9_-]{6,}|gsk_[A-Za-z0-9]{6,}|hf_[A-Za-z0-9]{6,}|AQ\.[A-Za-z0-9_-]{6,})/g, '***');
}

async function timed(fn) {
  const t = Date.now();
  try {
    const r = await fn();
    return { ...r, ms: Date.now() - t };
  } catch (e) {
    return { ok: false, error: redact(String(e?.message || e)), ms: Date.now() - t };
  }
}

async function post(url, headers, body, timeoutMs = 25000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    return { status: res.status, text };
  } finally {
    clearTimeout(timer);
  }
}

const CHAT = [{ role: 'user', content: 'Reply with exactly: PROBE_OK' }];

// ---- Groq ----
if (process.env.GROQ_API_KEY) {
  out.push(await timed(async () => {
    const r = await post('https://api.groq.com/openai/v1/chat/completions',
      { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      { model: 'openai/gpt-oss-120b', messages: CHAT, max_tokens: 12, temperature: 0 });
    let answer = '';
    try { answer = JSON.parse(r.text)?.choices?.[0]?.message?.content ?? ''; } catch {}
    return { provider: 'groq', model: 'openai/gpt-oss-120b', status: r.status, ok: r.status === 200 && !!answer, answer: redact(answer).slice(0, 60), body: r.status === 200 ? undefined : redact(r.text).slice(0, 240) };
  }));
} else out.push({ provider: 'groq', ok: false, error: 'no credential' });

// ---- Gemini: list models, then probe candidates ----
if (process.env.GEMINI_API_KEY) {
  const key = process.env.GEMINI_API_KEY;
  const listed = await timed(async () => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${key}`, { signal: ctrl.signal });
    clearTimeout(t);
    const j = await res.json();
    const ids = (j.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace('models/', ''));
    return { provider: 'gemini-list', status: res.status, ok: res.status === 200, count: ids.length, ids: ids.slice(0, 60) };
  });
  out.push({ ...listed, ids: undefined, idCount: listed.ids?.length });

  const candidates = ['gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
  for (const m of candidates) {
    out.push(await timed(async () => {
      const r = await post(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${key}`,
        {}, { contents: [{ parts: [{ text: 'Reply with exactly: PROBE_OK' }] }], generationConfig: { maxOutputTokens: 12, temperature: 0 } });
      let answer = '';
      try { answer = JSON.parse(r.text)?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') ?? ''; } catch {}
      return { provider: 'gemini', model: m, status: r.status, ok: r.status === 200 && !!answer, answer: redact(answer).slice(0, 60), body: r.status === 200 ? undefined : redact(r.text).slice(0, 200) };
    }));
  }
} else out.push({ provider: 'gemini', ok: false, error: 'no credential' });

// ---- OpenRouter free tier ----
if (process.env.OPENROUTER_API_KEY) {
  out.push(await timed(async () => {
    const r = await post('https://openrouter.ai/api/v1/chat/completions',
      { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'HTTP-Referer': 'https://rareproject.vercel.app', 'X-Title': 'RARE' },
      { model: 'meta-llama/llama-3.3-70b-instruct:free', messages: CHAT, max_tokens: 12 });
    let answer = '';
    try { answer = JSON.parse(r.text)?.choices?.[0]?.message?.content ?? ''; } catch {}
    return { provider: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free', status: r.status, ok: r.status === 200 && !!answer, answer: redact(answer).slice(0, 60), body: r.status === 200 ? undefined : redact(r.text).slice(0, 240) };
  }));
} else out.push({ provider: 'openrouter', ok: false, error: 'no credential' });

// ---- NVIDIA ----
if (process.env.NVIDIA_API_KEY) {
  out.push(await timed(async () => {
    const r = await post('https://integrate.api.nvidia.com/v1/chat/completions',
      { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` },
      { model: 'meta/llama-3.3-70b-instruct', messages: CHAT, max_tokens: 12 });
    let answer = '';
    try { answer = JSON.parse(r.text)?.choices?.[0]?.message?.content ?? ''; } catch {}
    return { provider: 'nvidia', model: 'meta/llama-3.3-70b-instruct', status: r.status, ok: r.status === 200 && !!answer, answer: redact(answer).slice(0, 60), body: r.status === 200 ? undefined : redact(r.text).slice(0, 240) };
  }));
} else out.push({ provider: 'nvidia', ok: false, error: 'no credential' });

// ---- SambaNova ----
if (process.env.SAMBANOVA_API_KEY) {
  out.push(await timed(async () => {
    const r = await post('https://api.sambanova.ai/v1/chat/completions',
      { Authorization: `Bearer ${process.env.SAMBANOVA_API_KEY}` },
      { model: 'Meta-Llama-3.3-70B-Instruct', messages: CHAT, max_tokens: 12 });
    let answer = '';
    try { answer = JSON.parse(r.text)?.choices?.[0]?.message?.content ?? ''; } catch {}
    return { provider: 'sambanova', model: 'Meta-Llama-3.3-70B-Instruct', status: r.status, ok: r.status === 200 && !!answer, answer: redact(answer).slice(0, 60), body: r.status === 200 ? undefined : redact(r.text).slice(0, 240) };
  }));
} else out.push({ provider: 'sambanova', ok: false, error: 'no credential' });

// ---- Hugging Face ----
if (process.env.HF_TOKEN) {
  out.push(await timed(async () => {
    const r = await post('https://router.huggingface.co/v1/chat/completions',
      { Authorization: `Bearer ${process.env.HF_TOKEN}` },
      { model: 'meta-llama/Llama-3.1-8B-Instruct', messages: CHAT, max_tokens: 12 });
    let answer = '';
    try { answer = JSON.parse(r.text)?.choices?.[0]?.message?.content ?? ''; } catch {}
    return { provider: 'huggingface', model: 'meta-llama/Llama-3.1-8B-Instruct', status: r.status, ok: r.status === 200 && !!answer, answer: redact(answer).slice(0, 60), body: r.status === 200 ? undefined : redact(r.text).slice(0, 240) };
  }));
} else out.push({ provider: 'huggingface', ok: false, error: 'no credential' });

// ---- Cloudflare (needs account id) ----
out.push({ provider: 'cloudflare', ok: false, error: 'no resolvable account id in environment' });

fs.writeFileSync('/tmp/probe_results.json', JSON.stringify(out, null, 2));
for (const r of out) {
  console.log(`${String(r.provider).padEnd(16)} ${String(r.model || '').padEnd(38)} ok=${r.ok} status=${r.status ?? '-'} ${r.ms}ms ${r.error ? 'ERR=' + r.error : ''} ${r.answer ? 'ans=' + r.answer.replace(/\n/g, ' ') : ''}`);
}
