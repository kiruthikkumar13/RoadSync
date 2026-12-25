import React, { useState } from 'react';
import { X, CheckCircle2, AlertTriangle, Ruler } from 'lucide-react';
import type { BBox, Defect, RepairStatus, Severity } from '../shared/types';
import { labelize, severityColor } from '../lib/format';
import { useAuth } from '../lib/auth';

interface BBoxInspectorProps {
  imageUrl: string | null;
  title: string;
  subtitle: string;
  bbox: BBox | null;
  accentColor?: string;
  defect?: Defect;
  onClose: () => void;
  onDefectUpdated?: (updated: Defect) => void;
}

export function BBoxInspector({
  imageUrl,
  title,
  subtitle,
  bbox,
  accentColor,
  defect,
  onClose,
  onDefectUpdated,
}: BBoxInspectorProps) {
  const { user, hasRole, apiFetch, openLoginModal } = useAuth();
  const canEdit = hasRole(['ae_engineer', 'drda_admin']);

  const [lengthCm, setLengthCm] = useState(defect?.length_cm ?? 0);
  const [widthCm, setWidthCm] = useState(defect?.width_cm ?? 0);
  const [depthCm, setDepthCm] = useState(defect?.depth_cm ?? 0);
  const [severity, setSeverity] = useState<Severity>(defect?.severity ?? 'moderate');
  const [repairStatus, setRepairStatus] = useState<RepairStatus>(defect?.repair_status ?? 'open');
  const [verified, setVerified] = useState<boolean>(defect?.verified_by_engineer ?? false);
  const [notes, setNotes] = useState(defect?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const boxColor = accentColor || (defect ? severityColor(defect.severity) : '#0F766E');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!defect) return;
    if (!user) {
      openLoginModal();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await apiFetch<Defect>(`/api/defects/${defect.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          length_cm: Number(lengthCm),
          width_cm: Number(widthCm),
          depth_cm: Number(depthCm),
          severity,
          repair_status: repairStatus,
          verified_by_engineer: verified,
          notes,
        }),
      });
      onDefectUpdated?.(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save defect update.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="w-full max-w-4xl overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-slate-900 truncate">{title}</h2>
            <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors shrink-0"
            aria-label="Close inspector"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className={`grid grid-cols-1 ${defect ? 'lg:grid-cols-12' : ''}`}>
          {/* Image canvas with SVG normalized bounding box */}
          <div className={`${defect ? 'lg:col-span-7' : ''} bg-slate-900 flex flex-col`}>
            <div className="relative aspect-video w-full overflow-hidden">
              {imageUrl && !imgFailed ? (
                <img
                  src={imageUrl}
                  alt={title}
                  referrerPolicy="no-referrer"
                  onError={() => setImgFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-slate-800 text-slate-300">
                  <div className="text-center px-6">
                    <Ruler className="mx-auto h-8 w-8 text-slate-400 mb-2" />
                    <p className="text-sm font-medium">{title}</p>
                    <p className="text-xs text-slate-400 mt-1">Survey frame unavailable</p>
                  </div>
                </div>
              )}

              {bbox && !imgFailed && (
                <svg
                  className="pointer-events-none absolute inset-0 h-full w-full"
                  viewBox="0 0 1000 562.5"
                  preserveAspectRatio="none"
                >
                  <rect
                    x={bbox.x * 1000}
                    y={bbox.y * 562.5}
                    width={bbox.w * 1000}
                    height={bbox.h * 562.5}
                    fill="none"
                    stroke={boxColor}
                    strokeWidth="4"
                    rx="4"
                  />
                  <rect
                    x={bbox.x * 1000}
                    y={Math.max(4, bbox.y * 562.5 - 28)}
                    width={Math.min(340, Math.max(160, title.length * 10))}
                    height="24"
                    fill={boxColor}
                    rx="3"
                  />
                  <text
                    x={bbox.x * 1000 + 8}
                    y={Math.max(20, bbox.y * 562.5 - 11)}
                    fill="#FFFFFF"
                    fontSize="14"
                    fontWeight="600"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {labelize(defect?.defect_type ?? title)}
                  </text>
                </svg>
              )}
            </div>

            <div className="flex items-start gap-2 bg-slate-950/95 px-4 py-2.5 text-xs text-slate-300">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
              <p>
                Monocular 2D depth and dimensional estimates are calibrated approximations from camera mounting height. Confirm in field before tendering or billing.
              </p>
            </div>
          </div>

          {defect && (
            <form onSubmit={handleSave} className="lg:col-span-5 flex flex-col justify-between p-5 gap-4">
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-3">
                  <label className="block">
                    <span className="text-xs font-medium text-slate-600">Length (cm)</span>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      disabled={!canEdit}
                      value={lengthCm}
                      onChange={(e) => setLengthCm(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 disabled:bg-slate-50"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs font-medium text-slate-600">Width (cm)</span>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      disabled={!canEdit}
                      value={widthCm}
                      onChange={(e) => setWidthCm(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 disabled:bg-slate-50"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs font-medium text-slate-600">Depth (cm)</span>
                    <input
                      type="number"
                      step="0.1"
                      min="0.2"
                      disabled={!canEdit}
                      value={depthCm}
                      onChange={(e) => setDepthCm(Number(e.target.value))}
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 disabled:bg-slate-50"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="text-xs font-medium text-slate-600">Severity</span>
                    <select
                      disabled={!canEdit}
                      value={severity}
                      onChange={(e) => setSeverity(e.target.value as Severity)}
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 disabled:bg-slate-50"
                    >
                      <option value="low">Low</option>
                      <option value="moderate">Moderate</option>
                      <option value="high">High</option>
                      <option value="critical">Critical</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="text-xs font-medium text-slate-600">Repair Status</span>
                    <select
                      disabled={!canEdit}
                      value={repairStatus}
                      onChange={(e) => setRepairStatus(e.target.value as RepairStatus)}
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 disabled:bg-slate-50"
                    >
                      <option value="open">Open</option>
                      <option value="scheduled">Scheduled</option>
                      <option value="in_progress">In Progress</option>
                      <option value="resolved">Resolved</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </label>
                </div>

                <label className="block">
                  <span className="text-xs font-medium text-slate-600">Engineer Notes</span>
                  <textarea
                    rows={3}
                    disabled={!canEdit}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 disabled:bg-slate-50"
                  />
                </label>

                <label className="flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={verified}
                    onChange={(e) => setVerified(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    Verified by Engineer (AE Sign-off)
                  </span>
                </label>

                <div className="border-t border-slate-100 pt-3 text-xs text-slate-500 font-mono tabular-nums space-y-1">
                  <div>Estimated area: {(((lengthCm / 100) * (widthCm / 100)) * 0.82).toFixed(3)} m²</div>
                  <div>AI confidence: {Math.round(defect.confidence * 100)}% · Coordinates: {defect.lat.toFixed(5)}, {defect.lng.toFixed(5)}</div>
                </div>

                {error && (
                  <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {error}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  Close
                </button>
                {canEdit ? (
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60 transition-colors"
                  >
                    {saving ? 'Saving...' : 'Save Verification'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={openLoginModal}
                    className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 transition-colors"
                  >
                    Sign in as AE to Edit
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
