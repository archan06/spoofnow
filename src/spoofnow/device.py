"""Device layer: find the iPhone, get it ready, and set or clear its simulated location.

iOS 17+: Developer Mode -> tunneld (root) -> personalized DDI mount -> DVT LocationSimulation.
         The simulated location lasts only while the DVT session is open, so Phone keeps it open.
iOS < 17: developer DDI mount -> com.apple.dt.simulatelocation (persists without a session).
"""

import asyncio
import contextlib
import getpass
import os
import re
import shlex
import subprocess
import sys
import urllib.request
from ipaddress import IPv4Address
from pathlib import Path

from packaging.version import Version
from pymobiledevice3 import exceptions as x
from pymobiledevice3 import usbmux
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.amfi import AmfiService
from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
from pymobiledevice3.services.dvt.instruments.location_simulation import LocationSimulation
from pymobiledevice3.services.dvt.instruments.network_monitor import (ConnectionDetectionEvent, InterfaceDetectionEvent,
                                                                      NetworkMonitor)
from pymobiledevice3.services.mobile_image_mounter import auto_mount
from pymobiledevice3.services.simulate_location import DtSimulateLocation
from pymobiledevice3.tunneld.api import (
    TUNNELD_DEFAULT_ADDRESS,
    get_tunneld_device_by_udid,
    get_tunneld_devices,
    get_tunneld_tunnels,
)

from .store import DATA_DIR

TUNNELD_URL = "http://%s:%d" % TUNNELD_DEFAULT_ADDRESS
DVT_SERVICE = "com.apple.instruments.dtservicehub"
CLOSE_TIMEOUT = 3
MOUNT_TIMEOUT = 120  # seconds; the first mount downloads ~17 MB
AWAKE_FILE = DATA_DIR / "keep_awake"  # "1" = the root helper keeps the Mac awake with the lid closed
ADDRESSES_FILE = DATA_DIR / "phone_addresses.json"  # read by the root helper; written by the app (server.py)
# Last argument of the helper's command line. Bump it whenever the helper changes: a running helper without the
# current marker came from an older build (they never quit on their own), so the app replaces it.
HELPER_VERSION = "helper-v6"  # v3: RemotePairing dialing (Tailscale); v4: dial addresses in parallel, every 5 s; v5: boot service mode; v6: service runs only while the app is open
TUNNELD_LOG = Path.home() / "Library/Logs/SpoofNow/tunneld.log"
APP_PID_FILE = DATA_DIR / "app.pid"  # the open app's pid, for the boot service's supervisor
# packaging/install.sh installs the helper as a launchd service: running from boot, so no password prompt.
SERVICE_PLIST = Path("/Library/LaunchDaemons/local.spoofnow.helper.plist")


def service_version() -> str | None:
    """The helper version the boot service runs ("helper-vN"), or None if it isn't installed."""
    try:
        text = SERVICE_PLIST.read_text()
    except OSError:
        return None
    return next((w for w in re.findall(r"helper-v\d+", text)), "unknown")


