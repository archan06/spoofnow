# SpoofNow

A Mac app that changes the GPS location your iPhone or iPad reports. Pick a spot on the map, click **Change location**, and every app on the phone sees you there. You can also walk, cycle or drive along a route at a set speed.

For personal use. Windows support is planned but not built yet.

## What you need

- A Mac. The app is built for the kind of Mac that builds it (Apple silicon here).
- An iPhone or iPad, paired with this Mac at least once over USB (tap **Trust** when the phone asks).
- **Developer Mode** turned on (iOS 16 and later): Settings > Privacy & Security > Developer Mode, then restart the phone. If the switch isn't there, plug the phone in and click **Change location** once; SpoofNow makes the switch appear.
- An internet connection. SpoofNow downloads Apple's developer disk image the first time, and uses online services for the map, search and routes.

## Install

1. Drag `dist/SpoofNow.app` to Applications (or build it first, see below).
2. The app isn't signed, so macOS blocks a normal double-click the first time. **Right-click the app, choose Open, then click Open** in the dialog. You only need to do this once.

### Never type your password (recommended)

Run `./packaging/build_app.sh`, then `./packaging/install.sh`. It puts SpoofNow in Applications and installs its helper as a background service that macOS starts at boot, so the app stops asking for your Mac password. The installer asks for it once, and again only when you install a new build. The helper only runs while SpoofNow is open: macOS starts it when the app opens and it exits when the app quits, putting normal lid-closed sleep back.

To remove it: `sudo launchctl bootout system/local.spoofnow.helper; sudo rm /Library/LaunchDaemons/local.spoofnow.helper.plist`.

## Use it

1. Plug in your iPhone and unlock it. The bottom of the sidebar shows its name and iOS version.
2. Search for a place (⌘K), paste coordinates like `48.8584, 2.2945`, or click the map.
3. Click **Change location** (⌘↵). On iOS 17 and later, macOS asks for your Mac password the first time: SpoofNow needs it to open a connection to the phone. It asks once each time you open the app.
4. Open Maps on the iPhone to check. The magenta pin in SpoofNow is where your phone thinks it is.
5. Click **Restore real location** when you're done. If the phone still shows the old spot, restart it.

