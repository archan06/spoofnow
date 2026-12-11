"""FastAPI backend on 127.0.0.1: device state, location, routes, saved data, live status over a WebSocket."""

import asyncio
import contextlib
import hmac
import ipaddress
import math
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

import requests
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator
from pymobiledevice3 import usbmux

from . import geo
from .device import (ADDRESSES_FILE, AWAKE_FILE, HELPER_VERSION, DeviceError, FakePhone, Phone, explain,
                     outdated_helpers, service_version, start_tunneld, stop_tunneld, tunnel_udids, tunneld_running)
from .store import DATA_DIR, Store

TAILSCALE_CLI = ["/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]

USER_AGENT = "SpoofNow/0.1 (personal desktop app)"
OSRM = {"walk": "routed-foot", "cycle": "routed-bike", "drive": "routed-car"}
DEFAULT_SPEED = {"walk": 5.0, "cycle": 15.0, "drive": 50.0}
# Failures that need the user (cancelled password, Developer Mode, declined Trust): no automatic retry until
# the phone is unplugged and plugged back in. Everything else (locked, timeout) retries every AUTO_RETRY seconds.
NO_AUTO_RETRY = {"tunnel_cancelled", "tunnel_failed", "developer_mode_off", "pairing_denied"}
AUTO_RETRY = 15
PhoneClass = FakePhone if os.environ.get("SPOOFNOW_FAKE_DEVICE") else Phone
FRONTEND = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2])) / "frontend" / "dist"


STRICT = ConfigDict(allow_inf_nan=False)  # NaN/Infinity would pass the range checks and break the maths later
MAX_ROUTE_POINTS = 20_000  # coordinates in a route line (a cross-country drive from OSRM is a few thousand)
MAX_TRIP_S = 7 * 86400  # longest simulated trip: one point per second, so this bounds memory too


def _lonlat(p: list[float]) -> list[float]:
    if not (-180 <= p[0] <= 180 and -90 <= p[1] <= 90):
        raise ValueError("coordinates out of range ([lon, lat])")
    return p


LonLat = Annotated[list[Annotated[float, Field(allow_inf_nan=False)]], Field(min_length=2, max_length=2), AfterValidator(_lonlat)]


class Spot(BaseModel):
    model_config = STRICT
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    # blank names become None (shown as the coordinates) instead of an empty chip
    name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] | None = None

    @model_validator(mode="after")
    def _blank_name(self):
        if not self.name:
            self.name = None
        return self


class RoutePlan(BaseModel):
    stops: list[LonLat] = Field(min_length=2, max_length=25)
    mode: str = "walk"


class RouteStart(BaseModel):
    model_config = STRICT
    coordinates: list[LonLat] = Field(min_length=2, max_length=MAX_ROUTE_POINTS)
    speed_kmh: float = Field(ge=1, le=1000)
    loop: bool = False
    jitter_m: float = Field(default=0, ge=0, le=50)
    mode: str = Field(default="walk", pattern="^(walk|cycle|drive)$")
    road_kmh: list[Annotated[float, Field(gt=0, le=1000)]] | None = None  # one per segment (speed limits): "realistic speed"; None = steady speed_kmh
    lights: list[int] | None = None  # traffic lights, as indices into coordinates
    end_action: Literal["stay", "reset"] = "stay"  # at the end of a non-looping route: stay there, or real location back

    @model_validator(mode="after")
    def _fits(self):
        n = len(self.coordinates)
        if self.road_kmh is not None and len(self.road_kmh) != n - 1:
            raise ValueError("road_kmh needs one speed per segment")
        if self.lights and not all(0 <= i < n for i in self.lights):
            raise ValueError("lights must be indices into coordinates")
        slowest = min(self.road_kmh) if self.road_kmh else self.speed_kmh
        length = sum(geo.dist(a, b) for a, b in zip(self.coordinates, self.coordinates[1:]))
        if length / (slowest / 3.6) > MAX_TRIP_S:
            raise ValueError("route_too_long: this trip would take more than a week at that speed")
        return self


class SettingsPatch(BaseModel):
    """Every setting with its type, so a bad value is refused here instead of breaking the next launch."""
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)
    restore_on_quit: bool | None = None
    units: Literal["kmh", "mph"] | None = None
    jitter_m: float | None = Field(default=None, ge=0, le=50)
    theme: Literal["dark", "light", "system"] | None = None
    remote_enabled: bool | None = None
    phone_address: str | None = Field(default=None, max_length=64)
    auto_ready: bool | None = None
    lid_awake: Literal["off", "spoofed", "open"] | None = None
    default_udid: str | None = Field(default=None, max_length=64)


