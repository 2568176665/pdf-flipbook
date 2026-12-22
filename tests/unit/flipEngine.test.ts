import { describe, expect, it, vi } from 'vitest';
import { CssFlipEngine } from '../../src/engine/css/CssFlipEngine';
import { resolveEngineKind } from '../../src/engine/detectEngine';
import { getSpreadPages, type FlipEngineCallbacks } from '../../src/engine/types';

function createCallbacks(): FlipEngineCallbacks {
  return {
    onPageChange: vi.fn(),
    onFlipStart: vi.fn(),
    onFlipEnd: vi.fn(),
    onZoomChange: vi.fn(),
    onRequestPages: vi.fn(),
    onSpreadLayoutChange: vi.fn(),
  };
}

describe('FlipEngine helpers & CssFlipEngine', () => {
  it('computes spread pages accurately in single and double mode', () => {
    expect(getSpreadPages(1, 10, 'double')).toEqual([1]);
    expect(getSpreadPages(2, 10, 'double')).toEqual([2, 3]);
    expect(getSpreadPages(3, 10, 'double')).toEqual([2, 3]);
    expect(getSpreadPages(10, 10, 'double')).toEqual([10]);
    expect(getSpreadPages(4, 10, 'single')).toEqual([4]);
  });

  it('falls back to css engine when preferred is css or WebGL2 is unavailable', () => {
    expect(resolveEngineKind('css')).toBe('css');
    // jsdom has no WebGL2 context -> auto resolves to css
    expect(resolveEngineKind('auto')).toBe('css');
  });

  it('mounts, navigates, switches mode/theme, and disposes cleanly', () => {
    const callbacks = createCallbacks();
    const engine = new CssFlipEngine(callbacks);
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientWidth', { value: 900 });
    Object.defineProperty(host, 'clientHeight', { value: 600 });

    engine.mount(host);
    engine.setDocumentInfo({
      pageCount: 8,
      pageAspectRatio: 0.75,
      hardMode: 'cover',
      duration: 400,
      stiffness: 1.5,
    });

    engine.gotoPage(1, true);
    expect(engine.getCurrentPage()).toBe(1);
    expect(engine.getVisiblePages()).toEqual([1]);

    engine.next();
    expect(engine.getCurrentPage()).toBe(3);
    expect(engine.getVisiblePages()).toEqual([2, 3]);

    engine.setPageMode('single');
    expect(engine.getVisiblePages()).toEqual([3]);

    engine.setTheme('dark');
    expect(host.querySelector('.fb-css-stage')?.getAttribute('data-theme')).toBe('dark');

    engine.setZoom(1.5);
    expect(callbacks.onZoomChange).toHaveBeenCalled();

    const layouts = engine.getSpreadLayouts();
    expect(layouts.length).toBe(1);
    expect(layouts[0]?.pageNumber).toBe(3);

    engine.dispose();
    expect(host.children.length).toBe(0);
  });
});

it('keeps the spine centered when consecutive flips recycle the resting sheets', () => {
  let frame: FrameRequestCallback | undefined;
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    frame = callback;
    return 1;
  });
  const engine = new CssFlipEngine(createCallbacks());
  try {
    const host = document.createElement('div');
    engine.mount(host);
    engine.resize(1000, 720);
    engine.setDocumentInfo({
      pageCount: 40, pageAspectRatio: 0.7, hardMode: 'none', duration: 700, stiffness: 1,
    });
    engine.gotoPage(9, true);
    for (let i = 1; i <= 8; i++) {
      engine.next();
      frame?.(i * 16);
      expect(engine.getSpreadLayouts()[1]?.x).toBeCloseTo(500);
    }
  } finally {
    engine.dispose();
    raf.mockRestore();
  }
});

it('keeps turning sheets visible until their animation completes during rapid next flips', () => {
  const frames: FrameRequestCallback[] = [];
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  const engine = new CssFlipEngine(createCallbacks());
  try {
    const host = document.createElement('div');
    engine.mount(host);
    engine.resize(1000, 720);
    engine.setDocumentInfo({
      pageCount: 40, pageAspectRatio: 0.7, hardMode: 'none', duration: 700, stiffness: 1,
    });
    engine.gotoPage(1, true);

    for (let i = 1; i <= 5; i++) {
      engine.next();
      frames.shift()?.(i * 40);
      if (i < 5) {
        frames.shift()?.(i * 40 + 30);
      }
    }

    const visibleSheets = Array.from(
      host.querySelectorAll<HTMLDivElement>('.fb-css-sheet'),
    ).filter((el) => el.style.display === 'block');
    const midTurnAngles = visibleSheets
      .map((el) => {
        const match = /rotateY\(([-\d.]+)deg\)/.exec(el.style.transform);
        return match ? Number(match[1]) : 0;
      })
      .filter((deg) => deg < -0.5 && deg > -179.5);

    expect(midTurnAngles.length).toBe(5);
  } finally {
    engine.dispose();
    raf.mockRestore();
  }
});

