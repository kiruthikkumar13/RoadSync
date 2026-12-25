# MotoSurvey DRDA — Kanniyakumari Rural Road Survey & GIS Platform

End-to-end smartphone-based AI road survey and GIS asset management platform for **District Rural Development Agency (DRDA), Kanniyakumari** (Rural Development & Panchayat Raj Department, Government of Tamil Nadu).

## Live Full-Stack Web App (Port 3000)

The running web application combines React 19, TypeScript, Tailwind CSS, Leaflet GIS maps, Recharts profiles, Dexie (IndexedDB offline sync queue), JSZip (KMZ packaging), and an Express + SQLite (`node:sqlite`) backend with real server-side **Gemini Vision** (`ai.interactions.create`) structured-JSON road defect & asset extraction.

```bash
npm install
npm run dev      # Starts Express + Vite on http://localhost:3000
npm run build    # Builds frontend (dist/) + server bundle (dist-server/server.mjs)
npm start        # Runs production server
```

## FastAPI + PostGIS Monorepo & Docker

A companion Python FastAPI backend (`apps/api/main.py`) with PostgreSQL/PostGIS support and automatic SQLite fallback, plus CV frame extraction & calibration utilities (`services/cv/pipeline.py`), is included for Docker deployment:

```bash
# Run with Docker Compose (PostGIS + FastAPI + Web)
docker compose up --build

# Run FastAPI standalone locally with pytest
pip install -r apps/api/requirements.txt
PYTHONPATH=. pytest apps/api/tests/test_api.py
PYTHONPATH=. uvicorn apps.api.main:app --reload --port 8000

# Optional standalone Python OpenCV webcam detector with beep alert
python services/cv/opencv_live.py
```

## Live Video Detection & Driver Beep Alert

Open **Survey Studio → Live Camera & Beep** to scan live rear-camera video, an uploaded `.mp4`/`.webm` road video, or the built-in Kanniyakumari road feed replay. Real-time frame analysis detects potholes, cracks, edge failures, and waterlogging using OpenCV-style smoothing, Sobel/Canny edges, and adaptive contrast clustering, triggering a short synthesized **Web Audio beep alert** (plus visual red border flash and optional mobile vibration) with adjustable sensitivity, volume, and cooldown so riders get clear feedback while driving. Live logs can be saved directly to the active survey (`/api/surveys/:id/live-detections`) or verified with **Gemini Vision**.

## Environment Variables (`.env.example`)

- `GEMINI_API_KEY`: Enables live Gemini Vision structured-JSON defect/asset extraction on `/api/surveys/:id/analyze`. Without it, live mode returns HTTP `503`, while users may explicitly select **Calibrated Demo Mode**.
- `SQLITE_DB_PATH`: Local SQLite file path (default `./data/motosurvey.db`).
- `DATABASE_URL`: PostgreSQL/PostGIS connection string used by the FastAPI service.
- `MEDIA_UPLOAD_DIR`: Local upload directory for survey frames and videos.

## Seeded DRDA Accounts

Default password (configurable via `DEMO_SEED_PASSWORD`): `Drda@2026`

| Role | Email | Permissions |
| --- | --- | --- |
| Field Officer | `field.kk@drda.tn.gov.in` | Create surveys, capture/sync telemetry, upload frames, run CV analysis |
| Assistant Engineer | `ae.roads@drda.tn.gov.in` | Above + verify surveys, edit defect dimensions & repair status, update asset conditions |
| DRDA Project Director | `pd.drda@drda.tn.gov.in` | Full admin + one-click database/demo reset |

## Key Endpoints

- `POST /api/auth/login`, `POST /api/auth/register`, `GET /api/auth/me`
- `GET /api/summary`, `GET /api/surveys`, `POST /api/surveys`, `GET /api/surveys/:id`, `PATCH /api/surveys/:id/verify`
- `POST /api/surveys/:id/telemetry`, `POST /api/surveys/:id/media`, `POST /api/surveys/:id/analyze`
- `GET /api/defects`, `PATCH /api/defects/:id`, `GET /api/assets`, `PATCH /api/assets/:id`
- `GET /api/exports/:survey_id.geojson`, `.kml`, `.kmz`, `.csv`
- `POST /api/admin/reset`

## ML Calibration Advisory

Monocular 2D defect sizing (`length_cm`, `width_cm`, `depth_cm`, `area_sqm`) is computed from camera mounting height (`camera_height_m`) and lane reference width (`lane_ref_m`). All AI outputs include confidence scores and require explicit Assistant Engineer sign-off (`verified_by_engineer`) prior to tendering or billing.
