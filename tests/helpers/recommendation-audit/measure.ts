import type { Page } from '@playwright/test';
import { testIds } from '../../../src/constants/testIds';

const hub = testIds.sidebarHub;

export async function measure(page: Page) {
  return page.getByTestId(hub.container).evaluate(
    (root, ids) => {
      const byId = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      function inspect(section: 'featured' | 'more', title: Element | null, action: Element | null) {
        if (!title || !action) {
          throw new Error('Missing guide title or action');
        }
        const range = document.createRange();
        range.selectNodeContents(title);
        const lines = Array.from(range.getClientRects(), (r) => r.toJSON());
        function bounds(el: Element) {
          let left = 0,
            top = 0,
            right = innerWidth,
            bottom = innerHeight;
          for (let node: Element | null = el; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            const box = node.getBoundingClientRect();
            if (style.overflowX !== 'visible') {
              left = Math.max(left, box.left + node.clientLeft);
              right = Math.min(right, box.left + node.clientLeft + node.clientWidth);
            }
            if (style.overflowY !== 'visible') {
              top = Math.max(top, box.top + node.clientTop);
              bottom = Math.min(bottom, box.top + node.clientTop + node.clientHeight);
            }
          }
          return { left, top, right, bottom };
        }
        const clip = bounds(title);
        const shown = title.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        let seen = false;
        let full = shown && lines.length > 0;
        for (const line of lines) {
          if (line.left < clip.left || line.right > clip.right || line.top < clip.top || line.bottom > clip.bottom) {
            full = false;
          }
          for (let x = line.left + 0.5; x < line.right; x++) {
            for (let y = line.top + 0.5; y < line.bottom; y++) {
              if (title.contains(document.elementFromPoint(x, y))) {
                seen = true;
              } else {
                full = false;
              }
            }
          }
        }
        const box = action.getBoundingClientRect();
        const x = box.left + box.width / 2,
          y = box.top + box.height / 2;
        const limit = bounds(action);
        const selectable =
          action.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
          !action.closest(':disabled,[aria-disabled="true"],[inert]') &&
          x >= limit.left &&
          x < limit.right &&
          y >= limit.top &&
          y < limit.bottom &&
          action.contains(document.elementFromPoint(x, y));
        const status = full ? (selectable ? 'visible' : 'disabled') : shown && seen ? 'partial' : 'hidden';
        const destination =
          title.closest('[data-audit-key]')?.getAttribute('data-audit-key') ??
          title.getAttribute('data-testid')?.match(/^audit-key:(.+)$/)?.[1];
        return { section, destination, title: title.textContent?.trim(), status, lines, action: box.toJSON() };
      }
      const featured = byId(ids.featured);
      const group = root.querySelector('section[aria-label] > h3 > button[aria-controls]');
      const cards = featured ? [inspect('featured', featured.querySelector('h3'), byId(ids.action))] : [];
      if (!featured && group?.getAttribute('aria-expanded') === 'true') {
        const list = document.getElementById(group.getAttribute('aria-controls')!);
        for (const button of list?.querySelectorAll(':scope > li > button') ?? []) {
          cards.push(inspect('featured', button.querySelector('span'), button));
        }
      }
      for (const row of byId(ids.more)?.querySelectorAll(':scope > li') ?? []) {
        const title = row.querySelector('button[aria-label], [role="button"][aria-label]');
        cards.push(inspect('more', title, title));
      }
      return cards;
    },
    { featured: hub.featured, action: hub.featuredAction, more: hub.moreList }
  );
}
