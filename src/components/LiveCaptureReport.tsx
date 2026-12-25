import React from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts';
import {
  Save,
  Download,
  Printer,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import type { LiveDetection, RoadType } from '../lib/liveVision';
import { roadTypeLabel } from '../lib/liveVision';
import { labelize, pciMeta, severityColor, severityTextClass } from '../lib/format';
import type { DefectType, Severity } from '../shared/types';

export interface LiveSessionSummary {
  sourceLabel: string;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  framesScanned: number;
  avgFps: number;
  beepsFired: number;
  detections: LiveDetection[];
  primaryRoadType: RoadType;
  roadTypeCounts: Record<RoadType, number>;
  roadFrames: number;
  nonRoadFrames: number;
  avgWidthM: number;
  minWidthM: number;
  maxWidthM: number;
  distanceMeters: number;
  distanceSource: 'gps' | 'speed_estimate';
}

interface LiveCaptureReportProps {
  summary: LiveSessionSummary;
  saved: boolean;
  saving: boolean;
  saveMessage: string | null;
  saveError: string | null;
  onSaveToSurvey: () => void;
  onStartNewScan: () => void;
}

function escapeCsvCell(val: unknown): string {
  const s = val == null ? '' : String(val);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function estimateSessionPci(detections: LiveDetection[]): number {
  const weights: Record<Severity, number> = {
    low: 3,
    moderate: 7,
    high: 13,
    critical: 20,
  };
  const penalty = detections.reduce((acc, d) => {
    const typeMult = d.defect_type === 'pothole' ? 1.2 : d.defect_type === 'edge_failure' ? 1.1 : 1.0;
    return acc + weights[d.severity] * typeMult;
  }, 0);
  return Math.round(Math.max(15, Math.min(98, 98 - penalty * 0.72)));
}

function formatDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatLength(meters: number): { primary: string; secondary: string } {
  const safeM = Math.max(0, meters);
  if (safeM >= 1000) {
    return {
      primary: `${(safeM / 1000).toFixed(2)} km`,
      secondary: `${Math.round(safeM)} m`,
    };
  }
  return {
    primary: `${Math.round(safeM)} m`,
    secondary: `${(safeM / 1000).toFixed(3)} km`,
  };
}

export function LiveCaptureReport({
  summary,
  saved,
  saving,
  saveMessage,
  saveError,
  onSaveToSurvey,
  onStartNewScan,
}: LiveCaptureReportProps) {
  const { detections } = summary;

  const countsByType: Record<DefectType, number> = {
    pothole: 0,
    crack: 0,
    edge_failure: 0,
    waterlogging: 0,
    other_damage: 0,
  };
  const countsBySeverity: Record<Severity, number> = {
    critical: 0,
    high: 0,
    moderate: 0,
    low: 0,
  };

  for (const d of detections) {
    countsByType[d.defect_type] = (countsByType[d.defect_type] ?? 0) + 1;
    countsBySeverity[d.severity] = (countsBySeverity[d.severity] ?? 0) + 1;
  }

  const criticalPotholes = detections.filter(
    (d) => d.defect_type === 'pothole' && (d.severity === 'critical' || d.severity === 'high')
  ).length;
  const estPci = estimateSessionPci(detections);
  const pm = pciMeta(estPci);

  const totalCheckedFrames = Math.max(1, summary.roadFrames + summary.nonRoadFrames);
  const roadRatePct = Math.round((summary.roadFrames / totalCheckedFrames) * 100);
  const lenFmt = formatLength(summary.distanceMeters);
  const widthRangeLabel =
    summary.avgWidthM > 0
      ? `Range ${summary.minWidthM.toFixed(2)}–${summary.maxWidthM.toFixed(2)} m`
      : 'No road surface verified';

  const typeChartData = [
    { name: 'Potholes', count: countsByType.pothole, color: '#DC2626' },
    { name: 'Cracks', count: countsByType.crack, color: '#F59E0B' },
    { name: 'Edge Failures', count: countsByType.edge_failure, color: '#D97706' },
    { name: 'Waterlogging', count: countsByType.waterlogging, color: '#0F766E' },
    { name: 'Other', count: countsByType.other_damage, color: '#64748B' },
  ];

  const severityChartData = [
    { name: 'Critical', count: countsBySeverity.critical, color: '#DC2626' },
    { name: 'High', count: countsBySeverity.high, color: '#EF4444' },
    { name: 'Moderate', count: countsBySeverity.moderate, color: '#F59E0B' },
    { name: 'Low', count: countsBySeverity.low, color: '#10B981' },
  ];

  const roadTypeChartData = [
    { name: 'Highway', count: summary.roadTypeCounts.highway ?? 0, color: '#0F766E' },
    { name: 'Tar Road', count: summary.roadTypeCounts.tar_road ?? 0, color: '#334155' },
    { name: 'Mud Road', count: summary.roadTypeCounts.mud_road ?? 0, color: '#B45309' },
    { name: 'Off-Road', count: summary.roadTypeCounts.off_road ?? 0, color: '#65A30D' },
    { name: 'Not Road', count: summary.roadTypeCounts.not_road ?? 0, color: '#DC2626' },
  ];

  const handleDownloadCsv = () => {
    const header = [
      'index',
      'timestamp',
      'elapsed_sec',
      'defect_type',
      'subtype',
      'severity',
      'confidence',
      'road_type',
      'est_width_m',
      'session_length_km',
      'distance_source',
      'lat',
      'lng',
      'bbox_x',
      'bbox_y',
      'bbox_w',
      'bbox_h',
    ];
    const sessionLenKm = (summary.distanceMeters / 1000).toFixed(3);
    const rows = [header.join(',')];
    detections
      .slice()
      .reverse()
      .forEach((d, idx) => {
        const elapsed = Math.max(0, Math.round((d.timestamp - summary.startedAt) / 1000));
        rows.push(
          [
            idx + 1,
            new Date(d.timestamp).toISOString(),
            elapsed,
            d.defect_type,
            d.subtype,
            d.severity,
            d.confidence,
            d.road_type ?? summary.primaryRoadType,
            d.estimated_width_m ?? summary.avgWidthM,
            sessionLenKm,
            summary.distanceSource,
            d.lat ?? '',
            d.lng ?? '',
            d.bbox.x,
            d.bbox.y,
            d.bbox.w,
            d.bbox.h,
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      });
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `motosurvey-live-report-${new Date(summary.endedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5">
        <div>
          <p className="text-xs font-medium text-teal-700">Live Video Capture Summary</p>
          <h2 className="mt-0.5 text-xl font-bold text-slate-900">Final Road Inspection Report</h2>
          <p className="mt-1 text-xs font-mono tabular-nums text-slate-500">
            {summary.sourceLabel} · {roadTypeLabel(summary.primaryRoadType)} · Duration {formatDuration(summary.durationSec)} · {summary.framesScanned} frames · {summary.avgFps} avg fps · {summary.beepsFired} beep alerts
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <button
            type="button"
            onClick={onStartNewScan}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            New Live Scan
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </button>
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={detections.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={onSaveToSurvey}
            disabled={saving || saved || detections.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
          >
            {saved ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
            {saved ? 'Saved to Survey' : saving ? 'Saving...' : 'Save to Survey'}
          </button>
        </div>
      </div>

      {saveMessage && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{saveMessage}</span>
        </div>
      )}
      {saveError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{saveError}</span>
        </div>
      )}

      {(summary.primaryRoadType === 'not_road' || summary.roadFrames === 0) && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <p className="font-semibold">Road Not Detected in This Capture</p>
            <p className="text-xs text-amber-800 mt-0.5">
              No outdoor road surface was verified during this recording (for example, indoor room, wall, ceiling, or covered camera). Defect detection remained paused to prevent false pothole or waterlogging counts.
            </p>
          </div>
        </div>
      )}

      {/* Road Classification & Geometry Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 rounded-lg border border-slate-200 bg-white">
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Detected Road Type</p>
          <p className="mt-2 text-xl font-bold text-slate-900">
            {roadTypeLabel(summary.primaryRoadType)}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {summary.roadFrames} road frames classified
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Estimated Road Width</p>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {summary.avgWidthM > 0 ? `${summary.avgWidthM.toFixed(2)} m` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {widthRangeLabel}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Final Road Length</p>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {lenFmt.primary}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {lenFmt.secondary} · {summary.distanceSource === 'gps' ? 'GPS Haversine' : 'Speed estimate'}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Road Verification Rate</p>
          <p
            className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
              roadRatePct < 60 ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {roadRatePct}%
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {summary.nonRoadFrames} non-road frames skipped
          </p>
        </div>
      </section>

      {/* Defect KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 rounded-lg border border-slate-200 bg-white">
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Total Defects Detected</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900">
            {detections.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {summary.beepsFired} audio alert(s) triggered
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Potholes Detected</p>
          <p
            className={`mt-2 text-3xl font-bold font-mono tabular-nums ${
              countsByType.pothole > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {countsByType.pothole}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {criticalPotholes} high / critical priority
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Cracks &amp; Edge Failures</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900">
            {countsByType.crack + countsByType.edge_failure}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {countsByType.crack} cracks · {countsByType.edge_failure} edge drops
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Estimated Run PCI</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900">
            {estPci} <span className="text-base font-normal text-slate-500">/ 100</span>
          </p>
          <p className={`mt-1 text-xs font-medium ${pm.textClass}`}>
            {pm.label} · {countsByType.waterlogging} waterlogging
          </p>
        </div>
      </section>

      {/* Recharts Breakdown */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Road Type Breakdown</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Frames classified across road surfaces &amp; non-road gate
          </p>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={roadTypeChartData} margin={{ top: 8, right: 8, left: -18, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#475569' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip
                  contentStyle={{ borderRadius: '6px', border: '1px solid #E2E8F0', fontSize: '12px' }}
                />
                <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={40}>
                  {roadTypeChartData.map((item) => (
                    <Cell key={item.name} fill={item.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Defects by Category</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Counts detected on verified road frames
          </p>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={typeChartData} margin={{ top: 8, right: 8, left: -18, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#475569' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip
                  contentStyle={{ borderRadius: '6px', border: '1px solid #E2E8F0', fontSize: '12px' }}
                />
                <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={40}>
                  {typeChartData.map((item) => (
                    <Cell key={item.name} fill={item.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Severity Distribution</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Breakdown of captured distress by urgency tier
          </p>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={severityChartData} margin={{ top: 8, right: 8, left: -18, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip
                  contentStyle={{ borderRadius: '6px', border: '1px solid #E2E8F0', fontSize: '12px' }}
                />
                <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={40}>
                  {severityChartData.map((item) => (
                    <Cell key={item.name} fill={item.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Captured Snapshot Evidence Ledger */}
      <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Captured Defect Evidence ({detections.length})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Verified road snapshot frames with bounding boxes, road surface type, and estimated width
            </p>
          </div>
        </div>

        {detections.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No potholes or surface defects exceeded the road-adaptive threshold during this live capture.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs font-medium text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-4 text-left">Snapshot</th>
                  <th className="py-2.5 px-4 text-left">Defect Type</th>
                  <th className="py-2.5 px-4 text-left">Road Type &amp; Width</th>
                  <th className="py-2.5 px-4 text-left">Severity</th>
                  <th className="py-2.5 px-4 text-right">Confidence</th>
                  <th className="py-2.5 px-4 text-right">Elapsed</th>
                  <th className="py-2.5 px-4 text-left">GPS Coordinates</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {detections
                  .slice()
                  .reverse()
                  .map((d, idx) => {
                    const elapsedSec = Math.max(0, (d.timestamp - summary.startedAt) / 1000);
                    return (
                      <tr key={d.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4">
                          {d.snapshot_data_url ? (
                            <div className="relative h-12 w-20 overflow-hidden rounded border border-slate-200 bg-slate-900">
                              <img
                                src={d.snapshot_data_url}
                                alt={`${labelize(d.defect_type)} snapshot ${idx + 1}`}
                                className="h-full w-full object-cover"
                              />
                              <svg
                                className="pointer-events-none absolute inset-0 h-full w-full"
                                viewBox="0 0 100 100"
                                preserveAspectRatio="none"
                              >
                                <rect
                                  x={d.bbox.x * 100}
                                  y={d.bbox.y * 100}
                                  width={d.bbox.w * 100}
                                  height={d.bbox.h * 100}
                                  fill="none"
                                  stroke={severityColor(d.severity)}
                                  strokeWidth="4"
                                />
                              </svg>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">No frame</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-slate-900">{labelize(d.defect_type)}</div>
                          <div className="text-xs text-slate-500">{labelize(d.subtype)}</div>
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="text-xs font-medium text-slate-800">
                            {roadTypeLabel(d.road_type ?? summary.primaryRoadType)}
                          </div>
                          <div className="text-xs font-mono tabular-nums text-slate-500">
                            {d.estimated_width_m ? `${d.estimated_width_m.toFixed(2)} m` : '—'}
                          </div>
                        </td>
                        <td className={`py-2.5 px-4 text-xs ${severityTextClass(d.severity)}`}>
                          {labelize(d.severity)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                          {Math.round(d.confidence * 100)}%
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                          +{formatDuration(elapsedSec)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-600">
                          {d.lat != null && d.lng != null ? `${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}` : '—'}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="flex items-start gap-2.5 text-xs text-slate-600 border-t border-slate-200 pt-4">
        <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
        <p>
          Real-time road type classification, carriageway width, speed-estimated length, and on-device defect detections are provisional monocular screening outputs. Save detections to the corridor survey and complete Assistant Engineer calibration verification before tendering or repair scheduling.
        </p>
      </div>
    </div>
  );
}
