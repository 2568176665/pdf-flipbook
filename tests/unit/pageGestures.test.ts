import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindPageGestures } from '../../src/engine/pageGestures';
import type { SpreadSlotLayout } from '../../src/engine/types';

function pointerEvent(type: string, props: { x: number; y: number }) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: props.x,
    clientY: props.y,
  });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
    isPrimary: { value: true },
    button: { value: 0 },
  });
  return event;
}

describe('bindPageGestures', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('drags pages when a mouse drag starts on text layer spans', () => {
    const host = document.createElement('div');
    host.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200, x: 0, y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    const span = document.createElement('span');
    span.textContent = 'selectable text';
    textLayer.append(span);
    host.append(textLayer);
    document.body.append(host);

    const page: SpreadSlotLayout = {
      pageNumber: 1,
      side: 'right',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      contentX: 0,
      contentY: 0,
      contentWidth: 100,
      contentHeight: 100,
    };
    const target = {
      pages: () => [page],
      zoomed: () => false,
      scrollWheel: () => false,
      zoomRatio: () => 1,
      zoomAt: vi.fn(),
      pan: vi.fn(),
      drag: vi.fn(),
      release: vi.fn(),
      tap: vi.fn(),
    };

    const unbind = bindPageGestures(host, target);
    span.dispatchEvent(pointerEvent('pointerdown', { x: 90, y: 50 }));
    window.dispatchEvent(pointerEvent('pointermove', { x: 40, y: 50 }));
    window.dispatchEvent(pointerEvent('pointerup', { x: 40, y: 50 }));

    expect(target.drag).toHaveBeenCalledWith(true, expect.any(Number), expect.any(Number));
    expect(target.release).toHaveBeenCalled();
    expect(target.tap).not.toHaveBeenCalled();
    unbind();
  });
});
