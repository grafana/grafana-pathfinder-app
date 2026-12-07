import { getExtensionSidebarPlacementApi } from '../extension-sidebar-placement';
import { getExtensionSidebarAPI } from './extensionSidebarApi';
import { usePathfinderFloating } from './floatingPathfinderStore';
import { usePathfinderPoppedOut } from './popOut/popOutStore';

/** Core drags the sidebar by the element carrying this attribute, as it drags the Assistant's header. */
export const FLOATING_DRAG_HANDLE_ATTRIBUTE = 'data-extension-floating-drag-handle';

/** Props of the header's drag area: an empty element under the header's controls, as the Assistant's top bar has. */
export type FloatingDragAreaProps = Record<string, string | number | boolean>;

/**
 * The props that make an empty area of Pathfinder's header core's drag handle, or `null` while there is nothing to
 * drag: on a core without the drag, or popped out of the tab. Core captures the pointer on its handle, which would
 * take the clicks of any button inside it, so the handle is an element of its own behind the controls.
 *
 * Floating, it moves the floating sidebar, from the keyboard too (core moves it with the arrow keys), so it is a
 * focusable control. Docked, it drags the sidebar out to float it or onto another edge, by pointer only: the layout
 * menu is the keyboard path there, as in the Assistant.
 */
export function useFloatingDragHandle(): FloatingDragAreaProps | null {
  const floating = usePathfinderFloating();
  const poppedOut = usePathfinderPoppedOut();
  const api = getExtensionSidebarAPI();
  const draggable =
    api !== null && !poppedOut && (floating || api.canDragToFloat() || getExtensionSidebarPlacementApi() !== undefined);
  if (!draggable) {
    return null;
  }
  return floating
    ? { [FLOATING_DRAG_HANDLE_ATTRIBUTE]: '', role: 'button', tabIndex: 0, 'aria-label': 'Move guide' }
    : { [FLOATING_DRAG_HANDLE_ATTRIBUTE]: '', 'aria-hidden': true };
}
