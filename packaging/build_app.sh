#!/bin/zsh
# Builds dist/SpoofNow.app. Run from the repo root: ./packaging/build_app.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "1/3 frontend"
(cd frontend && npm ci --silent && npm run build --silent)

echo "2/3 icon"
ICONSET=build/SpoofNow.iconset
mkdir -p "$ICONSET"
(cd frontend && node scripts/icon.mjs ../brand/icon.svg ../build/icon-1024.png)
for s in 16 32 128 256 512; do
  sips -z $s $s build/icon-1024.png --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) build/icon-1024.png --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o build/SpoofNow.icns

echo "3/3 app"
uv run --locked --group dev pyinstaller --noconfirm --clean --windowed --name SpoofNow \
  --icon "$PWD/build/SpoofNow.icns" \
  --osx-bundle-identifier local.spoofnow \
  --add-data "$PWD/frontend/dist:frontend/dist" \
  --collect-all pymobiledevice3 \
  --collect-submodules uvicorn --collect-submodules webview \
  --recursive-copy-metadata pymobiledevice3 \
  --distpath dist --workpath build/pyinstaller --specpath build \
  packaging/launch.py

echo "Built dist/SpoofNow.app"
