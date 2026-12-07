export interface DockedRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface EdgeAnchoredDock {
  width: number;
  rightInset: number;
  top: number;
  bottomInset: number;
}

let poppedOutDock: EdgeAnchoredDock | null = null;

const viewportWidth = () => document.documentElement.clientWidth || window.innerWidth;
const viewportHeight = () => document.documentElement.clientHeight || window.innerHeight;

/**
 * Remember where the docked panel was when a Grafana drawer pushed it out of
 * the dock. The dock sits on the viewport's right edge, so the rect is kept
 * relative to that edge and follows it when the viewport is resized.
 */
export function recordDrawerPopOut(dock: DockedRect): void {
  poppedOutDock = {
    width: dock.right - dock.left,
    rightInset: viewportWidth() - dock.right,
    top: dock.top,
    bottomInset: viewportHeight() - dock.bottom,
  };
}

/** Where the dock would be now, in the current viewport. */
export function getDrawerPopOutDock(): DockedRect | null {
  if (!poppedOutDock) {
    return null;
  }
  const right = viewportWidth() - poppedOutDock.rightInset;
  return {
    left: right - poppedOutDock.width,
    top: poppedOutDock.top,
    right,
    bottom: viewportHeight() - poppedOutDock.bottomInset,
  };
}

export function clearDrawerPopOut(): void {
  poppedOutDock = null;
}
