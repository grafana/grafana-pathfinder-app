import React, { type ReactNode, useEffect, useState } from 'react';
import { Portal, useStyles2 } from '@grafana/ui';
import { getExtensionSidebarAPI } from '../../../lib/floating-pathfinder/extensionSidebarApi';
import {
  getFloatingPathfinderState,
  markFloatedForPopOut,
} from '../../../lib/floating-pathfinder/floatingPathfinderStore';
import { closePopOut, usePopOut } from '../../../lib/floating-pathfinder/popOut/popOutStore';
import { getPopOutStyles } from './PopOut.styles';

/**
 * Renders Pathfinder in the tab, or, popped out, in its always-on-top window; closing that window brings it back.
 * Mirrors the Grafana Assistant's `AssistantPopOutHost`. The React tree stays in this tab, so the guide, the
 * interactive engine and the page it acts on are the same ones; only the DOM moves. Moving it remounts the subtree.
 *
 * Menus and tooltips follow it there: `@grafana/ui`'s Portal hands nested portals its own element, which exists only
 * from its second render, so the children render once it has. Closes the pop-out when Pathfinder unmounts.
 *
 * Closing core's sidebar would unmount this tree and the pop-out with it, so while popped out the docked sidebar
 * floats instead, empty: it takes no width from the page and shows nothing.
 */
export const PathfinderPopOutHost = ({ children }: { children: ReactNode }) => {
  const popOut = usePopOut();
  const styles = useStyles2(getPopOutStyles, popOut?.zoom ?? 1);
  const [portalReady, setPortalReady] = useState<HTMLElement | null>(null);

  const mount = popOut?.mount ?? null;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the Portal's element exists only after its first commit
    setPortalReady(mount);
  }, [mount]);

  useEffect(() => () => closePopOut(), []);

  const openedAt = popOut?.openedAt;
  useEffect(() => {
    const api = getExtensionSidebarAPI();
    if (openedAt === undefined || !api?.canFloat() || getFloatingPathfinderState().presentation !== 'docked') {
      return;
    }
    markFloatedForPopOut();
    api.setPresentation('floating');
    // Core remembers the layout across reloads, so a tab closed while popped out must still leave it docked. Unless
    // the user floated it meanwhile: then the floating is theirs.
    const dock = () => {
      if (getFloatingPathfinderState().floatedForPopOut) {
        api.setPresentation('docked');
      }
    };
    window.addEventListener('pagehide', dock);
    return () => {
      window.removeEventListener('pagehide', dock);
      dock();
    };
  }, [openedAt]);

  if (!popOut) {
    return <>{children}</>;
  }

  return (
    <Portal root={popOut.mount} className={styles.content} zIndex={0}>
      {portalReady === popOut.mount && children}
    </Portal>
  );
};
