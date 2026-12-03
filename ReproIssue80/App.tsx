/**
 * Reproduction app for react-native-get-location issue #80:
 * "iOS 7.x: pending request shows the permission prompt when an 'Allow Once' grant expires mid-request"
 * https://github.com/douglasjunior/react-native-get-location/issues/80
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Button,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import GetLocation from 'react-native-get-location';

import { Probe, ProbeState } from './src/probe';
import { Demo } from './src/Demo';
import { runScenarios, ScenarioResult, track, Tracked } from './src/scenarios';

const libVersion: string =
  require('react-native-get-location/package.json').version;

function usePolledState(intervalMs = 400) {
  const [state, setState] = useState<ProbeState | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = () => Probe.getState().then(s => alive && setState(s));
    tick();
    const id = setInterval(tick, intervalMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [intervalMs]);
  return state;
}

export default function App() {
  const [tab, setTab] = useState<'sim' | 'real'>('sim');
  const state = usePolledState();

  if (state?.demo) {
    return (
      <SafeAreaProvider>
        <StatusBar barStyle="dark-content" />
        <SafeAreaView style={styles.root}>
          <Demo state={state} />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.root}>
        <Text style={styles.h1}>Issue #80 repro</Text>
        <Text style={styles.small}>
          react-native-get-location {libVersion} · native build:{' '}
          {state == null
            ? '…'
            : !state.libraryClassFound
            ? 'library class not found'
            : state.libraryHasFix
            ? 'WITH PR #81 fix'
            : 'WITHOUT fix'}
        </Text>
        <View style={styles.tabs}>
          <TabButton
            label="Simulated (automated)"
            active={tab === 'sim'}
            onPress={() => setTab('sim')}
          />
          <TabButton
            label="Real Allow Once (manual)"
            active={tab === 'real'}
            onPress={() => setTab('real')}
          />
        </View>
        {tab === 'sim' ? (
          <SimulatedTab state={state} />
        ) : (
          <RealTab state={state} />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function TabButton(props: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Text
      onPress={props.onPress}
      style={[styles.tab, props.active && styles.tabActive]}
    >
      {props.label}
    </Text>
  );
}

// ---------------------------------------------------------------------------------------------
// Simulated

function SimulatedTab({ state }: { state: ProbeState | null }) {
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ScenarioResult[] | null>(null);
  const autorunDone = useRef(false);

  const run = useCallback(async () => {
    setRunning(true);
    setResults([]);
    const final = await runScenarios(setResults);
    setRunning(false);
    const s = await Probe.getState();
    const summary = {
      libraryVersion: libVersion,
      libraryHasFix: s.libraryHasFix,
      pass: final.every(r => r.pass),
      issue80Reproduced: final.find(r => r.id === 'issue-80')?.pass === false,
      results: final,
    };
    Probe.writeResult(JSON.stringify(summary, null, 2));
  }, []);

  useEffect(() => {
    if (state?.autorun && !autorunDone.current) {
      autorunDone.current = true;
      run();
    }
  }, [state?.autorun, run]);

  const issue = results?.find(r => r.id === 'issue-80');

  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <Text style={styles.p}>
        Runs the library's real native code against a faked Core Location
        authorization status. No real prompt is shown; the probe records whether
        the library <Text style={styles.b}>asked</Text> for one.
      </Text>
      <Button
        title={running ? 'Running…' : 'Run scenarios'}
        disabled={running}
        onPress={run}
      />
      {issue && (
        <View style={[styles.banner, issue.pass ? styles.ok : styles.bad]}>
          <Text style={styles.bannerText}>
            {issue.pass
              ? '✅ Issue #80 NOT reproduced: the fix works'
              : '❌ Issue #80 REPRODUCED'}
          </Text>
        </View>
      )}
      {results?.map(r => (
        <View key={r.id} style={styles.card}>
          <Text style={styles.b}>
            {r.pass ? '✅' : '❌'} {r.title}
          </Text>
          <Text style={styles.small}>{r.description}</Text>
          {r.checks.map(c => (
            <Text key={c.label} style={styles.mono}>
              {c.ok ? '  ✓ ' : '  ✗ '}
              {c.label}
            </Text>
          ))}
          {r.notes.map(n => (
            <Text key={n} style={styles.small}>
              {n}
            </Text>
          ))}
        </View>
      ))}
      {state && <EventLog state={state} />}
    </ScrollView>
  );
}

// ---------------------------------------------------------------------------------------------
// Real

const TIMEOUTS = [30_000, 120_000, 300_000, 600_000];

function RealTab({ state }: { state: ProbeState | null }) {
  const [timeout, setTimeoutMs] = useState(300_000);
  const [blockFixes, setBlockFixes] = useState(true);
  const [request, setRequest] = useState<
    (Tracked & { startedAt: number }) | null
  >(null);
  const [, forceRender] = useState(0);

  useEffect(() => {
    Probe.configure({ simulate: false, blockFixes });
  }, [blockFixes]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', s =>
      Probe.log('APP_STATE', s),
    );
    const id = setInterval(() => forceRender(n => n + 1), 1000);
    return () => {
      sub.remove();
      clearInterval(id);
    };
  }, []);

  const start = () => {
    Probe.log('JS', `getCurrentPosition({ timeout: ${timeout} })`);
    const p = GetLocation.getCurrentPosition({
      timeout,
      enableHighAccuracy: true,
    });
    const t = track(p);
    p.then(
      () => Probe.log('JS_RESULT', 'RESOLVED'),
      e => Probe.log('JS_RESULT', String(e?.code ?? e)),
    );
    setRequest(Object.assign(t, { startedAt: Date.now() }));
  };

  const reproduced = (state?.libUnexpectedPromptCount ?? 0) > 0;
  const expired = state?.events.some(
    e =>
      e.type === 'REAL_STATUS' &&
      e.detail === 'notDetermined' &&
      request &&
      e.t > request.startedAt,
  );

  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <Text style={styles.p}>
        Steps (device or simulator):{'\n'}
        1. Tap “Request permission” and choose{' '}
        <Text style={styles.b}>Allow Once</Text>. (Reset first with Settings, or
        `xcrun simctl privacy booted reset location
        org.reactjs.native.example.ReproIssue80`.){'\n'}
        2. Keep “Block location fixes” on, so the request stays pending like
        indoors.{'\n'}
        3. Tap “getCurrentPosition”, then send the app to the background (home).
        {'\n'}
        4. Wait until iOS revokes the grant (the log shows REAL_STATUS
        notDetermined), then return to the app before the timeout.{'\n'}
        Without the fix the system prompt appears and the probe logs
        LIB_PROMPT_UNEXPECTED. With the fix there is no prompt and the request
        rejects with UNAUTHORIZED.
      </Text>

      {state && (
        <View style={styles.card}>
          <Text style={styles.mono}>
            real status: {state.realStatus} ({state.accuracy})
          </Text>
          <Text style={styles.mono}>
            lib prompts: {state.libPromptCount} (unexpected:{' '}
            {state.libUnexpectedPromptCount})
          </Text>
          <Text style={styles.mono}>lib starts: {state.libStartCount}</Text>
          <Text style={styles.mono}>app prompts: {state.appPromptCount}</Text>
          <Text style={styles.mono}>
            request:{' '}
            {request == null
              ? '-'
              : request.settled
              ? `${request.outcome} after ${Math.round(
                  (request.afterMs ?? 0) / 1000,
                )} s`
              : `pending ${Math.round(
                  (Date.now() - request.startedAt) / 1000,
                )} s / ${timeout / 1000} s`}
          </Text>
          {request != null && (
            <Text style={styles.mono}>
              grant expired: {expired ? 'yes' : 'not yet'}
            </Text>
          )}
        </View>
      )}

      {reproduced && (
        <View style={[styles.banner, styles.bad]}>
          <Text style={styles.bannerText}>
            ❌ Issue #80 REPRODUCED: the library asked for authorization
            mid-request
          </Text>
        </View>
      )}
      {!reproduced && expired && request?.settled && (
        <View style={[styles.banner, styles.ok]}>
          <Text style={styles.bannerText}>
            ✅ Grant expired mid-request, no prompt; request ended with{' '}
            {request.outcome}
          </Text>
        </View>
      )}

      <View style={styles.row}>
        <Text>Block location fixes</Text>
        <Switch value={blockFixes} onValueChange={setBlockFixes} />
      </View>
      <View style={styles.row}>
        <Text>Timeout</Text>
        {TIMEOUTS.map(t => (
          <Text
            key={t}
            onPress={() => setTimeoutMs(t)}
            style={[styles.chip, t === timeout && styles.chipActive]}
          >
            {t / 1000}s
          </Text>
        ))}
      </View>
      <Button
        title="1. Request permission (app-gated)"
        onPress={() => Probe.requestPermission()}
      />
      <Button
        title="2. getCurrentPosition"
        onPress={start}
        disabled={request != null && !request.settled}
      />
      <Button
        title="Open app settings"
        onPress={() => GetLocation.openSettings()}
      />
      <Button
        title="Clear log and counters"
        onPress={() => {
          Probe.reset();
          setRequest(null);
        }}
      />
      {state && <EventLog state={state} />}
    </ScrollView>
  );
}

// ---------------------------------------------------------------------------------------------

function EventLog({ state }: { state: ProbeState }) {
  if (state.events.length === 0) {
    return null;
  }
  const t0 = state.events[0].t;
  return (
    <View style={styles.card}>
      <Text style={styles.b}>Event log</Text>
      {state.events.slice(-80).map((e, i) => (
        <Text
          key={i}
          style={[
            styles.mono,
            e.type === 'LIB_PROMPT_UNEXPECTED' && styles.red,
          ]}
        >
          +{((e.t - t0) / 1000).toFixed(1)}s {e.type} {e.detail}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#fafafa', paddingHorizontal: 12 },
  h1: { fontSize: 22, fontWeight: '700', marginTop: 8 },
  p: { marginVertical: 8, lineHeight: 19 },
  b: { fontWeight: '700' },
  small: { fontSize: 12, color: '#555', marginVertical: 2 },
  mono: { fontFamily: 'Menlo', fontSize: 11 },
  red: { color: '#c00', fontWeight: '700' },
  tabs: { flexDirection: 'row', marginVertical: 8, gap: 8 },
  tab: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
    backgroundColor: '#e5e5e5',
    overflow: 'hidden',
  },
  tabActive: { backgroundColor: '#2563eb', color: 'white' },
  scroll: { paddingBottom: 40, gap: 8 },
  card: {
    backgroundColor: 'white',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#e5e5e5',
  },
  banner: { borderRadius: 8, padding: 12 },
  bannerText: { color: 'white', fontWeight: '700' },
  ok: { backgroundColor: '#15803d' },
  bad: { backgroundColor: '#b91c1c' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chip: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 12,
    backgroundColor: '#e5e5e5',
    overflow: 'hidden',
  },
  chipActive: { backgroundColor: '#2563eb', color: 'white' },
});
