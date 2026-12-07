/**
 * The pop-out window: Pathfinder's sidebar in an always-on-top window of its own, through Document
 * Picture-in-Picture. Mirrors the Grafana Assistant's `features/floating-assistant/popOut/popOutStore.ts`. The React
 * tree stays in this tab and portals into the window, so the guide's state, the interactive engine and the Grafana
 * page it acts on are the ones in this tab; only the DOM moves.
 */
import { useSyncExternalStore } from 'react';
import { locationUtil } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { mirrorStyles } from './mirrorStyles';

/** The size the window asks for; the browser picks where it opens and may keep a size the user gave it before. */
const POP_OUT_WIDTH = 420;
const POP_OUT_HEIGHT = 640;

/** The window's title. */
export const POP_OUT_TITLE = 'Interactive learning';

/** Document Picture-in-Picture: Chromium 116+ and recent Firefox on desktop; not Safari, not mobile. */
interface DocumentPictureInPicture {
  requestWindow(options?: {
    width?: number;
    height?: number;
    disallowReturnToOpener?: boolean;
    /** Opens at the browser's default place and size, on the opener's screen, not where the user last left it. */
    preferInitialWindowPlacement?: boolean;
  }): Promise<Window>;
}

/** The always-on-top window Pathfinder renders into, and the element it renders under there. */
export interface PathfinderPopOut {
  readonly window: Window;
  readonly mount: HTMLElement;
  /** This tab's browser zoom relative to the window's when it opened; the window scales its content by it. */
  readonly zoom: number;
  /** When the window opened, in ms since the epoch. */
  readonly openedAt: number;
}

let popOut: PathfinderPopOut | null = null;
/** Set while a window request is in flight, so a second click does not ask for another. */
let opening = false;
/** Pathfinder closed while a window request was in flight: the window it gets, it closes at once. */
let openAbandoned = false;
const listeners = new Set<() => void>();

function setPopOut(next: PathfinderPopOut | null): void {
  popOut = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function isDocumentPictureInPicture(value: unknown): value is DocumentPictureInPicture {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'requestWindow') === 'function';
}

function getDocumentPictureInPicture(): DocumentPictureInPicture | undefined {
  const api: unknown = Reflect.get(window, 'documentPictureInPicture');
  return isDocumentPictureInPicture(api) ? api : undefined;
}

/**
 * Whether this browser can pop Pathfinder out: it has Document Picture-in-Picture, and the page may use it (a secure,
 * top-level page; Grafana embedded in an iframe may not).
 */
export function canPopOutPathfinder(): boolean {
  return getDocumentPictureInPicture() !== undefined && window.isSecureContext && window.top === window;
}

export function usePopOut(): PathfinderPopOut | null {
  return useSyncExternalStore(subscribe, () => popOut);
}

export function usePathfinderPoppedOut(): boolean {
  return useSyncExternalStore(subscribe, () => popOut !== null);
}

/** The open pop-out window, for code outside React. */
export function getPopOutWindow(): Window | null {
  return popOut?.window ?? null;
}

/** Calls `listener` when the pop-out opens or closes. Returns the unsubscribe. */
export function onPopOutChange(listener: () => void): () => void {
  return subscribe(listener);
}

/**
 * The tab's browser zoom relative to `popOutWindow`'s, which opens at 100%. Browsers expose no zoom level, but
 * devicePixelRatio is zoom times the screen's density, so while both windows are on one screen, as the window is when
 * it opens, their ratio is the zoom.
 */
function relativeZoom(popOutWindow: Window): number {
  return Math.round((window.devicePixelRatio / popOutWindow.devicePixelRatio) * 100) / 100;
}

/**
 * Opens Pathfinder in an always-on-top window. Call it from a click: the browser opens one only on a user gesture.
 * The window closes with this tab; closing it brings Pathfinder back. Rejects when the browser refuses the window.
 */
