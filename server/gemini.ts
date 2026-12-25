import { GoogleGenAI } from '@google/genai';
import type {
  AssetCondition,
  AssetType,
  BBox,
  CalibrationConfig,
  DefectType,
  Severity,
} from '../src/shared/types.ts';
import { estimateDimensionsFromBBox } from './geo.ts';

export interface AnalyzedDefect {
  defect_type: DefectType;
  subtype: string;
  severity: Severity;
  confidence: number;
  bbox: BBox;
  length_cm: number;
  width_cm: number;
  depth_cm: number;
  area_sqm: number;
  notes: string;
}

export interface AnalyzedAsset {
  asset_type: AssetType;
  condition: AssetCondition;
  confidence: number;
  bbox: BBox;
  notes: string;
}

export interface VisionAnalysisResult {
  analysis_mode: 'gemini_vision' | 'demo_calibrated';
  model: string;
  carriageway_width_estimate_m: number;
  surface_summary: string;
  defects: AnalyzedDefect[];
  assets: AnalyzedAsset[];
}

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim() && key !== 'MY_GEMINI_API_KEY');
}

let cachedClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    const err = new Error(
      'GEMINI_API_KEY is not configured in server environment secrets. Add it in Settings > Secrets, or explicitly toggle Calibrated Demo Mode.'
    ) as Error & { status?: number };
    err.status = 503;
    throw err;
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

const VALID_DEFECT_TYPES: DefectType[] = [
  'pothole',
  'crack',
  'edge_failure',
  'waterlogging',
  'other_damage',
];
const VALID_SEVERITIES: Severity[] = ['low', 'moderate', 'high', 'critical'];
const VALID_ASSET_TYPES: AssetType[] = [
  'streetlight',
  'bus_stop',
  'culvert',
  'drain',
  'signboard',
];
const VALID_CONDITIONS: AssetCondition[] = ['good', 'fair', 'poor', 'damaged'];

function clamp01(n: unknown, fallback: number): number {
  const val = typeof n === 'number' && Number.isFinite(n) ? n : fallback;
  return Number(Math.max(0.02, Math.min(0.98, val)).toFixed(3));
}

function normalizeBBox(raw: Partial<BBox> | undefined): BBox {
  const x = clamp01(raw?.x, 0.25);
  const y = clamp01(raw?.y, 0.45);
  const w = Number(Math.max(0.05, Math.min(1 - x, raw?.w ?? 0.25)).toFixed(3));
  const h = Number(Math.max(0.05, Math.min(1 - y, raw?.h ?? 0.22)).toFixed(3));
  return { x, y, w, h };
}

/**
 * Analyze a road survey image frame using Gemini Vision via the Interactions API
 * (`ai.interactions.create`) with strict JSON Schema output, then fuse normalized
 * bounding boxes with camera calibration to estimate physical dimensions in cm.
 */
