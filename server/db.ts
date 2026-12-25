import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AuditLog,
  BBox,
  ChainageSegment,
  DashboardSummary,
  Defect,
  GeoJsonLineString,
  RoadSurvey,
  RoadsideAsset,
  SurveyDetailBundle,
  SurveyMediaFile,
  SyncJob,
  User,
  UserRole,
} from '../src/shared/types.ts';
import { hashPassword } from './auth.ts';
import { bearingDeg, computeLineLengthKm, interpolateAlongLine } from './geo.ts';

function resolveSafeDbPath(): string {
  const raw = process.env.SQLITE_DB_PATH?.trim();
  const isValidPath =
    Boolean(raw) &&
    raw !== 'MY_SQLITE_DB_PATH' &&
    (raw!.includes('/') || raw!.includes('\\') || /\.(db|sqlite|sqlite3)$/i.test(raw!));
  const candidate = path.resolve(isValidPath ? raw! : './data/motosurvey.db');
  const parent = path.dirname(candidate);
  if (!fs.existsSync(parent)) {
    fs.mkdirSync(parent, { recursive: true });
  }
  return candidate;
}

const DB_PATH = resolveSafeDbPath();

export const db = new DatabaseSync(DB_PATH);

// Enable WAL & foreign keys
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('field_officer', 'ae_engineer', 'drda_admin')),
      block_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS road_surveys (
      id TEXT PRIMARY KEY,
      road_code TEXT UNIQUE NOT NULL,
      road_name TEXT NOT NULL,
      block_name TEXT NOT NULL,
      from_label TEXT NOT NULL,
      to_label TEXT NOT NULL,
      start_lat REAL NOT NULL,
      start_lng REAL NOT NULL,
      end_lat REAL NOT NULL,
      end_lng REAL NOT NULL,
      alignment_geojson TEXT NOT NULL,
      length_km REAL NOT NULL,
      bearing_deg REAL NOT NULL,
      avg_speed_kmh REAL NOT NULL,
      avg_width_m REAL NOT NULL,
      min_width_m REAL NOT NULL,
      max_width_m REAL NOT NULL,
      pci_score INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft', 'processing', 'completed', 'verified')),
      camera_height_m REAL NOT NULL DEFAULT 1.25,
      lane_ref_m REAL NOT NULL DEFAULT 3.75,
      analysis_mode TEXT,
      created_by TEXT NOT NULL,
      verified_by TEXT,
      verified_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chainage_segments (
      id TEXT PRIMARY KEY,
      survey_id TEXT NOT NULL REFERENCES road_surveys(id) ON DELETE CASCADE,
      start_km REAL NOT NULL,
      end_km REAL NOT NULL,
      carriageway_width_m REAL NOT NULL,
      shoulder_type TEXT NOT NULL,
      width_variation_m REAL NOT NULL,
      is_bottleneck INTEGER NOT NULL DEFAULT 0,
      roughness_iri REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS defects (
      id TEXT PRIMARY KEY,
      survey_id TEXT NOT NULL REFERENCES road_surveys(id) ON DELETE CASCADE,
      defect_type TEXT NOT NULL,
      subtype TEXT NOT NULL,
      length_cm REAL NOT NULL,
      width_cm REAL NOT NULL,
      depth_cm REAL NOT NULL,
      area_sqm REAL NOT NULL,
      severity TEXT NOT NULL,
      confidence REAL NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      chainage_km REAL NOT NULL,
      frame_url TEXT,
      bbox_json TEXT,
      verified_by_engineer INTEGER NOT NULL DEFAULT 0,
      repair_status TEXT NOT NULL DEFAULT 'open',
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roadside_assets (
      id TEXT PRIMARY KEY,
      survey_id TEXT NOT NULL REFERENCES road_surveys(id) ON DELETE CASCADE,
      asset_type TEXT NOT NULL,
      condition TEXT NOT NULL,
      confidence REAL NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      chainage_km REAL NOT NULL,
      photo_url TEXT,
      bbox_json TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS telemetry_points (
      id TEXT PRIMARY KEY,
      survey_id TEXT NOT NULL REFERENCES road_surveys(id) ON DELETE CASCADE,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      timestamp INTEGER NOT NULL,
      speed_kmh REAL NOT NULL,
      accel_z REAL NOT NULL,
      estimated_width_m REAL
    );

    CREATE TABLE IF NOT EXISTS media_files (
      id TEXT PRIMARY KEY,
      survey_id TEXT NOT NULL REFERENCES road_surveys(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      url TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      lat REAL,
      lng REAL,
      chainage_km REAL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_jobs (
      id TEXT PRIMARY KEY,
      survey_id TEXT NOT NULL REFERENCES road_surveys(id) ON DELETE CASCADE,
      job_type TEXT NOT NULL,
      status TEXT NOT NULL,
      retries INTEGER NOT NULL DEFAULT 0,
      detail TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      action TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_segments_survey ON chainage_segments(survey_id);
    CREATE INDEX IF NOT EXISTS idx_defects_survey ON defects(survey_id);
    CREATE INDEX IF NOT EXISTS idx_assets_survey ON roadside_assets(survey_id);
    CREATE INDEX IF NOT EXISTS idx_telemetry_survey ON telemetry_points(survey_id);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);
  `);
}

// Generated documentary field images saved in /src/assets/images/
const IMG_POTHOLE = '/src/assets/images/survey_pothole_road_1798187507084.jpg';
const IMG_CRACK = '/src/assets/images/survey_alligator_crack_1798187508625.jpg';
const IMG_WATER = '/src/assets/images/survey_waterlogging_drain_1798187508212.jpg';
const IMG_ASSETS = '/src/assets/images/survey_bus_stop_asset_1798187509984.jpg';
const IMG_GOOD = '/src/assets/images/survey_good_corridor_1798187508397.jpg';

export function seedDatabase(forceReset = false): void {
  if (forceReset) {
    db.exec(`
      DELETE FROM audit_logs;
      DELETE FROM sync_jobs;
      DELETE FROM media_files;
      DELETE FROM telemetry_points;
      DELETE FROM roadside_assets;
      DELETE FROM defects;
      DELETE FROM chainage_segments;
      DELETE FROM road_surveys;
      DELETE FROM users;
    `);
  }

  const userCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  if (userCountRow.cnt > 0 && !forceReset) return;

  const now = new Date().toISOString();
  const demoPass = process.env.DEMO_SEED_PASSWORD || 'Drda@2026';

  const insertUser = db.prepare(`
    INSERT OR IGNORE INTO users (id, email, password_hash, full_name, role, block_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const fieldId = 'usr_field_01';
  const aeId = 'usr_ae_01';
  const adminId = 'usr_admin_01';

  insertUser.run(
    fieldId,
    'field.kk@drda.tn.gov.in',
    hashPassword(demoPass),
    'S. Aravind Kumar',
    'field_officer',
    'Agastheeswaram',
    now
  );
  insertUser.run(
    aeId,
    'ae.roads@drda.tn.gov.in',
    hashPassword(demoPass),
    'Er. M. Kavitha Devi',
    'ae_engineer',
    'Kalkulam',
    now
  );
  insertUser.run(
    adminId,
    'pd.drda@drda.tn.gov.in',
    hashPassword(demoPass),
    'Dr. R. Karthikeyan, IAS',
    'drda_admin',
    'Kanniyakumari District',
    now
  );

  interface SeedSurveyInput {
    id: string;
    road_code: string;
    road_name: string;
    block_name: string;
    from_label: string;
    to_label: string;
    coords: [number, number][]; // [lng, lat]
    avg_speed_kmh: number;
    pci_score: number;
    status: 'completed' | 'verified';
    widths: number[];
    shoulders: Array<'paved' | 'gravel' | 'earthen' | 'drain_adjacent'>;
    iris: number[];
    hero: string;
    daysAgo: number;
    defects: Array<{
      frac: number;
      defect_type: string;
      subtype: string;
      length_cm: number;
      width_cm: number;
      depth_cm: number;
      severity: string;
      confidence: number;
      frame_url: string;
      bbox: BBox;
      verified: boolean;
      repair_status: string;
      notes: string;
    }>;
    assets: Array<{
      frac: number;
      asset_type: string;
      condition: string;
      confidence: number;
      photo_url: string;
      bbox: BBox | null;
      notes: string;
    }>;
  }

  const seedSurveys: SeedSurveyInput[] = [
    {
      id: 'srv_ngl_01',
      road_code: 'KK-AG-014',
      road_name: 'Nagercoil Putheri — Parvathipuram Link Road',
      block_name: 'Agastheeswaram',
      from_label: 'Putheri Junction',
      to_label: 'Parvathipuram Tank Bund',
      coords: [
        [77.4202, 8.1945],
        [77.4234, 8.1931],
        [77.4268, 8.1912],
        [77.4301, 8.1894],
        [77.4335, 8.1872],
        [77.4368, 8.1856],
      ],
      avg_speed_kmh: 26.4,
      pci_score: 36,
      status: 'completed',
      widths: [3.85, 3.62, 2.94, 3.12, 3.78, 3.82],
      shoulders: ['gravel', 'earthen', 'earthen', 'drain_adjacent', 'gravel', 'paved'],
      iris: [4.2, 5.4, 7.8, 6.9, 4.9, 4.1],
      hero: IMG_POTHOLE,
      daysAgo: 2,
      defects: [
        {
          frac: 0.18,
          defect_type: 'pothole',
          subtype: 'deep_bowl',
          length_cm: 94,
          width_cm: 76,
          depth_cm: 9.8,
          severity: 'critical',
          confidence: 0.94,
          frame_url: IMG_POTHOLE,
          bbox: { x: 0.34, y: 0.69, w: 0.32, h: 0.25 },
          verified: false,
          repair_status: 'open',
          notes: 'Exposed WBM aggregate with standing seepage; priority cold-mix patch recommended.',
        },
        {
          frac: 0.44,
          defect_type: 'crack',
          subtype: 'alligator',
          length_cm: 185,
          width_cm: 112,
          depth_cm: 2.8,
          severity: 'high',
          confidence: 0.89,
          frame_url: IMG_CRACK,
          bbox: { x: 0.26, y: 0.45, w: 0.35, h: 0.50 },
          verified: true,
          repair_status: 'scheduled',
          notes: 'Heavy fatigue network along outer wheel path near milk co-op turn.',
        },
        {
          frac: 0.56,
          defect_type: 'edge_failure',
          subtype: 'shoulder_drop',
          length_cm: 240,
          width_cm: 48,
          depth_cm: 7.5,
          severity: 'high',
          confidence: 0.86,
          frame_url: IMG_CRACK,
          bbox: { x: 0.31, y: 0.40, w: 0.16, h: 0.28 },
          verified: false,
          repair_status: 'open',
          notes: 'Left carriageway edge broken where red earth shoulder scoured by runoff.',
        },
        {
          frac: 0.78,
          defect_type: 'waterlogging',
          subtype: 'surface_pool',
          length_cm: 310,
          width_cm: 140,
          depth_cm: 5.4,
          severity: 'critical',
          confidence: 0.91,
          frame_url: IMG_WATER,
          bbox: { x: 0.28, y: 0.55, w: 0.27, h: 0.43 },
          verified: false,
          repair_status: 'open',
          notes: 'Silt-choked outlet into roadside drain keeps pooling water post-shower.',
        },
      ],
      assets: [
        {
          frac: 0.12,
          asset_type: 'bus_stop',
          condition: 'fair',
          confidence: 0.92,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.28, y: 0.31, w: 0.31, h: 0.44 },
          notes: 'Concrete rural shelter; peeling fascia paint, seating slab intact.',
        },
        {
          frac: 0.15,
          asset_type: 'streetlight',
          condition: 'good',
          confidence: 0.95,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.18, y: 0.05, w: 0.16, h: 0.78 },
          notes: 'Solar LED pole functional near shelter entry.',
        },
        {
          frac: 0.75,
          asset_type: 'drain',
          condition: 'poor',
          confidence: 0.87,
          photo_url: IMG_WATER,
          bbox: { x: 0.08, y: 0.44, w: 0.28, h: 0.42 },
          notes: 'Open concrete stormwater drain requires desilting for 120 m stretch.',
        },
      ],
    },
    {
      id: 'srv_thk_02',
      road_code: 'KK-KL-028',
      road_name: 'Thuckalay — Kumaracoil Temple Approach Road',
      block_name: 'Kalkulam',
      from_label: 'Thuckalay Bus Stand',
      to_label: 'Kumaracoil Foothills',
      coords: [
        [77.3168, 8.2452],
        [77.3198, 8.2491],
        [77.3229, 8.2528],
        [77.3264, 8.2564],
        [77.3292, 8.2597],
        [77.3318, 8.2625],
      ],
      avg_speed_kmh: 28.9,
      pci_score: 58,
      status: 'verified',
      widths: [4.25, 4.18, 4.05, 3.22, 4.12, 4.20],
      shoulders: ['paved', 'gravel', 'drain_adjacent', 'earthen', 'gravel', 'paved'],
      iris: [3.2, 3.6, 4.1, 5.8, 3.7, 3.1],
      hero: IMG_CRACK,
      daysAgo: 5,
      defects: [
        {
          frac: 0.32,
          defect_type: 'crack',
          subtype: 'longitudinal',
          length_cm: 220,
          width_cm: 36,
          depth_cm: 1.9,
          severity: 'moderate',
          confidence: 0.88,
          frame_url: IMG_CRACK,
          bbox: { x: 0.26, y: 0.45, w: 0.35, h: 0.50 },
          verified: true,
          repair_status: 'scheduled',
          notes: 'Wheel-track seam crack requiring slurry seal treatment.',
        },
        {
          frac: 0.58,
          defect_type: 'pothole',
          subtype: 'raveling',
          length_cm: 62,
          width_cm: 48,
          depth_cm: 5.5,
          severity: 'high',
          confidence: 0.90,
          frame_url: IMG_POTHOLE,
          bbox: { x: 0.34, y: 0.69, w: 0.32, h: 0.25 },
          verified: true,
          repair_status: 'in_progress',
          notes: 'Narrow culvert transition pothole flagged as commuter hazard.',
        },
        {
          frac: 0.82,
          defect_type: 'other_damage',
          subtype: 'patching',
          length_cm: 130,
          width_cm: 88,
          depth_cm: 1.4,
          severity: 'low',
          confidence: 0.79,
          frame_url: IMG_CRACK,
          bbox: { x: 0.31, y: 0.40, w: 0.16, h: 0.28 },
          verified: true,
          repair_status: 'resolved',
          notes: 'Previous utility trench settlement patched satisfactorily.',
        },
      ],
      assets: [
        {
          frac: 0.22,
          asset_type: 'bus_stop',
          condition: 'good',
          confidence: 0.94,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.28, y: 0.31, w: 0.31, h: 0.44 },
          notes: 'Freshly painted passenger shelter with bench.',
        },
        {
          frac: 0.55,
          asset_type: 'culvert',
          condition: 'fair',
          confidence: 0.89,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.29, y: 0.66, w: 0.08, h: 0.19 },
          notes: 'Box culvert 14/200; marker stone legible, headwall minor spalling.',
        },
        {
          frac: 0.74,
          asset_type: 'signboard',
          condition: 'good',
          confidence: 0.86,
          photo_url: IMG_GOOD,
          bbox: null,
          notes: 'Reflective school-zone warning signboard clean and upright.',
        },
      ],
    },
    {
      id: 'srv_bhp_03',
      road_code: 'KK-TV-009',
      road_name: 'Boothapandi — Derisanamcope Paddy Corridor',
      block_name: 'Thovalai',
      from_label: 'Boothapandi Bridge',
      to_label: 'Derisanamcope Panchayat',
      coords: [
        [77.4488, 8.2621],
        [77.4525, 8.2662],
        [77.4559, 8.2704],
        [77.4596, 8.2742],
        [77.4631, 8.2785],
        [77.4664, 8.2821],
      ],
      avg_speed_kmh: 34.2,
      pci_score: 86,
      status: 'verified',
      widths: [4.55, 4.58, 4.50, 4.46, 4.52, 4.54],
      shoulders: ['paved', 'paved', 'gravel', 'paved', 'paved', 'paved'],
      iris: [2.1, 2.3, 2.2, 2.5, 2.0, 2.1],
      hero: IMG_GOOD,
      daysAgo: 8,
      defects: [
        {
          frac: 0.49,
          defect_type: 'crack',
          subtype: 'transverse',
          length_cm: 115,
          width_cm: 12,
          depth_cm: 0.9,
          severity: 'low',
          confidence: 0.82,
          frame_url: IMG_GOOD,
          bbox: { x: 0.42, y: 0.68, w: 0.19, h: 0.08 },
          verified: true,
          repair_status: 'open',
          notes: 'Minor thermal hairline crack across smooth resurfaced lane.',
        },
      ],
      assets: [
        {
          frac: 0.19,
          asset_type: 'streetlight',
          condition: 'good',
          confidence: 0.93,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.18, y: 0.05, w: 0.16, h: 0.78 },
          notes: 'Solar LED streetlamp in good operational condition.',
        },
        {
          frac: 0.62,
          asset_type: 'culvert',
          condition: 'good',
          confidence: 0.91,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.29, y: 0.66, w: 0.08, h: 0.19 },
          notes: 'Clear irrigation cross-drainage pipe culvert.',
        },
      ],
    },
    {
      id: 'srv_kzt_04',
      road_code: 'KK-MC-041',
      road_name: 'Kuzhithurai — Marthandam Canal Service Road',
      block_name: 'Melpuram',
      from_label: 'Kuzhithurai Market',
      to_label: 'Pacode Canal Weir',
      coords: [
        [77.2112, 8.3168],
        [77.2156, 8.3151],
        [77.2202, 8.3132],
        [77.2248, 8.3118],
        [77.2291, 8.3101],
        [77.2335, 8.3084],
      ],
      avg_speed_kmh: 22.8,
      pci_score: 49,
      status: 'completed',
      widths: [3.65, 3.55, 2.75, 2.88, 3.60, 3.62],
      shoulders: ['drain_adjacent', 'drain_adjacent', 'earthen', 'drain_adjacent', 'gravel', 'gravel'],
      iris: [4.6, 5.1, 6.7, 6.3, 4.4, 4.2],
      hero: IMG_WATER,
      daysAgo: 3,
      defects: [
        {
          frac: 0.29,
          defect_type: 'waterlogging',
          subtype: 'surface_pool',
          length_cm: 290,
          width_cm: 125,
          depth_cm: 4.8,
          severity: 'high',
          confidence: 0.93,
          frame_url: IMG_WATER,
          bbox: { x: 0.28, y: 0.55, w: 0.27, h: 0.43 },
          verified: false,
          repair_status: 'open',
          notes: 'Persistent rain stagnation beside blocked side drain.',
        },
        {
          frac: 0.51,
          defect_type: 'edge_failure',
          subtype: 'shoulder_drop',
          length_cm: 195,
          width_cm: 44,
          depth_cm: 6.2,
          severity: 'moderate',
          confidence: 0.85,
          frame_url: IMG_CRACK,
          bbox: { x: 0.31, y: 0.40, w: 0.16, h: 0.28 },
          verified: false,
          repair_status: 'open',
          notes: 'Narrow bottleneck along canal bank causing two-wheeler edge drops.',
        },
        {
          frac: 0.72,
          defect_type: 'pothole',
          subtype: 'deep_bowl',
          length_cm: 72,
          width_cm: 64,
          depth_cm: 7.4,
          severity: 'high',
          confidence: 0.91,
          frame_url: IMG_POTHOLE,
          bbox: { x: 0.34, y: 0.69, w: 0.32, h: 0.25 },
          verified: false,
          repair_status: 'scheduled',
          notes: 'Sub-base washout adjacent to weir approach.',
        },
      ],
      assets: [
        {
          frac: 0.26,
          asset_type: 'drain',
          condition: 'damaged',
          confidence: 0.90,
          photo_url: IMG_WATER,
          bbox: { x: 0.08, y: 0.44, w: 0.28, h: 0.42 },
          notes: 'Concrete drain wall cracked and vegetation-overgrown for 60 m.',
        },
        {
          frac: 0.68,
          asset_type: 'signboard',
          condition: 'poor',
          confidence: 0.81,
          photo_url: IMG_ASSETS,
          bbox: null,
          notes: 'Faded Panchayat road code board needs replacement.',
        },
      ],
    },
    {
      id: 'srv_clh_05',
      road_code: 'KK-KR-019',
      road_name: 'Colachel Harbour — Mandaikadu Coastal Feeder',
      block_name: 'Kurunthencode',
      from_label: 'Colachel Harbour Gate',
      to_label: 'Mandaikadu Junction',
      coords: [
        [77.2564, 8.1742],
        [77.2602, 8.1725],
        [77.2644, 8.1704],
        [77.2688, 8.1686],
        [77.2725, 8.1671],
        [77.2768, 8.1654],
      ],
      avg_speed_kmh: 30.6,
      pci_score: 71,
      status: 'verified',
      widths: [4.15, 4.10, 3.92, 4.08, 4.14, 4.18],
      shoulders: ['paved', 'gravel', 'gravel', 'paved', 'paved', 'gravel'],
      iris: [2.8, 3.1, 3.5, 2.9, 2.6, 2.7],
      hero: IMG_ASSETS,
      daysAgo: 6,
      defects: [
        {
          frac: 0.37,
          defect_type: 'pothole',
          subtype: 'raveling',
          length_cm: 54,
          width_cm: 42,
          depth_cm: 4.1,
          severity: 'moderate',
          confidence: 0.87,
          frame_url: IMG_POTHOLE,
          bbox: { x: 0.34, y: 0.69, w: 0.32, h: 0.25 },
          verified: true,
          repair_status: 'scheduled',
          notes: 'Salt-spray surface raveling near coastal fish market turn.',
        },
        {
          frac: 0.64,
          defect_type: 'edge_failure',
          subtype: 'shoulder_drop',
          length_cm: 118,
          width_cm: 32,
          depth_cm: 3.8,
          severity: 'moderate',
          confidence: 0.83,
          frame_url: IMG_CRACK,
          bbox: { x: 0.31, y: 0.40, w: 0.16, h: 0.28 },
          verified: true,
          repair_status: 'open',
          notes: 'Minor sandy shoulder drop-off along straight coastal segment.',
        },
      ],
      assets: [
        {
          frac: 0.25,
          asset_type: 'bus_stop',
          condition: 'good',
          confidence: 0.93,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.28, y: 0.31, w: 0.31, h: 0.44 },
          notes: 'Harbour feeder bus shelter with intact roofing.',
        },
        {
          frac: 0.28,
          asset_type: 'streetlight',
          condition: 'damaged',
          confidence: 0.84,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.18, y: 0.05, w: 0.16, h: 0.78 },
          notes: 'Corroded Luminaire bracket requires coastal-grade fixture.',
        },
        {
          frac: 0.77,
          asset_type: 'culvert',
          condition: 'good',
          confidence: 0.88,
          photo_url: IMG_ASSETS,
          bbox: { x: 0.29, y: 0.66, w: 0.08, h: 0.19 },
          notes: 'Cross-drainage slab culvert structurally sound.',
        },
      ],
    },
  ];

  const insertSurvey = db.prepare(`
    INSERT INTO road_surveys (
      id, road_code, road_name, block_name, from_label, to_label,
      start_lat, start_lng, end_lat, end_lng, alignment_geojson,
      length_km, bearing_deg, avg_speed_kmh, avg_width_m, min_width_m, max_width_m,
      pci_score, status, camera_height_m, lane_ref_m, analysis_mode,
      created_by, verified_by, verified_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertSeg = db.prepare(`
    INSERT INTO chainage_segments (
      id, survey_id, start_km, end_km, carriageway_width_m, shoulder_type,
      width_variation_m, is_bottleneck, roughness_iri
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertDefect = db.prepare(`
    INSERT INTO defects (
      id, survey_id, defect_type, subtype, length_cm, width_cm, depth_cm, area_sqm,
      severity, confidence, lat, lng, chainage_km, frame_url, bbox_json,
      verified_by_engineer, repair_status, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertAsset = db.prepare(`
    INSERT INTO roadside_assets (
      id, survey_id, asset_type, condition, confidence, lat, lng, chainage_km,
      photo_url, bbox_json, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMedia = db.prepare(`
    INSERT INTO media_files (
      id, survey_id, filename, mime_type, url, size_bytes, lat, lng, chainage_km, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertJob = db.prepare(`
    INSERT INTO sync_jobs (id, survey_id, job_type, status, retries, detail, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_name, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const s of seedSurveys) {
    const lengthKm = computeLineLengthKm(s.coords);
    const start = s.coords[0];
    const end = s.coords[s.coords.length - 1];
    const brg = Number(bearingDeg(start[1], start[0], end[1], end[0]).toFixed(1));
    const avgW = Number((s.widths.reduce((a, b) => a + b, 0) / s.widths.length).toFixed(2));
    const minW = Math.min(...s.widths);
    const maxW = Math.max(...s.widths);
    const createdAt = new Date(Date.now() - s.daysAgo * 86400000).toISOString();
    const verifiedAt = s.status === 'verified' ? new Date(Date.now() - (s.daysAgo - 1) * 86400000).toISOString() : null;

    insertSurvey.run(
      s.id,
      s.road_code,
      s.road_name,
      s.block_name,
      s.from_label,
      s.to_label,
      start[1],
      start[0],
      end[1],
      end[0],
      JSON.stringify({ type: 'LineString', coordinates: s.coords }),
      lengthKm,
      brg,
      s.avg_speed_kmh,
      avgW,
      minW,
      maxW,
      s.pci_score,
      s.status,
      1.25,
      3.75,
      'gemini_vision',
      fieldId,
      s.status === 'verified' ? aeId : null,
      verifiedAt,
      createdAt
    );

    const segLen = lengthKm / s.widths.length;
    s.widths.forEach((w, idx) => {
      const variation = Number((w - avgW).toFixed(2));
      const isBottleneck = Math.abs(variation) >= 0.45 || w < 3.25 ? 1 : 0;
      insertSeg.run(
        `${s.id}_seg_${idx + 1}`,
        s.id,
        Number((idx * segLen).toFixed(3)),
        Number(((idx + 1) * segLen).toFixed(3)),
        w,
        s.shoulders[idx],
        variation,
        isBottleneck,
        s.iris[idx]
      );
    });

    s.defects.forEach((d, idx) => {
      const [lng, lat] = interpolateAlongLine(s.coords, d.frac);
      const areaSqm = Number((((d.length_cm / 100) * (d.width_cm / 100)) * 0.82).toFixed(3));
      insertDefect.run(
        `${s.id}_def_${idx + 1}`,
        s.id,
        d.defect_type,
        d.subtype,
        d.length_cm,
        d.width_cm,
        d.depth_cm,
        areaSqm,
        d.severity,
        d.confidence,
        lat,
        lng,
        Number((d.frac * lengthKm).toFixed(3)),
        d.frame_url,
        JSON.stringify(d.bbox),
        d.verified ? 1 : 0,
        d.repair_status,
        d.notes,
        createdAt
      );
    });

    s.assets.forEach((a, idx) => {
      const [lng, lat] = interpolateAlongLine(s.coords, a.frac);
      insertAsset.run(
        `${s.id}_ast_${idx + 1}`,
        s.id,
        a.asset_type,
        a.condition,
        a.confidence,
        lat,
        lng,
        Number((a.frac * lengthKm).toFixed(3)),
        a.photo_url,
        a.bbox ? JSON.stringify(a.bbox) : null,
        a.notes,
        createdAt
      );
    });

    insertMedia.run(
      `${s.id}_med_1`,
      s.id,
      `${s.road_code.toLowerCase()}_hero_frame.jpg`,
      'image/jpeg',
      s.hero,
      248520,
      start[1],
      start[0],
      0.22,
      createdAt
    );

    insertJob.run(
      `${s.id}_job_1`,
      s.id,
      'cv_analysis',
      'completed',
      0,
      `Extracted ${s.defects.length} defects and ${s.assets.length} roadside assets.`,
      createdAt,
      createdAt
    );

    if (s.status === 'verified' && verifiedAt) {
      insertAudit.run(
        uid('aud'),
        aeId,
        'Er. M. Kavitha Devi',
        'ae_engineer',
        'road_survey',
        s.id,
        'verify_survey',
        JSON.stringify({ status: 'completed' }),
        JSON.stringify({ status: 'verified' }),
        verifiedAt
      );
    }
  }
}

export function mapSurveyRow(row: Record<string, unknown>): RoadSurvey {
  return {
    id: String(row.id),
    road_code: String(row.road_code),
    road_name: String(row.road_name),
    block_name: String(row.block_name),
    from_label: String(row.from_label),
    to_label: String(row.to_label),
    start_lat: Number(row.start_lat),
    start_lng: Number(row.start_lng),
    end_lat: Number(row.end_lat),
    end_lng: Number(row.end_lng),
    alignment_geojson: JSON.parse(String(row.alignment_geojson)) as GeoJsonLineString,
    length_km: Number(row.length_km),
    bearing_deg: Number(row.bearing_deg),
    avg_speed_kmh: Number(row.avg_speed_kmh),
    avg_width_m: Number(row.avg_width_m),
    min_width_m: Number(row.min_width_m),
    max_width_m: Number(row.max_width_m),
    pci_score: Number(row.pci_score),
    status: String(row.status) as RoadSurvey['status'],
    camera_height_m: Number(row.camera_height_m ?? 1.25),
    lane_ref_m: Number(row.lane_ref_m ?? 3.75),
    analysis_mode: row.analysis_mode ? String(row.analysis_mode) : null,
    created_by: String(row.created_by),
    verified_by: row.verified_by ? String(row.verified_by) : null,
    verified_at: row.verified_at ? String(row.verified_at) : null,
    created_at: String(row.created_at),
    defect_count: row.defect_count != null ? Number(row.defect_count) : undefined,
    asset_count: row.asset_count != null ? Number(row.asset_count) : undefined,
    bottleneck_count: row.bottleneck_count != null ? Number(row.bottleneck_count) : undefined,
    verified_defect_count: row.verified_defect_count != null ? Number(row.verified_defect_count) : undefined,
    hero_frame_url: row.hero_frame_url ? String(row.hero_frame_url) : null,
  };
}

export function mapDefectRow(row: Record<string, unknown>): Defect {
  return {
    id: String(row.id),
    survey_id: String(row.survey_id),
    defect_type: String(row.defect_type) as Defect['defect_type'],
    subtype: String(row.subtype),
    length_cm: Number(row.length_cm),
    width_cm: Number(row.width_cm),
    depth_cm: Number(row.depth_cm),
    area_sqm: Number(row.area_sqm),
    severity: String(row.severity) as Defect['severity'],
    confidence: Number(row.confidence),
    lat: Number(row.lat),
    lng: Number(row.lng),
    chainage_km: Number(row.chainage_km),
    frame_url: row.frame_url ? String(row.frame_url) : null,
    bbox_json: row.bbox_json ? (JSON.parse(String(row.bbox_json)) as BBox) : null,
    verified_by_engineer: Boolean(row.verified_by_engineer),
    repair_status: String(row.repair_status) as Defect['repair_status'],
    notes: row.notes ? String(row.notes) : null,
    road_code: row.road_code ? String(row.road_code) : undefined,
    road_name: row.road_name ? String(row.road_name) : undefined,
    block_name: row.block_name ? String(row.block_name) : undefined,
    created_at: String(row.created_at),
  };
}

export function mapAssetRow(row: Record<string, unknown>): RoadsideAsset {
  return {
    id: String(row.id),
    survey_id: String(row.survey_id),
    asset_type: String(row.asset_type) as RoadsideAsset['asset_type'],
    condition: String(row.condition) as RoadsideAsset['condition'],
    confidence: Number(row.confidence),
    lat: Number(row.lat),
    lng: Number(row.lng),
    chainage_km: Number(row.chainage_km),
    photo_url: row.photo_url ? String(row.photo_url) : null,
    bbox_json: row.bbox_json ? (JSON.parse(String(row.bbox_json)) as BBox) : null,
    notes: row.notes ? String(row.notes) : null,
    road_code: row.road_code ? String(row.road_code) : undefined,
    road_name: row.road_name ? String(row.road_name) : undefined,
    block_name: row.block_name ? String(row.block_name) : undefined,
    created_at: String(row.created_at),
  };
}

export function getSurveyDetailBundle(surveyId: string): SurveyDetailBundle | null {
  const row = db
    .prepare(
      `SELECT s.*,
        (SELECT COUNT(*) FROM defects d WHERE d.survey_id = s.id) AS defect_count,
        (SELECT COUNT(*) FROM defects d WHERE d.survey_id = s.id AND d.verified_by_engineer = 1) AS verified_defect_count,
        (SELECT COUNT(*) FROM roadside_assets a WHERE a.survey_id = s.id) AS asset_count,
        (SELECT COUNT(*) FROM chainage_segments c WHERE c.survey_id = s.id AND c.is_bottleneck = 1) AS bottleneck_count,
        (SELECT m.url FROM media_files m WHERE m.survey_id = s.id ORDER BY m.created_at ASC LIMIT 1) AS hero_frame_url
       FROM road_surveys s
       WHERE s.id = ?`
    )
    .get(surveyId) as Record<string, unknown> | undefined;

  if (!row) return null;

  const segments = (
    db
      .prepare('SELECT * FROM chainage_segments WHERE survey_id = ? ORDER BY start_km ASC')
      .all(surveyId) as Record<string, unknown>[]
  ).map((r) => ({
    id: String(r.id),
    survey_id: String(r.survey_id),
    start_km: Number(r.start_km),
    end_km: Number(r.end_km),
    carriageway_width_m: Number(r.carriageway_width_m),
    shoulder_type: String(r.shoulder_type) as ChainageSegment['shoulder_type'],
    width_variation_m: Number(r.width_variation_m),
    is_bottleneck: Boolean(r.is_bottleneck),
    roughness_iri: Number(r.roughness_iri),
  }));

  const defects = (
    db
      .prepare('SELECT * FROM defects WHERE survey_id = ? ORDER BY chainage_km ASC')
      .all(surveyId) as Record<string, unknown>[]
  ).map(mapDefectRow);

  const assets = (
    db
      .prepare('SELECT * FROM roadside_assets WHERE survey_id = ? ORDER BY chainage_km ASC')
      .all(surveyId) as Record<string, unknown>[]
  ).map(mapAssetRow);

  const media = (
    db
      .prepare('SELECT * FROM media_files WHERE survey_id = ? ORDER BY created_at DESC')
      .all(surveyId) as Record<string, unknown>[]
  ).map((r) => ({
    id: String(r.id),
    survey_id: String(r.survey_id),
    filename: String(r.filename),
    mime_type: String(r.mime_type),
    url: String(r.url),
    size_bytes: Number(r.size_bytes),
    lat: r.lat != null ? Number(r.lat) : null,
    lng: r.lng != null ? Number(r.lng) : null,
    chainage_km: r.chainage_km != null ? Number(r.chainage_km) : null,
    created_at: String(r.created_at),
  })) as SurveyMediaFile[];

  const jobs = (
    db
      .prepare('SELECT * FROM sync_jobs WHERE survey_id = ? ORDER BY created_at DESC')
      .all(surveyId) as Record<string, unknown>[]
  ).map((r) => ({
    id: String(r.id),
    survey_id: String(r.survey_id),
    job_type: String(r.job_type) as SyncJob['job_type'],
    status: String(r.status) as SyncJob['status'],
    retries: Number(r.retries),
    detail: r.detail ? String(r.detail) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  }));

  const auditLogs = (
    db
      .prepare(
        `SELECT * FROM audit_logs
         WHERE (entity_type = 'road_survey' AND entity_id = ?)
            OR entity_id IN (SELECT id FROM defects WHERE survey_id = ?)
            OR entity_id IN (SELECT id FROM roadside_assets WHERE survey_id = ?)
         ORDER BY created_at DESC LIMIT 30`
      )
      .all(surveyId, surveyId, surveyId) as Record<string, unknown>[]
  ).map((r) => ({
    id: String(r.id),
    actor_id: String(r.actor_id),
    actor_name: String(r.actor_name),
    actor_role: String(r.actor_role) as UserRole,
    entity_type: String(r.entity_type),
    entity_id: String(r.entity_id),
    action: String(r.action),
    before_json: r.before_json ? String(r.before_json) : null,
    after_json: r.after_json ? String(r.after_json) : null,
    created_at: String(r.created_at),
  })) as AuditLog[];

  return {
    survey: mapSurveyRow(row),
    segments,
    defects,
    assets,
    media,
    jobs,
    audit_logs: auditLogs,
  };
}

export function getPublicUserById(id: string): User | null {
  const r = db
    .prepare('SELECT id, email, full_name, role, block_name, created_at FROM users WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    id: String(r.id),
    email: String(r.email),
    full_name: String(r.full_name),
    role: String(r.role) as UserRole,
    block_name: String(r.block_name),
    created_at: String(r.created_at),
  };
}

export function recordAudit(
  actor: { id: string; full_name: string; role: UserRole },
  entityType: string,
  entityId: string,
  action: string,
  beforeObj: unknown,
  afterObj: unknown
): void {
  db.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_name, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    uid('aud'),
    actor.id,
    actor.full_name,
    actor.role,
    entityType,
    entityId,
    action,
    beforeObj != null ? JSON.stringify(beforeObj) : null,
    afterObj != null ? JSON.stringify(afterObj) : null,
    new Date().toISOString()
  );
}

export function getDashboardSummary(geminiConfigured: boolean): DashboardSummary {
  const surveyStats = db
    .prepare(
      `SELECT COUNT(*) AS total_surveys,
              SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END) AS verified_surveys,
              COALESCE(SUM(length_km), 0) AS total_length_km,
              COALESCE(AVG(pci_score), 0) AS avg_pci
       FROM road_surveys`
    )
    .get() as Record<string, unknown>;

  const defectStats = db
    .prepare(
      `SELECT COUNT(*) AS total_defects,
              SUM(CASE WHEN verified_by_engineer = 1 THEN 1 ELSE 0 END) AS verified_defects,
              SUM(CASE WHEN severity = 'critical' THEN 1 ELSE 0 END) AS critical_defects
       FROM defects`
    )
    .get() as Record<string, unknown>;

  const assetStats = db
    .prepare('SELECT COUNT(*) AS total_assets FROM roadside_assets')
    .get() as Record<string, unknown>;

  const bottleneckStats = db
    .prepare('SELECT COUNT(*) AS total_bottlenecks FROM chainage_segments WHERE is_bottleneck = 1')
    .get() as Record<string, unknown>;

  const defectBreakdown = (
    db
      .prepare('SELECT defect_type, COUNT(*) AS count FROM defects GROUP BY defect_type ORDER BY count DESC')
      .all() as Record<string, unknown>[]
  ).map((r) => ({ defect_type: String(r.defect_type), count: Number(r.count) }));

  const assetBreakdown = (
    db
      .prepare('SELECT asset_type, COUNT(*) AS count FROM roadside_assets GROUP BY asset_type ORDER BY count DESC')
      .all() as Record<string, unknown>[]
  ).map((r) => ({ asset_type: String(r.asset_type), count: Number(r.count) }));

  const blockSummary = (
    db
      .prepare(
        `SELECT block_name, COUNT(*) AS surveys, ROUND(SUM(length_km), 2) AS length_km, ROUND(AVG(pci_score), 0) AS avg_pci
         FROM road_surveys GROUP BY block_name ORDER BY avg_pci ASC`
      )
      .all() as Record<string, unknown>[]
  ).map((r) => ({
    block_name: String(r.block_name),
    surveys: Number(r.surveys),
    length_km: Number(r.length_km),
    avg_pci: Number(r.avg_pci),
  }));

  return {
    total_surveys: Number(surveyStats.total_surveys ?? 0),
    verified_surveys: Number(surveyStats.verified_surveys ?? 0),
    total_length_km: Number(Number(surveyStats.total_length_km ?? 0).toFixed(2)),
    avg_pci: Math.round(Number(surveyStats.avg_pci ?? 0)),
    total_defects: Number(defectStats.total_defects ?? 0),
    verified_defects: Number(defectStats.verified_defects ?? 0),
    critical_defects: Number(defectStats.critical_defects ?? 0),
    total_assets: Number(assetStats.total_assets ?? 0),
    total_bottlenecks: Number(bottleneckStats.total_bottlenecks ?? 0),
    gemini_configured: geminiConfigured,
    defect_breakdown: defectBreakdown,
    asset_breakdown: assetBreakdown,
    block_summary: blockSummary,
  };
}
