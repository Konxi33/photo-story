// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PhotoWall } from '../photo-wall';
import type { Photo } from '@/types/domain';
vi.mock('../preview-cache', () => ({ peekPreview: () => '', loadPreview: async () => '' }));
vi.mock('@/lib/motion-prefs', () => ({ motionEnabled: () => false }));
let host: HTMLDivElement;
let root: Root;
const onOpen = vi.fn();
const capture = vi.fn();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  HTMLElement.prototype.setPointerCapture = capture;
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  capture.mockClear(); onOpen.mockClear();
  host = document.createElement('div'); document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
function mount(selectMode = false) {
  act(() => root.render(<PhotoWall photos={[{ id: 'p1' } as Photo]} onOpen={onOpen} onAddSelected={() => {}} selectMode={selectMode} />));
  const stage = host.querySelector('.ps-wall-stage') as HTMLElement;
  const tile = document.createElement('div'); tile.dataset.photoId = 'p1'; stage.appendChild(tile);
  return { stage, tile };
}
function pointer(tile: HTMLElement, type: string, options: MouseEventInit = {}) {
  const e = new MouseEvent(type, { bubbles: true, button: 0, ...options });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  act(() => tile.dispatchEvent(e));
}
it('单击打开大图，指针捕获保留在照片而非墙面', () => {
  const { tile } = mount();
  pointer(tile, 'pointerdown');
  expect(capture.mock.contexts[0]).toBe(tile);
  pointer(tile, 'pointerup');
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onOpen.mock.calls[0][0]).toBe(0);
});
it('选片模式单击不打开，双击仍打开', () => {
  const { tile } = mount(true);
  pointer(tile, 'pointerdown'); pointer(tile, 'pointerup');
  expect(onOpen).not.toHaveBeenCalled();
  act(() => tile.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  expect(onOpen).toHaveBeenCalledOnce();
});
it('拖动、Ctrl选片和中键均不会误开大图', () => {
  const { tile } = mount();
  pointer(tile, 'pointerdown'); pointer(tile, 'pointermove', { clientX: 40 }); pointer(tile, 'pointerup', { clientX: 40 });
  pointer(tile, 'pointerdown', { ctrlKey: true }); pointer(tile, 'pointerup', { ctrlKey: true });
  pointer(tile, 'pointerdown', { button: 1 }); pointer(tile, 'pointerup', { button: 1 });
  expect(onOpen).not.toHaveBeenCalled();
});
