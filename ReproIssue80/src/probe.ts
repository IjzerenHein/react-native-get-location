import { NativeModules } from 'react-native';

export type AuthStatus =
  | 'notDetermined'
  | 'restricted'
  | 'denied'
  | 'authorizedAlways'
  | 'authorizedWhenInUse';

export type ProbeEvent = { t: number; type: string; detail: string };

export type ProbeState = {
  simulate: boolean;
  simStatus: AuthStatus;
  blockFixes: boolean;
  realStatus: AuthStatus;
  accuracy: 'full' | 'reduced';
  /** times the library called requestWhenInUseAuthorization */
  libPromptCount: number;
  /** ...on a request that had already started updating location: the issue #80 bug */
  libUnexpectedPromptCount: number;
  libStartCount: number;
  appPromptCount: number;
  pendingLibRequests: number;
  /** true when the compiled native library contains the PR #81 change */
  libraryHasFix: boolean;
  libraryClassFound: boolean;
  autorun: boolean;
  demo: boolean;
  events: ProbeEvent[];
};

type ProbeModule = {
  getState(): Promise<ProbeState>;
  reset(): void;
  configure(options: {
    simulate?: boolean;
    status?: AuthStatus;
    blockFixes?: boolean;
    forwardPrompts?: boolean;
  }): void;
  simulateAuthorizationChange(status: AuthStatus): void;
  simulateFix(latitude: number, longitude: number): void;
  requestPermission(): void;
  log(type: string, detail: string): void;
  writeResult(json: string): void;
};

const native = NativeModules.LocationProbe as ProbeModule | undefined;
if (!native) {
  throw new Error(
    'LocationProbe native module not found. Run `cd ios && pod install` and rebuild the app.',
  );
}

export const Probe: ProbeModule = native;

export const sleep = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms));

export async function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeoutMs: number,
  intervalMs = 50,
): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await condition()) {
      return true;
    }
    await sleep(intervalMs);
  }
  return condition();
}
