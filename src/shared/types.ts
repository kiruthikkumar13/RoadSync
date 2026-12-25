export type UserRole = 'field_officer' | 'ae_engineer' | 'drda_admin';

export type SurveyStatus = 'draft' | 'processing' | 'completed' | 'verified';

export type DefectType =
  | 'pothole'
  | 'crack'
  | 'edge_failure'
  | 'waterlogging'
  | 'other_damage';

export type DefectSubtype =
  | 'longitudinal'
  | 'transverse'
  | 'alligator'
  | 'deep_bowl'
  | 'raveling'
  | 'shoulder_drop'
  | 'surface_pool'
  | 'patching'
  | 'other';

export type Severity = 'low' | 'moderate' | 'high' | 'critical';

export type RepairStatus = 'open' | 'scheduled' | 'in_progress' | 'resolved' | 'rejected';

export type AssetType =
  | 'streetlight'
  | 'bus_stop'
  | 'culvert'
  | 'drain'
  | 'signboard';

export type AssetCondition = 'good' | 'fair' | 'poor' | 'damaged';

export interface BBox {
  x: number; // normalized 0..1 from left
  y: number; // normalized 0..1 from top
  w: number; // normalized 0..1 width
  h: number; // normalized 0..1 height
}

export interface GeoJsonLineString {
  type: 'LineString';
  coordinates: [number, number][]; // [lng, lat]
}

export interface User {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  block_name: string;
  created_at: string;
}

export interface RoadSurvey {
  id: string;
  road_code: string;
  road_name: string;
  block_name: string;
  from_label: string;
  to_label: string;
  start_lat: number;
  start_lng: number;
  end_lat: number;
  end_lng: number;
  alignment_geojson: GeoJsonLineString;
  length_km: number;
  bearing_deg: number;
  avg_speed_kmh: number;
  avg_width_m: number;
  min_width_m: number;
  max_width_m: number;
  pci_score: number;
  status: SurveyStatus;
  camera_height_m: number;
  lane_ref_m: number;
  analysis_mode: string | null;
  created_by: string;
  verified_by: string | null;
  verified_at: string | null;
  created_at: string;
  // Computed rollups returned in list/detail responses
  defect_count?: number;
  asset_count?: number;
  bottleneck_count?: number;
  verified_defect_count?: number;
  hero_frame_url?: string | null;
}

export interface ChainageSegment {
  id: string;
  survey_id: string;
  start_km: number;
  end_km: number;
  carriageway_width_m: number;
  shoulder_type: 'paved' | 'gravel' | 'earthen' | 'drain_adjacent';
  width_variation_m: number;
  is_bottleneck: boolean;
  roughness_iri: number;
}

export interface Defect {
  id: string;
  survey_id: string;
  defect_type: DefectType;
  subtype: string;
  length_cm: number;
  width_cm: number;
  depth_cm: number;
  area_sqm: number;
  severity: Severity;
  confidence: number;
  lat: number;
  lng: number;
  chainage_km: number;
  frame_url: string | null;
  bbox_json: BBox | null;
  verified_by_engineer: boolean;
  repair_status: RepairStatus;
  notes: string | null;
  road_code?: string;
  road_name?: string;
  block_name?: string;
  created_at: string;
}

export interface RoadsideAsset {
  id: string;
  survey_id: string;
  asset_type: AssetType;
  condition: AssetCondition;
  confidence: number;
  lat: number;
  lng: number;
  chainage_km: number;
  photo_url: string | null;
  bbox_json: BBox | null;
  notes: string | null;
  road_code?: string;
  road_name?: string;
  block_name?: string;
  created_at: string;
}

export interface TelemetryPoint {
  lat: number;
  lng: number;
  timestamp: number;
  speed_kmh: number;
  accel_z: number;
  estimated_width_m?: number;
}

export interface SyncJob {
  id: string;
  survey_id: string;
  job_type: 'telemetry_sync' | 'media_upload' | 'cv_analysis';
  status: 'queued' | 'running' | 'completed' | 'failed';
  retries: number;
  detail: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditLog {
  id: string;
  actor_id: string;
  actor_name: string;
  actor_role: UserRole;
  entity_type: string;
  entity_id: string;
  action: string;
  before_json: string | null;
  after_json: string | null;
  created_at: string;
}

export interface SurveyMediaFile {
  id: string;
  survey_id: string;
  filename: string;
  mime_type: string;
  url: string;
  size_bytes: number;
  lat: number | null;
  lng: number | null;
  chainage_km: number | null;
  created_at: string;
}

export interface SurveyDetailBundle {
  survey: RoadSurvey;
  segments: ChainageSegment[];
  defects: Defect[];
  assets: RoadsideAsset[];
  media: SurveyMediaFile[];
  jobs: SyncJob[];
  audit_logs: AuditLog[];
}

export interface CalibrationConfig {
  camera_height_m: number;
  lane_ref_m: number;
  pitch_deg?: number;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface DashboardSummary {
  total_surveys: number;
  verified_surveys: number;
  total_length_km: number;
  avg_pci: number;
  total_defects: number;
  verified_defects: number;
  critical_defects: number;
  total_assets: number;
  total_bottlenecks: number;
  gemini_configured: boolean;
  defect_breakdown: { defect_type: string; count: number }[];
  asset_breakdown: { asset_type: string; count: number }[];
  block_summary: { block_name: string; surveys: number; length_km: number; avg_pci: number }[];
}
