import JSZip from 'jszip';
import type { SurveyDetailBundle } from '../src/shared/types.ts';
import { getPciCategory } from './geo.ts';

function escapeXml(value: unknown): string {
  const str = value == null ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeCsv(value: unknown): string {
  if (value == null) return '';
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildGeoJson(bundle: SurveyDetailBundle): Record<string, unknown> {
  const { survey, segments, defects, assets } = bundle;
  const features: Record<string, unknown>[] = [];

  // Primary road corridor LineString
  features.push({
    type: 'Feature',
    id: `survey-${survey.id}`,
    geometry: survey.alignment_geojson,
    properties: {
      feature_kind: 'corridor',
      survey_id: survey.id,
      road_code: survey.road_code,
      road_name: survey.road_name,
      block_name: survey.block_name,
      from_label: survey.from_label,
      to_label: survey.to_label,
      length_km: survey.length_km,
      bearing_deg: survey.bearing_deg,
      avg_speed_kmh: survey.avg_speed_kmh,
      avg_width_m: survey.avg_width_m,
      min_width_m: survey.min_width_m,
      max_width_m: survey.max_width_m,
      pci_score: survey.pci_score,
      pci_category: getPciCategory(survey.pci_score),
      status: survey.status,
      camera_height_m: survey.camera_height_m,
      lane_ref_m: survey.lane_ref_m,
      created_at: survey.created_at,
    },
  });

  // Chainage segments with width & bottleneck properties
  const coords = survey.alignment_geojson.coordinates;
  const totalLen = Math.max(0.001, survey.length_km);
  for (const seg of segments) {
    const startFrac = Math.max(0, Math.min(1, seg.start_km / totalLen));
    const endFrac = Math.max(startFrac, Math.min(1, seg.end_km / totalLen));
    const sIdx = Math.floor(startFrac * (coords.length - 1));
    const eIdx = Math.max(sIdx + 1, Math.min(coords.length - 1, Math.ceil(endFrac * (coords.length - 1))));
    const segCoords = coords.slice(sIdx, eIdx + 1);
    if (segCoords.length >= 2) {
      features.push({
        type: 'Feature',
        id: `seg-${seg.id}`,
        geometry: {
          type: 'LineString',
          coordinates: segCoords,
        },
        properties: {
          feature_kind: 'chainage_segment',
          survey_id: survey.id,
          road_code: survey.road_code,
          start_km: seg.start_km,
          end_km: seg.end_km,
          carriageway_width_m: seg.carriageway_width_m,
          shoulder_type: seg.shoulder_type,
          width_variation_m: seg.width_variation_m,
          is_bottleneck: seg.is_bottleneck,
          roughness_iri: seg.roughness_iri,
        },
      });
    }
  }

  // Defect point features
  for (const d of defects) {
    features.push({
      type: 'Feature',
      id: `defect-${d.id}`,
      geometry: {
        type: 'Point',
        coordinates: [d.lng, d.lat],
      },
      properties: {
        feature_kind: 'defect',
        survey_id: survey.id,
        road_code: survey.road_code,
        defect_type: d.defect_type,
        subtype: d.subtype,
        length_cm: d.length_cm,
        width_cm: d.width_cm,
        depth_cm: d.depth_cm,
        area_sqm: d.area_sqm,
        severity: d.severity,
        confidence: d.confidence,
        chainage_km: d.chainage_km,
        verified_by_engineer: d.verified_by_engineer,
        repair_status: d.repair_status,
        frame_url: d.frame_url,
        sizing_advisory: 'Calibrated monocular 2D estimate; verify in field before work order',
      },
    });
  }

  // Roadside asset point features
  for (const a of assets) {
    features.push({
      type: 'Feature',
      id: `asset-${a.id}`,
      geometry: {
        type: 'Point',
        coordinates: [a.lng, a.lat],
      },
      properties: {
        feature_kind: 'roadside_asset',
        survey_id: survey.id,
        road_code: survey.road_code,
        asset_type: a.asset_type,
        condition: a.condition,
        confidence: a.confidence,
        chainage_km: a.chainage_km,
        notes: a.notes,
        photo_url: a.photo_url,
      },
    });
  }

  return {
    type: 'FeatureCollection',
    name: `${survey.road_code}_${survey.block_name}_MotoSurvey_DRDA`,
    metadata: {
      generator: 'MotoSurvey DRDA Kanniyakumari',
      crs: 'urn:ogc:def:crs:OGC:1.3:CRS84',
      exported_at: new Date().toISOString(),
      survey_id: survey.id,
      road_code: survey.road_code,
    },
    features,
  };
}

export function buildKml22(bundle: SurveyDetailBundle): string {
  const { survey, segments, defects, assets } = bundle;
  const pciCat = getPciCategory(survey.pci_score);
  const lineStyleId = pciCat === 'good' ? 'lineGood' : pciCat === 'moderate' ? 'lineModerate' : 'lineCritical';
  const coordStr = survey.alignment_geojson.coordinates
    .map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)},0`)
    .join(' ');

  const bottleneckPlacemarks = segments
    .filter((s) => s.is_bottleneck)
    .map((s) => {
      const coords = survey.alignment_geojson.coordinates;
      const frac = Math.max(0, Math.min(1, ((s.start_km + s.end_km) / 2) / Math.max(0.001, survey.length_km)));
      const idx = Math.min(coords.length - 1, Math.floor(frac * (coords.length - 1)));
      const [lng, lat] = coords[idx];
      return `      <Placemark>
        <name>${escapeXml(`Bottleneck Ch ${s.start_km.toFixed(2)}–${s.end_km.toFixed(2)} km`)}</name>
        <styleUrl>#bottleneckPoint</styleUrl>
        <description>${escapeXml(`Carriageway width: ${s.carriageway_width_m.toFixed(2)} m (variation ${s.width_variation_m.toFixed(2)} m) · IRI: ${s.roughness_iri} m/km · Shoulder: ${s.shoulder_type}`)}</description>
        <ExtendedData>
          <Data name="start_km"><value>${escapeXml(s.start_km)}</value></Data>
          <Data name="end_km"><value>${escapeXml(s.end_km)}</value></Data>
          <Data name="carriageway_width_m"><value>${escapeXml(s.carriageway_width_m)}</value></Data>
          <Data name="width_variation_m"><value>${escapeXml(s.width_variation_m)}</value></Data>
          <Data name="roughness_iri"><value>${escapeXml(s.roughness_iri)}</value></Data>
        </ExtendedData>
        <Point><coordinates>${lng.toFixed(6)},${lat.toFixed(6)},0</coordinates></Point>
      </Placemark>`;
    })
    .join('\n');

  const defectPlacemarks = defects
    .map((d) => {
      const styleId =
        d.severity === 'critical' || d.severity === 'high'
          ? 'defectCritical'
          : 'defectModerate';
      return `      <Placemark>
        <name>${escapeXml(`${d.defect_type.replace(/_/g, ' ')} (${d.severity})`)}</name>
        <styleUrl>#${styleId}</styleUrl>
        <description>${escapeXml(
          `Ch ${d.chainage_km.toFixed(2)} km · ${d.length_cm}x${d.width_cm}x${d.depth_cm} cm (${d.area_sqm} m²) · Confidence ${Math.round(
            d.confidence * 100
          )}% · Verified: ${d.verified_by_engineer ? 'Yes' : 'Pending'} · Status: ${d.repair_status}`
        )}</description>
        <ExtendedData>
          <Data name="defect_type"><value>${escapeXml(d.defect_type)}</value></Data>
          <Data name="subtype"><value>${escapeXml(d.subtype)}</value></Data>
          <Data name="length_cm"><value>${escapeXml(d.length_cm)}</value></Data>
          <Data name="width_cm"><value>${escapeXml(d.width_cm)}</value></Data>
          <Data name="depth_cm"><value>${escapeXml(d.depth_cm)}</value></Data>
          <Data name="area_sqm"><value>${escapeXml(d.area_sqm)}</value></Data>
          <Data name="severity"><value>${escapeXml(d.severity)}</value></Data>
          <Data name="confidence"><value>${escapeXml(d.confidence)}</value></Data>
          <Data name="chainage_km"><value>${escapeXml(d.chainage_km)}</value></Data>
          <Data name="verified_by_engineer"><value>${escapeXml(d.verified_by_engineer)}</value></Data>
          <Data name="repair_status"><value>${escapeXml(d.repair_status)}</value></Data>
        </ExtendedData>
        <Point><coordinates>${d.lng.toFixed(6)},${d.lat.toFixed(6)},0</coordinates></Point>
      </Placemark>`;
    })
    .join('\n');

  const assetPlacemarks = assets
    .map(
      (a) => `      <Placemark>
        <name>${escapeXml(`${a.asset_type.replace(/_/g, ' ')} (${a.condition})`)}</name>
        <styleUrl>#assetPoint</styleUrl>
        <description>${escapeXml(
          `Ch ${a.chainage_km.toFixed(2)} km · Condition: ${a.condition} · Confidence ${Math.round(a.confidence * 100)}%${a.notes ? ` · ${a.notes}` : ''}`
        )}</description>
        <ExtendedData>
          <Data name="asset_type"><value>${escapeXml(a.asset_type)}</value></Data>
          <Data name="condition"><value>${escapeXml(a.condition)}</value></Data>
          <Data name="confidence"><value>${escapeXml(a.confidence)}</value></Data>
          <Data name="chainage_km"><value>${escapeXml(a.chainage_km)}</value></Data>
        </ExtendedData>
        <Point><coordinates>${a.lng.toFixed(6)},${a.lat.toFixed(6)},0</coordinates></Point>
      </Placemark>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(`${survey.road_code} — ${survey.road_name}`)}</name>
    <description>${escapeXml(
      `DRDA Kanniyakumari MotoSurvey Record · Block: ${survey.block_name} · ${survey.from_label} to ${survey.to_label} · Length: ${survey.length_km} km · PCI: ${survey.pci_score}/100`
    )}</description>
    <Style id="lineGood">
      <LineStyle><color>ff81b910</color><width>5</width></LineStyle>
    </Style>
    <Style id="lineModerate">
      <LineStyle><color>ff0b9ef5</color><width>5</width></LineStyle>
    </Style>
    <Style id="lineCritical">
      <LineStyle><color>ff4444ef</color><width>6</width></LineStyle>
    </Style>
    <Style id="defectCritical">
      <IconStyle><color>ff4444ef</color><scale>1.0</scale></IconStyle>
    </Style>
    <Style id="defectModerate">
      <IconStyle><color>ff0b9ef5</color><scale>0.9</scale></IconStyle>
    </Style>
    <Style id="bottleneckPoint">
      <IconStyle><color>ff157af7</color><scale>0.95</scale></IconStyle>
    </Style>
    <Style id="assetPoint">
      <IconStyle><color>ff6e760f</color><scale>0.85</scale></IconStyle>
    </Style>
    <Folder>
      <name>Road Alignment</name>
      <Placemark>
        <name>${escapeXml(`${survey.road_code} (${survey.from_label} → ${survey.to_label})`)}</name>
        <styleUrl>#${lineStyleId}</styleUrl>
        <description>${escapeXml(
          `Length: ${survey.length_km} km · Avg Width: ${survey.avg_width_m} m (min ${survey.min_width_m} / max ${survey.max_width_m} m) · PCI: ${survey.pci_score}/100 · Status: ${survey.status}`
        )}</description>
        <ExtendedData>
          <Data name="road_code"><value>${escapeXml(survey.road_code)}</value></Data>
          <Data name="block_name"><value>${escapeXml(survey.block_name)}</value></Data>
          <Data name="length_km"><value>${escapeXml(survey.length_km)}</value></Data>
          <Data name="pci_score"><value>${escapeXml(survey.pci_score)}</value></Data>
          <Data name="avg_width_m"><value>${escapeXml(survey.avg_width_m)}</value></Data>
        </ExtendedData>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>${coordStr}</coordinates>
        </LineString>
      </Placemark>
    </Folder>
    <Folder>
      <name>Width Bottlenecks (${segments.filter((s) => s.is_bottleneck).length})</name>
