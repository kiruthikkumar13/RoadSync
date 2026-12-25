import type { BBox, DefectType, Severity } from '../shared/types';

export type RoadType = 'highway' | 'tar_road' | 'mud_road' | 'off_road' | 'not_road';

export interface LiveDetection {
  id: string;
  defect_type: DefectType;
  subtype: string;
  severity: Severity;
  confidence: number;
  bbox: BBox;
  label: string;
  timestamp: number;
  snapshot_data_url?: string;
  lat?: number;
  lng?: number;
  road_type?: RoadType;
  estimated_width_m?: number;
  source: 'opencv_realtime' | 'gemini_vision';
}

export interface LiveVisionParams {
  sensitivity: number; // 0.25 (strict) .. 0.95 (sensitive)
  showEdgeOverlay: boolean;
  laneRefM?: number;
  cameraHeightM?: number;
}

export interface RoadClassification {
  isRoad: boolean;
  roadType: RoadType;
  confidence: number;
  nonRoadReason: string | null;
  estimatedWidthM: number; // 0 when not a road
  leftEdgeX: number; // normalized 0..1
  rightEdgeX: number; // normalized 0..1
  meanSaturation: number;
  meanLuma: number;
}

export interface FrameAnalysisOutput {
  road: RoadClassification;
  detections: LiveDetection[];
  edgeDensity: number;
  processingMs: number;
}

const W = 240;
const H = 135;

export function roadTypeLabel(rt: RoadType): string {
  switch (rt) {
    case 'highway':
      return 'Highway';
    case 'tar_road':
      return 'Tar / Asphalt Road';
    case 'mud_road':
      return 'Mud / Laterite Road';
    case 'off_road':
      return 'Off-Road / Unpaved Track';
    default:
      return 'Not a Road';
  }
}

/**
 * Multi-stage real-time browser road analyzer using OpenCV-style operators:
 *   Stage 1: Road vs Non-Road Gate (color, variance, ground-plane horizon & foliage rejection)
 *   Stage 2: Road Type Classifier (highway, tar_road, mud_road, off_road) with temporal smoothing
 *   Stage 3: Scanline Carriageway Width Estimator (center-road color region growing left/right)
 *   Stage 4: Road-Type-Adaptive Surface Defect Detector (skips lane stripes, suppresses soil noise)
 *   Stage 5: Temporal Persistence Filter (requires repeat frame confirmation to cut false alarms)
 */
export class LiveRoadDetector {
  private workCanvas: HTMLCanvasElement;
  private workCtx: CanvasRenderingContext2D;
  private rCh = new Float32Array(W * H);
  private gCh = new Float32Array(W * H);
  private bCh = new Float32Array(W * H);
  private gray = new Float32Array(W * H);
  private smooth = new Float32Array(W * H);
  private grad = new Float32Array(W * H);
  private sat = new Float32Array(W * H);
  private roadHistory: RoadType[] = [];
  private smoothedWidthM = 3.75;
  private prevFrameTypes = new Map<string, number>(); // coarse persistence memory
  private seq = 0;

  constructor() {
    this.workCanvas = document.createElement('canvas');
    this.workCanvas.width = W;
    this.workCanvas.height = H;
    const ctx = this.workCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable for live CV processing.');
    this.workCtx = ctx;
  }

  public resetTemporalState(): void {
    this.roadHistory = [];
    this.prevFrameTypes.clear();
  }

