import time

from fastapi.testclient import TestClient

from spoofnow import server
from spoofnow.device import FakePhone
from spoofnow.store import Store


def test_route_plays_pauses_and_stops(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "PhoneClass", FakePhone)
    with TestClient(server.create_app(Store(tmp_path / "t.db")), base_url="http://127.0.0.1:8766", client=("127.0.0.1", 50000)) as c:
        # ~111 m north at 360 km/h (100 m/s): a few seconds with speeding up and braking
        body = {"coordinates": [[0.0, 0.0], [0.0, 0.001]], "speed_kmh": 360, "loop": False, "jitter_m": 0}
        assert c.post("/api/route/start", json=body).status_code == 200
        time.sleep(1.3)
        st = c.get("/api/state").json()
        assert st["route"]["total"] >= 3 and st["route"]["index"] >= 1
        assert st["phase"] == "ready" and st["location"]["lat"] > 0
        c.post("/api/route/pause")
        idx = c.get("/api/state").json()["route"]["index"]
        time.sleep(1.2)
        assert c.get("/api/state").json()["route"]["index"] == idx  # paused means no ticks
        c.post("/api/route/stop")
        st = c.get("/api/state").json()
        assert st["route"] is None and st["location"] is not None  # phone stays at the last point
        assert c.post("/api/location/clear").json()["location"] is None


def test_phone_gets_ready_on_its_own(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "PhoneClass", FakePhone)
    with TestClient(server.create_app(Store(tmp_path / "t.db")), base_url="http://127.0.0.1:8766", client=("127.0.0.1", 50000)) as c:
        time.sleep(1)  # FakePhone.prepare takes 0.5 s
        assert c.get("/api/state").json()["phase"] == "ready"


def test_auto_ready_can_be_turned_off(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "PhoneClass", FakePhone)
    store = Store(tmp_path / "t.db")
    store.update_settings({"auto_ready": False})
    with TestClient(server.create_app(store), base_url="http://127.0.0.1:8766", client=("127.0.0.1", 50000)) as c:
        time.sleep(1)
        assert c.get("/api/state").json()["phase"] == "found"


def test_traffic_lights_map_to_route_points_and_survive_an_outage(monkeypatch):
    coords = [[0.0, 0.0], [0.0, 0.001], [0.0, 0.002], [0.0, 0.003]]

    class Reply:
        def json(self):
            return {"elements": [{"id": 7, "lat": 0.00200001, "lon": 0.0}]}
    monkeypatch.setattr(server.requests, "post", lambda *a, **k: Reply())
    assert server.traffic_lights([5, 6, 7, 8], coords) == [2]

    def down(*a, **k):
        raise server.requests.ConnectionError("busy")
    monkeypatch.setattr(server.requests, "post", down)
    assert server.traffic_lights([5, 6, 7, 8], coords) is None
