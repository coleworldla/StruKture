#!/usr/bin/env bash
# Build StruKtureTC.driver ("StruKture TC Out", the Core Audio plug-in) and its check tool into $1 (default build/tcdev).
# Ad-hoc signed like the app; installs to /Library/Audio/Plug-Ins/HAL (StruKture does it with an admin prompt).
set -euo pipefail
OUT="${1:-build/tcdev}"
HERE="$(cd "$(dirname "$0")" && pwd)"
B="$OUT/StruKtureTC.driver/Contents"
rm -rf "$OUT/StruKtureTC.driver"
mkdir -p "$B/MacOS"
cp "$HERE/Info.plist" "$B/Info.plist"
clang -arch arm64 -arch x86_64 -O2 -Wall -Wextra -Wno-unused-parameter -bundle -mmacosx-version-min=11.0 \
  -framework CoreAudio -framework CoreFoundation -o "$B/MacOS/StruKtureTC" "$HERE/StruKtureTCDevice.c"
codesign --force --sign - --timestamp=none "$OUT/StruKtureTC.driver"
clang -O2 -Wall -Wextra -mmacosx-version-min=11.0 -framework CoreAudio -framework CoreFoundation \
  -o "$OUT/tc_device_check" "$HERE/tc_device_check.c"
echo "built $OUT/StruKtureTC.driver"
