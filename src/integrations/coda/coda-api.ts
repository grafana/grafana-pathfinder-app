/** Shared Coda client and consumer-specific API helpers. */

import { config } from '@grafana/runtime';

import {
  CodaClient,
  codaWorkspaceUrl as clientWorkspaceUrl,
  CodaError,
  toCodaError,
  isNotReady,
  isUnavailable,
  CODA_PLUGIN_ID,
  isCodaUsable,
  codaSupports,
  type CatalogueItem,
  type CodaErrorCode,
  type CodaCapabilities,
  type CodaSessionRole,
  type CreateSessionOptions,
  type ExecOptions,
  type ExecResult,
  type VM,
} from '@grafana/coda-client';

export { CodaError, toCodaError, isNotReady, isUnavailable, CODA_PLUGIN_ID, isCodaUsable, codaSupports };
export type { CatalogueItem, CodaErrorCode, CodaCapabilities, CodaSessionRole };

export type TerminalVMOptions = CreateSessionOptions;
export type ExecRequest = ExecOptions & { command: string };
export type ExecResponse = ExecResult;

/**
 * The ready gate Pathfinder's challenge blocks use.
 *
 * Ours to choose, now that the backend takes a `readyFile` per exec rather
 * than hardcoding one: two consumers sharing a path would race each other.
 * The value keeps the Coda plugin's historical default so existing guides that
 * write the file by hand keep working, but it is no longer *their* constant —
 * the coupling that used to exist between this literal and a Go `const` is
 * gone. Both the setup write and the `coda-exit-zero` check read it from here.
 * Not part of the SDK: it's a Pathfinder convention, not an API contract.
 */
export const PATHFINDER_READY_FILE = '/tmp/pathfinder-ready';

export function isRoleForbidden(err: unknown): boolean {
  return toCodaError(err).code === 'role_forbidden';
}

export function codaRoleForbiddenMessage(): string {
  return 'Sandbox access is restricted. Editor and Admin roles have access by default. Ask your Grafana administrator to check your workspace permissions.';
}

/** Shared learner-facing messages; unknown codes retain the backend sentence. */
export function codaErrorCodeMessage(code: CodaErrorCode | undefined, fallback: string): string {
  switch (code) {
    case 'plugin_not_installed':
      return 'The Coda app plugin is not installed or not enabled in this Grafana instance.';
    case 'role_forbidden':
      return codaRoleForbiddenMessage();
    case 'vm_quota_exceeded':
      return 'You already have the maximum number of sandbox VMs. Wait for one to expire before starting another.';
    case 'rate_limited':
      return 'Too many sandbox requests. Wait a moment and try again.';
    case 'terminal_disconnected':
      return 'The sandbox VM is no longer connected. Connect again to start a new session.';
    case 'coda_unavailable':
    case 'upstream_failed':
      return 'The sandbox service could not be reached. Wait a moment and try again.';
    case 'file_permission_denied':
    case 'file_not_found':
    case 'file_conflict':
    case 'file_too_large':
    case 'directory_too_large':
    case 'file_unsupported':
    case 'file_metadata_unsupported':
    case 'file_operation_failed':
    case 'extension_unavailable':
    case 'vm_attached':
    case 'vm_unreachable':
    case 'workspace_unavailable':
    case 'workspace_busy':
      return 'The workspace is busy. Try again when the current operation finishes.';
    case 'allocation_ended':
      return 'This workspace has ended. Start a new attempt.';
    case 'coda_auth_failed':
    case 'coda_not_registered':
    case 'file_timeout':
    case 'too_many_sessions':
    case 'host_identity_unverified':
    case 'vm_expired':
    case 'vm_failed':
    case 'instance_disposing':
    case 'stream_stalled':
    case 'protocol_mismatch':
    case 'mint_account_role_mismatch':
    case 'mint_forbidden':
    case 'invalid_token':
    case 'credential_write_failed':
    case 'recovery_exhausted':
    case undefined:
    case 'invalid_request':
    case 'invalid_ready_file':
    case 'conflicting_gate':
    case 'no_enrollment_key':
    case 'no_api_url':
    case 'api_url_not_allowed':
    case 'no_user':
    case 'admin_required':
    case 'session_not_found':
    case 'vm_not_found':
    case 'method_not_allowed':
    case 'terminal_not_connected':
    case 'vm_conflict':
    case 'already_registered':
    case 'registration_in_progress':
    case 'internal':
    case 'exec_failed':
      return fallback;
    default:
      // The SDK also accepts unknown strings for additive backend error codes.
      return fallback;
  }
}

const client = new CodaClient();

export function getCapabilities() {
  return client.getCapabilities();
}

/**
 * Reserves a session and returns it unsubscribed. Subscribing (in
 * `useTerminalLive.hook.ts`) is what starts VM provisioning.
 */
export function createSession(vmOpts?: TerminalVMOptions) {
  return client.createSession(vmOpts);
}

/**
 * How far a sandbox's scenario has got. The sandbox writes its progress to a
 * file; the client reads it through the file route and accepts only values
 * from closed sets, so none of the file's text reaches the page.
 */
export function scenarioStatus(vmId: string) {
  return client.scenarioStatus(vmId);
}

export function listVMs(): Promise<VM[]> {
  return client.listVMs();
}

export function deleteVM(vmId: string) {
  return client.deleteVM(vmId);
}

/** Re-joins `req.command` with the rest of the options for `CodaClient.exec`. */
export function execInSession(sessionId: string, req: ExecRequest) {
  const { command, ...options } = req;
  return client.exec(sessionId, command, options);
}

export function codaWorkspaceUrl(vmId: string, path?: string, line?: number): string {
  const url = new URL(clientWorkspaceUrl(vmId, path, line), window.location.origin);
  url.pathname = `${config.appSubUrl ?? ''}/a/${CODA_PLUGIN_ID}/ide`;
  return `${url.pathname}${url.search}`;
}

export type LifetimeVM = VM;
export type SandboxLifetime = NonNullable<VM['lifetime']>;
export const lifetimeClient = {
  getVM: (vmId: string): Promise<LifetimeVM> => client.getVM(vmId),
  extendVM: async (
    vmId: string,
    requestKey: string,
    expiresAt: string
  ): Promise<Pick<LifetimeVM, 'id' | 'expiresAt' | 'lifetime'>> => {
    try {
      return await client.extendVM(vmId, requestKey, expiresAt);
    } catch (err) {
      throw toCodaError(err);
    }
  },
};
