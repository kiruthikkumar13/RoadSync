from fastapi.testclient import TestClient
from apps.api.main import app

client = TestClient(app)


def test_health():
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json()["ok"] is True


def test_list_surveys_and_exports():
    res = client.get("/api/surveys")
    assert res.status_code == 200
    items = res.json()["items"]
    assert len(items) >= 1
    sid = items[0]["id"]

    geo = client.get(f"/api/exports/{sid}.geojson")
    assert geo.status_code == 200
    assert geo.json()["type"] == "FeatureCollection"

    kml = client.get(f"/api/exports/{sid}.kml")
    assert kml.status_code == 200
    assert "http://www.opengis.net/kml/2.2" in kml.text

    kmz = client.get(f"/api/exports/{sid}.kmz")
    assert kmz.status_code == 200
    assert kmz.content[:2] == b"PK"


def test_auth_and_rbac_verify():
    # Field officer cannot verify a survey
    f_login = client.post("/api/auth/login", json={"email": "field.kk@drda.tn.gov.in", "password": "Drda@2026"})
    assert f_login.status_code == 200
    f_tok = f_login.json()["access_token"]

    denied = client.patch("/api/surveys/srv_ngl_01/verify", headers={"Authorization": f"Bearer {f_tok}"})
    assert denied.status_code == 403

    # AE Engineer can verify
    ae_login = client.post("/api/auth/login", json={"email": "ae.roads@drda.tn.gov.in", "password": "Drda@2026"})
    assert ae_login.status_code == 200
    ae_tok = ae_login.json()["access_token"]

    ok = client.patch("/api/surveys/srv_ngl_01/verify", headers={"Authorization": f"Bearer {ae_tok}"})
    assert ok.status_code == 200
    assert ok.json()["status"] == "verified"
