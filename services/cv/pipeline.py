from __future__ import annotations

import base64
import json
import math
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0088
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def estimate_defect_dimensions_cm(
    bbox: dict[str, float],
    defect_type: str,
    severity: str,
    camera_height_m: float = 1.25,
    lane_ref_m: float = 3.75,
) -> dict[str, float]:
    """Monocular calibrated pixel-to-cm approximation. Requires engineer sign-off."""
    h = max(0.6, min(2.5, camera_height_m))
    lane = max(2.0, min(9.0, lane_ref_m))
    cy = max(0.25, min(0.98, bbox["y"] + bbox["h"] * 0.5))
    perspective = 0.65 + (1.0 - cy) * 1.45
    visible_w = lane * (0.95 + h * 0.18) * perspective
    width_cm = max(8, round(bbox["w"] * visible_w * 100))
    foreshorten = 1.35 + 1.05 / h
    length_cm = max(12, round(bbox["h"] * visible_w * 0.62 * foreshorten * 100))

    depth_mult = {"low": 0.45, "moderate": 0.85, "high": 1.3, "critical": 1.85}.get(severity, 0.85)
    base_depth = {
        "pothole": 5.2,
        "edge_failure": 4.5,
        "waterlogging": 3.2,
        "crack": 1.2,
    }.get(defect_type, 1.5)
    depth_cm = round(max(0.5, min(22.0, base_depth * depth_mult)), 1)
    area_sqm = round(((length_cm / 100.0) * (width_cm / 100.0)) * 0.82, 3)
    return {
        "length_cm": float(length_cm),
        "width_cm": float(width_cm),
        "depth_cm": depth_cm,
        "area_sqm": area_sqm,
    }


def extract_frames(video_path: Path, output_dir: Path, fps: float = 0.5) -> list[Path]:
    """Extract frames using FFmpeg if installed; otherwise raises informative error."""
    output_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError(
            "FFmpeg is not installed on this host. Upload individual JPEG/PNG frames or install ffmpeg."
        )
    pattern = str(output_dir / "frame_%04d.jpg")
    subprocess.run(
        [ffmpeg, "-i", str(video_path), "-vf", f"fps={fps}", "-q:v", "3", pattern],
        check=True,
        capture_output=True,
    )
    return sorted(output_dir.glob("frame_*.jpg"))


def analyze_frame_with_gemini(
    image_path: Path,
    camera_height_m: float = 1.25,
    lane_ref_m: float = 3.75,
    mode: str = "gemini",
) -> dict[str, Any]:
    """Analyze a road frame via Gemini Vision REST API or explicit calibrated demo mode."""
    if mode == "demo":
        bbox = {"x": 0.34, "y": 0.69, "w": 0.32, "h": 0.25}
        dims = estimate_defect_dimensions_cm(bbox, "pothole", "high", camera_height_m, lane_ref_m)
        return {
            "analysis_mode": "demo_calibrated",
            "carriageway_width_estimate_m": round(max(2.8, lane_ref_m - 0.15), 2),
            "defects": [
                {
                    "defect_type": "pothole",
                    "subtype": "deep_bowl",
                    "severity": "high",
                    "confidence": 0.84,
                    "bbox": bbox,
                    **dims,
                }
            ],
            "assets": [
                {
                    "asset_type": "streetlight",
                    "condition": "fair",
                    "confidence": 0.81,
                    "bbox": {"x": 0.19, "y": 0.14, "w": 0.14, "h": 0.62},
                    "notes": "Demo calibrated LED pole.",
                }
            ],
        }

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key or api_key == "MY_GEMINI_API_KEY":
        raise RuntimeError(
            "GEMINI_API_KEY is not configured. Set GEMINI_API_KEY or pass mode='demo'."
        )

    import urllib.request

    b64 = base64.b64encode(image_path.read_bytes()).decode("ascii")
    payload = {
        "model": "gemini-helium",
        "input": [
            {"type": "image", "mime_type": "image/jpeg", "data": b64},
            {
                "type": "text",
                "text": (
                    f"Inspect this rural road frame (camera_height_m={camera_height_m}, "
                    f"lane_ref_m={lane_ref_m}). Return JSON with carriageway_width_estimate_m, "
                    "defects (defect_type, subtype, severity, confidence, bbox), and assets."
                ),
            },
        ],
        "response_format": {"type": "text", "mime_type": "application/json"},
    }
    req = urllib.request.Request(
        "https://generativelanguage.googleapis.com/v1beta/interactions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        raw = json.loads(resp.read().decode("utf-8"))
    text = raw.get("output_text", "{}")
    return json.loads(text)
