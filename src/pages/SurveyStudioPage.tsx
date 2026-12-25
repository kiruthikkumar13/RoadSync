import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import L from 'leaflet';
import {
  Play,
  Square,
  Upload,
  Sparkles,
  WifiOff,
  CheckCircle2,
  AlertTriangle,
  Sliders,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { KANNIYAKUMARI_BLOCKS, haversineKmClient, labelize, severityColor } from '../lib/format';
import { enqueueTelemetryChunk, flushTelemetryQueue, getQueuedChunks } from '../lib/offlineQueue';
import type { SurveyDetailBundle, TelemetryPoint } from '../shared/types';
import { LiveCameraScanner } from '../components/LiveCameraScanner';

export function SurveyStudioPage() {
  const navigate = useNavigate();
  const { user, token, apiFetch, openLoginModal } = useAuth();
  const [studioTab, setStudioTab] = useState<'live' | 'corridor'>('live');

  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const replayTimerRef = useRef<number | null>(null);
  const watchIdRef = useRef<number | null>(null);

  // Corridor metadata
  const [roadCode, setRoadCode] = useState(`KK-AG-${Math.floor(100 + Math.random() * 800)}`);
  const [roadName, setRoadName] = useState('Vadasery — Ozhuginasery Rural Link Road');
  const [blockName, setBlockName] = useState('Agastheeswaram');
  const [fromLabel, setFromLabel] = useState('Vadasery Cross');
  const [toLabel, setToLabel] = useState('Ozhuginasery Bridge');
  const [startLat, setStartLat] = useState(8.1872);
  const [startLng, setStartLng] = useState(77.4285);
  const [endLat, setEndLat] = useState(8.1984);
  const [endLng, setEndLng] = useState(77.4412);
  const [pinMode, setPinMode] = useState<'from' | 'to'>('from');

  // Camera calibration
  const [cameraHeightM, setCameraHeightM] = useState(1.25);
  const [laneRefM, setLaneRefM] = useState(3.75);

  // Recording / offline / telemetry state
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [capturing, setCapturing] = useState<'idle' | 'gps' | 'replay'>('idle');
  const [telemetry, setTelemetry] = useState<TelemetryPoint[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);

  // Active persisted survey bundle & media
  const [activeSurvey, setActiveSurvey] = useState<SurveyDetailBundle | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string>(
    '/src/assets/images/survey_pothole_road_1798187507084.jpg'
  );
  const [analysisMode, setAnalysisMode] = useState<'gemini' | 'demo'>('demo');
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(false);

  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((h) => {
        if (h.gemini_configured) {
          setGeminiConfigured(true);
          setAnalysisMode('gemini');
        }
      })
      .catch(() => {});
    getQueuedChunks().then((q) => setQueuedCount(q.length)).catch(() => {});
  }, []);

  // Init Leaflet pin-picker map whenever Corridor tab is active
  useEffect(() => {
    if (studioTab !== 'corridor' || !mapElRef.current || mapRef.current) return;
    const map = L.map(mapElRef.current, {
      center: [startLat, startLng],
      zoom: 14,
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap',
      maxZoom: 19,
    }).addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    map.on('click', (e: L.LeafletMouseEvent) => {
      const lat = Number(e.latlng.lat.toFixed(6));
      const lng = Number(e.latlng.lng.toFixed(6));
      setPinMode((curr) => {
        if (curr === 'from') {
          setStartLat(lat);
          setStartLng(lng);
          return 'to';
        }
        setEndLat(lat);
        setEndLng(lng);
        return 'from';
      });
    });

    return () => {
      if (replayTimerRef.current) window.clearInterval(replayTimerRef.current);
      if (watchIdRef.current != null) navigator.geolocation?.clearWatch(watchIdRef.current);
      map.remove();
      mapRef.current = null;
      routeLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studioTab]);

  // Draw corridor endpoints and captured GPS trace
  useEffect(() => {
    const group = routeLayerRef.current;
    const map = mapRef.current;
    if (!group || !map) return;
    group.clearLayers();

    L.circleMarker([startLat, startLng], {
      radius: 7,
      color: '#0F172A',
      fillColor: '#10B981',
      fillOpacity: 1,
      weight: 2,
    })
      .bindTooltip('From')
      .addTo(group);

    L.circleMarker([endLat, endLng], {
      radius: 7,
      color: '#0F172A',
      fillColor: '#EF4444',
      fillOpacity: 1,
      weight: 2,
    })
      .bindTooltip('To')
      .addTo(group);

    const trace: [number, number][] =
      telemetry.length >= 2
        ? telemetry.map((p) => [p.lat, p.lng])
        : [
            [startLat, startLng],
            [endLat, endLng],
          ];

    L.polyline(trace, {
      color: '#0F766E',
      weight: 4,
      dashArray: telemetry.length >= 2 ? undefined : '6 6',
    }).addTo(group);
  }, [startLat, startLng, endLat, endLng, telemetry]);

  const stopCapture = () => {
    if (replayTimerRef.current) {
      window.clearInterval(replayTimerRef.current);
      replayTimerRef.current = null;
    }
    if (watchIdRef.current != null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setCapturing('idle');
  };

  const startReplay = () => {
    stopCapture();
    setTelemetry([]);
    setCapturing('replay');
    setErrorMsg(null);
    let step = 0;
    const totalSteps = 12;

    replayTimerRef.current = window.setInterval(() => {
      step += 1;
      const t = step / totalSteps;
      const jitterLat = Math.sin(step * 1.3) * 0.00025;
      const jitterLng = Math.cos(step * 0.9) * 0.0002;
      const isNarrowZone = step >= 5 && step <= 7;
      const point: TelemetryPoint = {
        lat: Number((startLat + (endLat - startLat) * t + jitterLat).toFixed(6)),
        lng: Number((startLng + (endLng - startLng) * t + jitterLng).toFixed(6)),
        timestamp: Date.now(),
        speed_kmh: Number((24 + Math.sin(step * 0.8) * 6).toFixed(1)),
        accel_z: Number((isNarrowZone ? 4.8 + Math.random() * 2.1 : 1.1 + Math.random() * 0.8).toFixed(2)),
        estimated_width_m: Number((isNarrowZone ? laneRefM - 0.85 : laneRefM - 0.1 + Math.random() * 0.2).toFixed(2)),
      };
      setTelemetry((prev) => [...prev, point]);
      if (step >= totalSteps) {
        stopCapture();
      }
    }, 350);
  };

  const startLiveGps = () => {
    if (!navigator.geolocation) {
      setErrorMsg('Geolocation is unavailable on this browser. Use Desktop Replay instead.');
      return;
    }
    stopCapture();
    setErrorMsg(null);
    setCapturing('gps');

    const latestAccel = { z: 1.4 };
    const onMotion = (ev: DeviceMotionEvent) => {
      const z = ev.accelerationIncludingGravity?.z;
      if (typeof z === 'number' && Number.isFinite(z)) {
        latestAccel.z = Number(Math.abs(z - 9.81).toFixed(2));
      }
    };
    window.addEventListener('devicemotion', onMotion, { passive: true });

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const speedKmh = pos.coords.speed != null ? Math.max(0, pos.coords.speed * 3.6) : 25;
        setTelemetry((prev) => [
          ...prev,
          {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            timestamp: Date.now(),
            speed_kmh: Number(speedKmh.toFixed(1)),
            accel_z: latestAccel.z,
            estimated_width_m: laneRefM,
          },
        ]);
      },
      (err) => {
        setErrorMsg(`GPS capture error: ${err.message}. Switch to Desktop Replay to test.`);
        stopCapture();
      },
      { enableHighAccuracy: true, maximumAge: 1000 }
    );
  };

  const handleCreateAndSync = async () => {
    if (!user) {
      openLoginModal();
      return;
    }
    setBusyMsg('Saving road corridor record...');
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const coords: [number, number][] =
        telemetry.length >= 2
          ? telemetry.map((p) => [p.lng, p.lat])
          : [
              [startLng, startLat],
              [endLng, endLat],
            ];

      const bundle = await apiFetch<SurveyDetailBundle>('/api/surveys', {
        method: 'POST',
        body: JSON.stringify({
          road_code: roadCode,
          road_name: roadName,
          block_name: blockName,
          from_label: fromLabel,
          to_label: toLabel,
          start_lat: startLat,
          start_lng: startLng,
          end_lat: endLat,
          end_lng: endLng,
          alignment_coordinates: coords,
          camera_height_m: cameraHeightM,
          lane_ref_m: laneRefM,
        }),
      });

      setActiveSurvey(bundle);

      if (telemetry.length > 0) {
        if (simulateOffline || !navigator.onLine) {
          await enqueueTelemetryChunk(bundle.survey.id, bundle.survey.road_code, telemetry);
          const q = await getQueuedChunks();
          setQueuedCount(q.length);
          setSuccessMsg(
            `Survey ${bundle.survey.road_code} created. ${telemetry.length} GPS+IMU points queued offline in IndexedDB (Dexie).`
          );
        } else {
          setBusyMsg('Syncing GPS + IMU telemetry...');
          const res = await apiFetch<{ survey: SurveyDetailBundle }>(
            `/api/surveys/${bundle.survey.id}/telemetry`,
            {
              method: 'POST',
              body: JSON.stringify({ points: telemetry }),
            }
          );
          setActiveSurvey(res.survey);
          setSuccessMsg(
            `Survey ${bundle.survey.road_code} saved with ${telemetry.length} synced GPS+IMU points and chainage segments.`
          );
        }
      } else {
        setSuccessMsg(`Survey ${bundle.survey.road_code} created and ready for frame upload & analysis.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save survey.');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleFlushOffline = async () => {
    if (!token) {
      openLoginModal();
      return;
    }
    setBusyMsg('Syncing offline Dexie queue...');
    const res = await flushTelemetryQueue(token);
    const q = await getQueuedChunks();
    setQueuedCount(q.length);
    setBusyMsg(null);
    setSuccessMsg(`Synced ${res.synced} queued chunk(s)${res.failed ? `, ${res.failed} failed` : ''}.`);
    if (activeSurvey) {
      const refreshed = await fetch(`/api/surveys/${activeSurvey.survey.id}`).then((r) => r.json());
      setActiveSurvey(refreshed);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') setPreviewDataUrl(reader.result);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleAnalyze = async () => {
    if (!user) {
      openLoginModal();
      return;
    }
    if (!activeSurvey) {
      setErrorMsg('First click "Save Survey & Sync Telemetry" to create the corridor record.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusyMsg(
      analysisMode === 'gemini'
        ? 'Running Gemini Vision structured defect & asset extraction...'
        : 'Running calibrated demo vision extraction...'
    );

    try {
      let mediaId: string | undefined;
      if (selectedFile) {
        const form = new FormData();
        form.append('file', selectedFile);
        form.append('lat', String(startLat));
        form.append('lng', String(startLng));
        form.append('chainage_km', String(Number((activeSurvey.survey.length_km * 0.35).toFixed(2))));
        const uploaded = await apiFetch<{ id: string }>(`/api/surveys/${activeSurvey.survey.id}/media`, {
          method: 'POST',
          body: form,
        });
        mediaId = uploaded.id;
      }

      const payload: Record<string, unknown> = {
        mode: analysisMode,
        media_id: mediaId,
        camera_height_m: cameraHeightM,
        lane_ref_m: laneRefM,
      };
      if (previewDataUrl.startsWith('data:image/')) {
        payload.frame_base64 = previewDataUrl;
        payload.frame_mime_type = selectedFile?.type || 'image/jpeg';
      }

      const res = await apiFetch<{ survey: SurveyDetailBundle; analysis: { analysis_mode: string; defects: unknown[]; assets: unknown[] } }>(
        `/api/surveys/${activeSurvey.survey.id}/analyze`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );

      setActiveSurvey(res.survey);
      setSuccessMsg(
        `Analysis complete (${res.analysis.analysis_mode}): extracted ${res.analysis.defects.length} defect(s) and ${res.analysis.assets.length} asset(s). PCI recalculated to ${res.survey.survey.pci_score}/100.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Vision analysis failed.');
    } finally {
      setBusyMsg(null);
    }
  };

  const estLengthKm = haversineKmClient(startLat, startLng, endLat, endLng);
  const lastPoint = telemetry[telemetry.length - 1];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Survey Studio</h1>
          <p className="mt-1 text-sm text-slate-600">
            Capture live two-wheeler GPS + IMU telemetry (or desktop replay), queue offline with Dexie, and extract road defects &amp; roadside assets.
          </p>
        </div>
        {!user && (
          <button
            type="button"
            onClick={openLoginModal}
            className="rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
          >
            Sign In to Save Runs
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setStudioTab('live')}
            className={`rounded px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              studioTab === 'live' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Live Camera &amp; Beep
          </button>
          <button
            type="button"
            onClick={() => setStudioTab('corridor')}
            className={`rounded px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              studioTab === 'corridor' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Corridor Map &amp; Telemetry
          </button>
        </div>
        {activeSurvey && (
          <div className="text-xs font-mono tabular-nums text-slate-600">
            Active: <span className="font-semibold text-slate-900">{activeSurvey.survey.road_code}</span> · PCI {activeSurvey.survey.pci_score}/100
          </div>
        )}
      </div>

      {studioTab === 'live' ? (
        <LiveCameraScanner
          activeSurvey={activeSurvey}
          calibration={{ camera_height_m: cameraHeightM, lane_ref_m: laneRefM }}
          currentCoords={{
            lat: lastPoint?.lat ?? startLat,
            lng: lastPoint?.lng ?? startLng,
          }}
          onSurveyUpdated={(bundle) => setActiveSurvey(bundle)}
          onEnsureSurvey={async () => {
            if (activeSurvey) return activeSurvey;
            if (!user) {
              openLoginModal();
              return null;
            }
            const created = await apiFetch<SurveyDetailBundle>('/api/surveys', {
              method: 'POST',
              body: JSON.stringify({
                road_code: roadCode,
                road_name: roadName,
                block_name: blockName,
                from_label: fromLabel,
                to_label: toLabel,
                start_lat: startLat,
                start_lng: startLng,
                end_lat: endLat,
                end_lng: endLng,
                camera_height_m: cameraHeightM,
                lane_ref_m: laneRefM,
              }),
            });
            setActiveSurvey(created);
            return created;
          }}
        />
      ) : (
      /* Main 2-Column Studio Grid */
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Map + Telemetry Controls */}
        <div className="lg:col-span-7 space-y-5">
          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
              <div className="text-sm font-semibold text-slate-900">Corridor Alignment Picker</div>
              <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setPinMode('from')}
                  className={`rounded px-2.5 py-1 font-medium ${pinMode === 'from' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'}`}
                >
                  Click sets From
                </button>
                <button
                  type="button"
                  onClick={() => setPinMode('to')}
                  className={`rounded px-2.5 py-1 font-medium ${pinMode === 'to' ? 'bg-white text-red-700 shadow-xs' : 'text-slate-600'}`}
                >
                  Click sets To
                </button>
              </div>
            </div>
            <div ref={mapElRef} className="h-72 sm:h-80 w-full" />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-2.5 text-xs font-mono tabular-nums text-slate-600">
              <span>From: {startLat.toFixed(4)}, {startLng.toFixed(4)}</span>
              <span>To: {endLat.toFixed(4)}, {endLng.toFixed(4)}</span>
              <span className="font-semibold text-slate-900">Est. {estLengthKm.toFixed(2)} km</span>
            </div>
          </div>

          {/* Live Capture & Offline Queue Card */}
          <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Telemetry Capture &amp; Offline Sync</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Uses smartphone GPS + DeviceMotion accelerometer, or deterministic desktop replay
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={simulateOffline}
                  onChange={(e) => setSimulateOffline(e.target.checked)}
                  className="rounded border-slate-300 text-amber-600"
                />
                <WifiOff className="h-3.5 w-3.5 text-amber-600" />
                Queue Offline (Dexie)
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {capturing === 'idle' ? (
                <>
                  <button
                    type="button"
                    onClick={startReplay}
                    className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run Desktop Replay (12 pts)
                  </button>
                  <button
                    type="button"
                    onClick={startLiveGps}
                    className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Start Live GPS + IMU
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={stopCapture}
                  className="inline-flex items-center gap-2 rounded-md bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop Capture ({capturing})
                </button>
              )}

              {queuedCount > 0 && (
                <button
                  type="button"
                  onClick={handleFlushOffline}
                  className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100"
                >
                  Sync {queuedCount} Offline Chunk(s)
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 divide-x divide-slate-200 rounded-md border border-slate-200 bg-slate-50 text-center">
              <div className="py-2.5">
                <div className="text-[11px] text-slate-500">Captured Pts</div>
                <div className="text-lg font-bold font-mono tabular-nums text-slate-900">{telemetry.length}</div>
              </div>
              <div className="py-2.5">
                <div className="text-[11px] text-slate-500">Speed</div>
                <div className="text-lg font-bold font-mono tabular-nums text-slate-900">
                  {lastPoint ? `${lastPoint.speed_kmh} km/h` : '—'}
                </div>
              </div>
              <div className="py-2.5">
                <div className="text-[11px] text-slate-500">IMU Bump (z)</div>
                <div className={`text-lg font-bold font-mono tabular-nums ${lastPoint && lastPoint.accel_z > 3.5 ? 'text-red-600' : 'text-slate-900'}`}>
                  {lastPoint ? `${lastPoint.accel_z} m/s²` : '—'}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Corridor Form + Calibration + AI Vision Analysis */}
        <div className="lg:col-span-5 space-y-5">
          <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Corridor Metadata &amp; Calibration</h2>

            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-xs font-medium text-slate-600">Road Code</span>
                <input
                  type="text"
                  value={roadCode}
                  onChange={(e) => setRoadCode(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-mono text-slate-900"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-600">Block</span>
                <select
                  value={blockName}
                  onChange={(e) => setBlockName(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900"
                >
                  {KANNIYAKUMARI_BLOCKS.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block">
              <span className="text-xs font-medium text-slate-600">Road Name</span>
              <input
                type="text"
                value={roadName}
                onChange={(e) => setRoadName(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-xs font-medium text-slate-600">From Label</span>
                <input
                  type="text"
                  value={fromLabel}
                  onChange={(e) => setFromLabel(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-600">To Label</span>
                <input
                  type="text"
                  value={toLabel}
                  onChange={(e) => setToLabel(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900"
                />
              </label>
            </div>

            <div className="border-t border-slate-100 pt-3 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <Sliders className="h-3.5 w-3.5 text-teal-700" />
                Camera Pixel-to-cm Calibration
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs text-slate-600">Mount Height (m)</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.6"
                    max="2.5"
                    value={cameraHeightM}
                    onChange={(e) => setCameraHeightM(Number(e.target.value))}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-slate-600">Ref Lane Width (m)</span>
                  <input
                    type="number"
                    step="0.05"
                    min="2.0"
                    max="9.0"
                    value={laneRefM}
                    onChange={(e) => setLaneRefM(Number(e.target.value))}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums"
                  />
                </label>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCreateAndSync}
              disabled={Boolean(busyMsg)}
              className="w-full rounded-md bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60 transition-colors"
            >
              {busyMsg ? busyMsg : 'Save Survey & Sync Telemetry'}
            </button>
          </div>

          {/* Frame Upload & CV Analysis */}
          <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900">AI Vision Extraction</h2>
              <div className="flex gap-1 rounded-md bg-slate-100 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setAnalysisMode('gemini')}
                  className={`rounded px-2 py-1 font-medium ${analysisMode === 'gemini' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
                >
                  Gemini Live
                </button>
                <button
                  type="button"
                  onClick={() => setAnalysisMode('demo')}
                  className={`rounded px-2 py-1 font-medium ${analysisMode === 'demo' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
                >
                  Calibrated Demo
                </button>
              </div>
            </div>

            {!geminiConfigured && analysisMode === 'gemini' && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                Live Gemini Vision requires GEMINI_API_KEY in server secrets; you can also switch explicitly to Calibrated Demo Mode.
              </p>
            )}

            <div className="relative aspect-video w-full overflow-hidden rounded-md border border-slate-200 bg-slate-900">
              <img
                src={previewDataUrl}
                alt="Road survey frame preview"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
              {activeSurvey && activeSurvey.defects.length > 0 && (
                <svg
                  className="pointer-events-none absolute inset-0 h-full w-full"
                  viewBox="0 0 1000 562.5"
                  preserveAspectRatio="none"
                >
                  {activeSurvey.defects.map((d) =>
                    d.bbox_json ? (
                      <g key={d.id}>
                        <rect
                          x={d.bbox_json.x * 1000}
                          y={d.bbox_json.y * 562.5}
                          width={d.bbox_json.w * 1000}
                          height={d.bbox_json.h * 562.5}
                          fill="none"
                          stroke={severityColor(d.severity)}
                          strokeWidth="4"
                        />
                        <text
                          x={d.bbox_json.x * 1000 + 6}
                          y={Math.max(18, d.bbox_json.y * 562.5 - 6)}
                          fill="#FFFFFF"
                          fontSize="14"
                          fontWeight="600"
                          fontFamily="IBM Plex Mono, monospace"
                        >
                          {labelize(d.defect_type)}
                        </text>
                      </g>
                    ) : null
                  )}
                </svg>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <label className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                {selectedFile ? selectedFile.name.slice(0, 22) : 'Upload Frame'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>

              <button
                type="button"
                onClick={handleAnalyze}
                disabled={Boolean(busyMsg) || !activeSurvey}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Analyze Road Frame
              </button>
            </div>

            {activeSurvey && (
              <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-xs">
                <span className="font-mono tabular-nums text-slate-600">
                  PCI {activeSurvey.survey.pci_score}/100 · {activeSurvey.defects.length} defects · {activeSurvey.assets.length} assets
                </span>
                <button
                  type="button"
                  onClick={() => navigate(`/map?survey=${activeSurvey.survey.id}`)}
                  className="font-semibold text-teal-700 hover:text-teal-800"
                >
                  Open on Map →
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
