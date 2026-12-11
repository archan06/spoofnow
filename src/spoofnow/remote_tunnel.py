"""Tunnels to phones at addresses the app remembers: its last Wi-Fi address (for networks that block Bonjour, like
campus Wi-Fi) and an optional Tailscale address (for a phone away from home).

tunneld only finds phones it can see (USB, Bonjour). This adds a task to it that dials each address in a JSON file
the app writes ([{"ip": ..., "udid": ...}]):
  1. RemotePairing (iOS 17.4+, port 49152) with this Mac's remote pair record, then a TCP tunnel. This is the one
     that works over Tailscale: tested 2026-12-07, the phone accepts the pairing through the VPN.
  2. Otherwise lockdown over TCP + CoreDevice tunnel (tunneld's mobdev2 way). Works on the same network only: the
     phone hangs up on lockdown arriving through a VPN.
Runs inside the root tunneld helper.
"""

import asyncio
import json
import logging
from pathlib import Path

from pymobiledevice3 import lockdown as lockdown_mod
from pymobiledevice3.remote.common import TunnelProtocol
from pymobiledevice3.remote.tunnel_service import CoreDeviceTunnelProxy, create_core_device_tunnel_service_using_remotepairing
from pymobiledevice3.tunneld import server as tunneld_server

log = logging.getLogger("spoofnow.remote")
RETRY_SECONDS = 5
# shortcut: RemotePairing's port is normally learned from Bonjour, which these networks don't carry; 49152 is the
# port iOS has used on every phone tested. Remember the real port over USB if a phone ever uses another.
REMOTEPAIRING_PORT = 49152


def _read(path: Path) -> list[dict]:
    try:
        return [a for a in json.loads(path.read_text()) if a.get("ip") and a.get("udid")]
    except (OSError, ValueError, AttributeError):
        return []


def _have(core, udid: str) -> bool:
    """A tunnel is up, or another of our dials for this phone got through first (only ours: a stuck tunneld task
    for a dead home address must not stop the Tailscale one)."""
    return core.tunnel_exists_for_udid(udid) or any(
        k.startswith("spoofnow-") and t.udid == udid for k, t in core.tunnel_tasks.items())


async def _dial(core, ip: str, udid: str) -> None:
    task_id = f"spoofnow-{ip}"
    if task_id in core.tunnel_tasks or _have(core, udid):
        return
    try:  # 1. RemotePairing: also works through a VPN; slower links get a longer connect timeout
        service = await asyncio.wait_for(create_core_device_tunnel_service_using_remotepairing(
            udid, ip, REMOTEPAIRING_PORT, autopair=False, connect_timeout=15), 30)
        if _have(core, udid):  # the phone's other address won the race (they're dialed at the same time)
            await service.close()
            return
        core.tunnel_tasks[task_id] = tunneld_server.TunnelTask(task=asyncio.create_task(
            core.start_tunnel_task(task_id, service, protocol=TunnelProtocol.TCP), name=task_id), udid=udid)
        log.info(f"dialing {ip} for {udid} (remote pairing)")
        return
    except Exception as e:
        log.info(f"{ip}: remote pairing failed ({type(e).__name__}: {e}); trying lockdown")
    # 2. lockdown over TCP (same network; over Tailscale it works for some phones, tested 2026-12-10)
    # shortcut: private pymobiledevice3 helper (finds this Mac's pair record); revisit if it moves
    records = await lockdown_mod._known_lockdown_pair_records(udid, None)
    if not records:
        log.warning(f"no pair record for {udid}; plug the phone in once")
        return
    client = await asyncio.wait_for(lockdown_mod.create_using_tcp(ip, pair_record=records[0], autopair=False), 10)
    if _have(core, udid):  # the other address won the race
        await client.close()
        return
    try:
        service = await CoreDeviceTunnelProxy.create(client)
    except BaseException:
        await client.close()
        raise
    core.tunnel_tasks[task_id] = tunneld_server.TunnelTask(
        task=asyncio.create_task(core.start_mobdev2_tunnel_task(task_id, client, service), name=task_id), udid=udid)
    log.info(f"dialing {ip} for {udid} (lockdown)")


async def _try(core, a: dict) -> None:
    try:
        await _dial(core, a["ip"], a["udid"])
    except Exception as e:  # unreachable right now: try again next round
        log.info(f"{a['ip']} not reachable: {type(e).__name__}: {e}")


async def _monitor(core, path: Path, alive=None) -> None:
    while True:
        if alive is None or alive():  # the boot service doesn't dial while the app is closed
            # all at once: a home address that just went dead (15 s timeout) mustn't hold up the Tailscale one
            await asyncio.gather(*(_try(core, a) for a in _read(path)))
        await asyncio.sleep(RETRY_SECONDS)


def install(addresses_file: str, alive=None) -> None:
    """Make every TunneldCore started in this process also dial the addresses in the file (only while alive())."""
    path = Path(addresses_file)
    start = tunneld_server.TunneldCore.start

    def start_with_addresses(self) -> None:
        start(self)
        self.tasks.append(asyncio.create_task(_monitor(self, path, alive), name="spoofnow-addresses"))

    tunneld_server.TunneldCore.start = start_with_addresses
