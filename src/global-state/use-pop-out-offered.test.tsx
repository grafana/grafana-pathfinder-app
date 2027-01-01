import { act, renderHook } from '@testing-library/react';
import { EXTENSION_SIDEBAR_DOCKED_KEY } from '../lib/storage/extension-sidebar';
import { usePopOutOffered } from './use-pop-out-offered';

const { innerWidth, innerHeight } = window;

function resizeTo(width: number, height: number) {
  window.innerWidth = width;
  window.innerHeight = height;
  window.dispatchEvent(new Event('resize'));
}

afterEach(() => {
  resizeTo(innerWidth, innerHeight);
  localStorage.removeItem(EXTENSION_SIDEBAR_DOCKED_KEY);
});

it.each([
  [480, 600, true],
  [479, 600, false],
  [480, 599, false],
])('at %i by %i, offers pop out: %s', (width, height, offered) => {
  resizeTo(width, height);
  expect(renderHook(() => usePopOutOffered()).result.current).toBe(offered);
});

it('follows the viewport as it is resized', () => {
  const { result } = renderHook(() => usePopOutOffered());
  act(() => resizeTo(400, 800));
  expect(result.current).toBe(false);
  act(() => resizeTo(1024, 768));
  expect(result.current).toBe(true);
});

it.each([
  ['grafana-assistant-app', true],
  ['grafana-pathfinder-app', false],
])('on a small viewport with the sidebar owned by %s, offers pop out: %s', (pluginId, offered) => {
  localStorage.setItem(EXTENSION_SIDEBAR_DOCKED_KEY, JSON.stringify({ pluginId }));
  resizeTo(400, 500);
  expect(renderHook(() => usePopOutOffered()).result.current).toBe(offered);
});
