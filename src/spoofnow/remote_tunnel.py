"""Tunnels to phones at remembered Wi-Fi addresses, for networks that block Bonjour (campus Wi-Fi).

tunneld only finds phones on the local network (USB, Bonjour). Tailscale addresses don't work: tested 2026-12-07,
the phone hangs up on lockdown arriving through the VPN. This adds a task to it that dials each address
in a JSON file the app writes ([{"ip": ..., "udid": ...}]), the same way tunneld's own Wi-Fi (mobdev2) path
does: lockdown over TCP with this Mac's pair record, then a CoreDevice tunnel through it.
Runs inside the root tunneld helper.
"""

import asyncio
import json
import logging
from pathlib import Path

from pymobiledevice3 import lockdown as lockdown_mod
from pymobiledevice3.remote.tunnel_service import CoreDeviceTunnelProxy
from pymobiledevice3.tunneld import server as tunneld_server

log = logging.getLogger("spoofnow.remote")
RETRY_SECONDS = 10


def _read(path: Path) -> list[dict]:
    try:
        return [a for a in json.loads(path.read_text()) if a.get("ip") and a.get("udid")]
    except (OSError, ValueError, AttributeError):
        return []


async def _dial(core, ip: str, udid: str) -> None:
    task_id = f"spoofnow-{ip}"
    if task_id in core.tunnel_tasks or core.tunnel_exists_for_udid(udid):
        return
    # shortcut: private pymobiledevice3 helper (finds this Mac's pair record); revisit if it moves
    records = await lockdown_mod._known_lockdown_pair_records(udid, None)
    if not records:
        log.warning(f"no pair record for {udid}; plug the phone in once")
        return
    client = await asyncio.wait_for(lockdown_mod.create_using_tcp(ip, pair_record=records[0], autopair=False), 10)
    try:
        service = await CoreDeviceTunnelProxy.create(client)
    except BaseException:
        await client.close()
        raise
    core.tunnel_tasks[task_id] = tunneld_server.TunnelTask(
        task=asyncio.create_task(core.start_mobdev2_tunnel_task(task_id, client, service), name=task_id), udid=udid)
    log.info(f"dialing {ip} for {udid}")


async def _monitor(core, path: Path) -> None:
    while True:
        for a in _read(path):
            try:
                await _dial(core, a["ip"], a["udid"])
            except Exception as e:  # unreachable right now: try again next round
                log.info(f"{a['ip']} not reachable: {type(e).__name__}: {e}")
        await asyncio.sleep(RETRY_SECONDS)


def install(addresses_file: str) -> None:
    """Make every TunneldCore started in this process also dial the addresses in the file."""
    path = Path(addresses_file)
    start = tunneld_server.TunneldCore.start

    def start_with_addresses(self) -> None:
        start(self)
        self.tasks.append(asyncio.create_task(_monitor(self, path), name="spoofnow-addresses"))

    tunneld_server.TunneldCore.start = start_with_addresses
