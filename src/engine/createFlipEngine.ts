import { CssFlipEngine } from './css/CssFlipEngine';
import { resolveEngineKind } from './detectEngine';
import type { FlipEngine, FlipEngineCallbacks } from './types';
import { WebGLFlipEngine } from './webgl/WebGLFlipEngine';
import type { EngineKind } from '../types/flipbook';

export function createFlipEngine(
  preferred: 'auto' | EngineKind,
  callbacks: FlipEngineCallbacks,
): FlipEngine {
  const resolved = resolveEngineKind(preferred);
  if (resolved === 'webgl') {
    try {
      return new WebGLFlipEngine(callbacks);
    } catch {
      return new CssFlipEngine(callbacks);
    }
  }
  return new CssFlipEngine(callbacks);
}

function cleanupFailedMount(container: HTMLElement): void {
  container
    .querySelectorAll('.fb-webgl-canvas, .fb-css-stage')
    .forEach((el) => el.remove());
}

/**
 * Create and mount an engine, falling back to CSS when WebGL fails during
 * either construction or mounting. Failed engines are disposed and any
 * partial DOM is removed before the fallback mounts.
 */
export function createMountedFlipEngine(
  preferred: 'auto' | EngineKind,
  callbacks: FlipEngineCallbacks,
  container: HTMLElement,
): FlipEngine {
  if (resolveEngineKind(preferred) === 'webgl') {
    let webgl: WebGLFlipEngine | null = null;
    try {
      webgl = new WebGLFlipEngine(callbacks);
      webgl.mount(container);
      return webgl;
    } catch {
      try {
        webgl?.dispose();
      } catch {
        // Ignore disposal errors from a partially mounted engine.
      }
      cleanupFailedMount(container);
    }
  }

  const css = new CssFlipEngine(callbacks);
  try {
    css.mount(container);
    return css;
  } catch (error) {
    try {
      css.dispose();
    } catch {
      // Ignore disposal errors from a partially mounted engine.
    }
    cleanupFailedMount(container);
    throw error;
  }
}
