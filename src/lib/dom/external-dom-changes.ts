type Listener = () => void;

const listenersByIgnored = new Map<string, Set<Listener>>();
let observer: MutationObserver | undefined;

function notify(mutations: MutationRecord[]): void {
  for (const [ignored, listeners] of listenersByIgnored) {
    const external = mutations.some(({ target }) => {
      const element = target instanceof Element ? target : target.parentElement;
      return !element?.closest(ignored);
    });
    if (external) {
      // Copy first: a listener may unsubscribe itself while being notified.
      for (const listener of [...listeners]) {
        listener();
      }
    }
  }
}

/**
 * Calls `listener` after any DOM change outside elements matching `ignored`.
 * Every subscriber shares one `document.body` observer, so a guide with many
 * watchers costs one mutation callback per change and not one per watcher.
 */
export function subscribeExternalDomChanges(ignored: string, listener: Listener): () => void {
  const listeners = listenersByIgnored.get(ignored) ?? new Set<Listener>();
  listeners.add(listener);
  listenersByIgnored.set(ignored, listeners);
  if (!observer) {
    observer = new MutationObserver(notify);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      listenersByIgnored.delete(ignored);
    }
    if (listenersByIgnored.size === 0) {
      observer?.disconnect();
      observer = undefined;
    }
  };
}
