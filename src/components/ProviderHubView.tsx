/**
 * RARE-INTELLIGENCE — Provider Hub View
 */

import React, { useState, useEffect } from 'react';
import { apiFetch } from '../api.js';
import { Cpu, CheckCircle2, XCircle, ArrowRight, ShieldCheck, Zap } from 'lucide-react';

interface ProviderHubViewProps {
  onProviderChanged?: () => void;
}

export function ProviderHubView({ onProviderChanged }: ProviderHubViewProps) {
  const [providers, setProviders] = useState<any[]>([]);
  const [activeProvider, setActiveProvider] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [gateway, setGateway] = useState<any[]>([]);

  const fetchProviders = async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/v1/providers/available');
      const data = await res.json();
      setProviders(data.providers || []);
      setActiveProvider(data.activeProvider || '');
    } catch (err: any) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const fetchGateway = async () => {
    try {
      const res = await apiFetch('/api/v1/gateway/status');
      const data = await res.json();
      setGateway(data.providers || []);
    } catch (err: any) {
      console.error(err);
    }
  };

  useEffect(() => {
    fetchProviders();
    fetchGateway();
  }, []);

  const handleSetActive = async (id: string) => {
    setSwitching(id);
    try {
      const res = await apiFetch('/api/v1/providers/active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: id }),
      });
      if (res.ok) {
        setActiveProvider(id);
        if (onProviderChanged) onProviderChanged();
      }
    } catch (err: any) {
      console.error(err);
    } finally {
      setSwitching(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-6 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-cyan-950 text-cyan-400 border border-cyan-800">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Model Provider Abstraction Layer</h2>
            <p className="text-xs text-slate-400">
              Zero-budget provider routing: Local open-weights (Ollama / Transformers ONNX), Google Gemini free-tier, and diagnostic sandbox.
            </p>
          </div>
        </div>
      </div>

      {gateway.length > 0 && (
        <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-6 backdrop-blur space-y-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-emerald-950 text-emerald-400 border border-emerald-800">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Central Model Gateway</h2>
              <p className="text-xs text-slate-400">
                Every model call goes through one gateway. Only free-eligible models are ever used;
                paid providers are refused in code.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {gateway.map((g) => {
              const stateLabel: Record<string, string> = {
                connected_tested: 'Connected · tested',
                connected_untested: 'Connected · untested',
                configured_unavailable: 'Configured · unreachable',
                requires_credentials: 'Needs credentials',
                quota_exhausted: 'Free quota spent',
                auth_failed: 'Credential rejected',
                paid_blocked: 'Paid · blocked',
                disconnected: 'Disconnected',
              };
              const ok = g.state === 'connected_tested' || g.state === 'connected_untested';
              return (
                <div key={g.provider} className="border border-slate-800 rounded-lg p-3 bg-slate-950/40 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">{g.provider}</span>
                    {ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-slate-500" />
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    {stateLabel[g.state] || g.state}
                  </div>
                  {g.state === 'requires_credentials' && g.requiredEnv?.length > 0 && (
                    <div className="text-[10px] font-mono text-amber-400/90 break-all">
                      {g.requiredEnv.join(', ')}
                    </div>
                  )}
                  <div className="text-[10px] text-slate-500">{g.models?.length ?? 0} models</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {providers.map((p) => {
          const isActive = activeProvider === p.id;
          return (
            <div
              key={p.id}
              className={`border rounded-xl p-5 space-y-4 flex flex-col justify-between transition-all ${
                isActive
                  ? 'border-cyan-600/80 bg-cyan-950/20 shadow-lg shadow-cyan-950/30'
                  : 'border-slate-800 bg-slate-900/30 hover:border-slate-700'
              }`}
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white">{p.name}</span>
                  </div>
                  {p.isAvailable ? (
                    <span className="flex items-center gap-1 text-[11px] text-emerald-400 font-mono">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Ready
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-[11px] text-slate-500 font-mono">
                      <XCircle className="w-3.5 h-3.5" />
                      Offline
                    </span>
                  )}
                </div>

                <div className="space-y-1 text-xs">
                  <div className="text-slate-400 font-mono">ID: {p.id}</div>
                  <div className="text-slate-300 font-mono text-[11px]">Model: {p.modelIdentifier}</div>
                  <p className="text-slate-400 text-[11px] pt-1">{p.statusMessage}</p>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-800 flex items-center justify-between">
                <span className="text-[10px] font-mono text-emerald-400/90 bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-800/80">
                  Strict Free Tier
                </span>
                <button
                  onClick={() => handleSetActive(p.id)}
                  disabled={isActive || switching === p.id}
                  className={`text-xs px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${
                    isActive
                      ? 'bg-cyan-950 text-cyan-300 border border-cyan-800'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                  }`}
                >
                  {isActive ? 'Active Provider' : switching === p.id ? 'Switching...' : 'Set Active'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
