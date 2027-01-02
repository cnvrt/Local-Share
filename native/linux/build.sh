#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
BUILD_DIR="$SCRIPT_DIR/build"
RELEASE_DIR="$SCRIPT_DIR/release"

rm -rf "$BUILD_DIR" "$RELEASE_DIR"
mkdir -p "$BUILD_DIR" "$RELEASE_DIR"

node "$ROOT_DIR/native/shared/embed-ui.mjs"

WEBKIT_PKG="webkit2gtk-4.1"
if ! pkg-config --exists "$WEBKIT_PKG"; then
  WEBKIT_PKG="webkit2gtk-4.0"
fi

echo "Building native Linux binary with $WEBKIT_PKG..."
g++ -O2 -std=c++17 -pthread \
  "$SCRIPT_DIR/main.cpp" \
  -o "$BUILD_DIR/localshare" \
  $(pkg-config --cflags --libs gtk+-3.0 "$WEBKIT_PKG")
strip "$BUILD_DIR/localshare"

# 1. Package .deb
DEB_DIR="$BUILD_DIR/deb"
mkdir -p "$DEB_DIR/DEBIAN" "$DEB_DIR/usr/bin" "$DEB_DIR/usr/share/applications" "$DEB_DIR/usr/share/icons/hicolor/512x512/apps"
cp "$BUILD_DIR/localshare" "$DEB_DIR/usr/bin/localshare"
chmod 755 "$DEB_DIR/usr/bin/localshare"
cp "$ROOT_DIR/native/assets/icon.png" "$DEB_DIR/usr/share/icons/hicolor/512x512/apps/localshare.png"

cat > "$DEB_DIR/usr/share/applications/localshare.desktop" <<'EOF'
[Desktop Entry]
Name=LocalShare
Comment=Private Local Network File Sharing, Chat & Walkie-Talkie
Exec=localshare
Icon=localshare
Terminal=false
Type=Application
Categories=Network;FileTransfer;
EOF

cat > "$DEB_DIR/DEBIAN/control" <<'EOF'
Package: localshare
Version: 1.0.0
Section: net
Priority: optional
Architecture: amd64
Maintainer: LocalShare <localshare@users.noreply.github.com>
Description: LocalShare — Native LAN File Sharing, Chat & Walkie-Talkie
EOF

dpkg-deb --build "$DEB_DIR" "$RELEASE_DIR/LocalShare-Linux.deb"

# 2. Package AppImage
APPDIR="$BUILD_DIR/LocalShare.AppDir"
mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/share/icons/hicolor/512x512/apps"
cp "$BUILD_DIR/localshare" "$APPDIR/usr/bin/localshare"
cp "$ROOT_DIR/native/assets/icon.png" "$APPDIR/localshare.png"
cp "$ROOT_DIR/native/assets/icon.png" "$APPDIR/usr/share/icons/hicolor/512x512/apps/localshare.png"
cp "$DEB_DIR/usr/share/applications/localshare.desktop" "$APPDIR/localshare.desktop"

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
HERE="$(dirname "$(readlink -f "${0}")")"
exec "$HERE/usr/bin/localshare" "$@"
EOF
chmod +x "$APPDIR/AppRun"

APPIMAGETOOL="$BUILD_DIR/appimagetool-x86_64.AppImage"
curl -fsSL -o "$APPIMAGETOOL" "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage"
chmod +x "$APPIMAGETOOL"
APPIMAGE_EXTRACT_AND_RUN=1 ARCH=x86_64 "$APPIMAGETOOL" "$APPDIR" "$RELEASE_DIR/LocalShare-Linux.AppImage"

ls -lh "$RELEASE_DIR"