class DeviceError(Exception):
    """A device failure with a stable code (the UI maps it to copy) and a plain message with the fix."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# (exception types, code, message). First match wins, so subclasses go before their parents.
_ERRORS = [
    ((x.NoDeviceConnectedError, x.DeviceNotFoundError), "no_device",
     "No iPhone found. Connect it with a USB cable and unlock it."),
    ((x.PasscodeRequiredError,), "locked", "iPhone is locked. Unlock it to continue."),
    ((x.UserDeniedPairingError,), "pairing_denied",
     "Pairing was declined. Unplug the iPhone, plug it back in and tap Trust."),
    ((x.NotTrustedError, x.PairingDialogResponsePendingError, x.NotPairedError, x.PairingError), "not_trusted",
     "Tap Trust on your iPhone and enter its passcode, then try again."),
    ((x.DeveloperModeIsNotEnabledError, x.DeveloperModeError), "developer_mode_off",
     "Developer Mode is off. Turn it on in Settings > Privacy & Security > Developer Mode, then restart your iPhone."),
    ((x.DeveloperDiskImageNotFoundError,), "no_disk_image",
     "No developer image found for this iOS version. Check your internet connection and try again."),
    ((x.TunneldConnectionError,), "tunnel_down",
     "The connection to your iPhone closed. Try again."),
    ((x.ConnectionFailedToUsbmuxdError,), "usbmuxd_down",
     "The Mac can't see USB devices right now. Reconnect the cable, or restart the Mac if that doesn't help."),
    ((x.ConnectionTerminatedError, x.ChannelClosedError, x.ConnectionFailedError, ConnectionError, OSError),
     "connection_lost", "Lost the connection to the iPhone. Check the cable or Wi-Fi, then try again."),
]


def explain(e: BaseException) -> DeviceError:
    """Turn any device-side exception into a DeviceError with a fix."""
    if isinstance(e, DeviceError):
        return e
    for types, code, message in _ERRORS:
        if isinstance(e, types):
            return DeviceError(code, message)
    return DeviceError("unknown", f"Something went wrong talking to the iPhone ({type(e).__name__}: {e}).")


# ---- tunneld (root) ---------------------------------------------------------------------------

async def tunneld_running() -> bool:
    try:
        await get_tunneld_tunnels()
        return True
    except x.TunneldConnectionError:
        return False


async def _wait_tunneld(seconds: float) -> bool:
    deadline = asyncio.get_running_loop().time() + seconds
    while not await tunneld_running():
        if asyncio.get_running_loop().time() >= deadline:
            return False
        await asyncio.sleep(0.5)
    return True


def outdated_helpers() -> list[int]:
    """PIDs of running root helpers from an older build. A new app would otherwise reuse them and their missing
    features (Wi-Fi address dialing, quitting with the app, lid-closed wake) would silently not run."""
    ps = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout
    return [int(pid) for pid, cmd in (line.strip().split(None, 1) for line in ps.splitlines() if line.strip().count(" "))
            if is_app_helper(cmd) and not cmd.rstrip().endswith(HELPER_VERSION)]


def is_app_helper(cmd: str) -> bool:
    """A helper this app starts with the password prompt: '<.../MacOS/SpoofNow> tunneld LOG ...' or
    '<python> -m spoofnow tunneld LOG ...'. Not the boot service (tunneld-service), which only install.sh replaces,
    and not some other process that merely mentions these words (it gets kill -9 as root)."""
    return bool(re.match(r"^\S*/MacOS/SpoofNow tunneld |^\S*python[\d.]* -m spoofnow tunneld ", cmd))


def start_tunneld(replace: list[int] = ()) -> None:
    """Start tunneld as root via the macOS admin prompt, first stopping any outdated helpers (root-owned, so the
    same prompt does it). Returns once it was launched."""
    TUNNELD_LOG.parent.mkdir(parents=True, exist_ok=True)
    # The packaged .app has no `-m`; its binary takes the `tunneld` argument itself (see __main__).
    exe = [sys.executable] if getattr(sys, "frozen", False) else [sys.executable, "-m", "spoofnow"]
    # The helper daemonizes itself (new session, own log), so the command returns at once.
    ADDRESSES_FILE.parent.mkdir(parents=True, exist_ok=True)
    cmd = shlex.join(["/usr/bin/env", f"SUDO_USER={getpass.getuser()}", *exe, "tunneld", str(TUNNELD_LOG), str(ADDRESSES_FILE), str(os.getpid()), str(AWAKE_FILE),
                            HELPER_VERSION])
    if replace:  # kill -9: the old helper ignores a plain kill; the pause lets it free tunneld's port
        cmd = f"kill -9 {' '.join(map(str, replace))}; sleep 1; {cmd}"
    script = ('do shell script "%s" with administrator privileges '
              'with prompt "SpoofNow needs your password to open a connection to your iPhone."'
              % cmd.replace("\\", "\\\\").replace('"', '\\"'))
    r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True)
    if r.returncode != 0:
        if "-128" in r.stderr:  # user pressed Cancel
            raise DeviceError("tunnel_cancelled", "Connecting needs your Mac password. Connect again to retry.")
        raise DeviceError("tunnel_failed", f"Couldn't start the device tunnel: {r.stderr.strip()}")


def stop_tunneld() -> None:
    with contextlib.suppress(OSError):
        urllib.request.urlopen(TUNNELD_URL + "/shutdown", timeout=3).close()


async def _tunnel_rsd(udid: str, wait: float):
    """The RSD for this device from tunneld, polling while tunneld brings the tunnel up."""
    deadline = asyncio.get_running_loop().time() + wait
    while True:
        with contextlib.suppress(x.TunneldConnectionError):
            rsd = await get_tunneld_device_by_udid(udid)
            if rsd is None:  # Wi-Fi tunnels are keyed by pairing id, not UDID
                rsds = await get_tunneld_devices()
                rsd = next((r for r in rsds if r.udid == udid), None)
                for r in rsds:
                    if r is not rsd:
                        await r.close()
            if rsd is not None:
                return rsd
        if asyncio.get_running_loop().time() > deadline:
            raise DeviceError("tunnel_timeout",
                              "The tunnel to your iPhone didn't open. Unlock the iPhone, keep it connected, "
                              "then connect again.")
        await asyncio.sleep(1)


async def tunnel_udids() -> set[str]:
    """Devices tunneld has a tunnel to, including Wi-Fi ones that usbmuxd doesn't list."""
    try:
        return set(await get_tunneld_tunnels())
    except x.TunneldConnectionError:
        return set()


