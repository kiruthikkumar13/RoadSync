import type { BBox, CalibrationConfig, Defect, Severity } from '../src/shared/types.ts';

const EARTH_RADIUS_KM = 6371.0088;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/**
 * Great-circle Haversine distance in kilometers between two WGS84 points.
 */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

/**
 * Forward compass bearing (0..360 deg) from start to end point.
 */
export function bearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Total length of a GeoJSON coordinate array [lng, lat][] in km.
 */
export function computeLineLengthKm(coords: [number, number][]): number {
  if (coords.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const [lng1, lat1] = coords[i - 1];
    const [lng2, lat2] = coords[i];
    total += haversineKm(lat1, lng1, lat2, lng2);
  }
  return Number(total.toFixed(3));
}

/**
 * Interpolate a [lng, lat] point along a LineString at a normalized fraction 0..1.
 */
export function interpolateAlongLine(
  coords: [number, number][],
  fraction: number
): [number, number] {
  if (coords.length === 0) return [77.434, 8.183];
  if (coords.length === 1 || fraction <= 0) return coords[0];
  if (fraction >= 1) return coords[coords.length - 1];

  const total = computeLineLengthKm(coords);
  if (total <= 0) return coords[0];

  const target = total * fraction;
  let acc = 0;
  for (let i = 1; i < coords.length; i++) {
    const [lng1, lat1] = coords[i - 1];
    const [lng2, lat2] = coords[i];
    const seg = haversineKm(lat1, lng1, lat2, lng2);
    if (acc + seg >= target && seg > 0) {
      const localT = (target - acc) / seg;
      return [
        Number((lng1 + (lng2 - lng1) * localT).toFixed(6)),
        Number((lat1 + (lat2 - lat1) * localT).toFixed(6)),
      ];
    }
    acc += seg;
  }
  return coords[coords.length - 1];
}

/**
 * Monocular calibrated pixel-to-centimeter estimation.
 * Uses camera mounting height, reference carriageway width, and vertical
 * perspective foreshortening factor (objects nearer bottom of frame appear larger).
 * NOTE: Monocular 2D depth/sizing is an engineering approximation and requires
 * engineer sign-off before tendering/billing.
 */
export function estimateDimensionsFromBBox(
  bbox: BBox,
  defectType: string,
  severity: Severity,
  calibration: CalibrationConfig
): { length_cm: number; width_cm: number; depth_cm: number; area_sqm: number } {
  const heightM = Math.max(0.6, Math.min(2.5, calibration.camera_height_m || 1.25));
  const laneM = Math.max(2.0, Math.min(9.0, calibration.lane_ref_m || 3.75));

  // Center-Y in road plane (near horizon = smaller scale, near bottom = closer to lens)
  const cy = Math.max(0.25, Math.min(0.98, bbox.y + bbox.h * 0.5));
  const perspectiveScale = 0.65 + (1 - cy) * 1.45;
  const visibleWidthM = laneM * (0.95 + heightM * 0.18) * perspectiveScale;

  const widthCm = Math.max(8, Math.round(bbox.w * visibleWidthM * 100));
  // Longitudinal foreshortening compensation (~1.5x..2.3x depending on camera mount height)
  const foreshorten = 1.35 + 1.05 / heightM;
  const lengthCm = Math.max(12, Math.round(bbox.h * visibleWidthM * 0.62 * foreshorten * 100));

  const severityDepthFactor: Record<Severity, number> = {
    low: 0.45,
    moderate: 0.85,
    high: 1.3,
    critical: 1.85,
  };

  let baseDepthCm = 1.5;
  if (defectType === 'pothole') baseDepthCm = 5.2;
  else if (defectType === 'edge_failure') baseDepthCm = 4.5;
  else if (defectType === 'waterlogging') baseDepthCm = 3.2;
  else if (defectType === 'crack') baseDepthCm = 1.2;

  const depthCm = Number(
    Math.max(0.5, Math.min(22, baseDepthCm * severityDepthFactor[severity])).toFixed(1)
  );
  const areaSqm = Number(((lengthCm / 100) * (widthCm / 100) * 0.82).toFixed(3));

  return {
    length_cm: Math.min(950, lengthCm),
    width_cm: Math.min(600, widthCm),
    depth_cm: depthCm,
    area_sqm: Math.min(45, areaSqm),
  };
}

/**
 * Compute Pavement Condition Index (PCI, 0..100) using severity-weighted deduct values
 * normalized by surveyed corridor length (km).
 */
export function computePciScore(
  defects: Pick<Defect, 'severity' | 'defect_type' | 'area_sqm'>[],
  lengthKm: number
): number {
  const safeLen = Math.max(0.3, lengthKm);
  const sevWeights: Record<Severity, number> = {
    low: 2.2,
    moderate: 5.5,
    high: 10.5,
    critical: 17.0,
  };
  const typeMult: Record<string, number> = {
    pothole: 1.25,
    edge_failure: 1.15,
    waterlogging: 1.05,
    crack: 0.9,
    other_damage: 0.85,
  };

  let totalDeduct = 0;
  for (const d of defects) {
    const w = sevWeights[d.severity] ?? 5;
    const m = typeMult[d.defect_type] ?? 1;
    const areaFactor = Math.min(1.6, 0.8 + (d.area_sqm || 0.2) * 0.22);
    totalDeduct += w * m * areaFactor;
  }

  const normalizedDeduct = totalDeduct / Math.pow(safeLen, 0.65);
  const pci = Math.round(Math.max(12, Math.min(98, 98 - normalizedDeduct)));
  return pci;
}

/**
 * Convert vertical accelerometer RMS jitter into an approximate IRI roughness value (m/km).
 */
export function accelToIri(accelRmsMs2: number): number {
  const iri = 1.4 + accelRmsMs2 * 1.15;
  return Number(Math.max(1.2, Math.min(12.5, iri)).toFixed(2));
}

export function getPciCategory(pci: number): 'good' | 'moderate' | 'critical' {
  if (pci >= 70) return 'good';
  if (pci >= 45) return 'moderate';
  return 'critical';
}