export async function analyzeRoadFrameWithGemini(
  imageBase64: string,
  mimeType: string,
  calibration: CalibrationConfig,
  roadContext: string
): Promise<VisionAnalysisResult> {
  const ai = getGeminiClient();

  const schema = {
    type: 'object',
    properties: {
      carriageway_width_estimate_m: {
        type: 'number',
        description: 'Estimated average paved carriageway width in meters (typical Tamil Nadu rural road 3.0 to 5.5m).',
      },
      surface_summary: {
        type: 'string',
        description: 'Concise 1-2 sentence civil engineering observation of pavement and drainage condition.',
      },
      defects: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            defect_type: {
              type: 'string',
              enum: ['pothole', 'crack', 'edge_failure', 'waterlogging', 'other_damage'],
            },
            subtype: {
              type: 'string',
              description: 'e.g., deep_bowl, alligator, longitudinal, transverse, shoulder_drop, surface_pool, raveling',
            },
            severity: {
              type: 'string',
              enum: ['low', 'moderate', 'high', 'critical'],
            },
            confidence: {
              type: 'number',
              description: 'Detection confidence from 0.0 to 1.0',
            },
            bbox: {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
                w: { type: 'number' },
                h: { type: 'number' },
              },
              required: ['x', 'y', 'w', 'h'],
            },
            notes: { type: 'string' },
          },
          required: ['defect_type', 'subtype', 'severity', 'confidence', 'bbox', 'notes'],
        },
      },
      assets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            asset_type: {
              type: 'string',
              enum: ['streetlight', 'bus_stop', 'culvert', 'drain', 'signboard'],
            },
            condition: {
              type: 'string',
              enum: ['good', 'fair', 'poor', 'damaged'],
            },
            confidence: {
              type: 'number',
              description: 'Detection confidence from 0.0 to 1.0',
            },
            bbox: {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
                w: { type: 'number' },
                h: { type: 'number' },
              },
              required: ['x', 'y', 'w', 'h'],
            },
            notes: { type: 'string' },
          },
          required: ['asset_type', 'condition', 'confidence', 'bbox', 'notes'],
        },
      },
    },
    required: ['carriageway_width_estimate_m', 'surface_summary', 'defects', 'assets'],
  };

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction:
      'You are a rural civil-engineering pavement inspection vision system for DRDA Kanniyakumari, Tamil Nadu. Identify ONLY clearly visible road surface defects and roadside infrastructure assets. Provide normalized bounding boxes (x, y, w, h in 0..1 where x,y is top-left). Be conservative with confidence scores.',
    input: [
      {
        type: 'image',
        mime_type: mimeType || 'image/jpeg',
        data: imageBase64,
      },
      {
        type: 'text',
        text: `Inspect this two-wheeler mounted road survey frame for ${roadContext}. Calibration: camera_height_m=${calibration.camera_height_m}, reference_lane_width_m=${calibration.lane_ref_m}. Return all visible defects (pothole, crack, edge_failure, waterlogging, other_damage) and roadside assets (streetlight, bus_stop, culvert, drain, signboard) with accurate normalized bounding boxes.`,
      },
    ],
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema,
    },
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    const err = new Error('Gemini Vision returned an empty response.') as Error & { status?: number };
    err.status = 502;
    throw err;
  }

  let parsed: {
    carriageway_width_estimate_m?: number;
    surface_summary?: string;
    defects?: Array<{
      defect_type?: string;
      subtype?: string;
      severity?: string;
      confidence?: number;
      bbox?: Partial<BBox>;
      notes?: string;
    }>;
    assets?: Array<{
      asset_type?: string;
      condition?: string;
      confidence?: number;
      bbox?: Partial<BBox>;
      notes?: string;
    }>;
  };
  try {
    parsed = JSON.parse(text);
  } catch {
    const err = new Error('Gemini Vision returned invalid JSON output.') as Error & { status?: number };
    err.status = 502;
    throw err;
  }

  const defects: AnalyzedDefect[] = (parsed.defects ?? []).map((raw) => {
    const defectType: DefectType = VALID_DEFECT_TYPES.includes(raw.defect_type as DefectType)
      ? (raw.defect_type as DefectType)
      : 'other_damage';
    const severity: Severity = VALID_SEVERITIES.includes(raw.severity as Severity)
      ? (raw.severity as Severity)
      : 'moderate';
    const bbox = normalizeBBox(raw.bbox);
    const dims = estimateDimensionsFromBBox(bbox, defectType, severity, calibration);
    return {
      defect_type: defectType,
      subtype: (raw.subtype || 'other').slice(0, 48),
      severity,
      confidence: clamp01(raw.confidence, 0.78),
      bbox,
      ...dims,
      notes: (raw.notes || 'Detected via Gemini Vision; requires engineer verification.').slice(0, 240),
    };
  });

  const assets: AnalyzedAsset[] = (parsed.assets ?? []).map((raw) => {
    const assetType: AssetType = VALID_ASSET_TYPES.includes(raw.asset_type as AssetType)
      ? (raw.asset_type as AssetType)
      : 'signboard';
    const condition: AssetCondition = VALID_CONDITIONS.includes(raw.condition as AssetCondition)
      ? (raw.condition as AssetCondition)
      : 'fair';
    const bbox = normalizeBBox(raw.bbox);
    return {
      asset_type: assetType,
      condition,
      confidence: clamp01(raw.confidence, 0.8),
      bbox,
      notes: (raw.notes || '').slice(0, 240),
    };
  });

  return {
    analysis_mode: 'gemini_vision',
    model: 'gemini-helium',
    carriageway_width_estimate_m: Number(
      Math.max(2.4, Math.min(7.5, parsed.carriageway_width_estimate_m || calibration.lane_ref_m)).toFixed(2)
    ),
    surface_summary: parsed.surface_summary || 'Surface inspection completed via Gemini Vision.',
    defects,
    assets,
  };
}

/**
 * Explicit Calibrated Demo Mode analyzer — ONLY invoked when the user explicitly
 * selects demo mode (never used silently to mask missing API keys or failures).
 */
export function runCalibratedDemoAnalysis(
  calibration: CalibrationConfig,
  roadName: string
): VisionAnalysisResult {
  const potholeBox: BBox = { x: 0.34, y: 0.69, w: 0.32, h: 0.25 };
  const crackBox: BBox = { x: 0.26, y: 0.48, w: 0.28, h: 0.34 };
  const assetBox: BBox = { x: 0.19, y: 0.14, w: 0.14, h: 0.62 };

  return {
    analysis_mode: 'demo_calibrated',
    model: 'calibrated-demo-v1',
    carriageway_width_estimate_m: Number(Math.max(2.8, Math.min(5.2, calibration.lane_ref_m - 0.18)).toFixed(2)),
    surface_summary: `Calibrated demo extraction for ${roadName} (height ${calibration.camera_height_m}m, lane ref ${calibration.lane_ref_m}m). Verify findings with live Gemini Vision or field inspection.`,
    defects: [
      {
        defect_type: 'pothole',
        subtype: 'deep_bowl',
        severity: 'high',
        confidence: 0.84,
        bbox: potholeBox,
        ...estimateDimensionsFromBBox(potholeBox, 'pothole', 'high', calibration),
        notes: 'Demo calibrated estimate — requires engineer sign-off.',
      },
      {
        defect_type: 'crack',
        subtype: 'alligator',
        severity: 'moderate',
        confidence: 0.77,
        bbox: crackBox,
        ...estimateDimensionsFromBBox(crackBox, 'crack', 'moderate', calibration),
        notes: 'Demo calibrated alligator fatigue cracking along left wheel path.',
      },
    ],
    assets: [
      {
        asset_type: 'streetlight',
        condition: 'fair',
        confidence: 0.81,
        bbox: assetBox,
        notes: 'Demo calibrated roadside LED pole tag.',
      },
    ],
  };
}
