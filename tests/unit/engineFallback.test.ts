import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/engine/detectEngine', () => ({
  resolveEngineKind: () => 'webgl' as const,
  detectWebGL2Support: () => true,
  isLowEndDevice: () => false,
}));

import { createMountedFlipEngine } from '../../src/engine/createFlipEngine';
import { CssFlipEngine } from '../../src/engine/css/CssFlipEngine';
import type { FlipEngineCallbacks } from '../../src/engine/types';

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

describe('createMountedFlipEngine WebGL fallback', () => {
  it('disposes a WebGL mount failure, removes its canvas and mounts CSS', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = document.createElement('div');
    try {
      const engine = createMountedFlipEngine('webgl', createCallbacks(), host);
      expect(engine.kind).toBe('css');
      expect(host.querySelector('.fb-webgl-canvas')).toBeNull();
      expect(host.querySelector('.fb-css-stage')).not.toBeNull();
      engine.dispose();
      expect(host.children.length).toBe(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('cleans partial CSS DOM and rethrows when both mounts fail', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mountSpy = vi.spyOn(CssFlipEngine.prototype, 'mount').mockImplementation(function (
      this: CssFlipEngine,
      container: HTMLElement,
    ) {
      const stage = document.createElement('div');
      stage.className = 'fb-css-stage';
      container.appendChild(stage);
      throw new Error('css mount failed');
    });
    const host = document.createElement('div');
    try {
      expect(() => createMountedFlipEngine('webgl', createCallbacks(), host)).toThrow(
        'css mount failed',
      );
      expect(host.querySelector('.fb-webgl-canvas')).toBeNull();
      expect(host.querySelector('.fb-css-stage')).toBeNull();
      expect(host.children.length).toBe(0);
    } finally {
      mountSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
