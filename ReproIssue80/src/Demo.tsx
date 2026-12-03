// Narrated, single-run version of the issue #80 scenario, made for screen recordings
// (scripts/record-demo.sh launches the app with `-demo YES`).
//
// What is real: the library's native code, the app going to the background and back, and the
// iOS permission prompt (the real status is "not determined" and the library's prompt request is
// forwarded to iOS). What is simulated: the "Allow Once" grant and its expiry (the probe fakes the
// status the library sees), because a script cannot tap "Allow Once" or decide when iOS revokes it.

import { useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import GetLocation from 'react-native-get-location';

import { Probe, ProbeState, sleep, waitFor } from './probe';
import { track, Tracked } from './scenarios';

const TIMEOUT = 30000;

type Step = { text: string; at: number };

export function Demo({ state }: { state: ProbeState | null }) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [verdict, setVerdict] = useState<'bug' | 'fixed' | 'other' | null>(
    null,
  );
  const [request, setRequest] = useState<
    (Tracked & { startedAt: number }) | null
  >(null);
  const [, tick] = useState(0);
  const started = useRef(false);

  useEffect(() => {
    const id = setInterval(() => tick(n => n + 1), 250);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    const add = (text: string) =>
      setSteps(s => [...s, { text, at: Date.now() }]);

    (async () => {
      Probe.reset();
      Probe.configure({
        simulate: true,
        status: 'authorizedWhenInUse',
        blockFixes: true,
        forwardPrompts: true,
      });
      await sleep(1500);
      add('1. The user granted location: “Allow Once” (simulated)');
      await sleep(1500);
      add(
        `2. App calls getCurrentPosition({ timeout: ${
          TIMEOUT / 1000
        }s }), and it waits for a GPS fix (none comes, like indoors)`,
      );
      const p = GetLocation.getCurrentPosition({
        timeout: TIMEOUT,
        enableHighAccuracy: true,
      });
      setRequest(Object.assign(track(p), { startedAt: Date.now() }));

      // Wait for the app to go to the background and come back (the recording script does this).
      let wentBackground = false;
      await new Promise<void>(resolve => {
        const sub = AppState.addEventListener('change', s => {
          if (s === 'background') {
            wentBackground = true;
          }
          if (s === 'active' && wentBackground) {
            sub.remove();
            resolve();
          }
        });
        setTimeout(() => {
          sub.remove();
          resolve();
        }, 20000);
      });
      add(
        '3. The user left the app; meanwhile iOS revoked the temporary “Allow Once” grant (simulated)',
      );
      await sleep(1200);
      add(
        '4. Back in the app, the permission is “not determined” again, and the request is still pending…',
      );
      Probe.simulateAuthorizationChange('notDetermined');

      await waitFor(async () => {
        const s = await Probe.getState();
        return s.libUnexpectedPromptCount > 0;
      }, 3000);
      const s = await Probe.getState();
      if (s.libUnexpectedPromptCount > 0) {
        setVerdict('bug');
      } else {
        await sleep(500);
        setVerdict('fixed');
      }
    })().catch(e => {
      add(`Error: ${String(e)}`);
      setVerdict('other');
    });
  }, []);

  const elapsed = request
    ? Math.round((Date.now() - request.startedAt) / 1000)
    : 0;
  const hasFix = state?.libraryHasFix;

  return (
    <View style={styles.root}>
      <Text style={styles.title}>Issue #80 demo</Text>
      <View style={[styles.badge, hasFix ? styles.green : styles.gray]}>
        <Text style={styles.badgeText}>
          react-native-get-location{' '}
          {hasFix == null
            ? '…'
            : hasFix
            ? 'with the PR #81 fix'
            : '7.0.3 (without the fix)'}
        </Text>
      </View>

      {verdict === 'bug' && (
        <View style={[styles.verdict, styles.red]}>
          <Text style={styles.verdictText}>
            ❌ BUG: the library made iOS show the location prompt. The app never
            asked for it.
          </Text>
        </View>
      )}
      {verdict === 'fixed' && (
        <View style={[styles.verdict, styles.green]}>
          <Text style={styles.verdictText}>
            ✅ FIXED: no prompt. The request ended with{' '}
            {request?.outcome ?? '…'}.
          </Text>
        </View>
      )}

      {steps.map(s => (
        <Text key={s.text} style={styles.step}>
          {s.text}
        </Text>
      ))}

      {request && (
        <Text style={styles.request}>
          request:{' '}
          {request.settled
            ? `${request.outcome} after ${(
                (request.afterMs ?? 0) / 1000
              ).toFixed(1)} s`
            : `pending (${elapsed} s)`}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: 16, gap: 12 },
  title: { fontSize: 26, fontWeight: '700' },
  badge: {
    alignSelf: 'flex-start',
    borderRadius: 14,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  badgeText: { color: 'white', fontWeight: '700' },
  step: { fontSize: 17, lineHeight: 23 },
  request: { fontFamily: 'Menlo', fontSize: 15, marginTop: 8 },
  verdict: { borderRadius: 10, padding: 14 },
  verdictText: { color: 'white', fontSize: 17, fontWeight: '700' },
  red: { backgroundColor: '#b91c1c' },
  green: { backgroundColor: '#15803d' },
  gray: { backgroundColor: '#525252' },
});
