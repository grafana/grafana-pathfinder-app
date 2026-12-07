export interface DockedRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

let poppedOutDock: DockedRect | null = null;

/** Remember where the docked panel was when a Grafana drawer pushed it out of the dock. */
export function recordDrawerPopOut(dock: DockedRect): void {
  poppedOutDock = dock;
}

export function getDrawerPopOutDock(): DockedRect | null {
  return poppedOutDock;
}

export function clearDrawerPopOut(): void {
  poppedOutDock = null;
}
