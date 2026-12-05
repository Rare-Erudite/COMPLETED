/**
 * RARE-INTELLIGENCE — Model Management
 *
 * A real, backend-connected model-management surface. Everything shown here is
 * read from the live gateway: which providers are configured, which have
 * actually answered, what the free allowance looks like, and which model is
 * currently selected. Nothing is fabricated — a provider that has no credential
 * says so, and a provider that has never answered says "untested".
 */

import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../api.js';
import {
  Cpu,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  Zap,
  RefreshCw,
  FlaskConical,
  Gauge,
  AlertTriangle,
  Server,
} from 'lucide-react';

interface ProviderHubViewProps {
  onProviderChanged?: () => void;
}

const STATE_LABEL: Record<string, string> = {
  connected_tested: 'Connected · tested',
  connected_untested: 'Connected · untested',
  configured_unavailable: 'Configured · unreachable',
  requires_credentials: 'Needs credentials',
  quota_exhausted: 'Free quota spent',
  auth_failed: 'Credential rejected',
  paid_blocked: 'Paid · blocked',
  free_access_unavailable: 'Free access unavailable',
  disconnected: 'Disconnected',
};

const STATE_TONE: Record<string, string> = {
  connected_tested: 'text-emerald-400 border-emerald-800 bg-emerald-950/40',
  connected_untested: 'text-cyan-400 border-cyan-800 bg-cyan-950/40',
  configured_unavailable: 'text-amber-400 border-amber-800 bg-amber-950/40',
  requires_credentials: 'text-slate-400 border-slate-700 bg-slate-900/60',
  quota_exhausted: 'text-orange-400 border-orange-800 bg-orange-950/40',
  auth_failed: 'text-rose-400 border-rose-800 bg-rose-950/40',
  paid_blocked: 'text-slate-500 border-slate-800 bg-slate-950/60',
  free_access_unavailable: 'text-amber-400 border-amber-800 bg-amber-950/40',
  disconnected: 'text-slate-500 border-slate-800 bg-slate-950/60',
};

