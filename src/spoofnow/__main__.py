"""spoofnow            desktop window (pywebview) over the local API
spoofnow serve      API only on 127.0.0.1:8765 (frontend dev server proxies to it)
spoofnow tunneld LOG [ADDRESSES [APP_PID [AWAKE_FILE]]]  the root tunnel helper, started through the macOS admin prompt"""

import contextlib
import faulthandler
import os
import socket
import sys
import threading
import time
from pathlib import Path


def _daemonize(log: str) -> None:
    """Detach into a new session so tunneld outlives the admin prompt's shell, which takes its children with it.
    Runs before any heavy import, so nothing is lost if the shell goes away early."""
    if os.fork():
        os._exit(0)
    os.setsid()
    if os.fork():
        os._exit(0)
    out = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
    os.dup2(os.open(os.devnull, os.O_RDONLY), 0)
    os.dup2(out, 1)
    os.dup2(out, 2)
    sys.stdout = os.fdopen(1, "w", buffering=1)
    sys.stderr = os.fdopen(2, "w", buffering=1)
    faulthandler.enable()  # a hard crash still leaves a trace in the log
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} tunneld starting (pid {os.getpid()}, uid {os.getuid()})")


REMOTE_PORT = 8766  # fixed, so a phone bookmark keeps working


PMSET = ("/usr/bin/pmset",)


def _app_alive(pid: str) -> bool:
    """pid is a number, or "@<file>" holding the app's current pid (the boot service outlives app launches)."""
    try:
        n = int(Path(pid[1:]).read_text().strip()) if pid.startswith("@") else int(pid)
        os.kill(n, 0)
        return True
    except PermissionError:
        return True  # alive, owned by someone else
    except (OSError, ValueError):
        return False


def _supervise(pid: str, awake_file: str | None = None, pmset: tuple[str, ...] = PMSET, service: bool = False) -> None:
    """Runs beside tunneld as root: keeps the Mac awake with the lid closed while the app asks for it
    (awake_file holds "1" or "0"). When the app is gone (quit or crash) sleep goes back on first; the helper the app
    started then ends (tunneld's /shutdown doesn't work in the daemonized helper), the boot service keeps waiting."""
    import subprocess

    applied = None

    def apply(on: bool) -> None:
        nonlocal applied
        if on != applied:
            subprocess.run([*pmset, "-a", "disablesleep", "1" if on else "0"], capture_output=True)
            applied = on

    def watch() -> None:
        while True:
            if not _app_alive(pid):
                if applied:
                    apply(False)
                if not service:
                    os._exit(0)  # the kernel closes the tunnels with the process
            elif awake_file:
                try:
                    with open(awake_file) as f:
                        apply(f.read().strip() == "1")
                except OSError:
                    apply(False)
            time.sleep(2)

    threading.Thread(target=watch, daemon=True, name="supervise-app").start()


def _remote_port(wait_s: float = 15) -> int:
    """8766 if it frees up within wait_s (uvicorn sets SO_REUSEADDR, so TIME_WAIT doesn't count), else any free port."""
    deadline = time.monotonic() + wait_s
    while True:
        with socket.socket() as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("0.0.0.0", REMOTE_PORT))
                return REMOTE_PORT
            except OSError:
                if time.monotonic() >= deadline:
                    s.bind(("0.0.0.0", 0))
                    return s.getsockname()[1]
        time.sleep(0.5)


def _serve(port: int, host: str = "127.0.0.1"):
    import uvicorn

    from .server import create_app

    return uvicorn.Server(uvicorn.Config(create_app(), host=host, port=port, log_level="warning"))


def run() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    # tunneld: started by the app through the admin prompt, ends with the app.
    # tunneld-service: started by launchd at boot (packaging/install.sh), no password; idle while the app is closed.
    if cmd in ("tunneld", "tunneld-service"):
        service = cmd == "tunneld-service"
        if service:  # launchd keeps track of it and sends its output to the log
            faulthandler.enable()
            print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} tunneld service starting (pid {os.getpid()})", flush=True)
        elif len(sys.argv) > 2:
            _daemonize(sys.argv[2])
        pid = sys.argv[4] if len(sys.argv) > 4 else None
        if len(sys.argv) > 3:  # phones at remembered Wi-Fi addresses; root has its own home, so the path comes in
            from .remote_tunnel import install

            install(sys.argv[3], alive=(lambda: _app_alive(pid)) if pid else None)
        if pid:
            _supervise(pid, sys.argv[5] if len(sys.argv) > 5 else None, service=service)
        from pymobiledevice3.__main__ import main

        sys.argv = ["pymobiledevice3", "remote", "tunneld"]
        sys.exit(main())
    elif cmd == "serve":
        _serve(8765).run()
    else:
        import logging

        import webview

        log_dir = Path.home() / "Library/Logs/SpoofNow"
        log_dir.mkdir(parents=True, exist_ok=True)  # timings of finding and readying phones, for slow-connect reports
        logging.basicConfig(filename=log_dir / "app.log", level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
        logging.getLogger("pymobiledevice3").setLevel(logging.WARNING)
        from .device import APP_PID_FILE

        with contextlib.suppress(OSError):  # the boot service reads it to know the app is open
            APP_PID_FILE.parent.mkdir(parents=True, exist_ok=True)
            APP_PID_FILE.write_text(str(os.getpid()))

        # All interfaces, so the phone remote can reach it; server.py refuses anything not from this Mac unless
        # the remote is switched on and the request has the key. Falls back to a free port if 8766 stays taken;
        # waits first, because a SpoofNow that is still quitting (restoring the location) holds it for a few seconds.
        port = _remote_port()
        server = _serve(port, "0.0.0.0")
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        while not server.started:
            thread.join(0.05)
        webview.create_window("SpoofNow", f"http://127.0.0.1:{port}/", width=1280, height=820,
                              min_size=(720, 520), background_color="#10161A")
        webview.start()
        server.should_exit = True  # runs the API shutdown: restore location, stop tunneld
        thread.join(15)
        with contextlib.suppress(OSError):  # a stale pid could be reused by another process
            APP_PID_FILE.unlink()


if __name__ == "__main__":
    run()