export async function popOutPathfinder(): Promise<void> {
  const api = getDocumentPictureInPicture();
  if (!api || opening || popOut) {
    return;
  }
  opening = true;
  openAbandoned = false;
  let popOutWindow: Window;
  try {
    popOutWindow = await api.requestWindow({
      width: POP_OUT_WIDTH,
      height: POP_OUT_HEIGHT,
      // Closing the window brings the guide back, so Chrome's own "back to tab" button would only duplicate it.
      disallowReturnToOpener: true,
      preferInitialWindowPlacement: true,
    });
  } finally {
    opening = false;
  }
  if (openAbandoned) {
    openAbandoned = false;
    popOutWindow.close();
    return;
  }

  const zoom = relativeZoom(popOutWindow);
  if (zoom !== 1) {
    try {
      popOutWindow.resizeTo(Math.round(POP_OUT_WIDTH * zoom), Math.round(POP_OUT_HEIGHT * zoom));
    } catch {
      // Resizing needs a user gesture the request may have used; the content still scales.
    }
  }

  const popOutDocument = popOutWindow.document;
  popOutDocument.title = POP_OUT_TITLE;
  // Relative links and assets resolve as in the tab, Grafana's sub-path included.
  const base = popOutDocument.createElement('base');
  base.href = document.baseURI;
  popOutDocument.head.prepend(base);
  const stopRoutingLinks = routeLinksToTab(popOutDocument);
  const stopMirroring = mirrorStyles(popOutDocument);
  const mount = popOutDocument.createElement('div');
  popOutDocument.body.append(mount);

  popOutWindow.addEventListener(
    'pagehide',
    () => {
      stopRoutingLinks();
      stopMirroring();
      setPopOut(null);
    },
    { once: true }
  );
  setPopOut({ window: popOutWindow, mount, zoom, openedAt: Date.now() });
}

/**
 * Closes the pop-out because Pathfinder closed or moved in the tab; it renders in the tab again. A window still being
 * requested is closed as soon as it opens.
 */
export function closePopOut(): void {
  if (opening) {
    openAbandoned = true;
  }
  popOut?.window.close();
}

/**
 * Keeps link clicks from navigating the window, which would unload the guide out of it. Links to this Grafana route
 * the tab, as a click in the docked panel would; other web links open a new tab. Listens in the bubble phase, after
 * handlers that already handle the click. Returns the stop.
 */
function routeLinksToTab(popOutDocument: Document): () => void {
  const route = (event: MouseEvent) => {
    const url = sameDocumentLinkTarget(event);
    if (!url) {
      return;
    }
    if (url.origin === window.location.origin) {
      event.preventDefault();
      locationService.push(locationUtil.stripBaseFromUrl(`${url.pathname}${url.search}${url.hash}`));
    } else if (url.protocol === 'http:' || url.protocol === 'https:') {
      event.preventDefault();
      // From the window that holds the click's user activation; the tab's window.open would be blocked.
      (popOutDocument.defaultView ?? window).open(url.href, '_blank', 'noopener,noreferrer');
    }
  };
  popOutDocument.addEventListener('click', route);
  return () => popOutDocument.removeEventListener('click', route);
}

/**
 * Where a plain click on a link would navigate the page it is in; `undefined` for modified, new-tab, download and
 * in-page links, and for clicks a handler already cancelled. Realm-safe: the window's elements are not this tab's
 * `HTMLElement`s.
 */
function sameDocumentLinkTarget(event: MouseEvent): URL | undefined {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return undefined;
  }
  const target = event.target as { closest?: unknown } | null;
  const anchor =
    target && typeof target.closest === 'function'
      ? (target.closest as (selector: string) => HTMLAnchorElement | null).call(target, 'a[href]')
      : null;
  if (
    !anchor ||
    (anchor.target !== '' && anchor.target !== '_self') ||
    anchor.hasAttribute('download') ||
    anchor.getAttribute('href')?.startsWith('#')
  ) {
    return undefined;
  }
  return new URL(anchor.href, window.location.href);
}
