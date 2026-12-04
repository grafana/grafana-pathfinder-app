import type { Faro, LogLevel, Meta, UserActionInternalInterface } from '@grafana/faro-web-sdk';
import { config } from '@grafana/runtime';
import packageJson from '../../../package.json';
import { TELEMETRY_EVENTS, type UserActionOutcome } from './types';
import {
  buildResourceIgnorePattern,
  filterPathfinderTelemetry,
  LOG_PREFIX,
  markPathfinderActive,
  PANEL_SESSION_META_KEY,
  passesActivityGate,
  redactPageUrl,
  stampPanelSessionAttribute,
  resolveFaroEnvironment,
  EXPLICIT_REPORT_MARKER,
  TRACKED_RESOURCE_HOSTNAMES,
} from './filtering';
import { buildTelemetryIdentity } from './identity';
import {
  getPanelSessionId,
  getPathfinderSurface,
  hasReportedPathfinderSurface,
  isPathfinderOpen,
  onPathfinderSurfaceChange,
} from './surface';
import type { SessionReplayController } from './replay';
import { stampSessionExperiments } from './session';
import { registerTelemetryBridge } from './bridge';
import { normalizeTelemetryUrl } from './url';
import { retryChunkImport } from '../retry-chunk-import';
import { checkValueCasing } from '../analytics-value-check';
import { beginPrivateCDNTelemetry, isPrivateCDNTelemetry } from './private-source';

const COLLECTOR_URL = 'https://faro-collector-ops-eu-south-0.grafana-ops.net/collect/d6ec87b657b65de6e363de05623d9c57';
const APP_NAME = packageJson.name;
const APP_VERSION = packageJson.version;
const GLOBAL_OBJECT_KEY = 'grafanaPathfinderApp';

let faroInstance: Faro | null = null;
let initialization: Promise<void> | undefined;

export function getPathfinderFaro(): Faro | null {
  return faroInstance;
}

export function guardTelemetry(fn: () => void): void {
  try {
    fn();
  } catch {
    // Telemetry must never break the app it's observing.
  }
}

export interface InitFaroOptions {
  sessionReplay?: boolean;
  sessionReplaySamplingRate?: number;
}

export function initFaro(options?: InitFaroOptions): Promise<void> {
  initialization ??= initializeFaroInstance(options).catch((error: unknown) => {
    if (!faroInstance) {
      initialization = undefined;
    }
    throw error;
  });
  return initialization;
}

async function initializeFaroInstance(options?: InitFaroOptions): Promise<void> {
  const resolved = resolveFaroEnvironment();
  if (!resolved) {
    return;
  }
  const { environment } = resolved;

  const { initializeFaro, SessionInstrumentation, ViewInstrumentation, PerformanceInstrumentation } =
    await retryChunkImport(() => import('@grafana/faro-web-sdk'));
  const { PathfinderErrorsInstrumentation } = await retryChunkImport(() => import('./browser-errors'));

  faroInstance = initializeFaro({
    url: COLLECTOR_URL,
    requestCompression: true,
    globalObjectKey: GLOBAL_OBJECT_KEY,
    // Grafana core owns the global Faro instance.
    isolate: true,
    ignoreUrls: [buildResourceIgnorePattern(TRACKED_RESOURCE_HOSTNAMES)],
    app: {
      name: APP_NAME,
      version: APP_VERSION,
      environment,
    },
    instrumentations: [
      new PathfinderErrorsInstrumentation(),
      new SessionInstrumentation(),
      new ViewInstrumentation(),
      new PerformanceInstrumentation(),
    ],
    sessionTracking: {
      enabled: true,
      // Persistent Faro sessions share Grafana core's key even with isolate enabled.
      persistent: false,
      session: {
        attributes: {
          grafana_version: config.buildInfo.version,
          edition: config.buildInfo.edition ?? '',
          language: config.bootData?.user?.language ?? '',
          instance: window.location.hostname,
        },
      },
    },
    beforeSend: (item) => {
      if (!passesActivityGate(item)) {
        return null;
      }
      const kept = filterPathfinderTelemetry(item);
      return kept === null ? null : stampPanelSessionAttribute(redactPageUrl(kept));
    },
  });

  trackPanelSession(faroInstance);

  void stampFaroUser();
  void stampSessionExperiments();

  // Stamp both an already-open surface and future transitions after delayed initialization.
  const stampSurface = () => {
    markPathfinderActive();
    setFaroSessionAttributes({ surface: getPathfinderSurface() });
  };
  onPathfinderSurfaceChange(stampSurface);
  stampSurface();

  if (options?.sessionReplay) {
    startSessionReplayOnFirstOpen(faroInstance, options.sessionReplaySamplingRate);
  }
}

