#!/bin/bash
# Installs SpoofNow in /Applications and its root helper as a boot service (launchd), so the app never asks for
# your password. Asks for it once here, and again only when you install a new build.
# The app is made root-owned: a root service must not run a file your user account (or anything running as you)
# could swap. Run from the repo root after ./packaging/build_app.sh:  ./packaging/install.sh
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d dist/SpoofNow.app ] || { echo "Build first: ./packaging/build_app.sh"; exit 1; }

APP=/Applications/SpoofNow.app
LABEL=local.spoofnow.helper
PLIST=/Library/LaunchDaemons/$LABEL.plist
SUPPORT="$HOME/Library/Application Support/SpoofNow"
LOG="$HOME/Library/Logs/SpoofNow/tunneld.log"
VERSION=$(grep -o 'HELPER_VERSION = "helper-v[0-9]*"' src/spoofnow/device.py | grep -o 'helper-v[0-9]*')
mkdir -p "$SUPPORT" "$(dirname "$LOG")"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
# plistlib escapes the paths (they contain spaces) properly
/usr/bin/python3 - "$TMP/helper.plist" <<PY
import plistlib, sys
plistlib.dump({
    "Label": "$LABEL",
    "ProgramArguments": ["$APP/Contents/MacOS/SpoofNow", "tunneld-service", "$LOG", "$SUPPORT/phone_addresses.json",
                         "@$SUPPORT/app.pid", "$SUPPORT/keep_awake", "$VERSION"],
    # pymobiledevice3 finds the phones' pair records in this user's ~/.pymobiledevice3 through SUDO_USER
    "EnvironmentVariables": {"SUDO_USER": "$USER", "HOME": "$HOME"},
    "RunAtLoad": True, "KeepAlive": True, "ProcessType": "Background",
    "StandardOutPath": "$LOG", "StandardErrorPath": "$LOG",
}, open(sys.argv[1], "wb"))
PY

echo "Quitting SpoofNow..."
osascript -e 'quit app "SpoofNow"' 2>/dev/null || true
for _ in $(seq 1 30); do pgrep -f "MacOS/SpoofNow$" >/dev/null || break; sleep 0.5; done

ditto dist/SpoofNow.app "$TMP/SpoofNow.app"
# [M]acOS: the bracket keeps pkill from matching its own shell, whose command line holds the pattern
SCRIPT="launchctl bootout system/$LABEL 2>/dev/null; pkill -9 -f '[M]acOS/SpoofNow tunneld ' ; sleep 1;
rm -rf '$APP' && ditto '$TMP/SpoofNow.app' '$APP' && chown -R root:wheel '$APP' &&
install -m 644 -o root -g wheel '$TMP/helper.plist' '$PLIST' && launchctl bootstrap system '$PLIST'"
osascript -e "do shell script \"$SCRIPT\" with administrator privileges with prompt \"Install SpoofNow and its helper so it never asks for your password again.\""

sleep 2
launchctl print system/$LABEL >/dev/null && echo "Helper service running ($VERSION)." || echo "Helper service didn't start: see $LOG"
# the build copy would show up in Spotlight next to the installed app and run a second SpoofNow
rm -rf dist/SpoofNow.app
echo "Installed $APP"
