from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import os
import secrets
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import jwt
from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import (
    Boolean,
    Column,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    create_engine,
    select,
)
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from services.cv.pipeline import analyze_frame_with_gemini, estimate_defect_dimensions_cm, haversine_km

DB_URL = os.getenv("DATABASE_URL", "sqlite:///./data/motosurvey_fastapi.db")
if DB_URL.startswith("sqlite:///"):
    Path(DB_URL.replace("sqlite:///", "")).parent.mkdir(parents=True, exist_ok=True)

JWT_SECRET = os.getenv("JWT_SECRET") or secrets.token_hex(32)
MEDIA_DIR = Path(os.getenv("MEDIA_UPLOAD_DIR", "./uploads")).resolve()
MEDIA_DIR.mkdir(parents=True, exist_ok=True)

connect_args = {"check_same_thread": False} if DB_URL.startswith("sqlite") else {}
engine = create_engine(DB_URL, connect_args=connect_args)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    pass


class UserModel(Base):
    __tablename__ = "users"
    id = Column(String, primary_key=True)
    email = Column(String, unique=True, nullable=False, index=True)
    password_hash = Column(String, nullable=False)
    full_name = Column(String, nullable=False)
    role = Column(String, nullable=False)
    block_name = Column(String, nullable=False)
    created_at = Column(String, nullable=False)


class RoadSurveyModel(Base):
    __tablename__ = "road_surveys"
    id = Column(String, primary_key=True)
    road_code = Column(String, unique=True, nullable=False)
    road_name = Column(String, nullable=False)
    block_name = Column(String, nullable=False)
    from_label = Column(String, nullable=False)
    to_label = Column(String, nullable=False)
    start_lat = Column(Float, nullable=False)
    start_lng = Column(Float, nullable=False)
    end_lat = Column(Float, nullable=False)
    end_lng = Column(Float, nullable=False)
    alignment_geojson = Column(Text, nullable=False)
    length_km = Column(Float, nullable=False)
    avg_speed_kmh = Column(Float, nullable=False, default=26.0)
    avg_width_m = Column(Float, nullable=False, default=3.75)
    min_width_m = Column(Float, nullable=False, default=3.75)
    max_width_m = Column(Float, nullable=False, default=3.75)
    pci_score = Column(Integer, nullable=False, default=80)
    status = Column(String, nullable=False, default="draft")
    created_by = Column(String, nullable=False)
    created_at = Column(String, nullable=False)


class DefectModel(Base):
    __tablename__ = "defects"
    id = Column(String, primary_key=True)
    survey_id = Column(String, ForeignKey("road_surveys.id", ondelete="CASCADE"), nullable=False)
    defect_type = Column(String, nullable=False)
    subtype = Column(String, nullable=False)
    length_cm = Column(Float, nullable=False)
    width_cm = Column(Float, nullable=False)
    depth_cm = Column(Float, nullable=False)
    area_sqm = Column(Float, nullable=False)
    severity = Column(String, nullable=False)
    confidence = Column(Float, nullable=False)
    lat = Column(Float, nullable=False)
    lng = Column(Float, nullable=False)
    chainage_km = Column(Float, nullable=False)
    frame_url = Column(String, nullable=True)
    bbox_json = Column(Text, nullable=True)
    verified_by_engineer = Column(Boolean, nullable=False, default=False)
    repair_status = Column(String, nullable=False, default="open")


class AssetModel(Base):
    __tablename__ = "roadside_assets"
    id = Column(String, primary_key=True)
    survey_id = Column(String, ForeignKey("road_surveys.id", ondelete="CASCADE"), nullable=False)
    asset_type = Column(String, nullable=False)
    condition = Column(String, nullable=False)
    confidence = Column(Float, nullable=False)
    lat = Column(Float, nullable=False)
    lng = Column(Float, nullable=False)
    chainage_km = Column(Float, nullable=False)
    photo_url = Column(String, nullable=True)
    notes = Column(Text, nullable=True)


def hash_pw(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1).hex()
    return f"{salt}:{digest}"


def verify_pw(password: str, stored: str) -> bool:
    salt, expected = stored.split(":", 1)
    derived = hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1).hex()
    return hmac.compare_digest(derived, expected)


