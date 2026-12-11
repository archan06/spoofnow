import time

from fastapi.testclient import TestClient

from spoofnow.server import create_app
from spoofnow.store import Store

LOCAL = ("127.0.0.1", 50000)
PHONE = ("192.168.1.20", 50000)


def test_saved_data_round_trip(tmp_path):
    with TestClient(create_app(Store(tmp_path / "t.db")), base_url="http://127.0.0.1:8766", client=LOCAL) as c:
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


def test_phone_remote_needs_switch_and_key(tmp_path):
    store = Store(tmp_path / "t.db")
    app = create_app(store)
    with TestClient(app, base_url="http://127.0.0.1:8766", client=LOCAL) as mac, TestClient(app, base_url="http://127.0.0.1:8766", client=PHONE) as phone:
        mac.get("/api/remote")  # makes the key
        key = store.secret("remote_key")
        assert phone.get("/api/state").status_code == 403                    # remote off
        mac.patch("/api/settings", json={"remote_enabled": True})
        assert phone.get("/api/state").status_code == 403                    # no key
        assert phone.get("/api/state?key=wrong").status_code == 403
        assert phone.get(f"/api/state?key={key}").status_code == 200        # key sets a cookie
        assert phone.get("/api/state").status_code == 200                    # cookie remembered
        assert phone.get("/api/remote").status_code == 403                   # links stay Mac-only
    with TestClient(app, base_url="http://127.0.0.1:8766", client=PHONE) as stranger:
        assert stranger.get("/apple-touch-icon.png").status_code != 403    # home-screen icon needs no key
        assert stranger.get("/api/state").status_code == 403


def test_use_device_picks_a_remembered_phone(tmp_path, monkeypatch):
    monkeypatch.setattr("spoofnow.server.ADDRESSES_FILE", tmp_path / "addresses.json")  # not the real helper's file
    store = Store(tmp_path / "t.db")
    store.set_secret("devices", [{"udid": "A", "name": "Alex's iPhone", "model": None, "wifi_ip": "10.0.0.5"},
                                 {"udid": "B", "name": "Work iPhone", "model": None}])
    store.update_settings({"lid_awake": "off"})
    app = create_app(store)
    app.state.app.ensure_helper = lambda: __import__("asyncio").sleep(0)  # no root helper (password prompt) in tests
    with TestClient(app, base_url="http://127.0.0.1:8766", client=LOCAL) as c:
        assert [k["name"] for k in c.get("/api/state").json()["known"]] == ["Alex's iPhone", "Work iPhone"]
        assert c.post("/api/device/use", json={"udid": "nope"}).status_code == 409
        assert c.post("/api/device/use", json={"udid": "A"}).status_code == 200
        assert store.secret("last_udid") == "A" and store.secret("wifi_ip") == "10.0.0.5"
        c.post("/api/device/use", json={"udid": "B"})
        assert store.secret("last_udid") == "B" and store.secret("wifi_ip") is None
        assert [k["udid"] for k in c.delete("/api/devices/B").json()["known"]] == ["A"]
        assert store.secret("last_udid") is None


def test_disconnect_holds_until_connect_or_pick(tmp_path, monkeypatch):
    import json
    addresses = tmp_path / "addresses.json"
    monkeypatch.setattr("spoofnow.server.ADDRESSES_FILE", addresses)  # not the real helper's file
    store = Store(tmp_path / "t.db")
    store.set_secret("devices", [{"udid": "A", "name": "Alex's iPhone", "model": None, "wifi_ip": "10.0.0.5"}])
    store.set_secret("last_udid", "A")
    store.set_secret("wifi_ip", "10.0.0.5")
    store.update_settings({"lid_awake": "off"})
    app = create_app(store)
    app.state.app.ensure_helper = lambda: __import__("asyncio").sleep(0)  # no root helper (password prompt) in tests
    with TestClient(app, base_url="http://127.0.0.1:8766", client=LOCAL) as c:
        s = c.post("/api/device/disconnect").json()
        assert s["held"] and s["device"] is None and json.loads(addresses.read_text()) == []
        assert not app.state.app.remote_known()
        s = c.post("/api/device/connect").json()
        assert not s["held"] and json.loads(addresses.read_text()) == [{"ip": "10.0.0.5", "udid": "A"}]
        c.post("/api/device/disconnect")
        s = c.post("/api/device/use", json={"udid": "A"}).json()
        assert not s["held"] and s["waiting"] == "A"


