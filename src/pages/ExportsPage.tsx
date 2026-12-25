import React, { useEffect, useState } from 'react';
import { Download, FileJson, FileCode2, Archive, FileSpreadsheet } from 'lucide-react';
import type { RoadSurvey } from '../shared/types';
import { pciMeta } from '../lib/format';

export function ExportsPage() {
  const [surveys, setSurveys] = useState<RoadSurvey[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [previewFormat, setPreviewFormat] = useState<'geojson' | 'kml' | 'csv'>('geojson');
  const [previewText, setPreviewText] = useState<string>('');
  const [loadingPreview, setLoadingPreview] = useState(false);

  useEffect(() => {
    fetch('/api/surveys?page_size=100')
      .then((r) => r.json())
      .then((d) => {
        const items: RoadSurvey[] = d.items || [];
        setSurveys(items);
        if (items.length > 0) setSelectedId(items[0].id);
      });
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    setLoadingPreview(true);
    fetch(`/api/exports/${encodeURIComponent(selectedId)}.${previewFormat}`)
      .then((r) => r.text())
      .then((txt) => setPreviewText(txt.slice(0, 12000)))
      .finally(() => setLoadingPreview(false));
  }, [selectedId, previewFormat]);

  const activeSurvey = surveys.find((s) => s.id === selectedId);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">GIS Export Hub</h1>
        <p className="mt-1 text-sm text-slate-600">
          Preview and download schema-validated GeoJSON, KML 2.2, KMZ archive, and CSV engineering reports directly from the DRDA backend.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Corridor Picker */}
        <div className="lg:col-span-4 rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900">
            Select Road Corridor
          </div>
          <div className="divide-y divide-slate-100">
            {surveys.map((s) => {
              const pm = pciMeta(s.pci_score);
              const active = s.id === selectedId;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedId(s.id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    active ? 'bg-teal-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900">{s.road_code}</span>
                    <span className={`font-mono text-xs font-semibold ${pm.textClass}`}>PCI {s.pci_score}</span>
                  </div>
                  <div className="mt-0.5 text-sm font-medium text-slate-800 truncate">{s.road_name}</div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {s.block_name} · {s.length_km.toFixed(2)} km · {s.defect_count ?? 0} defects
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Download Actions + Live Preview */}
        <div className="lg:col-span-8 space-y-5">
          {activeSurvey && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <a
                href={`/api/exports/${encodeURIComponent(activeSurvey.id)}.geojson`}
                download={`${activeSurvey.road_code}.geojson`}
                className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 hover:border-teal-600 transition-colors"
              >
                <FileJson className="h-5 w-5 text-teal-700" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">GeoJSON</div>
                  <div className="text-xs text-slate-500">RFC 7946 FeatureCollection</div>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700">
                  <Download className="h-3.5 w-3.5" />
                  Download .geojson
                </span>
              </a>

              <a
                href={`/api/exports/${encodeURIComponent(activeSurvey.id)}.kml`}
                download={`${activeSurvey.road_code}.kml`}
                className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 hover:border-teal-600 transition-colors"
              >
                <FileCode2 className="h-5 w-5 text-teal-700" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">KML 2.2</div>
                  <div className="text-xs text-slate-500">Styled Google Earth XML</div>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700">
                  <Download className="h-3.5 w-3.5" />
                  Download .kml
                </span>
              </a>

              <a
                href={`/api/exports/${encodeURIComponent(activeSurvey.id)}.kmz`}
                download={`${activeSurvey.road_code}.kmz`}
                className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 hover:border-teal-600 transition-colors"
              >
                <Archive className="h-5 w-5 text-teal-700" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">KMZ Package</div>
                  <div className="text-xs text-slate-500">Compressed doc.kml ZIP</div>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700">
                  <Download className="h-3.5 w-3.5" />
                  Download .kmz
                </span>
              </a>

              <a
                href={`/api/exports/${encodeURIComponent(activeSurvey.id)}.csv`}
                download={`${activeSurvey.road_code}.csv`}
                className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 hover:border-teal-600 transition-colors"
              >
                <FileSpreadsheet className="h-5 w-5 text-teal-700" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">CSV Summary</div>
                  <div className="text-xs text-slate-500">Segments, defects &amp; assets</div>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700">
                  <Download className="h-3.5 w-3.5" />
                  Download .csv
                </span>
              </a>
            </div>
          )}

          {/* Code Preview */}
          <div className="rounded-lg border border-slate-200 bg-slate-950 overflow-hidden">
            <div className="flex items-center justify-between gap-4 border-b border-slate-800 px-4 py-2.5">
              <div className="flex gap-1">
                {(['geojson', 'kml', 'csv'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setPreviewFormat(fmt)}
                    className={`rounded px-3 py-1 text-xs font-medium uppercase transition-colors ${
                      previewFormat === fmt
                        ? 'bg-teal-700 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
              <span className="text-xs font-mono text-slate-400">
                {activeSurvey?.road_code}.{previewFormat}
              </span>
            </div>
            <pre className="h-96 overflow-auto p-4 text-xs font-mono leading-relaxed text-slate-200">
              {loadingPreview ? 'Generating GIS export preview...' : previewText}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
