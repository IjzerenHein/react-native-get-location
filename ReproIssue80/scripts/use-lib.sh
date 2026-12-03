#!/usr/bin/env bash
# Switch the library build under test, then reinstall pods.
#   scripts/use-lib.sh 7.0.3                 # released version (has the bug)
#   scripts/use-lib.sh fix                   # PR #81 commit
#   scripts/use-lib.sh <any npm spec>        # e.g. latest, or github:douglasjunior/react-native-get-location#<sha>
set -euo pipefail
cd "$(dirname "$0")/.."
FIX_SHA=0b5f0781f717648f285bee3f58841f71aaeae652
spec="${1:-7.0.3}"
case "$spec" in
  fix) spec="github:douglasjunior/react-native-get-location#$FIX_SHA" ;;
  github:*|file:*|http*) ;;
  *) spec="react-native-get-location@$spec" ;;
esac
echo "Installing $spec"
npm install "$spec"
(cd ios && pod install)
echo "Done. Rebuild the app (a Metro reload is not enough: the change is native)."