  public analyzeSource(
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
    params: LiveVisionParams
  ): FrameAnalysisOutput {
    const t0 = performance.now();
    this.workCtx.drawImage(source, 0, 0, W, H);
    const img = this.workCtx.getImageData(0, 0, W, H);
    const data = img.data;

    // 1. Channel extraction (RGB, luminance, HSV saturation)
    for (let i = 0; i < W * H; i++) {
      const p = i * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      this.rCh[i] = r;
      this.gCh[i] = g;
      this.bCh[i] = b;
      this.gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      this.sat[i] = maxC > 0 ? (maxC - minC) / maxC : 0;
    }

    // 2. 3×3 Gaussian smoothing
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) {
        const idx = row + x;
        this.smooth[idx] =
          (this.gray[idx - W - 1] + 2 * this.gray[idx - W] + this.gray[idx - W + 1] +
            2 * this.gray[idx - 1] + 4 * this.gray[idx] + 2 * this.gray[idx + 1] +
            this.gray[idx + W - 1] + 2 * this.gray[idx + W] + this.gray[idx + W + 1]) /
          16;
      }
    }

    // 3. Sobel gradient magnitude across road ROI (y: 40% .. 88%, avoiding sky and handle glare)
    const roiStartY = Math.floor(H * 0.4);
    const roiEndY = Math.floor(H * 0.88);
    const roiStartX = Math.floor(W * 0.06);
    const roiEndX = Math.floor(W * 0.94);

    let roiSumL = 0;
    let roiSumSqL = 0;
    let roiCount = 0;
    let strongEdges = 0;
    let skyLikeTop = 0;
    let topCount = 0;
    let greenPixels = 0;
    let warmEarthPixels = 0;
    let asphaltGrayPixels = 0;
    let brightStripePixels = 0;
    let skinLikePixels = 0;

    // Sample upper strip (0..26%) for horizon/sky orientation check
    for (let y = 4; y < Math.floor(H * 0.26); y++) {
      const row = y * W;
      for (let x = roiStartX; x < roiEndX; x += 2) {
        const idx = row + x;
        topCount += 1;
        if (this.smooth[idx] > 145 && this.bCh[idx] >= this.rCh[idx] - 12) {
          skyLikeTop += 1;
        }
      }
    }

    const baseEdgeThresh = 44;
    for (let y = roiStartY; y < roiEndY; y++) {
      const row = y * W;
      for (let x = roiStartX; x < roiEndX; x++) {
        const idx = row + x;
        const r = this.rCh[idx];
        const g = this.gCh[idx];
        const b = this.bCh[idx];
        const l = this.smooth[idx];
        const s = this.sat[idx];

        const gx =
          -this.smooth[idx - W - 1] + this.smooth[idx - W + 1] -
          2 * this.smooth[idx - 1] + 2 * this.smooth[idx + 1] -
          this.smooth[idx + W - 1] + this.smooth[idx + W + 1];
        const gy =
          -this.smooth[idx - W - 1] - 2 * this.smooth[idx - W] - this.smooth[idx - W + 1] +
          this.smooth[idx + W - 1] + 2 * this.smooth[idx + W] + this.smooth[idx + W + 1];
        const mag = Math.min(255, Math.hypot(gx, gy) * 0.5);
        this.grad[idx] = mag;

        roiSumL += l;
        roiSumSqL += l * l;
        roiCount += 1;
        if (mag > baseEdgeThresh) strongEdges += 1;

        // Pixel surface cues
        if (g > r + 14 && g > b + 12 && s > 0.24) {
          greenPixels += 1;
        } else if (r > g + 8 && g > b + 4 && s >= 0.14 && s <= 0.62 && l > 42 && l < 205) {
          warmEarthPixels += 1;
        } else if (s < 0.2 && l >= 32 && l <= 180) {
          asphaltGrayPixels += 1;
        }

        if (l > 195 && s < 0.16 && Math.abs(gx) > 35) {
          brightStripePixels += 1;
        }

        // Reject close-up face/hand/indoor skin blocks
        if (r > 110 && g > 60 && b > 40 && r > g && g > b && r - b > 35 && s > 0.25 && s < 0.58) {
          skinLikePixels += 1;
        }
      }
    }

    const roiMeanL = roiCount > 0 ? roiSumL / roiCount : 115;
    const roiStdL = Math.sqrt(Math.max(0, roiSumSqL / Math.max(1, roiCount) - roiMeanL * roiMeanL));
    const edgeDensity = roiCount > 0 ? strongEdges / roiCount : 0;

    // Sample center-bottom ground anchor patch (where the road lies directly ahead of the bike)
    let anchorR = 0;
    let anchorG = 0;
    let anchorB = 0;
    let anchorSat = 0;
    let anchorL = 0;
    let anchorN = 0;
    let anchorVarSq = 0;
    for (let y = Math.floor(H * 0.62); y < Math.floor(H * 0.85); y++) {
      const row = y * W;
      for (let x = Math.floor(W * 0.34); x < Math.floor(W * 0.66); x++) {
        const idx = row + x;
        anchorR += this.rCh[idx];
        anchorG += this.gCh[idx];
        anchorB += this.bCh[idx];
        anchorSat += this.sat[idx];
        anchorL += this.smooth[idx];
        anchorVarSq += this.smooth[idx] * this.smooth[idx];
        anchorN += 1;
      }
    }
    anchorR /= Math.max(1, anchorN);
    anchorG /= Math.max(1, anchorN);
    anchorB /= Math.max(1, anchorN);
    anchorSat /= Math.max(1, anchorN);
    anchorL /= Math.max(1, anchorN);
    const anchorStdL = Math.sqrt(Math.max(0, anchorVarSq / Math.max(1, anchorN) - anchorL * anchorL));

    const greenRatio = greenPixels / Math.max(1, roiCount);
    const earthRatio = warmEarthPixels / Math.max(1, roiCount);
    const asphaltRatio = asphaltGrayPixels / Math.max(1, roiCount);
    const stripeRatio = brightStripePixels / Math.max(1, roiCount);
    const skinRatio = skinLikePixels / Math.max(1, roiCount);
    const skyTopRatio = skyLikeTop / Math.max(1, topCount);
    const anchorIsGreen = anchorG > anchorR + 12 && anchorG > anchorB + 10 && anchorSat > 0.24;
    const anchorIsBlue = anchorB > anchorR + 18 && anchorB > anchorG + 10 && anchorSat > 0.22;

    // ---------- STAGE 1: FAIL-CLOSED ROAD vs NON-ROAD GATE ----------
    let isRoad = false;
    let nonRoadReason: string | null = 'No outdoor road surface verified yet.';
    let rawRoadType: RoadType = 'not_road';
    let roadConf = 0.78;

    const topOutdoorSkyOrHorizon = skyTopRatio > 0.08 && skyTopRatio < 0.85;
    const outdoorTextureRich = roiStdL >= 18 && edgeDensity >= 0.045;
    const uniformIndoorWallOrFloor = roiStdL < 16 || edgeDensity < 0.04;

    if (uniformIndoorWallOrFloor) {
      isRoad = false;
      nonRoadReason = 'Surface looks too smooth or uniform (wall, tile floor, desk, or lens covered).';
    } else if (roiMeanL < 28 || roiMeanL > 220) {
      isRoad = false;
      nonRoadReason = 'Scene is too dark or washed out to verify a road.';
    } else if (anchorIsBlue || (skyTopRatio > 0.85 && roiMeanL > 180 && asphaltRatio < 0.3)) {
      isRoad = false;
      nonRoadReason = 'Camera is pointed at sky — tilt forward toward the road.';
    } else if (greenRatio > 0.5 && asphaltRatio < 0.25 && earthRatio < 0.25) {
      isRoad = false;
      nonRoadReason = 'Dense vegetation fills the view — no road visible.';
    } else if (anchorIsGreen && asphaltRatio < 0.28 && earthRatio < 0.2) {
      isRoad = false;
      nonRoadReason = 'No drivable road surface directly ahead.';
    } else if (skinRatio > 0.3 && asphaltRatio < 0.28) {
      isRoad = false;
      nonRoadReason = 'Foreground object or person obstructing camera view.';
    } else if (
      outdoorTextureRich &&
      asphaltRatio >= 0.44 &&
      stripeRatio >= 0.01 &&
      greenRatio < 0.26 &&
      anchorSat < 0.16 &&
      (topOutdoorSkyOrHorizon || anchorStdL >= 10)
    ) {
      // ---------- STAGE 2: STRICT ROAD TYPE CLASSIFICATION ----------
      isRoad = true;
      nonRoadReason = null;
      rawRoadType = 'highway';
      roadConf = Math.min(0.92, 0.72 + stripeRatio * 8 + asphaltRatio * 0.15);
    } else if (
      outdoorTextureRich &&
      asphaltRatio >= 0.42 &&
      anchorSat < 0.18 &&
      anchorStdL >= 12 &&
      edgeDensity >= 0.05 &&
      edgeDensity <= 0.28
    ) {
      isRoad = true;
      nonRoadReason = null;
      rawRoadType = 'tar_road';
      roadConf = Math.min(0.88, 0.66 + asphaltRatio * 0.24);
    } else if (
      outdoorTextureRich &&
      earthRatio >= 0.32 &&
      edgeDensity < 0.24 &&
      anchorStdL >= 11
    ) {
      isRoad = true;
      nonRoadReason = null;
      rawRoadType = 'mud_road';
      roadConf = Math.min(0.88, 0.64 + earthRatio * 0.34);
    } else if (
      outdoorTextureRich &&
      earthRatio >= 0.22 &&
      greenRatio >= 0.14 &&
      edgeDensity >= 0.12
    ) {
      isRoad = true;
      nonRoadReason = null;
      rawRoadType = 'off_road';
      roadConf = Math.min(0.85, 0.6 + Math.min(0.24, (edgeDensity + earthRatio) * 0.28));
    } else {
      // Fail closed! Unknown indoor rooms, furniture, tiles, hallways stay NOT A ROAD.
      isRoad = false;
      rawRoadType = 'not_road';
      nonRoadReason = 'Scene does not clearly match an outdoor road.';
      roadConf = 0.8;
    }

    // Temporal majority smoothing over last 7 frames (prevents flickering)
    this.roadHistory.push(rawRoadType);
    if (this.roadHistory.length > 7) this.roadHistory.shift();
    const voteCounts = new Map<RoadType, number>();
    for (const r of this.roadHistory) voteCounts.set(r, (voteCounts.get(r) ?? 0) + 1);
    let smoothedType = rawRoadType;
    let bestVotes = 0;
    voteCounts.forEach((v, k) => {
      if (v > bestVotes) {
        bestVotes = v;
        smoothedType = k;
      }
    });
    const finalIsRoad = smoothedType !== 'not_road';

    // ---------- STAGE 3: SCANLINE CARRIAGEWAY WIDTH ESTIMATOR ----------
    let leftEdgeX = 0.18;
    let rightEdgeX = 0.82;
    let estWidthM = 0;

    if (finalIsRoad) {
      const scanYs = [Math.floor(H * 0.68), Math.floor(H * 0.74), Math.floor(H * 0.8)];
      const colorTol = smoothedType === 'mud_road' || smoothedType === 'off_road' ? 48 : 38;
      let leftSum = 0;
      let rightSum = 0;

      for (const sy of scanYs) {
        const row = sy * W;
        let lx = Math.floor(W * 0.04);
        let rx = Math.floor(W * 0.96);

        // March outward from center (x = W/2) until pixel diverges strongly from road anchor color
        let misses = 0;
        for (let x = Math.floor(W * 0.45); x >= 4; x--) {
          const i = row + x;
          const dist =
            Math.abs(this.rCh[i] - anchorR) +
            Math.abs(this.gCh[i] - anchorG) +
            Math.abs(this.bCh[i] - anchorB);
          const isVeg = this.gCh[i] > this.rCh[i] + 14 && this.sat[i] > 0.25;
          if (dist > colorTol * 1.9 || isVeg) {
            misses += 1;
            if (misses >= 3) {
              lx = x + 3;
              break;
            }
          } else {
            misses = 0;
          }
        }

        misses = 0;
        for (let x = Math.floor(W * 0.55); x < W - 4; x++) {
          const i = row + x;
          const dist =
            Math.abs(this.rCh[i] - anchorR) +
            Math.abs(this.gCh[i] - anchorG) +
            Math.abs(this.bCh[i] - anchorB);
          const isVeg = this.gCh[i] > this.rCh[i] + 14 && this.sat[i] > 0.25;
          if (dist > colorTol * 1.9 || isVeg) {
            misses += 1;
            if (misses >= 3) {
              rx = x - 3;
              break;
            }
          } else {
            misses = 0;
          }
        }

        leftSum += lx / W;
        rightSum += rx / W;
      }

      leftEdgeX = Number((leftSum / scanYs.length).toFixed(3));
      rightEdgeX = Number((rightSum / scanYs.length).toFixed(3));
      const spanFrac = Math.max(0.22, Math.min(0.95, rightEdgeX - leftEdgeX));
      const laneRef = params.laneRefM ?? 3.75;
      const camH = params.cameraHeightM ?? 1.25;
      const typeScale =
        smoothedType === 'highway'
          ? 7.2
          : smoothedType === 'tar_road'
          ? laneRef * 1.28
          : smoothedType === 'mud_road'
          ? 4.1
          : 3.4;

      const rawWidthM = Math.max(
        2.0,
        Math.min(11.5, spanFrac * typeScale * (0.9 + camH * 0.14))
      );
      this.smoothedWidthM = this.smoothedWidthM * 0.8 + rawWidthM * 0.2;
      estWidthM = Number(this.smoothedWidthM.toFixed(2));
    }

    const roadInfo: RoadClassification = {
      isRoad: finalIsRoad,
      roadType: smoothedType,
      confidence: Number(roadConf.toFixed(2)),
      nonRoadReason: finalIsRoad ? null : nonRoadReason || 'No road surface verified.',
      estimatedWidthM: estWidthM,
      leftEdgeX,
      rightEdgeX,
      meanSaturation: Number(anchorSat.toFixed(2)),
      meanLuma: Math.round(roiMeanL),
    };

    // If NOT a road, abort defect detection immediately (prevents false alarms!)
    if (!finalIsRoad) {
      this.prevFrameTypes.clear();
      return {
        road: roadInfo,
        detections: [],
        edgeDensity: Number(edgeDensity.toFixed(3)),
        processingMs: Number((performance.now() - t0).toFixed(1)),
      };
    }

    // ---------- STAGE 4: ROAD-TYPE-ADAPTIVE DEFECT DETECTION ----------
    const cols = 15;
    const rows = 8;
    const cellW = Math.floor((roiEndX - roiStartX) / cols);
    const cellH = Math.floor((roiEndY - roiStartY) / rows);

    const anomalyGrid = new Uint8Array(cols * rows); // 1=pothole, 2=crack, 3=waterlogging
    const cellScore = new Float32Array(cols * rows);

    // Raise thresholds on unpaved mud/off-road surfaces so natural gravel isn't flagged as cracks
    const isUnpaved = smoothedType === 'mud_road' || smoothedType === 'off_road';
    const edgeThreshold = Math.round(
      (isUnpaved ? 72 : 58) - params.sensitivity * 22
    );
    const darkDrop = (isUnpaved ? 34 : 26) - params.sensitivity * 10;
    const edgeRatioThresh = (isUnpaved ? 0.36 : 0.27) - params.sensitivity * 0.1;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const x0 = roiStartX + gx * cellW;
        const y0 = roiStartY + gy * cellH;
        let sumL = 0;
        let sumSat = 0;
        let edgeHits = 0;
        let darkHits = 0;
        let whiteStripeHits = 0;
        let n = 0;

        for (let y = y0; y < y0 + cellH; y++) {
          const r = y * W;
          for (let x = x0; x < x0 + cellW; x++) {
            const idx = r + x;
            const l = this.smooth[idx];
            const s = this.sat[idx];
            sumL += l;
            sumSat += s;
            if (l > 196 && s < 0.15) whiteStripeHits += 1;
            if (this.grad[idx] > edgeThreshold) edgeHits += 1;
            if (l < roiMeanL - darkDrop) darkHits += 1;
            n += 1;
          }
        }

        const meanL = sumL / n;
        const meanSat = sumSat / n;
        const edgeRatio = edgeHits / n;
        const darkRatio = darkHits / n;
        const stripeFrac = whiteStripeHits / n;
        const cIdx = gy * cols + gx;

        // Skip bright white lane-marking stripes on highways & tar roads
        if (!isUnpaved && stripeFrac > 0.12) continue;
        // Skip green roadside vegetation (allow earthy brown on mud/off-road)
        const maxSatAllowed = isUnpaved ? 0.56 : 0.32;
        if (meanSat > maxSatAllowed) continue;

        if (darkRatio > 0.34 && edgeRatio > edgeRatioThresh * 0.85) {
          anomalyGrid[cIdx] = 1; // Pothole / deep depression
          cellScore[cIdx] = Math.min(1, darkRatio * 0.92 + edgeRatio * 0.8);
        } else if (!isUnpaved && edgeRatio > edgeRatioThresh * 1.18 && meanL < roiMeanL + 26) {
          anomalyGrid[cIdx] = 2; // Cracks / alligator fatigue
          cellScore[cIdx] = Math.min(1, edgeRatio * 1.65);
        } else if (
          meanL > roiMeanL + 28 &&
          meanSat < 0.15 &&
          edgeRatio < 0.13 &&
          gy >= 2
        ) {
          anomalyGrid[cIdx] = 3; // Specular waterlogging pool
          cellScore[cIdx] = Math.min(1, (meanL - roiMeanL) / 68);
        }
      }
    }

    // Flood-fill connected components
    const visited = new Uint8Array(cols * rows);
    const rawDetections: LiveDetection[] = [];
    const now = Date.now();

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const startIdx = gy * cols + gx;
        const kind = anomalyGrid[startIdx];
        if (!kind || visited[startIdx]) continue;

        const stack: Array<[number, number]> = [[gx, gy]];
        visited[startIdx] = 1;
        let minX = gx;
        let maxX = gx;
        let minY = gy;
        let maxY = gy;
        let count = 0;
        let scoreSum = 0;

        while (stack.length > 0) {
          const [cx, cy] = stack.pop()!;
          const ci = cy * cols + cx;
          count += 1;
          scoreSum += cellScore[ci];
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          const dirs = [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ];
          for (const [dx, dy] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx >= 0 && nx < cols && ny >= 0 && ny < rows) {
              const ni = ny * cols + nx;
              if (!visited[ni] && anomalyGrid[ni] === kind) {
                visited[ni] = 1;
                stack.push([nx, ny]);
              }
            }
          }
        }

        const minCells = params.sensitivity > 0.78 ? 2 : 3;
        if (count < minCells) continue;

        const bx = (roiStartX + minX * cellW) / W;
        const by = (roiStartY + minY * cellH) / H;
        const bw = Math.min(1 - bx, ((maxX - minX + 1) * cellW) / W);
        const bh = Math.min(1 - by, ((maxY - minY + 1) * cellH) / H);
        const avgScore = scoreSum / count;
        const isEdgeZone = minX <= 1 || maxX >= cols - 2;

        let defectType: DefectType = 'crack';
        let subtype = 'alligator';
        let severity: Severity = 'moderate';

        if (kind === 1) {
          defectType = 'pothole';
          subtype = count >= 5 ? 'deep_bowl' : 'raveling';
          severity = count >= 6 ? 'critical' : count >= 4 ? 'high' : 'moderate';
        } else if (kind === 2) {
          if (isEdgeZone && bh > 0.14) {
            defectType = 'edge_failure';
            subtype = 'shoulder_drop';
            severity = count >= 5 ? 'high' : 'moderate';
          } else {
            defectType = 'crack';
            subtype = bw / Math.max(0.01, bh) > 1.8 ? 'transverse' : 'alligator';
            severity = count >= 7 ? 'high' : 'moderate';
          }
        } else if (kind === 3) {
          defectType = 'waterlogging';
          subtype = 'surface_pool';
          severity = count >= 5 ? 'high' : 'moderate';
        }

        const confidence = Number(Math.max(0.58, Math.min(0.95, 0.58 + avgScore * 0.34)).toFixed(2));
        this.seq += 1;
        rawDetections.push({
          id: `live_${now}_${this.seq}`,
          defect_type: defectType,
          subtype,
          severity,
          confidence,
          bbox: {
            x: Number(bx.toFixed(3)),
            y: Number(by.toFixed(3)),
            w: Number(bw.toFixed(3)),
            h: Number(bh.toFixed(3)),
          },
          label: defectType.replace(/_/g, ' '),
          timestamp: now,
          road_type: smoothedType,
          estimated_width_m: estWidthM,
          source: 'opencv_realtime',
        });
      }
    }

    // ---------- STAGE 5: TEMPORAL PERSISTENCE FILTER ----------
    const seenTypes = new Map<string, number>();
    const confirmed: LiveDetection[] = [];
    for (const det of rawDetections) {
      const prevHits = this.prevFrameTypes.get(det.defect_type) ?? 0;
      const nextHits = prevHits + 1;
      seenTypes.set(det.defect_type, nextHits);
      // Accept if seen in 2+ frames OR very high confidence
      if (nextHits >= 2 || det.confidence >= 0.84) {
        confirmed.push(det);
      }
    }
    this.prevFrameTypes = seenTypes;

    confirmed.sort(
      (a, b) => b.confidence * (b.bbox.w * b.bbox.h) - a.confidence * (a.bbox.w * a.bbox.h)
    );

    return {
      road: roadInfo,
      detections: confirmed.slice(0, 4),
      edgeDensity: Number(edgeDensity.toFixed(3)),
      processingMs: Number((performance.now() - t0).toFixed(1)),
    };
  }

  public drawEdgeMap(
    ctx: CanvasRenderingContext2D,
    targetW: number,
    targetH: number,
    threshold = 44
  ): void {
    const off = this.workCtx.createImageData(W, H);
    const out = off.data;
    for (let i = 0; i < W * H; i++) {
      const v = this.grad[i];
      if (v > threshold) {
        const p = i * 4;
        out[p] = 16;
        out[p + 1] = 185;
        out[p + 2] = 129;
        out[p + 3] = Math.min(200, Math.round(v * 1.1));
      }
    }
    const tmp = document.createElement('canvas');
    tmp.width = W;
    tmp.height = H;
    tmp.getContext('2d')?.putImageData(off, 0, 0);
    ctx.save();
    ctx.globalAlpha = 0.52;
    ctx.drawImage(tmp, 0, 0, targetW, targetH);
    ctx.restore();
  }
}
