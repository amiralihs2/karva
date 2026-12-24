#!/bin/zsh
# Builds Karva.app (native window for the local Karva server) into ~/Applications. Run from anywhere: npm run mac:app
set -euo pipefail
repository="$(cd -- "$(dirname -- "$0")/.." && pwd)"
node_path="$(command -v node || true)"
target="${KARVA_APP_DIR:-$HOME/Applications}/Karva.app"
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT

mkdir -p "$build/Karva.app/Contents/MacOS" "$build/Karva.app/Contents/Resources"
swiftc -O -framework AppKit -framework WebKit "$repository/macos/KarvaLauncher.swift" -o "$build/Karva.app/Contents/MacOS/Karva"
cp "$repository/macos/Karva.icns" "$build/Karva.app/Contents/Resources/Karva.icns"
version="$(git -C "$repository" rev-parse --short HEAD 2>/dev/null || echo dev)"
cat > "$build/Karva.app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Karva</string>
  <key>CFBundleDisplayName</key><string>Karva</string>
  <key>CFBundleIdentifier</key><string>local.karva.launcher</string>
  <key>CFBundleExecutable</key><string>Karva</string>
  <key>CFBundleIconFile</key><string>Karva</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSAppleEventsUsageDescription</key><string>Karva uses Microsoft Word to save your approved CV and cover letter as PDF files.</string>
  <key>KarvaRepository</key><string>${repository//&/&amp;}</string>
  <key>KarvaNode</key><string>${node_path//&/&amp;}</string>
</dict></plist>
PLIST
codesign --force --sign - "$build/Karva.app" >/dev/null 2>&1

mkdir -p "$(dirname -- "$target")"
rm -rf "$target"
mv "$build/Karva.app" "$target"
touch "$target"
echo "Built $target"
echo "Drag it from Finder onto your Dock, or run: open \"$target\""