// The session meta is mirrored to sessionStorage by Faro, so the panel session
// id rides a per-item meta captured at push time and is moved into the
// item's session attributes by stampPanelSessionAttribute.
export function trackPanelSession(faro: Faro): void {
  faro.metas.add(() => ({ [PANEL_SESSION_META_KEY]: getPanelSessionId() ?? '' }) as Partial<Meta>);
}

// Grafana core ships its own rrweb recorder behind a private-preview toggle.
// Two on one page double DOM serialization per mutation and compound rrweb's
// global CSSStyleSheet.insertRule proxy, which is Emotion's hot path, so core
// wins automatically rather than by runbook. Belt-and-braces only: a
// private-preview toggle may never be surfaced to the frontend, in which case
// this reads undefined and the remote flag is the sole lever.
export function resolveSessionReplayOptions(enabled: boolean, samplingRate: number): InitFaroOptions {
  return {
    sessionReplay: config.featureToggles?.faroSessionReplay !== true && enabled,
    sessionReplaySamplingRate: samplingRate,
  };
}

// A transient chunk fetch failure must not spend the one start trigger, so the
// latch closes on the resolved activation rather than on the attempt. Bounded
// because a failure that isn't transient would otherwise re-import on every
// sidebar toggle for the life of the page.
const MAX_REPLAY_ACTIVATION_ATTEMPTS = 3;
const REPLAY_CLOSE_PAUSE_DELAY_MS = 5_000;

function callReplayController(controller: SessionReplayController | null, method: 'pause' | 'resume'): void {
  guardTelemetry(() => {
    controller?.[method]?.();
  });
}

// The same open that latches passesActivityGate starts the recording, so the
// first thing rrweb emits is already past the gate — markPathfinderActive in
// stampSurface is what makes that hold even if the surface closes again before
// the chunk lands.
function startSessionReplayOnFirstOpen(faro: Faro, samplingRate?: number): void {
  let attempts = 0;
  let activating = false;
  let started = false;
  let controller: SessionReplayController | null = null;
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;
  let pauseDeadline: number | undefined;
  const schedulePause = () => {
    if (controller === null || pauseDeadline === undefined || pauseTimer !== undefined) {
      return;
    }
    const delay = Math.max(0, pauseDeadline - Date.now());
    if (delay === 0) {
      if (!isPathfinderOpen()) {
        callReplayController(controller, 'pause');
      }
      return;
    }
    pauseTimer = setTimeout(() => {
      pauseTimer = undefined;
      if (!isPathfinderOpen()) {
        callReplayController(controller, 'pause');
      }
    }, delay);
  };
  const handleSurfaceChange = (surface: ReturnType<typeof getPathfinderSurface>) => {
    if (surface !== 'closed') {
      pauseDeadline = undefined;
      if (pauseTimer !== undefined) {
        clearTimeout(pauseTimer);
        pauseTimer = undefined;
      }
      callReplayController(controller, 'resume');
      start();
      return;
    }
    pauseDeadline ??= Date.now() + REPLAY_CLOSE_PAUSE_DELAY_MS;
    schedulePause();
  };
  const start = () => {
    if (
      started ||
      activating ||
      attempts >= MAX_REPLAY_ACTIVATION_ATTEMPTS ||
      !hasReportedPathfinderSurface() ||
      !isPathfinderOpen()
    ) {
      return;
    }
    activating = true;
    attempts++;
    void import('./replay')
      .then(({ activateSessionReplay }) => activateSessionReplay(faro, samplingRate))
      .then(({ samplingRate: resolvedRate, controller: replayController }) => {
        started = true;
        controller = replayController;
        handleSurfaceChange(getPathfinderSurface());
        if (samplingRate !== undefined && resolvedRate !== samplingRate) {
          pushFaroEvent(TELEMETRY_EVENTS.sessionReplaySamplingFallback, {
            reason: typeof samplingRate === 'number' ? 'out_of_range' : 'not_a_number',
          });
        }
      })
      .catch(() => {
        activating = false;
        const exhausted = attempts >= MAX_REPLAY_ACTIVATION_ATTEMPTS;
        pushFaroEvent(TELEMETRY_EVENTS.sessionReplayActivationFailed, { exhausted: String(exhausted) });
      });
  };
  onPathfinderSurfaceChange(handleSurfaceChange);
  handleSurfaceChange(getPathfinderSurface());
}

