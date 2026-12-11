"""Fixes from the production-readiness QA pass (2026-12-11), one test per finding."""
import asyncio
import time

from fastapi.testclient import TestClient

from spoofnow import server
from spoofnow.store import Store

BASE = "http://127.0.0.1:8766"
LOCAL = ("127.0.0.1", 50000)
SHORT = {"coordinates": [[0.0, 0.0], [0.0, 0.001]], "speed_kmh": 360, "loop": False, "jitter_m": 0}  # ~4 s trip


def client(tmp_path, store=None):
    return TestClient(server.create_app(store or Store(tmp_path / "t.db")), base_url=BASE, client=LOCAL)


def wait_for(c, pred, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        st = c.get("/api/state").json()
        if pred(st):
            return st
        time.sleep(0.2)
    raise AssertionError(f"timed out; last state {st}")


def test_h2_other_sites_and_rebinding_hosts_are_refused(tmp_path):
    with client(tmp_path) as c:
        assert c.post("/api/device/disconnect", headers={"origin": "http://evil.example"}).status_code == 403
        assert c.post("/api/device/disconnect", headers={"origin": "http://localhost:8771"}).status_code == 403
        assert c.get("/api/remote", headers={"host": "evil.example:8766"}).status_code == 403  # DNS rebinding
        assert c.get("/api/state", headers={"origin": BASE}).status_code == 200                # our own page
        assert c.get("/api/state").status_code == 200                                         # no Origin: curl, app
        try:
            with c.websocket_connect("/api/ws", headers={"origin": "http://evil.example"}):
                raise AssertionError("socket from another site was accepted")
        except Exception as e:
            assert "1008" in str(e) or "WebSocketDisconnect" in type(e).__name__


def test_h3_reset_only_when_the_route_finishes(tmp_path):
    with client(tmp_path) as c:
        c.post("/api/route/start", json={**SHORT, "end_action": "reset"})
        time.sleep(1.2)
        c.post("/api/location", json={"lat": 10, "lon": 10})               # user moves on mid-route
        st = wait_for(c, lambda s: s["route"] is None)
        assert st["route_end"]["reason"] == "stopped" and not st["route_end"]["reset"]
        assert st["location"]["lat"] == 10                                  # their new spot stays
        c.post("/api/route/start", json={**SHORT, "end_action": "reset"})
        st = wait_for(c, lambda s: s["route_end"] and s["route_end"]["reason"] == "finished", 15)
        assert st["route_end"]["reset"] and st["location"] is None          # finished: real location back


def test_h4_disconnect_holds_against_location_calls(tmp_path):
    with client(tmp_path) as c:
        wait_for(c, lambda s: s["phase"] == "ready")
        c.post("/api/device/disconnect")
        r = c.post("/api/location", json={"lat": 1, "lon": 1})
        assert r.status_code == 409 and r.json()["code"] == "held"
        assert c.get("/api/state").json()["device"] is None


def test_h5_a_bad_schedule_doesnt_stop_later_ones(tmp_path):
    store = Store(tmp_path / "t.db")
    store.add_schedule(time.time() - 1, "route", {"coordinates": [[], []], "speed_kmh": 5}, "broken")  # old bad row
    app = server.App(store)
    app.phone = None
    ran = []

    async def fake_set(spot, record=True):
        ran.append(spot.lat)
    app.set_location = fake_set
    store.add_schedule(time.time() - 1, "location", {"lat": 3, "lon": 4}, "good")

    async def one_pass():
        task = asyncio.create_task(app.run_schedules())
        await asyncio.sleep(0.3)
        task.cancel()
    asyncio.run(one_pass())
    assert ran == [3] and store.schedules() == []
    assert app.error["code"] == "schedule_failed" and "broken" in app.error["message"]


def test_m1_overlapping_starts_leave_one_player(tmp_path):
    with client(tmp_path) as c:
        wait_for(c, lambda s: s["phase"] == "ready")
        app = c.app.state.app

        async def burst():
            await asyncio.gather(*(app.start_route(server.RouteStart(**SHORT)) for _ in range(6)))
        c.portal.call(burst)
        time.sleep(0.5)

        async def players():
            return sum(1 for t in asyncio.all_tasks() if t.get_coro().__qualname__.endswith("_play") and not t.done())
        assert c.portal.call(players) == 1
        st = c.get("/api/state").json()
        assert st["route"] is not None
        line = c.get("/api/route/line").json()
        assert line["id"] == st["route"]["line_id"] and len(line["coordinates"]) == 2
        c.post("/api/route/stop")
        st = c.get("/api/state").json()
        assert st["route"] is None
        time.sleep(1.5)
        assert c.get("/api/state").json()["route"] is None  # no orphan kept playing (or brought a route back)


def test_m2_bad_input_is_refused_not_a_crash(tmp_path):
    with client(tmp_path) as c:
        for body in ('{"lat": NaN, "lon": 0}', '{"lat": Infinity, "lon": 0}'):
            assert c.post("/api/location", content=body, headers={"content-type": "application/json"}).status_code == 422
        bad_routes = [{**SHORT, "coordinates": [[], []]}, {**SHORT, "coordinates": [[2.29], [2.30]]},
                      {**SHORT, "coordinates": [[500, 0], [0, 0]]}, {**SHORT, "speed_kmh": 0.01},
                      {**SHORT, "road_kmh": [10, 20]}, {**SHORT, "road_kmh": [0]}, {**SHORT, "lights": [7]},
                      {**SHORT, "coordinates": [[0, 0], [10, 10]], "speed_kmh": 1}]  # 1500 km on foot: > a week
        for body in bad_routes:
            r = c.post("/api/route/start", json=body)
            assert r.status_code == 422 and r.json()["code"] in ("invalid", "route_too_long"), body
        assert c.post("/api/route/start", json=bad_routes[-1]).json()["code"] == "route_too_long"
        assert c.post("/api/route/plan", json={"stops": [[1], [2]]}).status_code == 422
        for s in ({"units": "parsecs"}, {"theme": 123}, {"lid_awake": "banana"}, {"phone_address": 123}):
            assert c.patch("/api/settings", json=s).status_code == 422, s
        assert c.post("/api/schedules", json={"at": time.time() - 3600, "kind": "location",
                                              "payload": {"lat": 1, "lon": 1}}).status_code == 422
        assert c.post("/api/schedules", json={"at": 1e308, "kind": "location", "payload": {"lat": 1, "lon": 1}}).status_code == 422
        assert c.post("/api/places", json={"lat": 1, "lon": 1, "name": "x" * 1_000_000}).status_code == 422
        assert c.patch("/api/places/999999", json={"name": "x"}).status_code == 404
        assert c.patch("/api/devices/nope", json={"name": "x"}).status_code == 404
        assert c.delete("/api/devices/nope").status_code == 404


def test_m2_a_wrong_typed_saved_setting_doesnt_break_launch(tmp_path):
    store = Store(tmp_path / "t.db")
    store.db.execute("INSERT OR REPLACE INTO settings VALUES ('phone_address', '123')")
    store.db.execute("INSERT OR REPLACE INTO settings VALUES ('units', '\"mph\"')")
    store.db.commit()
    assert store.settings()["phone_address"] == "" and store.settings()["units"] == "mph"
    with client(tmp_path, store) as c:
        assert c.get("/api/state").status_code == 200


def test_l4_switching_the_remote_off_retires_its_key(tmp_path):
    store = Store(tmp_path / "t.db")
    with client(tmp_path, store) as c:
        c.patch("/api/settings", json={"remote_enabled": True})
        old = c.get("/api/remote").json()["links"]
        key = store.secret("remote_key")
        c.patch("/api/settings", json={"remote_enabled": False})
        c.patch("/api/settings", json={"remote_enabled": True})
        c.get("/api/remote")
        assert store.secret("remote_key") and store.secret("remote_key") != key
        assert old is not None
    with TestClient(server.create_app(store), base_url=BASE, client=("192.168.1.20", 5000)) as phone:
        assert phone.get(f"/api/state?key={key}").status_code == 403
        assert phone.get("/api/state?key=café").status_code == 403   # non-ASCII key: refused, not a 500


# ---- second QA pass ----

def test_routes_also_respect_disconnect(tmp_path):
    with client(tmp_path) as c:
        wait_for(c, lambda s: s["phase"] == "ready")
        c.post("/api/device/disconnect")
        r = c.post("/api/route/start", json=SHORT)
        assert r.status_code == 409 and r.json()["code"] == "held"
        assert c.get("/api/state").json()["route"] is None


def test_a_wrong_key_isnt_saved_as_the_cookie(tmp_path):
    store = Store(tmp_path / "t.db")
    with client(tmp_path, store) as mac:
        mac.patch("/api/settings", json={"remote_enabled": True})
        mac.get("/api/remote")
    with TestClient(server.create_app(store), base_url=BASE, client=("192.168.1.20", 5000)) as phone:
        r = phone.get("/apple-touch-icon.png?key=wrong")
        assert "sn_key" not in r.headers.get("set-cookie", "")


def test_blank_names_and_unknown_api_paths(tmp_path):
    with client(tmp_path) as c:
        pid = c.post("/api/places", json={"lat": 1, "lon": 2, "name": "   "}).json()["id"]
        assert next(p for p in c.get("/api/places").json() if p["id"] == pid)["name"] == "1.00000, 2.00000"
        assert c.patch(f"/api/places/{pid}", json={"name": "   "}).status_code == 422
        assert c.get("/api/nope").status_code == 404


def test_quitting_tells_the_helper_to_stop_keeping_the_mac_awake(tmp_path):
    awake = server.AWAKE_FILE  # conftest points it at tmp
    with client(tmp_path) as c:
        awake.write_text("1")
    assert awake.read_text() == "0"
