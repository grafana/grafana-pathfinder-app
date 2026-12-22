import { autoLaunchChannel } from '../../../global-state/auto-launch';
import { onPathfinderSurfaceChange } from '../../../lib/telemetry/surface';
import type { DocPage } from '../../find-doc-page';

interface LaunchRequest {
  isEligible(): boolean;
  requestOpen(): boolean;
  delivered(): void;
  cancelled(): void;
}

const DEADLINE_MS = 30_000;

export function installAutoLaunchOnMount(docPage: DocPage, request: LaunchRequest): () => void {
  let mounted = false;
  let claimed = false;
  let finished = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const deadline = Date.now() + DEADLINE_MS;
  const timeout = setTimeout(() => finish(false), DEADLINE_MS);
  const unsubscribe = onPathfinderSurfaceChange((surface) => {
    if (surface === 'closed' || surface === 'kiosk' || surface === 'controller') {
      finish(false);
    }
  });
  function finish(delivered: boolean) {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(timeout);
    clearTimeout(retry);
    unsubscribe();
    window.removeEventListener('pathfinder-sidebar-mounted', mount);
    document.removeEventListener('pathfinder-panel-mounted', mount);
    if (delivered) {
      request.delivered();
    } else {
      request.cancelled();
    }
  }
  const current = () => !finished && Date.now() < deadline && request.isEligible();

  function mount() {
    if (mounted) {
      return;
    }
    if (!current()) {
      finish(false);
      return;
    }
    mounted = true;
    clearTimeout(retry);
    document.dispatchEvent(new CustomEvent('pathfinder-auto-launch-pending'));
    // The panel may mount before its lazy guide listener. The channel replays to that listener.
    autoLaunchChannel.emit({
      url: docPage.url,
      title: docPage.title,
      type: docPage.type,
      source: 'auto_open_guide_experiment',
      delivery: {
        claim: () => {
          if (claimed) {
            return false;
          }
          if (!current()) {
            finish(false);
            return false;
          }
          claimed = true;
          return true;
        },
        complete: finish,
      },
    });
  }
  function open(delay: number) {
    if (!current() || !request.requestOpen()) {
      finish(false);
    } else if (!mounted && !finished) {
      retry = setTimeout(() => open(Math.min(delay * 2, 4000)), delay);
    }
  }
  window.addEventListener('pathfinder-sidebar-mounted', mount);
  document.addEventListener('pathfinder-panel-mounted', mount);
  open(250);
  return () => finish(false);
}