class Rename(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class Nickname(BaseModel):
    name: str = Field(max_length=60)  # empty: back to the phone's own name


class UseDevice(BaseModel):
    udid: str = Field(min_length=1, max_length=64)


class Schedule(BaseModel):
    model_config = STRICT
    at: float  # unix seconds, in the future (checked in the endpoint: "now" moves)
    kind: str = Field(pattern="^(location|route)$")
    payload: dict
    label: str | None = Field(default=None, max_length=200)


def tailscale_tunnel(netstat: str, ip: str) -> bool:
    """True if netstat shows a connection this Mac opened to ip (not one the phone opened to a port we listen on)."""
    rows = [line.split() for line in netstat.splitlines() if line.startswith("tcp")]
    listening = {r[3].rsplit(".", 1)[-1] for r in rows if len(r) > 5 and r[5] == "LISTEN"}
    return any(len(r) > 5 and r[5] == "ESTABLISHED" and r[4].rsplit(".", 1)[0] == ip
               and r[3].rsplit(".", 1)[-1] not in listening for r in rows)


def tailscale_status() -> dict | None:
    """`tailscale status --json`, or None when Tailscale isn't installed or isn't running on this Mac."""
    exe = shutil.which("tailscale") or next((p for p in TAILSCALE_CLI if Path(p).exists()), None)
    if not exe:
        return None
    try:
        data = json.loads(subprocess.run([exe, "status", "--json"], capture_output=True, text=True, timeout=5).stdout)
    except (subprocess.SubprocessError, OSError, ValueError):
        return None
    return data if data.get("BackendState") == "Running" else None


# A remembered phone that hasn't answered for this long gets an error that says why and what to do.
MISSING_GRACE = 30
MISSING_CODES = {"tailscale_off", "phone_unreachable"}

log = logging.getLogger("spoofnow.app")


class App:
    """All live state. Device calls go through one lock so the route player and buttons never interleave."""

    def __init__(self, store: Store):
        self.store = store
        self.phone: Phone | None = None
        self.phase = "disconnected"  # disconnected | found | connecting | ready
        self.error: dict | None = None
        self.location: dict | None = None
        self.route: dict | None = None
        self.clients: set[WebSocket] = set()
        self.lock = asyncio.Lock()
        self.route_task: asyncio.Task | None = None
        self.route_lock = asyncio.Lock()
        self.route_line: dict | None = None  # {id, coordinates}: fetched once by the UI, not sent every tick (M5)
        self.route_end: dict | None = None  # {reason: finished|stopped, reset, at}: how the last route ended
        self.resume = asyncio.Event()
        self.caffeinate: subprocess.Popen | None = None
        self.auto_task: asyncio.Task | None = None
        self.wifi_task: asyncio.Task | None = None
        self.awake_written: bool | None = None
        self.auto_next = 0.0
        self.link: str | None = None  # usb | wifi | tailscale: how the current phone is reached
        self.wanted: tuple[str, float] | None = None  # (udid, until): a phone picked from the list, waited for
        self.missing_since: float | None = None  # when we started looking for a remembered phone that isn't here

    def state(self):
        return {
            "phase": self.phase,
            "device": self.phone and {**self.phone.info, "name": self.nickname(self.phone.info.get("udid")) or self.phone.info.get("name")},
            "error": self.error,
            "location": self.location,
            "route": self.route and {k: v for k, v in self.route.items() if k != "points"},
            "route_end": self.route_end,
            "known": [{**{k: d.get(k) for k in ("udid", "model", "wifi_allowed")}, "name": d.get("nickname") or d.get("name")}
                      for d in self.store.secret("devices") or []],
            "held": self.held(),
            "link": self.link if self.phone else None,
            "waiting": None if self.phone or not self.wanted or time.monotonic() > self.wanted[1] else self.wanted[0],
        }

    def nickname(self, udid) -> str | None:
        """The name the user gave a phone in SpoofNow (the phone's own name is kept and shown when there is none)."""
        return next((d.get("nickname") for d in self.store.secret("devices") or [] if d["udid"] == udid), None)

    def held(self) -> bool:
        """The user pressed Disconnect: don't connect to any phone until they pick one or press Connect."""
        return bool(self.store.secret("hold"))

    def sync_awake(self):
        """Tell the root helper whether to keep the Mac awake with the lid closed (it polls the file)."""
        mode = self.store.settings()["lid_awake"]
        want = mode == "open" or (mode == "spoofed" and (self.location is not None or self.route is not None))
        if want != self.awake_written:
            with contextlib.suppress(OSError):
                AWAKE_FILE.write_text("1" if want else "0")
                self.awake_written = want

    def remote_known(self) -> bool:
        st = self.store
        return not self.held() and bool(st.secret("last_udid") and (st.secret("wifi_ip") or str(st.settings()["phone_address"] or "").strip()))

    async def ensure_helper(self):
        """Lid-closed wake and phones away from the cable (remembered Wi-Fi/Tailscale addresses, which only the
        helper dials) need the root helper before any phone shows up (asks for the password)."""
        if PhoneClass is FakePhone or (self.store.settings()["lid_awake"] == "off" and not self.remote_known()):
            return
        version = await asyncio.to_thread(service_version)
        if version:  # boot service: never ask for the password; launchd restarts it if it died
            if version != HELPER_VERSION:
                log.warning(f"boot service runs {version}, this build wants {HELPER_VERSION}: run packaging/install.sh")
            return
        stale = await asyncio.to_thread(outdated_helpers)
        if stale or not await tunneld_running():
            await asyncio.to_thread(start_tunneld, stale)

    async def broadcast(self):
        self.sync_awake()
        msg = self.state()
        for ws in list(self.clients):
            try:
                await ws.send_json(msg)
            except Exception:
                self.clients.discard(ws)

    def fail(self, e: BaseException) -> DeviceError:
        err = explain(e)
        self.error = {"code": err.code, "message": err.message}
        return err

    # ---- device ----
    async def watch_devices(self):
        """Notice a phone being plugged in or unplugged; connecting (password prompt) waits for the user."""
        if PhoneClass is FakePhone:
            self.phone, self.phase = FakePhone(), "found"
            await self.phone.connect()
            self.maybe_auto_ready()
            return await self.broadcast()
        while True:
            with contextlib.suppress(Exception):
                devices = await usbmux.list_devices()
                usb = {d.serial for d in devices if d.is_usb}
                serials = {d.serial for d in devices} | await tunnel_udids()  # Wi-Fi phones show up only in tunneld
                udid = self.phone and self.phone.info.get("udid")
                if self.phone and udid not in serials and not self.route_task:
                    t = time.monotonic()
                    await self.drop_phone()
                    log.info(f"{udid} gone; let go in {time.monotonic() - t:.1f}s")
                elif self.phone and udid in serials:
                    if (udid in usb) != (self.phone.info.get("connection") == "usb"):
                        await self.switch_link()
                # a phone picked from the list: wait up to 60 s for it instead of grabbing another one
                want = self.wanted and time.monotonic() < self.wanted[1] and self.wanted[0]
                if not self.phone and serials and not self.held() and not (want and want not in serials):
                    last = self.store.secret("last_udid")
                    async with self.lock:
                        phone = Phone()
                        try:
                            t = time.monotonic()
                            default = self.store.settings()["default_udid"]
                            await phone.connect(want or next((u for u in (default, last) if u and u in serials), None))
                            log.info(f"found {phone.info.get('udid')} ({phone.info.get('connection')}) in {time.monotonic() - t:.1f}s")
                            self.phone, self.phase, self.error = phone, "found", None
                            self.remember_phone()
                        except Exception as e:  # e.g. locked or not trusted yet: show it, retry next tick
                            await phone.close()
                            self.fail(e)
                    await self.broadcast()
                await self.check_missing()
                self.maybe_auto_ready()
                link = await self.current_link()
                if link != self.link:
                    self.link = link
                    await self.broadcast()
            await asyncio.sleep(3)

    async def check_missing(self):
        """Looking for a phone (remembered address or picked from the list) and nothing has answered for a while:
        say why instead of showing nothing."""
        looking = not self.phone and not self.held() and (self.remote_known() or bool(self.wanted))
        if not looking:
            self.missing_since = None
            if self.error and self.error["code"] in MISSING_CODES:
                self.error = None
                await self.broadcast()
            return
        now = time.monotonic()
        self.missing_since = self.missing_since or now
        if now - self.missing_since < MISSING_GRACE or (self.error and self.error["code"] not in MISSING_CODES):
            return  # still in the grace period, or a more specific error (locked, password...) is showing
        code = await self.why_missing()
        if not self.error or self.error["code"] != code:
            self.error = {"code": code, "message": ""}
            await self.broadcast()

    async def why_missing(self) -> str:
        if self.store.settings()["phone_address"].strip() and not await asyncio.to_thread(tailscale_status):
            return "tailscale_off"
        return "phone_unreachable"

    async def start_helper(self):
        """ensure_helper at launch: a cancelled password or failed start shows in the UI instead of vanishing."""
        try:
            await self.ensure_helper()
        except Exception as e:
            self.fail(e)
            await self.broadcast()

    async def current_link(self) -> str | None:
        """USB, home Wi-Fi or Tailscale: a Wi-Fi phone counts as Tailscale while the Mac holds a connection it
        opened to the phone's Tailscale address (the tunnel)."""
        if not self.phone:
            return None
        if self.phone.info.get("connection") != "wifi":
            return "usb"
        ts = self.store.settings()["phone_address"].strip()
        if not ts:
            return "wifi"
        out = await asyncio.to_thread(subprocess.run, ["netstat", "-an", "-p", "tcp"], capture_output=True, text=True)
        return "tailscale" if tailscale_tunnel(out.stdout, ts) else "wifi"

    def write_addresses(self):
        """Tell the root tunnel helper where to dial the phone when it isn't found on its own: its last Wi-Fi
        address (some networks block the Bonjour announcement) and its Tailscale address (away from home)."""
        udid = self.store.secret("last_udid")
        ips = [] if self.held() else [self.store.secret("wifi_ip"), self.store.settings()["phone_address"].strip()]
        with contextlib.suppress(OSError):
            ADDRESSES_FILE.write_text(json.dumps([{"ip": ip, "udid": udid} for ip in ips if ip and udid]))

    def remember_phone(self):
        """Keep the phone in the device list (most recent first) and make it the one the helper dials."""
        info = self.phone and self.phone.info
        udid = info and info.get("udid")
        if not udid or udid == "fake":
            return
        devices = self.store.secret("devices") or []
        old = next((d for d in devices if d["udid"] == udid), None)
        if old is None:  # first time in the list; the phone from before this list keeps its saved Wi-Fi address
            old = {"wifi_ip": self.store.secret("wifi_ip")} if udid == self.store.secret("last_udid") else {}
        devices = [{**old, "udid": udid, "name": info.get("name"), "model": info.get("model")}] + [d for d in devices if d["udid"] != udid]
        self.store.set_secret("devices", devices)
        if udid != self.store.secret("last_udid"):
            self.store.set_secret("last_udid", udid)
            self.store.set_secret("wifi_ip", old.get("wifi_ip"))
            self.write_addresses()

    def aim_at_default(self):
        """No phone yet: have the helper dial the default phone's addresses (not just the last one used)."""
        default = self.store.settings()["default_udid"]
        d = next((d for d in self.store.secret("devices") or [] if d["udid"] == default), None)
        if self.phone or self.held() or not d or default == self.store.secret("last_udid"):
            return
        self.store.set_secret("last_udid", default)
        self.store.set_secret("wifi_ip", d.get("wifi_ip"))
        self.write_addresses()

    async def forget_device(self, udid: str):
        """Drop a phone from the device list; if it was the one the helper dials, stop dialing it."""
        self.store.set_secret("devices", [d for d in self.store.secret("devices") or [] if d["udid"] != udid])
        if udid == self.store.settings()["default_udid"]:
            self.store.update_settings({"default_udid": None})
        if udid == self.store.secret("last_udid"):
            self.store.set_secret("last_udid", None)
            self.store.set_secret("wifi_ip", None)
            self.write_addresses()
        await self.broadcast()

    async def use_device(self, udid: str):
        """Switch to a phone from the device list: the helper dials its last address, the watcher waits 60 s for it."""
        devices = self.store.secret("devices") or []
        d = next((d for d in devices if d["udid"] == udid), None)
        if d is None:
            raise DeviceError("no_device", "not a remembered device")
        if self.route_task:
            await self.stop_route()
        self.store.set_secret("hold", False)
        self.store.set_secret("last_udid", udid)
        self.store.set_secret("wifi_ip", d.get("wifi_ip"))
        self.write_addresses()
        self.wanted, self.auto_next, self.error = (udid, time.monotonic() + 60), 0.0, None
        if self.phone and self.phone.info.get("udid") != udid:
            async with self.lock:
                await self.drop_phone()
        else:
            await self.broadcast()
        await self.ensure_helper()

    async def disconnect(self):
        """Let go of the phone (its real location comes back) and stay off every phone, plugged in or remembered."""
        await self.stop_route()
        self.store.set_secret("hold", True)
        self.wanted = None
        self.write_addresses()  # the helper stops dialing remembered addresses
        async with self.lock:
            if self.phone and self.phase == "ready" and self.location:
                with contextlib.suppress(Exception):
                    await self.phone.clear_location()
            self.error = None
            await self.drop_phone()

    async def unhold(self):
        """Connect pressed after Disconnect: phones may be picked up again."""
        self.store.set_secret("hold", False)
        self.auto_next, self.error = 0.0, None
        self.write_addresses()
        await self.broadcast()
        await self.ensure_helper()

    async def switch_link(self):
        """The cable went in or out: reconnect over the link that is up now. On iOS 17+ the old session's end
        put the phone back at its real location, so set the simulated one again (a route re-sets it next tick)."""
        async with self.lock:
            try:
                if self.phase == "ready":
                    await self.phone.reconnect()
                    if self.location and not self.route_task:
                        await self.phone.set_location(self.location["lat"], self.location["lon"])
                else:
                    await self.phone.close()
                    await self.phone.connect(self.phone.info["udid"])
                self.error = None
            except Exception as e:
                self.fail(e)
                await self.drop_phone()  # the watcher finds it again on its next pass
        await self.broadcast()

    def maybe_auto_ready(self):
        """Get a newly seen phone ready without a click (may show the password prompt on iOS 17+)."""
        if self.phase != "found" or not self.store.settings()["auto_ready"]:
            return
        if (self.auto_task and not self.auto_task.done()) or time.monotonic() < self.auto_next:
            return
        if self.error and self.error["code"] in NO_AUTO_RETRY:
            return
        self.auto_next = time.monotonic() + AUTO_RETRY
        self.auto_task = asyncio.create_task(self._auto_ready())

    async def _auto_ready(self):
        async with self.lock:
            if self.phase != "found":
                return
            try:
                await self.ensure_ready()
                self.error = None
            except Exception as e:
                self.fail(e)
        await self.broadcast()

    async def drop_phone(self):
        if self.phone:
            await self.phone.close()
        self.phone, self.phase, self.location = None, "disconnected", None
        self.auto_next = 0.0  # plugging back in tries again straight away
        self.caffeinate_off()
        await self.broadcast()

    async def ensure_ready(self):
        """Connect and prepare (Developer Mode, tunnel, disk image) once; must hold self.lock."""
        if self.phase == "ready":
            return
        if self.phone is None:
            if self.held():
                raise DeviceError("held", "SpoofNow is disconnected. Click Connect first.")
            # the phone picked from the list, else the one used last; never just whichever phone answers first
            udid = (self.wanted and self.wanted[0]) or self.store.secret("last_udid")
            phone = PhoneClass()
            try:
                await phone.connect(udid)
            except BaseException:
                await phone.close()
                raise
            self.phone = phone
        self.phase, self.error = "connecting", None
        await self.broadcast()
        t = time.monotonic()
        try:
            await self.phone.prepare()
        except BaseException as e:
            self.phase = "found"
            log.info(f"prepare failed after {time.monotonic() - t:.1f}s: {type(e).__name__}: {e}")
            raise
        self.phase = "ready"
        log.info(f"ready in {time.monotonic() - t:.1f}s")
        self.wifi_task = asyncio.create_task(self._learn_wifi_ip_logged())

    async def _learn_wifi_ip_logged(self):
        try:
            await asyncio.wait_for(self.learn_wifi_ip(), 30)  # holds the device lock: never for long
        except Exception as e:
            log.warning(f"couldn't learn the phone's Wi-Fi address: {type(e).__name__}: {e}")

    async def learn_wifi_ip(self):
        """Remember the phone's current Wi-Fi address for the helper (a few seconds, once per ready)."""
        async with self.lock:
            ip = self.phone and await self.phone.wifi_ip()
            allowed = self.phone and await self.phone.wifi_allowed()
            if allowed is False:  # plugged in: switch Wi-Fi connections on so the cable can come out later
                with contextlib.suppress(Exception):
                    await self.phone.enable_wifi()
                    allowed = True
        udid = self.phone and self.phone.info.get("udid")
        if allowed is not None:
            self.update_device(udid, wifi_allowed=allowed)
            await self.broadcast()
        if ip and ip != self.store.secret("wifi_ip"):
            self.store.set_secret("wifi_ip", ip)
            self.update_device(udid, wifi_ip=ip)
            self.write_addresses()

    def update_device(self, udid, **fields):
        """Change fields of one phone in the remembered device list."""
        self.store.set_secret("devices", [{**d, **fields} if d["udid"] == udid else d for d in self.store.secret("devices") or []])

    async def device_call(self, fn, *args):
        async with self.lock:
            try:
                await self.ensure_ready()
                await fn(self.phone, *args)
                self.error = None
            except Exception as e:
                raise self.fail(e) from e
            finally:
                await self.broadcast()

    # ---- location ----
    def caffeinate_on(self):
        if self.caffeinate is None and sys.platform == "darwin":
            # -w: dies with us even if we crash
            self.caffeinate = subprocess.Popen(["caffeinate", "-dis", "-w", str(os.getpid())])

    def caffeinate_off(self):
        if self.caffeinate:
            self.caffeinate.terminate()
            self.caffeinate = None

    async def set_location(self, spot: Spot, record=True):
        await self.device_call(lambda p: p.set_location(spot.lat, spot.lon))
        self.location = spot.model_dump()
        self.caffeinate_on()
        if record:
            self.store.add_history(spot.name, spot.lat, spot.lon)
        await self.broadcast()

    async def restore(self):
        await self.stop_route()
        await self.device_call(lambda p: p.clear_location())
        self.location = None
        self.caffeinate_off()
        await self.broadcast()

    # ---- routes ----
    async def start_route(self, r: RouteStart):
        if self.held():  # Disconnect holds for routes too (also scheduled ones: they report schedule_failed)
            raise DeviceError("held", "SpoofNow is disconnected. Click Connect first.")
        async with self.route_lock:  # stop + start as one step: overlapping starts would leave two players
            await self.stop_route()
            def trip():  # a fresh one each lap, so a looped route doesn't stop at the same lights every time
                return geo.simulate(r.coordinates, r.speed_kmh, r.mode, r.road_kmh, r.lights)
            points = await asyncio.to_thread(trip)  # a long trip takes a moment: off the event loop
            self.route_line = {"id": secrets.token_hex(4), "coordinates": r.coordinates}
            route = {"state": "playing", "index": 0, "total": len(points), "speed_kmh": r.speed_kmh,
                     "loop": r.loop, "mode": r.mode, "line_id": self.route_line["id"], "now_kmh": 0.0,
                     "stopped": False, "points": points}
            self.route, self.route_end = route, None
            self.resume.set()
            self.route_task = asyncio.create_task(self._play(route, trip, r.loop, r.jitter_m, r.end_action))
        await self.broadcast()

    async def _play(self, route, trip, loop, jitter_m, end_action="stay"):
        loop_t = asyncio.get_running_loop()
        points = route["points"]
        i, next_t = 0, loop_t.time()
        drift = geo.Drift(jitter_m) if jitter_m else None
        finished = False
        try:
            while True:
                if not self.resume.is_set():
                    await self.resume.wait()
                    next_t = loop_t.time()
                p = drift(points[i]) if drift else points[i]
                async with self.lock:
                    try:
                        await self.ensure_ready()
                        await self.phone.set_location(p[1], p[0])
                        self.error = None
                    except Exception as e:
                        self.fail(e)
                        self.pause_route()  # the error shows; the user resumes after fixing it
                        await self.broadcast()
                        continue
                self.location = {"lat": p[1], "lon": p[0], "name": None}
                route.update(index=i, now_kmh=round(points[i][2] * 3.6, 1),
                             stopped=points[i][2] == 0 and 0 < i < len(points) - 1)
                self.caffeinate_on()
                await self.broadcast()  # once per tick (M5)
                i += 1
                if i == len(points):
                    if not loop:
                        finished = True
                        break
                    i, points = 0, await asyncio.to_thread(trip)
                    route.update(points=points, total=len(points))
                next_t += 1
                await asyncio.sleep(max(0.0, next_t - loop_t.time()))
        finally:
            if self.route_task is asyncio.current_task():  # a newer route may already be playing
                self.route, self.route_task = None, None
                self.route_end = {"reason": "finished" if finished else "stopped", "reset": False, "at": time.time()}
                if finished and end_action == "reset":
                    with contextlib.suppress(Exception):
                        await self.restore()
                        self.route_end["reset"] = True
                await self.broadcast()

    def pause_route(self):
        if self.route:
            self.route["state"] = "paused"
            self.resume.clear()

    def resume_route(self):
        if self.route:
            self.route["state"] = "playing"
            self.resume.set()

    async def stop_route(self):
        task = self.route_task
        if task and task is not asyncio.current_task():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    # ---- schedules ----
    async def run_schedules(self):
        while True:
            try:
                for s in self.store.schedules():
                    if s["at"] <= time.time():
                        await self.run_schedule(s)
            except Exception as e:  # never let one bad row stop every later schedule
                log.exception(f"schedule loop: {e}")
            await asyncio.sleep(5)

    async def run_schedule(self, s: dict):
        self.store.delete_schedule(s["id"])  # runs once, even if it fails (no retry storm)
        try:
            if s["kind"] == "location":
                await self.stop_route()
                await self.set_location(Spot(**s["payload"]))
            else:
                await self.start_route(RouteStart(**s["payload"]))
        except Exception as e:
            log.warning(f"schedule {s['id']} ({s['kind']}) failed: {type(e).__name__}: {e}")
            reason = e.message if isinstance(e, DeviceError) else "its saved details aren't valid any more"
            name = s.get("label") or ("Scheduled location" if s["kind"] == "location" else "Scheduled route")
            self.error = {"code": "schedule_failed", "message": f"{name} couldn't run: {reason}"}
            await self.broadcast()

    async def shutdown(self):
        with contextlib.suppress(Exception):
            if self.location and self.store.settings()["restore_on_quit"]:
                await asyncio.wait_for(self.restore(), 10)
        await self.stop_route()
        self.caffeinate_off()
        with contextlib.suppress(OSError):  # the helper must not keep the Mac awake for a closed app
            AWAKE_FILE.write_text("0")
        if self.phone:
            started = self.phone.started_tunneld
            await self.phone.close()
            if started:
                stop_tunneld()


# ---- outside services (rate-limited, proper User-Agent) ----

_nominatim_lock = asyncio.Lock()
_nominatim_last = 0.0
_search_cache: dict[str, list] = {}


SEARCH_CACHE_MAX = 300


async def nominatim_search(q: str, lang: str = "en", lon: float | None = None, lat: float | None = None):
    global _nominatim_last
    near = lon is not None and lat is not None
    key = f"{lang}:{q}:{round(lon, 1) if near else ''},{round(lat, 1) if near else ''}"
    if key in _search_cache:
        return _search_cache[key]
    params = {"q": q, "format": "jsonv2", "limit": 6, "accept-language": lang}
    if near:  # prefer results around the map (not a hard limit: bounded=0)
        params["viewbox"] = f"{lon - 2},{lat + 2},{lon + 2},{lat - 2}"
    async with _nominatim_lock:  # Nominatim policy: at most 1 request per second
        await asyncio.sleep(max(0.0, _nominatim_last + 1 - time.monotonic()))
        _nominatim_last = time.monotonic()
        r = await asyncio.to_thread(requests.get, "https://nominatim.openstreetmap.org/search",
                                    params=params,
                                    headers={"User-Agent": USER_AGENT}, timeout=10)
    r.raise_for_status()
    out = [{"name": h["display_name"], "lat": float(h["lat"]), "lon": float(h["lon"])} for h in r.json()]
    if len(_search_cache) >= SEARCH_CACHE_MAX:
        _search_cache.pop(next(iter(_search_cache)))  # oldest first (dicts keep insertion order)
    _search_cache[key] = out
    return out


OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]