def init_and_seed() -> None:
    Base.metadata.create_all(bind=engine)
    now = datetime.now(timezone.utc).isoformat()
    demo_pw = os.getenv("DEMO_SEED_PASSWORD", "Drda@2026")
    with SessionLocal() as db:
        if db.scalar(select(UserModel.id).limit(1)):
            return
        db.add_all(
            [
                UserModel(
                    id="usr_field",
                    email="field.kk@drda.tn.gov.in",
                    password_hash=hash_pw(demo_pw),
                    full_name="S. Aravind Kumar",
                    role="field_officer",
                    block_name="Agastheeswaram",
                    created_at=now,
                ),
                UserModel(
                    id="usr_ae",
                    email="ae.roads@drda.tn.gov.in",
                    password_hash=hash_pw(demo_pw),
                    full_name="Er. M. Kavitha Devi",
                    role="ae_engineer",
                    block_name="Kalkulam",
                    created_at=now,
                ),
                UserModel(
                    id="usr_admin",
                    email="pd.drda@drda.tn.gov.in",
                    password_hash=hash_pw(demo_pw),
                    full_name="Dr. R. Karthikeyan, IAS",
                    role="drda_admin",
                    block_name="Kanniyakumari District",
                    created_at=now,
                ),
            ]
        )
        coords = [[77.4202, 8.1945], [77.4268, 8.1912], [77.4368, 8.1856]]
        length_km = round(
            sum(haversine_km(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]) for i in range(1, len(coords))),
            3,
        )
        db.add(
            RoadSurveyModel(
                id="srv_ngl_01",
                road_code="KK-AG-014",
                road_name="Nagercoil Putheri — Parvathipuram Link Road",
                block_name="Agastheeswaram",
                from_label="Putheri Junction",
                to_label="Parvathipuram Tank Bund",
                start_lat=8.1945,
                start_lng=77.4202,
                end_lat=8.1856,
                end_lng=77.4368,
                alignment_geojson=json.dumps({"type": "LineString", "coordinates": coords}),
                length_km=length_km,
                avg_speed_kmh=26.4,
                avg_width_m=3.52,
                min_width_m=2.94,
                max_width_m=3.85,
                pci_score=38,
                status="completed",
                created_by="usr_field",
                created_at=now,
            )
        )
        db.add(
            DefectModel(
                id="def_01",
                survey_id="srv_ngl_01",
                defect_type="pothole",
                subtype="deep_bowl",
                length_cm=94,
                width_cm=76,
                depth_cm=9.8,
                area_sqm=0.586,
                severity="critical",
                confidence=0.94,
                lat=8.1922,
                lng=77.4241,
                chainage_km=0.42,
                bbox_json=json.dumps({"x": 0.34, "y": 0.69, "w": 0.32, "h": 0.25}),
                verified_by_engineer=False,
                repair_status="open",
            )
        )
        db.commit()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def current_user(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Authentication required.")
    token = authorization.split(" ", 1)[1].strip()
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=401, detail="Invalid token.") from exc


