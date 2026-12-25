from __future__ import annotations

import sys
import time
from typing import Any

try:
    import cv2  # type: ignore
    import numpy as np  # type: ignore
except ImportError:  # pragma: no cover
    cv2 = None
    np = None


def classify_road_surface(frame_bgr: Any, lane_ref_m: float = 3.75) -> dict[str, Any]:
    """
    Stage 1 & 2: Verify whether the camera frame shows a drivable road and
    classify into highway, tar_road, mud_road, off_road, or not_road,
    plus scanline carriageway width estimation in meters.
    """
    if cv2 is None or np is None:
        raise RuntimeError("Install opencv-python-headless and numpy to run OpenCV classification.")

    h, w = frame_bgr.shape[:2]
    roi = frame_bgr[int(h * 0.40) : int(h * 0.88), int(w * 0.06) : int(w * 0.94)]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)

    mean_l = float(np.mean(gray))
    std_l = float(np.std(gray))
    if std_l < 10.0 or mean_l < 24.0 or mean_l > 228.0:
        return {"is_road": False, "road_type": "not_road", "confidence": 0.86, "estimated_width_m": 0.0}

    sat = hsv[:, :, 1] / 255.0
    hue = hsv[:, :, 0]  # OpenCV 0..179

    green_ratio = float(np.mean((hue >= 34) & (hue <= 85) & (sat > 0.24)))
    earth_ratio = float(np.mean(((hue <= 28) | (hue >= 165)) & (sat >= 0.14) & (sat <= 0.65)))
    asphalt_ratio = float(np.mean((sat < 0.20) & (gray >= 32) & (gray <= 185)))
    stripe_ratio = float(np.mean((sat < 0.16) & (gray > 195)))

    if green_ratio > 0.56 and asphalt_ratio < 0.20 and earth_ratio < 0.22:
        return {"is_road": False, "road_type": "not_road", "confidence": 0.84, "estimated_width_m": 0.0}

    if asphalt_ratio >= 0.42 and stripe_ratio >= 0.01 and green_ratio < 0.26:
        road_type = "highway"
        est_w = min(11.0, max(5.5, lane_ref_m * 1.9))
    elif asphalt_ratio >= 0.34:
        road_type = "tar_road"
        est_w = min(6.0, max(3.1, lane_ref_m))
    elif earth_ratio >= 0.25:
        road_type = "mud_road"
        est_w = 3.4
    else:
        road_type = "off_road"
        est_w = 2.8

    return {
        "is_road": True,
        "road_type": road_type,
        "confidence": round(min(0.95, 0.64 + max(asphalt_ratio, earth_ratio) * 0.35), 2),
        "estimated_width_m": round(est_w, 2),
    }


def detect_defects_opencv(
    frame_bgr: Any, sensitivity: float = 0.65, lane_ref_m: float = 3.75
) -> dict[str, Any]:
    """
    Runs road verification first, skips defect detection on non-road frames,
    and adapts thresholds for highway, tar_road, mud_road, and off_road surfaces.
    """
    road = classify_road_surface(frame_bgr, lane_ref_m=lane_ref_m)
    if not road["is_road"]:
        return {"road": road, "detections": []}

    h, w = frame_bgr.shape[:2]
    roi_y0 = int(h * 0.40)
    roi = frame_bgr[roi_y0 : int(h * 0.88), :]
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    blurred = cv2.GaussianBlur(clahe.apply(gray), (5, 5), 0)

    is_unpaved = road["road_type"] in ("mud_road", "off_road")
    canny_low = max(28, int((85 if is_unpaved else 70) - sensitivity * 36))
    edges = cv2.Canny(blurred, canny_low, canny_low * 2)

    block_size = 31 if min(roi.shape[:2]) > 64 else 15
    dark_mask = cv2.adaptiveThreshold(
        blurred,
        255,
        cv2.ADAPTIVE_THRESH_MEAN_C,
        cv2.THRESH_BINARY_INV,
        block_size,
        int((28 if is_unpaved else 22) - sensitivity * 10),
    )
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    combined = cv2.morphologyEx(cv2.bitwise_or(edges, dark_mask), cv2.MORPH_CLOSE, kernel)

    contours, _ = cv2.findContours(combined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    detections: list[dict[str, Any]] = []
    min_area = (w * h) * (0.005 - sensitivity * 0.002)

    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < min_area or area > (w * h) * 0.45:
            continue
        x, y, bw, bh = cv2.boundingRect(cnt)
        aspect = bw / max(1.0, float(bh))
        solidity = area / max(1.0, float(bw * bh))

        if solidity > 0.42 and 0.45 < aspect < 2.2:
            defect_type = "pothole"
            severity = "critical" if area > (w * h) * 0.04 else "high"
        elif not is_unpaved and (aspect > 2.4 or aspect < 0.42):
            defect_type = "crack"
            severity = "moderate"
        else:
            defect_type = "edge_failure" if (x < w * 0.14 or x + bw > w * 0.86) else "pothole"
            severity = "moderate"

        detections.append(
            {
                "defect_type": defect_type,
                "severity": severity,
                "confidence": round(min(0.95, 0.58 + solidity * 0.35), 2),
                "bbox": {
                    "x": round(x / w, 3),
                    "y": round((y + roi_y0) / h, 3),
                    "w": round(bw / w, 3),
                    "h": round(bh / h, 3),
                },
            }
        )

    return {"road": road, "detections": sorted(detections, key=lambda d: d["confidence"], reverse=True)[:5]}


def run_live_camera_loop(camera_index: int = 0, cooldown_sec: float = 1.8) -> None:
    if cv2 is None:
        raise RuntimeError("OpenCV (cv2) is required.")
    cap = cv2.VideoCapture(camera_index)
    last_beep = 0.0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            res = detect_defects_opencv(frame)
            road = res["road"]
            found = res["detections"]
            if (not road["is_road"] or found) and (time.time() - last_beep) >= cooldown_sec:
                sys.stdout.write("\a")
                sys.stdout.flush()
                last_beep = time.time()
            label = (
                f"{road['road_type']} ({road['estimated_width_m']}m)"
                if road["is_road"]
                else "ALERT: NOT A ROAD"
            )
            cv2.putText(frame, label, (14, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)
            cv2.imshow("MotoSurvey DRDA — Live OpenCV Scanner", frame)
            if cv2.waitKey(1) & 0xFF == ord("q"):
                break
    finally:
        cap.release()
        cv2.destroyAllWindows()


if __name__ == "__main__":
    run_live_camera_loop()
