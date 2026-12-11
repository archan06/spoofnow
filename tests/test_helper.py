"""The root helper's supervisor, with a fake pmset that records its arguments instead of changing the Mac."""
import subprocess
import sys
import time

from fastapi.testclient import TestClient

from spoofnow import server
from spoofnow.device import FakePhone
from spoofnow.store import Store


def test_supervisor_keeps_awake_on_request_and_restores_when_app_quits(tmp_path):
    awake, calls = tmp_path / "awake", tmp_path / "calls"
    awake.write_text("1")
    fake_pmset = tmp_path / "pmset"
    fake_pmset.write_text(f"#!/bin/sh\necho \"$@\" >> {calls}\n")
    fake_pmset.chmod(0o755)
    app = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(5)"])
    helper = subprocess.Popen([sys.executable, "-c", f"""
import time
from spoofnow.__main__ import _supervise
_supervise(str({app.pid}), {str(awake)!r}, ({str(fake_pmset)!r},))
time.sleep(30)
"""])
    time.sleep(1)
    assert calls.read_text().split("\n")[0] == "-a disablesleep 1"
    awake.write_text("0")
    time.sleep(2.5)
    assert calls.read_text().strip().split("\n")[-1] == "-a disablesleep 0"
    awake.write_text("1")
    time.sleep(2.5)
    app.wait()
    helper.wait(timeout=5)
    assert calls.read_text().strip().split("\n")[-2:] == ["-a disablesleep 1", "-a disablesleep 0"]  # sleep back on exit


def test_app_asks_for_lid_awake_only_while_spoofed(tmp_path, monkeypatch):
    awake = tmp_path / "awake"
    monkeypatch.setattr(server, "PhoneClass", FakePhone)
    monkeypatch.setattr(server, "AWAKE_FILE", awake)
    store = Store(tmp_path / "t.db")
    store.update_settings({"lid_awake": "spoofed"})
    with TestClient(server.create_app(store), base_url="http://127.0.0.1:8766", client=("127.0.0.1", 50000)) as c:
        assert awake.read_text() == "0"
        c.post("/api/location", json={"lat": 1, "lon": 2})
        assert awake.read_text() == "1"
        c.post("/api/location/clear")
        assert awake.read_text() == "0"
        c.patch("/api/settings", json={"lid_awake": "open"})
        assert awake.read_text() == "1"


def test_remote_port_waits_for_a_quitting_app_then_falls_back(monkeypatch):
    import socket
    import threading
    from spoofnow import __main__ as m
    held = socket.socket()
    held.bind(("0.0.0.0", 0))
    held.listen()
    monkeypatch.setattr(m, "REMOTE_PORT", held.getsockname()[1])
    assert m._remote_port(wait_s=0.6) != m.REMOTE_PORT          # still taken: any free port
    threading.Timer(0.4, held.close).start()                     # the old app finishes quitting
    assert m._remote_port(wait_s=5) == m.REMOTE_PORT


def test_service_follows_the_app_and_puts_sleep_back(tmp_path):
    """launchd starts the service while app.pid exists; it keeps the Mac awake on request, and when the app is gone
    it turns sleep back on, removes the stale pid file (so launchd doesn't restart it) and exits."""
    from spoofnow.__main__ import _app_alive
    pid_file = tmp_path / "app.pid"
    assert not _app_alive(f"@{pid_file}")                                # app never opened
    pid_file.write_text("1")                                             # launchd: alive, but not SpoofNow
    assert not _app_alive(f"@{pid_file}")
    app = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(4)  # spoofnow app stand-in"])
    pid_file.write_text(str(app.pid))
    assert _app_alive(f"@{pid_file}")
    awake, calls = tmp_path / "awake", tmp_path / "calls"
    awake.write_text("1")
    fake_pmset = tmp_path / "pmset"
    fake_pmset.write_text(f"#!/bin/sh\necho \"$@\" >> {calls}\n")
    fake_pmset.chmod(0o755)
    helper = subprocess.Popen([sys.executable, "-c", f"""
import time
from spoofnow.__main__ import _supervise
_supervise("@{pid_file}", {str(awake)!r}, ({str(fake_pmset)!r},), service=True)
time.sleep(30)
"""])
    time.sleep(1.5)
    assert calls.read_text().split("\n")[0] == "-a disablesleep 1"
    app.wait()                                                           # app crashes / quits
    helper.wait(timeout=6)
    assert calls.read_text().strip().split("\n")[-1] == "-a disablesleep 0"
    assert not pid_file.exists()


def test_a_fresh_helper_puts_sleep_back_when_no_app_runs(tmp_path):
    """A helper killed while sleep was off leaves it off; the next one must turn it back on even if it never set it."""
    calls = tmp_path / "calls"
    fake_pmset = tmp_path / "pmset"
    fake_pmset.write_text(f"#!/bin/sh\necho \"$@\" >> {calls}\n")
    fake_pmset.chmod(0o755)
    helper = subprocess.Popen([sys.executable, "-c", f"""
import time
from spoofnow.__main__ import _supervise
_supervise("@{tmp_path / 'app.pid'}", None, ({str(fake_pmset)!r},), service=True)
time.sleep(30)
"""])
    helper.wait(timeout=6)
    assert calls.read_text().strip() == "-a disablesleep 0"


def test_remote_port_skips_a_port_another_app_listens_on_locally(monkeypatch):
    import socket
    from spoofnow import __main__ as m
    other = socket.socket()
    other.bind(("127.0.0.1", 0))
    other.listen()
    monkeypatch.setattr(m, "REMOTE_PORT", other.getsockname()[1])
    try:
        assert m._remote_port(wait_s=0.6) != m.REMOTE_PORT
    finally:
        other.close()
