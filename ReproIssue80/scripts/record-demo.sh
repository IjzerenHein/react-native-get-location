#!/usr/bin/env bash
# Records the issue #80 demo on a simulator, for the library build currently installed
# (switch with scripts/use-lib.sh first).
#   scripts/record-demo.sh <out.mp4> [simulator-udid]
# Without a UDID it uses (and creates if needed) a dedicated simulator named "ReproIssue80".
# The simulator is rebooted first, so no permission alert from an earlier run is left on screen.
set -euo pipefail
OUT="$(cd "$(dirname "${1:?usage: record-demo.sh <out.mp4> [udid]}")" && pwd)/$(basename "$1")"
cd "$(dirname "$0")/../ios"
BUNDLE_ID=org.reactjs.native.example.ReproIssue80
UDID="${2:-}"
if [ -z "$UDID" ]; then
  UDID=$(xcrun simctl list devices available | grep -E '^ +ReproIssue80 \(' | grep -Eo '[0-9A-F-]{36}' | head -1 || true)
  if [ -z "$UDID" ]; then
    TYPE=$(xcrun simctl list devicetypes | grep -Eo 'com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-[0-9]+-Pro\)' | tr -d ')' | sort -V | tail -1)
    RUNTIME=$(xcrun simctl list runtimes available | grep -Eo 'com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9]+-[0-9]+$' | tail -1)
    UDID=$(xcrun simctl create ReproIssue80 "$TYPE" "$RUNTIME")
    echo "Created simulator ReproIssue80 ($TYPE, $RUNTIME)"
  fi
fi
echo "Rebooting simulator $UDID for a clean screen…"
xcrun simctl shutdown "$UDID" 2>/dev/null || true
xcrun simctl boot "$UDID"
xcrun simctl bootstatus "$UDID" > /dev/null
sleep 5

echo "Building (Release, simulator $UDID)…"
xcodebuild -workspace ReproIssue80.xcworkspace -scheme ReproIssue80 -configuration Release \
  -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath build CODE_SIGNING_ALLOWED=NO \
  build > build/record.log 2>&1 || { tail -40 build/record.log; exit 2; }

xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
xcrun simctl install "$UDID" build/Build/Products/Release-iphonesimulator/ReproIssue80.app
# Real permission back to "not determined", so a prompt request by the library shows the real alert.
xcrun simctl privacy "$UDID" reset location "$BUNDLE_ID"
xcrun simctl ui "$UDID" appearance light >/dev/null 2>&1 || true

xcrun simctl io "$UDID" recordVideo --codec=h264 --force "$OUT" &
REC=$!
sleep 2
xcrun simctl launch "$UDID" "$BUNDLE_ID" -demo YES > /dev/null
sleep 8                                                   # request started and pending
xcrun simctl launch "$UDID" com.apple.Preferences > /dev/null  # user leaves the app
sleep 4
xcrun simctl launch "$UDID" "$BUNDLE_ID" -demo YES > /dev/null # user comes back (same process)
sleep 10
kill -INT $REC
wait $REC 2>/dev/null || true
xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
xcrun simctl shutdown "$UDID" 2>/dev/null || true   # also clears any alert left on screen
echo "Saved $OUT"
