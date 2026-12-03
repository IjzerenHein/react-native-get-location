// Deterministic scenarios. The LocationProbe native module fakes CLLocationManager's
// authorization status and fires the delegate callbacks, so the library's real native code runs
// through the exact sequence of issue #80 without needing a real "Allow Once" grant to expire.

import GetLocation, { isLocationError } from 'react-native-get-location';
import { Probe, ProbeState, sleep, waitFor } from './probe';

export type Tracked = {
  settled: boolean;
  outcome?: string; // 'RESOLVED' or the LocationError code
  afterMs?: number;
};

export function track(promise: Promise<unknown>): Tracked {
  const tracked: Tracked = { settled: false };
  const start = Date.now();
  promise.then(
    () => {
      Object.assign(tracked, {
        settled: true,
        outcome: 'RESOLVED',
        afterMs: Date.now() - start,
      });
    },
    error => {
      const outcome = isLocationError(error) ? error.code : String(error);
      Object.assign(tracked, {
        settled: true,
        outcome,
        afterMs: Date.now() - start,
      });
    },
  );
  return tracked;
}

export type Check = { label: string; ok: boolean };

export type ScenarioResult = {
  id: string;
  title: string;
  description: string;
  pass: boolean;
  checks: Check[];
  notes: string[];
};

type Scenario = {
  id: string;
  title: string;
  description: string;
  run(): Promise<{ checks: Check[]; notes: string[] }>;
};

const TIMEOUT = 4000;

const state = () => Probe.getState();

async function begin(status: ProbeState['simStatus']) {
  Probe.reset();
  Probe.configure({ simulate: true, status, blockFixes: true });
  await sleep(100);
}

function describe(t: Tracked) {
  return t.settled ? `${t.outcome} after ${t.afterMs} ms` : 'still pending';
}

