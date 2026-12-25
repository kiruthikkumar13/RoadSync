import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Cell,
} from 'recharts';
import { ArrowRight, RotateCcw, AlertTriangle } from 'lucide-react';
import type { DashboardSummary, RoadSurvey } from '../shared/types';
import { labelize, pciMeta, statusLabel } from '../lib/format';
import { useAuth } from '../lib/auth';

const HERO_IMG = '/src/assets/images/survey_good_corridor_1798187508397.jpg';

export function OverviewPage() {
  const navigate = useNavigate();
  const { hasRole, apiFetch } = useAuth();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [surveys, setSurveys] = useState<RoadSurvey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, srvRes] = await Promise.all([
        fetch('/api/summary').then((r) => r.json()),
        fetch('/api/surveys?page_size=20').then((r) => r.json()),
      ]);
      setSummary(sumRes);
      setSurveys(srvRes.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load DRDA overview data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleResetDemo = async () => {
    setResetting(true);
    try {
      await apiFetch('/api/admin/reset', { method: 'POST' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed.');
    } finally {
      setResetting(false);
    }
  };

  const priorityRoads = [...surveys].sort((a, b) => a.pci_score - b.pci_score).slice(0, 5);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-64 rounded-lg bg-slate-200" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((k) => (
            <div key={k} className="h-24 rounded-lg bg-slate-200" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !summary) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        {error || 'Dashboard data unavailable.'}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Hero Banner */}
      <section className="relative overflow-hidden rounded-lg border border-slate-200 bg-slate-950">
        <img
          src={HERO_IMG}
          alt="Resurfaced rural corridor in Kanniyakumari district"
          referrerPolicy="no-referrer"
          className="h-64 sm:h-72 w-full object-cover object-center opacity-70"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/95 via-slate-950/55 to-slate-950/20" />
        <div className="absolute inset-0 flex flex-col justify-end p-6 sm:p-8 max-w-3xl">
          <p className="text-xs font-medium text-teal-300 mb-2">
            District Rural Development Agency · Kanniyakumari, Tamil Nadu
          </p>
          <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-white [text-wrap:balance]">
            Rural Road Condition &amp; Asset Intelligence
          </h1>
          <p className="mt-2.5 text-sm sm:text-base text-slate-200 max-w-2xl leading-relaxed">
            Georeferenced two-wheeler road surveys combining carriageway width profiles, AI surface defect sizing, roadside asset logs, and GIS exports.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => navigate('/surveys/new')}
              className="inline-flex items-center gap-2 rounded-md bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-500 transition-colors"
            >
              Launch Survey Run
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/map')}
              className="inline-flex items-center gap-2 rounded-md border border-white/30 bg-white/10 px-4 py-2.5 text-sm font-medium text-white hover:bg-white/20 backdrop-blur-xs transition-colors"
            >
              Open GIS Map
            </button>
          </div>
        </div>
      </section>

      {/* Full-Width 4-Column Flat KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 rounded-lg border border-slate-200 bg-white">
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Surveyed Corridors</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900">
            {summary.total_length_km.toFixed(2)} <span className="text-base font-normal text-slate-500">km</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {summary.total_surveys} roads · {summary.verified_surveys} AE verified
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Network Mean PCI</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900">
            {summary.avg_pci} <span className="text-base font-normal text-slate-500">/ 100</span>
          </p>
          <p className={`mt-1 text-xs font-medium ${pciMeta(summary.avg_pci).textClass}`}>
            {pciMeta(summary.avg_pci).label} overall · {summary.total_bottlenecks} width bottlenecks
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Surface Defects Logged</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900">
            {summary.total_defects}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            <span className="text-red-700 font-medium">{summary.critical_defects} critical</span> · {summary.verified_defects} verified
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Roadside Assets Tagged</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900">
            {summary.total_assets}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Streetlights, shelters, culverts &amp; drains
          </p>
        </div>
      </section>

      {/* Analytics Row */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-6 rounded-lg border border-slate-200 bg-white p-5 flex flex-col">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-slate-900">Surface Defects by Type</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Count of detected distress features across all Kanniyakumari survey runs
            </p>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={summary.defect_breakdown.map((d) => ({
                  name: labelize(d.defect_type),
                  count: d.count,
                }))}
                margin={{ top: 8, right: 12, left: -16, bottom: 8 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#475569' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} />
                <Tooltip
                  contentStyle={{
                    borderRadius: '6px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="count" fill="#0F766E" radius={[4, 4, 0, 0]} maxBarSize={48} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 rounded-lg border border-slate-200 bg-white p-5 flex flex-col">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-slate-900">Average PCI Score by Block</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Pavement Condition Index (0–100) comparing critical, moderate, and good blocks
            </p>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={summary.block_summary}
                layout="vertical"
                margin={{ top: 8, right: 20, left: 24, bottom: 8 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 12, fill: '#475569' }} />
                <YAxis
                  type="category"
                  dataKey="block_name"
                  width={105}
                  tick={{ fontSize: 12, fill: '#334155' }}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: '6px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="avg_pci" radius={[0, 4, 4, 0]} maxBarSize={28}>
                  {summary.block_summary.map((entry) => (
                    <Cell key={entry.block_name} fill={pciMeta(entry.avg_pci).color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Priority Corridors Table */}
      <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Priority Maintenance Corridors</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sorted by lowest Pavement Condition Index for DRDA work-order scheduling
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/inventory')}
            className="text-xs font-semibold text-teal-700 hover:text-teal-800 whitespace-nowrap"
          >
            View full inventory →
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-5 text-left">Road Code / Corridor</th>
                <th className="py-2.5 px-4 text-left">Block</th>
                <th className="py-2.5 px-4 text-right">Length</th>
                <th className="py-2.5 px-4 text-right">Width Range</th>
                <th className="py-2.5 px-4 text-right">PCI</th>
                <th className="py-2.5 px-4 text-right">Defects</th>
                <th className="py-2.5 px-5 text-left">Review State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {priorityRoads.map((s) => {
                const pm = pciMeta(s.pci_score);
                return (
                  <tr
                    key={s.id}
                    onClick={() => navigate(`/map?survey=${s.id}`)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-5">
                      <div className="font-medium text-slate-900">{s.road_name}</div>
                      <div className="text-xs text-slate-500 font-mono mt-0.5">
                        {s.road_code} · {s.from_label} → {s.to_label}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{s.block_name}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {s.length_km.toFixed(2)} km
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {s.min_width_m.toFixed(2)}–{s.max_width_m.toFixed(2)} m
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <span className={`font-mono tabular-nums font-semibold ${pm.textClass}`}>
                        {s.pci_score} · {pm.label}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {s.defect_count ?? 0}
                    </td>
                    <td className="py-3 px-5 text-xs font-medium text-slate-700 whitespace-nowrap">
                      {statusLabel(s.status)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ML Governance Advisory & Admin Reset */}
      <section className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-5 text-xs text-slate-600">
        <div className="flex items-start gap-2.5 max-w-3xl">
          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <p>
            Monocular 2D defect sizing (length, width, depth) and PCI deductions are calibrated engineering approximations. All AI outputs carry confidence scores and require Assistant Engineer sign-off (<span className="font-mono text-slate-800">verified_by_engineer</span>) before work-order release.
          </p>
        </div>

        {hasRole(['drda_admin']) && (
          <button
            type="button"
            onClick={handleResetDemo}
            disabled={resetting}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors shrink-0"
          >
            <RotateCcw className={`h-3.5 w-3.5 ${resetting ? 'animate-spin' : ''}`} />
            {resetting ? 'Resetting...' : 'Reset Demo Data'}
          </button>
        )}
      </section>
    </div>
  );
}