def traffic_lights(nodes: list[int], coords) -> list[int] | None:
    """Indices of the route points that are traffic lights (OpenStreetMap), or None if Overpass can't be reached."""
    query = f"[out:json][timeout:10];node(id:{','.join(map(str, set(nodes)))})[highway=traffic_signals];out skel;"
    for url in OVERPASS:  # shortcut: free public servers, often busy; host our own if lights go missing a lot
        try:
            r = requests.post(url, data={"data": query}, headers={"User-Agent": USER_AGENT}, timeout=8)
            found = r.json()["elements"]
            break
        except (requests.RequestException, ValueError, KeyError):
            continue
    else:
        return None
    # match by position, not node id: route points and OSM nodes line up 1:1 only within a single leg
    return sorted({min(range(len(coords)), key=lambda i: geo.dist(coords[i], (e["lon"], e["lat"])))
                   for e in found})


async def osrm_route(stops, mode):
    path = ";".join(f"{lon},{lat}" for lon, lat in stops)
    r = await asyncio.to_thread(
        requests.get, f"https://routing.openstreetmap.de/{OSRM[mode]}/route/v1/driving/{path}",
        params={"overview": "full", "geometries": "geojson", "annotations": "speed,nodes"},
        headers={"User-Agent": USER_AGENT}, timeout=15)
    data = r.json()
    if data.get("code") != "Ok":
        raise HTTPException(422, {"code": "no_route", "message": data.get("message", "No route")})
    route = data["routes"][0]
    coords = route["geometry"]["coordinates"]
    # OSRM's car speeds are 80% of the posted limit (its profile assumes traffic); undo that to get the limit.
    # shortcut: roads without a limit tag get OSRM's default for the road type, also divided; close enough.
    scale = 3.6 / 0.8 if mode == "drive" else 3.6
    road = [v * scale for leg in route["legs"] for v in leg.get("annotation", {}).get("speed", [])]
    road = road if len(road) == len(coords) - 1 and route["distance"] > 0 else None
    avg = sum(r * geo.dist(a, b) for r, a, b in zip(road, coords, coords[1:])) / route["distance"] if road else 0
    speed = round(avg) if avg else DEFAULT_SPEED[mode]
    nodes = [n for leg in route["legs"] for n in leg.get("annotation", {}).get("nodes", [])]
    lights = await asyncio.to_thread(traffic_lights, nodes, coords) if nodes else None
    # our own playback's time (lights, turns, speeding up), so the preview matches what the trip will take:
    # duration_s at the speed limits, fixed_s at a steady speed_kmh (the app scales that one to the slider)
    return {"coordinates": coords, "distance_m": route["distance"], "speed_kmh": speed, "road_kmh": road,
            "lights": lights,
            "duration_s": len(geo.simulate(coords, speed, mode, road, lights)) - 1,
            "fixed_s": len(geo.simulate(coords, speed, mode, None, lights)) - 1}


