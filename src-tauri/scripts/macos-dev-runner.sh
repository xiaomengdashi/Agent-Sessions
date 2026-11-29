#!/bin/sh
# Cargo runner for macOS: a bare executable shows its file name (`agent-sessions`)
# in the Dock, so `cargo run` / `tauri dev` launch the app from a minimal
# `Agent Sessions.app` bundle instead. Other binaries (tests, examples) run as-is.
set -e

bin="$1"
shift

if [ "$(basename "$bin")" != "agent-sessions" ]; then
  exec "$bin" "$@"
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
app="$(dirname "$bin")/dev-bundle/Agent Sessions.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"

ln -f "$bin" "$app/Contents/MacOS/Agent Sessions" 2>/dev/null ||
  cp -f "$bin" "$app/Contents/MacOS/Agent Sessions"
cp -f "$root/icons/icon.icns" "$app/Contents/Resources/icon.icns"

cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Agent Sessions</string>
  <key>CFBundleDisplayName</key><string>Agent Sessions</string>
  <key>CFBundleExecutable</key><string>Agent Sessions</string>
  <key>CFBundleIdentifier</key><string>dev.kolane.agent-sessions</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

exec "$app/Contents/MacOS/Agent Sessions" "$@"
