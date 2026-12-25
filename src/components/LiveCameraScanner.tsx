import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Upload,
  Square,
  Volume2,
  VolumeX,
  BellRing,
  Sparkles,
  Save,
  Play,
  Sliders,
  AlertTriangle,
  CheckCircle2,
  ArrowRight,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  LiveRoadDetector,
  roadTypeLabel,
  type LiveDetection,
  type RoadClassification,
  type RoadType,
} from '../lib/liveVision';
import { playDetectionBeep, resetBeepCooldowns, unlockAudio } from '../lib/audioAlert';
import { haversineKmClient, labelize, severityColor } from '../lib/format';
import { useAuth } from '../lib/auth';
import type { CalibrationConfig, SurveyDetailBundle } from '../shared/types';
import { LiveCaptureReport, type LiveSessionSummary } from './LiveCaptureReport';

function emptyRoadCounts(): Record<RoadType, number> {
  return {
    highway: 0,
    tar_road: 0,
    mud_road: 0,
    off_road: 0,
    not_road: 0,
  };
}

function formatLiveLength(meters: number): string {
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

const DEMO_FRAMES = [
  {
    url: '/src/assets/images/survey_pothole_road_1798187507084.jpg',
    label: 'Nagercoil Putheri — Pothole Segment',
  },
  {
    url: '/src/assets/images/survey_good_corridor_1798187508397.jpg',
    label: 'Boothapandi — Smooth Resurfaced Lane',
  },
  {
    url: '/src/assets/images/survey_alligator_crack_1798187508625.jpg',
    label: 'Thuckalay — Alligator Cracking & Edge Failure',
  },
  {
    url: '/src/assets/images/survey_waterlogging_drain_1798187508212.jpg',
    label: 'Kuzhithurai — Waterlogging & Open Drain',
  },
];

interface LiveCameraScannerProps {
  activeSurvey: SurveyDetailBundle | null;
  calibration: CalibrationConfig;
  currentCoords: { lat: number; lng: number };
  onSurveyUpdated: (bundle: SurveyDetailBundle) => void;
  onEnsureSurvey: () => Promise<SurveyDetailBundle | null>;
  initialMode?: 'camera' | 'video' | 'demo' | null;
  initialVideoFile?: File | null;
}

export function LiveCameraScanner({
  activeSurvey,
  calibration,
  currentCoords,
  onSurveyUpdated,
  onEnsureSurvey,
  initialMode = null,
  initialVideoFile = null,
}: LiveCameraScannerProps) {
  const { user, apiFetch, openLoginModal } = useAuth();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const demoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const detectorRef = useRef<LiveRoadDetector | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pendingVideoUrlRef = useRef<string | null>(null);
  const autoStartedRef = useRef<boolean>(false);
  const rafRef = useRef<number | null>(null);
  const lastAnalyzeTsRef = useRef<number>(0);
  const lastLogTsByTypeRef = useRef<Map<string, number>>(new Map());
  const demoImagesRef = useRef<HTMLImageElement[]>([]);
  const demoStartRef = useRef<number>(0);

  const [sourceMode, setSourceMode] = useState<'idle' | 'camera' | 'video' | 'demo'>('idle');
  const [videoFileUrl, setVideoFileUrl] = useState<string | null>(null);
  const [beepEnabled, setBeepEnabled] = useState(true);
  const [volume, setVolume] = useState(0.8);
  const [cooldownMs, setCooldownMs] = useState(1800);
  const [sensitivity, setSensitivity] = useState(0.68);
  const [surveySpeedKmh, setSurveySpeedKmh] = useState(25);
  const [showEdgeOverlay, setShowEdgeOverlay] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [liveFps, setLiveFps] = useState(0);
  const [edgeDensity, setEdgeDensity] = useState(0);
  const [roadInfo, setRoadInfo] = useState<RoadClassification | null>(null);
  const [distanceMeters, setDistanceMeters] = useState(0);
  const [distanceSource, setDistanceSource] = useState<'gps' | 'speed_estimate'>('speed_estimate');
  const [flashAlert, setFlashAlert] = useState<'none' | 'defect' | 'not_road'>('none');
  const [nonRoadWarning, setNonRoadWarning] = useState<string | null>(null);
  const [lastAlertText, setLastAlertText] = useState<string | null>(null);
  const [activeDetections, setActiveDetections] = useState<LiveDetection[]>([]);
  const [capturedLog, setCapturedLog] = useState<LiveDetection[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [aiState, setAiState] = useState<'verifying' | 'road' | 'not_road' | 'error'>('verifying');
  const [aiNotice, setAiNotice] = useState<string | null>(null);

  // Final report state shown when live scan ends
  const [finalReport, setFinalReport] = useState<LiveSessionSummary | null>(null);
  const [reportSaved, setReportSaved] = useState(false);

  // Session metric refs (so stop/onEnded always reads accurate latest values)
  const sessionStartRef = useRef<number>(0);
  const sessionSourceLabelRef = useRef<string>('Live Camera');
  const framesScannedRef = useRef<number>(0);
  const beepsFiredRef = useRef<number>(0);
  const fpsSamplesRef = useRef<number[]>([]);
  const capturedLogRef = useRef<LiveDetection[]>([]);
  const roadTypeCountsRef = useRef<Record<RoadType, number>>(emptyRoadCounts());
  const roadFramesRef = useRef<number>(0);
  const nonRoadFramesRef = useRef<number>(0);
  const widthSamplesRef = useRef<number[]>([]);
  const distanceMetersRef = useRef<number>(0);
  const distanceSourceRef = useRef<'gps' | 'speed_estimate'>('speed_estimate');
  const lastGpsRef = useRef<{ lat: number; lng: number } | null>(null);
  const gpsWatchIdRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number>(0);

  // AI screening gate refs (authoritative road vs non-road + defect verification)
  const aiInFlightRef = useRef<boolean>(false);
  const lastAiTsRef = useRef<number>(0);
  const aiRunTokenRef = useRef<number>(0);
  const aiVerdictRef = useRef<{
    status: 'verifying' | 'road' | 'not_road' | 'error';
    isRoad: boolean;
    roadType: RoadType;
    confidence: number;
    sceneDescription: string;
    estimatedWidthM: number;
    defects: LiveDetection[];
  }>({
    status: 'verifying',
    isRoad: false,
    roadType: 'not_road',
    confidence: 0,
    sceneDescription: 'Checking whether view shows an outdoor road...',
    estimatedWidthM: 0,
    defects: [],
  });

  // Refs for fresh settings inside rAF loop
  const optsRef = useRef({
    beepEnabled,
    volume,
    cooldownMs,
    sensitivity,
    surveySpeedKmh,
    showEdgeOverlay,
    currentCoords,
    calibration,
  });
  useEffect(() => {
    optsRef.current = {
      beepEnabled,
      volume,
      cooldownMs,
      sensitivity,
      surveySpeedKmh,
      showEdgeOverlay,
      currentCoords,
      calibration,
    };
  }, [beepEnabled, volume, cooldownMs, sensitivity, surveySpeedKmh, showEdgeOverlay, currentCoords, calibration]);

  // Preload demo images once
  useEffect(() => {
    demoImagesRef.current = DEMO_FRAMES.map((item) => {
      const img = new Image();
      img.src = item.url;
      return img;
    });
    return () => {
      stopScanner();
      if (videoFileUrl) URL.revokeObjectURL(videoFileUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopScanner = (showReport = false) => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (gpsWatchIdRef.current != null && navigator.geolocation) {
      navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      gpsWatchIdRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      if (videoRef.current.srcObject) {
        videoRef.current.srcObject = null;
      }
    }

    if (showReport && sessionStartRef.current > 0) {
      const endedAt = Date.now();
      const durationSec = Math.max(0.5, (endedAt - sessionStartRef.current) / 1000);
      const samples = fpsSamplesRef.current;
      const avgFps =
        samples.length > 0
          ? Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(1))
          : Number((framesScannedRef.current / durationSec).toFixed(1));

      const counts = { ...roadTypeCountsRef.current };
      const roadCandidates: RoadType[] = ['highway', 'tar_road', 'mud_road', 'off_road'];
      let primaryRoadType: RoadType = 'not_road';
      let bestCount = 0;
      for (const rt of roadCandidates) {
        if (counts[rt] > bestCount) {
          bestCount = counts[rt];
          primaryRoadType = rt;
        }
      }

      const widths = widthSamplesRef.current;
      const avgWidthM =
        widths.length > 0
          ? Number((widths.reduce((a, b) => a + b, 0) / widths.length).toFixed(2))
          : 0;
      const minWidthM = widths.length > 0 ? Number(Math.min(...widths).toFixed(2)) : 0;
      const maxWidthM = widths.length > 0 ? Number(Math.max(...widths).toFixed(2)) : 0;

      setFinalReport({
        sourceLabel: sessionSourceLabelRef.current,
        startedAt: sessionStartRef.current,
        endedAt,
        durationSec,
        framesScanned: framesScannedRef.current,
        avgFps,
        beepsFired: beepsFiredRef.current,
        detections: [...capturedLogRef.current],
        primaryRoadType,
        roadTypeCounts: counts,
        roadFrames: roadFramesRef.current,
        nonRoadFrames: nonRoadFramesRef.current,
        avgWidthM,
        minWidthM,
        maxWidthM,
        distanceMeters: Number(distanceMetersRef.current.toFixed(1)),
        distanceSource: distanceSourceRef.current,
      });
      setReportSaved(false);
    }

    // Invalidate any in-flight AI screening request from this session
    aiRunTokenRef.current += 1;
    aiInFlightRef.current = false;

    setSourceMode('idle');
    setActiveDetections([]);
    setNonRoadWarning(null);
    setFlashAlert('none');
    setAiState('verifying');
    setAiNotice(null);
    const overlay = overlayRef.current;
    if (overlay) {
      const ctx = overlay.getContext('2d');
      ctx?.clearRect(0, 0, overlay.width, overlay.height);
    }
  };

  const captureSnapshotFrom = (src: HTMLVideoElement | HTMLCanvasElement): string => {
    const snap = document.createElement('canvas');
    snap.width = 480;
    snap.height = 270;
    const sctx = snap.getContext('2d');
    if (sctx) {
      sctx.drawImage(src, 0, 0, snap.width, snap.height);
      return snap.toDataURL('image/jpeg', 0.72);
    }
    return '';
  };

  const runAiRoadScreen = async (src: HTMLVideoElement | HTMLCanvasElement, token: number) => {
    if (aiInFlightRef.current) return;
    const snapDataUrl = captureSnapshotFrom(src);
    if (!snapDataUrl) return;

    aiInFlightRef.current = true;
    lastAiTsRef.current = performance.now();
    const {
      beepEnabled: beepOn,
      volume: vol,
      cooldownMs: cd,
      calibration: cal,
      currentCoords: coords,
    } = optsRef.current;

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 20_000);

    try {
      const res = await fetch('/api/vision/screen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          frame_base64: snapDataUrl,
          mime_type: 'image/jpeg',
          camera_height_m: cal.camera_height_m,
          lane_ref_m: cal.lane_ref_m,
        }),
      });

      if (token !== aiRunTokenRef.current) return;

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const msg =
          typeof errBody?.error === 'string'
            ? errBody.error
            : 'AI road verification temporarily unavailable. Defect counting is paused.';
        aiVerdictRef.current = {
          ...aiVerdictRef.current,
          status: 'error',
          isRoad: false,
          defects: [],
        };
        setAiState('error');
        setAiNotice(msg);
        setActiveDetections([]);
        return;
      }

      const data = (await res.json()) as {
        is_road: boolean;
        road_type: RoadType;
        confidence: number;
        scene_description: string;
        estimated_width_m: number;
        defects: Array<{
          defect_type: LiveDetection['defect_type'];
          subtype: string;
          severity: LiveDetection['severity'];
          confidence: number;
          bbox: LiveDetection['bbox'];
          notes: string;
        }>;
      };

      if (token !== aiRunTokenRef.current) return;
      setAiNotice(null);

      if (!data.is_road || data.road_type === 'not_road') {
        nonRoadFramesRef.current += 1;
        roadTypeCountsRef.current.not_road += 1;
        aiVerdictRef.current = {
          status: 'not_road',
          isRoad: false,
          roadType: 'not_road',
          confidence: data.confidence,
          sceneDescription: data.scene_description || 'No outdoor road detected in view.',
          estimatedWidthM: 0,
          defects: [],
        };
        setAiState('not_road');
        setActiveDetections([]);
        setNonRoadWarning(data.scene_description || 'No outdoor road detected in view.');
        setRoadInfo({
          isRoad: false,
          roadType: 'not_road',
          confidence: data.confidence,
          nonRoadReason: data.scene_description || 'No outdoor road detected in view.',
          estimatedWidthM: 0,
          leftEdgeX: 0.2,
          rightEdgeX: 0.8,
          meanSaturation: 0,
          meanLuma: 120,
        });

        const didBeep = playDetectionBeep('not_road', {
          enabled: beepOn,
          volume: vol,
          cooldownMs: Math.max(3200, cd),
        });
        if (didBeep) {
          beepsFiredRef.current += 1;
          setFlashAlert('not_road');
          setLastAlertText('Road not detected — point camera at an outdoor road');
          window.setTimeout(() => setFlashAlert('none'), 550);
        }
        return;
      }

      // Verified outdoor road!
      roadFramesRef.current += 1;
      roadTypeCountsRef.current[data.road_type] =
        (roadTypeCountsRef.current[data.road_type] ?? 0) + 1;

      const prevW = aiVerdictRef.current.estimatedWidthM;
      const smoothWidth =
        prevW > 0
          ? Number((prevW * 0.6 + data.estimated_width_m * 0.4).toFixed(2))
          : Number(data.estimated_width_m.toFixed(2));
      if (smoothWidth > 0) {
        widthSamplesRef.current.push(smoothWidth);
      }

      const nowMs = Date.now();
      const verifiedDefs: LiveDetection[] = (data.defects ?? []).map((d, idx) => ({
        id: `ai_${nowMs}_${idx}`,
        defect_type: d.defect_type,
        subtype: d.subtype,
        severity: d.severity,
        confidence: d.confidence,
        bbox: d.bbox,
        label: d.defect_type.replace(/_/g, ' '),
        timestamp: nowMs,
        road_type: data.road_type,
        estimated_width_m: smoothWidth,
        snapshot_data_url: snapDataUrl,
        lat: lastGpsRef.current?.lat ?? coords.lat,
        lng: lastGpsRef.current?.lng ?? coords.lng,
        source: 'gemini_vision',
      }));

      aiVerdictRef.current = {
        status: 'road',
        isRoad: true,
        roadType: data.road_type,
        confidence: data.confidence,
        sceneDescription: data.scene_description,
        estimatedWidthM: smoothWidth,
        defects: verifiedDefs,
      };
      setAiState('road');
      setNonRoadWarning(null);
      setActiveDetections(verifiedDefs);
      setRoadInfo({
        isRoad: true,
        roadType: data.road_type,
        confidence: data.confidence,
        nonRoadReason: null,
        estimatedWidthM: smoothWidth,
        leftEdgeX: 0.16,
        rightEdgeX: 0.84,
        meanSaturation: 0.1,
        meanLuma: 110,
      });

      // Beep & log ONLY newly confirmed AI defects with strict per-type deduplication
      if (verifiedDefs.length > 0) {
        const primary = verifiedDefs[0];
        const didBeep = playDetectionBeep(primary.defect_type, {
          enabled: beepOn,
          volume: vol,
          cooldownMs: cd,
        });
        if (didBeep) {
          beepsFiredRef.current += 1;
          setFlashAlert('defect');
          setLastAlertText(
            `${labelize(primary.defect_type)} detected (${Math.round(primary.confidence * 100)}%)`
          );
          window.setTimeout(() => setFlashAlert('none'), 420);
        }

        const logCooldown = Math.max(3500, cd);
        const newEntries: LiveDetection[] = [];
        for (const det of verifiedDefs) {
          const lastLogged = lastLogTsByTypeRef.current.get(det.defect_type) ?? 0;
          if (nowMs - lastLogged > logCooldown) {
            lastLogTsByTypeRef.current.set(det.defect_type, nowMs);
            newEntries.push(det);
          }
        }
        if (newEntries.length > 0) {
          const next = [...newEntries, ...capturedLogRef.current].slice(0, 40);
          capturedLogRef.current = next;
          setCapturedLog(next);
        }
      }
    } catch {
      if (token !== aiRunTokenRef.current) return;
      aiVerdictRef.current = {
        ...aiVerdictRef.current,
        status: 'error',
        isRoad: false,
        defects: [],
      };
      setAiState('error');
      setAiNotice('Unable to reach AI road verification service. Defect counting is paused.');
      setActiveDetections([]);
    } finally {
      window.clearTimeout(timeoutId);
      aiInFlightRef.current = false;
    }
  };

  const startLoop = (mode: 'camera' | 'video' | 'demo') => {
    if (!detectorRef.current) {
      detectorRef.current = new LiveRoadDetector();
    }
    resetBeepCooldowns();
    lastLogTsByTypeRef.current.clear();
    demoStartRef.current = performance.now();
    lastAiTsRef.current = 0;
    const runToken = ++aiRunTokenRef.current;

    let frames = 0;
    let fpsTimer = performance.now();

    const tick = (now: number) => {
      const overlay = overlayRef.current;
      const detector = detectorRef.current;
      if (!overlay || !detector) return;
      const ctx = overlay.getContext('2d');
      if (!ctx) return;

      let sourceEl: HTMLVideoElement | HTMLCanvasElement | null = null;

      if (mode === 'demo') {
        const dCanvas = demoCanvasRef.current;
        if (dCanvas) {
          const dCtx = dCanvas.getContext('2d');
          const imgs = demoImagesRef.current;
          if (dCtx && imgs.length > 0) {
            const elapsedSec = (now - demoStartRef.current) / 1000;
            const slideIdx = Math.floor(elapsedSec / 3.8) % imgs.length;
            const slideProgress = (elapsedSec % 3.8) / 3.8;
            const img = imgs[slideIdx];
            if (img && img.complete && img.naturalWidth > 0) {
              const zoom = 1.0 + slideProgress * 0.08;
              const sw = img.naturalWidth / zoom;
              const sh = img.naturalHeight / zoom;
              const sx = (img.naturalWidth - sw) / 2;
              const sy = (img.naturalHeight - sh) * (0.45 + slideProgress * 0.1);
              dCtx.drawImage(img, sx, sy, sw, sh, 0, 0, dCanvas.width, dCanvas.height);

              dCtx.fillStyle = 'rgba(15, 23, 42, 0.72)';
              dCtx.fillRect(10, 10, 320, 26);
              dCtx.fillStyle = '#E2E8F0';
              dCtx.font = '600 12px IBM Plex Mono, monospace';
              dCtx.fillText(DEMO_FRAMES[slideIdx].label, 18, 27);
              sourceEl = dCanvas;
            }
          }
        }
      } else {
        const vid = videoRef.current;
        if (vid && vid.readyState >= 2 && vid.videoWidth > 0) {
          sourceEl = vid;
        }
      }

      if (sourceEl && now - lastAnalyzeTsRef.current >= 100) {
        const dtSec =
          lastFrameTsRef.current > 0
            ? Math.min(1.5, Math.max(0, (now - lastFrameTsRef.current) / 1000))
            : 0;
        lastFrameTsRef.current = now;
        lastAnalyzeTsRef.current = now;

        // Trigger serialized Gemini Vision verification immediately on boot, then every 1.8s
        if (!aiInFlightRef.current && (lastAiTsRef.current === 0 || now - lastAiTsRef.current >= 1800)) {
          void runAiRoadScreen(sourceEl, runToken);
        }

        const {
          sensitivity: sens,
          surveySpeedKmh: speedKmh,
          showEdgeOverlay: edges,
          calibration: cal,
        } = optsRef.current;

        const verdict = aiVerdictRef.current;
        ctx.clearRect(0, 0, overlay.width, overlay.height);

        // Compute fast local OpenCV edge density & geometry ONLY (never used to hallucinate defects)
        const out = detector.analyzeSource(sourceEl, {
          sensitivity: sens,
          showEdgeOverlay: edges,
          laneRefM: cal.lane_ref_m,
          cameraHeightM: cal.camera_height_m,
        });
        setEdgeDensity(out.edgeDensity);

        if (verdict.status === 'not_road') {
          // Bold amber dashed warning border when NOT a road
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.95)';
          ctx.lineWidth = 5;
          ctx.setLineDash([14, 8]);
          ctx.strokeRect(12, 12, overlay.width - 24, overlay.height - 24);
          ctx.setLineDash([]);
        } else if (verdict.status === 'road' && verdict.isRoad) {
          // Advance speed-estimated road length ONLY while AI verifies an outdoor road
          if (distanceSourceRef.current !== 'gps' && dtSec > 0) {
            distanceMetersRef.current += dtSec * (speedKmh / 3.6);
            setDistanceMeters(distanceMetersRef.current);
          }

          if (edges) {
            detector.drawEdgeMap(ctx, overlay.width, overlay.height, Math.round(58 - sens * 24));
          }

          // Subtle carriageway edge guide lines from local scanline tracker
          const lx = Math.min(0.4, Math.max(0.06, out.road.leftEdgeX)) * overlay.width;
          const rx = Math.max(0.6, Math.min(0.94, out.road.rightEdgeX)) * overlay.width;
          const topY = overlay.height * 0.62;
          const botY = overlay.height * 0.88;
          const midY = overlay.height * 0.82;

          ctx.strokeStyle = 'rgba(20, 184, 166, 0.75)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(lx, topY);
          ctx.lineTo(lx, botY);
          ctx.moveTo(rx, topY);
          ctx.lineTo(rx, botY);
          ctx.stroke();

          ctx.strokeStyle = 'rgba(20, 184, 166, 0.5)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(lx, midY);
          ctx.lineTo(rx, midY);
          ctx.stroke();

          if (verdict.estimatedWidthM > 0) {
            const wLabel = `W ~${verdict.estimatedWidthM.toFixed(2)} m`;
            ctx.font = '600 12px IBM Plex Mono, monospace';
            const tw = ctx.measureText(wLabel).width + 14;
            const cx = (lx + rx) / 2;
            ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
            ctx.fillRect(cx - tw / 2, midY - 22, tw, 20);
            ctx.fillStyle = '#5EEAD4';
            ctx.fillText(wLabel, cx - tw / 2 + 7, midY - 8);
          }

          // Render ONLY AI-verified defect bounding boxes
          for (const d of verdict.defects) {
            const x = d.bbox.x * overlay.width;
            const y = d.bbox.y * overlay.height;
            const w = d.bbox.w * overlay.width;
            const h = d.bbox.h * overlay.height;
            const color = severityColor(d.severity);

            ctx.strokeStyle = color;
            ctx.lineWidth = 3;
            ctx.strokeRect(x, y, w, h);

            const text = `${labelize(d.defect_type)} ${Math.round(d.confidence * 100)}%`;
            ctx.font = '600 13px IBM Plex Mono, monospace';
            const tw = ctx.measureText(text).width + 14;
            const ty = Math.max(24, y);
            ctx.fillStyle = color;
            ctx.fillRect(x, ty - 22, tw, 22);
            ctx.fillStyle = '#FFFFFF';
            ctx.fillText(text, x + 7, ty - 7);
          }
        }

        frames += 1;
        framesScannedRef.current += 1;
        if (now - fpsTimer >= 1000) {
          setLiveFps(frames);
          fpsSamplesRef.current.push(frames);
          frames = 0;
          fpsTimer = now;
        }
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  };

  const resetSessionMetrics = (label: string) => {
    detectorRef.current?.resetTemporalState();
    aiRunTokenRef.current += 1;
    aiInFlightRef.current = false;
    lastAiTsRef.current = 0;
    aiVerdictRef.current = {
      status: 'verifying',
      isRoad: false,
      roadType: 'not_road',
      confidence: 0,
      sceneDescription: 'Checking whether view shows an outdoor road...',
      estimatedWidthM: 0,
      defects: [],
    };
    sessionStartRef.current = Date.now();
    sessionSourceLabelRef.current = label;
    framesScannedRef.current = 0;
    beepsFiredRef.current = 0;
    fpsSamplesRef.current = [];
    capturedLogRef.current = [];
    roadTypeCountsRef.current = emptyRoadCounts();
    roadFramesRef.current = 0;
    nonRoadFramesRef.current = 0;
    widthSamplesRef.current = [];
    distanceMetersRef.current = 0;
    distanceSourceRef.current = 'speed_estimate';
    lastGpsRef.current = null;
    lastFrameTsRef.current = 0;
    setDistanceMeters(0);
    setDistanceSource('speed_estimate');
    setRoadInfo(null);
    setNonRoadWarning(null);
    setFlashAlert('none');
    setAiState('verifying');
    setAiNotice(null);
    setActiveDetections([]);
    setCapturedLog([]);
    setFinalReport(null);
    setReportSaved(false);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleStartCamera = async () => {
    unlockAudio();
    stopScanner(false);
    resetSessionMetrics('Live Smartphone Camera');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setErrorMsg('Live camera access is unavailable in this browser. Try uploading a road video or running the sample feed.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (navigator.geolocation) {
        gpsWatchIdRef.current = navigator.geolocation.watchPosition(
          (pos) => {
            const nextPt = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            if (lastGpsRef.current) {
              const stepM =
                haversineKmClient(
                  lastGpsRef.current.lat,
                  lastGpsRef.current.lng,
                  nextPt.lat,
                  nextPt.lng
                ) * 1000;
              if (stepM >= 2 && stepM <= 120) {
                distanceMetersRef.current += stepM;
                distanceSourceRef.current = 'gps';
                setDistanceSource('gps');
                setDistanceMeters(distanceMetersRef.current);
              }
            }
            lastGpsRef.current = nextPt;
          },
          () => {
            // Keep speed-based fallback silently when GPS permission denied or indoors
          },
          { enableHighAccuracy: true, maximumAge: 2000, timeout: 8000 }
        );
      }
      setSourceMode('camera');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Camera permission denied or unavailable (${err.message}). Upload a road video or try the sample feed.`
          : 'Unable to access camera.'
      );
    }
  };

  const handleStartDemo = () => {
    unlockAudio();
    stopScanner(false);
    resetSessionMetrics('Kanniyakumari Road Feed Replay');
    setSourceMode('demo');
  };

  const startVideoFile = (file: File) => {
    unlockAudio();
    stopScanner(false);
    resetSessionMetrics(`Video: ${file.name}`);
    if (videoFileUrl) URL.revokeObjectURL(videoFileUrl);
    const url = URL.createObjectURL(file);
    pendingVideoUrlRef.current = url;
    setVideoFileUrl(url);
    setSourceMode('video');
  };

  const handleVideoFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    startVideoFile(file);
    e.target.value = '';
  };

  // Attach media streams/video element reliably once active scanner DOM is mounted
  useEffect(() => {
    if (sourceMode === 'idle') return;
    let cancelled = false;

    const boot = async () => {
      if (sourceMode === 'camera' && streamRef.current && videoRef.current) {
        videoRef.current.srcObject = streamRef.current;
        await videoRef.current.play().catch(() => {});
        if (!cancelled) startLoop('camera');
      } else if (sourceMode === 'video' && pendingVideoUrlRef.current && videoRef.current) {
        videoRef.current.src = pendingVideoUrlRef.current;
        await videoRef.current.play().catch(() => {});
        if (!cancelled) startLoop('video');
      } else if (sourceMode === 'demo') {
        if (!cancelled) startLoop('demo');
      }
    };

    void boot();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceMode, videoFileUrl]);

  // Auto-start when launched directly from HomePage action cards
  useEffect(() => {
    if (autoStartedRef.current) return;
    if (initialVideoFile) {
      autoStartedRef.current = true;
      startVideoFile(initialVideoFile);
    } else if (initialMode === 'camera') {
      autoStartedRef.current = true;
      void handleStartCamera();
    } else if (initialMode === 'demo') {
      autoStartedRef.current = true;
      handleStartDemo();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMode, initialVideoFile]);

  const handleTestBeep = () => {
    unlockAudio();
    playDetectionBeep('test', { enabled: true, volume, cooldownMs: 0, force: true });
    setFlashAlert('defect');
    setLastAlertText('Beep test OK — ready for two-wheeler ride.');
    window.setTimeout(() => setFlashAlert('none'), 380);
  };

  const handleTestNonRoadAlert = () => {
    unlockAudio();
    playDetectionBeep('not_road', { enabled: true, volume, cooldownMs: 0, force: true });
    setFlashAlert('not_road');
    setLastAlertText('Non-road alert test — low warning tone armed.');
    window.setTimeout(() => setFlashAlert('none'), 520);
  };

  const handleSaveLiveLog = async () => {
    if (capturedLog.length === 0) {
      setErrorMsg('No live detections logged yet. Run the scanner first.');
      return;
    }
    if (!user) {
      openLoginModal();
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      let target = activeSurvey;
      if (!target) {
        target = await onEnsureSurvey();
      }
      if (!target) {
        setBusy(false);
        return;
      }
      const res = await apiFetch<{ saved_count: number; survey: SurveyDetailBundle }>(
        `/api/surveys/${target.survey.id}/live-detections`,
        {
          method: 'POST',
          body: JSON.stringify({
            camera_height_m: calibration.camera_height_m,
            lane_ref_m: calibration.lane_ref_m,
            detections: capturedLog.slice(0, 12).map((d) => ({
              defect_type: d.defect_type,
              subtype: d.subtype,
              severity: d.severity,
              confidence: d.confidence,
              bbox: d.bbox,
              lat: d.lat ?? currentCoords.lat,
              lng: d.lng ?? currentCoords.lng,
              snapshot_data_url: d.snapshot_data_url,
            })),
          }),
        }
      );
      onSurveyUpdated(res.survey);
      setStatusMsg(
        `Saved ${res.saved_count} live detection(s) to ${res.survey.survey.road_code}. PCI updated to ${res.survey.survey.pci_score}/100.`
      );
      setCapturedLog([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save live detections.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyWithGemini = async () => {
    if (!user) {
      openLoginModal();
      return;
    }
    const src = sourceMode === 'demo' ? demoCanvasRef.current : videoRef.current;
    if (!src || sourceMode === 'idle') {
      setErrorMsg('Start the live camera, video, or demo feed before verifying a frame.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg('Sending current live frame to Gemini Vision for high-accuracy verification...');
    try {
      let target = activeSurvey;
      if (!target) {
        target = await onEnsureSurvey();
      }
      if (!target) {
        setBusy(false);
        return;
      }
      const snapDataUrl = captureSnapshotFrom(src);
      const res = await apiFetch<{
        survey: SurveyDetailBundle;
        analysis: { defects: unknown[]; assets: unknown[]; surface_summary: string };
      }>(`/api/surveys/${target.survey.id}/analyze`, {
        method: 'POST',
        body: JSON.stringify({
          mode: 'gemini',
          frame_base64: snapDataUrl,
          frame_mime_type: 'image/jpeg',
          camera_height_m: calibration.camera_height_m,
          lane_ref_m: calibration.lane_ref_m,
        }),
      });
      onSurveyUpdated(res.survey);
      setStatusMsg(
        `Gemini Vision verified frame: ${res.analysis.defects.length} defect(s), ${res.analysis.assets.length} asset(s). ${res.analysis.surface_summary}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gemini Vision verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDetectionsList = async (items: LiveDetection[]) => {
    if (items.length === 0) {
      setErrorMsg('No live detections logged yet.');
      return;
    }
    if (!user) {
      openLoginModal();
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      let target = activeSurvey;
      if (!target) {
        target = await onEnsureSurvey();
      }
      if (!target) {
        setBusy(false);
        return;
      }
      const res = await apiFetch<{ saved_count: number; survey: SurveyDetailBundle }>(
        `/api/surveys/${target.survey.id}/live-detections`,
        {
          method: 'POST',
          body: JSON.stringify({
            camera_height_m: calibration.camera_height_m,
            lane_ref_m: calibration.lane_ref_m,
            detections: items.slice(0, 20).map((d) => ({
              defect_type: d.defect_type,
              subtype: d.subtype,
              severity: d.severity,
              confidence: d.confidence,
              bbox: d.bbox,
              lat: d.lat ?? currentCoords.lat,
              lng: d.lng ?? currentCoords.lng,
              snapshot_data_url: d.snapshot_data_url,
            })),
          }),
        }
      );
      onSurveyUpdated(res.survey);
      setReportSaved(true);
      setStatusMsg(
        `Saved ${res.saved_count} live detection(s) to ${res.survey.survey.road_code}. PCI updated to ${res.survey.survey.pci_score}/100.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save live detections.');
    } finally {
      setBusy(false);
    }
  };

  if (finalReport && sourceMode === 'idle') {
    return (
      <LiveCaptureReport
        summary={finalReport}
        saved={reportSaved}
        saving={busy}
        saveMessage={statusMsg}
        saveError={errorMsg}
        onSaveToSurvey={() => handleSaveDetectionsList(finalReport.detections)}
        onStartNewScan={() => {
          setFinalReport(null);
          setStatusMsg(null);
          setErrorMsg(null);
          setReportSaved(false);
        }}
      />
    );
  }

  // Clean, simple 2-option idle state (no clutter before scanning starts)
  if (sourceMode === 'idle') {
    return (
      <div className="mx-auto max-w-4xl space-y-6 py-4 sm:py-8">
        <div className="text-center max-w-lg mx-auto">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-950">
            Choose how to scan the road
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Start your live camera while riding or upload a recorded road video.
          </p>
        </div>

        {errorMsg && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <button
            type="button"
            onClick={handleStartCamera}
            className="group flex min-h-[220px] flex-col justify-between rounded-2xl bg-slate-950 p-7 text-left text-white transition-all hover:-translate-y-0.5 hover:shadow-lg"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-600 text-white">
              <Camera className="h-5 w-5" />
            </div>
            <div className="mt-8">
              <h2 className="text-xl font-bold tracking-tight">Use Live Camera</h2>
              <p className="mt-1.5 text-sm text-slate-300">
                Real-time pothole, crack, road-type, and width detection with beep alerts.
              </p>
              <span className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-teal-400 group-hover:text-teal-300">
                Start Camera
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </span>
            </div>
          </button>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const file = e.dataTransfer.files?.[0];
              if (file && file.type.startsWith('video/')) {
                startVideoFile(file);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            role="button"
            tabIndex={0}
            className={`group flex min-h-[220px] cursor-pointer flex-col justify-between rounded-2xl border p-7 text-left transition-all hover:-translate-y-0.5 hover:shadow-lg ${
              dragActive
                ? 'border-teal-600 bg-teal-50/70'
                : 'border-slate-200 bg-white hover:border-slate-300'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/webm,video/quicktime"
              onChange={handleVideoFile}
              className="sr-only"
            />
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-900 group-hover:bg-slate-900 group-hover:text-white transition-colors">
              <Upload className="h-5 w-5" />
            </div>
            <div className="mt-8">
              <h2 className="text-xl font-bold tracking-tight text-slate-950">Upload Road Video</h2>
              <p className="mt-1.5 text-sm text-slate-600">
                {dragActive
                  ? 'Drop video file to begin scanning.'
                  : 'Select or drop an MP4, WebM, or MOV video to inspect every frame.'}
              </p>
              <span className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-slate-900">
                Choose Video
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </span>
            </div>
          </div>
        </div>

        <div className="text-center">
          <button
            type="button"
            onClick={handleStartDemo}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 hover:text-teal-800"
          >
            <Play className="h-3.5 w-3.5" />
            Try sample road video instead
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Compact Active Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3">
        <button
          type="button"
          onClick={() => stopScanner(true)}
          className="inline-flex items-center gap-2 rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 transition-colors whitespace-nowrap"
        >
          <Square className="h-3.5 w-3.5" />
          End &amp; View Report
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              unlockAudio();
              setBeepEnabled((v) => !v);
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              beepEnabled
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : 'border-slate-300 bg-white text-slate-600'
            }`}
          >
            {beepEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {beepEnabled ? 'Beep On' : 'Muted'}
          </button>

          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Sliders className="h-3.5 w-3.5" />
            Settings
            {showSettings ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Collapsible Advanced Settings */}
      {showSettings && (
        <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <label className="space-y-1">
              <div className="flex justify-between text-slate-600">
                <span className="font-medium">Sensitivity</span>
                <span className="font-mono tabular-nums">{Math.round(sensitivity * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.25"
                max="0.95"
                step="0.05"
                value={sensitivity}
                onChange={(e) => setSensitivity(Number(e.target.value))}
                className="w-full accent-teal-700"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between text-slate-600">
                <span className="font-medium">Beep Volume</span>
                <span className="font-mono tabular-nums">{Math.round(volume * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.1"
                max="1"
                step="0.05"
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                className="w-full accent-teal-700"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between text-slate-600">
                <span className="font-medium">Alert Cooldown</span>
                <span className="font-mono tabular-nums">{(cooldownMs / 1000).toFixed(1)}s</span>
              </div>
              <input
                type="range"
                min="800"
                max="4000"
                step="200"
                value={cooldownMs}
                onChange={(e) => setCooldownMs(Number(e.target.value))}
                className="w-full accent-teal-700"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between text-slate-600">
                <span className="font-medium">Speed (Est.)</span>
                <span className="font-mono tabular-nums">{surveySpeedKmh} km/h</span>
              </div>
              <input
                type="range"
                min="10"
                max="60"
                step="5"
                value={surveySpeedKmh}
                onChange={(e) => setSurveySpeedKmh(Number(e.target.value))}
                className="w-full accent-teal-700"
              />
            </label>

            <div className="flex flex-col justify-between gap-1.5">
              <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showEdgeOverlay}
                  onChange={(e) => setShowEdgeOverlay(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                Edge Overlay
              </label>
              <div className="font-mono tabular-nums text-[11px] text-slate-500">
                {liveFps} fps · Edge {Math.round(edgeDensity * 100)}%
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={handleTestBeep}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <BellRing className="h-3.5 w-3.5" />
              Test Beep
            </button>
            <button
              type="button"
              onClick={handleTestNonRoadAlert}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 whitespace-nowrap"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Test Non-Road Alert
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}
      {statusMsg && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{statusMsg}</span>
        </div>
      )}

      {aiNotice && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <span>{aiNotice}</span>
        </div>
      )}

      {/* Main Scanner Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8">
          <div
            className={`relative aspect-video w-full overflow-hidden rounded-xl bg-slate-950 transition-all duration-150 ${
              flashAlert === 'defect'
                ? 'ring-4 ring-red-500 border border-red-500'
                : flashAlert === 'not_road' || aiState === 'not_road'
                ? 'ring-4 ring-amber-500 border border-amber-500'
                : 'border border-slate-200'
            }`}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              onEnded={() => stopScanner(true)}
              className={`h-full w-full object-cover ${sourceMode === 'camera' || sourceMode === 'video' ? 'block' : 'hidden'}`}
            />
            <canvas
              ref={demoCanvasRef}
              width={960}
              height={540}
              className={`h-full w-full object-cover ${sourceMode === 'demo' ? 'block' : 'hidden'}`}
            />
            <canvas
              ref={overlayRef}
              width={960}
              height={540}
              className="pointer-events-none absolute inset-0 h-full w-full"
            />

            {/* Top HUD Strip: Verifying / Road Not Detected / Verified Road Metrics */}
            <div
              className={`pointer-events-none absolute top-3 right-3 max-w-[92%] rounded px-3 py-1.5 text-[11px] font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5 ${
                aiState === 'road' && roadInfo?.isRoad
                  ? 'bg-slate-950/85 text-slate-100 border border-slate-700/80'
                  : aiState === 'not_road'
                  ? 'bg-amber-600/95 text-white border border-amber-200'
                  : 'bg-slate-900/85 text-slate-200 border border-slate-700/80'
              }`}
            >
              {aiState === 'verifying' && <span>Verifying road surface...</span>}
              {aiState === 'error' && <span>AI check paused</span>}
              {aiState === 'not_road' && (
                <>
                  <span className="font-semibold">Road Not Detected</span>
                  {roadInfo?.confidence ? (
                    <>
                      <span className="opacity-70">·</span>
                      <span>{Math.round(roadInfo.confidence * 100)}%</span>
                    </>
                  ) : null}
                </>
              )}
              {aiState === 'road' && roadInfo && (
                <>
                  <span className="font-semibold">{roadTypeLabel(roadInfo.roadType)}</span>
                  <span className="opacity-70">·</span>
                  <span>{Math.round(roadInfo.confidence * 100)}%</span>
                  {roadInfo.estimatedWidthM > 0 && (
                    <>
                      <span className="opacity-70">·</span>
                      <span>W {roadInfo.estimatedWidthM.toFixed(2)} m</span>
                    </>
                  )}
                  <span className="opacity-70">·</span>
                  <span>
                    L {formatLiveLength(distanceMeters)} ({distanceSource === 'gps' ? 'GPS' : 'Est.'})
                  </span>
                </>
              )}
            </div>

            {aiState === 'not_road' && nonRoadWarning && (
              <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 max-w-[90%] rounded-lg bg-amber-600/95 border border-amber-200 px-5 py-3 text-center text-white shadow-xl">
                <div className="flex items-center justify-center gap-2 text-sm font-bold">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  Road Not Detected
                </div>
                <p className="mt-1 text-xs text-amber-50">{nonRoadWarning}</p>
                <p className="mt-1 text-[11px] text-amber-100/90">
                  Defect counting is paused. Point the camera at an outdoor road.
                </p>
              </div>
            )}

            {flashAlert !== 'none' && lastAlertText && aiState !== 'not_road' && (
              <div
                className={`absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md px-4 py-1.5 text-xs font-semibold text-white shadow-lg flex items-center gap-2 whitespace-nowrap ${
                  flashAlert === 'not_road' ? 'bg-amber-600/95' : 'bg-red-600/95'
                }`}
              >
                <BellRing className="h-3.5 w-3.5" />
                {lastAlertText}
              </div>
            )}
          </div>
        </div>

        {/* Right: Compact Live Detection Log */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col max-h-[520px]">
          <div className="border-b border-slate-200 px-4 py-3 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Detections ({capturedLog.length})
              </h3>
              <p className="text-[11px] text-slate-500">
                {activeDetections.length} in current frame
              </p>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {capturedLog.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Potholes, cracks, edge failures, and waterlogging appear here automatically as they are detected.
              </div>
            ) : (
              capturedLog.map((d) => (
                <div key={d.id} className="flex items-center gap-3 p-3">
                  {d.snapshot_data_url ? (
                    <img
                      src={d.snapshot_data_url}
                      alt={labelize(d.defect_type)}
                      className="h-12 w-20 shrink-0 rounded border border-slate-200 object-cover"
                    />
                  ) : (
                    <div className="h-12 w-20 shrink-0 rounded bg-slate-100" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {labelize(d.defect_type)} · {labelize(d.severity)}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500">
                      {Math.round(d.confidence * 100)}% · {new Date(d.timestamp).toLocaleTimeString()}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="border-t border-slate-200 p-3 space-y-2 bg-slate-50">
            <button
              type="button"
              onClick={handleVerifyWithGemini}
              disabled={busy}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5 text-teal-700" />
              Verify Frame with AI
            </button>
            <button
              type="button"
              onClick={handleSaveLiveLog}
              disabled={busy || capturedLog.length === 0}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md bg-teal-700 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              Save to Survey ({capturedLog.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