describe('CssFlipEngine audit regressions', () => {
  it('uses spread bounds on odd-page documents while preserving direct target pages', () => {
    const engine = new CssFlipEngine(createCallbacks());
    const host = document.createElement('div');
    engine.mount(host);
    try {
      engine.resize(900, 600);
      engine.setDocumentInfo({
        pageCount: 39, pageAspectRatio: 0.75, hardMode: 'none', duration: 400, stiffness: 1,
      });
      engine.gotoPage(38, true);
      expect(engine.getCurrentPage()).toBe(38);
      expect(engine.getVisiblePages()).toEqual([38, 39]);
      engine.next();
      expect(engine.getCurrentPage()).toBe(38);
      expect(engine.getVisiblePages()).toEqual([38, 39]);
      expect(engine.isAnimating()).toBe(false);

      engine.gotoPage(1, true);
      expect(engine.getCurrentPage()).toBe(1);
      engine.setPageMode('single');
      engine.gotoPage(39, true);
      engine.next();
      expect(engine.getCurrentPage()).toBe(39);

      engine.setPageMode('double');
      engine.gotoPage(20, true);
      engine.setDocumentInfo({
        pageCount: 5, pageAspectRatio: 0.75, hardMode: 'none', duration: 400, stiffness: 1,
      });
      expect(engine.getCurrentPage()).toBe(5);
      expect(engine.getVisiblePages()).toEqual([4, 5]);
    } finally {
      engine.dispose();
    }
  });

  it('keeps RTL face assignment and document-order autoplay independent', () => {
    const engine = new CssFlipEngine(createCallbacks());
    const host = document.createElement('div');
    engine.mount(host);
    try {
      engine.resize(900, 600);
      engine.setDirection('rtl');
      engine.setDocumentInfo({
        pageCount: 9, pageAspectRatio: 0.75, hardMode: 'none', duration: 400, stiffness: 1,
      });
      engine.gotoPage(1, true);
      const coverLayouts = engine.getSpreadLayouts();
      expect(coverLayouts.map((layout) => layout.pageNumber)).toEqual([1]);
      expect(coverLayouts[0]?.side).toBe('left');
      expect(engine.getCurrentPage()).toBe(1);
      expect(engine.getVisiblePages()).toEqual([1]);
      engine.next();
      expect(engine.getCurrentPage()).toBe(1);
      engine.prev();
      expect(engine.getCurrentPage()).toBe(2);
      expect(engine.getVisiblePages()).toEqual([2, 3]);
      engine.gotoPage(9, true);
      const layouts = engine.getSpreadLayouts();
      expect(layouts.map((layout) => layout.pageNumber)).toEqual([8, 9]);
      expect(layouts.find((layout) => layout.pageNumber === 8)?.side).toBe('right');
      expect(layouts.find((layout) => layout.pageNumber === 9)?.side).toBe('left');
    } finally {
      engine.dispose();
    }
  });

  it('fits mixed page aspect ratios into the slot content rectangle and updates layouts', () => {
    const engine = new CssFlipEngine(createCallbacks());
    const host = document.createElement('div');
    engine.mount(host);
    try {
      engine.resize(900, 600);
      engine.setDocumentInfo({
        pageCount: 5, pageAspectRatio: 0.5, hardMode: 'none', duration: 400, stiffness: 1,
      });
      engine.gotoPage(4, true);
      const bitmap = { width: 300, height: 200, close() {} } as unknown as ImageBitmap;
      engine.setPageTexture(4, { pageNumber: 4, width: 300, height: 200, bitmap, aspectRatio: 1.5 });
      engine.setPageTexture(5, { pageNumber: 5, width: 200, height: 400, bitmap, aspectRatio: 0.5 });
      const layouts = engine.getSpreadLayouts();
      const wide = layouts.find((layout) => layout.pageNumber === 4)!;
      const tall = layouts.find((layout) => layout.pageNumber === 5)!;
      expect(wide.contentWidth / wide.contentHeight).toBeCloseTo(1.5);
      expect(tall.contentWidth / tall.contentHeight).toBeCloseTo(0.5);
      expect(wide.contentWidth).toBeLessThanOrEqual(wide.width);
      expect(wide.contentHeight).toBeLessThanOrEqual(wide.height);
      expect(wide.contentX + wide.contentWidth / 2).toBeCloseTo(wide.x + wide.width / 2);
      expect(tall.contentY + tall.contentHeight / 2).toBeCloseTo(tall.y + tall.height / 2);

      engine.setPageTexture(4, { pageNumber: 4, width: 200, height: 400, bitmap, aspectRatio: 0.5 });
      const updated = engine.getSpreadLayouts().find((layout) => layout.pageNumber === 4)!;
      expect(updated.contentWidth / updated.contentHeight).toBeCloseTo(0.5);
    } finally {
      engine.dispose();
    }
  });

  it('connects wheel and zoom gesture options', () => {
    const callbacks = createCallbacks();
    const engine = new CssFlipEngine(callbacks);
    const host = document.createElement('div');
    engine.mount(host);
    try {
      engine.resize(900, 600);
      engine.setDocumentInfo({
        pageCount: 6, pageAspectRatio: 0.75, hardMode: 'none', duration: 400, stiffness: 1,
      });
      engine.setGestureOptions({ scrollWheel: true, zoomRatio: 1.5 });
      const enabledEvent = new WheelEvent('wheel', {
        deltaY: -100, clientX: 100, clientY: 100, cancelable: true, bubbles: true,
      });
      host.dispatchEvent(enabledEvent);
      expect(enabledEvent.defaultPrevented).toBe(true);
      expect(callbacks.onZoomChange).toHaveBeenLastCalledWith(1.5, 1, 3.2);

      engine.setZoom(1);
      engine.setGestureOptions({ scrollWheel: false });
      const disabledEvent = new WheelEvent('wheel', {
        deltaY: -100, clientX: 100, clientY: 100, cancelable: true, bubbles: true,
      });
      host.dispatchEvent(disabledEvent);
      expect(disabledEvent.defaultPrevented).toBe(false);
      expect(callbacks.onZoomChange).toHaveBeenLastCalledWith(1, 1, 3.2);
    } finally {
      engine.dispose();
    }
  });
});