async function stampFaroUser(): Promise<void> {
  try {
    const identity = await buildTelemetryIdentity();
    faroInstance?.api.setUser({
      id: identity.userId,
      email: identity.email || undefined,
      // Same stack hostname as the session's `instance` attribute — Frontend
      // O11y renders username as the session's display name, so the slug is
      // visible without opening the session's attribute list.
      username: window.location.hostname,
      attributes: { org_role: identity.orgRole, org_name: identity.orgName },
    });
  } catch {
    // Telemetry must never break the app it's observing.
  }
}

export function pushFaroError(error: Error, context?: Record<string, string>): void {
  guardTelemetry(() => {
    if (isPrivateCDNTelemetry()) {
      return;
    }
    faroInstance?.api.pushError(error, { context: { ...context, [EXPLICIT_REPORT_MARKER]: 'true' } });
  });
}

export type FaroLogLevel = 'info' | 'warn' | 'error';

export function pushFaroLog(level: FaroLogLevel, message: string, context?: Record<string, string>): void {
  guardTelemetry(() => {
    if (isPrivateCDNTelemetry()) {
      return;
    }
    faroInstance?.api.pushLog([`${LOG_PREFIX} ${message}`], { level: level as LogLevel, context });
  });
}

const MAX_ATTRIBUTE_LENGTH = 500;

// Faro event attributes are string-only; analytics properties are not
// (numbers, booleans, the experiments array). Stringify here so every
// user-action producer gets the same coercion.
export function stringifyAttributes(attributes: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined) {
      continue;
    }
    const stringified =
      typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
    result[key] = stringified.slice(0, MAX_ATTRIBUTE_LENGTH);
  }
  return result;
}

// Merges onto the existing session attributes rather than replacing them —
// setSession() itself replaces the whole meta, so the current session
// (including its id) must be read back first or the SDK would rotate it.
export function setFaroSessionAttributes(attributes: Record<string, unknown>): void {
  guardTelemetry(() => {
    if (!faroInstance) {
      return;
    }
    const session = faroInstance.api.getSession();
    faroInstance.api.setSession({
      ...session,
      attributes: { ...session?.attributes, ...stringifyAttributes(attributes) },
    });
  });
}

let userActionSeq = 0;

// Faro's public startUserAction() return type only exposes `name`/`parentId` —
// ending it requires the internal interface. This isn't a hack: Faro's own
// built-in click instrumentation (UserActionController) does the exact same
// cast internally, since UserActionsAPI has no top-level `endUserAction()`.
export function pushFaroUserAction(name: string, attributes?: Record<string, unknown>): void {
  attributes = isPrivateCDNTelemetry(...Object.values(attributes ?? {})) ? undefined : attributes;
  checkValueCasing(name, attributes);
  guardTelemetry(() => {
    if (!faroInstance) {
      return;
    }
    const attrs = {
      ...(attributes ? stringifyAttributes(attributes) : {}),
      // Faro's dedupe compares name+attributes but not timestamps, so two
      // identical mirrors in the same millisecond would collapse into one
      // event; `seq` keeps the count in parity with RudderStack.
      seq: String(userActionSeq++),
    };
    // A real action is in flight: starting another would return undefined and
    // silently drop this mirror. Push it as a plain event instead — the SDK
    // buffers it into the open action and stamps action.parentId/name on end.
    if (faroInstance.api.getActiveUserAction() !== undefined) {
      faroInstance.api.pushEvent(name, attrs, undefined, { skipDedupe: true });
      return;
    }
    const action = faroInstance.api.startUserAction(name, attrs);
    (action as UserActionInternalInterface | undefined)?.end();
  });
}

const USER_ACTION_TIMEOUT_MS = 30_000;
export const USER_ACTION_TIMEOUT_LONG_MS = 600_000;
// For automated multi-tier work (e.g. the content-fetch ladder) that can
// legitimately outrun the default but isn't user-paced like a sequence.
export const USER_ACTION_TIMEOUT_MEDIUM_MS = 60_000;

type StampableUserAction = UserActionInternalInterface & { attributes?: Record<string, string> };

export interface WithFaroUserActionOptions<T = unknown> {
  privateSource?: boolean;
  // `@grafana/faro-web-sdk` only re-exports UserActionImportance as a type,
  // not a value, so the literal is passed straight through to startUserAction.
  critical?: boolean;
  // Maps resolved-but-failed work to its real outcome instead of 'ok'.
  outcomeFrom?: (result: T) => UserActionOutcome;
}

