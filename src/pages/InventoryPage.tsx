import React, { useEffect, useState } from 'react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  Cell,
} from 'recharts';
import { Search, CheckCircle2, Printer, AlertTriangle } from 'lucide-react';
import type { RoadSurvey, SurveyDetailBundle } from '../shared/types';
import { formatDate, labelize, pciMeta, statusLabel } from '../lib/format';
import { useAuth } from '../lib/auth';

export function InventoryPage() {
  const { user, hasRole, apiFetch, openLoginModal } = useAuth();
  const [surveys, setSurveys] = useState<RoadSurvey[]>([]);
  const [search, setSearch] = useState('');
  const [blockFilter, setBlockFilter] = useState('all');
  const [selectedId, setSelectedId] = useState<string>('');
  const [bundle, setBundle] = useState<SurveyDetailBundle | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadList = async () => {
    const params = new URLSearchParams({ page_size: '100' });
    if (blockFilter !== 'all') params.set('block', blockFilter);
    if (search.trim()) params.set('q', search.trim());
    const data = await fetch(`/api/surveys?${params}`).then((r) => r.json());
    const items: RoadSurvey[] = data.items || [];
    setSurveys(items);
    if (!selectedId && items.length > 0) {
      setSelectedId(items[0].id);
    }
  };

  useEffect(() => {
    loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blockFilter, search]);

  useEffect(() => {
    if (!selectedId) {
      setBundle(null);
      return;
    }
    fetch(`/api/surveys/${selectedId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setBundle);
  }, [selectedId]);

  const handleVerify = async () => {
    if (!bundle) return;
    if (!user) {
      openLoginModal();
      return;
    }
    setVerifying(true);
    setMsg(null);
    setError(null);
    try {
      const updated = await apiFetch<SurveyDetailBundle>(`/api/surveys/${bundle.survey.id}/verify`, {
        method: 'PATCH',
      });
      setBundle(updated);
      setMsg(`Survey ${updated.survey.road_code} marked as Engineer Verified.`);
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify survey.');
    } finally {
      setVerifying(false);
    }
  };

  const blocks = Array.from(new Set(surveys.map((s) => s.block_name))).sort();
  const chartData = (bundle?.segments || []).map((seg) => ({
    label: `${seg.start_km.toFixed(2)} km`,
    width: seg.carriageway_width_m,
    iri: seg.roughness_iri,
    isBottleneck: seg.is_bottleneck,
    variation: seg.width_variation_m,
  }));

  const bottlenecks = bundle?.segments.filter((s) => s.is_bottleneck) || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 no-print">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Road Inventory &amp; Width Profiles</h1>
          <p className="mt-1 text-sm text-slate-600">
            Inspect chainage carriageway width profiles, bottleneck callouts, roughness IRI, and engineer verification status.
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Printer className="h-4 w-4" />
          Print DRDA Summary
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3.5 no-print">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="search"
            placeholder="Search road code, name, or endpoint..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-md border border-slate-300 pl-9 pr-3 py-1.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
          />
        </div>
        <select
          value={blockFilter}
          onChange={(e) => setBlockFilter(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700"
        >
          <option value="all">All Blocks</option>
          {blocks.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
      </div>

      {/* Inventory Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden no-print">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-4 text-left">Road Code</th>
                <th className="py-2.5 px-4 text-left">Corridor Name</th>
                <th className="py-2.5 px-4 text-left">Block</th>
                <th className="py-2.5 px-4 text-right">Length</th>
                <th className="py-2.5 px-4 text-right">Avg Width</th>
                <th className="py-2.5 px-4 text-right">Bottlenecks</th>
                <th className="py-2.5 px-4 text-right">PCI</th>
                <th className="py-2.5 px-4 text-left">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {surveys.map((s) => {
                const pm = pciMeta(s.pci_score);
                const selected = s.id === selectedId;
                return (
                  <tr
                    key={s.id}
                    onClick={() => setSelectedId(s.id)}
                    className={`cursor-pointer transition-colors ${
                      selected ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="py-2.5 px-4 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {s.road_code}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">{s.road_name}</td>
                    <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{s.block_name}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {s.length_km.toFixed(2)} km
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {s.avg_width_m.toFixed(2)} m
                    </td>
                    <td className={`py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap ${(s.bottleneck_count ?? 0) > 0 ? 'text-red-700 font-semibold' : 'text-slate-500'}`}>
                      {s.bottleneck_count ?? 0}
                    </td>
                    <td className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${pm.textClass}`}>
                      {s.pci_score}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-700 whitespace-nowrap">
                      {statusLabel(s.status)}
                    </td>
                  </tr>
                );
              })}
              {surveys.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-sm text-slate-500">
                    No rural road surveys match your filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected Corridor Detail Sheet (Print-Friendly) */}
      {bundle && (
        <section className="rounded-lg border border-slate-200 bg-white p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <p className="text-xs text-slate-500 font-mono">
                {bundle.survey.road_code} · {bundle.survey.block_name} Block · Surveyed {formatDate(bundle.survey.created_at)}
              </p>
              <h2 className="mt-1 text-xl font-bold text-slate-900">{bundle.survey.road_name}</h2>
              <p className="mt-1 text-sm text-slate-600">
                {bundle.survey.from_label} → {bundle.survey.to_label} · {bundle.survey.length_km.toFixed(2)} km · Bearing {bundle.survey.bearing_deg}°
              </p>
            </div>

            <div className="flex items-center gap-3 no-print">
              {bundle.survey.status === 'verified' ? (
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  AE Verified
                </span>
              ) : hasRole(['ae_engineer', 'drda_admin']) ? (
                <button
                  type="button"
                  onClick={handleVerify}
                  disabled={verifying}
                  className="inline-flex items-center gap-2 rounded-md bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {verifying ? 'Verifying...' : 'Approve & Verify Survey'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openLoginModal}
                  className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Sign in as AE to Verify
                </button>
              )}
            </div>
          </div>

          {msg && (
            <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {msg}
            </div>
          )}
          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Profile Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 mb-1">Carriageway Width Profile (m)</h3>
              <p className="text-xs text-slate-500 mb-3">
                Reference standard rural lane: 3.75 m · Minimum observed: {bundle.survey.min_width_m.toFixed(2)} m
              </p>
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis domain={[2, 5.5]} tick={{ fontSize: 11, fill: '#475569' }} />
                    <Tooltip
                      contentStyle={{ borderRadius: '6px', border: '1px solid #E2E8F0', fontSize: '12px' }}
                    />
                    <ReferenceLine y={3.25} stroke="#EF4444" strokeDasharray="4 4" />
                    <Area
                      type="monotone"
                      dataKey="width"
                      stroke="#0F766E"
                      fill="#0F766E"
                      fillOpacity={0.14}
                      strokeWidth={2}
                      name="Width (m)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-semibold text-slate-900 mb-1">Roughness Profile (IRI m/km)</h3>
              <p className="text-xs text-slate-500 mb-3">
                Derived from vertical IMU accelerometer jitter · Threshold &gt; 5.0 indicates poor ride quality
              </p>
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis domain={[0, 10]} tick={{ fontSize: 11, fill: '#475569' }} />
                    <Tooltip
                      contentStyle={{ borderRadius: '6px', border: '1px solid #E2E8F0', fontSize: '12px' }}
                    />
                    <Bar dataKey="iri" radius={[3, 3, 0, 0]} maxBarSize={42} name="IRI (m/km)">
                      {chartData.map((d) => (
                        <Cell
                          key={d.label}
                          fill={d.iri >= 5.5 ? '#EF4444' : d.iri >= 3.8 ? '#F59E0B' : '#10B981'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Bottleneck Callouts */}
          <div className="border-t border-slate-200 pt-4">
            <h3 className="text-sm font-semibold text-slate-900 mb-2">
              Width Variation &amp; Bottleneck Segments ({bottlenecks.length})
            </h3>
            {bottlenecks.length === 0 ? (
              <p className="text-xs text-slate-500">
                No narrow carriageway bottlenecks (&lt; 3.25 m or Δ ≥ 0.45 m) detected along this corridor.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3 text-left">Chainage</th>
                      <th className="py-2 px-3 text-right">Width</th>
                      <th className="py-2 px-3 text-right">Variation vs Avg</th>
                      <th className="py-2 px-3 text-left">Shoulder</th>
                      <th className="py-2 px-3 text-right">Roughness IRI</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {bottlenecks.map((seg) => (
                      <tr key={seg.id}>
                        <td className="py-2 px-3 text-red-700 font-medium flex items-center gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          Ch {seg.start_km.toFixed(2)} – {seg.end_km.toFixed(2)} km
                        </td>
                        <td className="py-2 px-3 text-right font-semibold text-slate-900">
                          {seg.carriageway_width_m.toFixed(2)} m
                        </td>
                        <td className="py-2 px-3 text-right text-red-700">
                          {seg.width_variation_m > 0 ? '+' : ''}
                          {seg.width_variation_m.toFixed(2)} m
                        </td>
                        <td className="py-2 px-3 font-sans text-slate-700">{labelize(seg.shoulder_type)}</td>
                        <td className="py-2 px-3 text-right text-slate-700">{seg.roughness_iri.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
