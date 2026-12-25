import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import L from 'leaflet';
import { Layers, Eye } from 'lucide-react';
import type { Defect, RoadSurvey, RoadsideAsset, SurveyDetailBundle } from '../shared/types';
import { labelize, pciMeta, severityColor, statusLabel } from '../lib/format';
import { BBoxInspector } from '../components/BBoxInspector';

function interpolateCoords(coords: [number, number][], fraction: number): [number, number] {
  if (coords.length === 0) return [8.19, 77.42];
  if (fraction <= 0) return [coords[0][1], coords[0][0]];
  if (fraction >= 1) return [coords[coords.length - 1][1], coords[coords.length - 1][0]];
  const scaled = fraction * (coords.length - 1);
  const idx = Math.floor(scaled);
  const t = scaled - idx;
  const [lng1, lat1] = coords[idx];
  const [lng2, lat2] = coords[Math.min(coords.length - 1, idx + 1)];
  return [lat1 + (lat2 - lat1) * t, lng1 + (lng2 - lng1) * t];
}

export function MapPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialSurveyId = searchParams.get('survey') || '';

  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const scrubberMarkerRef = useRef<L.CircleMarker | null>(null);

  const [surveys, setSurveys] = useState<RoadSurvey[]>([]);
  const [defects, setDefects] = useState<Defect[]>([]);
  const [assets, setAssets] = useState<RoadsideAsset[]>([]);
  const [selectedSurveyId, setSelectedSurveyId] = useState<string>(initialSurveyId);
  const [selectedBundle, setSelectedBundle] = useState<SurveyDetailBundle | null>(null);

  const [colorMode, setColorMode] = useState<'pci' | 'width'>('pci');
  const [blockFilter, setBlockFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showDefects, setShowDefects] = useState(true);
  const [showAssets, setShowAssets] = useState(true);
  const [showBottlenecks, setShowBottlenecks] = useState(true);
  const [scrubFraction, setScrubFraction] = useState(0);
  const [inspectDefect, setInspectDefect] = useState<Defect | null>(null);
  const [inspectAsset, setInspectAsset] = useState<RoadsideAsset | null>(null);

  const loadAll = async () => {
    const [srvRes, defRes, astRes] = await Promise.all([
      fetch('/api/surveys?page_size=100').then((r) => r.json()),
      fetch('/api/defects').then((r) => r.json()),
      fetch('/api/assets').then((r) => r.json()),
    ]);
    setSurveys(srvRes.items || []);
    setDefects(defRes.items || []);
    setAssets(astRes.items || []);
  };

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (!selectedSurveyId) {
      setSelectedBundle(null);
      return;
    }
    fetch(`/api/surveys/${selectedSurveyId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((bundle) => {
        setSelectedBundle(bundle);
        setScrubFraction(0);
      });
  }, [selectedSurveyId]);

  const filteredSurveys = useMemo(() => {
    return surveys.filter((s) => {
      if (blockFilter !== 'all' && s.block_name !== blockFilter) return false;
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      return true;
    });
  }, [surveys, blockFilter, statusFilter]);

  const filteredSurveyIds = useMemo(
    () => new Set(filteredSurveys.map((s) => s.id)),
    [filteredSurveys]
  );

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;
    const map = L.map(mapElRef.current, {
      center: [8.225, 77.33],
      zoom: 11,
      zoomControl: true,
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  // Re-render GIS overlays on filter/layer changes
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;
    group.clearLayers();

    const bounds: [number, number][] = [];

    for (const s of filteredSurveys) {
      const coords = s.alignment_geojson.coordinates.map(([lng, lat]) => [lat, lng] as [number, number]);
      coords.forEach((c) => bounds.push(c));

      const isSelected = selectedSurveyId === s.id;
      let lineColor = pciMeta(s.pci_score).color;
      if (colorMode === 'width') {
        lineColor = s.min_width_m < 3.25 ? '#EF4444' : s.min_width_m < 3.8 ? '#F59E0B' : '#0F766E';
      }

      const poly = L.polyline(coords, {
        color: lineColor,
        weight: isSelected ? 7 : 5,
        opacity: !selectedSurveyId || isSelected ? 0.92 : 0.45,
      });

      poly.on('click', () => {
        setSelectedSurveyId(s.id);
        setSearchParams({ survey: s.id });
      });

      poly.bindPopup(
        `<div style="min-width:210px">
          <div style="font-weight:700;color:#0F172A;font-size:13px">${s.road_code}</div>
          <div style="color:#334155;font-size:12px;margin-top:2px">${s.road_name}</div>
          <div style="font-size:11px;color:#64748B;margin-top:6px;font-family:IBM Plex Mono,monospace">
            ${s.length_km.toFixed(2)} km · PCI ${s.pci_score}/100<br/>
            Width: ${s.min_width_m.toFixed(2)}–${s.max_width_m.toFixed(2)} m<br/>
            Status: ${statusLabel(s.status)}
          </div>
        </div>`
      );
      poly.addTo(group);

      // Start / End endpoints
      L.circleMarker(coords[0], {
        radius: 5,
        color: '#0F172A',
        fillColor: '#FFFFFF',
        fillOpacity: 1,
        weight: 2,
      })
        .bindTooltip(`From: ${s.from_label}`)
        .addTo(group);

      L.circleMarker(coords[coords.length - 1], {
        radius: 5,
        color: '#0F172A',
        fillColor: '#0F766E',
        fillOpacity: 1,
        weight: 2,
      })
        .bindTooltip(`To: ${s.to_label}`)
        .addTo(group);
    }

    // Highlight bottleneck segments if selected corridor bundle loaded
    if (showBottlenecks && selectedBundle) {
      const coords = selectedBundle.survey.alignment_geojson.coordinates;
      const total = Math.max(0.01, selectedBundle.survey.length_km);
      selectedBundle.segments
        .filter((seg) => seg.is_bottleneck)
        .forEach((seg) => {
          const midLatLng = interpolateCoords(coords, ((seg.start_km + seg.end_km) / 2) / total);
          L.circleMarker(midLatLng, {
            radius: 9,
            color: '#991B1B',
            fillColor: '#EF4444',
            fillOpacity: 0.35,
            weight: 2,
          })
            .bindPopup(
              `<div style="font-size:12px">
                <strong style="color:#B91C1C">Width Bottleneck</strong><br/>
                Ch ${seg.start_km.toFixed(2)}–${seg.end_km.toFixed(2)} km<br/>
                Width: <b>${seg.carriageway_width_m.toFixed(2)} m</b> (Δ ${seg.width_variation_m.toFixed(2)} m)<br/>
                IRI: ${seg.roughness_iri} m/km
              </div>`
            )
            .addTo(group);
        });
    }

    if (showDefects) {
      defects
        .filter((d) => filteredSurveyIds.has(d.survey_id))
        .filter((d) => !selectedSurveyId || d.survey_id === selectedSurveyId)
        .forEach((d) => {
          const marker = L.circleMarker([d.lat, d.lng], {
            radius: d.severity === 'critical' ? 7 : 5.5,
            color: '#FFFFFF',
            weight: 1.5,
            fillColor: severityColor(d.severity),
            fillOpacity: 0.95,
          });
          marker.on('click', () => setInspectDefect(d));
          marker.bindTooltip(
            `${labelize(d.defect_type)} (${d.severity}) · ${d.length_cm}×${d.width_cm} cm`
          );
          marker.addTo(group);
        });
    }

    if (showAssets) {
      assets
        .filter((a) => filteredSurveyIds.has(a.survey_id))
        .filter((a) => !selectedSurveyId || a.survey_id === selectedSurveyId)
        .forEach((a) => {
          const marker = L.circleMarker([a.lat, a.lng], {
            radius: 5,
            color: '#FFFFFF',
            weight: 1.5,
            fillColor: '#0F766E',
            fillOpacity: 0.95,
          });
          marker.on('click', () => setInspectAsset(a));
          marker.bindTooltip(`${labelize(a.asset_type)} · ${labelize(a.condition)}`);
          marker.addTo(group);
        });
    }

    if (selectedBundle) {
      const coords = selectedBundle.survey.alignment_geojson.coordinates.map(
        ([lng, lat]) => [lat, lng] as [number, number]
      );
      if (coords.length >= 2) {
        map.fitBounds(L.latLngBounds(coords), { padding: [55, 55] });
      }
    } else if (bounds.length >= 2) {
      map.fitBounds(L.latLngBounds(bounds), { padding: [45, 45] });
    }
  }, [
    filteredSurveys,
    filteredSurveyIds,
    defects,
    assets,
    colorMode,
    showDefects,
    showAssets,
    showBottlenecks,
    selectedSurveyId,
    selectedBundle,
    setSearchParams,
  ]);

  // Chainage scrubber marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (scrubberMarkerRef.current) {
      scrubberMarkerRef.current.remove();
      scrubberMarkerRef.current = null;
    }
    if (!selectedBundle) return;
    const latLng = interpolateCoords(
      selectedBundle.survey.alignment_geojson.coordinates,
      scrubFraction
    );
    scrubberMarkerRef.current = L.circleMarker(latLng, {
      radius: 9,
      color: '#FFFFFF',
      fillColor: '#0F172A',
      fillOpacity: 1,
      weight: 3,
    }).addTo(map);
  }, [selectedBundle, scrubFraction]);

  const blocks = useMemo(
    () => Array.from(new Set(surveys.map((s) => s.block_name))).sort(),
    [surveys]
  );

  const scrubbedKm = selectedBundle ? scrubFraction * selectedBundle.survey.length_km : 0;
  const activeSegment = selectedBundle?.segments.find(
    (s) => scrubbedKm >= s.start_km && scrubbedKm <= s.end_km + 0.01
  );

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setColorMode('pci')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                colorMode === 'pci' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Color by PCI
            </button>
            <button
              type="button"
              onClick={() => setColorMode('width')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                colorMode === 'width' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Width Bottlenecks
            </button>
          </div>

          <select
            value={blockFilter}
            onChange={(e) => setBlockFilter(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            aria-label="Filter by block"
          >
            <option value="all">All Blocks</option>
            {blocks.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            aria-label="Filter by verification status"
          >
            <option value="all">All Statuses</option>
            <option value="verified">Verified</option>
            <option value="completed">Pending Review</option>
            <option value="draft">Draft</option>
          </select>

          <select
            value={selectedSurveyId}
            onChange={(e) => {
              setSelectedSurveyId(e.target.value);
              setSearchParams(e.target.value ? { survey: e.target.value } : {});
            }}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 max-w-xs"
            aria-label="Focus corridor"
          >
            <option value="">All Kanniyakumari Corridors</option>
            {filteredSurveys.map((s) => (
              <option key={s.id} value={s.id}>
                {s.road_code} — {s.road_name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-700">
          <span className="inline-flex items-center gap-1 font-medium text-slate-500">
            <Layers className="h-3.5 w-3.5" />
            Layers:
          </span>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showDefects}
              onChange={(e) => setShowDefects(e.target.checked)}
              className="rounded border-slate-300 text-teal-700"
            />
            Defects
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showAssets}
              onChange={(e) => setShowAssets(e.target.checked)}
              className="rounded border-slate-300 text-teal-700"
            />
            Assets
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showBottlenecks}
              onChange={(e) => setShowBottlenecks(e.target.checked)}
              className="rounded border-slate-300 text-teal-700"
            />
            Bottlenecks
          </label>
        </div>
      </div>

      {/* Main Map Viewport */}
      <div className="relative rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div ref={mapElRef} className="h-[520px] sm:h-[580px] w-full" />

        {/* Subtle Map Legend */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-4 rounded-xs bg-emerald-500" />
              {colorMode === 'pci' ? 'Good (PCI ≥ 70)' : 'Standard Width (≥ 3.8 m)'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-4 rounded-xs bg-amber-500" />
              {colorMode === 'pci' ? 'Moderate (45–69)' : 'Narrow (3.25–3.79 m)'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-4 rounded-xs bg-red-500" />
              {colorMode === 'pci' ? 'Critical (< 45)' : 'Bottleneck (< 3.25 m)'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-teal-700" />
              Roadside Asset
            </span>
          </div>
          <div className="text-slate-500">
            Click any defect or asset marker to inspect bounding box
          </div>
        </div>
      </div>

      {/* Chainage Scrubber Panel when Corridor Focused */}
      {selectedBundle && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {selectedBundle.survey.road_code} — {selectedBundle.survey.road_name}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {selectedBundle.survey.from_label} → {selectedBundle.survey.to_label} · {selectedBundle.survey.length_km.toFixed(2)} km · Bearing {selectedBundle.survey.bearing_deg}° · Avg {selectedBundle.survey.avg_speed_kmh} km/h
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                const firstDef = selectedBundle.defects[0];
                if (firstDef) setInspectDefect(firstDef);
              }}
              disabled={selectedBundle.defects.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5" />
              Inspect Survey Frame
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-slate-600">
              <span>Chainage Scrubber: Ch {scrubbedKm.toFixed(3)} km</span>
              <span>
                {activeSegment ? (
                  <>
                    Width {activeSegment.carriageway_width_m.toFixed(2)} m · IRI {activeSegment.roughness_iri} m/km
                    {activeSegment.is_bottleneck && (
                      <span className="ml-2 font-semibold text-red-700">Bottleneck</span>
                    )}
                  </>
                ) : (
                  'Move slider to inspect corridor profile'
                )}
              </span>
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={scrubFraction}
              onChange={(e) => setScrubFraction(Number(e.target.value))}
              className="w-full accent-teal-700 cursor-pointer"
              aria-label="Corridor chainage scrubber"
            />
          </div>
        </div>
      )}

      {inspectDefect && (
        <BBoxInspector
          imageUrl={inspectDefect.frame_url}
          title={`${labelize(inspectDefect.defect_type)} (${labelize(inspectDefect.subtype)})`}
          subtitle={`Ch ${inspectDefect.chainage_km.toFixed(3)} km · ${inspectDefect.length_cm}×${inspectDefect.width_cm}×${inspectDefect.depth_cm} cm · Confidence ${Math.round(inspectDefect.confidence * 100)}%`}
          bbox={inspectDefect.bbox_json}
          defect={inspectDefect}
          onClose={() => setInspectDefect(null)}
          onDefectUpdated={() => {
            loadAll();
            if (selectedSurveyId) {
              fetch(`/api/surveys/${selectedSurveyId}`).then((r) => r.json()).then(setSelectedBundle);
            }
          }}
        />
      )}

      {inspectAsset && (
        <BBoxInspector
          imageUrl={inspectAsset.photo_url}
          title={`${labelize(inspectAsset.asset_type)} — ${labelize(inspectAsset.condition)}`}
          subtitle={`Ch ${inspectAsset.chainage_km.toFixed(3)} km · Confidence ${Math.round(inspectAsset.confidence * 100)}% · ${inspectAsset.lat.toFixed(5)}, ${inspectAsset.lng.toFixed(5)}`}
          bbox={inspectAsset.bbox_json}
          accentColor="#0F766E"
          onClose={() => setInspectAsset(null)}
        />
      )}
    </div>
  );
}