def test_tailscale_tunnel_reads_netstat():
    from spoofnow.server import tailscale_tunnel
    out = """tcp4       0      0  *.8766                 *.*                    LISTEN
tcp4       0      0  100.64.1.2.8766        100.103.161.76.50111   ESTABLISHED
tcp4       0      0  192.168.1.251.64437    192.168.1.250.49152    ESTABLISHED"""
    assert not tailscale_tunnel(out, "100.103.161.76")  # only the phone remote page, not a tunnel
    assert tailscale_tunnel(out + "\ntcp4       0      0  100.64.1.2.64450       100.103.161.76.51524   ESTABLISHED", "100.103.161.76")


def test_default_phone_is_dialed_first_and_cleared_on_forget(tmp_path):
    store = Store(tmp_path / "t.db")
    store.set_secret("devices", [{"udid": "A", "name": "Mine", "model": None, "wifi_ip": "10.0.0.5"},
                                 {"udid": "B", "name": "Trap", "model": None, "wifi_ip": "10.0.0.9"}])
    store.set_secret("last_udid", "A")
    app = create_app(store)
    app.state.app.ensure_helper = lambda: __import__("asyncio").sleep(0)
    with TestClient(app, base_url="http://127.0.0.1:8766", client=LOCAL) as c:
        assert c.patch("/api/settings", json={"default_udid": "nope"}).status_code == 422
        assert c.patch("/api/settings", json={"default_udid": "B"}).json()["default_udid"] == "B"
        app.state.app.phone = None  # the fake phone is connected; aiming only happens with no phone
        app.state.app.aim_at_default()
        assert store.secret("last_udid") == "B" and store.secret("wifi_ip") == "10.0.0.9"
        c.delete("/api/devices/B")
        assert c.get("/api/settings").json()["default_udid"] is None


def test_rename_device_keeps_phone_name_and_model(tmp_path):
    store = Store(tmp_path / "t.db")
    store.set_secret("devices", [{"udid": "A", "name": "iPad", "model": "iPhone15,4"}])
    with TestClient(create_app(store), base_url="http://127.0.0.1:8766", client=LOCAL) as c:
        k = c.patch("/api/devices/A", json={"name": " Alex's 15 "}).json()["known"][0]
        assert k["name"] == "Alex's 15" and k["model"] == "iPhone15,4"
        assert store.secret("devices")[0]["name"] == "iPad"  # the phone's own name stays underneath
        assert c.patch("/api/devices/A", json={"name": ""}).json()["known"][0]["name"] == "iPad"


def test_missing_phone_gets_an_error_with_a_fix(tmp_path, monkeypatch):
    import asyncio
    from spoofnow import server
    monkeypatch.setattr(server, "ADDRESSES_FILE", tmp_path / "addresses.json")
    store = Store(tmp_path / "t.db")
    store.set_secret("last_udid", "A")
    store.update_settings({"phone_address": "100.1.2.3"})
    app = server.App(store)
    clock = [1000.0]
    monkeypatch.setattr(server.time, "monotonic", lambda: clock[0])
    ts = [None]
    monkeypatch.setattr(server, "tailscale_status", lambda: ts[0])

    asyncio.run(app.check_missing())
    assert app.error is None                                  # grace period: helper may still be dialing
    clock[0] += server.MISSING_GRACE
    asyncio.run(app.check_missing())
    assert app.error["code"] == "tailscale_off"
    ts[0] = {"BackendState": "Running"}
    asyncio.run(app.check_missing())
    assert app.error["code"] == "phone_unreachable"
    app.error = {"code": "locked", "message": ""}            # a specific error isn't overwritten
    asyncio.run(app.check_missing())
    assert app.error["code"] == "locked"
    app.error = {"code": "phone_unreachable", "message": ""}
    store.set_secret("hold", True)                            # Disconnect: no longer looking, error goes
    asyncio.run(app.check_missing())
    assert app.error is None


def test_top_level_frontend_files_served_through_a_symlinked_folder(tmp_path, monkeypatch):
    from spoofnow import server
    real = tmp_path / "Resources" / "dist"
    real.mkdir(parents=True)
    (real / "assets").mkdir()
    (real / "index.html").write_text("<!doctype html>")
    (real / "apple-touch-icon.png").write_bytes(b"\x89PNG")
    (tmp_path / "Frameworks").mkdir()
    (tmp_path / "Frameworks" / "dist").symlink_to(real)               # how PyInstaller lays out the .app
    monkeypatch.setattr(server, "FRONTEND", tmp_path / "Frameworks" / "dist")
    with TestClient(server.create_app(Store(tmp_path / "t.db")), base_url="http://127.0.0.1:8766", client=LOCAL) as c:
        assert c.get("/apple-touch-icon.png").content == b"\x89PNG"
        assert c.get("/../t.db").text == "<!doctype html>"            # nothing outside the frontend folder
