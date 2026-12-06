import time

from fastapi.testclient import TestClient

from spoofnow.server import create_app
from spoofnow.store import Store


def test_saved_data_round_trip(tmp_path):
    with TestClient(create_app(Store(tmp_path / "t.db"))) as c:
        pid = c.post("/api/places", json={"lat": 1, "lon": 2, "name": "Home"}).json()["id"]
        c.patch(f"/api/places/{pid}", json={"name": "Cabin"})
        assert c.get("/api/places").json()[0]["name"] == "Cabin"
        assert c.patch("/api/settings", json={"units": "mph", "evil": 1}).json()["units"] == "mph"
        assert "evil" not in c.get("/api/settings").json()
        assert c.post("/api/schedules", json={"at": time.time() + 999, "kind": "location",
                                              "payload": {"lat": 999, "lon": 0}}).status_code == 422
        assert c.post("/api/location", json={"lat": 200, "lon": 0}).status_code == 422
        st = c.get("/api/state").json()
        assert st["location"] is None and st["route"] is None
