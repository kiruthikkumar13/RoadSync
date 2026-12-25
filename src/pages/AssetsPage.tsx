import React, { useEffect, useState } from 'react';
import { Search, Eye } from 'lucide-react';
import type { AssetCondition, RoadsideAsset } from '../shared/types';
import { conditionTextClass, labelize } from '../lib/format';
import { useAuth } from '../lib/auth';
import { BBoxInspector } from '../components/BBoxInspector';

export function AssetsPage() {
  const { user, hasRole, apiFetch, openLoginModal } = useAuth();
  const canEdit = hasRole(['ae_engineer', 'drda_admin']);

  const [assets, setAssets] = useState<RoadsideAsset[]>([]);
  const [typeFilter, setTypeFilter] = useState('all');
  const [condFilter, setCondFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [activeAsset, setActiveAsset] = useState<RoadsideAsset | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAssets = async () => {
    const params = new URLSearchParams();
    if (typeFilter !== 'all') params.set('asset_type', typeFilter);
    if (condFilter !== 'all') params.set('condition', condFilter);
    if (search.trim()) params.set('q', search.trim());
    const data = await fetch(`/api/assets?${params}`).then((r) => r.json());
    setAssets(data.items || []);
  };

  useEffect(() => {
    loadAssets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeFilter, condFilter, search]);

  const handleConditionChange = async (asset: RoadsideAsset, nextCond: AssetCondition) => {
    if (!user) {
      openLoginModal();
      return;
    }
    setError(null);
    try {
      await apiFetch(`/api/assets/${asset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ condition: nextCond }),
      });
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update asset condition.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Roadside Assets Registry</h1>
        <p className="mt-1 text-sm text-slate-600">
          Geotagged inventory of rural streetlights, bus shelters, culverts, drains, and signboards with condition tracking.
        </p>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="search"
            placeholder="Search road code or asset notes..."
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
          <option value="all">All Asset Types</option>
          <option value="streetlight">Streetlight</option>
          <option value="bus_stop">Bus Stop</option>
          <option value="culvert">Culvert</option>
          <option value="drain">Drain</option>
          <option value="signboard">Signboard</option>
        </select>
        <select
          value={condFilter}
          onChange={(e) => setCondFilter(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
        >
          <option value="all">All Conditions</option>
          <option value="good">Good</option>
          <option value="fair">Fair</option>
          <option value="poor">Poor</option>
          <option value="damaged">Damaged</option>
        </select>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-4 text-left">Photo</th>
                <th className="py-2.5 px-4 text-left">Asset &amp; Corridor</th>
                <th className="py-2.5 px-4 text-right">Chainage</th>
                <th className="py-2.5 px-4 text-left">Coordinates</th>
                <th className="py-2.5 px-4 text-right">Conf.</th>
                <th className="py-2.5 px-4 text-left">Condition</th>
                <th className="py-2.5 px-4 text-right">Frame</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {assets.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-2.5 px-4">
                    {a.photo_url ? (
                      <button
                        type="button"
                        onClick={() => setActiveAsset(a)}
                        className="block h-10 w-16 overflow-hidden rounded border border-slate-200 bg-slate-100"
                      >
                        <img
                          src={a.photo_url}
                          alt={labelize(a.asset_type)}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">No photo</span>
                    )}
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="font-medium text-slate-900">{labelize(a.asset_type)}</div>
                    <div className="text-xs text-slate-500">
                      <span className="font-mono">{a.road_code}</span> · {a.block_name}
                      {a.notes ? ` · ${a.notes}` : ''}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    Ch {a.chainage_km.toFixed(2)} km
                  </td>
                  <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                    {a.lat.toFixed(5)}, {a.lng.toFixed(5)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                    {Math.round(a.confidence * 100)}%
                  </td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    {canEdit ? (
                      <select
                        value={a.condition}
                        onChange={(e) => handleConditionChange(a, e.target.value as AssetCondition)}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                      >
                        <option value="good">Good</option>
                        <option value="fair">Fair</option>
                        <option value="poor">Poor</option>
                        <option value="damaged">Damaged</option>
                      </select>
                    ) : (
                      <span className={`text-xs ${conditionTextClass(a.condition)}`}>
                        {labelize(a.condition)}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setActiveAsset(a)}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      View
                    </button>
                  </td>
                </tr>
              ))}
              {assets.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-sm text-slate-500">
                    No roadside assets match your filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {activeAsset && (
        <BBoxInspector
          imageUrl={activeAsset.photo_url}
          title={`${labelize(activeAsset.asset_type)} — ${labelize(activeAsset.condition)}`}
          subtitle={`${activeAsset.road_code || ''} · Ch ${activeAsset.chainage_km.toFixed(3)} km · Confidence ${Math.round(activeAsset.confidence * 100)}%`}
          bbox={activeAsset.bbox_json}
          accentColor="#0F766E"
          onClose={() => setActiveAsset(null)}
        />
      )}
    </div>
  );
}