${bottleneckPlacemarks}
    </Folder>
    <Folder>
      <name>Surface Defects (${defects.length})</name>
${defectPlacemarks}
    </Folder>
    <Folder>
      <name>Roadside Assets (${assets.length})</name>
${assetPlacemarks}
    </Folder>
  </Document>
</kml>`;
}

export async function buildKmz(bundle: SurveyDetailBundle): Promise<Buffer> {
  const kml = buildKml22(bundle);
  const zip = new JSZip();
  zip.file('doc.kml', kml);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return buf;
}

export function buildCsv(bundle: SurveyDetailBundle): string {
  const { survey, defects, assets, segments } = bundle;
  const header = [
    'record_type',
    'road_code',
    'road_name',
    'block_name',
    'chainage_km',
    'category',
    'subtype_or_condition',
    'length_cm',
    'width_cm',
    'depth_cm',
    'area_sqm',
    'severity',
    'confidence',
    'lat',
    'lng',
    'carriageway_width_m',
    'is_bottleneck',
    'roughness_iri',
    'verified_by_engineer',
    'status_or_notes',
  ];

  const rows: string[] = [header.join(',')];

  // Summary row
  rows.push(
    [
      'SURVEY_SUMMARY',
      survey.road_code,
      survey.road_name,
      survey.block_name,
      `0.00-${survey.length_km.toFixed(2)}`,
      survey.status,
      `PCI ${survey.pci_score}`,
      '',
      '',
      '',
      '',
      getPciCategory(survey.pci_score),
      '',
      survey.start_lat,
      survey.start_lng,
      survey.avg_width_m,
      segments.some((s) => s.is_bottleneck) ? 'true' : 'false',
      '',
      survey.status === 'verified' ? 'true' : 'false',
      `${survey.from_label} -> ${survey.to_label}`,
    ]
      .map(escapeCsv)
      .join(',')
  );

  for (const s of segments) {
    rows.push(
      [
        'SEGMENT',
        survey.road_code,
        survey.road_name,
        survey.block_name,
        `${s.start_km.toFixed(2)}-${s.end_km.toFixed(2)}`,
        s.shoulder_type,
        `var ${s.width_variation_m}m`,
        '',
        '',
        '',
        '',
        s.is_bottleneck ? 'bottleneck' : 'normal',
        '',
        '',
        '',
        s.carriageway_width_m,
        s.is_bottleneck,
        s.roughness_iri,
        '',
        '',
      ]
        .map(escapeCsv)
        .join(',')
    );
  }

  for (const d of defects) {
    rows.push(
      [
        'DEFECT',
        survey.road_code,
        survey.road_name,
        survey.block_name,
        d.chainage_km.toFixed(3),
        d.defect_type,
        d.subtype,
        d.length_cm,
        d.width_cm,
        d.depth_cm,
        d.area_sqm,
        d.severity,
        d.confidence,
        d.lat,
        d.lng,
        '',
        '',
        '',
        d.verified_by_engineer,
        d.repair_status,
      ]
        .map(escapeCsv)
        .join(',')
    );
  }

  for (const a of assets) {
    rows.push(
      [
        'ASSET',
        survey.road_code,
        survey.road_name,
        survey.block_name,
        a.chainage_km.toFixed(3),
        a.asset_type,
        a.condition,
        '',
        '',
        '',
        '',
        '',
        a.confidence,
        a.lat,
        a.lng,
        '',
        '',
        '',
        '',
        a.notes || '',
      ]
        .map(escapeCsv)
        .join(',')
    );
  }

  return rows.join('\n');
}
