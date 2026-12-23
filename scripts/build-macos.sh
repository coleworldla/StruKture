#!/usr/bin/env bash
# StruKture - the Mac app and its disk image, built on this Mac in one go (Apple Silicon).
#
#   scripts/build-macos.sh                  the disk image: dist/mac/StruKture-<version>-macOS-arm64.dmg
#   scripts/build-macos.sh --check          the same, after the interface's and the native tests
#   scripts/build-macos.sh --out <folder>   and a copy of it there
#
# Needs the Xcode command line tools (xcode-select --install), CMake, Rust, and Node 20.19+ / 22.12+ (or mise, which
# brings Node 24). Uses Ninja when it is there. The first build fetches JUCE, Ableton Link and Essentia; a later one
# compiles only what changed. Nothing is uploaded: attach the disk image to a release yourself.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
build="$repo/cpp/build-mac"
check=0; out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check=1; shift ;;
    --out) [ $# -ge 2 ] || { echo "--out needs a folder" >&2; exit 2; }; out="$2"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0" | cut -c3-; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done
say() { printf '\n== %s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1 - $2" >&2; exit 1; }; }

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || { echo "this builds on an Apple Silicon Mac" >&2; exit 1; }
xcode-select -p >/dev/null 2>&1 || { echo "missing: Apple's compiler - run: xcode-select --install" >&2; exit 1; }
need cmake "brew install cmake"
[ -x "$HOME/.cargo/bin/cargo" ] || need cargo "https://rustup.rs"
# such a drive keeps a "._" file beside every file: git and codesign both stumble over them
case "$(diskutil info -plist "$(df -P "$repo" | awk 'NR==2 {print $1}')" 2>/dev/null | plutil -extract FilesystemType raw - 2>/dev/null || true)" in
  exfat|msdos) echo "this folder is on an exFAT or FAT drive - build from a copy on the Mac's own disk (--out can point at the drive)" >&2; exit 1 ;;
esac
[ -z "$out" ] || [ -d "$out" ] || { echo "no such folder: $out" >&2; exit 1; }

node_ok() { node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit((a === 20 && b >= 19) || (a === 22 && b >= 12) || a > 22 ? 0 : 1)' >/dev/null 2>&1; }
if node_ok; then with_node() { "$@"; }
elif command -v mise >/dev/null 2>&1; then with_node() { mise exec node@24 -- "$@"; }
else echo "missing: Node.js 20.19+ or 22.12+ - https://nodejs.org" >&2; exit 1; fi

started=$SECONDS
jobs=$(( $(sysctl -n hw.ncpu) - 1 )); [ "$jobs" -ge 1 ] || jobs=1

say "the interface"
cd "$repo/frontend"
# npm writes this file last: older than the lock, or not there, is an install to do (again)
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then with_node npm ci --no-audit --no-fund; fi
with_node npm run build
if [ "$check" = 1 ]; then say "the interface's tests"; with_node npx vitest run --retry 2; fi
cd "$repo"

say "the app"
# CMake keeps the version of the first build in this folder: say it every time, as package-windows.ps1 does
number() { sed -n "s/^set($1 \"\([0-9.]*\)\".*/\1/p" "$repo/cpp/juce_app/CMakeLists.txt"; }
version="$(number STRUKTURE_APP_VERSION)"; build_number="$(number STRUKTURE_APP_BUILD_VERSION)"
[ -n "$version" ] && [ -n "$build_number" ] || { echo "could not read the version from cpp/juce_app/CMakeLists.txt" >&2; exit 1; }
generator=()
if [ ! -f "$build/CMakeCache.txt" ] && command -v ninja >/dev/null 2>&1; then generator=(-G Ninja); fi
cmake -S cpp -B "$build" ${generator[@]+"${generator[@]}"} -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DBUILD_JUCE_APP=ON -DBUILD_TD_PLUGIN=OFF -DSTRUKTURE_ENABLE_TORCH_ANALYZER=OFF -DSTRUKTURE_ENABLE_ONNX_RUNTIME=OFF \
  -DSTRUKTURE_APP_VERSION="$version" -DSTRUKTURE_APP_BUILD_VERSION="$build_number"
cmake --build "$build" --target StruKtureApp -j "$jobs"
if [ "$check" = 1 ]; then
  say "the native tests"
  cmake --build "$build" -j "$jobs"
  # the BACKUP peer test needs a second loopback address, which a Mac has not (BACKUP is on hold on the Mac)
  ctest --test-dir "$build" --output-on-failure --timeout 180 -j 4 -E '^backup_peer$'
fi

say "the disk image"
bash "$repo/scripts/package-macos.sh" "$build"
dmg="$repo/dist/mac/StruKture-$version-macOS-arm64.dmg"
if [ -n "$out" ]; then cp -X "$dmg" "$out/"; dmg="$out/$(basename "$dmg")"; fi
say "done in $((SECONDS - started)) s: $dmg"
