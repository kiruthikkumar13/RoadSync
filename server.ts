import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import {
  hashPassword,
  optionalAuth,
  requireAuth,
  requireRole,
  signJwt,
  verifyPassword,
  type AuthRequest,
} from './server/auth.ts';
import {
  db,
  getDashboardSummary,
  getPublicUserById,
  getSurveyDetailBundle,
  initSchema,
  mapAssetRow,
  mapDefectRow,
  mapSurveyRow,
  recordAudit,
  seedDatabase,
  uid,
} from './server/db.ts';
import { buildCsv, buildGeoJson, buildKml22, buildKmz } from './server/exporters.ts';
import {
  analyzeRoadFrameWithGemini,
  isGeminiConfigured,
  runCalibratedDemoAnalysis,
  screenRoadFrameWithGemini,
} from './server/gemini.ts';
import {
  accelToIri,
  bearingDeg,
  computeLineLengthKm,
  computePciScore,
  estimateDimensionsFromBBox,
  interpolateAlongLine,
} from './server/geo.ts';
import type { DefectType, UserRole } from './src/shared/types.ts';

// Boot DB and seed Kanniyakumari rural road corridors if empty
initSchema();
seedDatabase(false);

function resolveSafeUploadDir(): string {
  const raw = process.env.MEDIA_UPLOAD_DIR?.trim();
  const isValidDir =
    Boolean(raw) &&
    raw !== 'MY_MEDIA_UPLOAD_DIR' &&
    !/^\d+$/.test(raw!) &&
    (raw!.includes('/') || raw!.includes('\\') || /^[a-zA-Z][a-zA-Z0-9_-]+$/.test(raw!));
  let candidate = path.resolve(isValidDir ? raw! : './uploads');
  if (fs.existsSync(candidate) && !fs.statSync(candidate).isDirectory()) {
    candidate = path.resolve('./uploads');
  }
  if (!fs.existsSync(candidate)) {
    fs.mkdirSync(candidate, { recursive: true });
  }
  return candidate;
}

const UPLOAD_DIR = resolveSafeUploadDir();

const ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/webm',
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
      const safeExt = ['.jpg', '.jpeg', '.png', '.webp', '.mp4', '.webm'].includes(ext)
        ? ext
        : '.bin';
      cb(null, `${uid('media')}${safeExt}`);
    },
  }),
  limits: { fileSize: 35 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIMES.has(file.mimetype)) cb(null, true);
    else cb(new Error('Unsupported file type. Upload JPEG, PNG, WebP, MP4, or WebM.'));
  },
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));

// Static confined serving for uploaded media
app.use('/uploads', express.static(UPLOAD_DIR, { fallthrough: false, index: false }));

// ---------------- Health & Summary ----------------

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'MotoSurvey DRDA API',
    gemini_configured: isGeminiConfigured(),
  });
});

app.get('/api/summary', (_req, res) => {
  res.json(getDashboardSummary(isGeminiConfigured()));
});

// ---------------- Real-Time AI Road Screening Gate ----------------

const screenHitsByIp = new Map<string, number[]>();
const screenFrameSchema = z.object({
  frame_base64: z.string().min(64).max(2_500_000),
  mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp']).default('image/jpeg'),
  camera_height_m: z.number().min(0.4).max(3.5).default(1.25),
  lane_ref_m: z.number().min(2.0).max(12.0).default(3.75),
});

app.post('/api/vision/screen', async (req, res) => {
  if (!isGeminiConfigured()) {
    res.status(503).json({
      error: 'GEMINI_API_KEY is not configured. AI road verification is unavailable.',
    });
    return;
  }

  // Per-IP sliding-window rate limit (max 40 frames / minute)
  const ip = req.ip || 'local';
  const now = Date.now();
  const recent = (screenHitsByIp.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 40) {
    res.status(429).json({ error: 'Screening rate limit reached. Slow down frame checks.' });
    return;
  }
  recent.push(now);
  screenHitsByIp.set(ip, recent);

  const parsed = screenFrameSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid frame payload for road verification.' });
    return;
  }

  let base64Data = parsed.data.frame_base64.trim();
  const dataUrlPrefix = /^data:image\/(jpeg|png|webp);base64,/i;
  if (dataUrlPrefix.test(base64Data)) {
    base64Data = base64Data.replace(dataUrlPrefix, '');
  }

  try {
    const result = await screenRoadFrameWithGemini(base64Data, parsed.data.mime_type, {
      camera_height_m: parsed.data.camera_height_m,
      lane_ref_m: parsed.data.lane_ref_m,
    });
    res.json(result);
  } catch (err) {
    const status = (err as { status?: number })?.status || 502;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Unable to verify road frame right now.',
    });
  }
});

// ---------------- Auth ----------------

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(4),
});

app.post('/api/auth/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required.' });
    return;
  }
  const email = parsed.data.email.trim().toLowerCase();
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = ?')
    .get(email) as Record<string, unknown> | undefined;

  if (!row || !verifyPassword(parsed.data.password, String(row.password_hash))) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const user = {
    id: String(row.id),
    email: String(row.email),
    full_name: String(row.full_name),
    role: String(row.role) as UserRole,
    block_name: String(row.block_name),
    created_at: String(row.created_at),
  };

  const token = signJwt(user);
  res.json({ access_token: token, token_type: 'bearer', user });
});

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, 'Password must be at least 8 characters.'),
  full_name: z.string().min(2).max(80),
  block_name: z.string().min(2).max(80),
  role: z.enum(['field_officer', 'ae_engineer']).default('field_officer'),
});