# ---- HTTP ----

def create_app(store: Store | None = None) -> FastAPI:
    state = App(store or Store(DATA_DIR / "fake-device.db" if PhoneClass is FakePhone else None))

    @contextlib.asynccontextmanager
    async def lifespan(_):
        state.sync_awake()
        state.aim_at_default()
        tasks = [asyncio.create_task(state.watch_devices()), asyncio.create_task(state.run_schedules())]
        if store_.settings()["lid_awake"] == "open" or state.remote_known():
            tasks.append(asyncio.create_task(state.start_helper()))
        yield
        for t in tasks:
            t.cancel()
        await state.shutdown()

    api = FastAPI(lifespan=lifespan)
    api.state.app = state
    store_ = state.store

    def is_local(host: str | None) -> bool:
        return host in ("127.0.0.1", "::1")

    def remote_ok(host: str | None, key: str | None) -> bool:
        """Anything not from this Mac needs the phone remote switched on and the secret key."""
        if is_local(host):
            return True
        real = store_.secret("remote_key")
        return bool(store_.settings()["remote_enabled"] and real and key and key.isascii()
                    and hmac.compare_digest(key, real))

    def same_site(headers) -> bool:
        """Only this app's own pages. Host must be an IP or localhost (a DNS-rebinding page uses its own domain),
        and a browser's Origin, when sent, must be this same host: another website open in a browser on this Mac
        can't drive SpoofNow or watch the location."""
        host = headers.get("host", "")
        name = host.rsplit(":", 1)[0].strip("[]") if host.count(":") <= 1 or host.startswith("[") else host
        if name != "localhost":
            try:
                ipaddress.ip_address(name)
            except ValueError:
                return False
        origin = headers.get("origin")
        return origin is None or origin == f"http://{host}"

    @api.middleware("http")
    async def remote_guard(request: Request, call_next):
        host = request.client.host if request.client else None
        given = request.query_params.get("key") or request.cookies.get("sn_key")
        if not same_site(request.headers):
            return PlainTextResponse("SpoofNow only answers its own pages.", 403)
        if not remote_ok(host, given) and request.url.path != "/apple-touch-icon.png":  # iOS may fetch the icon keyless
            return PlainTextResponse("SpoofNow: open the phone link from Settings on your Mac (scan the QR code).", 403)
        response = await call_next(request)
        if not is_local(host) and request.query_params.get("key") and remote_ok(host, given):  # remember a valid key so bookmarks work
            response.set_cookie("sn_key", given, max_age=365 * 86400, httponly=True, samesite="strict")
        return response

    @api.get("/api/remote")
    async def remote_links(request: Request):
        """Links for the phone remote: one per IPv4 address of this Mac (home Wi-Fi, Tailscale 100.x)."""
        if not is_local(request.client.host if request.client else None):
            raise HTTPException(403)
        key = store_.secret("remote_key")
        if not key:  # first time, or the remote was switched off (which retires the old key)
            key = secrets.token_urlsafe(24)
            store_.set_secret("remote_key", key)
        port = request.url.port
        out = await asyncio.to_thread(subprocess.run, ["ifconfig"], capture_output=True, text=True)
        ips = [ip for ip in re.findall(r"inet (\d+\.\d+\.\d+\.\d+)", out.stdout) if not ip.startswith("127.")]
        return {"enabled": store_.settings()["remote_enabled"], "port": port,
                "links": [{"ip": ip, "tailscale": ip.startswith("100."), "url": f"http://{ip}:{port}/?key={key}"} for ip in ips]}

    @api.exception_handler(RequestValidationError)
    async def invalid(_, e: RequestValidationError):
        msg = "; ".join(str(err.get("msg", "")) for err in e.errors())[:300]
        code = "route_too_long" if "route_too_long" in msg else "invalid"
        return JSONResponse({"code": code, "message": msg}, status_code=422)

    @api.exception_handler(DeviceError)
    async def device_error(_, e: DeviceError):
        return JSONResponse({"code": e.code, "message": e.message}, status_code=409)

    @api.get("/api/state")
    async def get_state():
        return state.state()

    @api.post("/api/device/connect")
    async def connect():
        if state.held():  # the watcher connects within a few seconds; the UI shows that as connecting
            await state.unhold()
            return state.state()
        async with state.lock:
            try:
                await state.ensure_ready()
                state.error = None
            except Exception as e:
                raise state.fail(e) from e
            finally:
                await state.broadcast()
        return state.state()

    @api.post("/api/device/use")
    async def use_device(body: UseDevice):
        await state.use_device(body.udid)
        return state.state()

    @api.post("/api/device/disconnect")
    async def disconnect():
        await state.disconnect()
        return state.state()

    @api.get("/api/tailscale")
    async def tailscale_devices():
        """Devices on this Mac's tailnet (from the Tailscale CLI), so the phone's 100.x address can be picked, not typed."""
        data = await asyncio.to_thread(tailscale_status)
        if not data:
            return {"running": False, "devices": []}
        devices = []
        for d in (data.get("Peer") or {}).values():
            ip = next((ip for ip in d.get("TailscaleIPs") or [] if "." in ip), None)
            name = (d.get("DNSName") or "").split(".")[0] or d.get("HostName")
            devices.append({"name": name, "os": d.get("OS"), "ip": ip, "online": bool(d.get("Online"))})
        devices.sort(key=lambda d: (not d["online"], d["name"]))
        return {"running": True, "devices": devices}

    @api.patch("/api/devices/{udid}")
    async def rename_device(udid: str, body: Nickname):
        if udid not in {d["udid"] for d in store_.secret("devices") or []}:
            raise HTTPException(404, {"code": "no_device", "message": "not a remembered device"})
        state.update_device(udid, nickname=body.name.strip() or None)
        await state.broadcast()
        return state.state()

    @api.delete("/api/devices/{udid}")
    async def forget_device(udid: str):
        if udid not in {d["udid"] for d in store_.secret("devices") or []}:
            raise HTTPException(404, {"code": "no_device", "message": "not a remembered device"})
        await state.forget_device(udid)
        return state.state()

    @api.post("/api/device/wifi")
    async def wifi():
        await state.device_call(lambda p: p.enable_wifi())
        state.update_device(state.phone and state.phone.info.get("udid"), wifi_allowed=True)
        await state.broadcast()
        return {"ok": True}

    @api.post("/api/location")
    async def set_location(spot: Spot):
        await state.stop_route()
        await state.set_location(spot)
        return state.state()

    @api.post("/api/location/clear")
    async def clear_location():
        await state.restore()
        return state.state()

    @api.get("/api/search")
    async def search(q: str, lang: str = "en", near: str | None = None):
        q = q.strip()[:200]
        if len(q) < 2:
            return []
        try:
            lon, lat = (float(v) for v in near.split(",")) if near else (None, None)
            if lon is not None and not (math.isfinite(lon) and math.isfinite(lat)):
                lon = lat = None
        except ValueError:
            lon = lat = None
        try:
            return await nominatim_search(q, lang[:20], lon, lat)
        except requests.RequestException as e:
            raise HTTPException(502, {"code": "search_failed", "message": str(e)}) from e

    @api.post("/api/route/plan")
    async def plan(body: RoutePlan):
        if body.mode not in OSRM:
            raise HTTPException(422, {"code": "bad_mode", "message": body.mode})
        try:
            return await osrm_route(body.stops, body.mode)
        except requests.RequestException as e:
            raise HTTPException(502, {"code": "route_failed", "message": str(e)}) from e

    @api.get("/api/route/line")
    async def route_line():
        """The playing route's line; the live state only carries its id, so it isn't resent every second."""
        return state.route_line if state.route else None

    @api.post("/api/route/start")
    async def route_start(body: RouteStart):
        await state.start_route(body)
        return state.state()

    @api.post("/api/route/pause")
    async def route_pause():
        state.pause_route()
        await state.broadcast()
        return state.state()

    @api.post("/api/route/resume")
    async def route_resume():
        state.error = None
        state.resume_route()
        await state.broadcast()
        return state.state()

    @api.post("/api/route/stop")
    async def route_stop():
        await state.stop_route()
        return state.state()

    @api.get("/api/places")
    async def places():
        return store_.places()

    @api.post("/api/places")
    async def add_place(spot: Spot):
        pid = store_.add_place(spot.name or f"{spot.lat:.5f}, {spot.lon:.5f}", spot.lat, spot.lon)
        return {"id": pid}

    @api.patch("/api/places/{pid}")
    async def rename_place(pid: int, body: Rename):
        if not store_.rename_place(pid, body.name):
            raise HTTPException(404, {"code": "not_found", "message": "no such place"})
        return {"ok": True}

    @api.delete("/api/places/{pid}")
    async def delete_place(pid: int):
        store_.delete_place(pid)
        return {"ok": True}

    @api.get("/api/history")
    async def history():
        return store_.history()

    @api.delete("/api/history")
    async def clear_history():
        store_.clear_history()
        return {"ok": True}

    @api.get("/api/settings")
    async def settings():
        return store_.settings()

    @api.patch("/api/settings")
    async def update_settings(body: SettingsPatch):
        changes = body.model_dump(exclude_unset=True)
        nullable = {"default_udid"}
        changes = {k: v for k, v in changes.items() if v is not None or k in nullable}
        if changes.get("default_udid") is not None and changes["default_udid"] not in {d["udid"] for d in store_.secret("devices") or []}:
            raise HTTPException(422, {"code": "invalid", "message": "default_udid must be a remembered phone"})
        if changes.get("remote_enabled") is False:  # switching the remote off retires the key: old links stop working
            store_.set_secret("remote_key", None)
        store_.update_settings(changes)
        if "default_udid" in changes:
            state.aim_at_default()
        if "phone_address" in changes:
            state.write_addresses()
        if "lid_awake" in changes:
            state.sync_awake()
            await state.ensure_helper()  # DeviceError (e.g. password cancelled) reaches the UI as a 409
        return store_.settings()

    @api.get("/api/schedules")
    async def schedules():
        return store_.schedules()

    @api.post("/api/schedules")
    async def add_schedule(body: Schedule):
        if not (time.time() - 60 <= body.at <= time.time() + 366 * 86400):
            raise HTTPException(422, {"code": "bad_schedule", "message": "pick a time in the coming year"})
        try:  # validate now, not at fire time
            (Spot if body.kind == "location" else RouteStart)(**body.payload)
        except ValidationError as e:
            raise HTTPException(422, {"code": "bad_schedule", "message": str(e)}) from e
        return {"id": store_.add_schedule(body.at, body.kind, body.payload, body.label)}

    @api.delete("/api/schedules/{sid}")
    async def delete_schedule(sid: int):
        store_.delete_schedule(sid)
        return {"ok": True}

    @api.websocket("/api/ws")
    async def ws(sock: WebSocket):
        if not same_site(sock.headers) or not remote_ok(sock.client.host if sock.client else None, sock.cookies.get("sn_key")):
            await sock.close(code=1008)
            return
        await sock.accept()
        state.clients.add(sock)
        await sock.send_json(state.state())
        with contextlib.suppress(WebSocketDisconnect):
            while True:
                await sock.receive_text()
        state.clients.discard(sock)

    if FRONTEND.exists():
        api.mount("/assets", StaticFiles(directory=FRONTEND / "assets"), name="assets")

        @api.get("/{path:path}")
        async def spa(path: str):
            if path == "api" or path.startswith("api/"):
                raise HTTPException(404)
            f = FRONTEND / path
            # resolve both: in the .app, Frameworks/frontend is a symlink to Resources/frontend
            return FileResponse(f if path and f.is_file() and FRONTEND.resolve() in f.resolve().parents else FRONTEND / "index.html")

    return api