export const scenarios: Scenario[] = [
  {
    id: 'issue-80',
    title: 'Issue #80: "Allow Once" grant expires while a request is pending',
    description:
      'Authorized → getCurrentPosition starts and waits for a fix → status becomes notDetermined ' +
      '(temporary grant expired). The library must not ask for authorization again.',
    async run() {
      await begin('authorizedWhenInUse');
      const req = track(
        GetLocation.getCurrentPosition({
          timeout: TIMEOUT,
          enableHighAccuracy: true,
        }),
      );
      const started = await waitFor(
        async () => (await state()).libStartCount >= 1,
        3000,
      );
      if (!started) {
        return {
          checks: [{ label: 'request started updating location', ok: false }],
          notes: [],
        };
      }
      Probe.simulateAuthorizationChange('notDetermined');
      await waitFor(() => req.settled, TIMEOUT + 2000);
      const s = await state();
      const notes = [`request: ${describe(req)}`];
      if (req.outcome === 'TIMEOUT' && s.libUnexpectedPromptCount === 0) {
        notes.push(
          'No prompt, request ran into the timeout (6.0.1 behaviour).',
        );
      }
      if (s.libUnexpectedPromptCount > 0) {
        notes.push(
          'The library called requestWhenInUseAuthorization: on a real device the system prompt appears now.',
        );
      }
      return {
        checks: [
          {
            label: 'no authorization request after updates started',
            ok: s.libUnexpectedPromptCount === 0,
          },
          { label: 'request settled', ok: req.settled },
          {
            label: 'rejected with UNAUTHORIZED right away (PR #81 behaviour)',
            ok:
              req.outcome === 'UNAUTHORIZED' &&
              (req.afterMs ?? Infinity) < TIMEOUT,
          },
        ],
        notes,
      };
    },
  },
  {
    id: 'first-run',
    title: 'Regression: first request prompts once, then resolves',
    description:
      'notDetermined → library prompts → user allows → updates start → a fix arrives → resolves.',
    async run() {
      await begin('notDetermined');
      const req = track(
        GetLocation.getCurrentPosition({
          timeout: TIMEOUT,
          enableHighAccuracy: false,
        }),
      );
      const prompted = await waitFor(
        async () => (await state()).libPromptCount >= 1,
        3000,
      );
      Probe.simulateAuthorizationChange('authorizedWhenInUse');
      const started = await waitFor(
        async () => (await state()).libStartCount >= 1,
        3000,
      );
      Probe.simulateFix(52.3676, 4.9041);
      await waitFor(() => req.settled, 2000);
      const s = await state();
      return {
        checks: [
          { label: 'library requested authorization', ok: prompted },
          {
            label: 'exactly one authorization request',
            ok: s.libPromptCount === 1,
          },
          { label: 'updates started after the user allowed', ok: started },
          {
            label: 'resolved with the location',
            ok: req.outcome === 'RESOLVED',
          },
        ],
        notes: [`request: ${describe(req)}`],
      };
    },
  },
  {
    id: 'denied',
    title: 'Regression: denied → UNAUTHORIZED without a prompt',
    description: 'Status is denied when the request starts.',
    async run() {
      await begin('denied');
      const req = track(
        GetLocation.getCurrentPosition({
          timeout: TIMEOUT,
          enableHighAccuracy: false,
        }),
      );
      await waitFor(() => req.settled, 3000);
      const s = await state();
      return {
        checks: [
          { label: 'no authorization request', ok: s.libPromptCount === 0 },
          {
            label: 'rejected with UNAUTHORIZED',
            ok: req.outcome === 'UNAUTHORIZED',
          },
        ],
        notes: [`request: ${describe(req)}`],
      };
    },
  },
  {
    id: 'cancel',
    title: 'Regression: a second call cancels the first',
    description:
      'Authorized; two calls in a row; the first rejects with CANCELLED, the second resolves.',
    async run() {
      await begin('authorizedWhenInUse');
      const first = track(
        GetLocation.getCurrentPosition({
          timeout: TIMEOUT,
          enableHighAccuracy: false,
        }),
      );
      await waitFor(async () => (await state()).libStartCount >= 1, 3000);
      const second = track(
        GetLocation.getCurrentPosition({
          timeout: TIMEOUT,
          enableHighAccuracy: false,
        }),
      );
      await waitFor(() => first.settled, 2000);
      await waitFor(async () => (await state()).libStartCount >= 2, 3000);
      Probe.simulateFix(52.3676, 4.9041);
      await waitFor(() => second.settled, 2000);
      return {
        checks: [
          {
            label: 'first rejected with CANCELLED',
            ok: first.outcome === 'CANCELLED',
          },
          { label: 'second resolved', ok: second.outcome === 'RESOLVED' },
        ],
        notes: [`first: ${describe(first)}`, `second: ${describe(second)}`],
      };
    },
  },
  {
    id: 'repeat-not-determined',
    title: 'Extra: repeated notDetermined callback while the prompt is showing',
    description:
      'notDetermined → library prompts → another notDetermined callback arrives before the user ' +
      'answers → user denies. PR #81 also makes this prompt only once.',
    async run() {
      await begin('notDetermined');
      const req = track(
        GetLocation.getCurrentPosition({
          timeout: TIMEOUT,
          enableHighAccuracy: false,
        }),
      );
      await waitFor(async () => (await state()).libPromptCount >= 1, 3000);
      Probe.simulateAuthorizationChange('notDetermined');
      await sleep(500);
      const afterRepeat = (await state()).libPromptCount;
      Probe.simulateAuthorizationChange('denied');
      await waitFor(() => req.settled, 2000);
      return {
        checks: [
          { label: 'only one authorization request', ok: afterRepeat === 1 },
          {
            label: 'rejected with UNAUTHORIZED after denial',
            ok: req.outcome === 'UNAUTHORIZED',
          },
        ],
        notes: [
          `authorization requests: ${afterRepeat}`,
          `request: ${describe(req)}`,
        ],
      };
    },
  },
];

export async function runScenarios(
  onProgress?: (results: ScenarioResult[]) => void,
): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  try {
    for (const scenario of scenarios) {
      Probe.log('SCENARIO', scenario.title);
      let checks: Check[];
      let notes: string[];
      try {
        ({ checks, notes } = await scenario.run());
      } catch (e) {
        checks = [{ label: 'scenario ran without throwing', ok: false }];
        notes = [String(e)];
      }
      results.push({
        id: scenario.id,
        title: scenario.title,
        description: scenario.description,
        pass: checks.every(c => c.ok),
        checks,
        notes,
      });
      onProgress?.([...results]);
      await sleep(300); // let any late callback of the previous request land
    }
  } finally {
    Probe.configure({ simulate: false });
  }
  return results;
}