app.post('/api/auth/register', (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
    return;
  }
  const email = parsed.data.email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email);
  if (existing) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }
  const id = uid('usr');
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (id, email, password_hash, full_name, role, block_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    email,
    hashPassword(parsed.data.password),
    parsed.data.full_name.trim(),
    parsed.data.role,
    parsed.data.block_name.trim(),
    createdAt
  );
  const user = getPublicUserById(id)!;
  const token = signJwt(user);
  res.status(201).json({ access_token: token, token_type: 'bearer', user });
});

app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
  const user = getPublicUserById(req.user!.sub);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  res.json(user);
});

// ---------------- Surveys ----------------

app.get('/api/surveys', (req, res) => {
  const block = typeof req.query.block === 'string' ? req.query.block.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size) || 50));

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (block && block !== 'all') {
    conditions.push('s.block_name = ?');
    params.push(block);
  }
  if (status && status !== 'all') {
    conditions.push('s.status = ?');
    params.push(status);
  }
  if (q) {
    conditions.push('(LOWER(s.road_name) LIKE ? OR LOWER(s.road_code) LIKE ? OR LOWER(s.from_label) LIKE ? OR LOWER(s.to_label) LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM road_surveys s ${where}`)
    .get(...params) as { cnt: number };

  const rows = db
    .prepare(
      `SELECT s.*,
        (SELECT COUNT(*) FROM defects d WHERE d.survey_id = s.id) AS defect_count,
        (SELECT COUNT(*) FROM defects d WHERE d.survey_id = s.id AND d.verified_by_engineer = 1) AS verified_defect_count,
        (SELECT COUNT(*) FROM roadside_assets a WHERE a.survey_id = s.id) AS asset_count,
        (SELECT COUNT(*) FROM chainage_segments c WHERE c.survey_id = s.id AND c.is_bottleneck = 1) AS bottleneck_count,
        (SELECT m.url FROM media_files m WHERE m.survey_id = s.id ORDER BY m.created_at ASC LIMIT 1) AS hero_frame_url
       FROM road_surveys s
       ${where}
       ORDER BY s.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, (page - 1) * pageSize) as Record<string, unknown>[];

  res.json({
    items: rows.map(mapSurveyRow),
    total: Number(totalRow.cnt),
    page,
    page_size: pageSize,
  });
});

const createSurveySchema = z.object({
  road_code: z.string().min(3).max(32),
  road_name: z.string().min(3).max(160),
  block_name: z.string().min(2).max(80),
  from_label: z.string().min(2).max(120),
  to_label: z.string().min(2).max(120),
  start_lat: z.number().min(-90).max(90),
  start_lng: z.number().min(-180).max(180),
  end_lat: z.number().min(-90).max(90),
  end_lng: z.number().min(-180).max(180),
  alignment_coordinates: z.array(z.tuple([z.number(), z.number()])).min(2).optional(),
  avg_speed_kmh: z.number().min(0).max(120).optional(),
  camera_height_m: z.number().min(0.6).max(2.5).optional(),
  lane_ref_m: z.number().min(2.0).max(9.0).optional(),
});

app.post('/api/surveys', requireAuth, (req: AuthRequest, res) => {
  const parsed = createSurveySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid survey payload.' });
    return;
  }
  const d = parsed.data;
  const coords: [number, number][] =
    d.alignment_coordinates && d.alignment_coordinates.length >= 2
      ? d.alignment_coordinates
      : [
          [d.start_lng, d.start_lat],
          [
            Number(((d.start_lng + d.end_lng) / 2).toFixed(6)),
            Number(((d.start_lat + d.end_lat) / 2).toFixed(6)),
          ],
          [d.end_lng, d.end_lat],
        ];

  const lengthKm = Math.max(0.05, computeLineLengthKm(coords));
  const brg = Number(bearingDeg(d.start_lat, d.start_lng, d.end_lat, d.end_lng).toFixed(1));
  const laneRef = d.lane_ref_m ?? 3.75;
  const camHeight = d.camera_height_m ?? 1.25;
  const id = uid('srv');
  const now = new Date().toISOString();

  try {
    db.prepare(
      `INSERT INTO road_surveys (
        id, road_code, road_name, block_name, from_label, to_label,
        start_lat, start_lng, end_lat, end_lng, alignment_geojson,
        length_km, bearing_deg, avg_speed_kmh, avg_width_m, min_width_m, max_width_m,
        pci_score, status, camera_height_m, lane_ref_m, analysis_mode,
        created_by, verified_by, verified_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      d.road_code.trim().toUpperCase(),
      d.road_name.trim(),
      d.block_name.trim(),
      d.from_label.trim(),
      d.to_label.trim(),
      coords[0][1],
      coords[0][0],
      coords[coords.length - 1][1],
      coords[coords.length - 1][0],
      JSON.stringify({ type: 'LineString', coordinates: coords }),
      lengthKm,
      brg,
      Number((d.avg_speed_kmh ?? 28.0).toFixed(1)),
      laneRef,
      laneRef,
      laneRef,
      92,
      'draft',
      camHeight,
      laneRef,
      null,
      req.user!.sub,
      null,
      null,
      now
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('UNIQUE')) {
      res.status(409).json({ error: `Road code ${d.road_code.toUpperCase()} already exists.` });
      return;
    }
    throw err;
  }

  // Generate baseline 4 chainage segments
  const segCount = Math.max(3, Math.min(8, Math.round(lengthKm / 0.25) || 4));
  const segLen = lengthKm / segCount;
  const insertSeg = db.prepare(`
    INSERT INTO chainage_segments (
      id, survey_id, start_km, end_km, carriageway_width_m, shoulder_type,
      width_variation_m, is_bottleneck, roughness_iri
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (let i = 0; i < segCount; i++) {
    insertSeg.run(
      uid('seg'),
      id,
      Number((i * segLen).toFixed(3)),
      Number(((i + 1) * segLen).toFixed(3)),
      laneRef,
      'gravel',
      0,
      0,
      2.4
    );
  }

  recordAudit(
    { id: req.user!.sub, full_name: req.user!.full_name, role: req.user!.role },
    'road_survey',
    id,
    'create_survey',
    null,
    { road_code: d.road_code.toUpperCase(), length_km: lengthKm }
  );

  res.status(201).json(getSurveyDetailBundle(id));
});

app.get('/api/surveys/:id', (req, res) => {
  const bundle = getSurveyDetailBundle(req.params.id);
  if (!bundle) {
    res.status(404).json({ error: 'Survey not found.' });
    return;
  }
  res.json(bundle);
});

app.patch('/api/surveys/:id/calibration', requireAuth, (req: AuthRequest, res) => {
  const schema = z.object({
    camera_height_m: z.number().min(0.6).max(2.5),
    lane_ref_m: z.number().min(2.0).max(9.0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid calibration values.' });
    return;
  }
  const existing = db.prepare('SELECT * FROM road_surveys WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Survey not found.' });
    return;
  }
  db.prepare('UPDATE road_surveys SET camera_height_m = ?, lane_ref_m = ? WHERE id = ?').run(
    parsed.data.camera_height_m,
    parsed.data.lane_ref_m,
    req.params.id
  );
  recordAudit(
    { id: req.user!.sub, full_name: req.user!.full_name, role: req.user!.role },
    'road_survey',
    req.params.id,
    'update_calibration',
    { camera_height_m: existing.camera_height_m, lane_ref_m: existing.lane_ref_m },
    parsed.data
  );
  res.json(getSurveyDetailBundle(req.params.id));
});

app.patch(
  '/api/surveys/:id/verify',
  requireAuth,
  requireRole(['ae_engineer', 'drda_admin']),
  (req: AuthRequest, res) => {
    const existing = db
      .prepare('SELECT id, status FROM road_surveys WHERE id = ?')
      .get(req.params.id) as { id: string; status: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Survey not found.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE road_surveys SET status = ?, verified_by = ?, verified_at = ? WHERE id = ?').run(
      'verified',
      req.user!.sub,
      now,
      req.params.id
    );
    recordAudit(
      { id: req.user!.sub, full_name: req.user!.full_name, role: req.user!.role },
      'road_survey',
      req.params.id,
      'verify_survey',
      { status: existing.status },
      { status: 'verified', verified_at: now }
    );
    res.json(getSurveyDetailBundle(req.params.id));
  }
);

// ---------------- Telemetry Sync ----------------

const telemetrySchema = z.object({
  points: z
    .array(
      z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        timestamp: z.number(),
        speed_kmh: z.number().min(0).max(140),
        accel_z: z.number().min(0).max(40),
        estimated_width_m: z.number().min(1.5).max(10).optional(),
      })
    )
    .min(1),
});

app.post('/api/surveys/:id/telemetry', requireAuth, (req: AuthRequest, res) => {
  const surveyId = req.params.id;
  const surveyRow = db.prepare('SELECT * FROM road_surveys WHERE id = ?').get(surveyId) as Record<string, unknown> | undefined;
  if (!surveyRow) {
    res.status(404).json({ error: 'Survey not found.' });
    return;
  }
  const parsed = telemetrySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid telemetry batch payload.' });
    return;
  }

  const insertPt = db.prepare(`
    INSERT INTO telemetry_points (id, survey_id, lat, lng, timestamp, speed_kmh, accel_z, estimated_width_m)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const pt of parsed.data.points) {
    insertPt.run(
      uid('tel'),
      surveyId,
      pt.lat,
      pt.lng,
      pt.timestamp,
      pt.speed_kmh,
      pt.accel_z,
      pt.estimated_width_m ?? null
    );
  }

  // Recompute alignment, length, speed, and chainage segments from stored telemetry
  const allPts = db
    .prepare('SELECT * FROM telemetry_points WHERE survey_id = ? ORDER BY timestamp ASC')
    .all(surveyId) as Record<string, unknown>[];

  if (allPts.length >= 2) {
    const coords: [number, number][] = allPts.map((p) => [
      Number(Number(p.lng).toFixed(6)),
      Number(Number(p.lat).toFixed(6)),
    ]);
    const lengthKm = Math.max(0.05, computeLineLengthKm(coords));
    const avgSpeed = Number(
      (allPts.reduce((acc, p) => acc + Number(p.speed_kmh), 0) / allPts.length).toFixed(1)
    );
    const brg = Number(bearingDeg(coords[0][1], coords[0][0], coords[coords.length - 1][1], coords[coords.length - 1][0]).toFixed(1));

    const laneRef = Number(surveyRow.lane_ref_m || 3.75);
    const widths = allPts.map((p) => (p.estimated_width_m ? Number(p.estimated_width_m) : laneRef));
    const avgW = Number((widths.reduce((a, b) => a + b, 0) / widths.length).toFixed(2));
    const minW = Number(Math.min(...widths).toFixed(2));
    const maxW = Number(Math.max(...widths).toFixed(2));

    db.prepare(
      `UPDATE road_surveys
       SET alignment_geojson = ?, start_lat = ?, start_lng = ?, end_lat = ?, end_lng = ?,
           length_km = ?, bearing_deg = ?, avg_speed_kmh = ?, avg_width_m = ?, min_width_m = ?, max_width_m = ?
       WHERE id = ?`
    ).run(
      JSON.stringify({ type: 'LineString', coordinates: coords }),
      coords[0][1],
      coords[0][0],
      coords[coords.length - 1][1],
      coords[coords.length - 1][0],
      lengthKm,
      brg,
      avgSpeed,
      avgW,
      minW,
      maxW,
      surveyId
    );

    // Rebuild chainage segments
    const segCount = Math.max(3, Math.min(8, allPts.length));
    const segLen = lengthKm / segCount;
    db.prepare('DELETE FROM chainage_segments WHERE survey_id = ?').run(surveyId);
    const insertSeg = db.prepare(`
      INSERT INTO chainage_segments (
        id, survey_id, start_km, end_km, carriageway_width_m, shoulder_type,
        width_variation_m, is_bottleneck, roughness_iri
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (let i = 0; i < segCount; i++) {
      const startIdx = Math.floor((i / segCount) * allPts.length);
      const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) / segCount) * allPts.length));
      const slice = allPts.slice(startIdx, endIdx);
      const segW = Number(
        (slice.reduce((a, p) => a + (p.estimated_width_m ? Number(p.estimated_width_m) : laneRef), 0) / slice.length).toFixed(2)
      );
      const rmsAccel = Math.sqrt(
        slice.reduce((a, p) => a + Math.pow(Number(p.accel_z), 2), 0) / slice.length
      );
      const variation = Number((segW - avgW).toFixed(2));
      const isBottleneck = Math.abs(variation) >= 0.45 || segW < 3.25 ? 1 : 0;
      insertSeg.run(
        uid('seg'),
        surveyId,
        Number((i * segLen).toFixed(3)),
        Number(((i + 1) * segLen).toFixed(3)),
        segW,
        isBottleneck ? 'earthen' : 'gravel',
        variation,
        isBottleneck,
        accelToIri(rmsAccel)
      );
    }
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO sync_jobs (id, survey_id, job_type, status, retries, detail, created_at, updated_at)
     VALUES (?, ?, 'telemetry_sync', 'completed', 0, ?, ?, ?)`
  ).run(uid('job'), surveyId, `Synced ${parsed.data.points.length} GPS+IMU points.`, now, now);

  res.status(201).json({
    synced_points: parsed.data.points.length,
    total_points: allPts.length,
    survey: getSurveyDetailBundle(surveyId),
  });
});

// ---------------- Media Upload ----------------

app.post('/api/surveys/:id/media', requireAuth, upload.single('file'), (req: AuthRequest, res) => {
  const surveyId = req.params.id;
  const surveyRow = db.prepare('SELECT id FROM road_surveys WHERE id = ?').get(surveyId);
  if (!surveyRow) {
    res.status(404).json({ error: 'Survey not found.' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'Please attach an image or video file under field "file".' });
    return;
  }
  const url = `/uploads/${path.basename(req.file.filename)}`;
  const id = uid('med');
  const now = new Date().toISOString();
  const lat = req.body.lat ? Number(req.body.lat) : null;
  const lng = req.body.lng ? Number(req.body.lng) : null;
  const chainageKm = req.body.chainage_km ? Number(req.body.chainage_km) : null;

  db.prepare(
    `INSERT INTO media_files (id, survey_id, filename, mime_type, url, size_bytes, lat, lng, chainage_km, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, surveyId, req.file.originalname, req.file.mimetype, url, req.file.size, lat, lng, chainageKm, now);

  db.prepare(
    `INSERT INTO sync_jobs (id, survey_id, job_type, status, retries, detail, created_at, updated_at)
     VALUES (?, ?, 'media_upload', 'completed', 0, ?, ?, ?)`
  ).run(uid('job'), surveyId, `Uploaded ${req.file.originalname} (${Math.round(req.file.size / 1024)} KB).`, now, now);

  res.status(201).json({
    id,
    survey_id: surveyId,
    filename: req.file.originalname,
    mime_type: req.file.mimetype,
    url,
    size_bytes: req.file.size,
    lat,
    lng,
    chainage_km: chainageKm,
    created_at: now,
  });
});

// ---------------- AI Vision Analysis ----------------

const analyzeSchema = z.object({
  mode: z.enum(['gemini', 'demo']).default('gemini'),
  frame_base64: z.string().optional(),
  frame_mime_type: z.string().optional(),
  media_id: z.string().optional(),
  chainage_km: z.number().min(0).optional(),
  camera_height_m: z.number().min(0.6).max(2.5).optional(),
  lane_ref_m: z.number().min(2.0).max(9.0).optional(),
});

app.post('/api/surveys/:id/analyze', requireAuth, async (req: AuthRequest, res) => {
  const surveyId = req.params.id;
  const surveyRow = db.prepare('SELECT * FROM road_surveys WHERE id = ?').get(surveyId) as Record<string, unknown> | undefined;
  if (!surveyRow) {
    res.status(404).json({ error: 'Survey not found.' });
    return;
  }

  const parsed = analyzeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid analysis request payload.' });
    return;
  }

  const { mode, frame_base64, frame_mime_type, media_id, chainage_km } = parsed.data;
  const calibration = {
    camera_height_m: parsed.data.camera_height_m ?? Number(surveyRow.camera_height_m || 1.25),
    lane_ref_m: parsed.data.lane_ref_m ?? Number(surveyRow.lane_ref_m || 3.75),
  };

  let imageUrlForDb: string | null = null;
  let imageBase64 = frame_base64?.replace(/^data:[^;]+;base64,/, '') || '';
  let mimeType = frame_mime_type || 'image/jpeg';

  // If media_id provided, load file safely confined to UPLOAD_DIR or /src/assets/images
  if (!imageBase64 && media_id) {
    const med = db
      .prepare('SELECT * FROM media_files WHERE id = ? AND survey_id = ?')
      .get(media_id, surveyId) as Record<string, unknown> | undefined;
    if (med) {
      imageUrlForDb = String(med.url);
      mimeType = String(med.mime_type);
      const urlStr = String(med.url);
      if (urlStr.startsWith('/uploads/')) {
        const target = path.resolve(UPLOAD_DIR, path.basename(urlStr));
        if (target.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(target)) {
          imageBase64 = fs.readFileSync(target).toString('base64');
        }
      } else if (urlStr.startsWith('/src/assets/images/')) {
        const imgBase = path.resolve('./src/assets/images');
        const target = path.resolve(imgBase, path.basename(urlStr));
        if (target.startsWith(imgBase + path.sep) && fs.existsSync(target)) {
          imageBase64 = fs.readFileSync(target).toString('base64');
        }
      }
    }
  }

  // Fallback to survey hero frame when analyzing via demo mode or existing road frame
  if (!imageUrlForDb) {
    const firstMed = db
      .prepare('SELECT url FROM media_files WHERE survey_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(surveyId) as { url: string } | undefined;
    imageUrlForDb = firstMed?.url || '/src/assets/images/survey_pothole_road_1798187507084.jpg';
  }

  const jobId = uid('job');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO sync_jobs (id, survey_id, job_type, status, retries, detail, created_at, updated_at)
     VALUES (?, ?, 'cv_analysis', 'running', 0, ?, ?, ?)`
  ).run(jobId, surveyId, `Started ${mode} road vision analysis.`, now, now);

  try {
    let result;
    if (mode === 'demo') {
      result = runCalibratedDemoAnalysis(calibration, String(surveyRow.road_name));
    } else {
      if (!isGeminiConfigured()) {
        db.prepare('UPDATE sync_jobs SET status = ?, detail = ?, updated_at = ? WHERE id = ?').run(
          'failed',
          'GEMINI_API_KEY not configured.',
          new Date().toISOString(),
          jobId
        );
        res.status(503).json({
          error:
            'GEMINI_API_KEY is not configured in server secrets. Configure it in Settings > Secrets, or explicitly enable Calibrated Demo Mode.',
          code: 'GEMINI_UNCONFIGURED',
        });
        return;
      }
      if (!imageBase64) {
        // Attempt loading hero image file from disk for real analysis
        const imgBase = path.resolve('./src/assets/images');
        if (imageUrlForDb.startsWith('/src/assets/images/')) {
          const target = path.resolve(imgBase, path.basename(imageUrlForDb));
          if (target.startsWith(imgBase + path.sep) && fs.existsSync(target)) {
            imageBase64 = fs.readFileSync(target).toString('base64');
            mimeType = 'image/jpeg';
          }
        }
      }
      if (!imageBase64) {
        db.prepare('UPDATE sync_jobs SET status = ?, detail = ?, updated_at = ? WHERE id = ?').run(
          'failed',
          'No road image frame provided.',
          new Date().toISOString(),
          jobId
        );
        res.status(400).json({ error: 'Upload or select a road frame image to run Gemini Vision analysis.' });
        return;
      }
      result = await analyzeRoadFrameWithGemini(
        imageBase64,
        mimeType,
        calibration,
        `${surveyRow.road_code} ${surveyRow.road_name} (${surveyRow.block_name})`
      );
    }

    const line = JSON.parse(String(surveyRow.alignment_geojson)) as {
      type: 'LineString';
      coordinates: [number, number][];
    };
    const lengthKm = Math.max(0.1, Number(surveyRow.length_km));
    const baseChainage = chainage_km != null ? Math.min(lengthKm, chainage_km) : lengthKm * 0.45;

    const insertDefect = db.prepare(`
      INSERT INTO defects (
        id, survey_id, defect_type, subtype, length_cm, width_cm, depth_cm, area_sqm,
        severity, confidence, lat, lng, chainage_km, frame_url, bbox_json,
        verified_by_engineer, repair_status, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?)
    `);

    const insertAsset = db.prepare(`
      INSERT INTO roadside_assets (
        id, survey_id, asset_type, condition, confidence, lat, lng, chainage_km,
        photo_url, bbox_json, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    result.defects.forEach((d, idx) => {
      const ch = Number(Math.min(lengthKm, baseChainage + idx * 0.04).toFixed(3));
      const [lng, lat] = interpolateAlongLine(line.coordinates, ch / lengthKm);
      insertDefect.run(
        uid('def'),
        surveyId,
        d.defect_type,
        d.subtype,
        d.length_cm,
        d.width_cm,
        d.depth_cm,
        d.area_sqm,
        d.severity,
        d.confidence,
        lat,
        lng,
        ch,
        imageUrlForDb,
        JSON.stringify(d.bbox),
        d.notes,
        now
      );
    });

    result.assets.forEach((a, idx) => {
      const ch = Number(Math.min(lengthKm, baseChainage + idx * 0.05 + 0.02).toFixed(3));
      const [lng, lat] = interpolateAlongLine(line.coordinates, ch / lengthKm);
      insertAsset.run(
        uid('ast'),
        surveyId,
        a.asset_type,
        a.condition,
        a.confidence,
        lat,
        lng,
        ch,
        imageUrlForDb,
        JSON.stringify(a.bbox),
        a.notes,
        now
      );
    });

    // Recalculate PCI across all defects for this survey
    const allDefects = db
      .prepare('SELECT defect_type, severity, area_sqm FROM defects WHERE survey_id = ?')
      .all(surveyId) as Array<{ defect_type: DefectType; severity: 'low' | 'moderate' | 'high' | 'critical'; area_sqm: number }>;
    const nextPci = computePciScore(allDefects, lengthKm);
    const nextStatus = surveyRow.status === 'verified' ? 'verified' : 'completed';

    db.prepare(
      'UPDATE road_surveys SET pci_score = ?, status = ?, analysis_mode = ?, camera_height_m = ?, lane_ref_m = ? WHERE id = ?'
    ).run(nextPci, nextStatus, result.analysis_mode, calibration.camera_height_m, calibration.lane_ref_m, surveyId);

    db.prepare('UPDATE sync_jobs SET status = ?, detail = ?, updated_at = ? WHERE id = ?').run(
      'completed',
      `${result.analysis_mode}: extracted ${result.defects.length} defects, ${result.assets.length} assets.`,
      new Date().toISOString(),
      jobId
    );

    recordAudit(
      { id: req.user!.sub, full_name: req.user!.full_name, role: req.user!.role },
      'road_survey',
      surveyId,
      'run_cv_analysis',
      { pci_score: surveyRow.pci_score },
      { pci_score: nextPci, analysis_mode: result.analysis_mode, added_defects: result.defects.length, added_assets: result.assets.length }
    );

    res.json({
      analysis: result,
      survey: getSurveyDetailBundle(surveyId),
    });
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status || 502;
    const message = err instanceof Error ? err.message : 'Vision analysis failed.';
    db.prepare('UPDATE sync_jobs SET status = ?, detail = ?, updated_at = ? WHERE id = ?').run(
      'failed',
      message,
      new Date().toISOString(),
      jobId
    );
    res.status(status).json({ error: message });
  }
});

// ---------------- Live OpenCV Detections ----------------

const liveDetectionsSchema = z.object({
  camera_height_m: z.number().min(0.6).max(2.5).optional(),
  lane_ref_m: z.number().min(2.0).max(9.0).optional(),
  detections: z
    .array(
      z.object({
        defect_type: z.enum(['pothole', 'crack', 'edge_failure', 'waterlogging', 'other_damage']),
        subtype: z.string().max(48).default('other'),
        severity: z.enum(['low', 'moderate', 'high', 'critical']),
        confidence: z.number().min(0).max(1),
        bbox: z.object({
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          w: z.number().min(0.01).max(1),
          h: z.number().min(0.01).max(1),
        }),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        snapshot_data_url: z.string().max(2_500_000).optional(),
      })
    )
    .min(1)
    .max(25),
});

app.post('/api/surveys/:id/live-detections', requireAuth, (req: AuthRequest, res) => {
  const surveyId = req.params.id;
  const surveyRow = db.prepare('SELECT * FROM road_surveys WHERE id = ?').get(surveyId) as
    | Record<string, unknown>
    | undefined;
  if (!surveyRow) {
    res.status(404).json({ error: 'Survey not found.' });
    return;
  }

  const parsed = liveDetectionsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid live detections payload.' });
    return;
  }

  const calibration = {
    camera_height_m: parsed.data.camera_height_m ?? Number(surveyRow.camera_height_m || 1.25),
    lane_ref_m: parsed.data.lane_ref_m ?? Number(surveyRow.lane_ref_m || 3.75),
  };

  const lengthKm = Math.max(0.05, Number(surveyRow.length_km));
  const now = new Date().toISOString();

  const insertDefect = db.prepare(`
    INSERT INTO defects (
      id, survey_id, defect_type, subtype, length_cm, width_cm, depth_cm, area_sqm,
      severity, confidence, lat, lng, chainage_km, frame_url, bbox_json,
      verified_by_engineer, repair_status, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?)
  `);

  const insertMedia = db.prepare(`
    INSERT INTO media_files (
      id, survey_id, filename, mime_type, url, size_bytes, lat, lng, chainage_km, created_at
    ) VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, ?)
  `);

  parsed.data.detections.forEach((det, idx) => {
    let frameUrl: string | null = null;
    if (det.snapshot_data_url && det.snapshot_data_url.startsWith('data:image/jpeg;base64,')) {
      const b64 = det.snapshot_data_url.slice('data:image/jpeg;base64,'.length);
      const buf = Buffer.from(b64, 'base64');
      if (buf.length > 0 && buf.length <= 1_500_000) {
        const fname = `${uid('live')}.jpg`;
        const target = path.resolve(UPLOAD_DIR, fname);
        if (target.startsWith(UPLOAD_DIR + path.sep)) {
          fs.writeFileSync(target, buf);
          frameUrl = `/uploads/${fname}`;
          insertMedia.run(
            uid('med'),
            surveyId,
            fname,
            frameUrl,
            buf.length,
            det.lat,
            det.lng,
            Number((((idx + 1) / (parsed.data.detections.length + 1)) * lengthKm).toFixed(3)),
            now
          );
        }
      }
    }

    const dims = estimateDimensionsFromBBox(det.bbox, det.defect_type, det.severity, calibration);
    const ch = Number((((idx + 1) / (parsed.data.detections.length + 1)) * lengthKm).toFixed(3));
    insertDefect.run(
      uid('def'),
      surveyId,
      det.defect_type,
      det.subtype,
      dims.length_cm,
      dims.width_cm,
      dims.depth_cm,
      dims.area_sqm,
      det.severity,
      det.confidence,
      det.lat,
      det.lng,
      ch,
      frameUrl,
      JSON.stringify(det.bbox),
      'Captured via live OpenCV road scan; requires AE engineer review.',
      now
    );
  });

  const allDefects = db
    .prepare('SELECT defect_type, severity, area_sqm FROM defects WHERE survey_id = ?')
    .all(surveyId) as Array<{
    defect_type: DefectType;
    severity: 'low' | 'moderate' | 'high' | 'critical';
    area_sqm: number;
  }>;
  const nextPci = computePciScore(allDefects, lengthKm);
  const nextStatus = surveyRow.status === 'verified' ? 'verified' : 'completed';

  db.prepare('UPDATE road_surveys SET pci_score = ?, status = ?, analysis_mode = ? WHERE id = ?').run(
    nextPci,
    nextStatus,
    'opencv_realtime',
    surveyId
  );

  recordAudit(
    { id: req.user!.sub, full_name: req.user!.full_name, role: req.user!.role },
    'road_survey',
    surveyId,
    'save_live_detections',
    { pci_score: surveyRow.pci_score },
    { pci_score: nextPci, saved_count: parsed.data.detections.length }
  );

  res.status(201).json({
    saved_count: parsed.data.detections.length,
    survey: getSurveyDetailBundle(surveyId),
  });
});

// ---------------- Defects Ledger ----------------

app.get('/api/defects', (req, res) => {
  const defectType = typeof req.query.defect_type === 'string' ? req.query.defect_type : '';
  const severity = typeof req.query.severity === 'string' ? req.query.severity : '';
  const surveyId = typeof req.query.survey_id === 'string' ? req.query.survey_id : '';
  const verified = typeof req.query.verified === 'string' ? req.query.verified : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

  const conds: string[] = [];
  const params: (string | number)[] = [];
  if (defectType && defectType !== 'all') {
    conds.push('d.defect_type = ?');
    params.push(defectType);
  }
  if (severity && severity !== 'all') {
    conds.push('d.severity = ?');
    params.push(severity);
  }
  if (surveyId && surveyId !== 'all') {
    conds.push('d.survey_id = ?');
    params.push(surveyId);
  }
  if (verified === 'true') conds.push('d.verified_by_engineer = 1');
  if (verified === 'false') conds.push('d.verified_by_engineer = 0');
  if (q) {
    conds.push('(LOWER(s.road_name) LIKE ? OR LOWER(s.road_code) LIKE ? OR LOWER(d.subtype) LIKE ? OR LOWER(COALESCE(d.notes, "")) LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT d.*, s.road_code, s.road_name, s.block_name
       FROM defects d
       JOIN road_surveys s ON s.id = d.survey_id
       ${where}
       ORDER BY d.created_at DESC, d.chainage_km ASC`
    )
    .all(...params) as Record<string, unknown>[];

  res.json({ items: rows.map(mapDefectRow), total: rows.length });
});

const patchDefectSchema = z.object({
  verified_by_engineer: z.boolean().optional(),
  repair_status: z.enum(['open', 'scheduled', 'in_progress', 'resolved', 'rejected']).optional(),
  severity: z.enum(['low', 'moderate', 'high', 'critical']).optional(),
  length_cm: z.number().min(1).max(2000).optional(),
  width_cm: z.number().min(1).max(1500).optional(),
  depth_cm: z.number().min(0.2).max(100).optional(),
  notes: z.string().max(400).optional(),
});

app.patch(
  '/api/defects/:id',
  requireAuth,
  requireRole(['ae_engineer', 'drda_admin']),
  (req: AuthRequest, res) => {
    const existing = db.prepare('SELECT * FROM defects WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Defect not found.' });
      return;
    }
    const parsed = patchDefectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid defect update payload.' });
      return;
    }
    const d = parsed.data;
    const lengthCm = d.length_cm ?? Number(existing.length_cm);
    const widthCm = d.width_cm ?? Number(existing.width_cm);
    const depthCm = d.depth_cm ?? Number(existing.depth_cm);
    const areaSqm = Number((((lengthCm / 100) * (widthCm / 100)) * 0.82).toFixed(3));
    const verified = d.verified_by_engineer !== undefined ? (d.verified_by_engineer ? 1 : 0) : Number(existing.verified_by_engineer);
    const repairStatus = d.repair_status ?? String(existing.repair_status);
    const severity = d.severity ?? String(existing.severity);
    const notes = d.notes !== undefined ? d.notes : (existing.notes ? String(existing.notes) : null);

    db.prepare(
      `UPDATE defects
       SET length_cm = ?, width_cm = ?, depth_cm = ?, area_sqm = ?,
           severity = ?, verified_by_engineer = ?, repair_status = ?, notes = ?
       WHERE id = ?`
    ).run(lengthCm, widthCm, depthCm, areaSqm, severity, verified, repairStatus, notes, req.params.id);

    // Recompute parent survey PCI
    const surveyRow = db.prepare('SELECT length_km FROM road_surveys WHERE id = ?').get(String(existing.survey_id)) as { length_km: number };
    const allDefects = db
      .prepare('SELECT defect_type, severity, area_sqm FROM defects WHERE survey_id = ?')
      .all(String(existing.survey_id)) as Array<{ defect_type: DefectType; severity: 'low' | 'moderate' | 'high' | 'critical'; area_sqm: number }>;
    const nextPci = computePciScore(allDefects, surveyRow.length_km);
    db.prepare('UPDATE road_surveys SET pci_score = ? WHERE id = ?').run(nextPci, String(existing.survey_id));

    recordAudit(
      { id: req.user!.sub, full_name: req.user!.full_name, role: req.user!.role },
      'defect',
      req.params.id,
      'update_defect',
      {
        verified_by_engineer: Boolean(existing.verified_by_engineer),
        repair_status: existing.repair_status,
        length_cm: existing.length_cm,
        width_cm: existing.width_cm,
        depth_cm: existing.depth_cm,
      },
      { verified_by_engineer: Boolean(verified), repair_status: repairStatus, length_cm: lengthCm, width_cm: widthCm, depth_cm: depthCm }
    );

    const updated = db
      .prepare(
        `SELECT d.*, s.road_code, s.road_name, s.block_name
         FROM defects d JOIN road_surveys s ON s.id = d.survey_id WHERE d.id = ?`
      )
      .get(req.params.id) as Record<string, unknown>;
    res.json(mapDefectRow(updated));
  }
);