SpoofNow restores your real location when it quits. You can turn that off in Settings (the gear next to your iPhone's name).

### Routes

Open the **Route** tab, add two or more stops (search or click the map), choose walk, cycle or drive, and set the speed. **Loop** goes back to the first stop and starts over. **Jitter** moves each position by up to 3 metres at random, the way real GPS wobbles. SpoofNow sends one position per second, spaced by your speed. You can pause, resume or stop at any time. When you stop, the phone stays at the last point until you restore it.

### Saved places, history and scheduling

- **Save place** keeps a spot in the Saved tab, where one click sends the phone there. You can rename or delete saved places.
- The History tab lists recent locations. Click one to select it again.
- **Schedule for later** sets a location or starts a route at a time you choose. SpoofNow has to be open at that time. Upcoming changes are listed at the top of the History tab.

### Wi-Fi

On iOS 17.4 and later you can drop the cable. Connect over USB once, open Settings in SpoofNow and click **Allow Wi-Fi connection**. After that the phone works over Wi-Fi while it's on the same network and unlocked.

Your Mac stays awake while a location is active, so a route keeps going when the screen sleeps.

Closing the lid still puts a Mac to sleep. To stop that, open Settings and set **Keep the Mac awake with the lid closed** to **Spoofing** (only while your location is changed) or **App open** (whenever SpoofNow runs). It asks for your Mac password once, uses macOS's `pmset disablesleep`, and turns sleep back on when SpoofNow quits. While it's on, a closed Mac stays fully awake and warm, so don't put it in a bag.

### Phone remote

Control SpoofNow from your iPhone's browser instead of the Mac. In Settings, turn on **Control SpoofNow from your phone's browser** and scan the QR code with the iPhone camera. The link carries a secret key; anyone without it gets "403". The Mac still does the work, so it has to be on, awake and running SpoofNow, and the phone has to be on the same Wi-Fi (or on Tailscale, below). macOS may ask whether SpoofNow can accept incoming network connections: click **Allow**.

### Away from home (Tailscale, experimental)

Normally the Mac only finds the phone on the same Wi-Fi. With [Tailscale](https://tailscale.com) (a free private VPN) on both, the Mac can try to reach the phone wherever it is:

1. Install Tailscale on the Mac and the iPhone and sign in to the same account on both.
2. Connect the iPhone to SpoofNow once (USB or home Wi-Fi), so SpoofNow knows which phone it is.
3. In SpoofNow Settings, enter the phone's Tailscale address (starts with `100.`, shown in the Tailscale app) and click **Save address**.
4. For the phone remote away from home, scan the **Tailscale** QR code in Settings.

This is untested: iOS may refuse the developer connection over a VPN. If the link drops (no signal, VPN off), the phone shows its real location until SpoofNow reconnects, which it retries every 10 seconds. Only traffic between your own devices goes through Tailscale; leave its "exit node" off and your normal browsing is unaffected.

## When something goes wrong

SpoofNow says what happened and what to do. The common ones:

| Message | What to do |
|---|---|
| iPhone is locked | Unlock it and keep it unlocked while you connect. |
| Tap Trust on your iPhone | Unplug, plug back in, tap Trust and enter the passcode. |
| Developer Mode is off | Settings > Privacy & Security > Developer Mode, then restart. |
| Your iPhone didn't answer | Unlock it, check the cable, try again. |
| The phone still shows the fake spot | Restart the iPhone. |

The connection log is in `~/Library/Logs/SpoofNow/tunneld.log`.

## Your data

Saved places, history, schedules and settings stay on your Mac in `~/Library/Application Support/SpoofNow/spoofnow.db`. SpoofNow sends only:

- search text, to [Mapbox](https://www.mapbox.com) if you added a token (it finds exact street addresses), otherwise to [Nominatim](https://nominatim.org) (OpenStreetMap's search, at most one request per second);
- route stops, to the [FOSSGIS OSRM servers](https://routing.openstreetmap.de);
- map tile requests, to [Mapbox](https://www.mapbox.com) if you added a token, otherwise to [OpenFreeMap](https://openfreemap.org).

## Mapbox map (optional)

SpoofNow draws the map with Mapbox when it has a Mapbox token, and with free OpenFreeMap tiles when it doesn't.

1. Create a free account at [mapbox.com](https://account.mapbox.com) and copy your **default public token** (it starts with `pk.`).
2. Copy `frontend/.env.example` to `frontend/.env.local` and paste the token after `VITE_MAPBOX_TOKEN=`.
3. Rebuild: `./packaging/build_app.sh`.

The token is built into the app, and `.env.local` is never committed. Mapbox's free tier covers 50,000 map loads a month; each app launch is one.

## Build from source

You need [uv](https://docs.astral.sh/uv/) and Node.js 20 or later.

```sh
uv sync
cd frontend && npm install && npm run build && cd ..
uv run spoofnow                 # open the app window
./packaging/build_app.sh        # build dist/SpoofNow.app
```

For UI work, run the backend and the Vite dev server side by side:

```sh
SPOOFNOW_FAKE_DEVICE=1 uv run spoofnow serve   # API on 127.0.0.1:8765 with a stand-in iPhone
cd frontend && npm run dev                      # http://localhost:5173
```

`SPOOFNOW_FAKE_DEVICE=1` swaps the phone for a test device and keeps its data in a separate file, so you can try every screen without hardware.

To test the device layer on its own:

```sh
uv run scripts/try_device.py status              # name, iOS version, connection, Developer Mode
uv run scripts/try_device.py set 48.8584 2.2945  # set, then press Enter to restore
uv run scripts/try_device.py walk                # 20-second walk, one update per second
```

Tests: `uv run pytest`.

## How it works

SpoofNow uses [pymobiledevice3](https://github.com/doronz88/pymobiledevice3). On iOS 17 and later it starts pymobiledevice3's tunnel service as root (that's the password prompt), mounts the developer disk image, and sets the location through the DVT LocationSimulation service. That service keeps the location only while the connection stays open, so SpoofNow holds it open. On older iOS versions it uses the `simulatelocation` developer service instead. The window is a local web page (React, MapLibre) served by a FastAPI backend on 127.0.0.1 and shown in a native window by pywebview.

Map data © OpenStreetMap contributors, tiles by OpenFreeMap / OpenMapTiles.
