#!/usr/bin/env node
/** Second-pass live inference probe across candidate model ids. */
const results = [];

function redact(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/gsk_[A-Za-z0-9]{6,}/g, '***')
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, '***')
    .replace(/hf_[A-Za-z0-9]{6,}/g, '***')
    .replace(/nvapi-[A-Za-z0-9_-]{6,}/g, '***')
    .replace(/AQ\.[A-Za-z0-9_-]{6,}/g, '***');
}

async function call(name, url, headers, body, extract) {
  const t = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const raw = await res.text();
    let answer = '';
    try {
      const j = JSON.parse(raw);
      answer = extract(j) || '';
    } catch { /* non-JSON */ }
    results.push({
      name, status: res.status, ms: Date.now() - t,
      ok: res.status === 200 && answer.trim().length > 0,
      answer: redact(answer).trim().slice(0, 80),
      error: res.status === 200 ? undefined : redact(raw).slice(0, 220),
    });
  } catch (e) {
    results.push({ name, status: 0, ms: Date.now() - t, ok: false, error: redact(String(e?.message || e)) });
  } finally {
    clearTimeout(timer);
  }
}

const openaiExtract = (j) => j?.choices?.[0]?.message?.content ?? '';
const gemExtract = (j) => (j?.candidates?.[0]?.content?.parts || []).map((p) => p.text).join('') ?? '';
const MSG = [{ role: 'user', content: 'Reply with the single word: READY' }];

// Groq (give the reasoning model room for its reasoning tokens)
if (process.env.GROQ_API_KEY) {
  await call('groq:openai/gpt-oss-120b', 'https://api.groq.com/openai/v1/chat/completions',
    { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    { model: 'openai/gpt-oss-120b', messages: MSG, max_tokens: 200, temperature: 0 }, openaiExtract);
}

// Gemini
if (process.env.GEMINI_API_KEY) {
  const key = process.env.GEMINI_API_KEY;
  const models = ['gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest', 'gemini-2.5-flash'];
  for (const m of models) {
    await call(`gemini:${m}`, `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${key}`,
      {}, { contents: [{ parts: [{ text: 'Reply with the single word: READY' }] }], generationConfig: { maxOutputTokens: 64, temperature: 0 } }, gemExtract);
  }
}

// OpenRouter free models
if (process.env.OPENROUTER_API_KEY) {
  for (const m of ['google/gemma-4-31b-it:free', 'nvidia/nemotron-3.5-lightning:free', 'liquid/lfm-3-1.7b:free']) {
    await call(`openrouter:${m}`, 'https://openrouter.ai/api/v1/chat/completions',
      { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'HTTP-Referer': 'https://rareproject.vercel.app', 'X-Title': 'RARE' },
      { model: m, messages: MSG, max_tokens: 200 }, openaiExtract);
  }
}

// NVIDIA
if (process.env.NVIDIA_API_KEY) {
  const nv = JSON.parse(process.env.__NV_IDS || '[]');
  for (const m of nv.slice(0, 3)) {
    await call(`nvidia:${m}`, 'https://integrate.api.nvidia.com/v1/chat/completions',
      { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` },
      { model: m, messages: MSG, max_tokens: 200 }, openaiExtract);
  }
}

// SambaNova
if (process.env.SAMBANOVA_API_KEY) {
  for (const m of ['GLM-5.3', 'Meta-Llama-3.3-70B-Instruct', 'DeepSeek-V3.1']) {
    await call(`sambanova:${m}`, 'https://api.sambanova.ai/v1/chat/completions',
      { Authorization: `Bearer ${process.env.SAMBANOVA_API_KEY}` },
      { model: m, messages: MSG, max_tokens: 200 }, openaiExtract);
  }
}

// Hugging Face router
if (process.env.HF_TOKEN) {
  await call('huggingface:meta-llama/Llama-3.1-8B-Instruct', 'https://router.huggingface.co/v1/chat/completions',
    { Authorization: `Bearer ${process.env.HF_TOKEN}` },
    { model: 'meta-llama/Llama-3.1-8B-Instruct', messages: MSG, max_tokens: 200 }, openaiExtract);
}

const summary = results.map((r) => `${r.name.padEnd(46)} ${r.ok ? 'OK  ' : 'FAIL'} ${String(r.status).padStart(3)} ${String(r.ms).padStart(6)}ms ${r.answer ? '| ' + r.answer : ''} ${r.error ? '| ' + r.error : ''}`);
console.log(summary.join('\n'));
