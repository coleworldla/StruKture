#!/usr/bin/env bash
# StruKture - the macOS (Apple Silicon) disk image from a built app.
#
#   scripts/package-macos.sh [build-dir]        (default cpp/build-mac)
#
# Needs a build of the StruKtureApp target (the frontend built first: the app bundles frontend/dist). CMake's last
# POST_BUILD step ad-hoc signs the finished bundle; this checks that signature, then makes
#   dist/mac/StruKture-<version>-macOS-arm64.dmg      (StruKture.app + an Applications link to drag it onto)
# The app is not notarized: on first open macOS asks, and right-click > Open (once) opens it.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
build="${1:-$repo/cpp/build-mac}"
version="$(sed -n 's/^set(STRUKTURE_APP_VERSION "\([0-9.]*\)".*/\1/p' "$repo/cpp/juce_app/CMakeLists.txt")"
[ -n "$version" ] || { echo "could not read STRUKTURE_APP_VERSION" >&2; exit 1; }

app="$(find "$build" -maxdepth 5 -type d -name 'StruKture.app' -not -path '*/_deps/*' | head -n 1)"
[ -n "$app" ] || { echo "no StruKture.app under $build - build the StruKtureApp target first" >&2; exit 1; }
echo "== StruKture $version for macOS: $app"

# what a user needs is there: the UI and the helpers
for need in Contents/Resources/UI/index.html Contents/Resources/Helpers/strukture_mcp.py \
            Contents/Resources/Helpers/lightact/strukture_lightact.py Contents/Resources/Helpers/notch/notch_bridge.py \
            "Contents/Resources/Helpers/notch/StruKture Link.js" \
            Contents/PlugIns/StruKtureTC.driver/Contents/MacOS/StruKtureTC; do
    [ -e "$app/$need" ] || { echo "missing from the bundle: $need" >&2; exit 1; }
done
# the trained weights are bundled only by a private build (STRUKTURE_BUNDLE_MODELS=ON)
[ -d "$app/Contents/Resources/Models" ] || echo "note: no bundled models"
# StruKture TC Out runs inside coreaudiod on any Mac: both architectures, its own valid signature
case "$(lipo -archs "$app/Contents/PlugIns/StruKtureTC.driver/Contents/MacOS/StruKtureTC")" in
  *arm64*x86_64*|*x86_64*arm64*) ;; *) echo "StruKtureTC.driver is not universal" >&2; exit 1 ;; esac
codesign --verify --strict --verbose=2 "$app/Contents/PlugIns/StruKtureTC.driver"
arch="$(lipo -archs "$app/Contents/MacOS/StruKture")"
echo "   architectures: $arch"
case "$arch" in *arm64*) ;; *) echo "the app is not built for Apple Silicon (arm64)" >&2; exit 1 ;; esac
codesign --verify --deep --strict --verbose=2 "$app"

out="$repo/dist/mac"
stage="$out/stage"
dmg="$out/StruKture-$version-macOS-arm64.dmg"
rm -rf "$stage" "$dmg"
mkdir -p "$stage"
ditto "$app" "$stage/StruKture.app"
ln -s /Applications "$stage/Applications"
# hdiutil on a fresh runner now and then fails "Resource busy" (a scan still has the staged files open): try again
for attempt in 1 2 3 4 5; do
  if hdiutil create -volname "StruKture $version" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$dmg" >/dev/null; then break; fi
  if [ "$attempt" = 5 ]; then echo "hdiutil create failed 5 times" >&2; exit 1; fi
  echo "   hdiutil create failed (attempt $attempt) - again in $((attempt * 5)) s"
  sleep $((attempt * 5))
done
rm -rf "$stage"
hdiutil verify "$dmg" >/dev/null
echo "== $dmg ($(du -h "$dmg" | cut -f1))"
shasum -a 256 "$dmg"
