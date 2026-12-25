import React, { useEffect, useState } from 'react';
import { Search, Eye, CheckCircle2, Clock } from 'lucide-react';
import type { Defect } from '../shared/types';
import { labelize, severityTextClass } from '../lib/format';
import { BBoxInspector } from '../components/BBoxInspector';

export function DefectsPage() {
  const [defects, setDefects] = useState<Defect[]>([]);
  const [typeFilter, setTypeFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [verifiedFilter, setVerifiedFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [activeDefect, setActiveDefect] = useState<Defect | null>(null);

  const loadDefects = async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (typeFilter !== 'all') params.set('defect_type', typeFilter);
    if (severityFilter !== 'all') params.set('severity', severityFilter);
    if (verifiedFilter !== 'all') params.set('verified', verifiedFilter);
    if (search.trim()) params.set('q', search.trim());
    const data = await fetch(`/api/defects?${params}`).then((r) => r.json());
    setDefects(data.items || []);
    setLoading(false);
  };

  useEffect(() => {
    loadDefects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeFilter, severityFilter, verifiedFilter, search]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Surface Defects Ledger</h1>
        <p className="mt-1 text-sm text-slate-600">
          Review detected potholes, cracks, edge failures, and waterlogging with monocular pixel-to-cm dimensions and engineer sign-off.
        </p>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="search"
            placeholder="Search road code, subtype, or notes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-md border border-slate-300 pl-9 pr-3 py-1.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
          />
        </div>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
        >
          <option value="all">All Defect Types</option>
          <option value="pothole">Pothole</option>
          <option value="crack">Crack</option>
          <option value="edge_failure">Edge Failure</option>
          <option value="waterlogging">Waterlogging</option>
          <option value="other_damage">Other Damage</option>
        </select>
        <select
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
        >
          <option value="all">All Severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="moderate">Moderate</option>
          <option value="low">Low</option>
        </select>
        <select
          value={verifiedFilter}
          onChange={(e) => setVerifiedFilter(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
        >
          <option value="all">All Verification</option>
          <option value="true">Verified</option>
          <option value="false">Pending Sign-off</option>
        </select>
      </div>

      {/* Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-4 text-left">Frame</th>
                <th className="py-2.5 px-4 text-left">Defect &amp; Corridor</th>
                <th className="py-2.5 px-4 text-right">Chainage</th>
                <th className="py-2.5 px-4 text-right">L × W × D (cm)</th>
                <th className="py-2.5 px-4 text-right">Area</th>
                <th className="py-2.5 px-4 text-left">Severity</th>
                <th className="py-2.5 px-4 text-right">Conf.</th>
                <th className="py-2.5 px-4 text-left">AE Sign-off</th>
                <th className="py-2.5 px-4 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-sm text-slate-500">
                    Loading surface defects...
                  </td>
                </tr>
              ) : defects.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-sm text-slate-500">
                    No defects match the active filters.
                  </td>
                </tr>
              ) : (
                defects.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2.5 px-4">
                      {d.frame_url ? (
                        <button
                          type="button"
                          onClick={() => setActiveDefect(d)}
                          className="block h-10 w-16 overflow-hidden rounded border border-slate-200 bg-slate-100"
                          aria-label={`Preview ${labelize(d.defect_type)} frame`}
                        >
                          <img
                            src={d.frame_url}
                            alt={labelize(d.defect_type)}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">No frame</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">
                        {labelize(d.defect_type)} · <span className="text-slate-600 font-normal">{labelize(d.subtype)}</span>
                      </div>
                      <div className="text-xs text-slate-500 font-mono">
                        {d.road_code} · {d.block_name} · {labelize(d.repair_status)}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      Ch {d.chainage_km.toFixed(2)} km
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {d.length_cm} × {d.width_cm} × {d.depth_cm}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {d.area_sqm.toFixed(2)} m²
                    </td>
                    <td className={`py-2.5 px-4 text-xs whitespace-nowrap ${severityTextClass(d.severity)}`}>
                      {labelize(d.severity)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {Math.round(d.confidence * 100)}%
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap text-xs">
                      {d.verified_by_engineer ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Verified
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-700">
                          <Clock className="h-3.5 w-3.5" />
                          Pending
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setActiveDefect(d)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Review
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {activeDefect && (
        <BBoxInspector
          imageUrl={activeDefect.frame_url}
          title={`${labelize(activeDefect.defect_type)} (${labelize(activeDefect.subtype)})`}
          subtitle={`${activeDefect.road_code || ''} · Ch ${activeDefect.chainage_km.toFixed(3)} km · Confidence ${Math.round(activeDefect.confidence * 100)}%`}
          bbox={activeDefect.bbox_json}
          defect={activeDefect}
          onClose={() => setActiveDefect(null)}
          onDefectUpdated={() => loadDefects()}
        />
      )}
    </div>
  );
}
