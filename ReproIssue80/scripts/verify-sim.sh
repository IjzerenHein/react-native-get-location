#!/usr/bin/env bash
# Build a Release app (JS bundled, no Metro needed), run the simulated scenarios on a simulator
# and print the result. Exit code 0 = all scenarios pass (issue #80 fixed), 1 = failure.
#   scripts/verify-sim.sh [simulator-udid]      (default: first booted simulator)
set -euo pipefail
cd "$(dirname "$0")/../ios"
BUNDLE_ID=org.reactjs.native.example.ReproIssue80
UDID="${1:-$(xcrun simctl list devices booted | grep -Eo '[0-9A-F-]{36}' | head -1)}"
[ -n "$UDID" ] || { echo "No booted simulator; boot one or pass a UDID." >&2; exit 2; }

echo "Building (Release, simulator $UDID)…"
xcodebuild -workspace ReproIssue80.xcworkspace -scheme ReproIssue80 -configuration Release \
  -sdk iphonesimulator -destination "id=$UDID" -derivedDataPath build CODE_SIGNING_ALLOWED=NO \
  build > build/verify.log 2>&1 || { tail -40 build/verify.log; exit 2; }

xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
xcrun simctl install "$UDID" build/Build/Products/Release-iphonesimulator/ReproIssue80.app
RESULT="$(xcrun simctl get_app_container "$UDID" "$BUNDLE_ID" data)/Documents/repro-result.json"
rm -f "$RESULT"
xcrun simctl launch "$UDID" "$BUNDLE_ID" -autorun YES > /dev/null
for _ in $(seq 1 60); do [ -f "$RESULT" ] && break; sleep 1; done
[ -f "$RESULT" ] || { echo "No result after 60 s" >&2; exit 2; }

node -e '
const r = require(process.argv[1]);
console.log(`\nreact-native-get-location ${r.libraryVersion}, native build ${r.libraryHasFix ? "WITH" : "WITHOUT"} the PR #81 change\n`);
for (const s of r.results) {
  console.log(`${s.pass ? "PASS" : "FAIL"}  ${s.title}`);
  for (const c of s.checks) console.log(`        ${c.ok ? "✓" : "✗"} ${c.label}`);
  for (const n of s.notes) console.log(`        ${n}`);
}
console.log(`\n${r.issue80Reproduced ? "Issue #80 REPRODUCED" : "Issue #80 not reproduced (fixed)"}`);
process.exit(r.pass ? 0 : 1);
' "$RESULT"
