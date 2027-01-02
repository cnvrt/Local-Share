#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
BUILD_DIR="$SCRIPT_DIR/build"
RELEASE_DIR="$SCRIPT_DIR/release"
APP_BUNDLE="$BUILD_DIR/LocalShare.app"

rm -rf "$BUILD_DIR" "$RELEASE_DIR"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources" "$RELEASE_DIR"

# 1. Generate AppIcon.icns from native/assets/icon.png
ICONSET="$BUILD_DIR/AppIcon.iconset"
mkdir -p "$ICONSET"
SRC_PNG="$ROOT_DIR/native/assets/icon.png"
for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" "$SRC_PNG" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
  sz2=$((sz * 2))
  if [ "$sz2" -le 512 ]; then
    sips -z "$sz2" "$sz2" "$SRC_PNG" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
  fi
done
iconutil -c icns "$ICONSET" -o "$APP_BUNDLE/Contents/Resources/AppIcon.icns"

# 2. Compile Swift binary
swiftc -O \
  -framework Cocoa \
  -framework WebKit \
  "$SCRIPT_DIR/Sources/LocalShareCore.swift" \
  "$SCRIPT_DIR/Sources/main.swift" \
  -o "$APP_BUNDLE/Contents/MacOS/LocalShare"
strip "$APP_BUNDLE/Contents/MacOS/LocalShare"

# 3. Copy Info.plist & offline UI
cp "$SCRIPT_DIR/Info.plist" "$APP_BUNDLE/Contents/Info.plist"
cp "$ROOT_DIR/native/shared/offline-ui.html" "$APP_BUNDLE/Contents/Resources/offline-ui.html"

# 4. Create compressed DMG
hdiutil create -volname "LocalShare" -srcfolder "$APP_BUNDLE" -ov -format UDZO "$RELEASE_DIR/LocalShare-macOS.dmg"
ls -lh "$RELEASE_DIR"