async def wifi_rsd(udid: str | None):
    """An RSD for the device from tunneld (any device when udid is None), or None."""
    try:
        rsds = await get_tunneld_devices()
    except x.TunneldConnectionError:
        return None
    pick = next((r for r in rsds if udid in (None, r.udid)), None)
    for r in rsds:
        if r is not pick:
            await r.close()
    return pick


# ---- the phone --------------------------------------------------------------------------------

class Phone:
    def __init__(self):
        self.lockdown = None
        self.rsd = None
        self.info: dict = {}
        self.started_tunneld = False
        self._session: contextlib.AsyncExitStack | None = None
        self._sim: LocationSimulation | None = None

    @property
    def modern(self) -> bool:
        return Version(self.info["ios"]) >= Version("17.0")

    async def connect(self, udid: str | None = None) -> dict:
        """Find a paired device (USB preferred) and read its name, iOS version and link."""
        try:
            devices = await usbmux.list_devices()
            devices = [d for d in devices if udid is None or d.serial == udid]
            if not devices:
                # Not on USB and not in usbmuxd's list: tunneld may still reach it over Wi-Fi (iOS 17.4+).
                # The tunnel's RSD answers lockdown queries too, so it stands in for the lockdown client.
                rsd = await wifi_rsd(udid)
                if rsd is None:
                    raise x.NoDeviceConnectedError()
                self.rsd = self.lockdown = rsd
                self.info = {"udid": rsd.udid, "name": await rsd.get_value(key="DeviceName") or "iPhone",
                             "model": rsd.product_type, "ios": rsd.product_version, "connection": "wifi"}
                return self.info
            dev = sorted(devices, key=lambda d: not d.is_usb)[0]
            self.lockdown = await create_using_usbmux(serial=dev.serial, connection_type=dev.connection_type)
            v = self.lockdown.all_values
            self.info = {
                "udid": dev.serial,
                "name": v.get("DeviceName", "iPhone"),
                "model": v.get("ProductType"),
                "ios": self.lockdown.product_version,
                "connection": "usb" if dev.is_usb else "wifi",
            }
            return self.info
        except Exception as e:
            raise explain(e) from e

    async def prepare(self, tunnel_wait: float = 30) -> None:
        """Developer Mode check, tunnel (iOS 17+) and developer image mount."""
        try:
            if self.lockdown.has_developer_mode and not await self.lockdown.get_developer_mode_status():
                with contextlib.suppress(Exception):  # makes the Developer Mode switch appear in Settings
                    await AmfiService(self.lockdown).reveal_developer_mode_option_in_ui()
                raise x.DeveloperModeIsNotEnabledError()
            if self.modern and self.rsd is None:
                if await asyncio.to_thread(service_version):
                    # launchd starts the helper when the app opens: wait for it, never ask for the password
                    # (a second, prompted tunneld would fight the service for its port)
                    if not await _wait_tunneld(20):
                        raise DeviceError("helper_down", "SpoofNow's background helper isn't answering. Quit and "
                                          "reopen SpoofNow. If it keeps happening, run packaging/install.sh again.")
                else:
                    stale = await asyncio.to_thread(outdated_helpers)
                    if stale or not await tunneld_running():
                        await asyncio.to_thread(start_tunneld, stale)
                        self.started_tunneld = True
                self.rsd = await _tunnel_rsd(self.info["udid"], tunnel_wait)
            # The instruments hub is only offered once a developer image is mounted. Skipping the mount then
            # matters: on iOS 27 the image mounter's "can mount?" query never answers while one is mounted.
            if not (self.rsd and DVT_SERVICE in self.rsd.peer_info.get("Services", {})):
                try:
                    await asyncio.wait_for(auto_mount(self.rsd or self.lockdown), MOUNT_TIMEOUT)
                except x.AlreadyMountedError:
                    pass
                except TimeoutError:
                    raise DeviceError("mount_timeout", "Your iPhone didn't finish setting up its developer tools. "
                                      "Unlock it, unplug and replug the cable, then try again.") from None
        except Exception as e:
            raise explain(e) from e

    async def reconnect(self, tunnel_wait: float = 30) -> dict:
        """Reopen everything over whichever link is up now (USB or Wi-Fi). tunneld is already running as root
        and opens the Wi-Fi tunnel itself when the cable goes, so this never asks for the password."""
        udid = self.info["udid"]
        await self.close()
        await self.connect(udid)
        if self.modern and self.rsd is None:
            self.rsd = await _tunnel_rsd(udid, tunnel_wait)
        return self.info

    async def wifi_ip(self, wait: float = 3) -> str | None:
        """The phone's Wi-Fi (en0) IPv4 address, read from its own open connections. Remembered so the helper can
        dial it when the phone is on Wi-Fi but the network hides it (campus Wi-Fi blocks Bonjour discovery)."""
        if self.rsd is None:
            return None
        names, seen, found = {}, [], None

        async def watch(mon):
            nonlocal found
            async for ev in mon:
                if isinstance(ev, InterfaceDetectionEvent):
                    names[ev.interface_index] = ev.name
                elif isinstance(ev, ConnectionDetectionEvent):
                    a = ev.local_address.address
                    if isinstance(a, IPv4Address) and not (a.is_unspecified or a.is_link_local or a.is_loopback):
                        seen.append((ev.interface_index, str(a)))
                found = next((ip for i, ip in seen if names.get(i) == "en0"), None)
                if found:
                    return

        with contextlib.suppress(Exception):  # timeout, or no Wi-Fi: simply no address this time
            async with DvtProvider(self.rsd) as dvt, NetworkMonitor(dvt) as mon:
                await asyncio.wait_for(watch(mon), wait)
        return found

    async def wifi_allowed(self) -> bool | None:
        """Whether the phone accepts Wi-Fi connections (the "Allow Wi-Fi connection" switch); None if it can't say."""
        if self.info.get("connection") == "wifi":
            return True
        try:
            return await self.lockdown.get_enable_wifi_connections()
        except Exception:
            return None

    async def enable_wifi(self) -> None:
        """Let the phone connect over Wi-Fi later (needs one USB pairing first; tunnel needs iOS 17.4+)."""
        try:
            await self.lockdown.set_enable_wifi_connections(True)
        except Exception as e:
            raise explain(e) from e

    async def _open_sim(self) -> LocationSimulation:
        if self._sim is None:
            stack = contextlib.AsyncExitStack()
            try:
                dvt = await stack.enter_async_context(DvtProvider(self.rsd))
                self._sim = await stack.enter_async_context(LocationSimulation(dvt))
            except BaseException:
                await stack.aclose()
                raise
            self._session = stack
        return self._sim

    async def _close_sim(self) -> None:
        stack, self._session, self._sim = self._session, None, None
        if stack:
            with contextlib.suppress(Exception):
                await stack.aclose()

    async def set_location(self, lat: float, lon: float) -> None:
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise DeviceError("bad_coordinates", "Those coordinates are out of range.")
        try:
            if not self.modern:
                await DtSimulateLocation(self.lockdown).set(lat, lon)
                return
            try:
                await (await self._open_sim()).set(lat, lon)
            except (x.ConnectionTerminatedError, x.ChannelClosedError, ConnectionError, EOFError, OSError):
                await self.reconnect()  # session dropped (cable pulled, sleep): take the current link and retry once
                await (await self._open_sim()).set(lat, lon)
        except Exception as e:
            raise explain(e) from e

    async def clear_location(self) -> None:
        try:
            if not self.modern:
                await DtSimulateLocation(self.lockdown).clear()
                return
            await (await self._open_sim()).clear()
            await asyncio.sleep(0.3)  # stopLocationSimulation expects no reply; let it reach the phone
            await self._close_sim()
        except Exception as e:
            raise explain(e) from e

    async def close(self) -> None:
        # bounded: closing a session over a link that just died (phone left Wi-Fi) can hang until TCP gives up
        with contextlib.suppress(Exception):
            await asyncio.wait_for(self._close_all(), CLOSE_TIMEOUT)
        self.rsd = self.lockdown = self._session = self._sim = None

    async def _close_all(self) -> None:
        await self._close_sim()
        for c in (self.rsd, self.lockdown):
            if c is not None:
                with contextlib.suppress(Exception):
                    await c.close()


class FakePhone(Phone):
    """Stands in for an iPhone when SPOOFNOW_FAKE_DEVICE=1, so the UI and route player run without hardware."""

    async def connect(self, udid=None) -> dict:
        self.info = {"udid": "fake", "name": "Test iPhone", "model": "iPhone16,1", "ios": "18.2", "connection": "usb"}
        return self.info

    async def prepare(self, tunnel_wait: float = 30) -> None:
        await asyncio.sleep(0.5)

    async def wifi_ip(self, wait: float = 3) -> str | None:
        return None

    async def wifi_allowed(self) -> bool | None:
        return True

    async def enable_wifi(self) -> None:
        pass

    async def set_location(self, lat: float, lon: float) -> None:
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise DeviceError("bad_coordinates", "Those coordinates are out of range.")
        self.last = (lat, lon)

    async def clear_location(self) -> None:
        self.last = None

    async def close(self) -> None:
        pass
