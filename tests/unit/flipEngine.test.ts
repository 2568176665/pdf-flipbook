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