// ---------------- Roadside Assets Registry ----------------

app.get('/api/assets', (req, res) => {
  const assetType = typeof req.query.asset_type === 'string' ? req.query.asset_type : '';
  const condition = typeof req.query.condition === 'string' ? req.query.condition : '';
  const surveyId = typeof req.query.survey_id === 'string' ? req.query.survey_id : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

  const conds: string[] = [];
  const params: (string | number)[] = [];
  if (assetType && assetType !== 'all') {
    conds.push('a.asset_type = ?');
    params.push(assetType);
  }
  if (condition && condition !== 'all') {
    conds.push('a.condition = ?');
    params.push(condition);
  }
  if (surveyId && surveyId !== 'all') {
    conds.push('a.survey_id = ?');
    params.push(surveyId);
  }
  if (q) {
    conds.push('(LOWER(s.road_name) LIKE ? OR LOWER(s.road_code) LIKE ? OR LOWER(COALESCE(a.notes, "")) LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT a.*, s.road_code, s.road_name, s.block_name
       FROM roadside_assets a
       JOIN road_surveys s ON s.id = a.survey_id
       ${where}
       ORDER BY a.created_at DESC, a.chainage_km ASC`
    )
    .all(...params) as Record<string, unknown>[];

  res.json({ items: rows.map(mapAssetRow), total: rows.length });
});

const patchAssetSchema = z.object({
  condition: z.enum(['good', 'fair', 'poor', 'damaged']).optional(),
  notes: z.string().max(400).optional(),
});

app.patch(
  '/api/assets/:id',
  requireAuth,
  requireRole(['ae_engineer', 'drda_admin']),
  (req: AuthRequest, res) => {
    const existing = db.prepare('SELECT * FROM roadside_assets WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Asset not found.' });
      return;
    }
    const parsed = patchAssetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid asset update payload.' });
      return;
    }
    const condition = parsed.data.condition ?? String(existing.condition);
    const notes = parsed.data.notes !== undefined ? parsed.data.notes : (existing.notes ? String(existing.notes) : null);

    db.prepare('UPDATE roadside_assets SET condition = ?, notes = ? WHERE id = ?').run(condition, notes, req.params.id);

    recordAudit(
      { id: req.user!.sub, full_name: req.user!.full_name, role: req.user!.role },
      'roadside_asset',
      req.params.id,
      'update_asset',
      { condition: existing.condition, notes: existing.notes },
      { condition, notes }
    );

    const updated = db
      .prepare(
        `SELECT a.*, s.road_code, s.road_name, s.block_name
         FROM roadside_assets a JOIN road_surveys s ON s.id = a.survey_id WHERE a.id = ?`
      )
      .get(req.params.id) as Record<string, unknown>;
    res.json(mapAssetRow(updated));
  }
);

// ---------------- GIS Exporters ----------------

app.get('/api/exports/:file', async (req, res) => {
  const fileParam = req.params.file;
  const dotIdx = fileParam.lastIndexOf('.');
  if (dotIdx === -1) {
    res.status(400).json({ error: 'Specify export extension: .geojson, .kml, .kmz, or .csv' });
    return;
  }
  const surveyId = fileParam.slice(0, dotIdx);
  const ext = fileParam.slice(dotIdx + 1).toLowerCase();

  const bundle = getSurveyDetailBundle(surveyId);
  if (!bundle) {
    res.status(404).json({ error: 'Survey not found.' });
    return;
  }

  const safeCode = bundle.survey.road_code.replace(/[^A-Za-z0-9_-]/g, '_');

  if (ext === 'geojson') {
    const geojson = buildGeoJson(bundle);
    res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeCode}.geojson"`);
    res.send(JSON.stringify(geojson, null, 2));
    return;
  }

  if (ext === 'kml') {
    const kml = buildKml22(bundle);
    res.setHeader('Content-Type', 'application/vnd.google-earth.kml+xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeCode}.kml"`);
    res.send(kml);
    return;
  }

  if (ext === 'kmz') {
    const buf = await buildKmz(bundle);
    res.setHeader('Content-Type', 'application/vnd.google-earth.kmz');
    res.setHeader('Content-Disposition', `attachment; filename="${safeCode}.kmz"`);
    res.send(buf);
    return;
  }

  if (ext === 'csv') {
    const csv = buildCsv(bundle);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeCode}.csv"`);
    res.send(csv);
    return;
  }

  res.status(400).json({ error: 'Unsupported export format. Use .geojson, .kml, .kmz, or .csv' });
});

// ---------------- Admin Audit & Demo Reset ----------------

app.get('/api/audit-logs', requireAuth, optionalAuth, (_req, res) => {
  const rows = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 80').all();
  res.json({ items: rows });
});

app.post('/api/admin/reset', requireAuth, requireRole(['drda_admin']), (req: AuthRequest, res) => {
  seedDatabase(true);
  recordAudit(
    { id: req.user!.sub, full_name: req.user!.full_name, role: req.user!.role },
    'system',
    'database',
    'reset_demo_data',
    null,
    { status: 'reseeded_5_corridors' }
  );
  res.json({ ok: true, message: 'Kanniyakumari DRDA demo database reset successfully.' });
});

// Global error handler for multer / unexpected API errors
app.use('/api', (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(400).json({ error: err.message || 'Bad request.' });
});

// ---------------- Vite Dev / Prod Static Serving ----------------

async function startServer() {
  const PORT = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('./dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MotoSurvey DRDA server running on http://localhost:${PORT}`);
  });
}

startServer();
