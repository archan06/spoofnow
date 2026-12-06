"""spoofnow            desktop window (pywebview) over the local API
spoofnow serve      API only on 127.0.0.1:8765 (frontend dev server proxies to it)
spoofnow tunneld LOG  the root tunnel helper, started through the macOS admin prompt"""

import faulthandler
import os
import socket
import sys
import threading
import time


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


def _serve(port: int):
    import uvicorn

    from .server import create_app

    return uvicorn.Server(uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_level="warning"))


def run() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "tunneld":
        if len(sys.argv) > 2:
            _daemonize(sys.argv[2])
        from pymobiledevice3.__main__ import main

        sys.argv = ["pymobiledevice3", "remote", "tunneld"]
        sys.exit(main())
    elif cmd == "serve":
        _serve(8765).run()
    else:
        import webview

        with socket.socket() as s:  # a free port, so two copies never collide
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        server = _serve(port)
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        while not server.started:
            thread.join(0.05)
        webview.create_window("SpoofNow", f"http://127.0.0.1:{port}/", width=1280, height=820,
                              min_size=(720, 520), background_color="#10161A")
        webview.start()
        server.should_exit = True  # runs the API shutdown: restore location, stop tunneld
        thread.join(15)


if __name__ == "__main__":
    run()
