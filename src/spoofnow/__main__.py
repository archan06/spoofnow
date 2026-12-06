"""spoofnow            desktop window (pywebview) over the local API
spoofnow serve      API only on 127.0.0.1:8765 (frontend dev server proxies to it)
spoofnow tunneld    the root tunnel helper, started through the macOS admin prompt"""

import socket
import sys
import threading

import uvicorn


def _serve(port: int) -> uvicorn.Server:
    from .server import create_app

    return uvicorn.Server(uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_level="warning"))


def run() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "tunneld":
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
