"""Stage 1 hardware check. Run each step and watch the iPhone (see README "Stage 1").

  uv run scripts/try_device.py status            # name, iOS, USB/Wi-Fi, Developer Mode
  uv run scripts/try_device.py set 48.8584 2.2945 # prepare + set; holds until Enter, then restores
  uv run scripts/try_device.py walk               # 20 s walk north from Times Square, 1 update/s
  uv run scripts/try_device.py clear              # restore real location
  uv run scripts/try_device.py wifi               # allow Wi-Fi connections (do once over USB)
  uv run scripts/try_device.py stop-tunnel        # stop tunneld
"""

import argparse
import asyncio
import sys

from spoofnow.device import DeviceError, Phone, stop_tunneld, tunneld_running


async def main(a) -> None:
    if a.cmd == "stop-tunnel":
        stop_tunneld()
        print("tunneld running:", await tunneld_running())
        return
    phone = Phone()
    try:
        print("device:", await phone.connect(a.udid))
        if a.cmd == "status":
            if phone.lockdown.has_developer_mode:
                print("developer mode:", await phone.lockdown.get_developer_mode_status())
            print("tunneld running:", await tunneld_running())
            return
        if a.cmd == "wifi":
            await phone.enable_wifi()
            print("Wi-Fi connections on. Unplug the cable; `status` should now show connection: wifi.")
            return
        print("preparing (iOS 17+ asks for your Mac password once)...")
        await phone.prepare()
        print("ready", "(tunnel)" if phone.rsd else "(legacy)")
        if a.cmd == "set":
            await phone.set_location(a.lat, a.lon)
            print(f"Location changed to {a.lat}, {a.lon}. Open Maps on the iPhone. Press Enter to restore.")
            await asyncio.to_thread(input)
            await phone.clear_location()
            print("Real location restored.")
        elif a.cmd == "walk":
            lat, lon = 40.7580, -73.9855
            for i in range(20):
                await phone.set_location(lat + i * 0.000013, lon)  # ~1.4 m/s, walking pace
                print(f"step {i + 1}/20")
                await asyncio.sleep(1)
            await phone.clear_location()
            print("Walk done, real location restored.")
        elif a.cmd == "clear":
            await phone.clear_location()
            print("Real location restored. If Maps still shows the old spot, restart the iPhone.")
    except DeviceError as e:
        print(f"[{e.code}] {e.message}", file=sys.stderr)
        sys.exit(1)
    finally:
        await phone.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--udid")
    sub = p.add_subparsers(dest="cmd", required=True)
    for c in ("status", "walk", "clear", "wifi", "stop-tunnel"):
        sub.add_parser(c)
    s = sub.add_parser("set")
    s.add_argument("lat", type=float)
    s.add_argument("lon", type=float)
    asyncio.run(main(p.parse_args()))