app = FastAPI(title="MotoSurvey DRDA API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
init_and_seed()


class LoginIn(BaseModel):
    email: str
    password: str


class SurveyCreateIn(BaseModel):
    road_code: str
    road_name: str
    block_name: str
    from_label: str
    to_label: str
    start_lat: float = Field(ge=-90, le=90)
    start_lng: float = Field(ge=-180, le=180)
    end_lat: float = Field(ge=-90, le=90)
    end_lng: float = Field(ge=-180, le=180)


class AnalyzeIn(BaseModel):
    mode: str = "demo"
    camera_height_m: float = 1.25
    lane_ref_m: float = 3.75


@app.get("/api/health")
def health():
    return {"ok": True, "service": "MotoSurvey DRDA FastAPI"}


@app.post("/api/auth/login")
def login(body: LoginIn, db: Session = Depends(get_db)):
    user = db.scalar(select(UserModel).where(UserModel.email == body.email.lower().strip()))
    if not user or not verify_pw(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid credentials.")
    token = jwt.encode(
        {
            "sub": user.id,
            "email": user.email,
            "role": user.role,
            "full_name": user.full_name,
            "exp": datetime.now(timezone.utc) + timedelta(hours=12),
        },
        JWT_SECRET,
        algorithm="HS256",
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "role": user.role,
            "block_name": user.block_name,
        },
    }


@app.get("/api/auth/me")
def me(user: dict[str, Any] = Depends(current_user)):
    return user


@app.get("/api/surveys")
def list_surveys(db: Session = Depends(get_db)):
    rows = db.scalars(select(RoadSurveyModel)).all()
    return {
        "items": [
            {
                "id": r.id,
                "road_code": r.road_code,
                "road_name": r.road_name,
                "block_name": r.block_name,
                "length_km": r.length_km,
                "pci_score": r.pci_score,
                "status": r.status,
            }
            for r in rows
        ],
        "total": len(rows),
    }


@app.post("/api/surveys", status_code=201)
def create_survey(
    body: SurveyCreateIn,
    user: dict[str, Any] = Depends(current_user),
    db: Session = Depends(get_db),
):
    sid = f"srv_{uuid.uuid4().hex[:10]}"
    coords = [[body.start_lng, body.start_lat], [body.end_lng, body.end_lat]]
    length_km = round(max(0.05, haversine_km(body.start_lat, body.start_lng, body.end_lat, body.end_lng)), 3)
    row = RoadSurveyModel(
        id=sid,
        road_code=body.road_code.upper().strip(),
        road_name=body.road_name.strip(),
        block_name=body.block_name.strip(),
        from_label=body.from_label.strip(),
        to_label=body.to_label.strip(),
        start_lat=body.start_lat,
        start_lng=body.start_lng,
        end_lat=body.end_lat,
        end_lng=body.end_lng,
        alignment_geojson=json.dumps({"type": "LineString", "coordinates": coords}),
        length_km=length_km,
        status="draft",
        created_by=user["sub"],
        created_at=datetime.now(timezone.utc).isoformat(),
    )
    db.add(row)
    db.commit()
    return {"id": row.id, "road_code": row.road_code, "length_km": row.length_km}


@app.patch("/api/surveys/{survey_id}/verify")
def verify_survey(
    survey_id: str,
    user: dict[str, Any] = Depends(current_user),
    db: Session = Depends(get_db),
):
    if user.get("role") not in ("ae_engineer", "drda_admin"):
        raise HTTPException(status_code=403, detail="AE Engineer or DRDA Admin role required.")
    row = db.get(RoadSurveyModel, survey_id)
    if not row:
        raise HTTPException(status_code=404, detail="Survey not found.")
    row.status = "verified"
    db.commit()
    return {"id": row.id, "status": row.status}


@app.post("/api/surveys/{survey_id}/media", status_code=201)
async def upload_media(
    survey_id: str,
    file: UploadFile = File(...),
    _user: dict[str, Any] = Depends(current_user),
    db: Session = Depends(get_db),
):
    if not db.get(RoadSurveyModel, survey_id):
        raise HTTPException(status_code=404, detail="Survey not found.")
    safe_name = f"media_{uuid.uuid4().hex[:10]}.jpg"
    target = (MEDIA_DIR / safe_name).resolve()
    if not str(target).startswith(str(MEDIA_DIR) + os.sep):
        raise HTTPException(status_code=400, detail="Invalid upload path.")
    target.write_bytes(await file.read())
    return {"filename": safe_name, "url": f"/uploads/{safe_name}"}


@app.post("/api/surveys/{survey_id}/analyze")
def analyze_survey(
    survey_id: str,
    body: AnalyzeIn,
    _user: dict[str, Any] = Depends(current_user),
    db: Session = Depends(get_db),
):
    row = db.get(RoadSurveyModel, survey_id)
    if not row:
        raise HTTPException(status_code=404, detail="Survey not found.")
    try:
        result = analyze_frame_with_gemini(
            Path("sample.jpg"), body.camera_height_m, body.lane_ref_m, mode=body.mode
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"survey_id": survey_id, "analysis": result}


@app.get("/api/exports/{survey_id}.geojson")
def export_geojson(survey_id: str, db: Session = Depends(get_db)):
    row = db.get(RoadSurveyModel, survey_id)
    if not row:
        raise HTTPException(status_code=404, detail="Survey not found.")
    defects = db.scalars(select(DefectModel).where(DefectModel.survey_id == survey_id)).all()
    features = [
        {
            "type": "Feature",
            "geometry": json.loads(row.alignment_geojson),
            "properties": {"road_code": row.road_code, "pci_score": row.pci_score},
        }
    ]
    for d in defects:
        features.append(
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [d.lng, d.lat]},
                "properties": {"defect_type": d.defect_type, "severity": d.severity, "area_sqm": d.area_sqm},
            }
        )
    return JSONResponse({"type": "FeatureCollection", "features": features})


@app.get("/api/exports/{survey_id}.kml")
def export_kml(survey_id: str, db: Session = Depends(get_db)):
    row = db.get(RoadSurveyModel, survey_id)
    if not row:
        raise HTTPException(status_code=404, detail="Survey not found.")
    coords = json.loads(row.alignment_geojson)["coordinates"]
    coord_str = " ".join(f"{lng},{lat},0" for lng, lat in coords)
    kml = f"""<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document><name>{row.road_code}</name>
    <Placemark><name>{row.road_name}</name><LineString><coordinates>{coord_str}</coordinates></LineString></Placemark>
  </Document>
</kml>"""
    return Response(content=kml, media_type="application/vnd.google-earth.kml+xml")


@app.get("/api/exports/{survey_id}.kmz")
def export_kmz(survey_id: str, db: Session = Depends(get_db)):
    kml = export_kml(survey_id, db).body
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("doc.kml", kml)
    return Response(content=buf.getvalue(), media_type="application/vnd.google-earth.kmz")


@app.get("/api/exports/{survey_id}.csv")
def export_csv(survey_id: str, db: Session = Depends(get_db)):
    row = db.get(RoadSurveyModel, survey_id)
    if not row:
        raise HTTPException(status_code=404, detail="Survey not found.")
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["road_code", "road_name", "block_name", "length_km", "pci_score", "status"])
    writer.writerow([row.road_code, row.road_name, row.block_name, row.length_km, row.pci_score, row.status])
    return Response(content=out.getvalue(), media_type="text/csv")