export async function withFaroUserAction<T>(
  name: string,
  attributes: Record<string, unknown>,
  work: () => Promise<T> | T,
  timeoutMs = USER_ACTION_TIMEOUT_MS,
  options?: WithFaroUserActionOptions<T>
): Promise<T> {
  const privateSource = options?.privateSource || isPrivateCDNTelemetry(...Object.values(attributes));
  const release = privateSource ? beginPrivateCDNTelemetry() : undefined;
  try {
    return await runFaroUserAction(name, privateSource ? {} : attributes, work, timeoutMs, options);
  } finally {
    release?.();
  }
}

// UserActionInternalInterface.end() declares an attributes parameter, but the
// 2.8.2 implementation ignores it — outcome must be stamped by mutating the
// action's public `attributes` field before end(). end() also only guards
// re-entry from the Cancelled state, so calling it again after the safety
// timeout already ended the action would emit a duplicate faro.user.action
// event; `settled` is the idempotency guard for both.
async function runFaroUserAction<T>(
  name: string,
  attributes: Record<string, unknown>,
  work: () => Promise<T> | T,
  timeoutMs: number,
  options?: WithFaroUserActionOptions<T>
): Promise<T> {
  let action: StampableUserAction | undefined;
  checkValueCasing(name, attributes);
  guardTelemetry(() => {
    if (faroInstance && faroInstance.api.getActiveUserAction() === undefined) {
      action = faroInstance.api.startUserAction(
        name,
        stringifyAttributes(attributes),
        options?.critical ? { importance: 'critical' } : undefined
      ) as StampableUserAction | undefined;
    }
  });
  if (!action) {
    return work();
  }
  const started = action;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (outcome: UserActionOutcome) => {
    if (settled) {
      return;
    }
    settled = true;
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    guardTelemetry(() => {
      started.attributes = { ...started.attributes, outcome };
      started.end();
    });
  };
  timer = setTimeout(() => finish('timeout'), timeoutMs);
  try {
    const result = await work();
    let outcome: UserActionOutcome = 'ok';
    guardTelemetry(() => {
      outcome = options?.outcomeFrom?.(result) ?? 'ok';
    });
    finish(outcome);
    return result;
  } catch (error) {
    finish('error');
    throw error;
  }
}

export function setFaroUserActionAttributes(attributes: Record<string, unknown>): void {
  if (isPrivateCDNTelemetry(...Object.values(attributes))) {
    return;
  }
  guardTelemetry(() => {
    const action = faroInstance?.api.getActiveUserAction() as StampableUserAction | undefined;
    if (action) {
      action.attributes = { ...action.attributes, ...stringifyAttributes(attributes) };
    }
  });
}

// For operational signals (funnel degradations, silent fallbacks) that
// belong in Faro for alerting but are not product analytics — unlike
// reportAppInteraction, nothing here reaches RudderStack. skipDedupe keeps
// repeated identical failures countable.
export function pushFaroEvent(name: string, attributes?: Record<string, unknown>): void {
  checkValueCasing(name, attributes);
  guardTelemetry(() => {
    faroInstance?.api.pushEvent(name, attributes ? stringifyAttributes(attributes) : undefined, undefined, {
      skipDedupe: true,
    });
  });
}

// Namespaced type + analogy-legible value names (e.g. `panel_lcp_ms`), never
// Faro's default web-vitals names (`lcp`/`cls`/`inp`/...) — those are scored
// against Google's Core Web Vitals thresholds in the Frontend Observability
// UI, which don't fit panel-scoped measurements and would be misleading.
export function pushFaroMeasurement(
  type: string,
  values: Record<string, number>,
  context?: Record<string, string>
): void {
  checkValueCasing(type, context);
  guardTelemetry(() => {
    faroInstance?.api.pushMeasurement({ type, values }, context ? { context } : undefined);
  });
}

export function setFaroView(url: string): void {
  guardTelemetry(() => {
    if (!url || !faroInstance) {
      return;
    }
    faroInstance.api.setView({ name: normalizeTelemetryUrl(url) });
  });
}

// For surfaces with no URL to derive a view name from (e.g. the
// recommendations tab) — setFaroView's URL normalization doesn't apply
// there, so the view would otherwise stay unset/stale until a doc opens.
export function setFaroViewName(name: string): void {
  guardTelemetry(() => {
    if (name && faroInstance) {
      faroInstance.api.setView({ name });
    }
  });
}

export function pauseFaroBeforeReload(): void {
  guardTelemetry(() => {
    faroInstance?.pause();
  });
}

// Entry-eager modules reach these through the bridge so this adapter (and
// everything it imports) stays out of module.js; see ./bridge.ts.
registerTelemetryBridge({ pushFaroUserAction, pushFaroError, pushFaroLog });