export function ProviderHubView({ onProviderChanged }: ProviderHubViewProps) {
  const [providers, setProviders] = useState<any[]>([]);
  const [activeProvider, setActiveProvider] = useState<string>('');
  const [gateway, setGateway] = useState<any[]>([]);
  const [quota, setQuota] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [specialists, setSpecialists] = useState<any[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>('code-generation');
  const [recent, setRecent] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, any>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [provRes, gwRes, modelRes, specRes] = await Promise.all([
        apiFetch('/api/v1/providers/available').then((r) => r.json()).catch(() => ({})),
        apiFetch('/api/v1/gateway/status').then((r) => r.json()).catch(() => ({})),
        apiFetch('/api/v1/gateway/models').then((r) => r.json()).catch(() => ({})),
        apiFetch('/api/v1/gateway/specialists').then((r) => r.json()).catch(() => ({})),
      ]);
      setProviders(provRes.providers || []);
      setActiveProvider(provRes.activeProvider || '');
      setGateway(gwRes.providers || []);
      setQuota(gwRes.quota || []);
      setRecent(gwRes.recent || []);
      setModels(modelRes.models || []);
      setSpecialists(specRes.categories || []);
    } catch (err: any) {
      setError(err?.message || 'Could not load model management data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSelect = async (providerId: string, modelId?: string) => {
    setSwitching(providerId);
    setError(null);
    try {
      const res = await apiFetch('/api/v1/gateway/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId, modelId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message || 'Selection refused.');
      } else {
        setActiveProvider(providerId);
        if (onProviderChanged) onProviderChanged();
        await load();
      }
    } catch (err: any) {
      setError(err?.message || 'Selection failed.');
    } finally {
      setSwitching(null);
    }
  };

  const handleTest = async (providerId: string) => {
    setTesting(providerId);
    try {
      const res = await apiFetch('/api/v1/gateway/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId }),
      });
      const data = await res.json().catch(() => ({}));
      setTestResult((prev) => ({ ...prev, [providerId]: data.result || { ok: false, error: data?.error?.message } }));
      await load();
    } catch (err: any) {
      setTestResult((prev) => ({ ...prev, [providerId]: { ok: false, error: err?.message } }));
    } finally {
      setTesting(null);
    }
  };

  const primary = gateway.find((g) => g.provider === activeProvider) || gateway[0];
  const primaryModel = models.find((m) => m.provider === primary?.provider && m.priority === 0);
  const quotaFor = (p: string) => quota.find((q) => q.provider === p);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-6 backdrop-blur">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-cyan-950 text-cyan-400 border border-cyan-800">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Model Management</h2>
              <p className="text-xs text-slate-400">
                One central gateway for every model. Only free-eligible models are ever used; paid
                providers are refused in code, not just in the interface.
              </p>
            </div>
          </div>
          <button
            onClick={load}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
        {error && (
          <div className="mt-4 flex items-start gap-2 text-xs text-rose-300 bg-rose-950/40 border border-rose-900 rounded-lg p-3">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Primary intelligence */}
      {primary && (
        <div className="border border-emerald-900/60 rounded-xl bg-emerald-950/10 p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-emerald-950 text-emerald-400 border border-emerald-800">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Primary intelligence</h3>
              <p className="text-[11px] text-slate-400">
                The model that answers chat, the Assistant, research and tool calls.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <Field label="Provider" value={primary.provider} />
            <Field label="Model" value={primaryModel?.displayName || primaryModel?.vendorModel || '—'} mono />
            <Field label="Status" value={STATE_LABEL[primary.state] || primary.state} />
            <Field
              label="Last success"
              value={primary.lastSuccessAt ? new Date(primary.lastSuccessAt).toLocaleString() : 'Never'}
            />
            <Field label="Context" value={primaryModel?.contextWindow ? `${primaryModel.contextWindow.toLocaleString()} tok` : '—'} />
            <Field
              label="Capabilities"
              value={(primaryModel?.capabilities || []).join(', ') || '—'}
            />
            <Field
              label="Free quota"
              value={
                quotaFor(primary.provider)?.limit
                  ? `${quotaFor(primary.provider).used}/${quotaFor(primary.provider).limit} today`
                  : 'Unlimited'
              }
            />
            <Field label="Avg latency" value={primary.avgLatencyMs ? `${primary.avgLatencyMs} ms` : '—'} />
          </div>
        </div>
      )}

      {/* Provider grid */}
      <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-slate-800 text-slate-300 border border-slate-700">
            <Server className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">Providers</h3>
            <p className="text-[11px] text-slate-400">
              Select a provider, test it with one real request, or see exactly what it needs.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {gateway.map((g) => {
            const isActive = activeProvider === g.provider;
            const q = quotaFor(g.provider);
            const tr = testResult[g.provider];
            const tone = STATE_TONE[g.state] || STATE_TONE.disconnected;
            const canSelect = g.state !== 'paid_blocked';
            return (
              <div
                key={g.provider}
                className={`border rounded-lg p-4 space-y-3 ${
                  isActive ? 'border-cyan-600/80 bg-cyan-950/20' : 'border-slate-800 bg-slate-950/40'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">{g.provider}</span>
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${tone}`}>
                    {STATE_LABEL[g.state] || g.state}
                  </span>
                </div>

                <div className="text-[11px] text-slate-400 space-y-0.5">
                  <div>{g.models?.length ?? 0} models · {g.freeTier ? 'free tier' : 'paid only'}</div>
                  {q?.limit != null && (
                    <div className="flex items-center gap-1">
                      <Gauge className="w-3 h-3" />
                      {q.used}/{q.limit} today
                      {q.limitPerMinute != null && ` · ${q.usedPerMinute}/${q.limitPerMinute} per min`}
                    </div>
                  )}
                  {g.avgLatencyMs != null && <div>{g.avgLatencyMs} ms avg</div>}
                </div>

                {g.state === 'requires_credentials' && g.requiredEnv?.length > 0 && (
                  <div className="text-[10px] font-mono text-amber-400/90 break-all">
                    Needs: {g.requiredEnv.join(', ')}
                  </div>
                )}

                {tr && (
                  <div
                    className={`text-[10px] rounded p-2 border ${
                      tr.ok
                        ? 'text-emerald-300 border-emerald-900 bg-emerald-950/40'
                        : 'text-rose-300 border-rose-900 bg-rose-950/40'
                    }`}
                  >
                    {tr.ok ? `OK · ${tr.latencyMs}ms · ${tr.model}` : tr.error}
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <button
                    onClick={() => handleSelect(g.provider)}
                    disabled={!canSelect || isActive || switching === g.provider}
                    className={`flex-1 text-[11px] px-2 py-1.5 rounded font-medium ${
                      isActive
                        ? 'bg-cyan-950 text-cyan-300 border border-cyan-800'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-40'
                    }`}
                  >
                    {isActive ? 'Selected' : switching === g.provider ? '…' : 'Select'}
                  </button>
                  <button
                    onClick={() => handleTest(g.provider)}
                    disabled={g.state === 'requires_credentials' || g.state === 'paid_blocked' || testing === g.provider}
                    title="Send one real request"
                    className="text-[11px] px-2 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-40 flex items-center gap-1"
                  >
                    <FlaskConical className={`w-3 h-3 ${testing === g.provider ? 'animate-pulse' : ''}`} />
                    Test
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Specialist rankings — which model RARE picks for each kind of work */}
      {specialists.length > 0 && (
        <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-violet-950 text-violet-400 border border-violet-800">
              <Gauge className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Specialist rankings</h3>
              <p className="text-[11px] text-slate-400">
                Which model RARE considers strongest for each kind of work, and the evidence behind
                each position. Competence is independent of quota — an exhausted specialist keeps its
                rank and returns when its allowance resets.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {specialists.map((c) => (
              <button
                key={c.category}
                onClick={() => setActiveCategory(c.category)}
                className={`text-[10px] px-2 py-1 rounded border ${
                  activeCategory === c.category
                    ? 'bg-violet-950 text-violet-300 border-violet-700'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-700'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>

          {(() => {
            const cat = specialists.find((c) => c.category === activeCategory) || specialists[0];
            if (!cat) return null;
            return (
              <div className="space-y-1.5">
                {cat.ranked.map((m: any, i: number) => (
                  <div
                    key={m.model}
                    className="flex items-center gap-3 text-[11px] border border-slate-800/70 rounded-lg px-3 py-2 bg-slate-950/40"
                  >
                    <span className="w-5 text-slate-500 font-mono">{i + 1}</span>
                    <span className="flex-1 text-slate-200 font-mono truncate">{m.model}</span>
                    <span className="text-slate-500">{m.provider}</span>
                    <span className="w-10 text-right text-slate-300 font-mono">{m.score}</span>
                    <span
                      className={`text-[9px] px-1.5 py-0.5 rounded border ${
                        m.available
                          ? 'text-emerald-400 border-emerald-900 bg-emerald-950/40'
                          : 'text-slate-500 border-slate-800 bg-slate-950/60'
                      }`}
                    >
                      {m.available ? 'available' : 'unavailable'}
                    </span>
                    <span className="text-[9px] text-slate-500 w-24 text-right">
                      {m.source} · {m.confidence}
                    </span>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      )}

      {/* Remote model catalogue */}
      <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-6 space-y-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-slate-800 text-slate-300 border border-slate-700">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">Remote model catalogue</h3>
            <p className="text-[11px] text-slate-400">
              {models.length} models across {gateway.length} providers. Free/paid is enforced server-side.
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead>
              <tr className="text-slate-500 text-left border-b border-slate-800">
                <th className="py-2 pr-3 font-medium">Model</th>
                <th className="py-2 pr-3 font-medium">Provider</th>
                <th className="py-2 pr-3 font-medium">Licence</th>
                <th className="py-2 pr-3 font-medium">Context</th>
                <th className="py-2 pr-3 font-medium">Caps</th>
                <th className="py-2 pr-3 font-medium">Access</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.id} className="border-b border-slate-900/60">
                  <td className="py-1.5 pr-3 text-slate-200 font-mono">{m.vendorModel}</td>
                  <td className="py-1.5 pr-3 text-slate-400">{m.provider}</td>
                  <td className="py-1.5 pr-3 text-slate-400">
                    {m.licence === 'open-weight' ? m.licenceName || 'open-weight' : 'proprietary'}
                  </td>
                  <td className="py-1.5 pr-3 text-slate-400">
                    {m.contextWindow ? `${Math.round(m.contextWindow / 1000)}k` : '—'}
                  </td>
                  <td className="py-1.5 pr-3 text-slate-400">{(m.capabilities || []).join(', ')}</td>
                  <td className="py-1.5 pr-3">
                    {m.freeEligible ? (
                      <span className="text-emerald-400">free</span>
                    ) : (
                      <span className="text-slate-500">paid · blocked</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent requests */}
      {recent.length > 0 && (
        <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-6 space-y-3">
          <h3 className="text-sm font-bold text-white">Recent requests</h3>
          <div className="space-y-1.5">
            {recent.slice(0, 8).map((r) => (
              <div key={r.requestId} className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-slate-400 truncate max-w-[45%]">{r.requestId}</span>
                <span className={r.outcome === 'ok' ? 'text-emerald-400' : 'text-rose-400'}>
                  {r.outcome === 'ok' ? r.answeredBy : r.outcome}
                </span>
                <span className="text-slate-500">{r.totalLatencyMs}ms</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Local runtimes */}
      {providers.length > 0 && (
        <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-6 space-y-3">
          <h3 className="text-sm font-bold text-white">Local runtimes</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {providers.map((p) => (
              <div key={p.id} className="border border-slate-800 rounded-lg p-3 bg-slate-950/40 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">{p.name}</span>
                  {p.isAvailable ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-slate-500" />
                  )}
                </div>
                <div className="text-[10px] font-mono text-slate-400">{p.id}</div>
                <div className="text-[10px] text-slate-500">{p.statusMessage}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="space-y-0.5">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`text-slate-200 ${mono ? 'font-mono text-[11px]' : ''}`}>{value}</div>
    </div>
  );
}
