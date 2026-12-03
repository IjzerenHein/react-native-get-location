# Reproduction app for issue #80

> iOS 7.x: a pending request shows the permission prompt when an "Allow Once" grant expires mid-request
> https://github.com/douglasjunior/react-native-get-location/issues/80. Fix: PR #81.

This is a plain React Native app (iOS only) that installs `react-native-get-location` from npm or
from a git commit. It also includes a small test-only native module, **LocationProbe**
(`native/LocationProbe`). LocationProbe swizzles a few `CLLocationManager` methods, so it can see,
and optionally fake, what the library does. It is not part of the library.

The bug signal: the library calls `-requestWhenInUseAuthorization` on a request that has **already
started updating location**. The probe logs this as `LIB_PROMPT_UNEXPECTED`. On a real device, that
call is what makes the system prompt appear.

## Setup

```sh
cd ReproIssue80
npm install
cd ios && pod install && cd ..
```

Choose the library build under test, then rebuild the app. A Metro reload is not enough, because the change is native.

```sh
npm run use-lib -- 7.0.3   # released version, has the bug (default in package.json)
npm run use-lib -- fix     # PR #81 commit 0b5f078
npm run use-lib -- latest  # or any npm spec / github:owner/repo#sha
```

The app header shows which native code was compiled in ("WITH PR #81 fix" or "WITHOUT fix"). The
probe detects this at runtime from an ivar that only exists in the fixed version.

## 1. Simulated (automated, deterministic)

Simulation mode fakes the authorization status that `CLLocationManager` reports. It fires the
`locationManagerDidChangeAuthorization:` callback on the library's managers and blocks real location
fixes. The library's real native code runs through the exact sequence from the issue:

1. Authorized, so `getCurrentPosition({ timeout })` starts updating and waits for a fix.
2. The status becomes `notDetermined` (the "Allow Once" grant expired).
3. Check whether the library asked for authorization again.

Regression scenarios: the first-run prompt and resolve, denied → `UNAUTHORIZED`, a second call
cancelling the first, and a repeated `notDetermined` callback while the prompt is showing.

To run it on a booted simulator from the command line (Release build, no Metro needed):

```sh
npm run verify:sim            # optional: -- <simulator-udid>
```

Exit code 0 means every scenario passes. You can also open the app and tap **Run scenarios**.

Results observed on an iOS 26.5 simulator:

| Scenario | 7.0.3 | PR #81 (0b5f078) |
| --- | --- | --- |
| Issue #80: grant expires mid-request | ❌ library requests authorization again; then `TIMEOUT` | ✅ no request; `UNAUTHORIZED` after ~70 ms |
| First run: prompt once, resolve | ✅ | ✅ |
| Denied → `UNAUTHORIZED` | ✅ | ✅ |
| Second call cancels the first | ✅ | ✅ |
| Repeated `notDetermined` while prompting | ❌ 2 requests | ✅ 1 request |

## 2. Real "Allow Once" (manual, device or simulator)

Real mode passes everything through to Core Location. The probe only observes: the real
authorization status, who requested authorization, and app state changes.

1. Reset the permission (Settings, or
   `xcrun simctl privacy booted reset location org.reactjs.native.example.ReproIssue80`).
2. Open the **Real Allow Once** tab, tap **Request permission (app-gated)** and choose **Allow Once**.
3. Leave **Block location fixes** on, so the request stays pending as it would indoors. Pick a
   long timeout (5 min).
4. Tap **getCurrentPosition**, then send the app to the background.
5. Wait until iOS revokes the temporary grant. It can take a while, and the timing is up to iOS.
   Come back before the timeout runs out. The log shows `REAL_STATUS notDetermined` once the
   grant has expired.

- **7.0.3:** the system prompt appears and the app shows "Issue #80 REPRODUCED".
- **PR #81:** no prompt, and the request ends with `UNAUTHORIZED`.

## 3. Screen-recorded demo

```sh
npm run use-lib -- 7.0.3 && npm run record:demo -- recordings/bug.mp4
npm run use-lib -- fix   && npm run record:demo -- recordings/fixed.mp4
```

The script launches the app with `-demo YES` on a dedicated simulator named `ReproIssue80`. It
creates that simulator if needed and reboots it before every recording, so no alert from an earlier
run is left on screen. The demo screen narrates one run of the issue #80 scenario.

What is real in the recording:

- The library's native code runs unchanged.
- The app really goes to the background (the script opens Settings) and comes back.
- The real permission is reset to "not determined" first. The library's prompt request is
  forwarded to iOS, so if the library asks, the **real system prompt** appears.

What is simulated: the "Allow Once" grant and its expiry. A script can't tap "Allow Once" or decide
when iOS revokes the grant.

- **7.0.3:** the iOS location prompt appears when the user returns to the app.
- **PR #81:** no prompt, and the request ends with `UNAUTHORIZED`.
